import { createHash } from "node:crypto"
import { promises as fs } from "node:fs"
import path from "node:path"
import {
  CONFIDENT_SCORE,
  matchScore,
  normalizeTitle,
  type MetaCandidate,
  type MetaCredit,
  type MetaDetails,
  type MetaEpisode,
  type MetaItem,
  type MetaKind,
  type MetaMatch,
  type MetaResult,
  type MetaScore,
} from "../tmdb"
import {
  makeCapabilities,
  type MetadataArtwork,
  type MetadataCapability,
  type MetadataProvider,
  type MetadataProviderOptions,
  type MetadataSeason,
} from "./provider"

/**
 * TVmaze as a keyless, supplemental television provider.
 *
 * TVmaze answers questions about shows — series details, cast with character names, crew by role,
 * seasons, and every episode with its air date, runtime and summary — and nothing about films. It is
 * read through its public API with no key, no account and no subscription.
 *
 * Three boundaries shape it:
 *
 *   1. **Shadow only.** Neither the factory nor the pages ever see this provider. Cached answers and
 *      shadow matches live under `cacheDir/tvmaze`, automatic matches are never persisted, and the
 *      TMDb store is never written. `createMetadataProvider()` still returns TMDb.
 *   2. **Numbers stay the provider's own.** TVmaze's season and episode numbering is stored as
 *      TVmaze states it. It is never remapped onto TMDb's, and a special is never dropped for being
 *      numbered unusually.
 *   3. **No artwork is adopted.** TVmaze returns image URLs, and they are reported as source
 *      information only. Nothing is downloaded, cached, displayed or chosen: providing a URL is not
 *      a licence, and this phase does not pretend to know what that licence is.
 *
 * `/shows/{id}/episodes` returns every episode of every season in one response, so a whole series is
 * four requests (show, cast, crew, seasons) plus one for episodes — not one per episode.
 */

const API = "https://api.tvmaze.com"
const DAY = 24 * 60 * 60 * 1000
/** TVmaze changes as shows air, so its answers are kept for a week rather than a month. */
const SHOW_TTL = 7 * DAY
const SEARCH_TTL = DAY
const FAILURE_TTL = 10 * 60 * 1000
/**
 * TVmaze asks for no more than about twenty calls in ten seconds. One call at a time, a little over
 * half a second apart, stays inside that without needing to count a rolling window.
 */
const MIN_GAP_MS = 600
const CONCURRENCY = 1
const REQUEST_TIMEOUT_MS = 15_000
/** Two retries: a burst limit clears, and a third attempt is a request loop. */
const MAX_RETRIES = 2
const MAX_CAST = 60
const MAX_NAMES = 20

/** What this provider can answer. Film, artwork and similar-title capabilities are absent. */
export const TVMAZE_CAPABILITIES: readonly MetadataCapability[] = [
  "tvMetadata",
  "tvSearch",
  "cast",
  "castCharacters",
  "crew",
  "directors",
  "writers",
  "producers",
  "synopsis",
  "releaseDate",
  "status",
  "runtime",
  "genres",
  "countries",
  "languages",
  "networks",
  "ratings",
  "seasons",
  "episodes",
  "episodeSynopsis",
  "episodeRuntime",
  "episodeAirDates",
  "episodeOrdering",
]

// ---------------------------------------------------------------- provider payloads

export interface TvmazeImage {
  medium?: string
  original?: string
}

export interface TvmazeCountry {
  name?: string
  code?: string
}

export interface TvmazeNetwork {
  id?: number
  name?: string
  country?: TvmazeCountry | null
}

