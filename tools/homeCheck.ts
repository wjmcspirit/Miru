/**
 * A focused check of Home: which titles its hero turns through, what its rows are made of, and
 * what the stylesheet promises about the hero's size.
 *
 * The first two are pure decisions and run against the real modules. The last is different in
 * kind, and says so: it reads `src/styles.css` and asserts the *declarations* that keep the
 * featured title from moving the rows below it. It cannot measure a rendered layout - that needs
 * a browser on a television - so it guards the shape of the rule rather than its result, and
 * fails if the fixed height or the line clamps are ever quietly removed.
 *
 * Run it with `npm run homecheck`. Like the other harnesses here it is a check rather than a
 * suite: delete it when the project grows a real test runner.
 */
import { readFileSync } from "node:fs"
import { continueWatching } from "../src/lib/continueShelf"
import { resumeCardDetail, resumeCardTitle } from "../src/lib/format"
import { getLandscapeCardSize } from "../src/lib/cardSize"
import { FAVORITES_NAV_ID, HOME_NAV_ID, heroDeck, mergeHomeRows, railEntries, sectionTitle, sortLibraries, viewsForNavigation, oneEpisodePerSeries, type RailEntry } from "../src/lib/homeLayout"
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

const MINUTE = 600_000_000

function title(id: string, name: string, patch: Partial<Item> = {}): Item {
  return { Id: id, Name: name, Type: "Movie", ...patch }
}

function episode(id: string, seriesId: string, index: number, patch: Partial<Item> = {}): Item {
  return {
    Id: id,
    Name: `Episode ${index}`,
    Type: "Episode",
    SeriesId: seriesId,
    ParentIndexNumber: 1,
    IndexNumber: index,
    RunTimeTicks: 45 * MINUTE,
    ...patch,
  }
}

/** A title with wide artwork, which is what the hero paints behind its copy. */
function framed(id: string, name: string, added: string, patch: Partial<Item> = {}): Item {
  return title(id, name, { BackdropImageTags: [`tag-${id}`], DateLastMediaAdded: added, ...patch })
}

/**
 * The hero's deck asks the artwork layer whether a title has a wide image, and that layer builds
 * a URL from the saved server and sign-in. Node has neither, so both are stood up here.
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

// --------------------------------------------------------------------------- the hero's deck

const deck = heroDeck([
  { items: [framed("a", "Older", "2026-01-01T00:00:00Z"), framed("b", "Newest", "2026-03-01T00:00:00Z")] },
  { items: [framed("c", "Middle", "2026-02-01T00:00:00Z"), framed("b", "Newest", "2026-03-01T00:00:00Z")] },
])

same("the hero turns through the newest of what was added", deck.map((item) => item.Id), ["b", "c", "a"])
same("a title two libraries both report is one slide", deck.length, 3)
same("a title with no wide artwork is not featured", heroDeck([{ items: [title("x", "No art")] }]), [])
same("and a title with no id is not featured either", heroDeck([{ items: [title("", "No id", { BackdropImageTags: ["t"] })] }]), [])
same("a Home with nothing new features nothing", heroDeck([]), [])
same("a Home with empty rows features nothing", heroDeck([{ items: [] }, { items: [] }]), [])

const many = heroDeck([{ items: Array.from({ length: 40 }, (_, index) => framed(`m${index}`, `Film ${index}`, "2026-01-01T00:00:00Z")) }])
same("the deck is capped, so a big import still turns through a familiar handful", many.length, 10)

const createdOnly = heroDeck([{ items: [title("d", "Dated", { ImageTags: { Primary: "p" }, BackdropImageTags: ["t"], DateCreated: "2026-05-01T00:00:00Z" })] }])
same("a title the server dated only by when it was created is still ranked", createdOnly.map((item) => item.Id), ["d"])

const undated = heroDeck([{ items: [framed("e", "Undated", ""), framed("f", "Dated", "2020-01-01T00:00:00Z")] }])
same("a title with no date at all sorts behind one that has a date", undated.map((item) => item.Id), ["f", "e"])

// --------------------------------------------------------------------------- what is worth resuming

const inProgress = episode("e2", "s1", 2, { UserData: { PlaybackPositionTicks: 10 * MINUTE } })
same("Continue watching keeps what can be resumed", continueWatching([inProgress]).map((item) => item.Id), ["e2"])
same("and drops what has been finished", continueWatching([episode("e1", "s1", 1, { UserData: { Played: true, PlaybackPositionTicks: 45 * MINUTE } })]), [])
same("and drops what was never started", continueWatching([episode("e3", "s1", 3)]), [])
same(
  "and drops what is all but over",
  continueWatching([episode("e4", "s1", 4, { UserData: { PlaybackPositionTicks: 45 * MINUTE - 5_000_000 } })]),
  [],
)
same("a series is not something to resume", continueWatching([title("s1", "A Show", { Type: "Series", RunTimeTicks: 45 * MINUTE, UserData: { PlaybackPositionTicks: 10 * MINUTE } })]), [])

// --------------------------------------------------------------------------- one card per show

/* The resume list is one entry per resumable *item*, so a series the viewer left part-way through
   in several places arrives several times - the same show drawn four times, which is the complaint
   this section exists for. Continue watching has to draw it once, and the card has to be the
   episode the viewer was last part-way through. Everything below is that rule: the grouping, the
   choice inside a group, and what is deliberately left alone. */

/** An episode the viewer left part-way through, at a time the server reported. */
function watching(id: string, seriesId: string, index: number, at: string) {
  return episode(id, seriesId, index, {
    SeriesName: "A Show",
    UserData: { PlaybackPositionTicks: 10 * MINUTE, LastPlayedDate: at },
  })
}

/** An episode the viewer left part-way through, with no date from the server at all. */
function partWay(id: string, seriesId: string, index: number) {
  return episode(id, seriesId, index, { SeriesName: "A Show", UserData: { PlaybackPositionTicks: 10 * MINUTE } })
}

/** A film the viewer left part-way through. A film is a title of its own, so it carries no series. */
function film(id: string, name: string) {
  return title(id, name, { RunTimeTicks: 120 * MINUTE, UserData: { PlaybackPositionTicks: 20 * MINUTE } })
}

// The screenshot: one show, four episodes left part-way through, drawn four times.
const brokeGirls = [1, 2, 3, 4].map((index) =>
  episode(`bg${index}`, "2bg", index, {
    SeriesName: "2 Broke Girls",
    UserData: { PlaybackPositionTicks: 10 * MINUTE, LastPlayedDate: `2026-05-0${index}T10:00:00Z` },
  }),
)
const brokeCards = continueWatching(brokeGirls)
same("2 Broke Girls is drawn exactly once, however many of its episodes are part-way through", brokeCards.length, 1)
same("and the one card is the episode the viewer was last part-way through", brokeCards.map((item) => item.Id), ["bg4"])
same("so the row states the show's name once", brokeCards.map((item) => resumeCardTitle(item)), ["2 Broke Girls"])

// The choice inside a group: the newest playback record wins, wherever it sits in the list.
const shuffled = [
  watching("a1", "series-a", 1, "2026-05-01T10:00:00Z"),
  watching("a2", "series-a", 2, "2026-05-05T10:00:00Z"),
  watching("a3", "series-a", 3, "2026-05-02T10:00:00Z"),
]
same("the newest playback record wins, not the first the server listed", continueWatching(shuffled).map((item) => item.Id), ["a2"])
same("and not the highest episode number either", continueWatching(shuffled).map((item) => item.IndexNumber), [2])

