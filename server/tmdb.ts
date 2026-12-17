import { promises as fs } from "node:fs"
import path from "node:path"

/**
 * TMDb metadata for the Details pages.
 *
 * The library is built from file names and folder names, which is enough to watch something and
 * not enough to describe it: no cast, no studio, no rating, no synopsis. This module fills those
 * gaps from The Movie Database, without ever letting a failure reach a page - a title with no key,
 * no network or no match is simply a title with less to say.
 *
 * Three rules shape it:
 *
 *   - The key lives on the server. It comes from the environment or the settings file, is never
 *     sent to a browser, and never appears in a response.
 *   - Nothing is overwritten. A match the viewer chose is remembered as theirs and is never
 *     replaced by an automatic one; fields the library already knows are left alone.
 *   - Requests are paced and cached. Answers are written to disk and reused for weeks, lookups are
 *     serialised, and errors are remembered briefly so a broken network cannot turn into a request
 *     per page.
 */

export type MetaKind = "movie" | "tv"

export interface MetaItem {
  Id: string
  Name?: string
  Type?: string
  ProductionYear?: number
  PremiereDate?: string
  /** Identifiers a sidecar or scanner may have read. Providers use them only when present. */
  ProviderIds?: Record<string, string>
}

export interface MetaMatch {
  kind: MetaKind
  tmdbId: string
  title: string
  year?: number
  /** Who decided this match: the matcher, or the person looking at the page. */
  source: "auto" | "user"
  updatedAt: string
}

export interface MetaCredit {
  name: string
  role?: string
  photo?: string
  /** The provider's own identifier for the person, when it has one. */
  personId?: string
  /** The provider's own identifier for the character, when it has one. */
  characterId?: string
}

/**
 * One credit in a person's filmography, as the provider files it.
 *
 * `kind` and `tmdbId` are what a person page matches against the library: a local title is the
 * same work when its remembered match is this kind and this id, never when its name merely looks
 * alike. The role is the part the provider credits them with, and is only drawn when it states one.
 */
export interface MetaPersonCredit {
  kind: MetaKind
  tmdbId: string
  title: string
  year?: number
  role?: string
  poster?: string
  /** The provider's own ordering weight; never invented, and zero when it states none. */
  popularity: number
}

/** A person as the provider describes them: facts first, then the body of work. */
export interface MetaPerson {
  id: string
  name: string
  biography?: string
  birthday?: string
  deathday?: string
  placeOfBirth?: string
  /** Acting, Directing, Writing - the provider's own wording. */
  department?: string
  profile?: string
  profileImages?: string[]
  credits: MetaPersonCredit[]
  /** The most prominent credits, which is the row a profile opens with. */
  knownFor: MetaPersonCredit[]
}

/** A score with a named source, kept separate from the normalized ten-point rating. */
export interface MetaScore {
  source: string
  score: number
  max: number
}

/**
 * Where a piece of prose came from, and what reusing it requires.
 *
 * A provider that returns licensed text carries this beside it: stripping the licence from CC BY-SA
 * content is a licence violation, so the record travels with the text rather than being optional.
 */
export interface MetaAttribution {
  /** The site, e.g. `Wikipedia`. */
  source: string
  /** The article's own title, with its disambiguator. */
  title: string
  /** The reader-facing article URL. */
  url: string
  /** The licence name, e.g. `CC BY-SA 4.0`. */
  licence: string
  /** The licence's canonical URL. */
  licenceUrl: string
  /** The attribution wording a consumer must reproduce. */
  notice: string
  /** Whether a derivative work must carry the same licence. */
  shareAlike: boolean
  /** The revision the text was read from, when the provider reports one. */
  revisionId?: number
  revisionUrl?: string
}

/** A Wikipedia-style article a supplemental provider read its prose from. */
export interface MetaArticle {
  title: string
  url: string
  /** The Wikidata item the article is about, when it is known. */
  wikidataId?: string
  /** The section heading the plot text was read from, e.g. `Plot`. */
  plotHeading?: string
  attribution: MetaAttribution
}

export interface MetaEpisode {
  name?: string
  overview?: string
  still?: string
  airDate?: string
  runtime?: number
  rating?: number
  /** Guest stars and the cast the provider lists for this one episode. */
  cast?: MetaCredit[]
  /** The provider's own episode identifier, when it has one. */
  id?: string
  /** The season the provider filed this episode under, exactly as it stated it. */
  season?: number
  /** The episode number, when the provider gives it one; specials often have none. */
  episode?: number
  /** The provider's episode type, e.g. `regular`, `significant_special`. */
  type?: string
  /** Scheduled air time, when the provider reports one. */
  airTime?: string
  /** The provider's page for the episode. */
  url?: string
  /** A source image URL. Reported only; never downloaded or adopted as artwork. */
  image?: string
}

export interface MetaDetails {
  overview?: string
  tagline?: string
  releaseDate?: string
  runtime?: number
  rating?: number
  votes?: number
  certification?: string
  status?: string
  countries?: string[]
  languages?: string[]
  companies?: string[]
  genres?: string[]
  directors?: string[]
  writers?: string[]
  producers?: string[]
  cast?: MetaCredit[]
  seasons?: number
  episodes?: number
  /** Wikidata and similar providers can expose these beside the common fields. */
  originalTitle?: string
  aliases?: string[]
  externalIds?: Record<string, string>
  /** The source of `rating`, when the provider can identify it. */
  ratingSource?: string
  /** Raw sourced scores, when their scale is known but not necessarily ten points. */
  reviewScores?: MetaScore[]
  /** Episodes of a season the page asked for, keyed `${season}:${episode}`. */
  episodeMap?: Record<string, MetaEpisode>
  /**
   * Supplemental prose, kept apart from `overview` so a licensed summary is never mistaken for the
   * primary provider's synopsis.
   */
  synopsis?: string
  /** A plot or premise section, when the article has one that is not the lead. */
  plot?: string
  /** The article `synopsis` and `plot` were read from, with its attribution. */
  article?: MetaArticle
  /** How sure the provider was of the article it read, when it identified one. */
  matchConfidence?: number
  /** Broadcasters and streaming services, kept apart from production companies. */
  networks?: string[]
  /** When the title's run ended, when the provider states it. */
  endDate?: string
  /** The title's own site, when the provider reports one. */
  homepage?: string
  /**
   * Image URLs a provider reports without TUVO adopting them. Reported for evaluation only: never
   * downloaded, cached, displayed or chosen, because providing a URL is not a licence.
   */
  sourceImages?: string[]
}