export interface TvmazeShow {
  id?: number
  url?: string
  name?: string
  type?: string
  language?: string
  genres?: string[]
  status?: string
  /** The scheduled slot length in minutes. */
  runtime?: number | null
  /** The mean episode length across the whole run, when TVmaze computed one. */
  averageRuntime?: number | null
  premiered?: string | null
  ended?: string | null
  officialSite?: string | null
  rating?: { average?: number | null } | null
  network?: TvmazeNetwork | null
  webChannel?: TvmazeNetwork | null
  image?: TvmazeImage | null
  summary?: string | null
  externals?: { tvrage?: number | null; thetvdb?: number | null; imdb?: string | null } | null
}

export interface TvmazePerson {
  id?: number
  name?: string
  country?: TvmazeCountry | null
}

export interface TvmazeCharacter {
  id?: number
  name?: string
}

export interface TvmazeCastEntry {
  person?: TvmazePerson
  character?: TvmazeCharacter
  self?: boolean
  voice?: boolean
}

export interface TvmazeCrewEntry {
  type?: string
  person?: TvmazePerson
}

export interface TvmazeSeason {
  id?: number
  number?: number
  name?: string
  episodeOrder?: number | null
  premiereDate?: string | null
  endDate?: string | null
  summary?: string | null
  image?: TvmazeImage | null
}

export interface TvmazeEpisode {
  id?: number
  url?: string
  name?: string
  season?: number
  number?: number | null
  type?: string
  airdate?: string | null
  airtime?: string | null
  runtime?: number | null
  rating?: { average?: number | null } | null
  image?: TvmazeImage | null
  summary?: string | null
}

export interface TvmazeSearchHit {
  score?: number
  show?: TvmazeShow
}

interface Cached<T> {
  at: number
  value: T
}

// ---------------------------------------------------------------- pure helpers

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  ldquo: "“",
  rdquo: "”",
}

function decodeEntity(match: string, entity: string) {
  const name = entity.toLowerCase()
  const named = NAMED_ENTITIES[name]
  if (named !== undefined) return named
  const code = name.startsWith("#x")
    ? Number.parseInt(name.slice(2), 16)
    : name.startsWith("#")
      ? Number(name.slice(1))
      : Number.NaN
  if (!Number.isFinite(code) || code < 1 || code > 0x10ffff) return match
  try {
    return String.fromCodePoint(code)
  } catch {
    return match
  }
}

/**
 * TVmaze summaries are small HTML fragments — one or two `<p>` elements with entities. They are
 * turned into plain paragraphs and nothing else: the wording is never rewritten.
 */
export function stripHtml(value?: string | null): string | undefined {
  if (typeof value !== "string") return undefined
  const text = value
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*\/\s*p\s*>/gi, "\n\n")
    .replace(/<\s*\/\s*(?:li|div|h[1-6])\s*>/gi, "\n")
    // Removed rather than replaced: an inline tag is not a word break, and a space here turns
    // "television series.</p>" into "television series ." — a visible defect in every summary.
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, decodeEntity)
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  return text || undefined
}

/** The year a show first aired, which is what a conservatively matched title is compared on. */
export function premiereYear(show: TvmazeShow): number | undefined {
  const match = /^(\d{4})/.exec(show.premiered || "")
  const year = match ? Number(match[1]) : Number.NaN
  return Number.isFinite(year) && year >= 1870 && year <= 2200 ? year : undefined
}

function ratingOf(show: TvmazeShow): number | undefined {
  const value = show.rating?.average
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 10) return undefined
  return Math.round(value * 10) / 10
}

function externalIdsOf(show: TvmazeShow): Record<string, string> | undefined {
  const ids: Record<string, string> = {}
  if (typeof show.id === "number") ids.tvmaze = String(show.id)
  const imdb = show.externals?.imdb
  if (typeof imdb === "string" && /^tt\d+$/.test(imdb)) ids.imdb = imdb
  const thetvdb = show.externals?.thetvdb
  if (typeof thetvdb === "number") ids.thetvdb = String(thetvdb)
  const tvrage = show.externals?.tvrage
  if (typeof tvrage === "number") ids.tvrage = String(tvrage)
  return Object.keys(ids).length ? ids : undefined
}

