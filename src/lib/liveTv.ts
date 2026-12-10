import type { Item } from "./types"

function sameChannel(left: string | undefined, right: string) {
  return (left || "").toLowerCase() === right.toLowerCase()
}

export function isLiveTvChannel(item: Pick<Item, "Type"> | null | undefined) {
  const kind = (item?.Type || "").toLowerCase()
  return (
    kind === "tvchannel" ||
    kind === "channel" ||
    kind === "livetvchannel" ||
    kind === "livetvprogram" ||
    kind === "tvprogram"
  )
}

/** Live channels always open with the live playback path (see Player `live=1`). */
export function channelPlayHref(channelId: string) {
  return `/play/${channelId}?resume=0&live=1`
}

export const GUIDE_SLOT_MINUTES = 30
/** The guide is a rolling two hours: enough to choose from, short enough to read at a glance. */
export const GUIDE_HOURS = 2

export interface GuideSlot {
  start: Date
  label: string
}

export interface GuideSegment {
  program: Item | null
  slots: number
}

/** Align `when` to the start of the current guide slot (30 minutes). */
export function guideWindowStart(when = new Date(), slotMinutes = GUIDE_SLOT_MINUTES) {
  const start = new Date(when)
  start.setSeconds(0, 0)
  const minutes = start.getMinutes()
  start.setMinutes(minutes - (minutes % slotMinutes))
  return start
}

export function guideSlots(now = new Date(), hours = GUIDE_HOURS, slotMinutes = GUIDE_SLOT_MINUTES): GuideSlot[] {
  const start = guideWindowStart(now, slotMinutes)
  const count = Math.ceil((hours * 60) / slotMinutes)
  const slots: GuideSlot[] = []
  for (let index = 0; index < count; index += 1) {
    const at = new Date(start.getTime() + index * slotMinutes * 60_000)
    slots.push({
      start: at,
      label: at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
    })
  }
  return slots
}

export function guideWindowEnd(now = new Date(), hours = GUIDE_HOURS, slotMinutes = GUIDE_SLOT_MINUTES) {
  const slots = guideSlots(now, hours, slotMinutes)
  const last = slots[slots.length - 1]
  return new Date(last.start.getTime() + slotMinutes * 60_000)
}

function programStart(program: Item) {
  const value = Date.parse(program.StartDate || "")
  return Number.isFinite(value) ? value : Number.NaN
}

function programEnd(program: Item) {
  const value = Date.parse(program.EndDate || "")
  return Number.isFinite(value) ? value : Number.NaN
}

function matchesChannel(program: Item, channelId: string, channelName?: string) {
  if (sameChannel(program.ChannelId, channelId)) return true
  if (!channelName || !program.ChannelName) return false
  return program.ChannelName.toLowerCase() === channelName.toLowerCase()
}

/** The program airing on a channel at an instant, if any. */
export function programAt(programs: Item[], channelId: string, instant: Date, channelName?: string): Item | null {
  const time = instant.getTime()
  for (const program of programs) {
    if (!matchesChannel(program, channelId, channelName)) continue
    const start = programStart(program)
    const end = programEnd(program)
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue
    if (start <= time && end > time) return program
  }
  return null
}

/** One row of the guide: merged cells for the same program across adjacent slots. */
export function guideRow(
  programs: Item[],
  channel: Pick<Item, "Id" | "Name">,
  slots: GuideSlot[],
): GuideSegment[] {
  const segments: GuideSegment[] = []
  let index = 0
  while (index < slots.length) {
    const program = programAt(programs, channel.Id, slots[index].start, channel.Name)
    let span = 1
    while (index + span < slots.length) {
      const next = programAt(programs, channel.Id, slots[index + span].start, channel.Name)
      if ((next?.Id || null) !== (program?.Id || null)) break
      span += 1
    }
    segments.push({ program, slots: span })
    index += span
  }
  return segments
}

export function programTimeLabel(program: Item) {
  const start = programStart(program)
  const end = programEnd(program)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return program.Name || "Program"
  const from = new Date(start).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  const to = new Date(end).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  return `${from} – ${to}`
}

export interface GuideWindow {
  start: Date
  end: Date
}

export interface PlacedProgram {
  program: Item | null
  start: Date
  end: Date
  /** Where the segment begins in the window, 0 at its start and 1 at its end. */
  left: number
  /** How much of the window it covers, 0 to 1. */
  width: number
}

/** The `hours` that follow `start`. */
export function guideWindow(start: Date, hours = GUIDE_HOURS): GuideWindow {
  return { start: new Date(start), end: new Date(start.getTime() + hours * 60 * 60_000) }
}

/** The window that holds `when`, aligned to the half hour. */
export function guideWindowNow(when = new Date(), hours = GUIDE_HOURS): GuideWindow {
  return guideWindow(guideWindowStart(when), hours)
}

/** Whether the clock has run past a window: the guide moves on so NOW stays on screen. */
export function guideWindowExpired(span: GuideWindow, now = new Date()) {
  return span.end.getTime() <= now.getTime()
}

/**
 * Whether a new half hour began after the window did. The guide rolls on at that boundary, rather
 * than waiting for its last minute to leave the screen: the viewer reads the same two hours either
 * way, and NOW is never at the edge of them.
 */
export function guideWindowStale(span: GuideWindow, now = new Date()) {
  return guideWindowStart(now).getTime() > span.start.getTime()
}

/**
 * How long a programme has left - "43m left", "1h 12m left" - and nothing once it has ended. The
 * hero states it beside the times, so a viewer who is choosing knows how much of the programme is
 * still to come.
 */
