/**
 * A focused check of the heroes the app turns over: which titles each screen features, in what
 * order, what comes next, and what a filter does to a list.
 *
 * Every screen that features a title - Home, a movie library, a TV library, Collections, Favorites -
 * draws the one shared `Hero` and turns it over at the one beat, and the decisions about which
 * titles are worth turning through live in `src/lib/heroDeck.ts`. Those are pure, so they are run
 * here against the real module; the wiring that uses them (which page builds which deck, and that
 * nothing turns a hero while the viewer is using the screen) is read from the pages themselves,
 * because it is React and a wiring check is the only thing that can hold it.
 *
 * Run it with `npm run herocheck`. Like the other harnesses here it is a check rather than a suite:
 * delete it when the project grows a real test runner.
 */
import { readFileSync } from "node:fs"
import {
  FAVORITE_CATEGORIES,
  HERO_CANDIDATE_LIMIT,
  HERO_DECK_LIMIT,
  addedAt,
  canFeatureFavorite,
  collectionHeroDeck,
  datedNewestFirst,
  deckFrom,
  favoriteCategories,
  favoriteCategory,
  favoriteCountLabel,
  favoriteHeroAction,
  favoriteHeroDeck,
  favoritesInCategory,
  movieHeroDeck,
  newestFirst,
  nextSlide,
  oneOfEach,
  recentlyAddedCollections,
  showHeroDeck,
  topUpLimit,
} from "../src/lib/heroDeck"
import { recentlyAddedSeries } from "../src/lib/format"
import { heroDeck } from "../src/lib/homeLayout"
import type { Item } from "../src/lib/types"

let failures = 0

