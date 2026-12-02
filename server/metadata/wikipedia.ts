import { createHash } from "node:crypto"
import { promises as fs } from "node:fs"
import path from "node:path"
import {
  CONFIDENT_SCORE,
  matchScore,
  normalizeTitle,
  type MetaArticle,
  type MetaAttribution,
  type MetaCandidate,
  type MetaDetails,
  type MetaEpisode,
  type MetaItem,
  type MetaKind,
  type MetaMatch,
  type MetaResult,
} from "../tmdb"
import {
  makeCapabilities,
  type MetadataArtwork,
  type MetadataCapability,
  type MetadataProvider,
  type MetadataProviderOptions,
} from "./provider"

/**
 * Wikipedia as a keyless, supplemental metadata provider.
 *
 * The purpose of this provider is narrow: give the backend prose that Wikidata does not carry — a
 * film's synopsis and plot, a show's description and premise — without touching the metadata the
 * app shows. TMDb stays the primary provider, Wikidata stays the existing supplemental one, and
 * nothing here writes to `meta/`: shadow matches and cached articles live under `wikipedia/`.
 *
 * Two rules shape the implementation:
 *
 *   1. It reads, it never guesses. Article identification prefers a confirmed Wikidata sitelink,
 *      then an exact title-and-year search; an ambiguous result returns candidates instead of a
 *      pick, and a type mismatch is reported rather than papered over.
 *   2. Its text is licensed, not free. Every reading carries its article, URL, licence, licence
 *      URL, attribution notice, ShareAlike flag and revision id, because CC BY-SA reuse without
 *      attribution is a licence violation. Wikipedia text is not public domain, and no image is
 *      ever lifted from an article page — artwork is outside this provider entirely.
 *
 * Only English Wikipedia is read. The rest of Miru speaks English and has no per-user language
 * setting to honour, so a second language would silently change what a page says.
 */

const API = "https://en.wikipedia.org/w/api.php"
const WIKIDATA_API = "https://www.wikidata.org/w/api.php"
const ARTICLE_BASE = "https://en.wikipedia.org/wiki/"
const REVISION_BASE = "https://en.wikipedia.org/w/index.php?title="

const DAY = 24 * 60 * 60 * 1000
const ARTICLE_TTL = 30 * DAY
const SEARCH_TTL = 7 * DAY
const FAILURE_TTL = 10 * 60 * 1000
/**
 * One request at a time, a second apart. The Action API is permissive, but an unidentified client
 * that reads ten articles in a row is still answered with 429 if it hurries, so the pace is set by
 * what the API tolerated rather than by what the documentation allows.
 */
const MIN_GAP_MS = 1000
const CONCURRENCY = 1
const MAX_SUMMARY = 1400
const MAX_PLOT = 6000
const MAX_SEARCH = 10
const MAX_CANDIDATES = 6
const REQUEST_TIMEOUT_MS = 15_000
/** Two retries: a burst limit clears quickly, and a third attempt is a request loop. */
const MAX_RETRIES = 2

export const LICENCE = "CC BY-SA 4.0"
export const LICENCE_URL = "https://creativecommons.org/licenses/by-sa/4.0/"
export const GFDL_URL = "https://www.gnu.org/licenses/fdl-1.3.html"
/** Attribution a consumer must reproduce wherever this text is shown or reused. */
export const LICENCE_NOTICE =
  "Text is from Wikipedia and is available under the Creative Commons Attribution-ShareAlike 4.0 International licence; " +
  "some older text is also available under the GNU Free Documentation Licence. Reuse requires attribution to the article " +
  "and its contributors, with a link to the article and to the licence, and any adaptation must be shared under the same " +
  "licence. Wikipedia content is not public domain."

/** What this provider can answer. Artwork, ratings, cast, crew and episodes are deliberately absent. */
export const WIKIPEDIA_CAPABILITIES: readonly MetadataCapability[] = [
  "synopsis",
  "plot",
  "articleSearch",
  "articleIdentification",
  "sourceAttribution",
  "releaseDate",
  "releaseDateVerification",
]