export function timeLeft(program: Item, now = new Date()) {
  const start = programStart(program)
  const end = programEnd(program)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return ""
  // A listing that has not begun has no time left to state: the hero follows the viewer's own
  // choice, and "55m left" under a programme that starts in 25 minutes would be a lie.
  if (start > now.getTime()) return ""
  const minutes = Math.ceil((end - now.getTime()) / 60_000)
  if (minutes <= 0) return ""
  if (minutes < 60) return `${minutes}m left`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours}h ${rest}m left` : `${hours}h left`
}

/**
 * How far the airing programme has run: 0 at its start, 1 at its end, null when it is not on the
 * clock. The card draws its bar only when this is a number, so an ended listing cannot look live.
 */
export function liveProgress(program: Item | null, now = new Date()): number | null {
  if (!program) return null
  const start = programStart(program)
  const end = programEnd(program)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null
  const at = now.getTime()
  if (at < start || at >= end) return null
  return Math.min(1, Math.max(0, (at - start) / (end - start)))
}

/** The three lines a Live TV card carries: programme, channel, episode and time left. */
export function liveCardLines(
  program: Item | null,
  channel: Pick<Item, "Name" | "ChannelNumber">,
  now = new Date(),
) {
  const name = channel.Name || "Channel"
  const number = channel.ChannelNumber ? String(channel.ChannelNumber) : ""
  const labels = program ? programmeLabels(program) : { title: "", sub: "" }
  const title = program?.SeriesName || labels.title || name
  const time = program ? timeLeft(program, now) || (program.StartDate ? programTimeLabel(program) : "") : ""
  return {
    title,
    channel: [name, number ? `CH ${number}` : ""].filter(Boolean).join(" • "),
    detail: program ? [labels.sub, time].filter(Boolean).join(" · ") : "",
  }
}

function episodeCode(program: Item) {
  const season = program.SeasonNumber ?? program.ParentIndexNumber
  const episode = program.EpisodeNumber ?? program.IndexNumber
  if (!season && !episode) return ""
  const pad = (value: number) => String(value).padStart(2, "0")
  return `S${pad(season || 0)}E${pad(episode || 0)}`
}

/**
 * A programme's two lines. A guide listing that names both the programme and the episode is drawn
 * as the programme with the episode under it, and an episode without one keeps the programme's own
 * name: the hero and every card state the same rule, so the screen can never name one thing at the
 * top and another in the grid.
 */
export function programmeLabels(program: Item) {
  const name = program.Name || ""
  const episode = program.EpisodeTitle || ""
  const title = name || episode || "Programme"
  const sub = [episodeCode(program), episode && episode !== title ? episode : ""].filter(Boolean).join(" · ")
  return { title, sub }
}

/** A programme's times with the day they belong to: "Today, 2:58 – 3:51 PM". */
export function programWhenLabel(program: Item, now = new Date()) {
  const start = programStart(program)
  if (!Number.isFinite(start)) return "No listing"
  const at = new Date(start)
  const day = at.toDateString() === now.toDateString() ? "Today" : at.toLocaleDateString([], { weekday: "long" })
  return `${day}, ${programTimeLabel(program)}`
}

/**
 * How far the guide's listings reach.
 *
 * Tunarr holds more than one day, so the end can be tomorrow or later. A bare time would then
 * read as if it were today - a guide at 5:30 PM that says "listings to 4:38 PM" is telling the
 * viewer the listings stop before they start. The day is named only when it is not the window's
 * own day.
 */
export function listingsReach(end: Date, day: Date) {
  const at = end.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  if (end.toDateString() === day.toDateString()) return at
  return `${end.toLocaleDateString([], { weekday: "long" })} ${at}`
}

/** Where `now` falls across the window: 0 at its start, 1 at its end, null outside it. */
export function nowMark(span: GuideWindow, now = new Date()): number | null {
  const from = span.start.getTime()
  const length = span.end.getTime() - from
  if (!(length > 0)) return null
  const at = now.getTime()
  if (at < from || at >= from + length) return null
  return (at - from) / length
}

/**
 * One channel's row on the real clock: every program where its own start and end actually fall,
 * and the gaps between them kept as empty segments. A listing that begins before the one already
 * placed has ended is skipped rather than drawn across it, so an overlapping program can never
 * cover its neighbour - the same "first listing wins" the slot model had.
 */
export function placedRow(programs: Item[], channel: Pick<Item, "Id" | "Name">, span: GuideWindow): PlacedProgram[] {
  const from = span.start.getTime()
  const length = span.end.getTime() - from
  if (!(length > 0)) return []
  const airing: { program: Item; start: number; end: number }[] = []
  for (const program of programs) {
    if (!matchesChannel(program, channel.Id, channel.Name)) continue
    const start = programStart(program)
    const end = programEnd(program)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue
    if (end <= from || start >= from + length) continue
    airing.push({ program, start, end })
  }
  airing.sort((left, right) => left.start - right.start || left.end - right.end)
  const placed: PlacedProgram[] = []
  const push = (program: Item | null, start: number, end: number) => {
    placed.push({
      program,
      start: new Date(start),
      end: new Date(end),
      left: (start - from) / length,
      width: (end - start) / length,
    })
  }
  let cursor = from
  for (const entry of airing) {
    if (entry.start >= from + length) break
    const start = Math.max(entry.start, cursor)
    if (start >= entry.end) continue
    if (start > cursor) push(null, cursor, start)
    const end = Math.min(entry.end, from + length)
    push(entry.program, start, end)
    cursor = end
    if (cursor >= from + length) break
  }
  if (cursor < from + length) push(null, cursor, from + length)
  return placed
}
