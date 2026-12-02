import { createHash } from "node:crypto"
import { promises as fs } from "node:fs"
import path from "node:path"
import {
  CONFIDENT_SCORE,
  matchScore,
  normalizeTitle,
  type MetaCandidate,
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
} from "./provider"

/**
 * Wikidata as a keyless, supplemental metadata provider.
 *
 * This provider is deliberately conservative. It reads CC0 structured claims and never turns a
 * generic `P18` image into a poster, a description into a synopsis, or an arbitrary score into a
 * ten-point rating. A capability means the provider can answer that kind of question at all; a
 * title may still be missing the answer.
 *
 * Nothing here writes to the TMDb store. Shadow matches and cached answers live under
 * `cacheDir/wikidata`, and callers keep TMDb as the provider that drives the pages. The Phase 1
 * match model still calls its identifier `tmdbId`; in this shadow provider that field holds the
 * Wikidata QID, and it never appears in the TMDb match store.
 *
 * Wikimedia requests are paced at one every six seconds and one at a time, the unidentified-client
 * budget. A deployment that sets a contact URL or email in `MIRU_WIKIDATA_USER_AGENT` may raise this
 * later, but the shadow phase does not assume that.
 */

const API = "https://www.wikidata.org/w/api.php"
const DAY = 24 * 60 * 60 * 1000
const DETAIL_TTL = 30 * DAY
const SEARCH_TTL = 7 * DAY
const FAILURE_TTL = 10 * 60 * 1000
/** Wikimedia's unidentified-client budget is 10 requests/minute and 3 concurrent. */
const MIN_GAP_MS = 6000
const CONCURRENCY = 1
const MAX_CAST = 20
const MAX_LABEL_BATCH = 50

const MOVIE_TYPES = new Set(["Q11424"])
const TV_TYPES = new Set(["Q5398426"])
const MPA_RATINGS = new Set(["G", "PG", "PG-13", "R", "NC-17", "X", "NR", "UNRATED"])

/** What this provider can actually answer. Artwork and episode rows are intentionally absent. */
export const WIKIDATA_CAPABILITIES: readonly MetadataCapability[] = [
  "movieMetadata",
  "tvMetadata",
  "movieSearch",
  "tvSearch",
  "cast",
  "castCharacters",
  "crew",
  "directors",
  "writers",
  "producers",
  "releaseDate",
  "runtime",
  "genres",
  "countries",
  "languages",
  "companies",
  "ratings",
  "certification",
]

interface WikidataLabel {
  language?: string
  value?: string
}

interface WikidataSnak {
  snaktype?: string
  datavalue?: { value?: unknown; type?: string }
}

export interface WikidataClaim {
  mainsnak?: WikidataSnak
  qualifiers?: Record<string, WikidataSnak[]>
  rank?: string
}

export interface WikidataEntity {
  id?: string
  labels?: Record<string, WikidataLabel>
  aliases?: Record<string, WikidataLabel[]>
  claims?: Record<string, WikidataClaim[]>
}

interface SearchResponse {
  query?: { search?: { title?: string }[] }
}

interface EntitiesResponse {
  entities?: Record<string, WikidataEntity>
}

interface ApiErrorResponse {
  error?: { info?: string; code?: string }
}

interface Cached<T> {
  at: number
  value: T
}

interface ParsedTime {
  date?: string
  year?: number
}

/** A score like `8.7/10` or `83%`, kept at its own scale. */
export interface ParsedReviewScore {
  score: number
  max: number
}

function isQid(value: unknown): value is string {
  return typeof value === "string" && /^Q\d+$/.test(value)
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined
}

function claimsOf(entity: WikidataEntity, property: string): WikidataClaim[] {
  return (entity.claims?.[property] || []).filter((claim) => claim.rank !== "deprecated")
}

function declaredValue(snak?: WikidataSnak): unknown {
  if (!snak || snak.snaktype === "novalue" || snak.snaktype === "somevalue") return undefined
  return snak.datavalue?.value
}

