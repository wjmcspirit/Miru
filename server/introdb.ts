import { promises as fs } from "node:fs"
import path from "node:path"
import { TICKS, type MediaSegment, type SegmentType } from "./segments"

/**
 * TheIntroDB: where the intro, recap, credits and preview are, for files that do not say so
 * themselves.
 *
 * A chapter marker is the best answer and a range set by hand is the one a person meant, so both
 * are asked first; this is the third answer, for shows whose files are plain encodes with no
 * chapters and which nobody has set by hand. Its identity is the TMDb id the library already
 * matched, plus the season and episode numbers, so nothing has to be scanned or fingerprinted
 * here: one small request when an episode starts, and the answer is kept.
 *
 * What it is not:
 *
 *   - It is never asked during a scan. The public endpoint allows 5,000 reads a day from one
 *     address, and a library of thousands of files would spend that before a viewer saw anything.
 *     Asking when an episode is opened costs one read per episode, once.
 *   - A failure never reaches the player. No network, a rate limit or an unknown title is simply
 *     "no answer", and the chapter and hand-set answers stand on their own.
 *   - Nothing is assumed about a title the database does not know: a 404 is remembered as "empty"
 *     for a few days, so asking again tomorrow costs nothing.
 */

export type IntroDbKind = "movie" | "tv"

export interface IntroDbQuery {
  /** TMDb is what the library matches against; the other ids are used when a file has them. */
  tmdbId?: string | null
  tvdbId?: string | null
  imdbId?: string | null
  kind: IntroDbKind
  season?: number | null
  episode?: number | null
  /** The file's own length, which the database uses to pick between cuts of the same title. */
  durationTicks: number
  itemId: string
}

interface StoredInterval {
  type: SegmentType
  startMs: number | null
  endMs: number | null
}

interface StoredAnswer {
  at: number
  /** False when the database answered "nothing has been submitted for this" (a 404). */
  found: boolean
  intervals: StoredInterval[]
}

interface StoredFile {
  version: 1
  answers: Record<string, StoredAnswer>
}

export const INTRODB_BASE = "https://api.theintrodb.org/v4"

/** A found answer is good for a month; "nothing yet" is worth asking about again sooner. */
const FOUND_TTL = 30 * 24 * 60 * 60 * 1000
const MISSING_TTL = 3 * 24 * 60 * 60 * 1000
const MIN_SEGMENT_MS = 3000
const MAX_INTRO_MS = 10 * 60 * 1000
const TIMEOUT_MS = 8000

/** The four kinds the API groups by, and the names the player uses. */
const GROUPS: { field: string; type: SegmentType }[] = [
  { field: "recap", type: "Recap" },
  { field: "preview", type: "Preview" },
  { field: "intro", type: "Intro" },
  { field: "credits", type: "Outro" },
]

export class IntroDb {
  private data: StoredFile = { version: 1, answers: {} }
  private queue: Promise<void> = Promise.resolve()
  private readonly base: string
  private readonly fetchImpl: typeof fetch
  private readonly log: (message: string) => void

  constructor(
    private file: string,
    options: { base?: string; fetch?: typeof fetch; log?: (message: string) => void } = {},
  ) {
    this.base = options.base || INTRODB_BASE
    this.fetchImpl = options.fetch || fetch
    this.log = options.log || (() => {})
  }

  async load() {
    try {
      const raw = JSON.parse(await fs.readFile(this.file, "utf8")) as Partial<StoredFile>
      const answers: Record<string, StoredAnswer> = {}
      for (const [key, value] of Object.entries(raw.answers || {})) {
        if (!value || typeof value !== "object" || !Array.isArray(value.intervals)) continue
        answers[key] = {
          at: Number(value.at) || 0,
          found: Boolean(value.found),
          intervals: value.intervals.filter(
            (interval) => interval && typeof interval.type === "string" && (typeof interval.startMs === "number" || typeof interval.endMs === "number"),
          ),
        }
      }
      this.data = { version: 1, answers }
    } catch {
      // No file is the ordinary first launch; a damaged one is simply empty.
    }
  }

  /**
   * The segments the database knows for this file, in the player's shape, or an empty list.
   *
   * Nothing here throws: an answer that cannot be fetched is an ordinary "not known", because a
   * skip button is an extra and the episode must start regardless.
   */
  async segments(query: IntroDbQuery): Promise<MediaSegment[]> {
    const key = this.keyFor(query)
    if (!key) return []
    const cached = this.data.answers[key]
    if (cached && Date.now() - cached.at < (cached.found ? FOUND_TTL : MISSING_TTL)) {
      return this.toSegments(query, cached.intervals, query.durationTicks)
    }

    const answer = await this.fetchAnswer(query)
    if (!answer) return []
    this.data.answers[key] = answer
    await this.save()
    return this.toSegments(query, answer.intervals, query.durationTicks)
  }

