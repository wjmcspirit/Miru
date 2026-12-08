import { promises as fs } from "node:fs"
import path from "node:path"

/**
 * Media segments: the intro, recap and credits points the server hands to the app.
 *
 * Miru does not analyse audio yet. What it can answer honestly comes from two places: the chapter
 * markers already inside the file (a chapter called "Intro" or "End Credits" is a real answer), and
 * one range per show set by the household in the server dashboard. A chapter answer is only used
 * for a type nobody has set by hand, so an explicit choice always wins.
 */

export type SegmentType = "Intro" | "Outro" | "Recap" | "Preview" | "Commercial"

/** One chapter as ffprobe reports it, converted to ticks when the file is scanned. */
export interface ChapterMark {
  startTicks: number
  endTicks: number
  title: string
}

export interface MediaSegment {
  Id: string
  ItemId: string
  Type: SegmentType
  StartTicks: number
  EndTicks: number
}

/** A range set by hand, in seconds. Credits are measured back from the end of the file. */
export interface SkipRange {
  introStart?: number | null
  introEnd?: number | null
  creditsOffset?: number | null
}

export const TICKS = 10_000_000

const MIN_SEGMENT = 3 * TICKS
/** A "chapter" this long is not a title sequence, whatever it is called. */
const MAX_INTRO = 10 * 60 * TICKS

/**
 * Chapter names, in the order they are tried.
 *
 * "Opening Credits" is an intro, not an ending, so it is asked before the credits rule; "End
 * Credits" only ever reaches the credits rule. The boundaries keep a chapter called "Intro to
 * Physics" in a documentary from being read as a title sequence only when the word stands alone.
 */
const RULES: { type: SegmentType; test: RegExp }[] = [
  { type: "Recap", test: /(^|[\s._:(-])(recap|previously)(?=$|[\s._:)-])/i },
  { type: "Preview", test: /(^|[\s._:(-])(preview|next episode|next time|on the next)(?=$|[\s._:)-])/i },
  { type: "Intro", test: /(^|[\s._:(-])(intro|introduction|op|opening|opening credits|main title|title sequence)[0-9]*(?=$|[\s._:)-])/i },
  { type: "Outro", test: /(^|[\s._:(-])(credits|end credits|ending|outro|ed|closing)[0-9]*(?=$|[\s._:)-])/i },
  { type: "Commercial", test: /(^|[\s._:(-])(commercial|commercials|ad break|adverts?)(?=$|[\s._:)-])/i },
]

export function chapterType(title: string): SegmentType | null {
  const name = String(title || "").trim()
  if (!name) return null
  for (const rule of RULES) if (rule.test.test(name)) return rule.type
  return null
}

/** The segments a file's own chapter markers describe. */
export function chapterSegments(itemId: string, chapters: ChapterMark[], durationTicks: number): MediaSegment[] {
  const out: MediaSegment[] = []
  for (const chapter of chapters) {
    const type = chapterType(chapter.title)
    if (!type) continue
    const start = Math.max(0, Math.min(chapter.startTicks, durationTicks))
    const end = Math.min(chapter.endTicks, durationTicks)
    const length = end - start
    if (length < MIN_SEGMENT) continue
    if (type === "Intro" && length > MAX_INTRO) continue
    // Two chapters can name the same thing ("Credits", "End Credits"); the first one wins.
    if (out.some((segment) => segment.Type === type)) continue
    out.push({ Id: `chapter-${type}-${start}`, ItemId: itemId, Type: type, StartTicks: start, EndTicks: end })
  }
  return out
}