// ---------------------------------------------------------------- article text

/** Citation markers and other bracketed noise that is part of the page, not part of the prose. */
const CITATION_MARKER =
  /\[(?:\d+(?:\s*[,–-]\s*\d+)*|[a-z]|note\s*\d+|citation needed|needed|edit|update|clarification needed|who\?|when\?|where\?|why\?|sic|dubious[^\]|]*)\]/gi

/** Wikitext emphasis and links, which plain text ought not to carry if a caller sends it anyway. */
const WIKI_LINK = /\[\[([^\]|]+)\|([^\]]*)\]\]/g
const WIKI_PLAIN_LINK = /\[\[([^\]]+)\]\]/g
const WIKI_EMPHASIS = /'{2,5}/g
const REF_TAG = /<\/?ref[^>]*>/gi

/** Remove markup and citation markers without rewording the prose. */
export function cleanProse(value: string): string {
  return value
    .replace(/\r\n/g, "\n")
    .replace(REF_TAG, " ")
    .replace(WIKI_LINK, "$2")
    .replace(WIKI_PLAIN_LINK, "$1")
    .replace(WIKI_EMPHASIS, "")
    .replace(CITATION_MARKER, "")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export interface WikiSection {
  heading: string
  level: number
  text: string
}

export interface WikiDocument {
  /** Everything before the first heading: the lead, which is the article's own summary. */
  lead: string
  sections: WikiSection[]
}

const HEADING = /^\s*(={2,6})\s*(.+?)\s*\1\s*$/

/**
 * Split a plain-text extract into its lead and its sections.
 *
 * `exsectionformat=wiki` is asked for on purpose: it keeps each heading as a plain `== Heading ==`
 * line, so the sections can be told apart without parsing HTML, and the heading itself can be
 * reported as the source of the plot text.
 */
export function splitExtract(extract: string): WikiDocument {
  const lines = extract.replace(/\r\n/g, "\n").split("\n")
  const lead: string[] = []
  const sections: WikiSection[] = []
  let current: WikiSection | null = null
  // A section owns its subsections. Most film articles put the plot under `== Plot ==` and the
  // seasons under `=== Season one ===`, which leaves the parent heading with no text of its own; the
  // same is true of `Cast`, `Production` and `Reception`. Text is therefore appended to every open
  // section, in document order, rather than only to the innermost one.
  const open: WikiSection[] = []
  for (const line of lines) {
    const heading = HEADING.exec(line)
    if (heading) {
      const level = heading[1].length
      while (open.length > 0 && open[open.length - 1].level >= level) open.pop()
      current = { heading: cleanProse(heading[2]), level, text: "" }
      sections.push(current)
      open.push(current)
      continue
    }
    if (open.length > 0) {
      for (const section of open) section.text += `${line}\n`
    } else {
      lead.push(line)
    }
  }
  return {
    lead: cleanProse(lead.join("\n")),
    sections: sections
      .map((section) => ({ ...section, text: cleanProse(section.text) }))
      .filter((section) => section.heading.length > 0),
  }
}

/**
 * Sections that carry plot or premise, most specific first. "Series overview" is last because a
 * show's per-season story sections usually sit underneath it; a section called "Production" or
 * "Reception" is never in this list, however long it is.
 */
const PLOT_HEADINGS = [
  "plot",
  "plot summary",
  "plot synopsis",
  "story",
  "synopsis",
  "premise",
  "summary",
  "series overview",
]

function normalizeHeading(value: string) {
  return value
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
}

/**
 * The plot section, when the article has one. A heading must match a known name exactly: a section
 * called "Production" or "Reception" is never mistaken for plot, and a heading like "Plot (season
 * one)" is not silently taken as the whole story.
 */
export function pickPlot(document: WikiDocument): { heading: string; text: string } | null {
  for (const wanted of PLOT_HEADINGS) {
    const found = document.sections
      .filter((section) => normalizeHeading(section.heading) === wanted && section.text.length > 0)
      .sort((a, b) => a.level - b.level)
    if (found.length > 0) return { heading: found[0].heading, text: found[0].text }
  }
  return null
}

/**
 * Cut prose at a sentence boundary at or before `limit`. Truncation is marked, because a silently
 * shortened plot would read as if the article ended there.
 */
export function trimProse(text: string, limit: number): string | undefined {
  const value = text.trim()
  if (!value) return undefined
  if (value.length <= limit) return value
  const cut = value.slice(0, limit)
  const boundary = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(".\n"), cut.lastIndexOf("! "), cut.lastIndexOf("? "))
  if (boundary > limit * 0.5) return `${cut.slice(0, boundary + 1).trim()} …`
  return `${cut.replace(/\s+\S*$/, "").trim()} …`
}