  /** How many answers are kept, for the dashboard and for a quick look at a running server. */
  size() {
    return Object.keys(this.data.answers).length
  }

  private keyFor(query: IntroDbQuery) {
    // TMDb first: it is the id every matched item has, and the API resolves the others itself.
    const identity = query.tmdbId
      ? `tmdb:${query.tmdbId}`
      : query.tvdbId
        ? `tvdb:${query.tvdbId}`
        : query.imdbId
          ? `imdb:${query.imdbId}`
          : ""
    if (!identity) return ""
    const place = query.kind === "tv" ? `s${query.season ?? ""}e${query.episode ?? ""}` : "movie"
    return `${query.kind}|${identity}|${place}`
  }

  private url(query: IntroDbQuery) {
    const url = new URL(`${this.base}/media`)
    if (query.tmdbId) url.searchParams.set("tmdb_id", query.tmdbId)
    else if (query.tvdbId) url.searchParams.set("tvdb_id", query.tvdbId)
    else if (query.imdbId) url.searchParams.set("imdb_id", query.imdbId)
    url.searchParams.set("type", query.kind)
    if (query.kind === "tv") {
      if (query.season == null || query.episode == null) return null
      url.searchParams.set("season", String(query.season))
      url.searchParams.set("episode", String(query.episode))
    }
    const milliseconds = Math.round(query.durationTicks / (TICKS / 1000))
    if (milliseconds > 0) url.searchParams.set("duration_ms", String(milliseconds))
    return url
  }

  private async fetchAnswer(query: IntroDbQuery): Promise<StoredAnswer | null> {
    const request = this.url(query)
    if (!request) return null
    let response: Response
    try {
      response = await this.fetchImpl(request, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (error) {
      this.log(`TheIntroDB could not be reached: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }

    if (response.status === 404) {
      // no_submissions is the ordinary answer for a title nobody has timed yet; nothing to log.
      return { at: Date.now(), found: false, intervals: [] }
    }
    if (!response.ok) {
      this.log(`TheIntroDB answered ${response.status} for ${request.pathname}`)
      return null
    }

    let body: Record<string, unknown>
    try {
      body = (await response.json()) as Record<string, unknown>
    } catch {
      return null
    }

    const intervals: StoredInterval[] = []
    for (const group of GROUPS) {
      const list = body[group.field]
      if (!Array.isArray(list)) continue
      for (const entry of list) {
        if (!entry || typeof entry !== "object") continue
        const start = (entry as { start_ms?: unknown }).start_ms
        const end = (entry as { end_ms?: unknown }).end_ms
        const startMs = typeof start === "number" ? start : null
        const endMs = typeof end === "number" ? end : null
        if (startMs === null && endMs === null) continue
        intervals.push({ type: group.type, startMs, endMs })
      }
    }
    return { at: Date.now(), found: intervals.length > 0, intervals }
  }

  /**
   * Milliseconds become ticks and are held inside the file: a null start means the title sequence
   * opens the file, and a null end on credits means they run to the end of it.
   */
  private toSegments(query: IntroDbQuery, intervals: StoredInterval[], durationTicks: number): MediaSegment[] {
    const out: MediaSegment[] = []
    for (const interval of intervals) {
      const start = ticks(Math.max(0, interval.startMs ?? 0), durationTicks)
      const end = ticks(Math.min(interval.endMs ?? durationTicks / (TICKS / 1000), durationTicks / (TICKS / 1000)), durationTicks)
      if (end - start < MIN_SEGMENT_MS * (TICKS / 1000)) continue
      if (interval.type === "Intro" && end - start > MAX_INTRO_MS * (TICKS / 1000)) continue
      if (out.some((segment) => segment.Type === interval.type)) continue
      out.push({
        Id: `introdb-${interval.type}-${start}`,
        ItemId: query.itemId,
        Type: interval.type,
        StartTicks: start,
        EndTicks: end,
      })
    }
    return out.sort((a, b) => a.StartTicks - b.StartTicks)
  }

  private save(): Promise<void> {
    this.queue = this.queue.then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true })
      const temporary = `${this.file}.tmp`
      await fs.writeFile(temporary, JSON.stringify(this.data, null, 2), "utf8")
      await fs.rename(temporary, this.file)
    })
    return this.queue
  }
}

/** A millisecond time on the file's own clock, held inside the file and rounded to ticks. */
function ticks(milliseconds: number, durationTicks: number) {
  return Math.max(0, Math.min(Math.round((milliseconds * TICKS) / 1000), durationTicks))
}