export interface MetaTrailer {
  name: string
  url: string
  official: boolean
  language?: string
}

/**
 * A collection's own record: what the provider says a series of films is.
 *
 * `overview` is the provider's own prose, or the empty string when it wrote none. It is never filled
 * in from a member film's synopsis: that describes one film, and presenting it as the account of the
 * whole series would be making something up rather than reporting what the provider holds.
 */
export interface MetaCollection {
  /** The provider's own id for the collection, which is what a film's answer names. */
  id: string
  name: string
  overview: string
  /** The collection's own poster, when the provider holds one. */
  poster?: string
  /** The collection's own backdrop, when the provider holds one. */
  backdrop?: string
}

export interface MetaResult {
  /** Whether a key is configured at all, so the page can explain why nothing is shown. */
  configured: boolean
  match: MetaMatch | null
  details: MetaDetails | null
  /** The kind the item was matched as, which is what a correction has to keep. */
  kind: MetaKind
}

export interface ArtworkImage {
  /** The provider's file path, e.g. `/abc123.jpg`. */
  path: string
  width: number
  height: number
  language?: string
  votes: number
}

export interface MetaCandidate {
  tmdbId: string
  kind: MetaKind
  title: string
  year?: number
  poster?: string
  overview?: string
}

const TMDB = "https://api.themoviedb.org/3"
export const IMAGE = "https://image.tmdb.org/t/p"
const DAY = 24 * 60 * 60 * 1000
/** Metadata changes slowly; a month of cache is a month of no quota spent on the same title. */
const DETAIL_TTL = 30 * DAY
/** A failed lookup is retried later, but not on every page view while the network is down. */
const FAILURE_TTL = 10 * 60 * 1000
const MIN_GAP_MS = 120
const CONCURRENCY = 2

interface CacheEntry<T> {
  at: number
  value: T
}

interface MovieAnswer {
  id: number
  title?: string
  original_title?: string
  overview?: string
  tagline?: string
  release_date?: string
  runtime?: number
  vote_average?: number
  vote_count?: number
  status?: string
  poster_path?: string | null
  backdrop_path?: string | null
  genres?: { id: number; name: string }[]
  production_companies?: { name?: string }[]
  production_countries?: { iso_3166_1?: string; name?: string }[]
  spoken_languages?: { english_name?: string; name?: string }[]
  credits?: { cast?: CastAnswer[]; crew?: CrewAnswer[] }
  release_dates?: { results?: { iso_3166_1?: string; release_dates?: { certification?: string; type?: number }[] }[] }
  videos?: { results?: VideoAnswer[] }
}

/**
 * What `/collection/{id}` answers, as far as a collection page reads it.
 *
 * A film's answer carries `belongs_to_collection`, but only its id, its name and its artwork: the
 * prose about the series lives on the collection's own record, which is a separate request. Those
 * are the fields this server keeps; the rest of the answer (the parts list, the translations) is
 * not read by anything and is not stored.
 */
interface CollectionAnswer {
  id?: number
  name?: string
  overview?: string
  poster_path?: string | null
  backdrop_path?: string | null
}

interface ShowAnswer {
  id: number
  name?: string
  original_name?: string
  overview?: string
  tagline?: string
  first_air_date?: string
  episode_run_time?: number[]
  vote_average?: number
  vote_count?: number
  status?: string
  number_of_seasons?: number
  number_of_episodes?: number
  genres?: { id: number; name: string }[]
  production_companies?: { name?: string }[]
  production_countries?: { iso_3166_1?: string; name?: string }[]
  spoken_languages?: { english_name?: string; name?: string }[]
  credits?: { cast?: CastAnswer[]; crew?: CrewAnswer[] }
  content_ratings?: { results?: { iso_3166_1?: string; rating?: string }[] }
  videos?: { results?: VideoAnswer[] }
}

interface VideoAnswer {
  key?: string
  name?: string
  site?: string
  type?: string
  official?: boolean
  iso_639_1?: string
  published_at?: string
}

interface VideoListAnswer {
  results?: VideoAnswer[]
}

interface CastAnswer {
  /** The provider's own person id, which is what a cast card opens. */
  id?: number
  name?: string
  character?: string
  profile_path?: string | null
  order?: number
}

interface CrewAnswer {
  name?: string
  job?: string
  profile_path?: string | null
}

interface PersonCreditAnswer {
  id: number
  media_type?: string
  genre_ids?: number[]
  title?: string
  name?: string
  character?: string
  release_date?: string
  first_air_date?: string
  poster_path?: string | null
  popularity?: number
}

interface PersonAnswer {
  id: number
  name?: string
  biography?: string
  birthday?: string | null
  deathday?: string | null
  place_of_birth?: string | null
  known_for_department?: string
  profile_path?: string | null
  combined_credits?: { cast?: PersonCreditAnswer[] }
}

