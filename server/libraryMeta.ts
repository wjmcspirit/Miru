import { promises as fs } from "node:fs"
import path from "node:path"
import type { LibraryEntry, MediaItem } from "./mediaLibrary"
import type { ArtworkImage, MetaDetails, MetaEpisode, MetaMatch, MetadataProvider } from "./metadata"

/**
 * Metadata and artwork management: the library-wide view of what Tuvo knows about its titles, the
 * corrections people make to it, and the bulk work that fills the gaps.
 *
 * Three stores sit beside the library, never inside it:
 *
 *   - matches, in the provider's store (`tmdb.ts` for TMDb): which title an item is, and whether a
 *     person or the matcher said so.
 *   - edits, here: fields a person changed by hand, kept apart from both the files and the provider.
 *   - artwork, here: posters and backdrops a person chose, with the file already downloaded.
 *
 * Nothing in this module writes to the media files, the scan cache or the watch history. Refreshing
 * metadata throws away cached provider answers and asks again; clearing a match removes one line
 * from a JSON file. A person's choices are always read last, so no refresh can undo them.
 */

export type ManageMode = "refresh" | "identify" | "repair" | "artwork"
export type ManageScope = "all" | "unmatched" | "missing-poster" | "missing-backdrop" | "missing-artwork" | "ids"
export type JobStatus = "running" | "paused" | "cancelled" | "done" | "interrupted" | "failed"

export interface ManageEdit {
  Name?: string
  OriginalTitle?: string
  Overview?: string
  ProductionYear?: number
  PremiereDate?: string
  Genres?: string[]
  CommunityRating?: number
  Taglines?: string[]
  Directors?: string[]
  Studios?: string[]
}

interface EditRecord extends ManageEdit {
  updatedAt: string
}

/**
 * What the provider says about one episode, kept only where it stated something.
 *
 * The title is the point: the scanner can only name an episode by what its file is called, and a
 * release file name is not a title. Nothing here is inferred - a field the provider left empty is
 * absent, and the library's own value stays.
 */
export interface EpisodeFacts {
  name?: string
  overview?: string
  airDate?: string
  rating?: number
  /** Who appears in this one episode, as the provider lists it. */
  cast?: { name: string; role?: string; photo?: string; personId?: string }[]
}

/**
 * One show's provider episode list, keyed by the provider's own season and episode numbers.
 *
 * `tmdbId` is kept so a changed match can be told from the same match, and `title` is the show's
 * official title, which is what an episode row and the player name the show with.
 */
interface SeriesEpisodes {
  tmdbId: string
  title?: string
  at: string
  seasons: Record<string, Record<string, EpisodeFacts>>
}

/** How many seasons and episodes of a show the provider described. */
export interface SeriesEnrichment {
  seasons: number
  episodes: number
}

interface ArtworkChoice {
  /** The provider's own path, so the choice can be explained as well as served. */
  path: string
  /** The downloaded copy, which is what the app is served. */
  file: string
  /** Changes whenever the file does, which changes the URL the app asks for. */
  tag: string
  at: string
}

interface ArtworkRecord {
  poster?: ArtworkChoice
  backdrop?: ArtworkChoice
  /**
   * The title's wordmark. It replaces the name in type on the screens that feature a title, so it is
   * stored beside the poster and the backdrop and served the same way - from a downloaded file, on
   * a tag that changes with it.
   */
  logo?: ArtworkChoice
}

export interface ManageStatus {
  id: string
  name: string
  type: "Movie" | "Series"
  year?: number
  match: { tmdbId: string; title: string; year?: number; source: "auto" | "user" } | null
  /** Real artwork: a sidecar file, or one chosen from the provider. Not a generated still. */
  hasPoster: boolean
  hasBackdrop: boolean
  /** Provider details are already cached (or the title has hand-written metadata). */
  hasMetadata: boolean
  edited: boolean
  /** An artwork choice exists, so "restore" means something. */
  chosen: { poster: boolean; backdrop: boolean }
  tag?: string
  backdropTag?: string
}

export interface ManageOverview {
  configured: boolean
  movies: number
  shows: number
  matched: number
  unmatched: number
  userMatched: number
  autoMatched: number
  missingPoster: number
  missingBackdrop: number
  missingMetadata: number
  attention: number
}

/** One title a job could not finish, kept so it can be tried again without redoing the rest. */
export interface JobFailure {
  id: string
  name: string
  reason: string
}

export interface ManageLog {
  id: string
  mode: ManageMode
  scope: ManageScope
  status: JobStatus
  total: number
  done: number
  matched: number
  failed: number
  downloaded: number
  /** Of the downloads, how many were posters and how many were backdrops. */
  posters: number
  backdrops: number
  /** Of the downloads, how many were title logos. */
  logos: number
  /** Episodes whose title or synopsis the provider supplied during the job. */
  episodes: number
  /** The titles that failed, with the reason, so a retry can name just those. */
  failures: JobFailure[]
  startedAt: string
  endedAt?: string
  current?: string
  message?: string
}

interface JobRecord extends ManageLog {
  ids: string[]
  index: number
}

interface Options {
  cacheDir: string
  metadata: MetadataProvider
  /** The library's items, keyed by id. A function, so a rescan is picked up without rewiring. */
  entries: () => Map<string, LibraryEntry>
  log: (message: string) => void
  /**
   * Draw the copy of a downloaded picture the app draws it at, in the background. `mediaServer`
   * answers with its own art cache: the manager downloads the provider's original, which can be
   * eight thousand pixels wide, and the first page to show it must not wait on an encoder.
   */
  warmArt?: (file: string) => void
}

const TEXT_LIMIT = 4000
const YEAR_FLOOR = 1870
const YEAR_CEILING = 2200
const DAY_MS = 24 * 60 * 60 * 1000
/**
 * How long a file may predate the episode it is named after before the numbering is doubted.
 *
 * A downloaded episode cannot exist before it aired; a month of slack covers a pre-air release, a
 * clock that disagrees and a file copied long after. Beyond that the local numbering and the
 * provider's are not describing the same thing, and the local title - which is at least true of the
 * file - is left alone rather than replaced with a title that belongs to another episode.
 */
const AIR_DATE_GRACE_MS = 30 * DAY_MS
/** Shows enriched in the background at once, so a page of episodes cannot start a burst of requests. */
const WARM_LIMIT = 3

function cleanText(value: unknown, limit = 400) {
  if (typeof value !== "string") return undefined
  const text = value.replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").trim()
  return text ? text.slice(0, limit) : undefined
}

function cleanList(value: unknown, limit = 20) {
  if (!Array.isArray(value)) return undefined
  const list = [...new Set(value.map((entry) => cleanText(entry, 120)).filter((entry): entry is string => Boolean(entry)))]
  return list.length ? list.slice(0, limit) : undefined
}

function cleanYear(value: unknown) {
  const year = Number(value)
  if (!Number.isFinite(year) || year < YEAR_FLOOR || year > YEAR_CEILING) return undefined
  return Math.round(year)
}