same(
  "with no dates from the server, the episode it listed first is the one drawn",
  continueWatching([partWay("g1", "series-g", 1), partWay("g2", "series-g", 2), partWay("g3", "series-g", 3)]).map((item) => item.Id),
  ["g1"],
)
same(
  "an episode with no date does not displace one the server dated",
  continueWatching([partWay("h1", "series-h", 1), watching("h2", "series-h", 2, "2026-05-01T10:00:00Z")]).map((item) => item.Id),
  ["h2"],
)
same(
  "and a dated episode keeps its place over an undated one listed after it",
  continueWatching([watching("i1", "series-i", 1, "2026-05-01T10:00:00Z"), partWay("i2", "series-i", 2)]).map((item) => item.Id),
  ["i1"],
)
same(
  "two episodes the server dated the same keep the server's order",
  continueWatching([watching("j1", "series-j", 1, "2026-05-01T10:00:00Z"), watching("j2", "series-j", 2, "2026-05-01T10:00:00Z")]).map(
    (item) => item.Id,
  ),
  ["j1"],
)
same(
  "and a date the server sent that is not a date counts as no date",
  continueWatching([partWay("k1", "series-k", 1), watching("k2", "series-k", 2, "not-a-date")]).map((item) => item.Id),
  ["k1"],
)

// Two shows, two films, three episodes of the first show: four cards, each show drawn once, in the
// order Jellyfin returned them.
const mixed = [
  watching("x1", "series-x", 1, "2026-05-01T10:00:00Z"),
  film("m1", "A Film"),
  watching("x2", "series-x", 2, "2026-05-05T10:00:00Z"),
  watching("y1", "series-y", 1, "2026-05-03T10:00:00Z"),
  film("m2", "Another Film"),
  watching("x3", "series-x", 3, "2026-05-02T10:00:00Z"),
  watching("y2", "series-y", 2, "2026-05-04T10:00:00Z"),
]
same(
  "two shows and two films are four cards, each show drawn once, in the server's order",
  continueWatching(mixed).map((item) => item.Id),
  ["m1", "x2", "m2", "y2"],
)
same("and the films are still both there, one card each", continueWatching(mixed).filter((item) => item.Type === "Movie").map((item) => item.Id), ["m1", "m2"])

same(
  "two shows that share a name are still two cards",
  continueWatching([
    watching("t1", "series-twin-1", 1, "2026-05-01T10:00:00Z"),
    watching("t2", "series-twin-2", 1, "2026-05-02T10:00:00Z"),
  ]).map((item) => item.Id),
  ["t1", "t2"],
)
same(
  "a film whose id matches a show's id is never merged into that show",
  continueWatching([film("shared", "A Film"), watching("o1", "shared", 1, "2026-05-01T10:00:00Z")]).map((item) => item.Id),
  ["shared", "o1"],
)
same(
  "and two films that share a name are two cards, not one",
  continueWatching([film("m3", "A Film"), film("m4", "A Film")]).map((item) => item.Id),
  ["m3", "m4"],
)
same(
  "an episode the server gave no series for is not merged into another show's card",
  continueWatching([partWay("p1", "", 1), partWay("p2", "", 2)]).map((item) => item.Id),
  ["p1", "p2"],
)

same(
  "an episode that has been finished does not displace one that is resumable",
  continueWatching([
    watching("q1", "series-q", 1, "2026-05-01T10:00:00Z"),
    episode("q2", "series-q", 2, { UserData: { Played: true, PlaybackPositionTicks: 45 * MINUTE, LastPlayedDate: "2026-06-01T10:00:00Z" } }),
  ]).map((item) => item.Id),
  ["q1"],
)
same(
  "and a show with nothing left to resume is not in the row at all",
  continueWatching([
    episode("r1", "series-r", 1, { UserData: { Played: true, PlaybackPositionTicks: 45 * MINUTE, LastPlayedDate: "2026-06-01T10:00:00Z" } }),
    episode("r2", "series-r", 2, { UserData: { PlaybackPositionTicks: 45 * MINUTE - 5_000_000, LastPlayedDate: "2026-06-02T10:00:00Z" } }),
  ]),
  [],
)
same(
  "a show whose only episode was never started is not in the row either",
  continueWatching([episode("s2", "series-s", 1, { LastPlayedDate: "2026-06-01T10:00:00Z" })]),
  [],
)

// The card the row draws is the chosen episode itself, so everything it states is that episode's.
const chosen = continueWatching([
  watching("z1", "series-z", 1, "2026-05-01T10:00:00Z"),
  episode("z2", "series-z", 2, {
    SeriesName: "A Show",
    RunTimeTicks: 45 * MINUTE,
    UserData: { PlaybackPositionTicks: 15 * MINUTE, LastPlayedDate: "2026-05-09T10:00:00Z" },
  }),
])[0]
same("the card names the show and keeps the episode's number and name", resumeCardTitle(chosen), "A Show")
same("and its own remaining time", resumeCardDetail(chosen), "S1:E2  ·  Episode 2  ·  30m left")
same("and the resume position it was left at, which is what the player is handed", chosen.UserData?.PlaybackPositionTicks, 15 * MINUTE)
same("and the id that is played is the chosen episode's", chosen.Id, "z2")

/* The grouping is the model's, not the screen's: Home draws the list `continueWatching` returns, so
   the duplicate never reaches the row in the first place. What is checked here is that wiring, and
   that the card the row draws is still a resume of the item it names. */