/** The lead's first paragraphs, which is the article's own summary of the title. */
export function summaryOf(document: WikiDocument): string | undefined {
  const paragraphs = document.lead.split(/\n{2,}/).map((paragraph) => paragraph.trim()).filter(Boolean)
  const joined = paragraphs.slice(0, 2).join("\n\n") || document.lead
  return trimProse(joined, MAX_SUMMARY)
}

// ---------------------------------------------------------------- identification

/** A title ending in a type or a year in parentheses is a disambiguated article. */
export function plainArticleTitle(title: string): string {
  const stripped = title
    .replace(
      /\s*\((?:[^)]*\b(?:film|films|movie|tv|television|series|miniseries|mini-series|sitcom|program|programme|drama|serial|disambiguation)\b[^)]*|\d{4})\)\s*$/i,
      "",
    )
    .trim()
  return stripped || title.trim()
}

const TV_DISAMBIGUATOR = /\b(?:tv|television)\s+(?:series|program|programme|special)|web series|miniseries|mini-series|sitcom|animated series/i
const MOVIE_DISAMBIGUATOR = /\b(?:film|films|movie)\b/i

/**
 * The words that turn "film" from the subject into somebody's job or some other thing. "X is a
 * British film director" is a biography, not a film, and must not be read as one.
 */
const NOT_A_FILM_AFTER =
  "(?!\\s+(?:director|directors|producer|producers|critic|critics|historian|festival|studio|studios|company|" +
  "industry|archive|society|magazine|award|awards|school|club|market|crew|commission|board|censor|writer|actor|" +
  "actress|editor|composer|distributor|exhibitor|chain|poster|trailer|adaptation|remake|series|trilogy|franchise))"

/**
 * A word inside the phrase that says what the title is. Dashes count as part of the word: film
 * articles write "science fiction–action film" with an en dash, and refusing that spelling is how a
 * perfectly ordinary article ends up untyped.
 */
const WORD = "[a-z0-9'\u2019\\u2010-\\u2015-]+"

const FILM_LEAD = new RegExp(
  `\\bis (?:a|an)\\s+(?:(?:1[89]\\d{2}|20\\d{2})\\s+)?(?:${WORD}\\s+){0,8}(?:film|movie)\\b${NOT_A_FILM_AFTER}`,
  "i",
)
const TV_LEAD = new RegExp(
  `\\bis (?:a|an)\\s+(?:(?:1[89]\\d{2}|20\\d{2})\\s+)?(?:${WORD}\\s+){0,8}(?:television series|tv series|television program|tv program|web series|miniseries|animated series|anime series|sitcom)\\b`,
  "i",
)

const YEAR = /\b(1[89]\d{2}|20\d{2})\b/

/**
 * Whether an article is about a film or a television series.
 *
 * A parenthetical disambiguator is the strongest signal and is read first. Otherwise the opening
 * sentence must say it outright — "X is a 1999 American film", "X is an American television
 * series" — and role words after the noun are refused, so a page about a director, a studio or a
 * film festival is not classified as a film. Anything else returns null rather than a guess.
 */