function cleanRating(value: unknown) {
  const rating = Number(value)
  if (!Number.isFinite(rating) || rating < 0 || rating > 10) return undefined
  return Math.round(rating * 10) / 10
}

/** Only the fields the editor offers, checked one by one, so a stray key can never be stored. */
function cleanEdit(patch: Record<string, unknown>): ManageEdit {
  const edit: ManageEdit = {}
  const name = cleanText(patch.Name, 200)
  if (name) edit.Name = name
  const original = cleanText(patch.OriginalTitle, 200)
  if (original) edit.OriginalTitle = original
  const overview = cleanText(patch.Overview, TEXT_LIMIT)
  if (overview) edit.Overview = overview
  const year = cleanYear(patch.ProductionYear)
  if (year) edit.ProductionYear = year
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(patch.PremiereDate || "")) ? String(patch.PremiereDate) : undefined
  if (date) edit.PremiereDate = date
  const genres = cleanList(patch.Genres)
  if (genres) edit.Genres = genres
  if (patch.CommunityRating !== undefined && patch.CommunityRating !== "" && patch.CommunityRating !== null) {
    const rating = cleanRating(patch.CommunityRating)
    if (rating !== undefined) edit.CommunityRating = rating
  }
  const taglines = cleanList(patch.Taglines, 4)
  if (taglines) edit.Taglines = taglines
  const directors = cleanList(patch.Directors, 10)
  if (directors) edit.Directors = directors
  const studios = cleanList(patch.Studios, 10)
  if (studios) edit.Studios = studios
  return edit
}