const home = readFileSync("src/pages/Home.tsx", "utf8")
check(
  "Home draws Continue watching from the one shelf, not from the raw response",
  /const shelf = continueShelf\(resumeList\.Items \|\| \[\], nextList\.Items \|\| \[\], playedList\.Items \|\| \[\], specialEpisodes\)/.test(home),
  "Home.tsx",
)
check("and the row renders that shelf directly, with no filtering of its own", /continueEntries\.map\(\(\{ item, upNext \}\) => \(/.test(home), "Home.tsx")
check(
  "and an in-progress card resumes while an up-next card starts the episode it names",
  home.includes("href={upNext ? `/play/${item.Id}` : `/play/${item.Id}?resume=1`}"),
  "Home.tsx",
)
check("and the card is told which of the two it is", /upNext=\{upNext\}/.test(home), "Home.tsx")
check(
  "library rows never open a standalone episode page",
  /itemCardHref\(item\)/.test(home) && !/seriesArt && href=\{`\/item\/\$\{item\.Id\}`\}/.test(home),
  "Home.tsx",
)

// --------------------------------------------------------------------------- a row of show posters

same(
  "recently added episodes keeps the newest card for each show, in the server's order",
  oneEpisodePerSeries([
    episode("e1", "s1", 1),
    episode("e2", "s2", 1),
    episode("e3", "s1", 2),
    episode("e4", "s3", 1),
  ]).map((item) => item.Id),
  ["e1", "e2", "e4"],
)
same(
  "an episode the server filed under no show still gets its own card",
  oneEpisodePerSeries([{ ...episode("e5", "s1", 1), SeriesId: undefined }]).map((item) => item.Id),
  ["e5"],
)
same(
  "and a film in a mixed row is not folded into a show",
  oneEpisodePerSeries([episode("e6", "s1", 1), title("m1", "A Film")]).map((item) => item.Id),
  ["e6", "m1"],
)

// --------------------------------------------------------------------------- what the rows remember

const libraries = [{ Id: "l1", Name: "Movies" }, { Id: "l2", Name: "TV Shows" }]
const saved = [
  { id: "lib:l2", visible: true, style: "poster" as const, size: "large" as const },
  { id: "continue", visible: false, style: "landscape" as const, size: "medium" as const },
]
const merged = mergeHomeRows(saved, ["l1", "l2"])
const liveDefault = mergeHomeRows([], ["live"], "live").find((row) => row.id === "lib:live")
const savedLivePortrait = mergeHomeRows(
  [{ id: "lib:live", visible: true, style: "poster" as const }],
  ["live"],
  "live",
).find((row) => row.id === "lib:live")

same("an arranged row keeps its place", merged[0].id, "lib:l2")
same("a newly added Live TV row defaults to landscape artwork", liveDefault?.style, "landscape")
same("an existing Live TV portrait choice remains saved", savedLivePortrait?.style, "poster")
same("and its shape and size", [merged[0].style, merged[0].size], ["poster", "large"])
same("a row the viewer turned off stays off", merged.find((row) => row.id === "continue")?.visible, false)
same("a library the server no longer reports is dropped", merged.some((row) => row.id === "lib:l3"), false)
same("a library that has just appeared is added, visible", merged.find((row) => row.id === "lib:l1")?.visible, true)
same("the built-in rows are named for what they hold", ["continue", "next"].map((id) => sectionTitle(id, libraries)), ["Continue watching", "Next up"])
same("and a library row is named for the library", sectionTitle("lib:l1", libraries), "Recently Added Movies")
const withRemoved = mergeHomeRows(
  [
    { id: "soon", visible: true, style: "poster" as const, size: "medium" as const },
    { id: "lib:l2", visible: false, style: "poster" as const, size: "large" as const },
  ],
  ["l1", "l2"],
)
same("a removed Home row is dropped from saved preferences", withRemoved.some((row) => row.id === "soon"), false)
same("while the saved placement and visibility of a real row are kept", [withRemoved[0].id, withRemoved[0].visible], ["lib:l2", false])

// --------------------------------------------------------------------------- what the stylesheet promises

const css = readFileSync("src/styles.css", "utf8")

/** One rule's declarations, as they are written. */
function rule(selector: string) {
  const start = css.indexOf(`\n${selector} {`)
  if (start < 0) return ""
  return css.slice(start, css.indexOf("}", start))
}

/* The application's one content boundary: the single rule that puts every page's headings, text,
   grids, control rows and detail panels on the same left edge - the edge the logo begins on. It is
   stated once so that no page can drift off it by stating an inset of its own, and what is checked
   here is that it still names every kind of block a page is built from. */
const boundary = (() => {
  const at = css.indexOf("One content boundary for the whole application.")
  if (at < 0) return ""
  return css.slice(at, css.indexOf("}", at))
})()

const hero = rule(".hero.stage-copy")
check("the shared hero declares a height, not a minimum, so the rows below it cannot move", hero.includes("height: calc(var(--app-height"), hero.trim())
check("and that height is a share of the television's own, so 4K draws the same picture", /\*\s*[\d.]+\)/.test(hero), hero.trim())
/* The floor is the reason the fold broke: `.hero` itself carries a 520px minimum, which is right
   for a browser window - where the canvas is the window - but on a television's 844-unit canvas
   it was 62% of the screen, and the first row of posters was pushed off the bottom edge. Home's
   own floor has to stay under the share, so the share is what decides the height. */
const share = Number(hero.match(/\*\s*([\d.]+)\)/)?.[1] ?? "0")
const floor = Number(hero.match(/min-height:\s*(\d+)px/)?.[1] ?? "0")
check(
  "and Home's own floor stays under that share on a 16:9 television, so it never takes over",
  share > 0 && floor > 0 && share * 843.75 >= floor,
  `a share of ${share} of 843.75 units is ${(share * 843.75).toFixed(1)}, against a floor of ${floor}`,
)
/* The fold itself, which `tools/foldCheck.ts` measures in a real browser at 1080p, 1440p and 4K:
   these are the declarations that measurement rests on, so a later change to any of them is
   caught here rather than on a television. */
check("Home's rows sit closer together than the rest of the app's", css.includes("\n.home .row { margin-top: 0; }"), rule(".home .row"))
check("the heading sits close to the posters it names", rule(".home .row-head").includes("margin-bottom: 8px"), rule(".home .row-head").trim())
check(
  "the strip keeps just enough padding for a focused card's ring and its lift",
  rule(".home .row .scroller").includes("padding-top: 16px"),
  rule(".home .row .scroller").trim(),
)
/* The home screen's one left edge. The hero's copy, the section headings and the strips under
   them all take `--strip-pad`, so a heading cannot drift away from the title above it again. The
   rendered edges are measured in `tools/foldCheck.ts`; what is checked here is that there is one
   inset rather than three offsets, and that it is the same one the strips are drawn with. */
check("the app states one strip inset", rule(".scroller").includes("padding: 22px var(--strip-pad) 30px"), rule(".scroller").trim())
check(
  "and it is stated once per panel size, so it can move with the page's own padding",
  ["--strip-pad: 32px", "--strip-pad: 28px", "--strip-pad: 34px", "--strip-pad: 36px"].every((line) => css.includes(line)),
  "the :root declaration and the three breakpoints",
)
check(
  "the hero's copy begins at it",
  rule(".hero.stage-copy .hero-copy").includes("padding: 16px var(--strip-pad)"),
  rule(".hero.stage-copy .hero-copy").trim(),
)
check("and so does a section heading", boundary.includes("\n.row-head,"), rule(".row-head").trim())
check("and the strip under that heading", rule(".scroller").includes("padding-inline: var(--strip-pad)"), rule(".scroller").trim())
/* The header and the page below it share one pair of boundaries: the page's own inset plus the
   strip's. The logo's left edge begins where the copy and the first card begin, and the
   right-hand group's outer edge ends where the strip's content ends. The rendered edges are
   measured in `tools/foldCheck.ts`; what is checked here is that the header takes the named
   boundary itself rather than restating the sum, and that the page inset follows the breakpoints. */
check("the page begins at the shared page inset", rule(".main").includes("padding: 32px var(--page-pad) 80px"), rule(".main").trim())
check(
  "and the header is inset by the content boundary itself, so it lines up with the content below it",
  // The rail's height is one token, shared with the stage's safe area, so the two can never drift.
  rule(".side").includes("padding: 0 var(--content-pad)") &&
    rule(".side").includes("height: var(--rail-h, 72px)") &&
    /--rail-h:\s*72px/.test(css),
  rule(".side").trim(),
)
check(
  "and that boundary is named once, as the page inset plus the strip's",
  /--content-pad: calc\(var\(--page-pad\) \+ var\(--strip-pad\)\)/.test(css),
  "the :root declaration",
)
/* One rule, every page. Before it, only Home, a library and Favorites took the inset: a series, a
   season, a film's page, a person's page and Search's results all began at the page's own edge. */