export function inferKind(title: string, lead: string): MetaKind | null {
  const disambiguator = /\(([^)]*)\)\s*$/.exec(title)?.[1] || ""
  if (disambiguator) {
    if (TV_DISAMBIGUATOR.test(disambiguator)) return "tv"
    if (MOVIE_DISAMBIGUATOR.test(disambiguator)) return "movie"
  }
  const opening = lead.slice(0, 600)
  if (TV_LEAD.test(opening)) return "tv"
  if (FILM_LEAD.test(opening)) return "movie"
  return null
}

/** The year the article states: a disambiguator, then the opening sentence, then the opening. */
export function inferYear(title: string, lead: string): number | undefined {
  const disambiguator = /\(([^)]*)\)\s*$/.exec(title)?.[1]
  const stated = disambiguator ? YEAR.exec(disambiguator) : null
  const candidates: (string | undefined)[] = [stated?.[1]]
  const opening = lead.slice(0, 600)
  candidates.push(/\bis (?:a|an)\s+(1[89]\d{2}|20\d{2})\b/i.exec(opening)?.[1])
  candidates.push(/\b(?:released|premiered|aired|published)\b[^.]{0,60}?\b(1[89]\d{2}|20\d{2})\b/i.exec(opening)?.[1])
  candidates.push(YEAR.exec(opening)?.[1])
  for (const value of candidates) {
    const year = Number(value)
    if (Number.isFinite(year) && year >= 1870 && year <= 2200) return year
  }
  return undefined
}

/** A "may refer to" page is a list of links, never a synopsis. */
export function isDisambiguation(lead: string) {
  return /\bmay refer to\b/i.test(lead.slice(0, 400))
}

export function articleUrl(title: string) {
  return `${ARTICLE_BASE}${encodeURIComponent(title.replace(/ /g, "_"))}`
}

export function revisionUrl(title: string, revisionId?: number) {
  if (!revisionId) return undefined
  return `${REVISION_BASE}${encodeURIComponent(title.replace(/ /g, "_"))}&oldid=${revisionId}`
}

/** Everything a CC BY-SA consumer needs, kept beside the text rather than stripped from it. */
export function attributionFor(title: string, wikidataId?: string, revisionId?: number): MetaAttribution {
  return {
    source: "Wikipedia",
    title,
    url: articleUrl(title),
    licence: LICENCE,
    licenceUrl: LICENCE_URL,
    notice: LICENCE_NOTICE,
    shareAlike: true,
    revisionId,
    revisionUrl: revisionUrl(title, revisionId),
  }
}

export interface WikipediaPage {
  pageid?: number
  /** Position in a generator's results, so relevance survives the API's own ordering. */
  index?: number
  title?: string
  missing?: boolean
  extract?: string
  pageprops?: { wikibase_item?: string }
  revisions?: { revid?: number; timestamp?: string }[]
}

export interface WikipediaCandidate extends MetaCandidate {
  /** The article the candidate names, with its disambiguator. */
  article: string
  articleUrl: string
  wikidataId?: string
  /** Title, year and type agreement; CONFIDENT_SCORE or better is actable. */
  confidence: number
}

export interface ArticleTarget {
  title: string
  year?: number
  kind: MetaKind
  /** A confirmed Wikidata item, which takes precedence over any title search. */
  qid?: string
}

export interface ArticleIdentification {
  match: WikipediaCandidate | null
  candidates: WikipediaCandidate[]
  /** Why nothing was chosen, when nothing was. */
  reason?: string
}

interface ReadTyping {
  kind: MetaKind | null
  year?: number
  disambiguation: boolean
}

function readTyping(page: WikipediaPage): ReadTyping {
  const title = page.title || ""
  const extract = page.extract || ""
  const lead = splitExtract(extract).lead || extract
  return { kind: inferKind(title, lead), year: inferYear(title, lead), disambiguation: isDisambiguation(lead) }
}