function networksOf(show: TvmazeShow): string[] {
  const names = [show.network?.name, show.webChannel?.name]
    .filter((name): name is string => typeof name === "string" && name.trim().length > 0)
    .map((name) => name.trim())
  return [...new Set(names)]
}

function countriesOf(show: TvmazeShow): string[] {
  const names = [show.network?.country?.name, show.webChannel?.country?.name]
    .filter((name): name is string => typeof name === "string" && name.trim().length > 0)
    .map((name) => name.trim())
  return [...new Set(names)]
}

/** Image URLs are reported, never adopted. See the artwork note at the top of this file. */
function imageUrlsOf(show: TvmazeShow): string[] | undefined {
  const urls = [show.image?.original, show.image?.medium].filter(
    (url): url is string => typeof url === "string" && url.trim().length > 0,
  )
  const unique = [...new Set(urls)]
  return unique.length ? unique : undefined
}

/**
 * Cast, in TVmaze's own billing order. Names and character names only: a person or character
 * identifier travels beside them so an evaluator can tell two actors with the same name apart.
 */
export function castOf(entries: readonly TvmazeCastEntry[]): MetaCredit[] | undefined {
  const cast: MetaCredit[] = []
  const seen = new Set<string>()
  for (const entry of entries.slice(0, MAX_CAST)) {
    const name = entry.person?.name?.trim()
    if (!name) continue
    const role = entry.character?.name?.trim()
    const key = `${name}|${role || ""}`
    if (seen.has(key)) continue
    seen.add(key)
    const credit: MetaCredit = { name }
    if (role) credit.role = role
    if (typeof entry.person?.id === "number") credit.personId = String(entry.person.id)
    if (typeof entry.character?.id === "number") credit.characterId = String(entry.character.id)
    cast.push(credit)
  }
  return cast.length ? cast : undefined
}

const DIRECTOR_ROLE = /^(?:series |co-)?director$/i
const WRITER_ROLE = /^(?:writer|screenplay|story|teleplay|script|head writer)$/i
const PRODUCER_ROLE = /producer$/i

export interface CrewByRole {
  directors: string[]
  writers: string[]
  producers: string[]
  /** Every other crew category, kept with its role rather than merged into the three above. */
  other: { role: string; name: string }[]
}

export function crewByRole(entries: readonly TvmazeCrewEntry[]): CrewByRole {
  const directors: string[] = []
  const writers: string[] = []
  const producers: string[] = []
  const other: { role: string; name: string }[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    const name = entry.person?.name?.trim()
    const role = entry.type?.trim()
    if (!name || !role) continue
    const key = `${role}|${name}`
    if (seen.has(key)) continue
    seen.add(key)
    if (DIRECTOR_ROLE.test(role)) directors.push(name)
    else if (WRITER_ROLE.test(role)) writers.push(name)
    else if (PRODUCER_ROLE.test(role)) producers.push(name)
    else other.push({ role, name })
  }
  const limit = (names: string[]) => [...new Set(names)].slice(0, MAX_NAMES)
  return {
    directors: limit(directors),
    writers: limit(writers),
    producers: limit(producers),
    other: other.slice(0, MAX_NAMES * 2),
  }
}

/**
 * A reading of one show. The four role lists stay separate so a director is never reported as a
 * writer, and cast and crew are as complete as the source is — which is not the same as complete.
 */
