import { promises as fs } from "node:fs"
import path from "node:path"
import type { LibraryEntry, MediaItem } from "./mediaLibrary"
import type { ArtworkImage, MetaDetails, MetaMatch, MetadataProvider } from "./metadata"

/**
 * Metadata and artwork management: the library-wide view of what Miru knows about its titles, the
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

export type ManageMode = "refresh" | "identify" | "repair"
export type ManageScope = "all" | "unmatched" | "missing-poster" | "missing-backdrop" | "ids"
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
}

const TEXT_LIMIT = 4000
const YEAR_FLOOR = 1870
const YEAR_CEILING = 2200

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
  const jobFile = path.join(root, "job.json")
  const artDir = path.join(root, "art")

  let edits: Record<string, EditRecord> = {}
  let artwork: Record<string, ArtworkRecord> = {}
  let job: JobRecord | null = null
  let loaded = false

  async function readStored<T>(file: string, fallback: T): Promise<T> {
    try {
      const raw = JSON.parse(await fs.readFile(file, "utf8")) as T
      return raw && typeof raw === "object" ? raw : fallback
    } catch {
      return fallback
    }
  }

  async function writeStored(file: string, value: unknown) {
    await fs.mkdir(path.dirname(file), { recursive: true })
    const temporary = `${file}.tmp`
    await fs.writeFile(temporary, JSON.stringify(value), "utf8")
    await fs.rename(temporary, file).catch(() => {})
  }

  async function load() {
    if (loaded) return
    edits = await readStored<Record<string, EditRecord>>(editsFile, {})
    artwork = await readStored<Record<string, ArtworkRecord>>(artworkFile, {})
    job = await readStored<JobRecord | null>(jobFile, null)
    // A job that was running when the server stopped cannot be running now. Its progress is kept,
    // and the manager offers to continue it rather than pretending it finished.
    if (job && (job.status === "running" || job.status === "paused")) {
      job.status = "interrupted"
      job.endedAt = new Date().toISOString()
      await writeStored(jobFile, job)
    }
    loaded = true
  }

  function metaItemOf(entry: LibraryEntry) {
    const item = entry.item
    return {
      Id: item.Id,
      Name: item.Name,
      Type: item.Type,
      ProductionYear: item.ProductionYear,
      PremiereDate: item.PremiereDate,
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

  /** Chosen artwork, stamped into the image tags so the app's own URLs change with it. */
  function applyArtwork(item: MediaItem): MediaItem {
    const chosen = artwork[item.Id]
    if (!chosen) return item
    let next = item
    if (chosen.poster) next = { ...next, ImageTags: { ...(next.ImageTags || {}), Primary: chosen.poster.tag, Thumb: chosen.poster.tag } }
    if (chosen.backdrop) next = { ...next, BackdropImageTags: [chosen.backdrop.tag] }
    return next
  }

  function effective(item: MediaItem) {
    return applyArtwork(applyEdit(item))
  }

  /** The file to serve for a chosen poster or backdrop, or null to fall back to the library's own. */
  function chosenFile(itemId: string, kind: "poster" | "backdrop") {
    return artwork[itemId]?.[kind]?.file || null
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

  /** Every poster and backdrop the provider offers, and what is in use now. */
  async function imagesFor(entry: LibraryEntry) {
    const match = await options.metadata.knownMatch(metaItemOf(entry))
    if (!match) {
      return {
        configured: options.metadata.configured(),
        match: null,
        posters: [] as ArtworkImage[],
        backdrops: [] as ArtworkImage[],
        current: { poster: null, backdrop: null },
        local: { poster: Boolean(entry.art.primary), backdrop: Boolean(entry.art.backdrop) },
      }
    }
    const images = await options.metadata.images(match)
    const chosen = artwork[entry.item.Id]
    return {
      configured: true,
      match: { tmdbId: match.tmdbId, title: match.title, year: match.year, source: match.source },
      posters: images.posters,
      backdrops: images.backdrops,
      current: {
        poster: chosen?.poster?.path || null,
        backdrop: chosen?.backdrop?.path || null,
      },
      local: { poster: Boolean(entry.art.primary), backdrop: Boolean(entry.art.backdrop) },
    }
  }

  /**
   * Remember a chosen poster or backdrop, downloading it once. A choice outlives every refresh and
   * every rescan: it is a file of its own, named after the item, and nothing else writes there.
   * Passing null restores the library's own artwork.
   */
  async function chooseArtwork(entry: LibraryEntry, kind: "poster" | "backdrop", file: string | null) {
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
    }
    if (Object.keys(record).length === 0) delete artwork[itemId]
    else artwork[itemId] = record
    await writeStored(artworkFile, artwork)
    return imagesFor(entry)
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
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      current: job.current,
      message: job.message,
    }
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
          let match = await options.metadata.knownMatch(metaItemOf(entry))
          if (!match && options.metadata.configured()) match = await options.metadata.match(metaItemOf(entry))
          if (match) {
            if (job.mode === "refresh") await options.metadata.refresh(match)
            else await options.metadata.details(match)
            if (await options.metadata.knownMatch(metaItemOf(entry))) job.matched += 1
            if (job.mode === "repair" && !entry.art.primary && !artwork[entry.item.Id]?.poster) {
              const images = await options.metadata.images(match)
              const poster = images.posters[0]
              if (poster) {
                await chooseArtwork(entry, "poster", poster.path)
                job.downloaded += 1
              }
            }
          }
        } catch (error) {
          job.failed += 1
          options.log(`Metadata job: ${entry.item.Name || id} failed: ${error instanceof Error ? error.message : String(error)}`)
        }
        job.current = undefined
        if (job.done % 4 === 0) await saveJob()
      }
      if (job.status !== "cancelled" && job.status !== "interrupted") {
        job.status = "done"
        job.endedAt = new Date().toISOString()
      }
      await saveJob()
    } finally {
      running.busy = false
    }
  }

  async function startJob(input: { mode?: string; scope?: string; ids?: string[] }) {
    await load()
    const mode = (["refresh", "identify", "repair"] as const).includes(input.mode as ManageMode)
      ? (input.mode as ManageMode)
      : "refresh"
    if (!options.metadata.configured()) throw new Error("Add a TMDb API key on the server first.")
    if (job && (job.status === "running" || job.status === "paused")) {
      throw new Error("A metadata job is already running. Pause or cancel it first.")
    }
    const scope = (["all", "unmatched", "missing-poster", "missing-backdrop", "ids"] as const).includes(input.scope as ManageScope)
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

  async function refreshOne(entry: LibraryEntry) {
    const item = metaItemOf(entry)
    let match = await options.metadata.match(item)
    if (!match) throw new Error("This title is not matched to the provider, so there is nothing to refresh.")
    await options.metadata.refresh(match)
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
    startJob,
    job: publicJob,
    control,
    refreshOne,
    artifactDir: artDir,
  }
}

export type LibraryMeta = ReturnType<typeof createLibraryMeta>