/**
 * Choose an automatic article only when one candidate is uniquely best.
 *
 * A confirmed type is worth as much as a near year, so an exactly titled article of the right kind
 * is actable even when the page does not state a year. A tie, a wrong year or a wrong type returns
 * null: the caller shows the candidates instead.
 */
export function chooseArticle(candidates: readonly WikipediaCandidate[], minimum = CONFIDENT_SCORE) {
  if (candidates.length === 0) return null
  const best = candidates[0]
  if (best.confidence < minimum) return null
  if (candidates.some((candidate, index) => index > 0 && candidate.confidence === best.confidence)) return null
  return best
}

/** The article's own metadata, as the shadow comparison reports it. */
export function detailsFromArticle(page: WikipediaPage, _kind: MetaKind, confidence?: number): MetaDetails {
  const title = page.title || ""
  const document = splitExtract(page.extract || "")
  const summary = summaryOf(document)
  const plot = pickPlot(document)
  const typing = readTyping(page)
  const wikidataId = page.pageprops?.wikibase_item
  const article: MetaArticle = {
    title,
    url: articleUrl(title),
    wikidataId,
    plotHeading: plot?.heading,
    attribution: attributionFor(title, wikidataId, page.revisions?.[0]?.revid),
  }
  const externalIds: Record<string, string> = { wikipedia: title }
  if (wikidataId) externalIds.wikidata = wikidataId
  return {
    // `overview` is deliberately left empty: this is supplemental prose, and a consumer must not be
    // able to mistake it for the primary provider's synopsis.
    synopsis: summary,
    plot: plot ? trimProse(plot.text, MAX_PLOT) : undefined,
    // Year precision only. The article states when the title came out, not a verified release day.
    releaseDate: typing.year ? String(typing.year) : undefined,
    article,
    externalIds,
    matchConfidence: confidence,
  }
}

// ---------------------------------------------------------------- network shapes

interface QueryResponse {
  query?: {
    pages?: WikipediaPage[]
    redirects?: { from?: string; to?: string }[]
    normalized?: { from?: string; to?: string }[]
  }
  error?: { info?: string; code?: string }
}

interface SitelinkResponse {
  entities?: Record<string, { sitelinks?: Record<string, { title?: string }> } | undefined>
}

interface Cached<T> {
  at: number
  value: T
}

/** The enwiki article for a Wikidata item, from a `wbgetentities` sitelinks answer. */
export function sitelinkTitle(payload: SitelinkResponse, qid: string): string | null {
  const title = payload.entities?.[qid]?.sitelinks?.enwiki?.title
  return typeof title === "string" && title.trim() ? title.trim() : null
}

function isQid(value: unknown): value is string {
  return typeof value === "string" && /^Q\d+$/.test(value)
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
  return (
    process.env.MIRU_WIKIPEDIA_USER_AGENT ||
    "Miru/0.2.4 (local media library; Wikipedia shadow metadata)"
  )
}

// ---------------------------------------------------------------- provider

