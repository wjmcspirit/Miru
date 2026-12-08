import { watchFavorites } from "./api"
import type { Item } from "./types"

/** What the Favorites page last read: the shelf itself, and whether the server answered for people. */
export interface FavoriteShelf {
  items: Item[]
  people: boolean
}

/**
 * The Favorites page's shelf between visits, and the favorite writes that have happened since.
 *
 * The column is remounted for every screen, so a title opened from the shelf and closed again - the
 * round trip a viewer makes all evening - would put the loading screen over a shelf that was on
 * screen a second ago and read the whole of it again. The page paints from the shelf kept here on
 * its first render and refreshes behind it: the pictures are already right, and the read only
 * corrects what has changed since.
 *
 * What has changed is the part that has to be exact. A favorite is written on the title's own page,
 * where this one is not mounted, and an answer the page asked for before the press can land after
 * it - carrying the shelf as it was, with the card the press removed. So a removal is remembered
 * with the number of the write that made it, and every answer is filtered by the removals made
 * after it was asked for. An answer asked for later already has the server's own word on them, and
 * a favorite put back afterwards is not hidden from it.
 */
const shelves = new Map<string, FavoriteShelf>()
const removed = new Map<string, Map<string, number>>()
let version = 0

/** The shelf this user's last visit read, if there is one. */
export function keptShelf(userId: string) {
  return shelves.get(userId)
}

/**
 * How many favorites the app has written. A read is asked for at one of these, and its answer is
 * only filtered by the removals numbered after it.
 */
export function favoriteVersion() {
  return version
}

/**
 * Keep an answer as this user's shelf, without the favorites removed after it was asked for, and
 * answer with what was kept - so the page draws exactly what the next visit will paint.
 */
export function rememberShelf(userId: string, items: Item[], people: boolean, askedAt: number): FavoriteShelf {
  const shelf: FavoriteShelf = {
    items: items.filter((item) => (removed.get(userId)?.get(item.Id) ?? 0) <= askedAt),
    people,
  }
  shelves.set(userId, shelf)
  return shelf
}

/**
 * Record a favorite the app has written, and prune it from the shelf kept here at once: the visit
 * coming back then paints without the card instead of showing it until the read lands.
 */
export function favoriteWritten(userId: string, itemId: string, favorite: boolean) {
  version += 1
  // A favorite put back is no longer removed, so nothing filters it from the answers that follow.
  if (favorite) {
    removed.get(userId)?.delete(itemId)
    return
  }
  const log = removed.get(userId) ?? new Map<string, number>()
  removed.set(userId, log)
  log.set(itemId, version)
  const kept = shelves.get(userId)
  if (!kept) return
  const items = kept.items.filter((item) => item.Id !== itemId)
  if (items.length === kept.items.length) return
  shelves.set(userId, { ...kept, items })
}

// The page is unmounted while the title's own page is open, which is where the press is made, so
// the shelf hears about every write from here rather than from a listener the page would have to
// keep: a page's own listener is stopped by then.
watchFavorites(({ userId, itemId, favorite }) => favoriteWritten(userId, itemId, favorite))