check(
  "one rule puts every page's content on that boundary",
  boundary.includes("padding-inline: var(--strip-pad)"),
  "the shared content boundary rule",
)
for (const block of [".page-head", ".row-head", ".grid", ".card-board", ".letter-row", ".detail-layout", ".search-hits"]) {
  check(`and a page's ${block} takes it`, boundary.includes(`\n${block},`) || boundary.includes(`\n${block} {`), block)
}
check(
  "a title's action band under its portrait takes the strip inset the layout above it uses",
  rule(".detail-actions").includes("padding-inline: var(--strip-pad)"),
  rule(".detail-actions").trim(),
)
check(
  "and no page states a horizontal inset of its own any more",
  !/\.home \.row-head[^}]*padding-inline/.test(css) &&
    !/\.home \.row \.scroller[^}]*padding-inline/.test(css) &&
    !/\.library-page \.(grid|card-board|row-head|letter-row)[^}]*padding-inline/.test(css) &&
    !/\.favorites-page \.card-board[^}]*padding-inline/.test(css),
  "no per-page content inset remains",
)
check(
  "and the page inset is stated once per panel size, so it can move with the page",
  ["--page-pad: 18px", "--page-pad: 20px", "--page-pad: 22px", "--page-pad: 24px"].every((line) => css.includes(line)),
  "the :root declaration and the three breakpoints",
)
/* How much of the screen the two insets leave empty. The television layout is drawn on a fixed
   1500-unit canvas that is scaled to fill the panel (see index.html), so a design unit is a fixed
   share of the width and the two insets add up to the margin the viewer actually sees, at every
   panel size. They used to add up to 84 units - 5.6% of the width - and to 108 and 136 units at
   the two wider panels, so a 4K screen wasted 9% of itself either side. What has to hold instead
   is that the sum is a small share of the canvas: 3-4%, which keeps the type and the artwork off
   the very edge without turning the page into a letterbox. The narrow-window block is not part of
   this - a browser window is not the canvas, and its insets are in real CSS pixels - so only the
   three television panels are measured. */
function declaredPads(name: string) {
  return [...css.matchAll(new RegExp(`--${name}:\\s*([\\d.]+)px`, "g"))].map((match) => Number(match[1]))
}
const pagePads = declaredPads("page-pad")
const stripPads = declaredPads("strip-pad")
check(
  "both insets are declared once for the base and once per wider panel",
  pagePads.length === 4 && stripPads.length === 4,
  `page ${pagePads.join(", ")}; strip ${stripPads.join(", ")}`,
)
const CANVAS = 1500
const PANEL_NAMES = ["base", "1440p", "4K"]
/** The base declaration and the two wider panels; the narrow-window block is not a television. */
const TV_PANEL_INDEXES = [0, 2, 3]
const sums = TV_PANEL_INDEXES.map((index) => pagePads[index] + stripPads[index])
check(
  "and the content margin is 3-4% of the screen at every television panel size",
  sums.every((units) => units / CANVAS >= 0.03 && units / CANVAS <= 0.04),
  TV_PANEL_INDEXES.map((index, slot) => `${PANEL_NAMES[slot]}: ${sums[slot]} units, ${((sums[slot] / CANVAS) * 100).toFixed(2)}%`).join("; "),
)
check(
  "and the logo carries no horizontal padding of its own, so its edge is the header's inset",
  rule(".brand").includes("padding: 4px 0"),
  rule(".brand").trim(),
)

/* The rail's two states, which are two different things and must not be drawn as one. The page the
   viewer is on is a persistent mark: a translucent circle behind the icon, the icon itself in the
   app's own cyan, and the page's own name under it - all of it drawn whether or not the remote is on
   the tab. Where the remote is is the app's own television ring: the light cyan ring with the cyan
   halo every button, poster and profile card in the app wears, drawn around the icon's own circle
   and left empty. One mark is filled and the other is not, so the two can be on two different tabs
   at once and each still reads for what it is. What a television makes of that cannot be measured
   here - `tools/foldCheck.ts` is the only harness with a layout engine - so what is held is the
   shape of the rules that keep them apart.

   `rule` above looks for a selector and its opening brace on the same line, which is how most of
   this stylesheet is written. The rail's focus rules are not: one rule answers the keyboard, the
   remote and the pointer, so its selector list is written over three lines. `listed` looks a rule up
   by the first selector of its list, whatever the rest of the list grows to. */
const flat = css.replace(/\r\n/g, "\n")
function listed(selector: string) {
  for (const tail of [",\n", " {"]) {
    const at = flat.indexOf(`\n${selector}${tail}`)
    if (at >= 0) return flat.slice(at, flat.indexOf("}", at))
  }
  return ""
}
/** One rail token, in the units it is written in. */
function railUnits(name: string) {
  return Number(css.match(new RegExp(`--${name}:\\s*([\\d.]+)px`))?.[1] ?? "0")
}
const railTab = listed(".nav")
const railGroup = listed(".side-nav")
const railName = listed(".nav-label")
const activeTab = listed(".nav.active")
const activeName = listed(".nav.active .nav-label")
const activeCircle = listed(".nav.active::before")
const circle = listed(".nav::before")
const ring = listed(".nav::after")
const ringOn = listed(".nav:focus::after")
const focusedTab = listed(".nav:focus")
const focusedOnly = listed(".nav:focus:not(.active)")
const focusedName = listed(".nav:focus .nav-label")
/* The rail is a row of labelled pills, and it has one state language. At rest a tab is muted;
   the page the viewer is on is a soft fill with the accent on its icon; where the remote is, is the
   app's white ring drawn outside the pill, never a second fill, so the two can never be confused.

   No tab may draw a `::before` or `::after` at all. The retired icon rail marked the active page
   with a circle and a ring in those pseudo-elements; the rules were deleted but their outline,
   halo, radius and translate survived in the cascade, and the underline the next rail drew came out
   as a short amber bar inside a cyan ring, shifted off centre - the defect this asserts against. */