interface PersonImagesAnswer {
  profiles?: { file_path?: string | null; vote_average?: number; width?: number }[]
}

interface SeasonAnswer {
  /** The season's own poster, which is what makes one season's shelf differ from the next. */
  poster_path?: string | null
  episodes?: {
    episode_number?: number
    name?: string
    overview?: string
    still_path?: string | null
    air_date?: string
    runtime?: number
    vote_average?: number
    guest_stars?: CastAnswer[]
  }[]
}

interface ImageAnswer {
  file_path?: string | null
  width?: number
  height?: number
  iso_639_1?: string | null
  vote_average?: number
  vote_count?: number
}

interface ImagesAnswer {
  posters?: ImageAnswer[]
  backdrops?: ImageAnswer[]
  logos?: ImageAnswer[]
}

interface SearchAnswer {
  results?: {
    id: number
    media_type?: string
    title?: string
    name?: string
    release_date?: string
    first_air_date?: string
    poster_path?: string | null
    overview?: string
  }[]
}

/** What `/find/{external_id}` answers: the provider's own record for a TVDb or IMDb id. */
interface FindAnswer {
  movie_results?: { id?: number; title?: string; release_date?: string }[]
  tv_results?: { id?: number; name?: string; first_air_date?: string }[]
}

/** A title's name reduced to what two sources can agree on. */
export function normalizeTitle(value: string) {
  return value
    .toLowerCase()
    .replace(/\(\s*\d{4}\s*\)/g, " ")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
}

function yearOfDate(value?: string) {
  const match = /^(\d{4})/.exec(value || "")
  return match ? Number(match[1]) : undefined
}

/**
 * How alike a candidate is to what the library has. A year that agrees is worth more than a name
 * that almost agrees, because a remake and its original share a name and nothing else.
 */
export function matchScore(candidate: { title?: string; year?: number }, wanted: { title: string; year?: number }) {
  const left = normalizeTitle(candidate.title || "")
  const right = normalizeTitle(wanted.title)
  if (!left || !right) return 0
  let score = 0
  if (left === right) score += 6
  else if (left.startsWith(right) || right.startsWith(left)) score += 3
  else if (left.includes(right) || right.includes(left)) score += 1
  if (candidate.year && wanted.year) {
    const gap = Math.abs(candidate.year - wanted.year)
    if (gap === 0) score += 4
    else if (gap === 1) score += 1
    else if (gap > 2) score -= 4
  } else if (candidate.year || wanted.year) {
    score += 1
  }
  return score
}

/** A score at which the matcher may act on its own, rather than leaving it to the viewer. */
export const CONFIDENT_SCORE = 8

/**
 * The one answer a television title without a year can rest on.
 *
 * The score needs a year to reach its threshold, and a show's folder usually has none: `Severance`
 * is a folder, not `Severance (2022)`, so the year evidence never arrives and an exact name tops out
 * below it. This does not lower the threshold - it asks a different question of the provider's own
 * ranked search: is there exactly one result whose name is this name? Two shows of one name (a
 * remake, a local version, a spin-off filed under the same title) make two, and two is a question
 * for the viewer, so the title stays unmatched exactly as before.
 */
export function soleExactTitle(candidates: MetaCandidate[], title: string) {
  const wanted = normalizeTitle(title)
  if (!wanted) return null
  const exact = candidates.filter((candidate) => normalizeTitle(candidate.title || "") === wanted)
  return exact.length === 1 ? exact[0] : null
}

function kindOf(item: MetaItem): MetaKind {
  return item.Type === "Series" ? "tv" : "movie"
}

function episodeKey(season: number, episode: number) {
  return `${season}:${episode}`
}

interface Options {
  cacheDir: string
  apiKey: () => string
  log: (message: string) => void
  /**
   * Told once when the matcher commits to a title by itself, after the match is saved. The manager
   * uses it to download the artwork the title is missing; it runs beside the answer, never in it.
   */
  onAutoMatch?: (item: MetaItem, match: MetaMatch) => void
}

/**
 * The client itself: one request at a time through a small gate, so a page of titles cannot flood
 * the provider, and every answer written to disk so the next page opens without a request at all.
 */