export function detailsFromShow(show: TvmazeShow, cast: readonly TvmazeCastEntry[], crew: readonly TvmazeCrewEntry[]): MetaDetails {
  const rating = ratingOf(show)
  const roles = crewByRole(crew)
  const scores: MetaScore[] = rating === undefined ? [] : [{ source: "TVmaze", score: rating, max: 10 }]
  return {
    overview: stripHtml(show.summary),
    releaseDate: show.premiered || undefined,
    endDate: show.ended || undefined,
    status: show.status || undefined,
    runtime: typeof show.runtime === "number" && show.runtime > 0 ? show.runtime : typeof show.averageRuntime === "number" && show.averageRuntime > 0 ? show.averageRuntime : undefined,
    genres: show.genres?.length ? [...new Set(show.genres.filter((genre) => typeof genre === "string" && genre.trim()))] : undefined,
    countries: countriesOf(show).length ? countriesOf(show) : undefined,
    languages: show.language ? [show.language] : undefined,
    networks: networksOf(show).length ? networksOf(show) : undefined,
    rating,
    ratingSource: rating === undefined ? undefined : "TVmaze",
    reviewScores: scores.length ? scores : undefined,
    cast: castOf(cast),
    directors: roles.directors.length ? roles.directors : undefined,
    writers: roles.writers.length ? roles.writers : undefined,
    producers: roles.producers.length ? roles.producers : undefined,
    externalIds: externalIdsOf(show),
    homepage: show.officialSite || undefined,
    sourceImages: imageUrlsOf(show),
  }
}

/** One episode, with TVmaze's own season and episode numbers untouched. */
export function episodeFromTvmaze(episode: TvmazeEpisode): MetaEpisode {
  const rating = episode.rating?.average
  const image = episode.image?.original || episode.image?.medium
  return {
    name: episode.name || undefined,
    overview: stripHtml(episode.summary),
    airDate: episode.airdate || undefined,
    airTime: episode.airtime || undefined,
    runtime: typeof episode.runtime === "number" && episode.runtime > 0 ? episode.runtime : undefined,
    rating: typeof rating === "number" && Number.isFinite(rating) ? rating : undefined,
    id: typeof episode.id === "number" ? String(episode.id) : undefined,
    season: typeof episode.season === "number" ? episode.season : undefined,
    episode: typeof episode.number === "number" ? episode.number : undefined,
    type: episode.type || undefined,
    url: episode.url || undefined,
    image: image || undefined,
  }
}

/**
 * Group episodes by the season TVmaze states. An episode with no number is not dropped: it is keyed
 * beside the numbered ones, and an episode that repeats a number gets its own key rather than
 * overwriting the first. Nothing is renumbered and nothing is remapped.
 */
export function episodesOfSeason(episodes: readonly TvmazeEpisode[], season: number): Record<string, MetaEpisode> {
  const map: Record<string, MetaEpisode> = {}
  let unnumbered = 0
  for (const episode of episodes) {
    if (episode.season !== season) continue
    let key = typeof episode.number === "number" ? `${season}:${episode.number}` : `${season}:special-${(unnumbered += 1)}`
    if (map[key]) {
      let suffix = 2
      while (map[`${key}#${suffix}`]) suffix += 1
      key = `${key}#${suffix}`
    }
    map[key] = episodeFromTvmaze(episode)
  }
  return map
}

/** Season rows, preferring the show's own season records and falling back to the episode list. */
export function seasonsOf(seasons: readonly TvmazeSeason[], episodes: readonly TvmazeEpisode[]): MetadataSeason[] {
  const fromEpisodes = new Map<number, number>()
  for (const episode of episodes) {
    if (typeof episode.season !== "number") continue
    fromEpisodes.set(episode.season, (fromEpisodes.get(episode.season) || 0) + 1)
  }
  const rows: MetadataSeason[] = []
  const seen = new Set<number>()
  for (const season of seasons) {
    if (typeof season.number !== "number" || seen.has(season.number)) continue
    seen.add(season.number)
    rows.push({
      number: season.number,
      id: typeof season.id === "number" ? String(season.id) : undefined,
      name: season.name || undefined,
      episodeCount:
        typeof season.episodeOrder === "number" && season.episodeOrder > 0
          ? season.episodeOrder
          : fromEpisodes.get(season.number) || undefined,
      premiereDate: season.premiereDate || undefined,
      endDate: season.endDate || undefined,
      summary: stripHtml(season.summary),
      image: season.image?.original || season.image?.medium || undefined,
    })
  }
  for (const [number, count] of fromEpisodes) {
    if (seen.has(number)) continue
    seen.add(number)
    rows.push({ number, episodeCount: count })
  }
  return rows.sort((a, b) => a.number - b.number)
}

