import type { HomeCardSize, HomeCardStyle, HomeRowSetting, Item, NavItemSetting } from "./types"
import { HERO_DECK_LIMIT, deckFrom } from "./heroDeck"
import { backdropSrc } from "./images"

/** When a title joined the library, by the newest of the dates the server gave for it. */
function addedStamp(item: Item) {
  const created = Date.parse(item.DateCreated || "")
  const media = Date.parse(item.DateLastMediaAdded || "")
  return Math.max(Number.isFinite(created) ? created : 0, Number.isFinite(media) ? media : 0)
}

/**
 * The titles Home's hero rotates through.
 *
 * The newest of what was just added, and only titles the server gave a wide backdrop: the hero
 * paints that artwork full-bleed behind the copy, so a title without one would be copy floating
 * on a gradient. Identity is the id the server gave, so the same title reported by two libraries
 * is one slide, and the deck is capped so a library that adds a hundred things at once still
 * rotates through a familiar handful.
 *
 * The cap is the same ten every other hero turns through, and `deckFrom` is what applies it: the
 * pool this is handed is already topped up by the screen when a first page of results could not
 * fill it, so the deck reaches ten whenever ten eligible titles exist.
 */
export function heroDeck(rows: { items: Item[] }[], limit = HERO_DECK_LIMIT): Item[] {
  const ranked = rows
    .flatMap((row) => row.items)
    .filter((item) => item.Id && backdropSrc(item))
    .sort((a, b) => addedStamp(b) - addedStamp(a))
  return deckFrom(ranked, limit)
}

export function libraryRowId(viewId: string) {
  return `lib:${viewId}`
}

export function isMovieLibrary(view: Item) {
  const type = (view.CollectionType || "").toLowerCase()
  const name = (view.Name || "").toLowerCase()
  return type === "movies" || name === "movies"
}

export function isShowLibrary(view: Item) {
  const type = (view.CollectionType || "").toLowerCase()
  const name = (view.Name || "").toLowerCase()
  return type === "tvshows" || name === "shows" || name === "tv shows"
}

export function isLiveTvLibrary(view: Item) {
  const type = (view.CollectionType || "").toLowerCase()
  const name = (view.Name || "").toLowerCase()
  return type === "livetv" || name === "live tv"
}

export function latestTitle(view: Item) {
  if (isMovieLibrary(view)) return "Recently Added Movies"
  if (isShowLibrary(view)) return "Recently aired episodes"
  return view.Name || "Latest"
}

/**
 * Where a library belongs in the navigation rail: TV shows, then Movies, then
 * Collections, then everything else. A server may identify a view by its
 * CollectionType, by its name, or by both, so both are folded the same way the
 * icon picker and the row titles above already fold them.
 */
export function libraryRank(view: Item) {
  const type = (view.CollectionType || "").toLowerCase()
  const name = (view.Name || "").toLowerCase()
  if (isShowLibrary(view)) return 0
  if (isMovieLibrary(view)) return 1
  if (type === "boxsets" || name === "collections" || name === "collection") return 2
  if (isLiveTvLibrary(view)) return 3
  return 4
}

/**
 * Jellyfin's view list with external content includes channel-plugin folders beside
 * Live TV. The rail only needs libraries and the Live TV view itself.
 */
export function viewsForNavigation(items: Item[]) {
  return items.filter((item) => {
    const kind = (item.CollectionType || "").toLowerCase()
    if (kind === "channels") return false
    if ((item.Type || "").toLowerCase() === "channel") return false
    return true
  })
}

/**
 * Navigation order for the views a server reports. A view without an Id has no
 * route, and a view reported twice is one destination, so the rail never gains a
 * dead or repeated entry. Views of the same rank fall back to their name, so the
 * order is identical on every launch, and a library type this app has never seen
 * still lands after the three it knows.
 */