export function createMetadata(options: Options) {
  const root = path.join(options.cacheDir, "meta")
  const matchesFile = path.join(root, "matches.json")
  const failures = new Map<string, number>()
  const inFlight = new Map<string, Promise<unknown>>()
  // Details already read from disk, so a manager listing a thousand titles does not read a
  // thousand files for the same answer. Cleared whenever a title is refreshed or forgotten.
  const peeked = new Map<string, MetaDetails | null>()
  let matches: Record<string, MetaMatch> | null = null
  let active = 0
  let lastStart = 0
  const waiting: (() => void)[] = []

  async function readJson<T>(file: string): Promise<CacheEntry<T> | null> {
    try {
      const raw = JSON.parse(await fs.readFile(file, "utf8")) as CacheEntry<T>
      if (typeof raw?.at !== "number") return null
      return raw
    } catch {
      return null
    }
  }

  async function writeJson(file: string, value: unknown) {
    await fs.mkdir(path.dirname(file), { recursive: true })
    const temporary = `${file}.tmp`
    await fs.writeFile(temporary, JSON.stringify(value), "utf8")
    await fs.rename(temporary, file).catch(() => {})
  }

  /** The gate every request passes: at most a couple at once, and never back to back. */
  async function gate<T>(run: () => Promise<T>): Promise<T> {
    if (active >= CONCURRENCY) await new Promise<void>((resolve) => waiting.push(resolve))
    active += 1
    const wait = Math.max(0, lastStart + MIN_GAP_MS - Date.now())
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
    lastStart = Date.now()
    try {
      return await run()
    } finally {
      active -= 1
      waiting.shift()?.()
    }
  }

  async function api<T>(pathname: string, params: Record<string, string> = {}): Promise<T> {
    const key = options.apiKey().trim()
    if (!key) throw new Error("No TMDb key is set.")
    const url = new URL(`${TMDB}${pathname}`)
    url.searchParams.set("api_key", key)
    url.searchParams.set("language", "en-US")
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)

    const attempt = async (tries: number): Promise<T> => {
      const response = await fetch(url, { signal: AbortSignal.timeout(9000) })
      if (response.status === 429 && tries > 0) {
        await new Promise((resolve) => setTimeout(resolve, 1500))
        return attempt(tries - 1)
      }
      if (response.status >= 500 && tries > 0) {
        await new Promise((resolve) => setTimeout(resolve, 700))
        return attempt(tries - 1)
      }
      if (!response.ok) throw new Error(`TMDb answered ${response.status}.`)
      return (await response.json()) as T
    }
    return gate(() => attempt(1))
  }

  /**
   * Where one cached answer lives. Windows refuses a colon in a file name, so a key's separators
   * become dashes before anything else is escaped: a key still names one file, and only one.
   */
  function fileFor(key: string) {
    return path.join(root, `${key.replace(/:/g, "-").replace(/[^a-z0-9.-]+/gi, "_")}.json`)
  }

  /** Forget one answer, so the next read asks the provider again. */
  async function drop(key: string) {
    failures.delete(key)
    peeked.delete(key)
    await fs.rm(fileFor(key), { force: true }).catch(() => {})
  }

  /** One cached answer: served from disk while fresh, fetched once when it is not. */
  async function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
    const failedAt = failures.get(key) || 0
    if (Date.now() - failedAt < FAILURE_TTL) throw new Error("The last lookup failed; trying again later.")
    const file = fileFor(key)
    const stored = await readJson<T>(file)
    if (stored && Date.now() - stored.at < ttl) return stored.value

    const pending = inFlight.get(key) as Promise<T> | undefined
    if (pending) return pending
    const run = (async () => {
      try {
        const value = await load()
        await writeJson(file, { at: Date.now(), value })
        failures.delete(key)
        return value
      } catch (error) {
        failures.set(key, Date.now())
        throw error
      } finally {
        inFlight.delete(key)
      }
    })()
    inFlight.set(key, run)
    return run
  }

  async function loadMatches() {
    if (matches) return matches
    try {
      const raw = JSON.parse(await fs.readFile(matchesFile, "utf8")) as Record<string, MetaMatch>
      matches = raw && typeof raw === "object" ? raw : {}
    } catch {
      matches = {}
    }
    return matches
  }

  async function saveMatches(next: Record<string, MetaMatch>) {
    matches = next
    await writeJson(matchesFile, next)
  }

  function keyFor(item: MetaItem) {
    return `${kindOf(item)}:${item.Id}`
  }

  /** What the matcher would call this title, from what the library already knows. */
  function queryOf(item: MetaItem) {
    return {
      title: (item.Name || "").trim(),
      year: item.ProductionYear || yearOfDate(item.PremiereDate),
    }
  }

  async function searchKind(kind: MetaKind, title: string, year?: number): Promise<MetaCandidate[]> {
    if (!title) return []
    const answer = await cached<SearchAnswer>(`search:${kind}:${normalizeTitle(title)}:${year || ""}`, 7 * DAY, () =>
      api<SearchAnswer>(kind === "movie" ? "/search/movie" : "/search/tv", {
        query: title,
        ...(year ? (kind === "movie" ? { year: String(year) } : { first_air_date_year: String(year) }) : {}),
      }),
    )
    return (answer.results || []).slice(0, 12).map((hit) => {
      const date = hit.release_date || hit.first_air_date || ""
      return {
        tmdbId: String(hit.id),
        kind,
        title: hit.title || hit.name || "",
        year: yearOfDate(date),
        poster: hit.poster_path ? `${IMAGE}/w342${hit.poster_path}` : undefined,
        overview: hit.overview || undefined,
      }
    })
  }

  function castOf(answer: { credits?: { cast?: CastAnswer[] } }): MetaCredit[] {
    return (answer.credits?.cast || [])
      .slice()
      .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
      .slice(0, 20)
      .filter((person) => person.name)
      .map((person) => ({
        name: String(person.name),
        role: person.character || undefined,
        photo: person.profile_path ? `${IMAGE}/w185${person.profile_path}` : undefined,
        personId: person.id ? String(person.id) : undefined,
      }))
  }

  /** One episode's own guest stars, in the provider's billing order. */
  function guestCast(list?: CastAnswer[]): MetaCredit[] | undefined {
    const cast = castOf({ credits: { cast: list } })
    return cast.length ? cast : undefined
  }

  function crewJobs(answer: { credits?: { crew?: CrewAnswer[] } }, jobs: string[]): string[] {
    const names = (answer.credits?.crew || [])
      .filter((person) => person.job && jobs.includes(person.job))
      .map((person) => person.name)
      .filter((name): name is string => Boolean(name))
    return [...new Set(names)]
  }

  function namesOf(list?: { name?: string }[]) {
    return [...new Set((list || []).map((entry) => entry.name).filter((name): name is string => Boolean(name)))]
  }

  function movieDetails(answer: MovieAnswer): MetaDetails {
    {
      const us = (answer.release_dates?.results || []).find((entry) => entry.iso_3166_1 === "US")
      const certification = (us?.release_dates || []).map((entry) => entry.certification).find((value) => Boolean(value))
      return {
        overview: answer.overview || undefined,
        tagline: answer.tagline || undefined,
        releaseDate: answer.release_date || undefined,
        runtime: answer.runtime || undefined,
        rating: answer.vote_average || undefined,
        votes: answer.vote_count || undefined,
        certification: certification || undefined,
        status: answer.status || undefined,
        countries: namesOf(answer.production_countries),
        languages: (answer.spoken_languages || [])
          .map((language) => language.english_name || language.name)
          .filter((name): name is string => Boolean(name)),
        companies: namesOf(answer.production_companies),
        genres: namesOf(answer.genres),
        directors: crewJobs(answer, ["Director"]),
        writers: crewJobs(answer, ["Screenplay", "Writer", "Story", "Teleplay"]),
        producers: crewJobs(answer, ["Producer", "Executive Producer"]),
        cast: castOf(answer),
      }
    }
  }

  function showDetails(answer: ShowAnswer): MetaDetails {
    const rating = (answer.content_ratings?.results || []).find((entry) => entry.iso_3166_1 === "US")?.rating
    return {
      overview: answer.overview || undefined,
      tagline: answer.tagline || undefined,
      releaseDate: answer.first_air_date || undefined,
      runtime: answer.episode_run_time?.[0] || undefined,
      rating: answer.vote_average || undefined,
      votes: answer.vote_count || undefined,
      certification: rating || undefined,
      status: answer.status || undefined,
      countries: namesOf(answer.production_countries),
      languages: (answer.spoken_languages || [])
        .map((language) => language.english_name || language.name)
        .filter((name): name is string => Boolean(name)),
      companies: namesOf(answer.production_companies),
      genres: namesOf(answer.genres),
      directors: crewJobs(answer, ["Director"]),
      writers: crewJobs(answer, ["Writer", "Screenplay", "Story"]),
      producers: crewJobs(answer, ["Producer", "Executive Producer"]),
      cast: castOf(answer),
      seasons: answer.number_of_seasons || undefined,
      episodes: answer.number_of_episodes || undefined,
    }
  }

  /**
   * A person, and the body of work the provider files under them.
   *
   * One cached answer serves the whole page: the biography, the dates, the portrait and the
   * `combined_credits` list it carries. Nothing here decides what the library holds - a credit is
   * the provider's fact about a career, not a promise that the title can be played - and the
   * server matches it against the remembered matches before the page ever sees it.
   */
  function personOf(answer: PersonAnswer, profileImages: string[] = []): MetaPerson {
    const seen = new Set<string>()
    const credits: MetaPersonCredit[] = []
    const rows = (answer.combined_credits?.cast || []).slice().sort((a, b) => (b.popularity || 0) - (a.popularity || 0))
    for (const credit of rows) {
      const kind: MetaKind | null = credit.media_type === "movie" ? "movie" : credit.media_type === "tv" ? "tv" : null
      const title = credit.title || credit.name
      if (!kind || !title) continue
      const key = `${kind}:${credit.id}`
      if (seen.has(key)) continue
      seen.add(key)
      const date = credit.release_date || credit.first_air_date || ""
      credits.push({
        kind,
        tmdbId: String(credit.id),
        title,
        year: yearOfDate(date),
        role: credit.character || undefined,
        poster: credit.poster_path ? `${IMAGE}/w342${credit.poster_path}` : undefined,
        popularity: credit.popularity || 0,
      })
    }
    // TMDb mixes talk shows into a person's combined TV credits. Keep the full filmography
    // available, but limit the prominent "Known for" shelf to films and scripted TV credits.
    const knownForKeys = new Set(rows
      .filter((credit) => credit.media_type === "movie" || (credit.media_type === "tv" && !credit.genre_ids?.includes(10767)))
      .map((credit) => `${credit.media_type}:${credit.id}`))
    return {
      id: String(answer.id),
      name: answer.name || "",
      biography: answer.biography?.trim() || undefined,
      birthday: answer.birthday || undefined,
      deathday: answer.deathday || undefined,
      placeOfBirth: answer.place_of_birth || undefined,
      department: answer.known_for_department || undefined,
      profile: answer.profile_path ? `${IMAGE}/w342${answer.profile_path}` : undefined,
      profileImages,
      credits,
      knownFor: credits.filter((credit) => knownForKeys.has(`${credit.kind}:${credit.tmdbId}`)).slice(0, 40),
    }
  }

  async function personById(id: string): Promise<MetaPerson | null> {
    if (!/^\d+$/.test(id)) return null
    const [answer, images] = await Promise.all([
      cached<PersonAnswer>(`person:${id}`, DETAIL_TTL, () =>
        api<PersonAnswer>(`/person/${id}`, { append_to_response: "combined_credits" }),
      ),
      cached<PersonImagesAnswer>(`person-images:${id}`, DETAIL_TTL, () =>
        api<PersonImagesAnswer>(`/person/${id}/images`).catch(() => ({ profiles: [] })),
      ),
    ])
    const profileImages = (images.profiles || [])
      .filter((image) => image.file_path && image.file_path !== answer.profile_path)
      .sort((a, b) => (b.vote_average || 0) - (a.vote_average || 0) || (b.width || 0) - (a.width || 0))
      .slice(0, 8)
      .map((image) => `${IMAGE}/w342${image.file_path}`)
    return personOf(answer, profileImages)
  }

  /**
   * A matched title's details, from the cache while it is fresh. `fresh` throws the cached copy away
   * first, which is what a metadata refresh is.
   */
  async function detailsOf(match: MetaMatch, fresh = false): Promise<MetaDetails> {
    if (match.kind === "movie") {
      if (fresh) await drop(`movie:${match.tmdbId}`)
      const answer = await cached<MovieAnswer>(`movie:${match.tmdbId}`, DETAIL_TTL, () =>
        api<MovieAnswer>(`/movie/${match.tmdbId}`, { append_to_response: "credits,release_dates" }),
      )
      const details = movieDetails(answer)
      peeked.set(`movie:${match.tmdbId}`, details)
      return details
    }
    if (fresh) await drop(`tv:${match.tmdbId}`)
    const answer = await cached<ShowAnswer>(`tv:${match.tmdbId}`, DETAIL_TTL, () =>
      api<ShowAnswer>(`/tv/${match.tmdbId}`, { append_to_response: "credits,content_ratings" }),
    )
    const details = showDetails(answer)
    peeked.set(`tv:${match.tmdbId}`, details)
    return details
  }

  /** Save one match, so every later read - the manager, the details page - sees it. */
  async function rememberMatch(item: MetaItem, found: MetaMatch) {
    await saveMatches({ ...(await loadMatches()), [keyFor(item)]: found })
    // A newly matched title is the moment the artwork store is told about it. The call is not
    // awaited: a page waits for its match, never for a picture. A listener that throws is not a
    // reason to lose the match.
    try {
      options.onAutoMatch?.(item, found)
    } catch {
      // The next page, job or scan asks again.
    }
    return found
  }

  /** Fetch the synopsis and the artwork list a match will need, without failing the match. */
  async function warmMatch(found: MetaMatch) {
    await detailsOf(found).catch(() => null)
    await artwork(found).catch(() => null)
  }

  /**
   * A match the library already knows: Sonarr/Radarr write the provider id into the NFO or the
   * folder name, so no title search is needed. A TMDb id is the provider's own key and is taken as
   * given once its details answer; a TVDb or IMDb id is resolved through TMDb's find endpoint. The
   * details and the artwork list are fetched once, so the page that opens next has its synopsis and
   * its posters ready.
   */
  async function matchFromIds(item: MetaItem, kind: MetaKind): Promise<MetaMatch | null> {
    const ids = item.ProviderIds || {}
    const tmdbId = String(ids.tmdb || "").trim()
    if (/^\d+$/.test(tmdbId)) {
      const found: MetaMatch = {
        kind,
        tmdbId,
        title: (item.Name || "").trim(),
        year: queryOf(item).year,
        source: "auto",
        updatedAt: new Date().toISOString(),
      }
      if (options.apiKey().trim()) {
        try {
          await detailsOf(found)
        } catch (error) {
          // A 404 means the id is not this kind of title; a network failure is not evidence
          // against it, so the match is still kept.
          if (/404/.test(error instanceof Error ? error.message : "")) return null
        }
      }
      await rememberMatch(item, found)
      if (options.apiKey().trim()) await artwork(found).catch(() => null)
      return found
    }
    if (!options.apiKey().trim()) return null
    const external: [string, string][] = [
      ["tvdb", String(ids.tvdb || "").trim()],
      ["imdb", String(ids.imdb || "").trim()],
    ]
    for (const [source, value] of external) {
      if (!value) continue
      try {
        const answer = await cached<FindAnswer>(`find:${source}:${value}`, DETAIL_TTL, () =>
          api<FindAnswer>(`/find/${encodeURIComponent(value)}`, { external_source: `${source}_id` }),
        )
        const movie = kind === "movie" ? answer.movie_results?.[0] : undefined
        const show = kind === "tv" ? answer.tv_results?.[0] : undefined
        const hit = movie || show
        if (!hit?.id) continue
        const found: MetaMatch = {
          kind,
          tmdbId: String(hit.id),
          title: (movie ? movie.title : show?.name) || (item.Name || "").trim(),
          year: yearOfDate(movie ? movie.release_date : show?.first_air_date) || queryOf(item).year,
          source: "auto",
          updatedAt: new Date().toISOString(),
        }
        await rememberMatch(item, found)
        await warmMatch(found)
        return found
      } catch {
        // An unknown or malformed id is not a reason to stop: the next id, then the title search,
        // may still identify the title.
      }
    }
    return null
  }

  /**
   * The match for an item: the viewer's own if they made one, the remembered automatic one if it is
   * still the best answer, and otherwise a fresh lookup that is only saved when it is confident.
   */
  async function matchFor(item: MetaItem): Promise<MetaMatch | null> {
    const store = await loadMatches()
    // A remembered match - the viewer's or the matcher's - is the answer. It is only ever replaced
    // by choosing another one, never by looking again.
    const remembered = store[keyFor(item)]
    if (remembered) return remembered
    const kind = kindOf(item)
    // Sonarr/Radarr already identified the title: the NFO or the folder name carries the id, so
    // the match is locked in before any title search is made.
    const fromIds = await matchFromIds(item, kind)
    if (fromIds) return fromIds
    if (!options.apiKey().trim()) return null

    const { title, year } = queryOf(item)
    if (!title) return null
    let candidates = await searchKind(kind, title, year)
    // The provider's year filter is strict: a film filed a year off from the library's name finds
    // nothing at all. Ask again without it, and let the scoring weigh the years.
    if (candidates.length === 0 && year) candidates = await searchKind(kind, title)
    const scored = candidates
      .map((candidate) => ({ candidate, score: matchScore(candidate, { title, year }) }))
      .sort((a, b) => b.score - a.score)
    const best = scored[0]
    const wanted = normalizeTitle(title)
    const exactTitle = Boolean(best && normalizeTitle(best.candidate.title || "") === wanted)
    const closeYear = Boolean(best?.candidate.year && year && Math.abs(best.candidate.year - year) <= 1)
    // A year the library gave is evidence and is never set aside; only a show with none may rest on
    // the provider's search holding one result of exactly this name.
    const withoutYear = !year ? soleExactTitle(candidates, title) : null
    // A normalized title that matches exactly, with a release year within one year, is the same
    // title to the provider: a colon or a hyphen is not a different work, and a one-year gap is how
    // a festival premiere and a wide release are filed. The confident score still covers the exact
    // year; this is the one extra case it accepts.
    if (!withoutYear && (!best || (best.score < CONFIDENT_SCORE && !(exactTitle && closeYear)))) return null
    const accepted = withoutYear || best.candidate

    const found: MetaMatch = {
      kind,
      tmdbId: accepted.tmdbId,
      title: accepted.title,
      year: accepted.year,
      source: "auto",
      updatedAt: new Date().toISOString(),
    }
    await rememberMatch(item, found)
    return found
  }

  /**
   * What is already on disk for a match, with no request at all. The manager lists thousands of
   * titles at once and cannot ask the provider about each of them, so a title counts as having
   * metadata only when its details have been fetched.
   */
  async function peekDetails(match: MetaMatch): Promise<MetaDetails | null> {
    const key = `${match.kind}:${match.tmdbId}`
    const remembered = peeked.get(key)
    if (remembered !== undefined) return remembered
    const stored = await readJson<MovieAnswer | ShowAnswer>(fileFor(key))
    const answer = stored
      ? match.kind === "movie"
        ? movieDetails(stored.value as MovieAnswer)
        : showDetails(stored.value as ShowAnswer)
      : null
    peeked.set(key, answer)
    return answer
  }

  /**
   * Every poster, backdrop and logo the provider offers for a matched title.
   *
   * A logo is the title's own wordmark, which is what a screen draws in place of its name in type.
   * It is language-dependent, so the logos are ordered before the app ever sees them: the English
   * wordmark first, then a textless one, then anything the provider returned for another language.
   * The request already narrows the answer to English and textless artwork, so a title without an
   * English logo still offers its textless one rather than none at all.
   */
  async function artwork(match: MetaMatch): Promise<{ posters: ArtworkImage[]; backdrops: ArtworkImage[]; logos: ArtworkImage[] }> {
    const answer = await cached<ImagesAnswer>(`images:${match.kind}:${match.tmdbId}`, DETAIL_TTL, () =>
      api<ImagesAnswer>(`/${match.kind === "movie" ? "movie" : "tv"}/${match.tmdbId}/images`, {
        include_image_language: "en,null",
      }),
    )
    const shape = (list: ImageAnswer[] = []) =>
      list
        .filter((image) => image.file_path)
        .map((image) => ({
          path: String(image.file_path),
          width: image.width || 0,
          height: image.height || 0,
          language: image.iso_639_1 || undefined,
          votes: image.vote_count || 0,
        }))
        .sort((a, b) => b.votes - a.votes || b.width - a.width)
    const rank = (image: ArtworkImage) => (image.language === "en" ? 0 : image.language ? 2 : 1)
    const logos = shape(answer.logos).sort((a, b) => rank(a) - rank(b) || b.votes - a.votes || b.width - a.width)
    return { posters: shape(answer.posters), backdrops: shape(answer.backdrops), logos }
  }

  /**
   * One collection's own record: its name and the prose about the series.
   *
   * A film's answer names the collection it belongs to and says nothing about it, so the synopsis a
   * collection page could show is only ever on the collection's record, one request away. It is
   * asked for once and kept for the same month a film's answer is kept, in `collection-<id>.json`
   * beside the films' answers, so opening the collection afterwards costs no request at all. A
   * collection the provider does not know, or a provider that cannot be reached, is `null` rather
   * than an empty record: a page shows prose only when the provider actually wrote some.
   */
  async function collectionById(tmdbId: string): Promise<MetaCollection | null> {
    const id = String(tmdbId || "").trim()
    if (!id) return null
    try {
      const answer = await cached<CollectionAnswer>(`collection:${id}`, DETAIL_TTL, () =>
        api<CollectionAnswer>(`/collection/${encodeURIComponent(id)}`),
      )
      return {
        id: String(answer.id || id),
        name: (answer.name || "").trim(),
        overview: (answer.overview || "").trim(),
        poster: answer.poster_path ? `${IMAGE}/w342${answer.poster_path}` : undefined,
        backdrop: answer.backdrop_path ? `${IMAGE}/w780${answer.backdrop_path}` : undefined,
      }
    } catch (error) {
      // A collection nobody has described is not a failure worth a page: the collection is drawn
      // without prose and the lookup is retried after the client's own failure window.
      options.log(`Collection ${id} could not be read: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  return {
    configured: () => Boolean(options.apiKey().trim()),

    /** Trailer videos for a title, separate from its cached descriptive metadata. */
    async trailers(item: MetaItem): Promise<MetaTrailer[]> {
      if (!options.apiKey().trim()) return []
      const match = await matchFor(item)
      if (!match) return []
      const endpoint = match.kind === "movie" ? "movie" : "tv"
      const answer = await cached<VideoListAnswer>(`videos:${match.kind}:${match.tmdbId}`, DETAIL_TTL, () =>
        api<VideoListAnswer>(`/${endpoint}/${match.tmdbId}/videos`),
      )
      return (answer.results || [])
        .filter((video) => video.site?.toLowerCase() === "youtube" && video.type?.toLowerCase() === "trailer" && /^[A-Za-z0-9_-]{6,}$/.test(video.key || ""))
        .map((video) => ({
          name: video.name?.trim() || "Trailer",
          url: `https://www.youtube.com/watch?v=${encodeURIComponent(video.key || "")}`,
          official: video.official === true,
          language: video.iso_639_1 || undefined,
        }))
        .sort((a, b) => Number(b.official) - Number(a.official) || Number(b.language === "en") - Number(a.language === "en"))
        .slice(0, 8)
    },

    /** The match already remembered for an item, or null. Never asks the provider. */
    async knownMatch(item: MetaItem): Promise<MetaMatch | null> {
      return (await loadMatches())[keyFor(item)] || null
    },

    /** The match for an item, looking one up (and saving it) when there is none yet. */
    match: (item: MetaItem) => matchFor(item),

    /** A matched title's details; `fresh` discards the cached answer first. */
    details: (match: MetaMatch, fresh = false) => detailsOf(match, fresh),

    /** Cached details without a request, or null when none have been fetched yet. */
    peek: (match: MetaMatch) => peekDetails(match),

    /** A person's own facts and filmography, from the cache while it is fresh. */
    person: (id: string) => personById(id),

    /** A collection's own record, from the cache while it is fresh. */
    collection: (id: string) => collectionById(id),

    /** Posters and backdrops the provider offers. */
    images: (match: MetaMatch) => artwork(match),

    /** Forget everything cached about a title, so the next read is the provider's current answer. */
    async forget(match: MetaMatch) {
      await drop(`${match.kind}:${match.tmdbId}`)
      await drop(`images:${match.kind}:${match.tmdbId}`)
    },

    /** Refetch a title's details, replacing the cached copy. */
    async refresh(match: MetaMatch) {
      await drop(`images:${match.kind}:${match.tmdbId}`)
      return detailsOf(match, true)
    },

    /** Everything the Details page needs, or a result that explains why there is nothing. */
    async forItem(item: MetaItem): Promise<MetaResult> {
      const kind = kindOf(item)
      if (!options.apiKey().trim()) return { configured: false, match: null, details: null, kind }
      let match: MetaMatch | null = null
      try {
        match = await matchFor(item)
      } catch (error) {
        options.log(`Metadata lookup failed: ${error instanceof Error ? error.message : String(error)}`)
        return { configured: true, match: null, details: null, kind }
      }
      if (!match) return { configured: true, match: null, details: null, kind }
      try {
        return { configured: true, match, details: await detailsOf(match), kind }
      } catch (error) {
        options.log(`Metadata details failed: ${error instanceof Error ? error.message : String(error)}`)
        // The match is still worth showing: the page can say which title it is, even without the rest.
        return { configured: true, match, details: null, kind }
      }
    },

    /**
     * One season's own poster.
     *
     * It is read from the same cached answer the season's episodes come from - the season endpoint
     * carries its `poster_path` beside them - so asking for a season's artwork costs no request of
     * its own, and a show whose seasons are already described answers immediately.
     */
    async seasonArtwork(match: MetaMatch, season: number): Promise<ArtworkImage | null> {
      if (match.kind !== "tv") return null
      const answer = await cached<SeasonAnswer>(`tv:${match.tmdbId}:season:${season}`, DETAIL_TTL, () =>
        api<SeasonAnswer>(`/tv/${match.tmdbId}/season/${season}`),
      )
      if (!answer.poster_path) return null
      return { path: answer.poster_path, width: 0, height: 0, votes: 0 }
    },

    /** One season's episodes, for a show's page. Keyed by season and episode number. */
    async seasonEpisodes(match: MetaMatch, season: number): Promise<Record<string, MetaEpisode>> {
      if (match.kind !== "tv") return {}
      const answer = await cached<SeasonAnswer>(`tv:${match.tmdbId}:season:${season}`, DETAIL_TTL, () =>
        api<SeasonAnswer>(`/tv/${match.tmdbId}/season/${season}`),
      )
      const map: Record<string, MetaEpisode> = {}
      for (const episode of answer.episodes || []) {
        if (!episode.episode_number) continue
        map[episodeKey(season, episode.episode_number)] = {
          name: episode.name || undefined,
          overview: episode.overview || undefined,
          still: episode.still_path ? `${IMAGE}/w400${episode.still_path}` : undefined,
          airDate: episode.air_date || undefined,
          runtime: episode.runtime || undefined,
          rating: episode.vote_average || undefined,
          cast: guestCast(episode.guest_stars),
        }
      }
      return map
    },

    /** Candidates for the viewer to choose from when the match is wrong or missing. */
    async search(query: string, kind?: MetaKind): Promise<MetaCandidate[]> {
      const title = query.trim()
      if (!title) return []
      if (!options.apiKey().trim()) throw new Error("No TMDb key is set on this server.")
      const kinds: MetaKind[] = kind ? [kind] : ["movie", "tv"]
      const results: MetaCandidate[] = []
      const problems: string[] = []
      for (const each of kinds) {
        try {
          results.push(...(await searchKind(each, title)))
        } catch (error) {
          problems.push(error instanceof Error ? error.message : String(error))
          options.log(`Metadata search failed: ${problems[problems.length - 1]}`)
        }
      }
      // An empty answer and a failed one are different things: the search box has to be able to say
      // "the key was refused" rather than "no such title", or a misconfigured server looks empty.
      if (results.length === 0 && problems.length > 0) throw new Error(problems[0])
      return results.slice(0, 24)
    },

    /** Remember a correction, marked as the viewer's so no later scan can replace it. */
    async setMatch(item: MetaItem, tmdbId: string, kind: MetaKind, title?: string, year?: number) {
      const store = await loadMatches()
      const next: MetaMatch = {
        kind,
        tmdbId: String(tmdbId),
        title: title || item.Name || "",
        year,
        source: "user",
        updatedAt: new Date().toISOString(),
      }
      await saveMatches({ ...store, [keyFor(item)]: next })
      return next
    },

    /** Forget a match, so the matcher may propose one again. */
    async clearMatch(item: MetaItem) {
      const store = await loadMatches()
      const next = { ...store }
      delete next[keyFor(item)]
      await saveMatches(next)
    },
  }
}

export type Metadata = ReturnType<typeof createMetadata>