function seconds(value: unknown): number | null {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

/** The segments a household's own range describes, clamped to the file in front of it. */
export function manualSegments(itemId: string, durationTicks: number, range: SkipRange | null): MediaSegment[] {
  if (!range) return []
  const out: MediaSegment[] = []
  const start = seconds(range.introStart)
  const end = seconds(range.introEnd)
  if (start != null && end != null && end * TICKS - start * TICKS >= MIN_SEGMENT) {
    const from = Math.min(start * TICKS, durationTicks)
    const to = Math.min(end * TICKS, durationTicks)
    if (to - from >= MIN_SEGMENT) out.push({ Id: `manual-Intro-${Math.round(from)}`, ItemId: itemId, Type: "Intro", StartTicks: from, EndTicks: to })
  }
  const credits = seconds(range.creditsOffset)
  if (credits != null && credits > 0 && durationTicks > 0) {
    const from = Math.max(0, durationTicks - credits * TICKS)
    if (durationTicks - from >= MIN_SEGMENT) out.push({ Id: `manual-Outro-${Math.round(from)}`, ItemId: itemId, Type: "Outro", StartTicks: from, EndTicks: durationTicks })
  }
  return out
}

/**
 * Everything the server knows about one file. A type set by hand replaces the chapter's answer for
 * that type only, so setting credits by hand does not throw away an intro the file already names.
 */
export function segmentsFor(
  itemId: string,
  durationTicks: number,
  chapters: ChapterMark[],
  range: SkipRange | null,
): MediaSegment[] {
  const manual = manualSegments(itemId, durationTicks, range)
  const taken = new Set(manual.map((segment) => segment.Type))
  const fromChapters = chapterSegments(itemId, chapters, durationTicks).filter((segment) => !taken.has(segment.Type))
  return [...manual, ...fromChapters].sort((a, b) => a.StartTicks - b.StartTicks)
}

export function cleanSkip(range: SkipRange): SkipRange {
  const introStart = seconds(range.introStart)
  const introEnd = seconds(range.introEnd)
  const creditsOffset = seconds(range.creditsOffset)
  const next: SkipRange = {}
  if (introStart != null && introEnd != null && introEnd - introStart >= 3) {
    next.introStart = Math.round(introStart)
    next.introEnd = Math.round(introEnd)
  }
  if (creditsOffset != null && creditsOffset >= 3) next.creditsOffset = Math.round(creditsOffset)
  return next
}

export function skipSummary(range: SkipRange | null): string {
  if (!range) return ""
  const parts: string[] = []
  if (range.introStart != null && range.introEnd != null) {
    parts.push(`intro ${clock(range.introStart)}–${clock(range.introEnd)}`)
  }
  if (range.creditsOffset) parts.push(`credits ${clock(range.creditsOffset)} from the end`)
  return parts.join(" · ")
}

function clock(seconds: number) {
  const whole = Math.max(0, Math.round(seconds))
  const minutes = Math.floor(whole / 60)
  const rest = whole % 60
  return `${minutes}:${String(rest).padStart(2, "0")}`
}

interface StoredSkips {
  version: 1
  series: Record<string, SkipRange>
}

/**
 * The ranges set by hand, in one small file beside the server's cache.
 *
 * Chapter answers are rebuilt from the files on every scan and are not stored: they are facts about
 * the file, and a rescan is where they are read again. This file holds only what a person typed,
 * so it is the only thing that has to survive a scan.
 */
export class SkipStore {
  private data: StoredSkips = { version: 1, series: {} }
  private queue: Promise<void> = Promise.resolve()

  constructor(private file: string) {}

  async load() {
    try {
      const raw = JSON.parse(await fs.readFile(this.file, "utf8")) as Partial<StoredSkips>
      const series: Record<string, SkipRange> = {}
      for (const [key, value] of Object.entries(raw.series || {})) {
        if (!value || typeof value !== "object") continue
        const cleaned = cleanSkip(value as SkipRange)
        if (Object.keys(cleaned).length > 0) series[key] = cleaned
      }
      this.data = { version: 1, series }
    } catch {
      // No file is the ordinary first launch; a damaged one is simply empty.
    }
  }

  forSeries(seriesId?: string | null): SkipRange | null {
    if (!seriesId) return null
    return this.data.series[seriesId] || null
  }

  all(): Record<string, SkipRange> {
    return { ...this.data.series }
  }

  setSeries(seriesId: string, range: SkipRange): Promise<void> {
    const cleaned = cleanSkip(range)
    if (Object.keys(cleaned).length === 0) delete this.data.series[seriesId]
    else this.data.series[seriesId] = cleaned
    return this.save()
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