export function createWikipediaProvider(options: MetadataProviderOptions): MetadataProvider {
  const root = path.join(options.cacheDir, "wikipedia")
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

  /** One request at a time, a fixed gap apart, across both Wikimedia hosts. */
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

  /**
   * A MediaWiki request with a timeout, a bounded retry, Retry-After honoured when it is given, and
   * an error raised instead of a retry loop when nothing will improve.
   */
  async function api<T>(host: string, params: Record<string, string>): Promise<T> {
    const url = new URL(host)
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
      if (!response.ok) throw new Error(`Wikipedia answered ${response.status}.`)
      const payload = (await response.json()) as T & { error?: { info?: string; code?: string } }
      if (payload && typeof payload === "object" && payload.error) {
        throw new Error(payload.error.info || payload.error.code || "Wikipedia returned an error.")
      }
      return payload
    }
    return gate(() => attempt(MAX_RETRIES))
  }

  async function drop(key: string) {
    failures.delete(key)
    await fs.rm(fileFor(key), { force: true }).catch(() => {})
  }

  /** Cached, de-duplicated and failure-limited: a broken lookup is not retried on every page view. */
  async function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
    const failedAt = failures.get(key) || 0
    if (Date.now() - failedAt < FAILURE_TTL) throw new Error("The last Wikipedia lookup failed; trying again later.")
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

  /**
   * Page content by title. MediaWiki only returns a full article for one title per request, so a
   * multi-title call always asks for intros — which is what identification needs.
   */
  async function pageInfo(titles: string[], full: boolean): Promise<WikipediaPage[]> {
    const wanted = [...new Set(titles.map((title) => title.trim()).filter(Boolean))]
    if (wanted.length === 0) return []
    const usable = full ? wanted.slice(0, 1) : wanted.slice(0, MAX_SEARCH)
    const introOnly = !full || usable.length > 1
    const key = `pages:${introOnly ? "intro" : "full"}:${usable.slice().sort().join("|")}`
    const answer = await cached<QueryResponse>(key, ARTICLE_TTL, () =>
      api<QueryResponse>(API, {
        action: "query",
        format: "json",
        formatversion: "2",
        prop: "extracts|revisions|pageprops",
        explaintext: "1",
        exsectionformat: "wiki",
        exlimit: String(Math.max(1, usable.length)),
        rvprop: "ids|timestamp",
        ppprop: "wikibase_item",
        redirects: "1",
        titles: usable.join("|"),
        ...(introOnly ? { exintro: "1" } : {}),
      }),
    )
    return (answer.query?.pages || []).filter((page) => page && typeof page.title === "string" && page.title)
  }

  /** Article search. A generator returns the intros in the same request, so one search is one call. */
  async function searchPages(term: string): Promise<WikipediaPage[]> {
    const clean = term.replace(/[|"\\[\]{}()]/g, " ").replace(/\s+/g, " ").trim()
    if (!clean) return []
    const key = `search:${normalizeTitle(clean)}`
    const answer = await cached<QueryResponse>(key, SEARCH_TTL, () =>
      api<QueryResponse>(API, {
        action: "query",
        format: "json",
        formatversion: "2",
        generator: "search",
        gsrsearch: clean,
        gsrnamespace: "0",
        gsrlimit: String(MAX_SEARCH),
        prop: "extracts|pageprops",
        exintro: "1",
        explaintext: "1",
        exsectionformat: "wiki",
        exlimit: String(MAX_SEARCH),
        ppprop: "wikibase_item",
        redirects: "1",
      }),
    )
    const pages = (answer.query?.pages || []).filter(
      (page) => page && typeof page.title === "string" && page.title && !page.missing,
    )
    pages.sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    return pages
  }

  /** The confirmed English Wikipedia article for a Wikidata item. */
  async function titleForQid(qid: string): Promise<string | null> {
    if (!isQid(qid)) return null
    const answer = await cached<SitelinkResponse>(`sitelink:${qid}`, ARTICLE_TTL, () =>
      api<SitelinkResponse>(WIKIDATA_API, {
        action: "wbgetentities",
        format: "json",
        ids: qid,
        props: "sitelinks",
        sitefilter: "enwiki",
      }),
    )
    return sitelinkTitle(answer, qid)
  }

  /**
   * An article as a candidate. Returns null when the article does not say it is a film or a series:
   * a franchise page, a character page and a biography are not "the film" merely because they rank
   * near one, and treating them as candidates is how a wrong title gets picked. `confirmed` is only
   * set for an article reached through a Wikidata sitelink, where the identifier — not the prose —
   * establishes what the page is about.
   */
  function toCandidate(page: WikipediaPage, target: ArticleTarget, confirmed = false): WikipediaCandidate | null {
    const title = page.title || ""
    const typing = readTyping(page)
    if (typing.disambiguation) return null
    if (!typing.kind && !confirmed) return null
    const score = matchScore({ title: plainArticleTitle(title), year: typing.year }, target)
    const confidence = typing.kind === target.kind ? score + 1 : score
    return {
      tmdbId: title,
      kind: typing.kind || target.kind,
      title: plainArticleTitle(title),
      year: typing.year,
      overview: trimProse(splitExtract(page.extract || "").lead, 240),
      article: title,
      articleUrl: articleUrl(title),
      wikidataId: page.pageprops?.wikibase_item,
      confidence,
    }
  }

  /** Prefer a confirmed Wikidata article, then a uniquely confident title search. */
  async function identifyArticle(target: ArticleTarget): Promise<ArticleIdentification> {
    const wanted: ArticleTarget = { ...target, title: target.title.trim() }

    if (wanted.qid && isQid(wanted.qid)) {
      try {
        const title = await titleForQid(wanted.qid)
        if (title) {
          const pages = await pageInfo([title], true)
          const page = pages.find((entry) => !entry.missing)
          if (page) {
            const typing = readTyping(page)
            if (typing.disambiguation) {
              return { match: null, candidates: [], reason: "That Wikipedia article is a disambiguation page." }
            }
            const candidate = toCandidate(page, wanted, true) as WikipediaCandidate
            if (typing.kind && typing.kind !== wanted.kind) {
              return {
                match: null,
                candidates: [candidate],
                reason: `The article for ${wanted.qid} is about a ${typing.kind === "tv" ? "television series" : "film"}, not a ${wanted.kind === "tv" ? "television series" : "film"}.`,
              }
            }
            return { match: candidate, candidates: [candidate] }
          }
        }
      } catch (error) {
        options.log(`Wikipedia sitelink lookup failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    if (!wanted.title) return { match: null, candidates: [], reason: "The item has no title to search for." }

    let pages: WikipediaPage[] = []
    try {
      pages = await searchPages(wanted.title)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      options.log(`Wikipedia search failed: ${reason}`)
      return { match: null, candidates: [], reason }
    }

    const seen = new Set<string>()
    const candidates = pages
      .filter((page) => !page.missing)
      // A redirect and its target can both be answered; one article is still one candidate.
      .filter((page) => {
        const title = page.title || ""
        if (!title || seen.has(title)) return false
        seen.add(title)
        return true
      })
      .map((page) => toCandidate(page, wanted))
      .filter((candidate): candidate is WikipediaCandidate => candidate !== null && candidate.kind === wanted.kind)
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, MAX_CANDIDATES)
    const match = chooseArticle(candidates)
    return {
      match,
      candidates,
      reason: match
        ? undefined
        : candidates.length > 0
          ? "More than one article could be the title, or none matched its year."
          : "No film or television article was found for that title.",
    }
  }

  function agreement(page: WikipediaPage, wanted: { title: string; year?: number; kind: MetaKind }) {
    const typing = readTyping(page)
    const score = matchScore({ title: plainArticleTitle(page.title || ""), year: typing.year }, wanted)
    return { score, kindMatches: typing.kind === wanted.kind, typing }
  }

  async function detailsOf(match: MetaMatch, fresh = false): Promise<MetaDetails> {
    const key = `article:${match.tmdbId}`
    if (fresh) await drop(key)
    return cached<MetaDetails>(key, ARTICLE_TTL, async () => {
      const pages = await pageInfo([match.tmdbId], true)
      const page = pages.find((entry) => !entry.missing)
      if (!page) throw new Error("The Wikipedia article was not found.")
      const { score, kindMatches } = agreement(page, match)
      return detailsFromArticle(page, match.kind, score + (kindMatches ? 1 : 0))
    })
  }

  async function peekDetails(match: MetaMatch): Promise<MetaDetails | null> {
    const stored = await readJson<MetaDetails>(fileFor(`article:${match.tmdbId}`))
    return stored?.value || null
  }

  async function matchFor(item: MetaItem): Promise<MetaMatch | null> {
    // Automatic shadow matches are not persisted: a wrong article must not become sticky, and only
    // an explicit setMatch — which nothing in the app calls — writes a match.
    const remembered = (await loadMatches())[keyFor(item)]
    if (remembered) return remembered
    const kind = kindOf(item)
    const { title, year } = queryOf(item)
    if (!title) return null
    const found = await identifyArticle({ title, year, kind, qid: providerIdsOf(item).wikidata })
    if (!found.match) return null
    return {
      kind: found.match.kind,
      tmdbId: found.match.tmdbId,
      title: found.match.article,
      year: found.match.year,
      source: "auto",
      updatedAt: new Date().toISOString(),
    }
  }

  async function search(query: string, kind?: MetaKind): Promise<MetaCandidate[]> {
    const title = query.trim()
    if (!title) return []
    const kinds: MetaKind[] = kind ? [kind] : ["movie", "tv"]
    const results: WikipediaCandidate[] = []
    const problems: string[] = []
    for (const each of kinds) {
      try {
        const pages = await searchPages(title)
        for (const page of pages) {
          // A "may refer to" list, a franchise or a character is never an article candidate.
          const candidate = toCandidate(page, { title, kind: each })
          if (candidate && candidate.kind === each) results.push(candidate)
        }
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error))
        options.log(`Wikipedia search failed: ${problems[problems.length - 1]}`)
      }
    }
    if (results.length === 0 && problems.length > 0) throw new Error(problems[0])
    const unique = new Map(results.map((candidate) => [`${candidate.kind}:${candidate.article}`, candidate]))
    return [...unique.values()]
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, MAX_CANDIDATES)
      // `confidence` and the article URL are evaluation detail, not part of the candidate contract.
      .map(({ confidence: _confidence, article: _article, articleUrl: _url, wikidataId: _qid, ...candidate }) => candidate)
  }

  return {
    id: "wikipedia",
    name: "Wikipedia",
    attribution: {
      name: "Wikipedia",
      url: "https://en.wikipedia.org/",
      notice: LICENCE_NOTICE,
      licence: LICENCE,
      licenceUrl: LICENCE_URL,
      termsUrl: "https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use",
    },
    capabilities: makeCapabilities(WIKIPEDIA_CAPABILITIES),

    configured: () => true,

    search,

    async knownMatch(item: MetaItem) {
      return (await loadMatches())[keyFor(item)] || null
    },

    match: (item: MetaItem) => matchFor(item),

    details: (match: MetaMatch, fresh = false) => detailsOf(match, fresh),

    peek: (match: MetaMatch) => peekDetails(match),

    async images(): Promise<MetadataArtwork> {
      // No article image is ever treated as a poster: Wikipedia image licensing is per-file and
      // frequently non-free, so artwork stays outside this provider.
      return { posters: [], backdrops: [], logos: [] }
    },

    originalArtworkUrl() {
      return ""
    },

    async seasonEpisodes(_match: MetaMatch, _season: number): Promise<Record<string, MetaEpisode>> {
      return {}
    },

    async refresh(match: MetaMatch) {
      await drop(`article:${match.tmdbId}`)
      return detailsOf(match, true)
    },

    async forget(match: MetaMatch) {
      await drop(`article:${match.tmdbId}`)
    },

    async forItem(item: MetaItem): Promise<MetaResult> {
      const kind = kindOf(item)
      let match: MetaMatch | null = null
      try {
        match = await matchFor(item)
      } catch (error) {
        options.log(`Wikipedia lookup failed: ${error instanceof Error ? error.message : String(error)}`)
        return { configured: true, match: null, details: null, kind }
      }
      if (!match) return { configured: true, match: null, details: null, kind }
      try {
        return { configured: true, match, details: await detailsOf(match), kind }
      } catch (error) {
        options.log(`Wikipedia article failed: ${error instanceof Error ? error.message : String(error)}`)
        return { configured: true, match, details: null, kind }
      }
    },

    async setMatch(item: MetaItem, id: string, kind: MetaKind, title?: string, year?: number) {
      const article = id.trim()
      if (!article) throw new Error("That is not a Wikipedia article.")
      const next: MetaMatch = {
        kind,
        tmdbId: article,
        title: title || article,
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