function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail ? ` - ${detail}` : ""}`)
}

function same(name: string, actual: unknown, expected: unknown) {
  const got = JSON.stringify(actual)
  const wanted = JSON.stringify(expected)
  check(name, got === wanted, `got ${got}, wanted ${wanted}`)
}

function series(id: string, name: string, patch: Partial<Item> = {}): Item {
  return { Id: id, Name: name, Type: "Series", ...patch }
}

/**
 * The artwork rules the decks are built on read the signed-in store, so a harness that runs them has
 * to stand one up: the same minimal store `homeCheck` installs, for the same reason.
 */
function installStore() {
  const store = new Map<string, string>([
    ["miru.server", "http://server"],
    ["miru.token", "token"],
  ])
  ;(globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return store.size
    },
    clear: () => store.clear(),
    getItem: (key: string) => (store.has(key) ? store.get(key) ?? null : null),
    key: (index: number) => [...store.keys()][index] ?? null,
    removeItem: (key: string) => void store.delete(key),
    setItem: (key: string, value: string) => void store.set(key, String(value)),
  }
  ;(globalThis as unknown as { location: { port: string } }).location = { port: "" }
}

installStore()

function movie(id: string, name: string, patch: Partial<Item> = {}): Item {
  return { Id: id, Name: name, Type: "Movie", ...patch }
}

function boxset(id: string, name: string, patch: Partial<Item> = {}): Item {
  return { Id: id, Name: name, Type: "BoxSet", ...patch }
}

function episode(id: string, seriesId: string, patch: Partial<Item> = {}): Item {
  return { Id: id, Name: `Episode ${id}`, Type: "Episode", SeriesId: seriesId, ...patch }
}

function person(id: string, name: string, patch: Partial<Item> = {}): Item {
  return { Id: id, Name: name, Type: "Person", ...patch }
}

// --------------------------------------------------------------------------- one of each

same("a deck holds one of each title", oneOfEach([movie("a", "A"), movie("b", "B"), movie("a", "A again")]).map((i) => i.Id), ["a", "b"])
same("and keeps the order it was given", oneOfEach([movie("c", "C"), movie("a", "A"), movie("b", "B")]).map((i) => i.Id), ["c", "a", "b"])
same("a title with no id is not a slide", oneOfEach([{ Name: "Nothing" }, movie("a", "A")]).map((i) => i.Id), ["a"])
same("an empty list is an empty deck", oneOfEach([]), [])

// --------------------------------------------------------------------------- what comes next

same("a deck is walked in order", [0, 1, 2].map((at) => nextSlide(at, 3)), [1, 2, 0])
same("so a title cannot come round before the others have had their turn", nextSlide(0, 10) !== 0, true)
same("a deck of one stays on its one title", nextSlide(0, 1), 0)
same("a deck of none has nowhere to go", nextSlide(0, 0), 0)
same("an index the deck no longer holds starts it again", nextSlide(7, 3), 1)
same("and a broken index does too", nextSlide(-4, 3), 1)

// --------------------------------------------------------------------------- what the server dated

same("a creation date is read as the server wrote it", addedAt({ Id: "a", DateCreated: "2026-03-01T10:00:00Z" }), Date.parse("2026-03-01T10:00:00Z"))
same("an item with no creation date has none", Number.isNaN(addedAt({ Id: "a" })), true)
same("and a date that is not a date is not one either", Number.isNaN(addedAt({ Id: "a", DateCreated: "yesterday" })), true)

const dated = [
  boxset("old", "Old", { DateCreated: "2026-01-01T00:00:00Z" }),
  boxset("undated", "Undated"),
  boxset("new", "New", { DateCreated: "2026-05-01T00:00:00Z" }),
  boxset("middle", "Middle", { DateCreated: "2026-03-01T00:00:00Z" }),
]
same("the newest the server dated comes first", newestFirst(dated).map((i) => i.Id), ["new", "middle", "old", "undated"])
same(
  "an item the server did not date is never given one: it keeps its place after the dated ones",
  newestFirst([boxset("u1", "U1"), boxset("d", "D", { DateCreated: "2026-01-01T00:00:00Z" }), boxset("u2", "U2")]).map((i) => i.Id),
  ["d", "u1", "u2"],
)
same("a server that dates nothing leaves the list as it was", newestFirst([boxset("a", "A"), boxset("b", "B")]).map((i) => i.Id), ["a", "b"])
same("only the dated items are dated", datedNewestFirst(dated).map((i) => i.Id), ["new", "middle", "old"])
same("and a list with nothing dated is empty", datedNewestFirst([boxset("a", "A")]), [])

// --------------------------------------------------------------------------- a TV library's hero

const recentShows = [series("s2", "Second added"), series("s1", "First added")]
const gridShows = [series("s1", "First added"), movie("m1", "A film in the library"), series("s3", "Never recent"), series("s2", "Second added")]
same(
  "a TV library's hero turns through the recently added series first, then the rest of the library",
  showHeroDeck(recentShows, gridShows).map((i) => i.Id),
  ["s2", "s1", "s3"],
)
same("and only series are slides, never the films beside them", showHeroDeck([], gridShows).map((i) => i.Type), ["Series", "Series", "Series"])
same("a library with nothing recently added still has a hero", showHeroDeck([], gridShows).map((i) => i.Id), ["s1", "s3", "s2"])
same("and a library with nothing in it has none", showHeroDeck([], []), [])
same(
  "a deck is capped, so a huge library is not a queue",
  showHeroDeck([], Array.from({ length: 40 }, (_, index) => series(`s${index}`, `S${index}`))).length,
  HERO_DECK_LIMIT,
)

/* Recency for a TV library is the series' own field. `DateLastMediaAdded` is what Jellyfin moves
   when an episode is added to a series, so a show whose episodes arrived this week leads - and an
   episode that merely *aired* recently does not, because an aired date is not an added date. */
const now = Date.parse("2026-05-20T00:00:00Z")
same(
  "only the series the server added recently are recent",
  recentlyAddedSeries(
    [
      series("fresh", "Fresh", { DateLastMediaAdded: "2026-05-18T00:00:00Z" }),
      series("stale", "Stale", { DateLastMediaAdded: "2025-01-01T00:00:00Z" }),
      series("aired", "Aired but not added", { PremiereDate: "2026-05-19T00:00:00Z" }),
    ],
    now,
  ).map((i) => i.Id),
  ["fresh"],
)
same(
  "and a recently aired episode is not a recently added series",
  recentlyAddedSeries([series("aired", "Aired", { PremiereDate: "2026-05-19T00:00:00Z" })], now),
  [],
)
same(
  "the series added most recently leads",
  recentlyAddedSeries(
    [
      series("older", "Older", { DateLastMediaAdded: "2026-05-15T00:00:00Z" }),
      series("newer", "Newer", { DateLastMediaAdded: "2026-05-19T00:00:00Z" }),
    ],
    now,
  ).map((i) => i.Id),
  ["newer", "older"],
)

// --------------------------------------------------------------------------- a collections page

/* A collection's hero is a random sample of the eligible collections, not the order the grid is
   sorted in and not the order the server dated them: the deck holds all four of a four-collection
   library whatever order they arrive in, and a library with more than ten turns through ten
   different ones. The rules themselves are checked further down, beside the page's wiring. */
same(
  "a collection library smaller than a deck turns through all of it",
  [...collectionHeroDeck(dated).map((i) => i.Id)].sort(),
  ["middle", "new", "old", "undated"],
)
same("a collection is one slide however many times it is listed", collectionHeroDeck([boxset("a", "A"), boxset("a", "A")]).map((i) => i.Id), ["a"])
same("and the deck is capped", collectionHeroDeck(Array.from({ length: 30 }, (_, index) => boxset(`c${index}`, `C${index}`))).length, HERO_DECK_LIMIT)
same("Recently added lists only what the server dated, newest first", recentlyAddedCollections(dated).map((i) => i.Id), ["new", "middle", "old"])
same("nothing dated means no Recently added row rather than invented dates", recentlyAddedCollections([boxset("a", "A")]), [])
same(
  "and one collection is one card",
  recentlyAddedCollections([boxset("a", "A", { DateCreated: "2026-01-01T00:00:00Z" }), boxset("a", "A")]).length,
  1,
)

// --------------------------------------------------------------------------- favorites

same(
  "a favorites hero holds one of each favorite",
  favoriteHeroDeck([movie("m", "M"), movie("m", "M"), series("s", "S")]).map((i) => i.Id).sort(),
  ["m", "s"],
)
same("and is capped", favoriteHeroDeck(Array.from({ length: 30 }, (_, index) => movie(`m${index}`, `M${index}`))).length, HERO_DECK_LIMIT)
same(
  "the categories offered are All, Movies, TV Shows, Episodes, Collections and People",
  FAVORITE_CATEGORIES.map((entry) => entry.label),
  ["All", "Movies", "TV Shows", "Episodes", "Collections", "People"],
)
same(
  "and they are the order the remote walks them in",
  FAVORITE_CATEGORIES.map((entry) => entry.id),
  ["all", "movies", "shows", "episodes", "collections", "people"],
)

const saved = [
  movie("m1", "Film"),
  series("s1", "Show"),
  episode("e1", "s1"),
  movie("m2", "Film two"),
  boxset("b1", "A collection"),
  person("p1", "An actor"),
]
same("All shows every favorite", favoritesInCategory(saved, "all").map((i) => i.Id), ["m1", "s1", "e1", "m2", "b1", "p1"])
same("Movies shows the films", favoritesInCategory(saved, "movies").map((i) => i.Id), ["m1", "m2"])
same("TV Shows shows the series", favoritesInCategory(saved, "shows").map((i) => i.Id), ["s1"])
same("Episodes shows the episodes the viewer hearted", favoritesInCategory(saved, "episodes").map((i) => i.Id), ["e1"])
same("Collections shows the collections", favoritesInCategory(saved, "collections").map((i) => i.Id), ["b1"])
same("People shows the people", favoritesInCategory(saved, "people").map((i) => i.Id), ["p1"])
same(
  "a favorited episode is its own favorite, not part of its series",
  favoritesInCategory(saved, "all").map((i) => i.Type),
  ["Movie", "Series", "Episode", "Movie", "BoxSet", "Person"],
)
same("and filtering an empty shelf is still empty", favoritesInCategory([], "movies"), [])
same("and a category holding nothing shows nothing", favoritesInCategory(saved, "people").length, 1)

/* A server answers for people on an endpoint of its own, and one that cannot - older than Jellyfin
   10.9 - is offered no People category rather than one that can never hold anything. The count a
   category states is in its own words, so "4 episodes" is not called four titles. */
same(
  "a server that answered for people is offered the People category",
  favoriteCategories(true).map((entry) => entry.id),
  ["all", "movies", "shows", "episodes", "collections", "people"],
)
same(
  "and a server that could not answer for them is not",
  favoriteCategories(false).map((entry) => entry.id),
  ["all", "movies", "shows", "episodes", "collections"],
)
same("a shelf left on People falls back to All when people go away", favoriteCategory(false, "people"), "all")
same("and every other choice is left alone", favoriteCategory(false, "episodes"), "episodes")
same("with people to offer, the choice stands", favoriteCategory(true, "people"), "people")
same("a count is stated in the category's own words", favoriteCountLabel("episodes", 4), "4 episodes")
same("and one of them is not one of thems", favoriteCountLabel("movies", 1), "1 film")
same("All still counts titles", favoriteCountLabel("all", 12), "12 titles")
same("and a person is a person", favoriteCountLabel("people", 3), "3 people")

/* The hero features what the shelf holds, every kind a category can hold: a category the viewer has
   picked is never a screen with a hole at the top. The action it offers follows from what the
   favorite is - played where the app plays it, opened where it does not - and a person is opened on
   their own page rather than offered a player that has nothing to play. */
check("a film may be featured", canFeatureFavorite(movie("m", "M")))
check("and so may a series, an episode and a collection", [
  canFeatureFavorite(series("s", "S")),
  canFeatureFavorite(episode("e", "s")),
  canFeatureFavorite(boxset("b", "B")),
].every(Boolean))
check("and a person, so a shelf of people is featured too", canFeatureFavorite(person("p", "P")))
check("and a favorite with no id is never featured", !canFeatureFavorite({ Name: "No id", Type: "Movie" }))
same("a film's action is the hero's own Play", favoriteHeroAction(movie("m", "M")), null)
same("and so is a series' and an episode's", [favoriteHeroAction(series("s", "S")), favoriteHeroAction(episode("e", "s"))], [null, null])
same("a collection is opened rather than played", favoriteHeroAction(boxset("b", "B")), {
  href: "/item/b",
  label: "View collection",
})
same("and a person is opened on their own page", favoriteHeroAction(person("p", "P")), {
  href: "/item/p",
  label: "Open",
})
same("and an album is opened too", favoriteHeroAction({ Id: "a", Type: "MusicAlbum" }), {
  href: "/item/a",
  label: "Open album",
})
check(
  "a collection's action opens the collection rather than the player",
  (favoriteHeroAction(boxset("b", "B"))?.href || "").startsWith("/item/"),
)

/* The featured favorite: a random sample of the shelf the filter is showing, not its first title,
   and a page the viewer returns to that does not open on the one they just left. */
const SAVED_FILMS = Array.from({ length: 14 }, (_, index) => movie(`f${index}`, `Film ${index}`))
const SAVED_SHOWS = Array.from({ length: 12 }, (_, index) => series(`t${index}`, `Show ${index}`))
const SAVED = [...SAVED_FILMS, ...SAVED_SHOWS]

const favoriteOpenings = new Set<string>()
for (let pass = 0; pass < 40; pass += 1) favoriteOpenings.add(favoriteHeroDeck(SAVED)[0]?.Id || "")
check(
  "the featured favorite is not simply the first of the shelf's own order",
  favoriteOpenings.size > 1,
  `${favoriteOpenings.size} different openings in 40 builds`,
)
const favoriteDeck = favoriteHeroDeck(SAVED)
check(
  "and a shelf of ten or more turns through ten different favorites",
  new Set(favoriteDeck.map((item) => item.Id)).size === HERO_DECK_LIMIT && favoriteDeck.length === HERO_DECK_LIMIT,
  `${new Set(favoriteDeck.map((item) => item.Id)).size} of ${favoriteDeck.length}`,
)
for (const option of FAVORITE_CATEGORIES) {
  const pool = favoritesInCategory(SAVED, option.id)
  const deck = favoriteHeroDeck(pool)
  check(
    `a ${option.label} hero draws only from what that category shows`,
    deck.length === Math.min(pool.length, HERO_DECK_LIMIT) && deck.every((item) => pool.some((entry) => entry.Id === item.Id)),
    `${deck.length} slides from ${pool.length}`,
  )
}
/* Every category is featured when it holds anything: the shelf the viewer narrowed to is the shelf
   its hero turns through, so it is the only screen without one when it holds nothing. */
for (const option of FAVORITE_CATEGORIES) {
  const pool = favoritesInCategory(saved, option.id)
  check(
    `every ${option.label} shelf holding something is featured`,
    pool.length > 0 && favoriteHeroDeck(pool).length > 0,
    `${pool.length} in the category, ${favoriteHeroDeck(pool).length} in its hero`,
  )
}
const movieOpenings = new Set<string>()
for (let pass = 0; pass < 40; pass += 1) movieOpenings.add(favoriteHeroDeck(favoritesInCategory(SAVED, "movies"))[0]?.Id || "")
check("and a category's hero samples that category's shelf too", movieOpenings.size > 1, `${movieOpenings.size} different openings in 40 builds`)
const leftOn = favoriteHeroDeck(SAVED)[0].Id
const revisits = Array.from({ length: 40 }, () => favoriteHeroDeck(SAVED, HERO_DECK_LIMIT, leftOn))
check(
  "a revisit does not open on the favorite the viewer just left",
  revisits.every((deck) => deck.length > 0 && deck[0].Id !== leftOn),
)
same(
  "a one-item shelf still features its only favorite",
  favoriteHeroDeck([SAVED[0]], HERO_DECK_LIMIT, SAVED[0].Id).map((item) => item.Id),
  [SAVED[0].Id],
)
same("an empty shelf has no hero", favoriteHeroDeck([], HERO_DECK_LIMIT, leftOn), [])
same(
  "and a favorite the server gave no id for is never featured",
  favoriteHeroDeck([{ Name: "No id", Type: "Movie" }]),
  [],
)

// --------------------------------------------------------------------------- at least ten

/**
 * Every rotating hero must turn through ten titles whenever the library it draws from holds ten
 * eligible ones - and through everything it has when it holds fewer, without inventing a title or
 * repeating one to reach ten. Each screen's own deck builder is run here over a library that has
 * them and over one that does not.
 */
const FILMS = Array.from({ length: 30 }, (_, index) => movie(`m${index}`, `Film ${index}`))
const SHOWS = Array.from({ length: 30 }, (_, index) => series(`s${index}`, `Show ${index}`))
const BOXSETS = Array.from({ length: 30 }, (_, index) => boxset(`b${index}`, `Collection ${index}`))
const FRAMED = Array.from({ length: 30 }, (_, index) => movie(`h${index}`, `Home ${index}`, { BackdropImageTags: [`t${index}`] }))
const SIX_SHOWS = SHOWS.slice(0, 6)

same("a film library of thirty turns through ten", movieHeroDeck(FILMS).length, HERO_DECK_LIMIT)
same("a TV library of thirty turns through ten", showHeroDeck(SHOWS.slice(0, 12), SHOWS).length, HERO_DECK_LIMIT)
same("a collection library of thirty turns through ten", collectionHeroDeck(BOXSETS).length, HERO_DECK_LIMIT)
same("a favorites list of thirty turns through ten", favoriteHeroDeck(BOXSETS).length, HERO_DECK_LIMIT)
same("Home's hero turns through ten of what it is handed", heroDeck([{ items: FRAMED }]).length, HERO_DECK_LIMIT)
same("a library of six turns through six, not ten", showHeroDeck([], SIX_SHOWS).length, 6)
same("and a film library of six turns through six", movieHeroDeck(FILMS.slice(0, 6)).length, 6)
same("an empty library turns through nothing", movieHeroDeck([]).length, 0)
same("a deck of one is the one title it has", favoriteHeroDeck(FILMS.slice(0, 1)).map((item) => item.Id), ["m0"])

/* Deduplication is by the id the server gave, so the same title listed twice is one slide: a hero
   is never padded out to ten by a library that reports the same title from two places. */
same(
  "the same title twice is one slide, never two",
  movieHeroDeck([FILMS[0], FILMS[0], FILMS[1]]).map((item) => item.Id).sort(),
  ["m0", "m1"],
)
same(
  "and nine distinct titles are nine slides, however often they are listed",
  favoriteHeroDeck([...FILMS.slice(0, 9), ...FILMS.slice(0, 9)]).length,
  9,
)
same("a title with no id is not a slide at all", deckFrom([{ Name: "Nothing" }, FILMS[0]]).map((item) => item.Id), ["m0"])

/* The wider request. A screen asks for one page, and asks again - once - only when the page it has
   cannot fill a deck. */
same("a pool that already fills a deck asks for nothing more", topUpLimit(HERO_DECK_LIMIT, 16), 0)
same("a pool of eleven does too", topUpLimit(HERO_DECK_LIMIT + 1, 16), 0)
same("a page that cannot fill one asks for a wider list", topUpLimit(4, 16), HERO_CANDIDATE_LIMIT)
same("and a screen that has already asked wide asks for nothing more", topUpLimit(4, HERO_CANDIDATE_LIMIT), 0)
same("a library smaller than a deck is still asked once", topUpLimit(3, 16), HERO_CANDIDATE_LIMIT)
same("a pool of nothing at all is asked for a wider list as well", topUpLimit(0, 16), HERO_CANDIDATE_LIMIT)
same("and the wider list is a page a hero can fill from", HERO_CANDIDATE_LIMIT >= HERO_DECK_LIMIT, true)

/* Walking a deck of ten: ten different titles before the first one comes round again. */
function turns(length: number, count = length) {
  const seen: number[] = []
  let at = 0
  for (let step = 0; step < count; step += 1) {
    at = nextSlide(at, length)
    seen.push(at)
  }
  return seen
}
same("a deck of ten turns through ten titles in order", turns(10), [1, 2, 3, 4, 5, 6, 7, 8, 9, 0])
same("and no title comes round twice in one pass", new Set(turns(10)).size, 10)
same("a deck of three alternates through all three", turns(3, 6), [1, 2, 0, 1, 2, 0])

// --------------------------------------------------------------------------- the wiring

const home = readFileSync("src/pages/Home.tsx", "utf8")
const library = readFileSync("src/pages/Library.tsx", "utf8")
const favorites = readFileSync("src/pages/Favorites.tsx", "utf8")
const shelfSource = readFileSync("src/lib/favoriteShelf.ts", "utf8")
const deck = readFileSync("src/lib/heroDeck.ts", "utf8")
const hook = readFileSync("src/components/HeroDeck.ts", "utf8")
const stage = readFileSync("src/components/Stage.tsx", "utf8")
const hero = readFileSync("src/components/Hero.tsx", "utf8")
const api = readFileSync("src/lib/api.ts", "utf8")
const format = readFileSync("src/lib/format.ts", "utf8")
const remote = readFileSync("src/lib/remote.ts", "utf8")

/* One hero, one system. Home, Movies and TV Shows feature their titles in the one shared carousel -
   a complete slide per title. Home's feature is the app's opening shot and turns itself on its own
   twenty-second beat, which any change of slide restarts; a library's carousel is the viewer's
   alone. Collections and Favorites still feature one title at a time through the shared hook. */
const carousel = readFileSync("src/components/HeroCarousel.tsx", "utf8")
const copy = readFileSync("src/components/HeroCopy.tsx", "utf8")
check("Home features its titles with the shared carousel", /<HeroCarousel items=\{featured\}/.test(home), "Home.tsx")
check(
  "a library features its titles with the same carousel, for films and shows alike",
  /<HeroCarousel items=\{heroPool\}/.test(library) && /<HeroCarousel items=\{showDeck\}/.test(library),
  "Library.tsx",
)
check(
  "and all five cinematic pages feature their titles with that one carousel",
  /<HeroCarousel items=\{featured\}/.test(home) &&
    /<HeroCarousel items=\{heroPool\}/.test(library) &&
    /<HeroCarousel items=\{showDeck\}/.test(library) &&
    /<HeroCarousel\s+items=\{collectionPool\}/.test(library) &&
    /<HeroCarousel\s+items=\{heroDeck\}/.test(favorites),
  "Home.tsx, Library.tsx and Favorites.tsx",
)
check(
  "and every page asks the shared carousel for the framed look, Home and the three libraries alike",
  (home.match(/variant="plex"/g) || []).length === 1 &&
    !/variant="cinema"/.test(home) &&
    (library.match(/variant="plex"/g) || []).length === 3 &&
    !/variant="cinema"/.test(library) &&
    (favorites.match(/variant="plex"/g) || []).length === 1 &&
    !/variant="cinema"/.test(favorites) &&
    !/<Hero\s/.test(home) &&
    !/<Hero\s/.test(library) &&
    !/<Hero\s/.test(favorites),
  "Home.tsx, Library.tsx and Favorites.tsx",
)
check(
  "and no page turns a hero through the single-title hook any more",
  !/useHeroRotation/.test(home) && !/useHeroRotation/.test(library) && !/useHeroRotation/.test(favorites),
  "Home.tsx, Library.tsx and Favorites.tsx",
)
check(
  "and every hero turns itself on a twenty-second beat, which every change of slide restarts",
  /export const CAROUSEL_DWELL_MS = 20000/.test(deck) &&
    /window\.setTimeout\(\(\) => go\(1\), CAROUSEL_DWELL_MS\)/.test(carousel) &&
    // Keyed on the slide: a press - an arrow, a dot, a swipe - changes `index` and the clock starts
    // again rather than landing a second before the turn it was already counting down to.
    /\[go, index, slides\.length, trailerOpen, visible, current\?.Id\]/.test(carousel) &&
    // A deck of one has nothing to turn to, a window that is not on screen does not turn, and a
    // trailer over the hero holds the clock while it plays.
    /if \(slides\.length < 2 \|\| !visible \|\| trailerOpen\) return/.test(carousel) &&
    /const go = useCallback/.test(carousel) &&
    !/useHeroRotation/.test(home) &&
    !/MOVIE_HERO_DWELL/.test(library),
  "heroDeck.ts, HeroCarousel.tsx, Home.tsx and Library.tsx",
)
/* A rebuilt deck is not a turn the viewer asked for: a Favorites category switching the shelf its
   hero samples changes the featured title under a ring that may be on the category row, and taking
   the ring back onto the new slide would pull the remote out of their hands. A turn under the ring
   itself still moves with it, so the viewer does not lose their place inside the hero - and the
   focus is placed without scrolling the window whose box the track is moved through, because a
   scroll there slides the copy out of the picture while the stage and the dots stay where they are. */
check(
  "and a turn only takes the ring with it when the ring was on that hero",
  /if \(!root\.current\?\.contains\(document\.activeElement\)\) return/.test(carousel) &&
    /incoming\.focus\(\{ preventScroll: true \}\)/.test(carousel) &&
    /viewport\?\.scrollLeft/.test(carousel),
  "HeroCarousel.tsx",
)
check(
  "and the shared beat is still the collection's and the favorite's",
  /const HERO_DWELL_MS = 15000/.test(deck) && /useHeroRotation/.test(deck) === false,
  "heroDeck.ts",
)
check("the hook waits that beat rather than one of its own", /HERO_DWELL_MS/.test(hook) && /window\.setTimeout/.test(hook), "HeroDeck.ts")
/* The artwork of the slide that is coming is decoded before the hero turns to it, so a turn never
   lands on a picture that is still loading and the copy and the picture change together - and the
   wait has a deadline, so a request that never settles cannot freeze the hero on one title. */
check(
  "and it decodes the coming slide's artwork before turning to it, with a deadline",
  /const art = heroArt\(next\)/.test(hook) &&
    /withDeadline\(loadImage\(url\), HERO_DECODE_MS\)\.then\(advance\)/.test(hook) &&
    /const HERO_DECODE_MS = 8000/.test(deck),
  "HeroDeck.ts and heroDeck.ts",
)
check("a title with no artwork at all is stepped over rather than frozen on", /if \(!url\) \{\s*advance\(\)/.test(hook), "HeroDeck.ts")
check(
  "and the carousel is the only thing that turns: no page keeps a beat of its own",
  !/useHeroRotation|useHeroQuiet/.test(library) &&
    !/useHeroRotation|useHeroQuiet/.test(favorites) &&
    !/useHeroRotation|useHeroQuiet/.test(home),
  "Home.tsx, Library.tsx and Favorites.tsx",
)
/* The pause is a quiet window, not a switch. The focus ring is parked on a hero's own Play control
   from the moment a library or the favorites page opens, and a hero that waited for the ring to
   leave before turning would stand still for as long as the viewer watched: this is the difference
   between a hero that rotates and one that never does. */
check(
  "and the pause is a window that expires rather than a switch that stays off",
  /const HERO_QUIET_MS = 20000/.test(deck) &&
    /export function useHeroQuiet\(engaged: boolean, quietMs = HERO_QUIET_MS\)/.test(hook) &&
    /const rested = useHeroQuiet\(engaged\)/.test(hook) &&
    /if \(!rested \|\| !canTurn \|\| deck\.length < 2\) return/.test(hook) &&
    /REMOTE_KEYS\.has\(remoteKey\(event\)\)/.test(hook),
  "heroDeck.ts and HeroDeck.ts",
)
check(
  "and the carousel's copy holds the slide it belongs to, so a slide is one title from edge to edge",
  /<HeroCopy[\s\S]{0,80}?key=\{item.Id\}[\s\S]{0,600}?face=\{\{ item[,\s]/.test(carousel) &&
    /const copy = slot === Math.min\(index, last\) \|\| slot === leaving/.test(carousel),
  "HeroCarousel.tsx",
)
/* The beat is restarted by the slide changing, never by the deck being rebuilt: a page that builds
   an equal deck on every render - a clock in the header is enough - would otherwise reset the timer
   several times a second and the hero would stand still. */
check(
  "and the beat is keyed on the slide, not on the objects a rebuilt deck hands over",
  /}, \[beat, canTurn, deck\.length, key, next\?\.Id, rested\]\)/.test(hook) &&
    /CAROUSEL_DWELL_MS[\s\S]{0,200}?\}, \[[^\]]*current\?\.Id[^\]]*\]\)/.test(carousel),
  "HeroDeck.ts and HeroCarousel.tsx",
)
check(
  "a turn keeps the ring where the viewer put it, and never reaches for the focus on its own",
  /const at = useRef\(-1\)/.test(hero) &&
    /if \(index < 0\) return/.test(hero) &&
    /incoming\.focus\(\)/.test(hero) &&
    /at\.current = -1/.test(hero),
  "Hero.tsx",
)
/* A viewer who asked for less motion still gets the carousel: the slides change, they just arrive
   without the track's easing. Nothing about the carousel is timed, so there is no rotation to stop. */
check(
  "and asking for less motion keeps the carousel usable, with its easing dropped",
  /@media \(prefers-reduced-motion: reduce\) \{\s*\n\s*\.hero-carousel \.carousel-track \{ transition: none; \}/.test(
    readFileSync("src/styles.css", "utf8"),
  ) &&
    /const canTurn = options\.rotateWhenMotionReduced \? visible : moves/.test(hook) &&
    /visibilitychange/.test(stage),
  "styles.css, HeroDeck.ts and Stage.tsx",
)

/* Where each hero's candidates come from, and that one page of them can fill a deck. */
check(
  "Home features the newest films and shows in the library, five of them",
  /api\.recentTitles\(userId, FEATURED_LIMIT \* 3\)/.test(home) &&
    /featuredTitles\(recent\.Items \|\| \[\]\)/.test(home) &&
    /<HeroCarousel items=\{featured\} variant="plex"/.test(home),
  "Home.tsx",
)
check(
  "and a featured title is a film or a show, never an episode and never twice",
  /export const FEATURED_LIMIT = 5/.test(deck) &&
    /if \(item\.Type !== "Movie" && item\.Type !== "Series"\) continue/.test(deck) &&
    /seen\.has\(item\.Id\)/.test(deck) &&
    /SortBy: "DateCreated",\s*\n\s*SortOrder: "Descending"/.test(api),
  "lib/heroDeck.ts and lib/api.ts",
)
check(
  "and its rows still draw the newest sixteen they always drew",
  /await settle\(api\.latest\(userId, view\.Id, HOME_ROW_LIMIT\), \[\]\)/.test(home) && /setFeatured\(featuredNow\)/.test(home),
  "Home.tsx",
)
check(
  "a film library samples more films than a hero turns through",
  /const MOVIE_HERO_POOL = 30/.test(library) && /randomLibraryMovies\(userId, id, MOVIE_HERO_POOL/.test(library),
  "Library.tsx",
)
check(
  "and its deck is five films, one of each, in a fresh order",
  /movieHeroDeck\(result\.Items \|\| \[\], FEATURED_LIMIT\)/.test(library) &&
    /export function movieHeroDeck\(candidates: Item\[\], limit = HERO_DECK_LIMIT, seed\?: number\)/.test(deck) &&
    /export const FEATURED_LIMIT = 5/.test(deck),
  "Library.tsx and heroDeck.ts",
)
check(
  "a TV library's hero leads with the shows whose newest episode was added most recently, five of them",
  /setOrderedShows\(added\.Items \|\| \[\]\)/.test(library) &&
    /seriesByRecentEpisodes\(userId, id/.test(library) &&
    /showHeroDeck\(orderedShows, items, FEATURED_LIMIT\)/.test(library) &&
    /export const FEATURED_LIMIT = 5/.test(deck),
  "Library.tsx and heroDeck.ts",
)
check(
  "and the hero never features an added episode, whatever the grid is sorted by",
  !/addedPool/.test(library) && !/deckFrom\(items, HERO_DECK_LIMIT\)/.test(library) && /showHeroDeck\(/.test(library),
  "Library.tsx",
)
check(
  "so no hero turns through a fixed eight any more",
  !/slice\(0, 8\)/.test(library) && !/slice\(0, 8\)/.test(deck) && !/slice\(0, 8\)/.test(format),
  "Library.tsx, heroDeck.ts and format.ts",
)

/* A TV library's hero is built from the recently added series, and nothing turns it on a beat of
   its own any more: the five-second interval it used to have is gone. */
check(
  "a TV library's hero is built from the recently added series and the rest of the library",
  /showHeroDeck\(orderedShows, items, FEATURED_LIMIT\)/.test(library) &&
    // The ranking is the server's own answer to "whose newest episode was added most recently".
    /DateLastContentAdded/.test(api),
  "Library.tsx",
)
check("and no screen turns a hero on an interval of its own", !/setInterval\(\(\) => setHeroId/.test(library) && !/5000\)/.test(library), "Library.tsx")
check("recency for a TV library is the series' own added date, not an aired one", /DateLastMediaAdded/.test(format))

/* A Collections page features a collection and lists the recently added ones, and the complete
   library is still the grid below them. */
check(
  "a Collections page features its collections in the same carousel, and opens them",
  /<HeroCarousel\s+items=\{collectionPool\}\s+variant="plex"/.test(library) &&
    /collectionHeroDeck\(result\.Items \|\| \[\], lastCollection\.current, FEATURED_LIMIT\)/.test(library) &&
    /const openable = item\.Type === "BoxSet"/.test(copy) &&
    /if \(type === "BoxSet"\) return "Collection"/.test(copy),
  "Library.tsx and HeroCopy.tsx",
)
check(
  "and lists the collections the server dated under the hero",
  /collections && addedCollections\.length > 0/.test(library) && /title="Recently added collections"/.test(library) && /recentlyAddedCollections\(items\)/.test(library),
  "Library.tsx",
)
check(
  "and the complete library is still the grid below them, with its heading and its sorting",
  /className=\{`grid \$\{style\} size-\$\{size\}`\}/.test(library) && /page-head library-head/.test(library) && /ToolMenu label="Sort"/.test(library),
  "Library.tsx",
)
check(
  "and every collection card opens that collection",
  /href=\{itemCardHref\(entry\)\}/.test(library) && /<PosterCard\s+key=\{entry\.Id\}\s+item=\{entry\}\s+layout=\{layout\}/.test(library),
  "Library.tsx",
)

/* The Collections hero is drawn at random from the library's collections, and never from the grid.
   The viewer's complaint was that the featured collection appeared to be chosen alphabetically,
   which is what taking the first slide from the grid's own order does: a library whose collections
   the server gave no dates for listed them in the sort the viewer had chosen, and the hero featured
   the first of that order on every visit. These checks state what has to be true instead. */
const collectionGrid = [...BOXSETS].sort((a, b) => (a.Name || "").localeCompare(b.Name || ""))
const openings = new Set<string>()
for (let pass = 0; pass < 40; pass += 1) openings.add(collectionHeroDeck(collectionGrid)[0]?.Id || "")
check(
  "the featured collection is not simply the first of the grid's own order",
  openings.size > 1,
  `${openings.size} different openings in 40 builds`,
)
check(
  "and its deck is a sample of the eligible collections, deduplicated by the id the server gave",
  new Set(collectionHeroDeck([...BOXSETS, ...BOXSETS]).map((item) => item.Id)).size === HERO_DECK_LIMIT,
)
check(
  "ten distinct collections when the library holds ten or more",
  new Set(collectionHeroDeck(BOXSETS).map((item) => item.Id)).size === HERO_DECK_LIMIT,
  String(new Set(collectionHeroDeck(BOXSETS).map((item) => item.Id)).size),
)
check("all of them when it holds fewer than ten", collectionHeroDeck(BOXSETS.slice(0, 4)).length === 4)
check(
  "and nothing is invented to reach ten",
  collectionHeroDeck(BOXSETS.slice(0, 4)).every((item) => BOXSETS.slice(0, 4).some((entry) => entry.Id === item.Id)),
)
check(
  "only collections are eligible: a film or a show is never featured",
  collectionHeroDeck([...BOXSETS, movie("m1", "Film"), series("s1", "Show")]).every((item) => item.Type === "BoxSet" || !item.Type),
)
check(
  "and a collection the server gave no id for is never featured",
  collectionHeroDeck([{ Name: "No id", Type: "BoxSet" }, ...BOXSETS]).every((item) => Boolean(item.Id)),
)
const deckOfTen = collectionHeroDeck(BOXSETS)
const turned = new Set<string>()
let slide = 0
for (let step = 0; step < deckOfTen.length; step += 1) {
  turned.add(deckOfTen[slide].Id)
  slide = nextSlide(slide, deckOfTen.length)
}
check(
  "a deck of ten shows ten different collections before one comes round again",
  turned.size === deckOfTen.length,
  `${turned.size} of ${deckOfTen.length}`,
)
check(
  "and then starts again at its first slide",
  deckOfTen[nextSlide(deckOfTen.length - 1, deckOfTen.length)].Id === deckOfTen[0].Id,
)
const justLeft = collectionHeroDeck(BOXSETS)[0].Id
const onReturn = Array.from({ length: 30 }, () => collectionHeroDeck(BOXSETS, justLeft))
check(
  "coming back to the page does not open on the collection the viewer just left",
  onReturn.every((deck) => deck[0].Id !== justLeft),
)
check(
  "and a library holding one collection still features it",
  collectionHeroDeck([BOXSETS[0]], BOXSETS[0].Id).map((item) => item.Id).join(",") === BOXSETS[0].Id,
)
check(
  "the page asks the server for a random sample of the library's collections",
  /randomLibraryCollections\(userId, id, COLLECTION_HERO_POOL/.test(library) &&
    /SortBy: "Random"/.test(api) &&
    /IncludeItemTypes: "BoxSet"/.test(api),
  "Library.tsx and api.ts",
)
check(
  "and shuffles it into a deck of five, one of each",
  /collectionHeroDeck\(result\.Items \|\| \[\], lastCollection\.current, FEATURED_LIMIT\)/.test(library) &&
    /export function collectionHeroDeck\(collections: Item\[\], avoid = "", limit = HERO_DECK_LIMIT\)/.test(deck) &&
    /export const FEATURED_LIMIT = 5/.test(deck),
  "Library.tsx and heroDeck.ts",
)
check(
  "the grid's own list is not what the hero turns through",
  !/collectionHeroDeck\(items/.test(library) && !/collectionHeroDeck\(heldItems\.current\)/.test(library),
  "Library.tsx",
)
check(
  "and its deck is not rebuilt by the grid's sort, its filters or its paging",
  /}, \[collections, genreId, id, studioId, userId\]\)/.test(library) && !/useMemo\(\(\) => \(collections \? collectionHeroDeck/.test(library),
  "Library.tsx",
)
check(
  "the collections hero turns with the shared carousel and the shared beat",
  /<HeroCarousel\s+items=\{collectionPool\}/.test(library) && /export const CAROUSEL_DWELL_MS = 20000/.test(deck),
  "Library.tsx and heroDeck.ts",
)
check(
  "and stands still while the viewer is using the screen, starting again after the quiet window",
  /useHeroQuiet\(engaged\)/.test(hook) && /window\.setTimeout\(\(\) => setRested\(true\), quietMs\)/.test(hook),
  "HeroDeck.ts",
)
check(
  "and a featured collection draws its own count and one action that opens it",
  /item\.Type === "BoxSet" \? collectionSizeLabel\(item\.ChildCount\) : ""/.test(copy) &&
    /series \|\| openable \? `\/item\/\$\{item\.Id\}`/.test(copy),
  "HeroCopy.tsx",
)
check(
  "and the grid below keeps its own sorting, filters and poster size",
  /ToolMenu label="Sort"/.test(library) &&
    /ToolMenu label="Filter"/.test(library) &&
    /className=\{`grid \$\{style\} size-\$\{size\}`\}/.test(library),
  "Library.tsx",
)

/* Favorites: the categories narrow the grid, the grid draws what the category chose, and an empty
   shelf is a line of its own rather than a broken hero. The row of categories is a page's own
   control, so the wiring that builds it, counts it and samples the hero from it is read here. */
check(
  "Favorites narrows the shelf it is showing rather than the list the server sent",
  /favoritesInCategory\(items, category\)/.test(favorites) && /categories\.map/.test(favorites),
  "Favorites.tsx",
)
check("and the grid draws what the category chose", /shown\.map\(/.test(favorites), "Favorites.tsx")
check(
  "Favorites samples the narrowed shelf for its hero rather than the server's own order",
  /const shown = useMemo\(\(\) => favoritesInCategory\(items, category\), \[items, category\]\)/.test(favorites) &&
    /favoriteHeroDeck\(shown, FEATURED_LIMIT/.test(favorites),
  "Favorites.tsx",
)
check(
  "and leaves the poster grid in that order, unshuffled",
  /shown\.map\(\(item\) =>/.test(favorites) && !/shuffle/.test(favorites),
  "Favorites.tsx",
)
check(
  "and remembers the title the hero was showing for the next visit",
  /let lastFavoriteHero = ""/.test(favorites) && /lastFavoriteHero = heroItem\.Id/.test(favorites),
  "Favorites.tsx",
)
/* The column is remounted for every screen, so opening a title and coming back - the round trip a
   viewer makes all evening - used to put the loading screen over a shelf that was on screen a
   second ago and read the whole of it again. The shelf that was read is kept beside the page and
   the page paints from it on its first render, refreshing behind it. */
check(
  "and keeps the shelf it read beside the page, so a title and Back paints it at once",
      /const shelf = rememberShelf\(userId, result\.Items, result\.people, askedAt\)/.test(favorites) &&
    /const kept = keptShelf\(userId\)/.test(favorites) &&
    /useState<Item\[\]>\(kept\?\.items \|\| \[\]\)/.test(favorites) &&
    /useState<"loading" \| "ready" \| "error">\(kept \? "ready" : "loading"\)/.test(favorites),
  "Favorites.tsx",
)
check(
  "and the carousel's actions are the copy's own, with no second set drawn per page",
  /<HeroCarousel[\s\S]{0,400}?onActive=\{setHeroSlide\}/.test(favorites) && /data-nav-flow=\{flow\}/.test(copy),
  "Favorites.tsx and HeroCopy.tsx",
)
/* The categories are deliberately not a stack: a stack is entered at one of its ends and walked a
   control at a time, which would make Down from the first category land on the next category
   rather than on the posters the viewer asked for. As an ordinary strip the row is entered at the
   lane the viewer left it in and left at once for the grid, which is what makes Down a request for
   the first poster on the left and Up a return to the category they came from. */
check(
  "and the row of categories is not one, so Down from a category reaches the posters under it",
  /className="filter-row" role="group" aria-label="Favorite categories"[^>]*>/.test(favorites) &&
    !/filter-row"[^>]*data-nav-flow/.test(favorites),
  "Favorites.tsx",
)
check(
  "the categories offered are the ones this server can fill",
  /favoriteCategories\(people\)/.test(favorites) && /favoriteCategory\(people, chosen\)/.test(favorites),
  "Favorites.tsx",
)
check(
  "the count states the category on screen in its own words",
  /favoriteCountLabel\(category, shown\.length\)/.test(favorites),
  "Favorites.tsx",
)
check(
  "and the hero's one action follows from the title it is showing",
  /const href = playHref \|\| \(series \|\| openable/.test(copy) && /openLabel\(item\.Type\)/.test(copy),
  "HeroCopy.tsx",
)
check(
  "Favorites reads the shelf from the API rather than inferring it from the grid",
  /api\s*\n?\s*\.favorites\(userId\)/.test(favorites) && !/IsFavorite/.test(favorites),
  "Favorites.tsx",
)
/* A category is a view of the shelf, not a setting: choosing one must not write anything the viewer
   saved, so a poster size or a library view chosen elsewhere survives a walk along the row. */
check(
  "and choosing a category writes nothing to the viewer's saved settings",
  /usePrefs\(\)/.test(favorites) && !/savePrefs|setPrefs|saveView/.test(favorites),
  "Favorites.tsx",
)
check(
  "and an empty shelf is a useful line rather than an empty hero",
  /Heart a title and it will wait here/.test(favorites) && /\{heroItem && \(/.test(favorites),
  "Favorites.tsx",
)
check(
  "and a category holding nothing says so in two words rather than explaining itself",
  // The copy follows the chosen category, not the shelf: on a shelf with no favorites at all,
  // Episodes still says "Nothing Saved", and only All asks for the first favorite.
  /"Nothing Saved"/.test(favorites) &&
    /category === "all" && items\.length === 0/.test(favorites) &&
    !/Nothing saved under/.test(favorites),
  "Favorites.tsx",
)
check(
  "and the favorite state is the server's own: the request asks for favorited items and nothing else",
  /Filters: "IsFavorite"/.test(api) &&
    /IncludeItemTypes: "Movie,Series,Episode,BoxSet,Video,MusicAlbum,Audio"/.test(api) &&
    /isFavorite: "true"/.test(api) &&
    /jf<ItemList>\(`\/Persons\?\$\{params\}`\)/.test(api),
  "api.ts",
)
check("and favoriting is never a side effect of filtering or browsing", !/setFavorite/.test(favorites) && !/setFavorite/.test(deck), "Favorites.tsx and heroDeck.ts")
/* A favorite is written on the title's own page, which is exactly when the Favorites page is not
   mounted: the shelf it keeps beside itself has to be pruned by the write, or the visit coming
   back paints a card that is already gone until the read behind the paint lands. */
check(
  "and a favorite removed on a title's own page leaves the shelf kept beside the Favorites page",
  /watchFavorites\(\(\{ userId, itemId, favorite \}\) => favoriteWritten\(userId, itemId, favorite\)\)/.test(shelfSource) &&
    /const items = kept\.items\.filter\(\(item\) => item\.Id !== itemId\)/.test(shelfSource),
  "favoriteShelf.ts",
)
check(
  "and every favorite the app writes is passed on to those copies, once the server has taken it",
  /const favoriteWatchers = new Set/.test(api) &&
    /await jf\(`\/Users\/\$\{userId\}\/FavoriteItems\/\$\{itemId\}`/.test(api) &&
    /queueMicrotask\(\(\) => \{/.test(api) &&
    /for \(const watcher of favoriteWatchers\) watcher\(\{ userId, itemId, favorite \}\)/.test(api),
  "api.ts",
)
check(
  "and a removal made while the shelf is on screen leaves the grid",
  /api\.watchFavorites\(\(\{ userId: changed, itemId, favorite \}\)/.test(favorites) &&
    /current\.some\(\(item\) => item\.Id === itemId\) \? current\.filter\(\(item\) => item\.Id !== itemId\) : current/.test(favorites),
  "Favorites.tsx",
)
check(
  "and an answer is filtered by the write that removed it, so one already on its way cannot put the card back",
  /const askedAt = favoriteVersion\(\)/.test(favorites) &&
    /rememberShelf\(userId, result\.Items, result\.people, askedAt\)/.test(favorites) &&
    /log\.set\(itemId, version\)/.test(shelfSource) &&
    /\(removed\.get\(userId\)\?\.get\(item\.Id\) \?\? 0\) <= askedAt/.test(shelfSource),
  "Favorites.tsx and favoriteShelf.ts",
)

/* Every action the hero offers belongs to the title it is showing: the Hero is handed the item the
   rotation is on, and its Details button is dropped when the primary action already opens it. */
check(
  "the hero's actions all belong to the title it is showing",
  // A carousel slide draws its own copy from the slide's own item: no copy is handed a title
  // from outside the slide it travels in.
  /<HeroCopy[\s\S]{0,80}?key=\{item.Id\}[\s\S]{0,600}?face=\{\{ item[,\s]/.test(carousel) &&
    !/<Hero\s/.test(library) &&
    !/<Hero\s/.test(favorites),
  "HeroCarousel.tsx, Library.tsx and Favorites.tsx",
)
check("and Details is not offered twice when the primary action already opens the title", /href !== detailsTo && \(/.test(copy), "HeroCopy.tsx")

// --------------------------------------------------------------------------- the inventory

/**
 * The report this work rests on: for each rotating hero, the candidates it draws from, the deck it
 * ends up with and whether anything turns it. `wired` is read from the page's own source, because a
 * hero that nothing turns is a hero that stands still however long its deck is - which is what the
 * shared quiet window was hiding.
 *
 * `eligible` is the size of the pool the hero is handed here, and `deck` is what its own builder
 * makes of it: distinct titles, by the id the server gave, capped at the same ten.
 */
const INVENTORY = [
  {
    hero: "Home",
    source: "the newest of every library",
    eligible: FRAMED.length,
    deck: heroDeck([{ items: FRAMED }]).length,
    wired: /<HeroCarousel items=\{featured\}/.test(home),
  },
  {
    hero: "Movies",
    source: "a random sample of the library",
    eligible: FILMS.length,
    deck: movieHeroDeck(FILMS).length,
    wired: /<HeroCarousel items=\{heroPool\} variant="plex"/.test(library),
  },
  {
    hero: "TV Shows",
    source: "recently added series, then the library",
    eligible: SHOWS.length,
    deck: showHeroDeck(SHOWS.slice(0, 12), SHOWS).length,
    wired: /<HeroCarousel items=\{showDeck\} variant="plex"/.test(library),
  },
  {
    hero: "Collections",
    source: "a random sample of the library's collections",
    eligible: BOXSETS.length,
    deck: collectionHeroDeck(BOXSETS).length,
    wired: /<HeroCarousel\s+items=\{collectionPool\}\s+variant="plex"/.test(library),
  },
  {
    hero: "Favorites",
    source: "the viewer's own favorites",
    eligible: BOXSETS.length,
    deck: favoriteHeroDeck(BOXSETS).length,
    wired: /<HeroCarousel\s+items=\{heroDeck\}\s+variant="plex"/.test(favorites),
  },
]

console.log("\nHero                    eligible  deck  featured")
for (const entry of INVENTORY) {
  console.log(`  ${entry.hero.padEnd(22)}${String(entry.eligible).padStart(8)}${String(entry.deck).padStart(6)}  ${entry.wired ? "yes" : "NO"}`)
}
console.log("")

check(
  "every rotating hero fills a deck of ten from a library that holds ten",
  INVENTORY.every((entry) => entry.deck >= HERO_DECK_LIMIT),
  INVENTORY.map((entry) => `${entry.hero} ${entry.deck}`).join(", "),
)
check(
  "and every one of them hands its deck to the shared hero, to move or to turn",
  INVENTORY.every((entry) => entry.wired),
  INVENTORY.filter((entry) => !entry.wired).map((entry) => entry.hero).join(", ") || "all wired",
)

console.log(failures === 0 ? "\nAll hero checks passed." : `\n${failures} check(s) failed.`)
if (failures > 0) throw new Error(`${failures} check(s) failed`)