function valuesOf(entity: WikidataEntity, property: string): unknown[] {
  return claimsOf(entity, property)
    .map((claim) => declaredValue(claim.mainsnak))
    .filter((value) => value !== undefined)
}

function entityId(value: unknown): string | undefined {
  const record = asRecord(value)
  return isQid(record?.id) ? record.id : undefined
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === "string") return value
  const record = asRecord(value)
  if (typeof record?.text === "string") return record.text
  return undefined
}

function textValue(value: unknown): string | undefined {
  const record = asRecord(value)
  return typeof record?.text === "string" ? record.text : undefined
}

function timeValue(value: unknown): { time?: string; precision?: number } | undefined {
  const record = asRecord(value)
  if (typeof record?.time !== "string") return undefined
  return { time: record.time, precision: typeof record.precision === "number" ? record.precision : undefined }
}

function quantityValue(value: unknown): { amount?: string; unit?: string } | undefined {
  const record = asRecord(value)
  if (typeof record?.amount !== "string") return undefined
  return { amount: record.amount, unit: typeof record.unit === "string" ? record.unit : undefined }
}

function qualifierEntityId(claim: WikidataClaim, property: string): string | undefined {
  return entityId(declaredValue(claim.qualifiers?.[property]?.[0]))
}

function entityIdsOf(entity: WikidataEntity, property: string): string[] {
  return valuesOf(entity, property)
    .map(entityId)
    .filter((id): id is string => Boolean(id))
}

function stringValuesOf(entity: WikidataEntity, property: string): string[] {
  return valuesOf(entity, property)
    .map(stringValue)
    .filter((value): value is string => Boolean(value))
}

export function labelOf(entity: WikidataEntity): string | undefined {
  return entity.labels?.en?.value || entity.labels?.mul?.value || Object.values(entity.labels || {}).find((label) => label.value)?.value
}

function aliasesOf(entity: WikidataEntity): string[] | undefined {
  const wanted = labelOf(entity)
  const aliases = [...(entity.aliases?.en || []), ...(entity.aliases?.mul || [])]
    .map((alias) => alias.value)
    .filter((value): value is string => Boolean(value) && value !== wanted)
  const unique = [...new Set(aliases)]
  return unique.length ? unique.slice(0, 10) : undefined
}

/** Parse a Wikidata time value at its stated precision, refusing dates outside film history. */
export function parseWikidataTime(value?: string, precision?: number): ParsedTime {
  const match = /^\+(\d{4,})-(\d{2})-(\d{2})T/.exec(value || "")
  if (!match) return {}
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (!Number.isFinite(year) || year < 1870 || year > 2200) return {}
  const padMonth = String(month).padStart(2, "0")
  const padDay = String(day).padStart(2, "0")
  // Precision 9 is a year, 10 a month, 11 a day. Zeroed month/day fields are not a date.
  if (precision !== undefined && precision <= 9) return { year }
  if (month < 1 || month > 12) return { year }
  if (precision === 10 || day < 1 || day > 31) return { year, date: `${match[1]}-${padMonth}` }
  return { year, date: `${match[1]}-${padMonth}-${padDay}` }
}

function dateOfEntity(entity: WikidataEntity, kind: MetaKind): ParsedTime {
  const properties = kind === "movie" ? ["P577", "P580"] : ["P580", "P577"]
  const times: ParsedTime[] = []
  for (const property of properties) {
    for (const value of valuesOf(entity, property)) {
      const time = timeValue(value)
      if (!time?.time) continue
      const parsed = parseWikidataTime(time.time, time.precision)
      if (parsed.year) times.push(parsed)
    }
  }
  times.sort((a, b) => (a.year || 0) - (b.year || 0))
  return times[0] || {}
}

/** Convert a duration quantity to minutes. Unknown units are not guessed at. */
export function runtimeMinutes(amount?: string, unit?: string): number | undefined {
  const value = Number(amount)
  if (!Number.isFinite(value) || value <= 0) return undefined
  const unitId = unit?.match(/(Q\d+)$/)?.[1]
  let minutes = value
  if (unitId === "Q25235") minutes = value * 60
  else if (unitId === "Q11574") minutes = value / 60
  else if (unitId && unitId !== "Q7727") return undefined
  const rounded = Math.round(minutes)
  return rounded >= 1 && rounded <= 1000 ? rounded : undefined
}