/**
 * An exact title whose premiere is one year away from the library's year.
 *
 * TVmaze dates a show from its first broadcast, which is sometimes a preceding miniseries or a
 * preview: its Battlestar Galactica is filed under 2003, the year of the miniseries, while every
 * library names the 2004 series. A title that matches exactly and a premiere that is off by one is
 * that case, not a guess — but it only stands when nothing else is close, which the caller checks.
 */
function nearYearExactTitle(candidate: MetaCandidate, wanted: { title: string; year?: number }) {
  if (!candidate.year || !wanted.year) return false
  if (normalizeTitle(candidate.title) !== normalizeTitle(wanted.title)) return false
  return Math.abs(candidate.year - wanted.year) === 1
}

/**
 * Choose a show only when one candidate is uniquely best: a tie, a weak score or a year that
 * disagrees returns null, so a remake is never taken for its original by accident.
 */
export function chooseShow(candidates: readonly MetaCandidate[], wanted: { title: string; year?: number }) {
  if (candidates.length === 0) return null
  const scored = candidates.map((candidate) => ({ candidate, score: matchScore(candidate, wanted) }))
  const ordered = [...scored].sort((a, b) => b.score - a.score)
  const best = ordered[0]
  const confident = best.score >= CONFIDENT_SCORE || nearYearExactTitle(best.candidate, wanted)
  if (!confident) return null
  // Any other candidate at the same score makes the choice a guess, whether the score was reached
  // by an exact year or by a one-year-away title.
  if (ordered.slice(1).some((entry) => entry.score === best.score)) return null
  return best.candidate
}

function candidateOf(show: TvmazeShow): MetaCandidate | null {
  if (typeof show.id !== "number" || !show.name) return null
  return {
    // The match model still names its identifier `tmdbId`; in this shadow provider it holds the
    // TVmaze id, and it never appears in the TMDb match store.
    tmdbId: String(show.id),
    kind: "tv",
    title: show.name,
    year: premiereYear(show),
    overview: stripHtml(show.summary),
  }
}

// ---------------------------------------------------------------- provider

function isShowId(value: string) {
  return /^\d+$/.test(value)
}

function kindOf(item: MetaItem): MetaKind | null {
  // TVmaze is a television provider. A film is never looked up, never guessed at, never forced in.
  return item.Type === "Series" ? "tv" : null
}

function keyFor(item: MetaItem) {
  return `tv:${item.Id}`
}

function yearOfDate(value?: string) {
  const match = /^(\d{4})/.exec(value || "")
  return match ? Number(match[1]) : undefined
}

function queryOf(item: MetaItem) {
  return { title: (item.Name || "").trim(), year: item.ProductionYear || yearOfDate(item.PremiereDate) }
}

function providerIdsOf(item: MetaItem): Record<string, string> {
  const ids: Record<string, string> = {}
  for (const [key, value] of Object.entries(item.ProviderIds || {})) {
    if (typeof value !== "string") continue
    ids[key.toLowerCase().replace(/[^a-z0-9]/g, "")] = value.trim()
  }
  return ids
}

function userAgent() {
  return process.env.MIRU_TVMAZE_USER_AGENT || "Miru/0.2.4 (local media library; TVmaze shadow metadata)"
}