export function sortLibraries(libraries: Item[]) {
  const seen = new Set<string>()
  return libraries
    .filter((library) => {
      if (!library.Id || seen.has(library.Id)) return false
      seen.add(library.Id)
      return true
    })
    .map((library, index) => ({ library, index }))
    .sort((a, b) => {
      const rank = libraryRank(a.library) - libraryRank(b.library)
      if (rank) return rank
      const byName = (a.library.Name || "").localeCompare(b.library.Name || "", undefined, { sensitivity: "base" })
      return byName || a.index - b.index
    })
    .map((entry) => entry.library)
}

/** The navigation destinations that are not libraries. Home is locked first and on; Favorites can
 *  be moved and turned off like a library. `WORTH_NAV_ID` is only kept so an older saved list that
 *  still names it is read cleanly: Worth watching is a row on Home now, not a tab. */
export const HOME_NAV_ID = "home"
export const FAVORITES_NAV_ID = "favorites"
export const WORTH_NAV_ID = "worth-watching"

export function isFixedNavId(id: string) {
  return id === HOME_NAV_ID || id === FAVORITES_NAV_ID || id === WORTH_NAV_ID
}

/** One destination the rail draws, in the place the viewer gave it. */
export type RailEntry = { kind: "home" } | { kind: "favorites" } | { kind: "library"; library: Item }

/**
 * The top navigation, saved. Home is locked: it is always the first destination and it is always
 * shown, whatever an older saved list says. A destination the viewer has moved or hidden - a library
 * or Favorites - keeps that place and state; one that has never been touched is added in the
 * default order: Home, libraries, then Favorites. Worth watching is no longer a destination of the
 * top bar - it is a curated row on Home - so an older saved entry for it is dropped. A library the
 * server no longer reports is dropped, and one it reports twice is one entry.
 */
export function mergeNavItems(saved: NavItemSetting[], libraries: Item[]) {
  const known = new Map<string, Item>()
  for (const library of libraries) {
    if (library.Id && !known.has(library.Id)) known.set(library.Id, library)
  }
  const items: NavItemSetting[] = []
  const seen = new Set<string>([HOME_NAV_ID, WORTH_NAV_ID])
  for (const entry of saved) {
    if (!known.has(entry.id) && !isFixedNavId(entry.id)) continue
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    items.push({ id: entry.id, visible: entry.visible !== false })
  }
  // A library that is new to the list goes after the ones the viewer already arranged.
  for (const library of sortLibraries(libraries)) {
    if (seen.has(library.Id)) continue
    seen.add(library.Id)
    items.push({ id: library.Id, visible: true })
  }
  if (!seen.has(FAVORITES_NAV_ID)) items.push({ id: FAVORITES_NAV_ID, visible: true })
  items.unshift({ id: HOME_NAV_ID, visible: true })
  return items
}

/** What a library's tab is called in the navigation: the four kinds the pill knows, else its own name. */
export function navLabel(library: Item) {
  if (isShowLibrary(library)) return "TV Shows"
  if (isMovieLibrary(library)) return "Movies"
  const type = (library.CollectionType || "").toLowerCase()
  const name = (library.Name || "").toLowerCase()
  if (type === "boxsets" || name === "collections" || name === "collection") return "Collections"
  if (isLiveTvLibrary(library)) return "Live TV"
  return library.Name || "Library"
}

/**
 * Collections and Live TV are destinations only once there is something in them: a collection the
 * viewer has made, or a Live TV source that has been set up. A server that reports the view while it
 * is still empty (Jellyfin can report a Collections view with no collections in it) keeps it out of
 * the navigation until it is filled, whatever the saved list says.
 */
export function navDestinationReady(library: Item) {
  const kind = (library.CollectionType || "").toLowerCase()
  const name = (library.Name || "").toLowerCase()
  const collections = kind === "boxsets" || name === "collections" || name === "collection"
  if (!collections && !isLiveTvLibrary(library)) return true
  return library.ChildCount !== 0
}