function runtimeOf(entity: WikidataEntity): number | undefined {
  for (const value of valuesOf(entity, "P2047")) {
    const quantity = quantityValue(value)
    if (!quantity) continue
    const minutes = runtimeMinutes(quantity.amount, quantity.unit)
    if (minutes) return minutes
  }
  return undefined
}

/** A review score only when its scale is explicit. Bare numbers are left alone. */
export function parseReviewScore(value: string): ParsedReviewScore | undefined {
  const text = value.trim().replace(",", ".")
  const fraction = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(text)
  const percent = /^(\d+(?:\.\d+)?)\s*%$/.exec(text)
  if (!fraction && !percent) return undefined
  const score = Number(fraction?.[1] ?? percent?.[1])
  const max = fraction ? Number(fraction[2]) : 100
  if (!Number.isFinite(score) || !Number.isFinite(max) || max <= 0 || score < 0 || score > max) return undefined
  return { score, max }
}

function reviewScoresOf(entity: WikidataEntity, labels: Map<string, string>): MetaScore[] {
  const scores: MetaScore[] = []
  const seen = new Set<string>()
  for (const claim of claimsOf(entity, "P444")) {
    const raw = stringValue(declaredValue(claim.mainsnak))
    const sourceId = qualifierEntityId(claim, "P447")
    const source = sourceId ? labels.get(sourceId) : undefined
    const parsed = raw ? parseReviewScore(raw) : undefined
    if (!source || !parsed) continue
    const key = `${source}:${parsed.score}:${parsed.max}`
    if (seen.has(key)) continue
    seen.add(key)
    scores.push({ source, score: parsed.score, max: parsed.max })
  }
  return scores
}

function certificationOf(entity: WikidataEntity, labels: Map<string, string>): string | undefined {
  for (const id of entityIdsOf(entity, "P1657")) {
    const value = labels.get(id)
    if (value && MPA_RATINGS.has(value.toUpperCase())) return value
  }
  return undefined
}

function externalIdsOf(entity: WikidataEntity): Record<string, string> | undefined {
  const ids: Record<string, string> = {}
  if (entity.id) ids.wikidata = entity.id
  const imdb = stringValuesOf(entity, "P345").find((value) => /^tt\d+$/.test(value))
  if (imdb) ids.imdb = imdb
  const tmdbMovie = stringValuesOf(entity, "P4947").find((value) => /^\d+$/.test(value))
  if (tmdbMovie) ids.tmdbMovie = tmdbMovie
  const tmdbTv = stringValuesOf(entity, "P4983").find((value) => /^\d+$/.test(value))
  if (tmdbTv) ids.tmdbTv = tmdbTv
  return Object.keys(ids).length ? ids : undefined
}

function namesOf(entity: WikidataEntity, property: string, labels: Map<string, string>): string[] {
  const names = entityIdsOf(entity, property)
    .map((id) => labels.get(id))
    .filter((name): name is string => Boolean(name))
  return [...new Set(names)].slice(0, 20)
}

function castEntries(entity: WikidataEntity): { person: string; character?: string }[] {
  const entries: { person: string; character?: string }[] = []
  for (const claim of claimsOf(entity, "P161").slice(0, MAX_CAST)) {
    const person = entityId(declaredValue(claim.mainsnak))
    if (!person) continue
    entries.push({ person, character: qualifierEntityId(claim, "P453") })
  }
  return entries
}

function castOf(entity: WikidataEntity, labels: Map<string, string>): MetaDetails["cast"] {
  const cast: NonNullable<MetaDetails["cast"]> = []
  const seen = new Set<string>()
  for (const entry of castEntries(entity)) {
    const name = labels.get(entry.person)
    if (!name || seen.has(name)) continue
    seen.add(name)
    const role = entry.character ? labels.get(entry.character) : undefined
    cast.push({ name, role })
  }
  return cast.length ? cast : undefined
}