export function createTvmazeProvider(options: MetadataProviderOptions): MetadataProvider {
  const root = path.join(options.cacheDir, "tvmaze")
  const matchesFile = path.join(root, "matches.json")
  const failures = new Map<string, number>()
  const inFlight = new Map<string, Promise<unknown>>()
  /** Parsed episode lists, so asking for season 1 and then season 2 reads the file once. */
  const episodeMemo = new Map<string, TvmazeEpisode[]>()
  let matches: Record<string, MetaMatch> | null = null
  let active = 0
  let lastStart = 0
  const waiting: (() => void)[] = []

  async function readJson<T>(file: string): Promise<Cached<T> | null> {
    try {
      const raw = JSON.parse(await fs.readFile(file, "utf8")) as Cached<T>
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

  function fileFor(key: string) {
    const safe = key.replace(/[^a-z0-9.-]+/gi, "_").slice(0, 80)
    const digest = createHash("sha1").update(key).digest("hex").slice(0, 16)
    return path.join(root, `${safe}-${digest}.json`)
  }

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

  /** A GET with a timeout, a bounded retry, Retry-After honoured, and no retry loop. */
  async function api<T>(pathname: string, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(`${API}${pathname}`)
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)

    const attempt = async (triesLeft: number): Promise<T> => {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { "User-Agent": userAgent(), Accept: "application/json" },
      })
      if ((response.status === 429 || response.status === 503) && triesLeft > 0) {
        const retry = Number(response.headers.get("retry-after"))
        const waitMs = Math.min(Math.max((Number.isFinite(retry) && retry > 0 ? retry : 2) * 1000, 2000), 30_000)
        await new Promise((resolve) => setTimeout(resolve, waitMs))
        return attempt(triesLeft - 1)
      }
      if (response.status >= 500 && triesLeft > 0) {
        await new Promise((resolve) => setTimeout(resolve, 1000))
        return attempt(triesLeft - 1)
      }
      if (!response.ok) throw new Error(`TVmaze answered ${response.status}.`)
      return (await response.json()) as T
    }
    return gate(() => attempt(MAX_RETRIES))
  }

  async function drop(key: string) {
    failures.delete(key)
    episodeMemo.delete(key)
    await fs.rm(fileFor(key), { force: true }).catch(() => {})
  }

  async function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
    const failedAt = failures.get(key) || 0
    if (Date.now() - failedAt < FAILURE_TTL) throw new Error("The last TVmaze lookup failed; trying again later.")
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

  async function showById(id: string): Promise<TvmazeShow | null> {
    if (!isShowId(id)) return null
    return cached<TvmazeShow>(`show:${id}`, SHOW_TTL, () => api<TvmazeShow>(`/shows/${id}`))
  }

  async function castFor(id: string): Promise<TvmazeCastEntry[]> {
    return cached<TvmazeCastEntry[]>(`cast:${id}`, SHOW_TTL, () => api<TvmazeCastEntry[]>(`/shows/${id}/cast`))
  }

  async function crewFor(id: string): Promise<TvmazeCrewEntry[]> {
    return cached<TvmazeCrewEntry[]>(`crew:${id}`, SHOW_TTL, () => api<TvmazeCrewEntry[]>(`/shows/${id}/crew`))
  }

  async function episodeList(id: string): Promise<TvmazeEpisode[]> {
    const memo = episodeMemo.get(id)
    if (memo) return memo
    const episodes = await cached<TvmazeEpisode[]>(`episodes:${id}`, SHOW_TTL, () => api<TvmazeEpisode[]>(`/shows/${id}/episodes`))
    episodeMemo.set(id, episodes)
    return episodes
  }

  async function seasonList(id: string): Promise<TvmazeSeason[]> {
    return cached<TvmazeSeason[]>(`seasons:${id}`, SHOW_TTL, () => api<TvmazeSeason[]>(`/shows/${id}/seasons`))
  }

  async function searchShows(term: string): Promise<TvmazeShow[]> {
    const clean = term.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim()
    if (!clean) return []
    const hits = await cached<TvmazeSearchHit[]>(`search:${clean.toLowerCase()}`, SEARCH_TTL, () =>
      api<TvmazeSearchHit[]>("/search/shows", { q: clean }),
    )
    return hits.map((hit) => hit.show).filter((show): show is TvmazeShow => Boolean(show && typeof show.id === "number"))
  }

  /** A verified external identifier, which beats any title search. */
  async function matchByExternalIds(item: MetaItem): Promise<MetaMatch | null> {
    const ids = providerIdsOf(item)
    const direct = ids.tvmaze || ids.tvmazeid
    if (direct && isShowId(direct)) {
      const show = await showById(direct)
      const candidate = show ? candidateOf(show) : null
      if (candidate) return { kind: "tv", tmdbId: candidate.tmdbId, title: candidate.title, year: candidate.year, source: "auto", updatedAt: new Date().toISOString() }
    }
    const imdb = ids.imdb || ids.imdbid
    if (imdb && /^tt\d+$/.test(imdb)) {
      const show = await cached<TvmazeShow>(`imdb:${imdb}`, SHOW_TTL, () => api<TvmazeShow>("/lookup/shows", { imdb })).catch(() => null)
      const candidate = show ? candidateOf(show) : null
      if (candidate) return { kind: "tv", tmdbId: candidate.tmdbId, title: candidate.title, year: candidate.year, source: "auto", updatedAt: new Date().toISOString() }
    }
    return null
  }

  async function matchFor(item: MetaItem): Promise<MetaMatch | null> {
    if (!kindOf(item)) return null
    // Automatic shadow matches are not persisted: a wrong show must not become sticky, and only an
    // explicit setMatch — which nothing in the app calls — writes a match.
    const remembered = (await loadMatches())[keyFor(item)]
    if (remembered) return remembered

    try {
      const external = await matchByExternalIds(item)
      if (external) return external
    } catch (error) {
      options.log(`TVmaze identifier lookup failed: ${error instanceof Error ? error.message : String(error)}`)
    }

    const { title, year } = queryOf(item)
    if (!title) return null
    const shows = await searchShows(title)
    const candidates = shows.map(candidateOf).filter((candidate): candidate is MetaCandidate => candidate !== null)
    const best = chooseShow(candidates, { title, year })
    if (!best) return null
    return { kind: best.kind, tmdbId: best.tmdbId, title: best.title, year: best.year, source: "auto", updatedAt: new Date().toISOString() }
  }

  async function detailsOf(match: MetaMatch, fresh = false): Promise<MetaDetails> {
    const key = `details:${match.tmdbId}`
    if (fresh) await drop(key)
    return cached<MetaDetails>(key, SHOW_TTL, async () => {
      const show = await showById(match.tmdbId)
      if (!show) throw new Error("The TVmaze show was not found.")
      // Cast and crew are separate endpoints, so they are separate cached answers, not one blob.
      const cast = await castFor(match.tmdbId).catch((error: unknown) => {
        options.log(`TVmaze cast failed: ${error instanceof Error ? error.message : String(error)}`)
        return [] as TvmazeCastEntry[]
      })
      const crew = await crewFor(match.tmdbId).catch((error: unknown) => {
        options.log(`TVmaze crew failed: ${error instanceof Error ? error.message : String(error)}`)
        return [] as TvmazeCrewEntry[]
      })
      return detailsFromShow(show, cast, crew)
    })
  }

  async function peekDetails(match: MetaMatch): Promise<MetaDetails | null> {
    const stored = await readJson<MetaDetails>(fileFor(`details:${match.tmdbId}`))
    return stored?.value || null
  }

  async function search(query: string, kind?: MetaKind): Promise<MetaCandidate[]> {
    // A caller asking for films gets nothing: this provider has no films to offer.
    if (kind === "movie") return []
    const shows = await searchShows(query.trim())
    const unique = new Map<string, MetaCandidate>()
    for (const show of shows) {
      const candidate = candidateOf(show)
      if (candidate) unique.set(candidate.tmdbId, candidate)
    }
    return [...unique.values()].sort((a, b) => matchScore(b, { title: query }) - matchScore(a, { title: query }))
  }

  return {
    id: "tvmaze",
    name: "TVmaze",
    attribution: {
      name: "TVmaze",
      url: "https://www.tvmaze.com/",
      notice:
        "Metadata from TVmaze. Image URLs reported by this provider are not licensed for reuse here: MIRU does not download, cache or display TVmaze artwork, and no image is claimed to be CC0 or public domain.",
      termsUrl: "https://www.tvmaze.com/api",
    },
    capabilities: makeCapabilities(TVMAZE_CAPABILITIES),

    configured: () => true,

    search,

    async knownMatch(item: MetaItem) {
      return (await loadMatches())[keyFor(item)] || null
    },

    match: (item: MetaItem) => matchFor(item),

    details: (match: MetaMatch, fresh = false) => detailsOf(match, fresh),

    peek: (match: MetaMatch) => peekDetails(match),

    async images(): Promise<MetadataArtwork> {
      // TVmaze hands out image URLs, not artwork rights. Nothing is ever returned here, so no
      // poster picker, backdrop strip or download path can adopt one by accident.
      return { posters: [], backdrops: [], logos: [] }
    },

    originalArtworkUrl() {
      // There is no artwork to resolve: an episode `image` is reported as a source URL only.
      return ""
    },

    async seasonEpisodes(_match: MetaMatch, season: number): Promise<Record<string, MetaEpisode>> {
      if (!Number.isFinite(season)) return {}
      const episodes = await episodeList(_match.tmdbId)
      return episodesOfSeason(episodes, season)
    },

    async seasons(match: MetaMatch): Promise<MetadataSeason[]> {
      const [seasons, episodes] = await Promise.all([
        seasonList(match.tmdbId).catch((error: unknown) => {
          options.log(`TVmaze seasons failed: ${error instanceof Error ? error.message : String(error)}`)
          return [] as TvmazeSeason[]
        }),
        episodeList(match.tmdbId).catch(() => [] as TvmazeEpisode[]),
      ])
      return seasonsOf(seasons, episodes)
    },

    async refresh(match: MetaMatch) {
      await drop(`details:${match.tmdbId}`)
      return detailsOf(match, true)
    },

    async forget(match: MetaMatch) {
      await drop(`details:${match.tmdbId}`)
      await drop(`show:${match.tmdbId}`)
    },

    async forItem(item: MetaItem): Promise<MetaResult> {
      const kind = kindOf(item)
      if (!kind) {
        // A film is answered plainly: this provider has nothing to say about it.
        return { configured: true, match: null, details: null, kind: "movie" }
      }
      let match: MetaMatch | null = null
      try {
        match = await matchFor(item)
      } catch (error) {
        options.log(`TVmaze lookup failed: ${error instanceof Error ? error.message : String(error)}`)
        return { configured: true, match: null, details: null, kind }
      }
      if (!match) return { configured: true, match: null, details: null, kind }
      try {
        return { configured: true, match, details: await detailsOf(match), kind }
      } catch (error) {
        options.log(`TVmaze details failed: ${error instanceof Error ? error.message : String(error)}`)
        return { configured: true, match, details: null, kind }
      }
    },

    async setMatch(item: MetaItem, id: string, kind: MetaKind, title?: string, year?: number) {
      const showId = id.trim()
      if (!isShowId(showId)) throw new Error("That is not a TVmaze show.")
      const next: MetaMatch = {
        kind,
        tmdbId: showId,
        title: title || item.Name || showId,
        year,
        source: "user",
        updatedAt: new Date().toISOString(),
      }
      await saveMatches({ ...(await loadMatches()), [keyFor(item)]: next })
      return next
    },

    async clearMatch(item: MetaItem) {
      const next = { ...(await loadMatches()) }
      delete next[keyFor(item)]
      await saveMatches(next)
    },
  }
}
