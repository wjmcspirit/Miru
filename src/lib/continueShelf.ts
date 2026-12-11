import { isInProgress, progressPct } from "./format"
import type { Item } from "./types"

/**
 * One card of the unified Continue watching shelf.
 *
 * `upNext` is true only for an unwatched episode that follows a completed one. The card still
 * paints the series' own artwork; the flag only changes its badge, its copy and whether the
 * progress bar is drawn.
 */
export interface ContinueEntry {
  item: Item
  upNext: boolean
}

/** When a title joined the library, by the newest of the dates the server gave for it. */
function addedAt(item: Item) {
  const created = Date.parse(item.DateCreated || "")
  const media = Date.parse(item.DateLastMediaAdded || "")
  return Math.max(Number.isFinite(created) ? created : 0, Number.isFinite(media) ? media : 0)
}

/** When the viewer last touched this item, in milliseconds, or NaN when the server did not say. */
function lastActiveAt(item: Item) {
  const raw = item.UserData?.LastPlayedDate
  if (!raw) return Number.NaN
  const at = Date.parse(raw)
  return Number.isNaN(at) ? Number.NaN : at
}

/**
 * Is `candidate` the more recently active of two episodes of the same series?
 *
 * The newer `LastPlayedDate` wins. An episode the server gave no date for never displaces one it
 * did, and two episodes the server dated the same - or dated neither - keep the order it returned
 * them in, which is Jellyfin's own resume order.
 */
function moreRecentlyActive(candidate: Item, current: Item) {
  const candidateAt = lastActiveAt(candidate)
  if (Number.isNaN(candidateAt)) return false
  const currentAt = lastActiveAt(current)
  if (Number.isNaN(currentAt)) return true
  return candidateAt > currentAt
}

/**
 * When the viewer last touched an item, with the date it joined the library as the fallback.
 *
 * A resume entry carries `LastPlayedDate`. A played predecessor carries the same field; when a
 * server omits it, the date the episode joined the library is the best timestamp it gave.
 */
function activeAt(item: Item) {
  const played = lastActiveAt(item)
  return Number.isNaN(played) ? addedAt(item) : played
}

/**
 * The series an episode is filed under: its own parent series, by id.
 *
 * Never by name: two shows can share a title, and Jellyfin's ids are the only thing that tells
 * them apart. An episode the server gave no `SeriesId` for is filed under itself, so it is never
 * merged into another show's card - it simply has nothing to be merged with.
 */
function seriesKey(item: Item) {
  return item.SeriesId || `episode:${item.Id}`
}

/**
 * The in-progress half of the shelf: one card per title, with a series counted once.
 *
 * Jellyfin's resume list is one entry per resumable item, so a series left part-way through in
 * several places arrives as several entries. A series is filed under its own `SeriesId` and
 * represented by the episode the viewer was most recently part-way through; every other episode of
 * that series is dropped. A finished, or almost finished, episode is not resumable and so can
 * never displace one that is. Films are not grouped: each is a title in its own right.
 */
export function continueWatching(items: Item[]) {
  const resumable = items.filter((item) => (item.Type === "Movie" || item.Type === "Episode") && isInProgress(item))

  const chosen = new Map<string, number>()
  resumable.forEach((item, index) => {
    if (item.Type !== "Episode") return
    const key = seriesKey(item)
    const best = chosen.get(key)
    if (best == null || moreRecentlyActive(item, resumable[best])) chosen.set(key, index)
  })

  return resumable.filter((item, index) => item.Type !== "Episode" || chosen.get(seriesKey(item)) === index)
}

/**
 * The latest completed episode of each series, by when the viewer finished it.
 *
 * This is what makes an unwatched episode "Up Next" rather than just the first episode of a show
 * nobody has started. Jellyfin's NextUp endpoint also returns that first episode for an untouched
 * series, so the played list is the evidence that a predecessor exists.
 */