function relatedIdsOf(entity: WikidataEntity): string[] {
  const ids = [
    ...entityIdsOf(entity, "P136"),
    ...entityIdsOf(entity, "P495"),
    ...entityIdsOf(entity, "P364"),
    ...entityIdsOf(entity, "P272"),
    ...entityIdsOf(entity, "P57"),
    ...entityIdsOf(entity, "P58"),
    ...entityIdsOf(entity, "P162"),
    ...entityIdsOf(entity, "P1657"),
  ]
  for (const entry of castEntries(entity)) {
    ids.push(entry.person)
    if (entry.character) ids.push(entry.character)
  }
  for (const claim of claimsOf(entity, "P444")) {
    const source = qualifierEntityId(claim, "P447")
    if (source) ids.push(source)
  }
  return [...new Set(ids.filter(isQid))]
}

export function kindOfEntity(entity: WikidataEntity): MetaKind | null {
  const types = new Set(entityIdsOf(entity, "P31"))
  if ([...types].some((type) => TV_TYPES.has(type))) return "tv"
  if ([...types].some((type) => MOVIE_TYPES.has(type))) return "movie"
  return null
}

function isEntityKind(entity: WikidataEntity, kind: MetaKind) {
  return kindOfEntity(entity) === kind
}

/** A candidate from one entity; no overview is invented from a Wikidata description. */
export function candidateFromEntity(entity: WikidataEntity): MetaCandidate | null {
  const kind = kindOfEntity(entity)
  if (!kind || !entity.id || !labelOf(entity)) return null
  const { year } = dateOfEntity(entity, kind)
  return { tmdbId: entity.id, kind, title: labelOf(entity) || "", year }
}

export function detailsFromEntity(entity: WikidataEntity, labels: Map<string, string>, kind: MetaKind): MetaDetails {
  const scores = reviewScoresOf(entity, labels)
  const tenPoint = scores.find((score) => score.max === 10)
  const date = dateOfEntity(entity, kind)
  return {
    originalTitle: stringValuesOf(entity, "P1476")[0] || undefined,
    aliases: aliasesOf(entity),
    releaseDate: date.date || (date.year ? String(date.year) : undefined),
    runtime: runtimeOf(entity),
    rating: tenPoint?.score,
    ratingSource: tenPoint?.source,
    reviewScores: scores.length ? scores : undefined,
    certification: certificationOf(entity, labels),
    countries: namesOf(entity, "P495", labels),
    languages: namesOf(entity, "P364", labels),
    companies: namesOf(entity, "P272", labels),
    genres: namesOf(entity, "P136", labels),
    directors: namesOf(entity, "P57", labels),
    writers: namesOf(entity, "P58", labels),
    producers: namesOf(entity, "P162", labels),
    cast: castOf(entity, labels),
    externalIds: externalIdsOf(entity),
  }
}

/**
 * Choose an automatic match only when one candidate is uniquely best. A tie returns null, so the
 * caller can show the candidates instead of silently choosing a remake or an unrelated title.
 */
export function chooseMatch(candidates: readonly MetaCandidate[], wanted: { title: string; year?: number }): MetaCandidate | null {
  const unique = new Map(candidates.map((candidate) => [candidate.tmdbId, candidate]))
  const scored = [...unique.values()]
    .map((candidate) => ({ candidate, score: matchScore(candidate, wanted) }))
    .sort((a, b) => b.score - a.score)
  const best = scored[0]
  if (!best || best.score < CONFIDENT_SCORE) return null
  if (scored.some((entry, index) => index > 0 && entry.score === best.score)) return null
  return best.candidate
}

function kindOf(item: MetaItem): MetaKind {
  return item.Type === "Series" ? "tv" : "movie"
}

function yearOfDate(value?: string) {
  const match = /^(\d{4})/.exec(value || "")
  return match ? Number(match[1]) : undefined
}

function queryOf(item: MetaItem) {
  return { title: (item.Name || "").trim(), year: item.ProductionYear || yearOfDate(item.PremiereDate) }
}

