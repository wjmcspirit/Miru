import { episodeCode } from "./format"
import type { Item } from "./types"

/** The Recently aired shelf covers episodes first shown in this many days. */
export const AIRED_WINDOW_DAYS = 30

export interface AiredShow {
  /** The newest unwatched episode of the show: what the card opens. */
  item: Item
  /** How many unwatched episodes of the show aired in the window. */
  count: number
}

/** One card per show with unwatched episodes aired in the window, newest air date first. */
export function airedShows(episodes: Item[], now = Date.now()): AiredShow[] {
  const cutoff = now - AIRED_WINDOW_DAYS * 24 * 60 * 60 * 1000
  const dated = episodes
    .map((item) => ({ item, aired: Date.parse(item.PremiereDate || "") }))
    .filter((entry) => !entry.item.UserData?.Played && entry.aired >= cutoff && entry.aired <= now)
    .sort(
      (a, b) =>
        b.aired - a.aired ||
        (b.item.ParentIndexNumber ?? 0) - (a.item.ParentIndexNumber ?? 0) ||
        (b.item.IndexNumber ?? 0) - (a.item.IndexNumber ?? 0),
    )
  const shows = new Map<string, AiredShow>()
  for (const { item } of dated) {
    const key = item.SeriesId || item.Id
    const known = shows.get(key)
    if (known) known.count += 1
    else shows.set(key, { item, count: 1 })
  }
  return [...shows.values()]
}

export function airedDetail(show: AiredShow) {
  const latest = episodeCode(show.item) || show.item.Name || ""
  return show.count > 1 ? `${show.count} unwatched · ${latest}` : latest
}

/** A repeatable shuffle, so the shelf holds still while Home is on screen and on the way back to it. */
function shuffled<T>(list: T[], seed: number) {
  const out = [...list]
  let state = seed >>> 0 || 1
  for (let i = out.length - 1; i > 0; i -= 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    const j = Math.floor((state / 4294967296) * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** Random shows for Rediscover: those with something unwatched first, then watched ones to fill. */
export function rediscoverShows(series: Item[], seed: number, limit: number) {
  const unwatched = series.filter((item) => !item.UserData?.Played)
  const watched = series.filter((item) => item.UserData?.Played)
  return [...shuffled(unwatched, seed), ...shuffled(watched, seed + 1)].slice(0, limit)
}