function completedAt(played: Item[]) {
  const latest = new Map<string, number>()
  for (const item of played) {
    if (item.Type !== "Episode" || !item.SeriesId) continue
    if (item.UserData?.Played === false) continue
    const at = activeAt(item)
    const current = latest.get(item.SeriesId)
    if (current == null || at > current) latest.set(item.SeriesId, at)
  }
  return latest
}

/**
 * The first unwatched regular episode of a series, in the server's own order.
 *
 * Used only when NextUp names a Season 0 special. A regular episode is preferred; the special is
 * kept when the series has no regular episode left to watch, which is when it is chronologically
 * required.
 */
function firstUnwatchedRegular(episodes: Item[]) {
  return (
    episodes.find(
      (episode) =>
        episode.Type === "Episode" &&
        episode.ParentIndexNumber !== 0 &&
        !episode.UserData?.Played &&
        !isInProgress(episode) &&
        progressPct(episode) === 0,
    ) || null
  )
}

/**
 * The one Continue watching list: in-progress titles and the next unwatched episode of a series
 * the viewer has already finished something in.
 *
 * A series appears once. An in-progress episode always wins over its own next episode, and the
 * most recently played in-progress episode wins when a series has several. A next-up episode is
 * kept only when a completed predecessor exists, so a show nobody has started stays out of the
 * shelf. A series with every available episode finished has no next-up entry and therefore no
 * card; when the server adds an episode, NextUp offers it again.
 *
 * The list is ordered by the activity that put each card there: the in-progress episode's
 * `LastPlayedDate`, or the completed predecessor's `LastPlayedDate` (then its added date). A
 * series that has just advanced therefore keeps the place its finished episode had.
 *
 * Jellyfin's NextUp is the chronological next episode. When it names a Season 0 special, the
 * series' own episode list is checked for an unwatched regular episode; that episode is used
 * instead. The special is kept only when no regular episode is available.
 */
export function continueShelf(
  resume: Item[],
  nextUp: Item[],
  played: Item[],
  seriesEpisodes?: Map<string, Item[]>,
): ContinueEntry[] {
  // NextUp repeats the episode already in progress. Both lists go through the resume grouping so
  // a series still has one in-progress card, whichever list named it.
  const inProgress = continueWatching([...resume, ...nextUp])
  const completed = completedAt(played)
  const seen = new Set<string>()
  const entries: { item: Item; upNext: boolean; at: number; order: number }[] = []
  let order = 0

  for (const item of inProgress) {
    const key = item.Type === "Episode" ? seriesKey(item) : `item:${item.Id}`
    if (seen.has(key)) continue
    seen.add(key)
    entries.push({ item, upNext: false, at: activeAt(item), order: order++ })
  }

  for (const candidate of nextUp) {
    if (candidate.Type !== "Episode" || !candidate.SeriesId) continue
    if (candidate.UserData?.Played) continue
    let item = candidate
    if (candidate.ParentIndexNumber === 0) {
      const episodes = seriesEpisodes?.get(candidate.SeriesId)
      const regular = episodes ? firstUnwatchedRegular(episodes) : null
      // The episode list is asked for without the parent fields the card reads, so the series
      // identity comes from the NextUp entry that named the special.
      if (regular) item = { ...regular, SeriesId: candidate.SeriesId, SeriesName: regular.SeriesName || candidate.SeriesName }
    }
    // Up Next is the first unwatched episode. A position, a percentage or a near-finished
    // episode belongs to the in-progress card, not this one.
    if (item.UserData?.Played) continue
    if (isInProgress(item) || progressPct(item) > 0) continue
    if (seen.has(candidate.SeriesId)) continue
    const at = completed.get(candidate.SeriesId)
    if (at == null) continue
    seen.add(candidate.SeriesId)
    entries.push({ item, upNext: true, at, order: order++ })
  }

  return entries
    .sort((a, b) => b.at - a.at || a.order - b.order)
    .map(({ item, upNext }) => ({ item, upNext }))
}