const pill = listed(".nav")
const pillName = listed(".nav-label")
const pillGroup = listed(".side-nav")
const activePill = listed(".nav.active")
const activeIcon = listed(".nav.active svg")
const focusedPill = listed(".nav:focus")
const shell = readFileSync("src/components/Shell.tsx", "utf8")
check(
  "a tab is one labelled pill: an icon and a name in one box",
  pill.includes("height: 40px") &&
    pill.includes("padding: 0 11px") &&
    pill.includes("gap: 9px") &&
    pill.includes("border-radius: 10px"),
  pill.trim(),
)
check(
  "and the name sits in that box beside its icon, not hidden under it until a press",
  pillName.includes("font-size: 14px") && !pillName.includes("position: absolute") && !pillName.includes("visibility: hidden"),
  pillName.trim(),
)
check(
  "the rail spaces its tabs by one gap, and every tab draws its own name",
  /gap:\s*\d+px/.test(pillGroup) && !/rail-named/.test(shell) && !/clampLabel/.test(shell),
  pillGroup.trim(),
)
check(
  "the page the viewer is on is a blue edge and a blue icon, never a filled pill",
  /\.shell > \.rail \.nav\.active \{[\s\S]{0,200}?color: #00b7ff/.test(css) &&
    /\.shell > \.rail \.nav\.active::before \{[\s\S]{0,200}?width: 3px[\s\S]{0,120}?#00b7ff/.test(css),
  "styles.css",
)
check(
  "and the remote's place is the app's ring outside the pill, never a second fill",
  focusedPill.includes("outline: 2px solid var(--focus)") && focusedPill.includes("outline-offset: 3px"),
  focusedPill.trim(),
)
check(
  "and no navigation tab draws a pseudo-element mark, so the bar-inside-a-ring defect cannot return",
  !/\.nav(:[a-z-]+)*(::before|::after)/.test(css),
  "styles.css",
)

/** One media query's block, as it is written. */
function mediaBlock(query: string) {
  const match = css.match(new RegExp(`@media ${query.replace(/[()]/g, "\\$&")} \\{[\\s\\S]*?\\r?\\n\\}`))
  return match ? match[0] : ""
}

const wide = mediaBlock("(min-width: 2200px)")
const wider = mediaBlock("(min-width: 3200px)")
check("the wide breakpoints are there to be checked", wide.length > 0 && wider.length > 0)
check(
  "a wider viewport does not push Home's first row down",
  wide.includes(".main { padding-top: 32px; }") &&
    wide.includes(".home .row .scroller { padding-top: 16px; }") &&
    wider.includes(".main { padding-top: 32px; }") &&
    wider.includes(".home .row .scroller { padding-top: 16px; }"),
  `2200: ${wide.includes(".main { padding-top: 32px; }")}, 3200: ${wider.includes(".main { padding-top: 32px; }")}`,
)
check(
  "and the rail keeps the height it has at 1080p, since the canvas already scales it",
  !/\.nav \{/.test(wide) && !/\.brand-logo \{/.test(wide) && !/\.nav \{/.test(wider) && !/\.brand-logo \{/.test(wider),
  "the rail's own sizes are set once, at the top of the stylesheet",
)
check("the copy stacks up from the hero's bottom edge", rule(".hero.stage-copy .hero-copy").includes("justify-content: flex-end"))
check("the title sits in one box of one height, whatever it holds", rule(".hero.stage-copy .hero-title").includes("height: 92px"))
check("a name in type is held to two lines in it", rule(".hero.stage-copy .hero-title h1").includes("-webkit-line-clamp: 2"))
check("a logo is capped to the same box", rule(".hero.stage-copy .hero-title .logo-title").includes("max-height: 92px"))
check("the eyebrow is held to one line", rule(".hero.stage-copy .eyebrow").includes("-webkit-line-clamp: 1"))
check("the episode's own name keeps its place", rule(".hero.stage-copy .hero-episode").includes("min-height: 1.45em"))
check("the facts keep theirs, over two lines at most", rule(".hero.stage-copy .kicker").includes("min-height: 2.9em"))
check("and so does the synopsis, over three lines at most", rule(".hero.stage-copy .overview").includes("min-height: 4.35em"))
check("the actions stay on one row, whatever their labels are", rule(".hero.stage-copy .actions").includes("flex-wrap: nowrap"))

/* Home adds only the rail clearance and a small height increase to the shared cinema carousel.
   The override is a direct-child Home rule, so library/favorites heroes retain the shared
   composition and their own fold measurements. */
check(
  "Home alone gives its cinema hero more height and clearance below the fixed rail",
  /html\.television \.home > \.hero\.hero-carousel\.cinema \{[^}]*height: clamp\(420px, calc\(var\(--app-height, 100dvh\) \* 0\.69\), 640px\)/.test(css) &&
    /html\.television \.home > \.hero\.hero-carousel\.cinema \.hero-copy \{[^}]*padding-top: max\(104px, calc\(var\(--rail-h, 72px\) \+ 32px\)\)/.test(css),
  "Home-scoped responsive hero rule",
)
const indexHtml = readFileSync("index.html", "utf8")
check(
  "TV mode is identified before the first layout paint without changing handheld detection",
  /root\.classList\.toggle\("television", nativeApp && !handheld\)/.test(indexHtml),
  "index.html",
)
check(
  "the TV rail is transparent and has no blur over the full-bleed artwork",
  rule("html.television .shell.full-bleed > .side").includes("background: transparent") &&
    rule("html.television .shell.full-bleed > .side").includes("backdrop-filter: none"),
  rule("html.television .shell.full-bleed > .side").trim(),
)
check(
  "the TV cinema stage extends artwork behind the floating rail",
  rule(".stage.pace-cinema .stage-art").includes("inset: 0") &&
    rule(".stage.pace-cinema").includes("--art-safe-top: 0px"),
  rule(".stage.pace-cinema .stage-art").trim(),
)
check(
  "the rail keeps its names for the remote on a television",
  /\.shell > \.rail:focus-within \.nav-label \{ opacity: 1; \}/.test(css),
  "styles.css",
)
const libraryPage = readFileSync("src/pages/Library.tsx", "utf8")
const deckSource = readFileSync("src/lib/heroDeck.ts", "utf8")
/* A library opens on featured titles, the way Home and Favorites do: the same shared cinematic
   carousel over the page's own stage, then the library's name, count and tools above the grid. */
check(
  "a library opens on featured titles drawn by the shared cinematic carousel",
  /<HeroCarousel[\s\S]{0,200}?variant="cinema"/.test(libraryPage) && /library-hero/.test(libraryPage),
  "Library.tsx",
)
check(
  "and the library's name, count and tools are the header under that hero",
  /className="page-head library-head"/.test(libraryPage),
  "Library.tsx",
)
check(
  "and the band's shade is kept only for the pages with no title to feature",
  /!heroTitle && bandArt \? "library-page has-band" : "library-page"/.test(libraryPage),
  "Library.tsx",
)
/* A library's featured title is the same cinematic hero Home draws - one composition for all five
   pages - so the page states no hero height of its own and a long description cannot grow the
   block: the one cinema rule holds the share and clamps the copy to three lines. */
check(
  "a library's hero is the same cinematic hero Home draws, at the same height",
  /\.hero\.hero-carousel\.cinema \{[\s\S]{0,400}?height: clamp\(400px, calc\(var\(--app-height, 100dvh\) \* 0\.66\), 640px\)/.test(css) &&
    !/\.library-hero > \.hero\.stage-copy/.test(css) &&
    !/\.library-body > \.library-hero > \.hero\.hero-carousel/.test(css),
  "styles.css",
)
check(
  "and its description is the same three lines every hero draws",
  /\.hero\.hero-carousel\.cinema \.overview \{[^}]*-webkit-line-clamp:\s*3/.test(css),
  "styles.css",
)
check(
  "and Home's rotating hero keeps that fixed share, because the first row of posters is on the screen with it",
  // The share used to be stated three times - 0.45 here, 0.38 in a second rule and 0.40 in a
  // third - so which one a page got depended on the cascade. 0.40 is the one fold-check measures,
  // and it is now the only figure in the stylesheet.
  rule(".hero.stage-copy").includes("height: calc(var(--app-height, 100dvh) * 0.40)"),
  rule(".hero.stage-copy").trim(),
)

/* A library's rotating hero: the same behaviour Home's hero has, over the films a library holds.
   The deck is a random sample of that library, taken from Jellyfin's own random order, so a visit
   does not always open on the same film; it is de-duplicated by id, films with their own backdrop
   come first, and it is walked in order, so a film cannot come round again until the deck has been
   through. What is checked here is the wiring - the sampling itself is Jellyfin's. */
const api = readFileSync("src/lib/api.ts", "utf8")
check(
  "a library's hero deck is a random sample of that library's films",
  /api\s*\.randomLibraryMovies\(userId, id, MOVIE_HERO_POOL/.test(libraryPage) &&
    /SortBy: "Random"/.test(api) &&
    /IncludeItemTypes: "Movie"/.test(api),
  "Library.tsx and api.ts",
)
check(
  "and one film cannot fill it: it is de-duplicated by id and capped",
  /entry\.Type !== "Movie" \|\| !entry\.Id \|\| seen\.has\(entry\.Id\)/.test(deckSource) &&
    /return deckFrom\(\[\.\.\.shuffle\(framed\), \.\.\.shuffle\(rest\)\], limit\)/.test(deckSource),
  "heroDeck.ts",
)
check("and films that own a backdrop are drawn first", /if \(ownBackdropSrc\(entry\)\) framed\.push\(entry\)/.test(deckSource), "heroDeck.ts")
// The carousel walks its deck by position and wraps at the end, so a film cannot come round again
// until every film in the deck has been on screen - the viewer is the one turning it.
const carouselSource = readFileSync("src/components/HeroCarousel.tsx", "utf8")
check(
  "and it is walked in order, so a film is not shown twice before the deck has been through",
  /\(base \+ step \+ slides\.length\) % slides\.length/.test(carouselSource) &&
    /const base = shown\.current/.test(carouselSource) &&
    /<HeroCarousel items=\{heroPool\}/.test(libraryPage),
  "HeroCarousel.tsx and Library.tsx",
)
/* The artwork, the copy and the actions are the one film on screen: the stage is pinned to the
   hero's own item and the `Hero` is handed that same item, so a rotation can never show one film's
   backdrop under another film's name, and every action points at the film the copy names. */
check(
  "the band's artwork is the pinned title's own backdrop, never the library's banner",
    /const bandArt = pinned \? ownBackdropSrc\(pinned\)/.test(libraryPage) &&
    /usePinnedArt\(pinned/.test(libraryPage),
  "Library.tsx",
)
/* And that one film's artwork is its own. `backdropSrc` borrows a parent's artwork on purpose - an
   episode's series holds its still - but a film's parent is the library it sits in, and a library's
   own image is very often a wordmark of its name. Painting that behind a film put a "Movies" banner
   under the film's title: the splash the viewer saw instead of a media library. */
const images = readFileSync("src/lib/images.ts", "utf8")
check(
  "and the artwork a library's hero paints is the film's own, never the library's banner",
  /if \(ownBackdropSrc\(entry\)\) framed\.push\(entry\)/.test(deckSource) &&
    /const art = heroArt\(item\)/.test(carouselSource) &&
    /const spot = slide && featured\.some/.test(readFileSync("src/pages/Home.tsx", "utf8")) &&
    /const spotlight = items\.find\(\(entry\) => ownBackdropSrc\(entry\)\) \|\| null/.test(libraryPage) &&
    /const heroPosterArt = Boolean\(\(movies \|\| shows \|\| collections\) && !letter && pinned && !ownBackdropSrc\(pinned\)\)/.test(libraryPage),
  "heroDeck.ts, HeroCarousel.tsx and Library.tsx",
)
check(
  "and that helper takes the item's own backdrop and no parent's",
  /export function ownBackdropSrc\(item: Item, maxWidth: number = 1920\) \{\s*\n\s*return ownBackdropUrl\(item, maxWidth\)/.test(images),
  "images.ts",
)
/* A calm beat, and one the viewer's own use of the screen holds: the same 15s Home's hero waits
   between titles, paused while the remote rests on the hero or a trailer is open, and stopped
   outright for a viewer who asked for less motion or while the app is in the background. */
const homePage = readFileSync("src/pages/Home.tsx", "utf8")
const stage = readFileSync("src/components/Stage.tsx", "utf8")
check(
  "a library's hero no longer moves on a timer: the carousel is only ever moved by the viewer",
  !/MOVIE_HERO_DWELL/.test(libraryPage) &&
    !/useHeroQuiet\(heroEngaged\)/.test(libraryPage) &&
    !/useHeroRotation\(heroPool|useHeroRotation\(showPool|useHeroRotation\(addedPool/.test(libraryPage) &&
    /<HeroCarousel items=\{heroPool\}/.test(libraryPage) &&
    /<HeroCarousel items=\{showDeck\}/.test(libraryPage),
  "Library.tsx",
)
/* Home's feature is the app's opening shot rather than a library's banner, so it is the one
   carousel that turns itself: the same shared carousel on a twenty-second beat, restarted by any
   change of slide, and never through the single-title hook. */
check(
  "and Home's hero is that same carousel, turning itself over every twenty seconds",
  /<HeroCarousel items=\{featured\}/.test(homePage) &&
    !/useHeroRotation/.test(homePage) &&
    /CAROUSEL_DWELL_MS/.test(readFileSync("src/components/HeroCarousel.tsx", "utf8")),
  "Home.tsx and HeroCarousel.tsx",
)
check(
  "and asking for less motion drops the track's easing rather than the feature",
  readFileSync("src/styles.css", "utf8").includes(".hero-carousel .carousel-track { transition: none; }") &&
    /visibilitychange/.test(stage) &&
    /prefers-reduced-motion: reduce/.test(stage),
  "styles.css and Stage.tsx",
)

/* One poster size, everywhere it is drawn. The size is a single saved preference - `posterSize`
   in `lib/storage`, Medium on a fresh install - and every screen that draws posters reads that one
   value rather than a default of its own, so changing it on Movies is what TV Shows, Collections,
   Favorites, Search and a home row that has not been sized for itself draw with. What is checked
   here is that reach, read from the pages themselves; `tools/check.ts` checks the value and what
   an upgrade does with the one a viewer had already chosen. */
const favoritesPage = readFileSync("src/pages/Favorites.tsx", "utf8")
const searchPage = readFileSync("src/pages/Search.tsx", "utf8")
const itemPage = readFileSync("src/pages/Item.tsx", "utf8")
const editor = readFileSync("src/components/HomeEditor.tsx", "utf8")
const settings = readFileSync("src/pages/Settings.tsx", "utf8")
check(
  "every Home row, Live TV included, offers the same Poster and Landscape control",
  /label=\{`\$\{row\.title\} artwork`\}/.test(editor) &&
    /options=\{SHAPES\}/.test(editor) &&
    !/LIVE_TV_LAYOUTS|Live TV Artwork Layout/.test(editor),
  "HomeEditor.tsx",
)
check(
  "the library grid draws at the one shared poster size, and its toolbar changes that one value",
  libraryPage.includes("const size: HomeCardSize = prefs.posterSize") &&
    libraryPage.includes("className={`grid ${style} size-${size}`}") &&
    libraryPage.includes("setPrefs({ posterSize: option })") &&
    !libraryPage.includes("librarySize"),
  "Library.tsx",
)
check(
  "Home's rows draw at it too, unless the viewer sized that row for itself",
  homePage.includes("const size = rowSize(section, prefs.posterSize)") &&
    homePage.includes("className={`size-${size}`}") &&
    !homePage.includes("section.size"),
  "Home.tsx",
)
check(
  "and a screen with no size control of its own still draws at it: favorites, search results, a collection's own page and a show's own seasons",
  favoritesPage.includes("const wide = prefs.libraryStyle === \"landscape\"") &&
    favoritesPage.includes("className={`grid ${wide ? \"landscape\" : \"poster\"} size-${prefs.posterSize}`}") &&
    favoritesPage.includes("layout={wide ? \"wide\" : \"poster\"}") &&
    favoritesPage.includes("size={prefs.posterSize}") &&
    searchPage.includes("className={`search-hits size-${prefs.posterSize}`}") &&
    searchPage.includes("size={prefs.posterSize}") &&
    itemPage.includes("className={`scroller collection-scroller size-${prefs.posterSize}`}") &&
    itemPage.includes("className={`scroller season-scroller size-${prefs.posterSize}`}"),
  "Favorites.tsx, Search.tsx and Item.tsx",
)
check(
  "the grids have all three sizes to draw at, so the value moves the columns rather than only the picture",
  css.includes(".size-small { --poster-w: 132px;") &&
    css.includes(".size-medium { --poster-w: 168px;") &&
    css.includes(".size-large { --poster-w: 220px;") &&
    css.includes("width: var(--poster-w, 168px);") &&
    css.includes("grid-template-columns: repeat(auto-fill, var(--poster-w, 168px));") &&
    // No surface may keep a size of its own: search results, the collection board and the strips
    // all read the shared token, so Large is one width wherever a poster is drawn.
    !css.includes(".search-hits.size-") &&
    !css.includes(".card-board.size-") &&
    // A poster grid sizes its columns from that token, never from a fluid minimum that re-sizes
    // a poster to whatever the row happens to have left.
    !/\.grid\.poster\s*\{[^}]*minmax/.test(css) &&
    !/\.card-board\s*\{[^}]*minmax/.test(css),
  "styles.css",
)
check(
  "and the landscape shape is the same poster turned on its side, at every size and in every grid",
  [".size-small", ".size-medium", ".size-large"].every((size) =>
    rule(size).includes("--card-w-wide: calc(var(--poster-w) * 1.78)"),
  ) &&
    /\.grid\.landscape,\s*\n\.wide-grid \{[^}]*repeat\(auto-fill, var\(--card-w-wide/.test(css) &&
    // No grid may name a landscape width of its own again: a library in landscape drew 300px
    // columns at every size while Home's rows moved with the setting.
    !/\.grid\.landscape[^}]*repeat\(auto-fill, 300px/.test(css) &&
    // And no card inside a board takes a span of its own - one shape, one width, every card.
    !/\.card-board \.card\.wide[^}]*span/.test(css),
  "the one scale in styles.css",
)
const rowSource = readFileSync("src/components/Row.tsx", "utf8")
const liveTvRowSource = readFileSync("src/components/LiveTvRow.tsx", "utf8")
const landscapeSizes = (["small", "medium", "large"] as const).map((size) => getLandscapeCardSize(size))
check(
  "a landscape card is 16:9 at every row size, and Large is the 391.6 x 220.28 Live TV card",
  landscapeSizes.every(
    (entry) => Math.abs(entry.height - (entry.width * 9) / 16) < 0.01 && entry.radius === 8 && entry.gap === 12,
  ) &&
    Math.abs(getLandscapeCardSize("large").width - 391.6) < 0.01 &&
    Math.abs(getLandscapeCardSize("large").height - 220.28) < 0.01,
  landscapeSizes.map((entry) => `${entry.width}x${entry.height}`).join(", "),
)
check(
  "Home passes every shelf's shape and size to the one landscape helper",
  homePage.includes("layout={resumeLayout}") &&
    homePage.includes("layout={layout}") &&
    homePage.includes("size={size}") &&
    liveTvRowSource.includes("layout={layout}") &&
    rowSource.includes("getLandscapeCardSize") &&
    rowSource.includes("size-(small|medium|large)") &&
    !rowSource.includes("size?: HomeCardSize") &&
    rowSource.includes('"--card-w-wide"') &&
    rowSource.includes('"--card-h-wide"'),
  "Home.tsx, LiveTvRow.tsx and Row.tsx",
)
check(
  "and no Home row keeps a first-row width, height, radius or gap of its own",
  !css.includes("home-first-row") &&
    !homePage.includes("home-first-row") &&
    css.includes("height: var(--card-h-wide") &&
    css.includes("border-radius: var(--card-radius") &&
    css.includes("gap: var(--card-gap"),
  "styles.css and Home.tsx",
)
check(
  "every control shows the value in force, and writes it back to the same place",
  editor.includes('label="Poster size" value={prefs.posterSize} options={SIZES} onChange={(posterSize) => setPrefs({ posterSize })}') &&
    editor.includes("value={rowSize(row, prefs.posterSize)}") &&
    // The controls are named for what the viewer sees rather than for the field names: the opening
  // style is "Home opening" and the row spacing is "Row spacing". They still read and write the
  // same preferences.
  editor.includes('label="Home opening" value={prefs.homeStyle}') &&
    editor.includes('label="Row spacing" value={prefs.density}') &&
    !settings.includes("librarySize") &&
    !editor.includes("librarySize"),
  "Settings.tsx and HomeEditor.tsx",
)
check(
  "and nothing a page does writes the size back on its own: it changes when the viewer changes it",
  !homePage.includes("setPrefs({ posterSize") &&
    !libraryPage.includes("savePrefs(") &&
    !readFileSync("src/components/Cards.tsx", "utf8").includes("posterSize"),
  "Home.tsx, Library.tsx and Cards.tsx",
)

// --------------------------------------------------------------------------- main rail order and icons

const movies = { Id: "m1", Name: "Movies", CollectionType: "movies" } satisfies Item
const shows = { Id: "s1", Name: "TV Shows", CollectionType: "tvshows" } satisfies Item
const collections = { Id: "c1", Name: "Collections", CollectionType: "boxsets" } satisfies Item
const live = { Id: "l1", Name: "Live TV", CollectionType: "livetv" } satisfies Item
const music = { Id: "u1", Name: "Music", CollectionType: "music" } satisfies Item

same(
  "a fresh library list is ordered TV shows, then Movies, then Collections, then Live TV",
  sortLibraries([movies, collections, shows, music, live]).map((entry) => entry.Id),
  ["s1", "m1", "c1", "l1", "u1"],
)
/** A rail entry named for comparing orders: Home, Favorites or the library's own id. */
function railId(entry: RailEntry) {
  return entry.kind === "library" ? entry.library.Id : entry.kind
}

same(
  "the rail is one list: Home, the libraries, then Favorites, until the viewer says otherwise",
  railEntries([movies, music, shows, collections, live], []).map((entry) => railId(entry)),
  ["home", "s1", "m1", "c1", "l1", "u1", "favorites"],
)
same(
  "and it draws the order the viewer gave it, whatever kind of destination each one is",
  railEntries([movies, music, shows, collections, live], [
    { id: HOME_NAV_ID, visible: true },
    { id: FAVORITES_NAV_ID, visible: true },
    { id: "c1", visible: true },
    { id: "s1", visible: true },
    { id: "m1", visible: false },
  ]).map((entry) => railId(entry)),
  ["home", "favorites", "c1", "s1", "l1", "u1"],
)
same(
  "Home is locked: first and always on, even when an older saved list turned it off or moved it",
  railEntries([movies], [
    { id: "m1", visible: true },
    { id: HOME_NAV_ID, visible: false },
    { id: FAVORITES_NAV_ID, visible: true },
  ]).map((entry) => railId(entry)),
  ["home", "m1", "favorites"],
)
same(
  "and any other destination turned off is gone from the navigation rather than moved to an end",
  railEntries([movies, shows], [
    { id: "m1", visible: false },
    { id: FAVORITES_NAV_ID, visible: true },
  ]).map((entry) => railId(entry)),
  ["home", "favorites", "s1"],
)
same(
  "Worth watching is a row on Home, not a tab: a saved list that still names it draws no such entry",
  railEntries([movies], [{ id: "worth-watching", visible: true }]).map((entry) => railId(entry)),
  ["home", "m1", "favorites"],
)
same(
  "Collections and Live TV stay out of the navigation until they hold something",
  railEntries(
    [movies, { ...collections, ChildCount: 0 }, { ...live, ChildCount: 0 }],
    [],
  ).map((entry) => railId(entry)),
  ["home", "m1", "favorites"],
)
same(
  "and appear as soon as a collection exists or Live TV is set up",
  railEntries([movies, { ...collections, ChildCount: 3 }, { ...live, ChildCount: 12 }], []).map((entry) => railId(entry)),
  ["home", "m1", "c1", "l1", "favorites"],
)
same(
  "channel-plugin folders from Jellyfin are kept out of the rail beside Live TV",
  viewsForNavigation([
    movies,
    live,
    { Id: "ch1", Name: "Sports", CollectionType: "channels" },
    { Id: "ch2", Name: "News", Type: "Channel" },
  ]).map((entry) => entry.Id),
  ["m1", "l1"],
)
check(
  "the library list asks Jellyfin for Live TV in the view list",
  readFileSync("src/lib/api.ts", "utf8").includes("includeExternalContent=true"),
  "api.ts",
)
check(
  "Home does not ask for latest titles in the Live TV view",
  home.includes("isLiveTvLibrary") && home.includes(".filter((view) => !isLiveTvLibrary(view))"),
  "Home.tsx",
)
check(
  "Home loads Collections as BoxSet library items instead of the empty latest-items result",
  home.includes("isCollectionsLibrary(view)") &&
    home.includes('types: "BoxSet"') &&
    home.includes('api.latest(userId, view.Id, HOME_ROW_LIMIT)'),
  "Home.tsx",
)
check(
  "Recently added episodes scans the last 30 days and keeps up to 16 distinct series",
  home.includes("HOME_EPISODE_WINDOW_DAYS = 30") &&
    home.includes("HOME_EPISODE_SCAN_LIMIT = 200") &&
    home.includes("oneEpisodePerSeries(result.Items || []).slice(0, HOME_ROW_LIMIT)") &&
    api.includes("params.set(\"MinDateCreated\", options.minDateCreated.toISOString())") &&
    api.includes('EnableImageTypes: options?.includeAllImages ? CARD_IMAGES : "Primary"'),
  "Home.tsx / api.ts",
)

function mainNavBlock(source: string) {
  const match = source.match(/<header className="topnav">[\s\S]*?<\/header>/)
  return match ? match[0] : ""
}

function mainNavLabels(source: string) {
  // The center pill's destinations are built from one list, so the labels that are written out
  // are the utility pill's; the destinations are read from `destinations` below.
  const block = mainNavBlock(source)
  const labels: string[] = []
  const re = /<NavItem[^>]*label="([^"]+)"/g
  let hit: RegExpExecArray | null
  while ((hit = re.exec(block))) labels.push(hit[1])
  return labels
}

const mainNav = mainNavBlock(shell)
check(
  "the floating navigation is a center pill of destinations and a utility pill of Search, Settings and Profile",
  /<nav className="nav-pill"/.test(mainNav) &&
    /<div className="utility-pill">/.test(mainNav) &&
    mainNavLabels(shell).join(",") === "Search,Settings" &&
    mainNav.includes("rail-profile"),
  mainNavLabels(shell).join(" → "),
)
check(
  "the pill draws Home, the libraries and Favorites from that one saved list, in its order",
  /railEntries\(libraries, prefs\.navItems\)/.test(shell) &&
    /rail\.map\(\(entry\)/.test(shell) &&
    shell.includes('label: "Home"') &&
    shell.includes('label: "Favorites"') &&
    shell.includes("navLabel(entry.library)"),
  "Shell.tsx",
)
check(
  "each main destination uses its own icon component",
  shell.includes("<HomeIcon") &&
    shell.includes("libraryNavIcon(entry.library, size)") &&
    shell.includes('type="tvshows"') &&
    shell.includes('type="movies"') &&
    shell.includes('type="boxsets"') &&
    shell.includes('type="livetv"') &&
    shell.includes("<HeartIcon"),
  "Shell.tsx",
)
check(
  "the phone's bottom bar draws the same destinations, and no sidebar or More sheet remains",
  /<nav className="mobile-bottom-nav"/.test(shell) && !shell.includes("mobile-more") && !shell.includes('className="rail"'),
  "Shell.tsx",
)

// --------------------------------------------------------------------------- the worth watching shelf

/* The shelf replaces the random sample of the films that used to sit at the bottom of Home. It is a
   row of the screen like the others - the viewer can move it or turn it off - and it draws nothing
   at all when the library cannot fill it, rather than an almost-empty strip. What it offers is
   whatever the screen is not already showing, named by the ids of the rows above it. */
check(
  "the shelf is a home row the viewer can arrange",
  merged.some((row) => row.id === "worth") && sectionTitle("worth", libraries) === "Worth watching",
  merged.map((row) => row.id).join(" → "),
)
check(
  "Home draws the shelf where every other row is drawn, at the row's own size",
  /section\.id === "worth"/.test(homePage) &&
    /title="Worth watching" href=\{worthRow\.href\}/.test(homePage) &&
    /className=\{`size-\$\{size\}`\}/.test(homePage),
  "Home.tsx",
)
check(
  "and a shelf that cannot reach five cards draws no row",
  /if \(!worthRow \|\| worthRow\.items\.length < 5\) return null/.test(homePage),
  "Home.tsx",
)
check(
  "each card states the score it was chosen for and its genre",
  /detail=\{worthDetail\(item, prefs\.ratings\)\}/.test(homePage),
  "Home.tsx",
)
check(
  "the shelf is asked for everything already on screen, by id, with a session seed",
  /api\.worthWatching\(userId, \{\s*limit: BROWSE_ROW_LIMIT,\s*exclude: \[\.\.\.new Set\(shown\)\],\s*seed: worthSeed\.current,?\s*\}\)/.test(homePage) &&
    /\.\.\.featuredNow/.test(homePage) &&
    /\.\.\.displayRows\.flatMap\(\(row\) => row\.items\)/.test(homePage),
  "Home.tsx",
)
check(
  "a new seed is made once per Home mount, not on every render",
  /useRef\(""\)/.test(homePage) &&
    /if \(!worthSeed\.current\) worthSeed\.current = newWorthSeed\(\)/.test(homePage) &&
    /function newWorthSeed\(\)/.test(homePage),
  "Home.tsx",
)
check(
  "a mixed shelf has no library heading, a single-kind shelf does",
  /const worthKinds = new Set/.test(homePage) && /worthRow\.href/.test(homePage) && /worthKinds\.size === 1/.test(homePage),
  "Home.tsx",
)
check(
  "and it is asked after the rows above it, so the exclusions are known",
  homePage.indexOf("worthWatching") > homePage.indexOf("followingEpisodes"),
  "Home.tsx",
)
check("the films row is no longer a random sample of the library", !/sort: "Random"/.test(homePage), "Home.tsx")
check(
  "the shelf asks for no card at a time: one request draws the row",
  (homePage.match(/worthWatching\(/g) || []).length === 1,
  `${(homePage.match(/worthWatching\(/g) || []).length} requests`,
)

// ------------------------------------------- the show posters in the episodes row

check(
  "recently added episodes folds the row to one card per show",
  /oneEpisodePerSeries\(row\.items\)/.test(homePage),
  "Home.tsx",
)
check(
  "and gives that card the show's poster tag, not the episode still",
  /SeriesPrimaryImageTag: tag/.test(homePage) &&
    /seriesByRecentEpisodes\(userId, showsView\.Id, undefined, HOME_ROW_LIMIT\)/.test(homePage),
  "Home.tsx",
)
check(
  "the show list is asked for once, after the latest rows resolve",
  (homePage.match(/seriesByRecentEpisodes\(/g) || []).length === 1 &&
    homePage.indexOf("seriesByRecentEpisodes") > homePage.indexOf("const [resumeList, playedList, latestRows]"),
  `${(homePage.match(/seriesByRecentEpisodes\(/g) || []).length} requests`,
)
check(
  "the removed Coming up row and its data are gone from Home",
  // Next up is its own row and has its own check above; this one only keeps the old Coming up
  // row and its date-window request from coming back.
  !/Coming up|comingUp|section\.id === "soon"|rowOnScreen/.test(homePage),
  "Home.tsx",
)
check(
  "the removed standalone TV shows row and its filtering are gone from Home",
  !/browseRows|showPicks|withoutSeries|excludedSeries|seriesIdsOfEpisodes/.test(homePage),
  "Home.tsx",
)
check("Home still reads its rows from the one saved-layout merge", /mergeHomeRows\(\s*prefs\.homeRows,/.test(homePage), "Home.tsx")

console.log(failures === 0 ? "\nAll home checks passed." : `\n${failures} check(s) failed.`)
if (failures > 0) throw new Error(`${failures} check(s) failed`)