function keyFor(item: MetaItem) {
  return `${kindOf(item)}:${item.Id}`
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
  return process.env.MIRU_WIKIDATA_USER_AGENT || "Miru/0.2.4 (local media library; Wikidata shadow metadata)"
}

export function createWikidataProvider(options: MetadataProviderOptions): MetadataProvider {
  const root = path.join(options.cacheDir, "wikidata")
  const matchesFile = path.join(root, "matches.json")
  const failures = new Map<string, number>()
  const inFlight = new Map<string, Promise<unknown>>()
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

  async function api<T>(params: Record<string, string>): Promise<T> {
    const url = new URL(API)
    url.searchParams.set("format", "json")
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)

    const attempt = async (tries: number): Promise<T> => {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(15_000),
        headers: { "User-Agent": userAgent(), Accept: "application/json" },
      })
      if (response.status === 429 && tries > 0) {
        const retry = Number(response.headers.get("retry-after"))
        await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max((Number.isFinite(retry) ? retry : 2) * 1000, 1500), 15_000)))
        return attempt(tries - 1)
      }
      if (response.status >= 500 && tries > 0) {
        await new Promise((resolve) => setTimeout(resolve, 1000))
        return attempt(tries - 1)
      }
      if (!response.ok) throw new Error(`Wikidata answered ${response.status}.`)
      const payload = (await response.json()) as T & ApiErrorResponse
      if (payload?.error) throw new Error(payload.error.info || payload.error.code || "Wikidata returned an error.")
      return payload
    }
    return gate(() => attempt(1))
  }

  async function drop(key: string) {
    failures.delete(key)
    await fs.rm(fileFor(key), { force: true }).catch(() => {})
  }

  async function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
    const failedAt = failures.get(key) || 0
    if (Date.now() - failedAt < FAILURE_TTL) throw new Error("The last Wikidata lookup failed; trying again later.")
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

  async function fetchEntities(ids: string[]): Promise<Map<string, WikidataEntity>> {
    const unique = [...new Set(ids.filter(isQid))].slice(0, MAX_LABEL_BATCH)
    if (unique.length === 0) return new Map()
    const key = `entities:${unique.slice().sort().join("|")}`
    const answer = await cached<EntitiesResponse>(key, DETAIL_TTL, () =>
      api<EntitiesResponse>({
        action: "wbgetentities",
        ids: unique.join("|"),
        props: "labels|aliases|claims",
        languages: "en|mul",
      }),
    )
    const found = new Map<string, WikidataEntity>()
    for (const [id, entity] of Object.entries(answer.entities || {})) {
      if (entity && !("missing" in (entity as Record<string, unknown>))) found.set(id, entity)
    }
    return found
  }

  async function fetchEntity(id: string): Promise<WikidataEntity | null> {
    if (!isQid(id)) return null
    return (await fetchEntities([id])).get(id) || null
  }

  async function labelsFor(ids: string[]): Promise<Map<string, string>> {
    const labels = new Map<string, string>()
    const unique = [...new Set(ids.filter(isQid))]
    for (let index = 0; index < unique.length; index += MAX_LABEL_BATCH) {
      const chunk = unique.slice(index, index + MAX_LABEL_BATCH)
      const key = `labels:${chunk.slice().sort().join("|")}`
      const answer = await cached<EntitiesResponse>(key, DETAIL_TTL, () =>
        api<EntitiesResponse>({
          action: "wbgetentities",
          ids: chunk.join("|"),
          props: "labels",
          languages: "en|mul",
        }),
      )
      for (const [id, entity] of Object.entries(answer.entities || {})) {
        const label = labelOf(entity)
        if (label) labels.set(id, label)
      }
    }
    return labels
  }

  async function searchKind(kind: MetaKind, title: string): Promise<MetaCandidate[]> {
    const term = title.replace(/["\\()[\]{}]/g, " ").trim()
    if (!term) return []
    const type = kind === "movie" ? "Q11424" : "Q5398426"
    const answer = await cached<SearchResponse>(`search:${kind}:${normalizeTitle(term)}`, SEARCH_TTL, () =>
      api<SearchResponse>({
        action: "query",
        list: "search",
        srsearch: `${term} haswbstatement:P31=${type}`,
        srnamespace: "0",
        srlimit: "12",
      }),
    )
    const ids = (answer.query?.search || []).map((hit) => hit.title).filter(isQid)
    const entities = await fetchEntities(ids)
    const candidates: MetaCandidate[] = []
    for (const id of ids) {
      const entity = entities.get(id)
      const candidate = entity ? candidateFromEntity(entity) : null
      if (candidate && candidate.kind === kind) candidates.push(candidate)
    }
    return candidates
  }

  async function findByClaim(property: string, value: string, kind: MetaKind): Promise<MetaCandidate | null> {
    const answer = await cached<SearchResponse>(`claim:${property}:${value}:${kind}`, SEARCH_TTL, () =>
      api<SearchResponse>({
        action: "query",
        list: "search",
        srsearch: `haswbstatement:${property}=${value}`,
        srnamespace: "0",
        srlimit: "10",
      }),
    )
    const ids = [...new Set((answer.query?.search || []).map((hit) => hit.title).filter(isQid))]
    if (ids.length === 0) return null
    const entities = await fetchEntities(ids)
    const candidates = ids
      .map((id) => entities.get(id))
      .filter((entity): entity is WikidataEntity => Boolean(entity))
      .map(candidateFromEntity)
      .filter((candidate): candidate is MetaCandidate => candidate !== null && candidate.kind === kind)
    const unique = new Map(candidates.map((candidate) => [candidate.tmdbId, candidate]))
    return unique.size === 1 ? [...unique.values()][0] : null
  }

  function matchFromEntity(entity: WikidataEntity, kind: MetaKind): MetaMatch | null {
    const candidate = candidateFromEntity(entity)
    if (!candidate || candidate.kind !== kind) return null
    return {
      kind,
      tmdbId: candidate.tmdbId,
      title: candidate.title,
      year: candidate.year,
      source: "auto",
      updatedAt: new Date().toISOString(),
    }
  }

  async function matchByExternalIds(item: MetaItem, kind: MetaKind): Promise<MetaMatch | null> {
    const ids = providerIdsOf(item)
    const qid = ids.wikidata || ids.wikidataid
    if (qid && isQid(qid)) {
      const entity = await fetchEntity(qid)
      return entity ? matchFromEntity(entity, kind) : null
    }
    const imdb = ids.imdb || ids.imdbid
    if (imdb && /^tt\d+$/.test(imdb)) {
      const candidate = await findByClaim("P345", imdb, kind)
      if (candidate) return { kind, tmdbId: candidate.tmdbId, title: candidate.title, year: candidate.year, source: "auto", updatedAt: new Date().toISOString() }
    }
    const generic = ids.tmdb || ids.tmdbid
    const movie = ids.tmdbmovie || ids.tmdbmovieid || (kind === "movie" ? generic : undefined)
    const tv = ids.tmdbtv || ids.tmdbtvid || (kind === "tv" ? generic : undefined)
    const property = movie ? "P4947" : tv ? "P4983" : undefined
    const value = movie || tv
    if (property && value && /^\d+$/.test(value)) {
      const candidate = await findByClaim(property, value, kind)
      if (candidate) return { kind, tmdbId: candidate.tmdbId, title: candidate.title, year: candidate.year, source: "auto", updatedAt: new Date().toISOString() }
    }
    return null
  }

  async function matchFor(item: MetaItem): Promise<MetaMatch | null> {
    // Automatic shadow matches are deliberately not persisted. A false positive must not become
    // sticky, and only an explicit setMatch (never used by the diagnostic route) writes a match.
    const remembered = (await loadMatches())[keyFor(item)]
    if (remembered) return remembered
    const kind = kindOf(item)

    try {
      const external = await matchByExternalIds(item, kind)
      if (external) return external
    } catch (error) {
      options.log(`Wikidata identifier lookup failed: ${error instanceof Error ? error.message : String(error)}`)
    }

    const { title, year } = queryOf(item)
    if (!title) return null
    const candidates = await searchKind(kind, title)
    const best = chooseMatch(candidates, { title, year })
    if (!best) return null
    return {
      kind: best.kind,
      tmdbId: best.tmdbId,
      title: best.title,
      year: best.year,
      source: "auto",
      updatedAt: new Date().toISOString(),
    }
  }

  async function detailsOf(match: MetaMatch, fresh = false): Promise<MetaDetails> {
    const key = `details:${match.tmdbId}`
    if (fresh) await drop(key)
    return cached<MetaDetails>(key, DETAIL_TTL, async () => {
      const entity = await fetchEntity(match.tmdbId)
      if (!entity) throw new Error("The Wikidata item was not found.")
      const labels = await labelsFor(relatedIdsOf(entity))
      return detailsFromEntity(entity, labels, kindOfEntity(entity) || match.kind)
    })
  }

  async function peekDetails(match: MetaMatch): Promise<MetaDetails | null> {
    const stored = await readJson<MetaDetails>(fileFor(`details:${match.tmdbId}`))
    return stored?.value || null
  }

  async function search(query: string, kind?: MetaKind): Promise<MetaCandidate[]> {
    const title = query.trim()
    if (!title) return []
    const kinds: MetaKind[] = kind ? [kind] : ["movie", "tv"]
    const results: MetaCandidate[] = []
    const problems: string[] = []
    for (const each of kinds) {
      try {
        results.push(...(await searchKind(each, title)))
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error))
        options.log(`Wikidata search failed: ${problems[problems.length - 1]}`)
      }
    }
    if (results.length === 0 && problems.length > 0) throw new Error(problems[0])
    const unique = new Map(results.map((candidate) => [`${candidate.kind}:${candidate.tmdbId}`, candidate]))
    return [...unique.values()]
      .sort((a, b) => matchScore(b, { title }) - matchScore(a, { title }))
      .slice(0, 24)
  }

  return {
    id: "wikidata",
    name: "Wikidata",
    attribution: {
      name: "Wikidata",
      url: "https://www.wikidata.org/",
      notice: "Wikidata structured data is available under CC0.",
      licence: "CC0 1.0",
      licenceUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
    },
    capabilities: makeCapabilities(WIKIDATA_CAPABILITIES),

    configured: () => true,

    search,

    async knownMatch(item: MetaItem) {
      return (await loadMatches())[keyFor(item)] || null
    },

    match: (item: MetaItem) => matchFor(item),

    details: (match: MetaMatch, fresh = false) => detailsOf(match, fresh),

    peek: (match: MetaMatch) => peekDetails(match),

    async images(): Promise<MetadataArtwork> {
      return { posters: [], backdrops: [], logos: [] }
    },

    originalArtworkUrl() {
      return ""
    },

    async seasonEpisodes(_match: MetaMatch, _season: number): Promise<Record<string, MetaEpisode>> {
      return {}
    },

    async refresh(match: MetaMatch) {
      await drop(`details:${match.tmdbId}`)
      return detailsOf(match, true)
    },

    async forget(match: MetaMatch) {
      await drop(`details:${match.tmdbId}`)
      await drop(`entities:${match.tmdbId}`)
    },

    async forItem(item: MetaItem): Promise<MetaResult> {
      const kind = kindOf(item)
      let match: MetaMatch | null = null
      try {
        match = await matchFor(item)
      } catch (error) {
        options.log(`Wikidata lookup failed: ${error instanceof Error ? error.message : String(error)}`)
        return { configured: true, match: null, details: null, kind }
      }
      if (!match) return { configured: true, match: null, details: null, kind }
      try {
        return { configured: true, match, details: await detailsOf(match), kind }
      } catch (error) {
        options.log(`Wikidata details failed: ${error instanceof Error ? error.message : String(error)}`)
        return { configured: true, match, details: null, kind }
      }
    },

    async setMatch(item: MetaItem, id: string, kind: MetaKind, title?: string, year?: number) {
      const qid = id.trim()
      if (!isQid(qid)) throw new Error("That is not a Wikidata item.")
      const next: MetaMatch = {
        kind,
        tmdbId: qid,
        title: title || item.Name || qid,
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