/**
 * The top navigation as the shell draws it: Home first, then the saved order with a hidden
 * destination left out, and Collections or Live TV only once they hold something.
 */
export function railEntries(libraries: Item[], saved: NavItemSetting[]): RailEntry[] {
  const byId = new Map(libraries.map((library) => [library.Id, library]))
  const entries: RailEntry[] = []
  for (const entry of mergeNavItems(saved, libraries)) {
    if (!entry.visible) continue
    if (entry.id === HOME_NAV_ID) {
      entries.push({ kind: "home" })
      continue
    }
    if (entry.id === FAVORITES_NAV_ID) {
      entries.push({ kind: "favorites" })
      continue
    }
    const library = byId.get(entry.id)
    if (library && navDestinationReady(library)) entries.push({ kind: "library", library })
  }
  return entries
}

function freshRow(id: string, liveTvLibraryId?: string): HomeRowSetting {
  const builtIn = id === "continue"
  const liveTv = liveTvLibraryId && id === libraryRowId(liveTvLibraryId)
  // No size of its own: a row that has never been sized for itself follows the one shared poster
  // size, so a fresh install is Medium everywhere and changing the size anywhere moves the rows
  // that have not been sized individually.
  return {
    id,
    visible: true,
    style: builtIn || liveTv ? "landscape" : "poster",
  }
}

/**
 * How large a home row's posters are drawn: the size the viewer gave that row, or the one shared
 * poster size when they have never sized it. Every screen that draws a grid uses the same shared
 * size, so this is the only place a row's own preference is allowed to differ.
 */
export function rowSize(row: HomeRowSetting, shared: HomeCardSize): HomeCardSize {
  return row.size || shared
}

/**
 * One card per show from a list of episodes.
 *
 * The recently added episodes row draws a show's poster rather than an episode still, so two
 * episodes of the same show would be two identical cards. The newest episode the server returned
 * names the card; the rest of that show's episodes give way to the next show it offered. A row with
 * no `SeriesId` is kept as its own card because it cannot be grouped with anything.
 */
export function oneEpisodePerSeries(items: Item[]): Item[] {
  const seen = new Set<string>()
  const kept: Item[] = []
  for (const item of items) {
    const key = item.Type === "Episode" && item.SeriesId ? item.SeriesId : item.Id
    if (!key || seen.has(key)) continue
    seen.add(key)
    kept.push(item)
  }
  return kept
}

export function mergeHomeRows(saved: HomeRowSetting[], libraryIds: string[], liveTvLibraryId?: string) {
  // The worth watching shelf is Home's curated discovery row - it left the top navigation to live
  // here - so a fresh Home puts it right under Continue watching. It is a row like the others, so it
  // can be moved or hidden with them, and it draws nothing at all when the library cannot fill it.
  const known = new Set(["continue", "worth", ...libraryIds.map(libraryRowId), "rediscover"])
  const ordered: HomeRowSetting[] = []
  const seen = new Set<string>()
  for (const row of saved) {
    if (!known.has(row.id) || seen.has(row.id)) continue
    ordered.push(row)
    seen.add(row.id)
  }
  for (const id of known) {
    if (seen.has(id)) continue
    ordered.push(freshRow(id, liveTvLibraryId))
    seen.add(id)
  }
  return ordered
}

export function sectionTitle(id: string, views: Item[]) {
  if (id === "continue") return "Continue watching"
  if (id === "worth") return "Worth watching"
  if (id === "rediscover") return "Rediscover"
  const view = views.find((entry) => libraryRowId(entry.Id) === id)
  return view ? latestTitle(view) : "Row"
}

export const CARD_STYLES: { id: HomeCardStyle; label: string }[] = [
  { id: "poster", label: "Poster" },
  { id: "landscape", label: "Landscape" },
]

export const CARD_SIZES: { id: HomeCardSize; label: string }[] = [
  { id: "small", label: "Small" },
  { id: "medium", label: "Medium" },
  { id: "large", label: "Large" },
]