export function createLibraryMeta(options: Options) {
  const root = path.join(options.cacheDir, "meta")
  const editsFile = path.join(root, "edits.json")
  const artworkFile = path.join(root, "artwork.json")
  const episodesFile = path.join(root, "episodes.json")
  const jobFile = path.join(root, "job.json")
  const artDir = path.join(root, "art")

  let edits: Record<string, EditRecord> = {}
  let artwork: Record<string, ArtworkRecord> = {}
  /** Episode titles and synopses, per show, read without a request on every page that needs them. */
  let episodes: Record<string, SeriesEpisodes> = {}
  let job: JobRecord | null = null
  let loaded = false
  /** Shows being enriched right now, so two page views of one show cost one set of requests. */
  const enriching = new Map<string, Promise<SeriesEnrichment>>()
  /**
   * What the provider already says about a film or a show, by item id.
   *
   * The matcher and the metadata job keep a match, and a full answer, for every title they have
   * identified - but those answers live beside the matches, and every page reads the library's own
   * record instead. That record is built from file and folder names, so it has no synopsis and no
   * genres, score or certificate: this is the overlay that puts the provider's answer where every
   * screen can read it.
   *
   * It is read with `peek`, which only ever reads an answer already on disk: opening a page never
   * waits on the network, and nothing is fetched for a title the manager has not identified.
   */
  const providerFacts = new Map<string, MetaDetails>()
  let factsAsked = false
  /** The walk that is filling the overlay right now, so a second caller waits for that same one. */
  let factsRun: Promise<void> | null = null

  /** Read one title's stored answer into the overlay, or drop it when the provider has none. */
  async function rememberFacts(entry: LibraryEntry) {
    if (entry.item.Type !== "Movie" && entry.item.Type !== "Series") return
    const match = await options.metadata.knownMatch(metaItemOf(entry)).catch(() => null)
    if (!match) {
      providerFacts.delete(entry.item.Id)
      return
    }
    const details = await options.metadata.peek(match).catch(() => null)
    if (details) providerFacts.set(entry.item.Id, details)
    else providerFacts.delete(entry.item.Id)
  }

  /**
   * Read every identified film and show's answer, a few at a time.
   *
   * Called after a scan and from the first page that needs a title, so a library opened straight
   * after the server starts is described from the same answers the Details pages already show.
   * Asking twice is free: the provider memoises what it has read, and a second pass only walks the
   * map it has already filled.
   */
  /**
   * Forget every provider answer, so the next walk reads the library as it is now.
   *
   * A scan rebuilds the library, and an answer read for the old one can be stale or missing
   * altogether - a film the scan has just added has none. The map is emptied here and refilled by
   * the walk the scan starts, which is what keeps a later Rating sort reading the scores the app
   * shows rather than the ones the previous library had.
   */
  function forgetFacts() {
    providerFacts.clear()
    factsAsked = false
    factsRun = null
  }

  async function warmFacts() {
    // A caller that needs the whole overlay - a list sorted by a rating, say - has to be able to
    // wait for the walk rather than take a half-filled map: the pass already running is the one it
    // waits for, and a second walk is never started beside it.
    if (factsRun) return factsRun
    if (factsAsked && providerFacts.size > 0) return
    factsAsked = true
    const pass = (async () => {
      const wanted = [...options.entries().values()].filter(candidate)
      let index = 0
      const workers = Array.from({ length: 12 }, async () => {
        while (index < wanted.length) {
          const entry = wanted[index]
          index += 1
          await rememberFacts(entry)
        }
      })
      await Promise.all(workers)
    })()
    factsRun = pass
    try {
      await pass
    } finally {
      factsRun = null
    }
  }

  async function readStored<T>(file: string, fallback: T): Promise<T> {
    try {
      const raw = JSON.parse(await fs.readFile(file, "utf8")) as T
      return raw && typeof raw === "object" ? raw : fallback
    } catch {
      return fallback
    }
  }

  /**
   * Write a store through a temporary file, one write at a time per file.
   *
   * Two writers of one store - a metadata job and the wordmark fill, say - would otherwise share a
   * temporary name and each rename the other's half-written file, and the older snapshot would
   * land last and take a record with it. Writes to one file are queued, and each has a name of its
   * own, so the file that is renamed into place is always the one just written.
   */
  const writing = new Map<string, Promise<void>>()
  async function writeStored(file: string, value: unknown) {
    const body = JSON.stringify(value)
    const previous = writing.get(file) || Promise.resolve()
    const run = previous.then(async () => {
      await fs.mkdir(path.dirname(file), { recursive: true })
      const temporary = `${file}.${process.pid}-${Math.random().toString(36).slice(2, 8)}.tmp`
      await fs.writeFile(temporary, body, "utf8")
      await fs.rename(temporary, file).catch(() => {})
    })
    // The queue holds a promise that never rejects, so one failed write does not silence the next.
    const settled = run.catch(() => {})
    writing.set(file, settled)
    try {
      await run
    } finally {
      if (writing.get(file) === settled) writing.delete(file)
    }
  }

  async function load() {
    if (loaded) return
    edits = await readStored<Record<string, EditRecord>>(editsFile, {})
    artwork = await readStored<Record<string, ArtworkRecord>>(artworkFile, {})
    episodes = await readStored<Record<string, SeriesEpisodes>>(episodesFile, {})
    job = await readStored<JobRecord | null>(jobFile, null)
    // A job written by an older build has no artwork counts and no failure list; it is read as one
    // that simply has none, rather than being thrown away.
    if (job) {
      job.posters = Number(job.posters) || 0
      job.backdrops = Number(job.backdrops) || 0
      job.logos = Number(job.logos) || 0
      job.episodes = Number(job.episodes) || 0
      if (!Array.isArray(job.failures)) job.failures = []
    }
    // A job that was running when the server stopped cannot be running now. Its progress is kept,
    // and the manager offers to continue it rather than pretending it finished.
    if (job && (job.status === "running" || job.status === "paused")) {
      job.status = "interrupted"
      job.endedAt = new Date().toISOString()
      await writeStored(jobFile, job)
    }
    loaded = true
  }

  /**
   * The provider's answer laid over the library's own record, for the fields the record lacks.
   *
   * Only a film or a show is described this way - an episode's synopsis is already overlaid by
   * `applyProvider` - and only where the library says nothing: a field read from the file, or one
   * a person has edited, is never replaced by the provider's. Genres, the score, the certificate,
   * the tagline, the studio and a runtime the file did not state are the ones worth having, because
   * they are what a hero, a card and a Details page read.
   */
  function applyFacts(item: MediaItem): MediaItem {
    if (item.Type !== "Movie" && item.Type !== "Series") return item
    const facts = providerFacts.get(item.Id)
    if (!facts) return item
    const next: MediaItem = { ...item }
    if (!next.Overview && facts.overview) next.Overview = facts.overview
    if (!next.Taglines?.length && facts.tagline) next.Taglines = [facts.tagline]
    if (!next.Genres?.length && facts.genres?.length) next.Genres = [...facts.genres]
    if (next.CommunityRating == null && typeof facts.rating === "number" && facts.rating > 0) {
      next.CommunityRating = Math.round(facts.rating * 10) / 10
    }
    // The external critic score has its own field. A score already read from the library's NFO is
    // never replaced by the provider; one the provider supplies fills the empty field.
    if (next.CriticRating == null && typeof facts.rating === "number" && facts.rating > 0) {
      next.CriticRating = Math.round(facts.rating * 10) / 10
    }
    if (!next.OfficialRating && facts.certification) next.OfficialRating = facts.certification
    if (!next.Studios?.length && facts.companies?.length) next.Studios = facts.companies.map((name) => ({ Name: name }))
    if (!next.PremiereDate && facts.releaseDate) next.PremiereDate = facts.releaseDate
    if (!next.RunTimeTicks && item.Type === "Movie" && facts.runtime) next.RunTimeTicks = facts.runtime * 60 * 10_000_000
    return next
  }

  function metaItemOf(entry: LibraryEntry) {
    const item = entry.item
    return {
      Id: item.Id,
      Name: item.Name,
      Type: item.Type,
      ProductionYear: item.ProductionYear,
      PremiereDate: item.PremiereDate,
      ProviderIds: item.ProviderIds,
    }
  }

  function candidate(entry: LibraryEntry) {
    return entry.item.Type === "Movie" || entry.item.Type === "Series"
  }

  /**
   * A person's edits over the library's record: the last word on what a title is called and what it
   * says about itself. The library's own fields stay underneath, so clearing an edit reveals them.
   */
  function applyEdit(item: MediaItem): MediaItem {
    const edit = edits[item.Id]
    if (!edit) return item
    const next: MediaItem = { ...item }
    if (edit.Name) next.Name = edit.Name
    if (edit.Overview) next.Overview = edit.Overview
    if (edit.ProductionYear) next.ProductionYear = edit.ProductionYear
    if (edit.PremiereDate) next.PremiereDate = edit.PremiereDate
    if (edit.Genres?.length) next.Genres = edit.Genres
    if (edit.CommunityRating !== undefined) next.CommunityRating = edit.CommunityRating
    if (edit.Taglines?.length) next.Taglines = edit.Taglines
    if (edit.Studios?.length) next.Studios = edit.Studios.map((name) => ({ Name: name }))
    if (edit.Directors?.length) {
      // A director the viewer typed is a person, not a studio: it is drawn by the same cast row, and
      // it carries no id because there is no person page for someone who was only written down.
      next.People = [
        ...edit.Directors.map((name) => ({ Name: name, Type: "Director" })),
        ...(next.People || []).filter((person) => person.Type !== "Director"),
      ]
    }
    return next
  }

  /**
   * Chosen artwork, stamped into the image tags so the app's own URLs change with it.
   *
   * A logo is stamped as `ImageTags.Logo`, which is the tag every screen reads before it draws a
   * title's name in type: with one there, the wordmark is drawn instead of the name.
   */
  function applyArtwork(item: MediaItem): MediaItem {
    const chosen = artwork[item.Id]
    if (!chosen) return item
    let next = item
    if (chosen.poster) next = { ...next, ImageTags: { ...(next.ImageTags || {}), Primary: chosen.poster.tag, Thumb: chosen.poster.tag } }
    if (chosen.backdrop) next = { ...next, BackdropImageTags: [chosen.backdrop.tag] }
    if (chosen.logo) next = { ...next, ImageTags: { ...(next.ImageTags || {}), Logo: chosen.logo.tag } }
    return next
  }

  /**
   * What the provider says about a show and its episodes, laid over the library's own record.
   *
   * Only a show the matcher already committed itself to has anything here, and an episode is found
   * by the season and episode numbers the scanner read from its name - never by its position in a
   * folder, never by how alike two titles look. The show's official title replaces a folder name
   * that was only ever a guess at one; a person's edit still wins, because it is applied last.
   */
  function applyProvider(item: MediaItem): MediaItem {
    if (item.Type === "Series") {
      const show = episodes[item.Id]
      if (!show?.title || show.title === item.Name) return item
      return { ...item, Name: show.title }
    }
    if (item.Type !== "Episode" || !item.SeriesId) return item
    const show = episodes[item.SeriesId]
    if (!show) return item
    const seriesName = show.title && show.title !== item.SeriesName ? show.title : undefined
    const facts = show.seasons[String(item.ParentIndexNumber)]?.[String(item.IndexNumber)]
    if (!facts) return seriesName ? { ...item, SeriesName: seriesName } : item
    // A file cannot have existed before the episode it would be named after aired. When the dates
    // say it did, the two numberings disagree, and the local title is left as the file has it.
    if (facts.airDate && item.DateCreated) {
      const aired = Date.parse(facts.airDate)
      const owned = Date.parse(item.DateCreated)
      if (Number.isFinite(aired) && Number.isFinite(owned) && aired - owned > AIR_DATE_GRACE_MS) return item
    }
    const next: MediaItem = { ...item }
    if (seriesName) next.SeriesName = seriesName
    if (facts.cast?.length) next.EpisodeCast = facts.cast
    if (facts.name) next.Name = facts.name
    if (!item.Overview && facts.overview) next.Overview = facts.overview
    if (!item.PremiereDate && facts.airDate) next.PremiereDate = facts.airDate
    if (item.CommunityRating == null && facts.rating) next.CommunityRating = facts.rating
    if (item.CriticRating == null && facts.rating) next.CriticRating = facts.rating
    return next
  }

  function effective(item: MediaItem) {
    return applyEdit(applyArtwork(applyFacts(applyProvider(item))))
  }

  /** The file to serve for a chosen poster, backdrop or logo, or null to fall back to the library's own. */
  function chosenFile(itemId: string, kind: "poster" | "backdrop" | "logo") {
    return artwork[itemId]?.[kind]?.file || null
  }

  /**
   * Forget a wordmark whose file is gone.
   *
   * A record outlives the file it names - a cache folder emptied, a copy deleted by hand - and a
   * title that still advertises one asks for a picture that can never be drawn, so the name is
   * shown over a broken wordmark for good. Dropping the record lets the app draw the name, and
   * lets the next fill download the wordmark again.
   */
  async function forgetLogo(itemId: string) {
    const record = artwork[itemId]
    if (!record?.logo) return
    const next: ArtworkRecord = { ...record }
    delete next.logo
    if (Object.keys(next).length === 0) delete artwork[itemId]
    else artwork[itemId] = next
    await writeStored(artworkFile, artwork)
  }

  /**
   * Ask the provider what it says about a show's episodes, and keep the answer.
   *
   * Only a show that is already matched is asked - viewing a page never creates a match, because
   * deciding what a title is belongs to the matcher and to the viewer, not to a page render. One
   * request per season the library holds, cached by the provider for a month, so a show is asked
   * about once and every later page reads the stored answer. The episode numbers come from the same
   * files the rows do: an episode is described only when the provider has that exact season and
   * episode, and the rest are left to their file names.
   */
  async function enrichSeries(seriesId: string): Promise<SeriesEnrichment> {
    await load()
    const entry = options.entries().get(seriesId)
    if (!entry || entry.item.Type !== "Series") return { seasons: 0, episodes: 0 }
    const pending = enriching.get(seriesId)
    if (pending) return pending

    const run = (async () => {
      const match = await options.metadata.knownMatch(metaItemOf(entry))
      if (!match || match.kind !== "tv") return { seasons: 0, episodes: 0 }
      const numbers = [
        ...new Set(
          [...options.entries().values()]
            .filter((candidate) => candidate.item.Type === "Episode" && candidate.item.SeriesId === seriesId)
            .map((candidate) => candidate.item.ParentIndexNumber)
            .filter((number): number is number => typeof number === "number"),
        ),
      ].sort((a, b) => a - b)

      const seasons: Record<string, Record<string, EpisodeFacts>> = {}
      let described = 0
      let answered = 0
      let firstError: unknown = null
      for (const number of numbers) {
        let found: Record<string, MetaEpisode>
        try {
          found = await options.metadata.seasonEpisodes(match, number)
          answered += 1
          // The same answer carries the season's own poster (`poster_path`), so the row of seasons
          // gets its own pictures as a side effect of describing the episodes - no extra request.
          const seasonEntry = seasonEntriesOf(seriesId).find((candidate) => candidate.item.IndexNumber === number)
          if (seasonEntry) await collectSeasonPoster(seasonEntry, match, number).catch(() => false)
        } catch (error) {
          // A season the provider does not have is not a failed show: a folder can hold a season
          // number the provider never used. That season is left to its file names and the rest of
          // the show is still described. Only a show whose every season failed is a failure.
          if (!firstError) firstError = error
          continue
        }
        const rows: Record<string, EpisodeFacts> = {}
        for (const [key, episode] of Object.entries(found)) {
          const index = key.split(":")[1]
          if (!index) continue
          const facts: EpisodeFacts = {}
          if (episode.name) facts.name = episode.name
          if (episode.overview) facts.overview = episode.overview
          if (episode.airDate) facts.airDate = episode.airDate
          if (typeof episode.rating === "number" && episode.rating > 0) facts.rating = episode.rating
          if (episode.cast?.length) facts.cast = episode.cast.map((c) => ({ name: c.name, role: c.role, photo: c.photo, personId: c.personId }))
          if (Object.keys(facts).length === 0) continue
          rows[index] = facts
          described += 1
        }
        if (Object.keys(rows).length > 0) seasons[String(number)] = rows
      }

      if (numbers.length > 0 && answered === 0 && firstError) throw firstError

      const record: SeriesEpisodes = { tmdbId: match.tmdbId, title: match.title, at: new Date().toISOString(), seasons }
      const previous = episodes[seriesId]
      const changed =
        !previous ||
        previous.tmdbId !== record.tmdbId ||
        previous.title !== record.title ||
        JSON.stringify(previous.seasons) !== JSON.stringify(record.seasons)
      if (changed) {
        episodes[seriesId] = record
        await writeStored(episodesFile, episodes)
      }
      return { seasons: Object.keys(seasons).length, episodes: described }
    })()

    enriching.set(seriesId, run)
    try {
      return await run
    } finally {
      enriching.delete(seriesId)
    }
  }

  /**
   * Ask about a show in the background, for a list that draws episodes but is not a show's page.
   *
   * A page that names a dozen shows' episodes has no business waiting on a dozen lookups, so it
   * draws what is stored and this fills in the rest for the next time it is drawn. Capped, because
   * one page view must not become a burst of requests.
   */
  function warmSeries(seriesId: string) {
    if (!seriesId || enriching.has(seriesId) || enriching.size >= WARM_LIMIT) return
    void enrichSeries(seriesId).catch(() => {})
  }

  /** The seasons the library holds of one show, with the number each was filed under. */
  function seasonEntriesOf(seriesId: string) {
    const list: LibraryEntry[] = []
    for (const entry of options.entries().values()) {
      if (entry.item.Type !== "Season" || entry.item.SeriesId !== seriesId) continue
      if (typeof entry.item.IndexNumber !== "number") continue
      list.push(entry)
    }
    return list
  }

  /**
   * One season's own poster, downloaded once and remembered as that season's chosen artwork.
   *
   * It is stored exactly as a poster a person picked is - keyed by the season's own id, under the
   * same `poster` slot - so the server already has a way to serve it and the item already has a way
   * to announce it: `ImageTags.Primary` changes with the season, the app asks the season's own
   * `/Images/Primary`, and no part of the image path needed a season-shaped exception.
   *
   * An existing season poster is never replaced: it may be one a person chose, and a refresh is not
   * a reason to overwrite a choice.
   */
  async function collectSeasonPoster(entry: LibraryEntry, match: MetaMatch, season: number) {
    if (artwork[entry.item.Id]?.poster) return false
    if (!options.metadata.seasonArtwork) return false
    const art = await options.metadata.seasonArtwork(match, season).catch(() => null)
    if (!art) return false
    await chooseArtwork(entry, "poster", art.path)
    return true
  }

  /**
   * Every season of a show that has no poster of its own yet.
   *
   * This is the one metadata gap the library cannot show honestly: a show's seasons are a row of
   * pictures, and a row of the same picture is not a choice. The provider already files a poster per
   * season, so it is downloaded while the show is matched and kept beside the show's own artwork.
   */
  async function collectSeasons(seriesId: string, match: MetaMatch) {
    let downloaded = 0
    for (const entry of seasonEntriesOf(seriesId)) {
      if (entry.item.IndexNumber == null) continue
      if (await collectSeasonPoster(entry, match, entry.item.IndexNumber)) downloaded += 1
    }
    return downloaded
  }

  /**
   * Fill a show's season posters in the background.
   *
   * A page that opens a show draws its season row from what is stored, so the row never waits on a
   * provider: what is already downloaded is drawn, and the seasons still missing a picture are
   * fetched for the next time the row is read. Guarded per show, so a page opened twice does not
   * fetch its seasons twice.
   */
  const warmingSeasons = new Set<string>()
  function warmSeasons(seriesId: string) {
    const id = seriesId || ""
    if (!id || warmingSeasons.has(id) || !options.metadata.seasonArtwork) return
    warmingSeasons.add(id)
    void (async () => {
      await load()
      const entry = options.entries().get(id)
      if (!entry || entry.item.Type !== "Series") return
      const match = await options.metadata.knownMatch(metaItemOf(entry)).catch(() => null)
      if (!match || match.kind !== "tv") return
      await collectSeasons(id, match)
    })()
      .catch(() => null)
      .finally(() => warmingSeasons.delete(id))
  }

  /** Forget a show's episodes, so a changed match cannot show the old title's episodes under it. */
  async function forgetEpisodes(seriesId: string) {
    await load()
    if (!episodes[seriesId]) return
    delete episodes[seriesId]
    await writeStored(episodesFile, episodes)
  }


  async function statusOf(entry: LibraryEntry): Promise<ManageStatus> {
    const item = entry.item
    const match = await options.metadata.knownMatch(metaItemOf(entry))
    const details = match ? await options.metadata.peek(match) : null
    const edit = edits[item.Id]
    const chosen = artwork[item.Id]
    const hasPoster = Boolean(entry.art.primary || chosen?.poster)
    const hasBackdrop = Boolean(entry.art.backdrop || chosen?.backdrop)
    return {
      id: item.Id,
      name: edit?.Name || item.Name || "",
      type: item.Type === "Series" ? "Series" : "Movie",
      year: edit?.ProductionYear || item.ProductionYear,
      match: match
        ? { tmdbId: match.tmdbId, title: match.title, year: match.year, source: match.source }
        : null,
      hasPoster,
      hasBackdrop,
      hasMetadata: Boolean(details?.overview || edit?.Overview),
      edited: Boolean(edit),
      chosen: { poster: Boolean(chosen?.poster), backdrop: Boolean(chosen?.backdrop) },
      tag: chosen?.poster?.tag || item.ImageTags?.Primary,
      backdropTag: chosen?.backdrop?.tag || item.BackdropImageTags?.[0],
    }
  }

  async function statuses() {
    const list: ManageStatus[] = []
    for (const entry of options.entries().values()) {
      if (!candidate(entry)) continue
      list.push(await statusOf(entry))
    }
    list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
    return list
  }

  async function overview(): Promise<ManageOverview> {
    const list = await statuses()
    const count = (test: (status: ManageStatus) => boolean) => list.filter(test).length
    return {
      configured: options.metadata.configured(),
      movies: count((status) => status.type === "Movie"),
      shows: count((status) => status.type === "Series"),
      matched: count((status) => Boolean(status.match)),
      unmatched: count((status) => !status.match),
      userMatched: count((status) => status.match?.source === "user"),
      autoMatched: count((status) => status.match?.source === "auto"),
      missingPoster: count((status) => !status.hasPoster),
      missingBackdrop: count((status) => !status.hasBackdrop),
      missingMetadata: count((status) => !status.hasMetadata),
      attention: count((status) => !status.match || !status.hasPoster || !status.hasBackdrop || !status.hasMetadata),
    }
  }

  type Filter = "all" | "movies" | "shows" | "matched" | "unmatched" | "missing-poster" | "missing-backdrop" | "missing-metadata" | "user" | "auto" | "edited"

  function passes(status: ManageStatus, filter: Filter) {
    switch (filter) {
      case "movies":
        return status.type === "Movie"
      case "shows":
        return status.type === "Series"
      case "matched":
        return Boolean(status.match)
      case "unmatched":
        return !status.match
      case "missing-poster":
        return !status.hasPoster
      case "missing-backdrop":
        return !status.hasBackdrop
      case "missing-metadata":
        return !status.hasMetadata
      case "user":
        return status.match?.source === "user"
      case "auto":
        return status.match?.source === "auto"
      case "edited":
        return status.edited
      default:
        return true
    }
  }

  /**
   * One page of the library, with the counts for every filter. The whole library is walked per
   * request - it is a few thousand in-memory records and no artwork is fetched - so paging costs
   * nothing and a filter is a predicate rather than a database query.
   */
  async function list(query: { filter?: string; q?: string; skip?: number; limit?: number }) {
    const all = await statuses()
    const filter = String(query.filter || "all") as Filter
    const search = String(query.q || "").trim().toLowerCase()
    const matchedSearch = (status: ManageStatus) => {
      if (!search) return true
      return status.name.toLowerCase().includes(search) || String(status.year || "").includes(search)
    }
    const filtered = all.filter((status) => passes(status, filter) && matchedSearch(status))
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 60))
    const skip = Math.max(0, Number(query.skip) || 0)
    const counts = {
      all: all.length,
      movies: all.filter((status) => status.type === "Movie").length,
      shows: all.filter((status) => status.type === "Series").length,
      matched: all.filter((status) => status.match).length,
      unmatched: all.filter((status) => !status.match).length,
      "missing-poster": all.filter((status) => !status.hasPoster).length,
      "missing-backdrop": all.filter((status) => !status.hasBackdrop).length,
      "missing-metadata": all.filter((status) => !status.hasMetadata).length,
      user: all.filter((status) => status.match?.source === "user").length,
      auto: all.filter((status) => status.match?.source === "auto").length,
      edited: all.filter((status) => status.edited).length,
    }
    return {
      total: filtered.length,
      skip,
      limit,
      counts,
      items: filtered.slice(skip, skip + limit),
    }
  }

  async function editView(entry: LibraryEntry) {
    const item = entry.item
    const match = await options.metadata.knownMatch(metaItemOf(entry))
    const details: MetaDetails | null = match ? await options.metadata.peek(match) : null
    return {
      configured: options.metadata.configured(),
      item: { id: item.Id, name: item.Name || "", type: item.Type === "Series" ? "Series" : "Movie" },
      match: match
        ? { tmdbId: match.tmdbId, title: match.title, year: match.year, source: match.source }
        : null,
      local: {
        name: item.Name || "",
        year: item.ProductionYear,
        overview: item.Overview || "",
        genres: item.Genres || [],
        studios: (item.Studios || []).map((studio) => studio.Name || "").filter(Boolean),
        rating: item.CommunityRating,
      },
      provider: details
        ? {
            overview: details.overview || "",
            releaseDate: details.releaseDate || "",
            genres: details.genres || [],
            rating: details.rating,
            tagline: details.tagline || "",
            directors: details.directors || [],
            studios: details.companies || [],
          }
        : null,
      user: edits[item.Id] || null,
    }
  }

  async function saveEdit(entry: LibraryEntry, patch: Record<string, unknown>) {
    const clean = cleanEdit(patch)
    const record: EditRecord = { ...clean, updatedAt: new Date().toISOString() }
    if (Object.keys(clean).length === 0) delete edits[entry.item.Id]
    else edits[entry.item.Id] = record
    await writeStored(editsFile, edits)
    return editView(entry)
  }

  async function resetEdit(entry: LibraryEntry, field?: string) {
    const current = edits[entry.item.Id]
    if (current) {
      if (field && field in current) {
        const next = { ...current }
        delete (next as Record<string, unknown>)[field]
        if (Object.keys(next).filter((key) => key !== "updatedAt").length === 0) delete edits[entry.item.Id]
        else edits[entry.item.Id] = { ...next, updatedAt: new Date().toISOString() }
      } else if (!field) {
        delete edits[entry.item.Id]
      }
      await writeStored(editsFile, edits)
    }
    return editView(entry)
  }

  /** Every poster, backdrop and logo the provider offers, and what is in use now. */
  async function imagesFor(entry: LibraryEntry) {
    const match = await options.metadata.knownMatch(metaItemOf(entry))
    if (!match) {
      return {
        configured: options.metadata.configured(),
        match: null,
        posters: [] as ArtworkImage[],
        backdrops: [] as ArtworkImage[],
        logos: [] as ArtworkImage[],
        current: { poster: null, backdrop: null, logo: null },
        local: { poster: Boolean(entry.art.primary), backdrop: Boolean(entry.art.backdrop), logo: false },
      }
    }
    const images = await options.metadata.images(match)
    const chosen = artwork[entry.item.Id]
    return {
      configured: true,
      match: { tmdbId: match.tmdbId, title: match.title, year: match.year, source: match.source },
      posters: images.posters,
      backdrops: images.backdrops,
      logos: images.logos,
      current: {
        poster: chosen?.poster?.path || null,
        backdrop: chosen?.backdrop?.path || null,
        logo: chosen?.logo?.path || null,
      },
      local: { poster: Boolean(entry.art.primary), backdrop: Boolean(entry.art.backdrop), logo: false },
    }
  }

  /**
   * Remember a chosen poster or backdrop, downloading it once. A choice outlives every refresh and
   * every rescan: it is a file of its own, named after the item, and nothing else writes there.
   * Passing null restores the library's own artwork.
   */
  async function chooseArtwork(entry: LibraryEntry, kind: "poster" | "backdrop" | "logo", file: string | null) {
    const itemId = entry.item.Id
    const record: ArtworkRecord = { ...(artwork[itemId] || {}) }
    if (!file) {
      delete record[kind]
    } else {
      if (!/^\/[\w.-]+\.(jpg|jpeg|png|webp)$/i.test(file)) throw new Error("That is not an image the provider lists.")
      const extension = file.slice(file.lastIndexOf(".")).toLowerCase()
      await fs.mkdir(artDir, { recursive: true })
      const target = path.join(artDir, `${itemId}-${kind}${extension}`)
      const response = await fetch(options.metadata.originalArtworkUrl(file), { signal: AbortSignal.timeout(20_000) })
      if (!response.ok) throw new Error(`The image could not be downloaded (${response.status}).`)
      const bytes = Buffer.from(await response.arrayBuffer())
      if (bytes.length < 200) throw new Error("The image the provider sent was empty.")
      await fs.writeFile(target, bytes)
      record[kind] = {
        path: file,
        file: target,
        tag: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
        at: new Date().toISOString(),
      }
      // Any older copy of the other extension is left behind by a change of format.
      for (const other of [".jpg", ".jpeg", ".png", ".webp"]) {
        if (other !== extension) await fs.rm(path.join(artDir, `${itemId}-${kind}${other}`), { force: true }).catch(() => {})
      }
      // A wordmark is drawn at the size the app shows it at as soon as it is downloaded: the
      // provider's original is often many megabytes of PNG, and the first page to show the title
      // would otherwise wait on an encoder to produce the copy the page actually draws.
      if (kind === "logo") options.warmArt?.(target)
    }
    if (Object.keys(record).length === 0) delete artwork[itemId]
    else artwork[itemId] = record
    await writeStored(artworkFile, artwork)
    return imagesFor(entry)
  }

  /** How many wordmarks are fetched at once when the library is missing some. */
  const LOGO_WORKERS = 3

  /**
   * Every downloaded wordmark, newest first, for the art cache to draw its copy of each.
   *
   * Newest first because the titles most likely to be opened - and to be featured by a hero - are
   * the ones added last: the pass draws those before it works back through the library.
   */
  async function logoFiles(): Promise<string[]> {
    await load()
    const found: { file: string; at: string }[] = []
    for (const record of Object.values(artwork)) {
      if (record.logo?.file) found.push({ file: record.logo.file, at: record.logo.at || "" })
    }
    found.sort((a, b) => b.at.localeCompare(a.at))
    return found.map((entry) => entry.file)
  }

  /**
   * Fill in the wordmarks the library is missing.
   *
   * A logo arrives with the artwork job, and that job only visits what its scope names: a library
   * whose posters and backdrops were fetched before wordmarks were drawn keeps its name in type for
   * every title the job had already finished with - which can be most of a show library. A matched
   * title with no wordmark is asked for one here, a few at a time, and nothing else is fetched for
   * it. Asking twice costs nothing: a title that has one is not in the list.
   */
  let logosRun: Promise<void> | null = null
  function warmLogos(): Promise<void> | null {
    if (logosRun) return logosRun
    if (!options.metadata.configured()) return null
    if (job && (job.status === "running" || job.status === "paused")) return null
    const pass = (async () => {
      await load()
      const wanted: LibraryEntry[] = []
      for (const entry of options.entries().values()) {
        if (!candidate(entry) || entry.item.ImageTags?.Logo) continue
        const record = artwork[entry.item.Id]?.logo
        if (record) {
          // A record whose file is gone is not a wordmark: it is withdrawn here, and the title is
          // asked for one again below, rather than advertising a picture that can only fail.
          const present = await fs.access(record.file).then(
            () => true,
            () => false,
          )
          if (present) continue
          await forgetLogo(entry.item.Id)
        }
        wanted.push(entry)
      }
      let index = 0
      const workers = Array.from({ length: LOGO_WORKERS }, async () => {
        while (index < wanted.length) {
          // A job that starts while this pass runs owns artwork from that moment: it downloads
          // what its scope names, and two writers of one file would lose one of the two.
          if (job && (job.status === "running" || job.status === "paused")) return
          const entry = wanted[index]
          index += 1
          try {
            const match = await options.metadata.knownMatch(metaItemOf(entry))
            if (!match) continue
            const images = await options.metadata.images(match)
            // Only a format a browser paints: the provider also lists SVG wordmarks, and an
            // `<img>` in the app cannot draw those.
            const logo = images.logos.find((image) => /\.(png|jpe?g|webp)$/i.test(image.path))
            if (!logo) continue
            await chooseArtwork(entry, "logo", logo.path)
          } catch {
            // A title with no answer keeps its name in type; the next pass asks again.
          }
        }
      })
      await Promise.all(workers)
    })()
    logosRun = pass
    const finished = pass.catch(() => {})
    void finished.finally(() => {
      if (logosRun === pass) logosRun = null
    })
    return pass
  }

  // ---------------------------------------------------------------- bulk jobs

  const running = { busy: false }

  async function saveJob() {
    if (job) await writeStored(jobFile, job)
  }

  function publicJob(): ManageLog | null {
    if (!job) return null
    return {
      id: job.id,
      mode: job.mode,
      scope: job.scope,
      status: job.status,
      total: job.total,
      done: job.done,
      matched: job.matched,
      failed: job.failed,
      downloaded: job.downloaded,
      posters: job.posters,
      backdrops: job.backdrops,
      logos: job.logos,
      episodes: job.episodes,
      failures: job.failures,
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      current: job.current,
      message: job.message,
    }
  }

  /**
   * The poster, backdrop and wordmark one matched title is missing, downloaded once each.
   *
   * Only what the title does not already have: a sidecar image, a poster picked in the manager, a
   * backdrop chosen by hand and a logo already downloaded all stay exactly as they are. The counts
   * are the caller's, so the manager's job can report them.
   */
  async function downloadArtwork(entry: LibraryEntry, match: MetaMatch) {
    const chosen = artwork[entry.item.Id]
    const wantsPoster = !entry.art.primary && !chosen?.poster
    const wantsBackdrop = !entry.art.backdrop && !chosen?.backdrop
    const wantsLogo = !entry.item.ImageTags?.Logo && !chosen?.logo
    const counts = { posters: 0, backdrops: 0, logos: 0 }
    if (wantsPoster || wantsBackdrop || wantsLogo) {
      const images = await options.metadata.images(match)
      if (wantsPoster && images.posters[0]) {
        await chooseArtwork(entry, "poster", images.posters[0].path)
        counts.posters += 1
      }
      if (wantsBackdrop && images.backdrops[0]) {
        await chooseArtwork(entry, "backdrop", images.backdrops[0].path)
        counts.backdrops += 1
      }
      if (wantsLogo) {
        // A wordmark is drawn by an `<img>` in the app, so only a format a browser paints is taken:
        // the provider also lists SVG logos, which are not downloaded here.
        const logo = images.logos.find((image) => /\.(png|jpe?g|webp)$/i.test(image.path))
        if (logo) {
          await chooseArtwork(entry, "logo", logo.path)
          counts.logos += 1
        }
      }
    }
    return counts
  }

  /**
   * Poster, backdrop and logo for one identified title, and its seasons' posters too.
   *
   * The job is the bulk pass: it fills a whole library, and a show's seasons are part of that. A
   * newly matched title on its own uses `fillArtwork` instead, which leaves seasons to this job.
   */
  async function collectArtwork(entry: LibraryEntry, match: MetaMatch, job: JobRecord) {
    const counts = await downloadArtwork(entry, match)
    job.posters += counts.posters
    job.backdrops += counts.backdrops
    job.logos += counts.logos
    job.downloaded += counts.posters + counts.backdrops + counts.logos
    // A show is not finished when its own poster is: the row under it is one picture per season,
    // and those pictures are the show's artwork too.
    if (entry.item.Type === "Series") {
      const seasons = await collectSeasons(entry.item.Id, match)
      job.posters += seasons
      job.downloaded += seasons
    }
  }

  /** Downloads already running for one title, so two asks cannot download the same picture twice. */
  const artworkRuns = new Map<string, Promise<void>>()

  /**
   * Download what a newly matched title is missing, in the background.
   *
   * A match is made on a Details page or by a job, and the title it identifies should have its
   * poster and backdrop the next time a screen draws it. This is the title's own artwork only -
   * poster, backdrop and wordmark - and never a season's: a show with twenty seasons would turn one
   * match into twenty downloads. *Fill missing artwork* still owns seasons, bulk repair and the
   * titles that were matched before this pass existed.
   *
   * Nothing is overwritten and nothing is awaited by the caller: the promise is returned so a
   * caller that wants to know when the pictures are on disk can wait for it, and a second ask for
   * the same title joins the first. A job that is running owns artwork for its own titles, so this
   * stands back while it works.
   */
  function fillArtwork(itemId: string): Promise<void> | null {
    if (job && (job.status === "running" || job.status === "paused")) return null
    const entry = options.entries().get(itemId)
    if (!entry || !candidate(entry)) return null
    const running = artworkRuns.get(itemId)
    if (running) return running
    const run = (async () => {
      await load()
      // Another client may have matched this title since the server started.
      const match = await options.metadata.knownMatch(metaItemOf(entry))
      if (!match) return
      await downloadArtwork(entry, match)
    })()
      .catch(() => {
        // A picture the provider could not give is not a failed match; the job asks again.
      })
      .finally(() => artworkRuns.delete(itemId))
    artworkRuns.set(itemId, run)
    return run
  }

  async function runJob() {
    if (!job) return
    running.busy = true
    try {
      while (job.index < job.ids.length) {
        if (job.status === "cancelled" || job.status === "failed") break
        if (job.status === "interrupted") break
        if (job.status === "paused") {
          await new Promise((resolve) => setTimeout(resolve, 400))
          continue
        }
        const id = job.ids[job.index]
        const entry = options.entries().get(id)
        job.index += 1
        job.done = job.index
        if (!entry || !candidate(entry)) {
          if (job.done % 10 === 0) await saveJob()
          continue
        }
        job.current = entry.item.Name || ""
        try {
          const known = await options.metadata.knownMatch(metaItemOf(entry))
          if (job.mode === "artwork") {
            // Artwork follows identification, never the other way round: the matcher is asked only
            // with its own confidence rules, and a title it will not commit itself to gets no
            // poster. Nothing here loosens a threshold or guesses an ambiguous title.
            let match = known
            if (!match && options.metadata.configured()) match = await options.metadata.match(metaItemOf(entry))
            if (match) {
              if (!known) job.matched += 1
              await collectArtwork(entry, match, job)
            }
          } else {
            let match = known
            if (!match && options.metadata.configured()) match = await options.metadata.match(metaItemOf(entry))
            if (match) {
              if (job.mode === "refresh") await options.metadata.refresh(match)
              else await options.metadata.details(match)
              if (await options.metadata.knownMatch(metaItemOf(entry))) job.matched += 1
              // A refresh of a show is a refresh of its episodes too: what the provider says about
              // each one is what the rows and the player name it with.
              if (job.mode === "refresh" && entry.item.Type === "Series") {
                const enriched = await enrichSeries(entry.item.Id)
                job.episodes += enriched.episodes
              }
              // The answer just fetched is the one every page should read from now on, so the
              // overlay is updated here rather than waiting for the next server start.
              await rememberFacts(entry)
              // A title this job has just identified is the same moment a page's automatic match
              // is: its missing poster and backdrop are downloaded now. The job does the work
              // rather than leaving it to `fillArtwork`, which stands back while a job runs.
              if (!known) {
                const counts = await downloadArtwork(entry, match)
                job.posters += counts.posters
                job.backdrops += counts.backdrops
                job.logos += counts.logos
                job.downloaded += counts.posters + counts.backdrops + counts.logos
              }
              if (job.mode === "repair" && !entry.art.primary && !artwork[entry.item.Id]?.poster) {
                const images = await options.metadata.images(match)
                const poster = images.posters[0]
                if (poster) {
                  await chooseArtwork(entry, "poster", poster.path)
                  job.downloaded += 1
                  job.posters += 1
                }
              }
            }
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          job.failed += 1
          job.failures.push({ id, name: entry.item.Name || "", reason })
          // A library of thousands of failures is not a list anyone reads; the first ones are kept.
          if (job.failures.length > 200) job.failures.shift()
          options.log(`Metadata job: ${entry.item.Name || id} failed: ${reason}`)
        }
        job.current = undefined
        if (job.done % 4 === 0) await saveJob()
      }
      if (job.status !== "cancelled" && job.status !== "interrupted") {
        job.status = "done"
        job.endedAt = new Date().toISOString()
      }
      await saveJob()
      // A job that ran to the end is where a wordmark becomes possible for a title it matched, and
      // a job that only fetched posters and backdrops leaves it in its name - so the titles still
      // missing one are asked for it now, rather than at the next scan. A cancelled or interrupted
      // job is not a reason to start a download nobody asked for.
      if (job.status === "done") void warmLogos()
    } finally {
      running.busy = false
    }
  }

  async function startJob(input: { mode?: string; scope?: string; ids?: string[] }) {
    await load()
    const mode = (["refresh", "identify", "repair", "artwork"] as const).includes(input.mode as ManageMode)
      ? (input.mode as ManageMode)
      : "refresh"
    if (!options.metadata.configured()) throw new Error("Add a TMDb API key on the server first.")
    if (job && (job.status === "running" || job.status === "paused")) {
      throw new Error("A metadata job is already running. Pause or cancel it first.")
    }
    const scope = (["all", "unmatched", "missing-poster", "missing-backdrop", "missing-artwork", "ids"] as const).includes(input.scope as ManageScope)
      ? (input.scope as ManageScope)
      : "all"
    const candidates = [...options.entries().values()].filter(candidate)
    let ids: string[]
    if (scope === "ids") {
      ids = (input.ids || []).filter((id) => options.entries().has(id))
    } else {
      const chosen: string[] = []
      for (const entry of candidates) {
        if (scope === "all") chosen.push(entry.item.Id)
        else if (scope === "unmatched") {
          if (!(await options.metadata.knownMatch(metaItemOf(entry)))) chosen.push(entry.item.Id)
        } else if (scope === "missing-poster") {
          if (!entry.art.primary && !artwork[entry.item.Id]?.poster) chosen.push(entry.item.Id)
        } else if (scope === "missing-backdrop") {
          if (!entry.art.backdrop && !artwork[entry.item.Id]?.backdrop) chosen.push(entry.item.Id)
        } else if (scope === "missing-artwork") {
          const hasPoster = Boolean(entry.art.primary || artwork[entry.item.Id]?.poster)
          const hasBackdrop = Boolean(entry.art.backdrop || artwork[entry.item.Id]?.backdrop)
          // A title's logo is artwork too: a library filled in before logos existed comes back
          // through this scope once, so its heroes draw wordmarks instead of names in type.
          const hasLogo = Boolean(entry.item.ImageTags?.Logo || artwork[entry.item.Id]?.logo)
          if (!hasPoster || !hasBackdrop || !hasLogo) chosen.push(entry.item.Id)
        }
      }
      ids = chosen
    }
    if (ids.length === 0) throw new Error("There is nothing in this library that needs that.")
    job = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      mode,
      scope,
      status: "running",
      total: ids.length,
      done: 0,
      matched: 0,
      failed: 0,
      downloaded: 0,
      posters: 0,
      backdrops: 0,
      logos: 0,
      episodes: 0,
      failures: [],
      startedAt: new Date().toISOString(),
      ids,
      index: 0,
    }
    await saveJob()
    void runJob()
    return publicJob()
  }

  async function control(action: string) {
    await load()
    if (!job) throw new Error("There is no metadata job to control.")
    if (action === "retry") {
      // A retry is a new job over the titles that failed, so the rest of the library is not walked
      // again just to reach them.
      if (job.status === "running" || job.status === "paused") {
        throw new Error("Stop the running job before retrying its failures.")
      }
      const ids = [...new Set(job.failures.map((failure) => failure.id))].filter((id) => options.entries().has(id))
      if (ids.length === 0) throw new Error("This job has no failures to try again.")
      return startJob({ mode: "artwork", scope: "ids", ids })
    }
    if (action === "pause" && job.status === "running") job.status = "paused"
    else if (action === "resume") {
      if (job.status === "paused") job.status = "running"
      else if (job.status === "interrupted" && job.index < job.ids.length) {
        job.status = "running"
        if (!running.busy) void runJob()
      }
    } else if (action === "cancel") {
      job.status = "cancelled"
      job.endedAt = new Date().toISOString()
    } else {
      throw new Error("That is not something a job can do.")
    }
    await saveJob()
    return publicJob()
  }

  /** Titles already tried this run, by name and year, so a rescan does not ask about them again. */
  const triedMatch = new Set<string>()
  let matchingNew = false

  /**
   * Gives every movie and show the library holds that has no match a try, one after another. A scan
   * runs this, so a newly added title is identified without anyone opening its page first. It uses
   * the matcher's usual confidence rules and leaves an unsure title for a person to match.
   */
  async function matchNew() {
    if (matchingNew || !options.metadata.configured()) return
    matchingNew = true
    try {
      for (const entry of [...options.entries().values()]) {
        if (!candidate(entry)) continue
        const key = `${entry.item.Id}|${entry.item.Name}|${entry.item.ProductionYear || ""}`
        if (triedMatch.has(key)) continue
        triedMatch.add(key)
        const item = metaItemOf(entry)
        try {
          if (await options.metadata.knownMatch(item)) continue
          await options.metadata.match(item)
        } catch {
          // A failed lookup is retried by the next server start, not by a tight loop.
        }
      }
    } finally {
      matchingNew = false
    }
  }

  async function refreshOne(entry: LibraryEntry) {
    const item = metaItemOf(entry)
    let match = await options.metadata.match(item)
    if (!match) throw new Error("This title is not matched to the provider, so there is nothing to refresh.")
    await options.metadata.refresh(match)
    await rememberFacts(entry)
    if (entry.item.Type === "Series") await enrichSeries(entry.item.Id).catch(() => null)
    return { match, status: await statusOf(entry) }
  }

  return {
    load,
    apply: effective,
    chosenFile,
    overview,
    list,
    statusOf,
    editView,
    saveEdit,
    resetEdit,
    imagesFor,
    chooseArtwork,
    fillArtwork,
    startJob,
    job: publicJob,
    control,
    refreshOne,
    matchNew,
    warmFacts,
    forgetFacts,
    warmLogos,
    logoFiles,
    forgetLogo,
    enrichSeries,
    warmSeries,
    warmSeasons,
    collectSeasons,
    forgetEpisodes,
    artifactDir: artDir,
  }
}

export type LibraryMeta = ReturnType<typeof createLibraryMeta>
