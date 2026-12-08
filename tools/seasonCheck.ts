/**
 * A focused check of the two rules the season browsing page has to get right: which season a
 * series page browses, and where a season begins when it is played.
 *
 * Both are Miru's own decisions rather than the server's, so both are run here against the
 * real module. `resolveSeason` is what makes a series page always browse a season - the one
 * the address asks for while the server still reports it, and otherwise the first one it
 * reports - which is what keeps the episode row, and the actions under it, on the page
 * without the viewer having to pick a season first.
 *
 * `seasonStart` is the rule Next Up applies to a whole series, scoped to one season. It walks
 * the list in the order the server returned it, which is Jellyfin's own episode order, so a
 * season is never played out of order by this app.
 *
 * Run it with `npm run seasoncheck`. Like the other harnesses here it is a check rather than
 * a suite: delete it when the project grows a real test runner.
 */
import { readFileSync } from "node:fs"
import { artWidth } from "../src/lib/images"
import { episodePlayHref, itemCardHref, lastSeason, rememberSeason, resolveSeason, seasonBrowseHref, seasonLineText, seasonProgress, seasonProgressBySeason, seasonStart } from "../src/lib/seasons"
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

function season(index: number): Item {
  return { Id: `s${index}`, Name: `Season ${index}`, Type: "Season", IndexNumber: index }
}

function episode(id: string, index: number, userData: Item["UserData"] = {}, runtimeMinutes = 45): Item {
  return {
    Id: id,
    Name: `Episode ${index}`,
    Type: "Episode",
    ParentIndexNumber: 1,
    IndexNumber: index,
    RunTimeTicks: runtimeMinutes * MINUTE,
    UserData: userData,
  }
}

const seasons = [season(1), season(2), season(3)]

// --------------------------------------------------------------------------- which season

same("seasons that have not arrived yet are not a season", resolveSeason(null, "s2"), null)
same("a series the server reports no seasons for browses none", resolveSeason([], "s2"), "")
same("a series page browses its first season", resolveSeason(seasons, ""), "s1")
same("the season in the address wins", resolveSeason(seasons, "s2"), "s2")
same("the last season in the address wins too", resolveSeason(seasons, "s3"), "s3")
same("a season the server no longer reports falls back to the first", resolveSeason(seasons, "gone"), "s1")
same("one season is still a season to browse", resolveSeason([season(1)], ""), "s1")
same("and it is browsed when the address names it", resolveSeason([season(1)], "s1"), "s1")

// --------------------------------------------------------------------------- where it starts

same("a season with nothing watched starts at its first episode", seasonStart([episode("e1", 1), episode("e2", 2)]), {
  episode: episode("e1", 1),
  resume: false,
})

const watching = episode("e2", 2, { PlaybackPositionTicks: 5 * MINUTE })
same("an episode in progress is where the season resumes", seasonStart([episode("e1", 1), watching, episode("e3", 3)]), {
  episode: watching,
  resume: true,
})

const played = { Played: true, PlaybackPositionTicks: 45 * MINUTE }
const next = episode("e2", 2)
same("otherwise the first episode the viewer has not watched", seasonStart([episode("e1", 1, played), next, episode("e3", 3)]), {
  episode: next,
  resume: false,
})

// The server's order is the order of the list, not the episode numbers: a season of specials
// can arrive out of numeric order, and the app must not reorder it.
const specials = [episode("sp3", 3, played), episode("sp1", 1), episode("sp2", 2)]
same("the order is Jellyfin's, not the episode numbers", seasonStart(specials), { episode: specials[1], resume: false })

// An episode that is all but over - within a couple of seconds of its end - is not a resume
// point, so the season starts it from the beginning rather than resuming its last seconds.
const almostDone = episode("e1", 1, { PlaybackPositionTicks: 45 * MINUTE - 5_000_000 })
same("an episode that is all but over starts over, rather than resuming", seasonStart([almostDone, episode("e2", 2)]), {
  episode: almostDone,
  resume: false,
})

same("a season with everything watched starts at its first episode", seasonStart([episode("e1", 1, played), episode("e2", 2, played)]), {
  episode: episode("e1", 1, played),
  resume: false,
})

same("a season with no episodes has nowhere to start", seasonStart([]), null)

// --------------------------------------------------------------------------- how much is watched

/**
 * An episode of a named season, finished or not. The season id is what a season's own count is
 * filed under, and the season number is what the server falls back to when it leaves the id out.
 */
function episodeOf(id: string, seasonId: string, index: number, played: boolean, seasonNumber = 1): Item {
  return {
    Id: id,
    Name: `Episode ${index}`,
    Type: "Episode",
    SeasonId: seasonId,
    ParentIndexNumber: seasonNumber,
    IndexNumber: index,
    RunTimeTicks: 45 * MINUTE,
    UserData: { Played: played },
  }
}

function finished(id: string, seasonId: string, index: number, seasonNumber = 1) {
  return episodeOf(id, seasonId, index, true, seasonNumber)
}

function pending(id: string, seasonId: string, index: number, seasonNumber = 1) {
  return episodeOf(id, seasonId, index, false, seasonNumber)
}

// An empty season: nothing watched, nothing to watch, and a percentage that is a number.
same("a season with no episodes has no progress at all", seasonProgress([]), { watched: 0, total: 0, percent: 0 })
same("and its percentage is a number rather than an empty one", Number.isFinite(seasonProgress([]).percent), true)

// Nothing watched.
same(
  "a season nothing has been watched in is at zero",
  seasonProgress([pending("a", "s1", 1), pending("b", "s1", 2), pending("c", "s1", 3)]),
  { watched: 0, total: 3, percent: 0 },
)

// Everything watched.
same(
  "a season everything has been watched in is full",
  seasonProgress([finished("a", "s1", 1), finished("b", "s1", 2)]),
  { watched: 2, total: 2, percent: 100 },
)

// Part way through.
same(
  "a season part way through counts only what has been finished",
  seasonProgress([finished("a", "s1", 1), pending("b", "s1", 2), pending("c", "s1", 3), finished("d", "s1", 4)]),
  { watched: 2, total: 4, percent: 50 },
)
same(
  "a third of a season is a whole percent",
  seasonProgress([finished("a", "s1", 1), pending("b", "s1", 2), pending("c", "s1", 3)]).percent,
  33,
)

// The order the server listed them in is not the count.
const listed = [finished("e1", "s1", 1), pending("e2", "s1", 2), finished("e3", "s1", 3), pending("e4", "s1", 4)]
same(
  "the order the episodes arrived in does not change the count",
  seasonProgress([listed[2], listed[0], listed[3], listed[1]]),
  seasonProgress(listed),
)

// Missing playback state.
same(
  "an episode with no playback state at all is not watched",
  seasonProgress([{ Id: "a", Type: "Episode" }, finished("b", "s1", 2)]),
  { watched: 1, total: 2, percent: 50 },
)
same(
  "an episode left part way through is not watched either",
  seasonProgress([
    { Id: "a", Type: "Episode", RunTimeTicks: 45 * MINUTE, UserData: { Played: false, PlaybackPositionTicks: 5 * MINUTE } },
  ]),
  { watched: 0, total: 1, percent: 0 },
)

// --------------------------------------------------------------------------- one season's own count

const everySeason = [season(1), season(2), season(3)]

same(
  "episodes are counted under the season they belong to",
  [
    ...seasonProgressBySeason(
      [finished("a", "s1", 1), pending("b", "s1", 2), finished("c", "s2", 1), finished("d", "s2", 2), pending("e", "s2", 3)],
      everySeason,
    ).entries(),
  ],
  [
    ["s1", { watched: 1, total: 2, percent: 50 }],
    ["s2", { watched: 2, total: 3, percent: 67 }],
  ],
)

same(
  "an episode is filed by its season number when the server leaves the season id out",
  [...seasonProgressBySeason([{ ...pending("a", "", 1, 2), SeasonId: undefined }], everySeason).entries()],
  [["s2", { watched: 0, total: 1, percent: 0 }]],
)

same(
  "a season with no episodes has no entry, so its card shows no bar",
  seasonProgressBySeason([finished("a", "s1", 1)], everySeason).has("s3"),
  false,
)

same("a series with no episodes makes no entries", [...seasonProgressBySeason([], everySeason).entries()], [])

same(
  "something that is not an episode is left out of a season's count",
  [...seasonProgressBySeason([{ Id: "m", Type: "Movie", SeasonId: "s1" }, finished("a", "s1", 1)], everySeason).entries()],
  [["s1", { watched: 1, total: 1, percent: 100 }]],
)

same(
  "an episode that names no season at all is left out rather than guessed at",
  [...seasonProgressBySeason([{ Id: "a", Type: "Episode", ParentIndexNumber: 9 }], everySeason).entries()],
  [],
)

// --------------------------------------------------------------------------- the line a season states

same(
  "a season states its number and how much of it is watched",
  seasonLineText(season(2), { watched: 3, total: 10, percent: 30 }),
  "Season 2  ·  3 of 10 watched",
)
same(
  "a fully watched season says so",
  seasonLineText(season(2), { watched: 10, total: 10, percent: 100 }),
  "Season 2  ·  10 of 10 watched",
)
same("before its episodes are read it states how long it is", seasonLineText({ ...season(2), ChildCount: 8 }, null), "Season 2  ·  8 episodes")
same("one episode is not one episodes", seasonLineText({ ...season(1), ChildCount: 1 }, null), "Season 1  ·  1 episode")
same("a season the server counts nothing in states only its number", seasonLineText(season(3), null), "Season 3")
same("a season with no episodes at all counts zero", seasonLineText(season(3), { watched: 0, total: 0, percent: 0 }), "Season 3  ·  0 episodes")

// --------------------------------------------------------------------------- the season last opened

rememberSeason("series-a", "s2")
same("a series page remembers the season the viewer opened", lastSeason("series-a"), "s2")
same("a series nothing has been opened from remembers nothing", lastSeason("series-b"), "")
rememberSeason("series-a", "")
same("an empty season does not replace a real one", lastSeason("series-a"), "s2")
rememberSeason("", "s9")
same("a season without a series is not remembered", lastSeason(""), "")

// --------------------------------------------------------------------------- where an episode card leads

/* An episode card in a season's row is a choice of what to watch, so pressing OK on it plays the
   episode the remote was on. The destination is a pure decision, built here so it can be checked
   without a DOM, and the row's own wiring is read below to prove the card uses it. The id has to
   be the episode's own - not the season's, and not the first episode the server listed - and the
   route has to be the app's player rather than the episode's own page. */
same("an episode the viewer has not started plays from the beginning", episodePlayHref(episode("e3", 3)), "/play/e3?resume=0")
same(
  "an episode part way through is offered to carry on",
  episodePlayHref(episode("e2", 2, { PlaybackPositionTicks: 5 * MINUTE })),
  "/play/e2?resume=1",
)
same(
  "an episode already finished plays from the beginning again",
  episodePlayHref(episode("e1", 1, { Played: true, PlaybackPositionTicks: 45 * MINUTE })),
  "/play/e1?resume=0",
)
same(
  "the id in the address is the episode's own, never the season's or the first of the season",
  [episodePlayHref(episode("e7", 7)), episodePlayHref(episode("e2", 2, { PlaybackPositionTicks: 5 * MINUTE }))],
  ["/play/e7?resume=0", "/play/e2?resume=1"],
)
check("a card never sends the viewer to an episode's own page", !episodePlayHref(episode("e3", 3)).startsWith("/item/"))
check("and it always goes through the app's player", episodePlayHref(episode("e3", 3)).startsWith("/play/"))

const browseEpisode = { ...episode("e4", 4), SeasonId: "season-1", SeriesId: "series-1" }
same("browsing opens the season that holds the episode", seasonBrowseHref(browseEpisode), "/item/season-1?episode=e4")
check("browsing never opens the episode's own portrait page", !seasonBrowseHref(browseEpisode).startsWith("/item/e4"))
same("a card that should play goes through the player", itemCardHref(browseEpisode, "play"), "/play/e4?resume=0")
same("a card that should browse opens the season", itemCardHref(browseEpisode, "season"), "/item/season-1?episode=e4")
same("a film is still opened on its own page", itemCardHref({ Id: "m1", Name: "Film", Type: "Movie" }), "/item/m1")

/* The season page's two action rows, read from the page's own source - it is the wiring that decides
   this, and a wiring check is the only thing that can hold it. The band under the episode the page
   describes is the title's own actions, and the action that settles the episode the remote is on
   stands in the block that describes it, under the row that chose it: the control that played the
   whole season from there is gone rather than hidden, so a later change cannot bring it back by
   accident. What an episode's own page offers - a Play that carries on through the season - is a
   different page's control, and is untouched. */
const page = readFileSync("src/pages/Item.tsx", "utf8")
check("the season page has no Play season control of its own", !page.includes("SeasonPlay"), "Item.tsx")
check(
  "the band under the episode described holds the title's own actions",
  page.includes('<div className="actions episode-actions">{actions}</div>') && page.includes("toggleEpisodePlayed"),
  "Item.tsx",
)
check(
  "and a season can be marked watched or unwatched as a whole",
  page.includes("{canMarkWatched(item) && (") && page.includes("Mark season watched") && page.includes("Mark season unwatched"),
  "Item.tsx",
)
check(
  "a show can be marked watched or unwatched as a whole",
  page.includes("Mark show watched") && page.includes("Mark show unwatched"),
  "Item.tsx",
)
/* The season's fact links belong in its head, with every other title's: the head is the page's
   own controls and the episode row follows them. They used to be drawn under the row, between it
   and the cast - which is what put a genre label where the remote expected the cast, and put a
   label between the cast and the row on the way back up. The head is the only place they are
   drawn, so no page can end up with them twice. */
check(
  "the season's own fact links are drawn in its head",
  page.includes("<FactLinks item={item} />") && !page.includes("!seasonPage && <FactLinks"),
  "Item.tsx",
)
check("and never again under its episode row", !page.includes("<FactLinks item={season} />"), "Item.tsx")
check(
  "Favorite is offered by the two pages that are a title in their own right",
  page.includes("{canFavorite(item) && favoriteAction}"),
  "Item.tsx",
)
check("and a person's page no longer carries it", !page.includes("person-actions"), "Item.tsx")

/* The wiring the checks above rest on, read from the page as it is written. A season's episode row
   has to hand each card the destination built above, and nothing else may put an episode's own page
   back in the middle of playing from that row. The navigation the change must not disturb is
   checked beside it: a season card still opens that season's own page, and a title's own Play still
   goes through the player. */
check(
  "a card in the season's episode row plays the episode the remote was on",
  page.includes("to={episodePlayHref(episode)}"),
  "Item.tsx",
)
check(
  "and the row no longer opens an episode's own page as a step in playing",
  !page.includes("to={`/item/${episode.Id}`}"),
  "Item.tsx",
)
check(
  "the card's seat is the episode itself, so Back finds it again once it has become a resume",
  page.includes("data-nav-key={`episode:${episode.Id}`}"),
  "Item.tsx",
)
check("a season card still opens that season's own page", page.includes("to={`/item/${season.Id}`}"), "Item.tsx")
check(
  "an episode address is replaced by its season browse",
  page.includes("seasonBrowseHref(item)") && page.includes('label="Opening season"'),
  "Item.tsx",
)
check("cards across the app use the shared episode destination", page.includes("itemCardHref(entry)"), "Item.tsx")
check("and a title's own Play still goes through the player", /to=\{`\/play\/\$\{item\.Id\}/.test(page), "Item.tsx")

/* The page's banner, read from the page's own source and the stylesheet it is drawn with. The
   hierarchy is the one thing a viewer sees before pressing anything: the cinematic banner across
   the top - the series' backdrop with the season's poster in it, the show's logo level with the
   poster's own top edge, the season line, the show's facts, the episode the remote is on described
   under that logo, and the show's genre links - then the season selector on its own row, then the row
   of stills, and then the one band under the row that settles the episode it chose.
   One information area carries one subject: the banner describes the episode the row is on and
   changes with it as the remote moves, the show's own description belongs to the show's own page,
   and nothing under the row repeats the episode. A block under the row describing the episode again,
   or the show's synopsis drawn in this banner, is the defect this check exists to stop coming back. */
const css = readFileSync("src/styles.css", "utf8")
/** The same stylesheet with its line breaks flattened, so a rule reads here as the one line it is. */
const flat = css.replace(/\s+/g, " ")
check(
  "a page that browses a season draws a cinematic banner over its episode row",
  page.includes("function BrowseHero") && page.includes('className="hero stage-copy browse-hero"'),
  "Item.tsx",
)
check(
  "and the banner is drawn inside the block that holds the row, over everything the page draws under it",
  /<section className="episode-block">\s*<EpisodeList/.test(page) && /episode-block">\s*<EpisodeList[\s\S]*?<BrowseHero/.test(page),
  "Item.tsx",
)
check(
  "the banner is the app's own hero composition, so its title, facts and synopsis are the sizes they are everywhere else",
  page.includes('<div className="hero-copy">') &&
    page.includes('<div className="hero-title">') &&
    page.includes("<HeroFacts item={subject} />") &&
    page.includes("<Synopsis text={description}"),
  "Item.tsx",
)
check(
  "the banner names the show - its logo, its chosen facts and the genres in them - and describes the episode the page hands in",
  page.includes("const subject = series || season || item") &&
    page.includes("const described = episode || (season ? null : subject)") &&
    page.includes("<HeroFacts item={subject} />") &&
    sourceOf("BrowseHero", "EpisodeWatched").includes("<Synopsis text={description}"),
  "Item.tsx",
)
check(
  "and on a page that browses a season it never draws the show's own synopsis, which belongs to the show's page",
  page.includes("const described = episode || (season ? null : subject)") &&
    sourceOf("BrowseHero", "EpisodeWatched").includes("{episode ? (") &&
    !sourceOf("BrowseHero", "EpisodeWatched").includes("subject.Overview"),
  "Item.tsx",
)
/* The banner on a page that browses a season names the show and says which season is on screen: the
   season's own poster stands in the banner beside the copy, and the copy carries the season line, the
   show's logo, the show's facts, the episode the remote is on and the show's own fact links. The
   poster is this page's *featured* artwork, so it is the box a film's own page draws its poster in -
   the app's shared `.poster-lg`, 320 of the app's own units in the app's 2:3 shape - and it begins on
   the page's content boundary. The banner is as tall as that artwork, exactly as a film's head is as
   tall as its poster, and the season selector and the row of stills follow it. */
/** The season's own poster in the banner: the function drawn just before the show's own page. */
const seasonPoster = sourceOf("SeasonPoster", "SeriesBody")
check(
  "the banner carries the season's own poster, from the season's record or from the show's",
  page.includes("poster={<SeasonPoster season={browsed} series={series} />}") &&
    page.includes("function SeasonPoster(") &&
    page.includes('className="season-poster poster-lg"') &&
    seasonPoster.includes("seasonArtSrc(season, series, FEATURED_ART_WIDTH)") &&
    seasonPoster.includes("fallback={series ? primarySrc(series, FEATURED_ART_WIDTH) : null}"),
  "Item.tsx",
)
check(
  "and the featured artwork is the box the film's own page draws its poster in, beginning on the page's content boundary",
  page.includes('className="season-poster poster-lg"') &&
    /\.poster-lg\s*\{\s*width:\s*320px/.test(css) &&
    /\.card-art,\s*\.poster-lg,\s*\.episode-art,\s*\.photo-frame,\s*\.still-lg\s*\{[^}]*border-radius:\s*14px[^}]*aspect-ratio:\s*2 \/ 3/.test(css) &&
    /\.season-poster\s*\{[^}]*margin:\s*0 0 16px var\(--strip-pad\)/.test(css) &&
    !/\.season-poster\s*\{[^}]*width:/.test(css),
  "Item.tsx and styles.css",
)
/* The episode the remote is on is settled in the band under the block that describes it: the row is
   what chooses the episode, the block under it is what the viewer is reading, and the band under
   both is where the episode is marked - on the one row with the title's own actions, so the two
   watched controls a season page carries stand together. */
check(
  "the episode's watched action stands in the one band under the episode's details, named for the episode it settles",
  /<div className="actions episode-actions">\s*<EpisodeWatched/.test(page) &&
    page.includes("Mark Watched") &&
    page.includes("Mark Unwatched"),
  "Item.tsx",
)
check(
  "and the title's own actions follow it on that same row, so an episode and a season are settled in one place",
  /\{actions\}\s*<\/div>/.test(page) && !page.includes("episode-spot-actions"),
  "Item.tsx",
)
check(
  "and the episode's own information carries no action and no Play of its own: OK on a still is what plays the episode",
  !sourceOf("BrowseHero", "EpisodeWatched").includes('className="actions') &&
    !sourceOf("BrowseHero", "EpisodeWatched").includes("/play/"),
  "Item.tsx",
)
check(
  "the show is the title the banner names, from the show's own record or from the season's",
  page.includes('{series ? <TitleLogo key={series.Id} item={series} /> : <h1>{season?.SeriesName || item.Name || "Untitled"}</h1>}'),
  "Item.tsx",
)
check(
  "the line beside it states the season the row is browsing, and how much of it is watched",
  page.includes("seasonLineText(season, progress)"),
  "Item.tsx",
)
/* The show's logo is the banner's first line on the page that browses a season, so its top is level
   with the top edge of the season poster beside it, and the line that says which season the row below
   belongs to follows it. Every other page keeps that line above the title, where it has always been. */
check(
  "the show's logo is the banner's first line on the season's page, with the season line under it",
  page.includes("{!episode && seasonLine}") &&
    page.includes("{episode && seasonLine}") &&
    page.indexOf("{!episode && seasonLine}") < page.indexOf('<div className="hero-title">') &&
    page.indexOf('<div className="hero-title">') < page.indexOf("{episode && seasonLine}") &&
    page.indexOf("{episode && seasonLine}") < page.indexOf('<div className="hero-episode-info">'),
  "Item.tsx",
)
check(
  "and the season's page stands its copy on the poster's own top edge, so the two begin on one line",
  /\.episode-block \.browse-hero\s*\{\s*align-items:\s*flex-start;\s*\}/.test(css) &&
    /\.episode-block \.browse-hero \.hero-copy\s*\{[^}]*height:\s*auto[^}]*justify-content:\s*flex-start[^}]*padding:\s*0 var\(--strip-pad\) 16px/.test(
      css,
    ) &&
    /\.episode-block \.browse-hero \.hero-title\s*\{\s*justify-content:\s*flex-start;\s*\}/.test(css),
  "styles.css",
)
check(
  "the episode the remote is on is described in the banner, under the show's logo, with its own title, its number, its facts and its synopsis",
  page.includes("episode={spot}") &&
    page.includes("upNext={spot.Id === nextId}") &&
    page.includes('<div className="hero-episode-info">') &&
    page.includes('<p className="hero-episode">') &&
    page.includes("<MetaLine item={episode} lead={episodeCode(episode)} />") &&
    page.includes("{synopsisBlock}"),
  "Item.tsx",
)
check(
  "and its description uses the shared three-line Synopsis preview",
  page.includes("const description = described?.Overview || \"\"") &&
    page.includes("<Synopsis text={description}") &&
    sourceOf("BrowseHero", "EpisodeWatched").includes("Synopsis"),
  "Item.tsx",
)
check(
  "the episode's information sits in the copy beside the poster rather than on a block under the row",
  /\.hero-episode-info\s*\{\s*display:\s*grid;\s*gap:\s*6px;\s*\}/.test(css) && !page.includes("EpisodeSpot") && !css.includes(".episode-spot"),
  "Item.tsx and styles.css",
)
check(
  "and its name is the hero's own episode line, one line tall like the episode names Home's hero draws",
  page.includes('<p className="hero-episode">') &&
    /\.hero\.stage-copy \.hero-episode\s*\{[^}]*min-height:\s*1\.45em/.test(css) &&
    /\.browse-hero \.hero-title\s*\{\s*height:\s*72px/.test(css),
  "Item.tsx and styles.css",
)
check(
  "and an episode's own line belongs to the banner a season is browsed from and to the page about that episode, and to nothing else",
  page.includes("{episode && (") &&
    sourceOf("BrowseHero", "EpisodeWatched").includes("hero-episode") &&
    page.includes('<p className="hero-episode">'),
  "Item.tsx",
)
check(
  "and the streams are asked for with the season's episodes rather than per episode",
  /Fields: "[^"]*MediaStreams/.test(readFileSync("src/lib/api.ts", "utf8")),
  "api.ts",
)
check(
  "and the episode's number leads its facts line, so the line reads S2:E1 · its date, runtime and rating",
  page.includes("<MetaLine item={episode} lead={episodeCode(episode)} />") &&
    /lead\?: string[\s\S]{0,600}?fields\.unshift\(lead\)/.test(readFileSync("src/components/Meta.tsx", "utf8")),
  "Item.tsx and Meta.tsx",
)
check(
  "moving along the row changes the episode the banner describes rather than taking it away",
  page.includes("onPoint={() => setSpotId(episode.Id)}") &&
    page.includes("episode={spot}") &&
    page.includes("episodes.find((episode) => episode.Id === spotId)"),
  "Item.tsx",
)
/* Focus alone never plays anything: a still's own focus handler reports which episode it is, and the
   only thing that follows the player's route is the card the viewer pressed OK on. */
check(
  "and a focused still only says which episode it is: nothing plays until OK is pressed on one",
  page.includes("onFocus={() => onPoint?.()}") &&
    !page.includes("onFocus={() => navigate") &&
    page.includes("to={episodePlayHref(episode)}"),
  "Item.tsx",
)
/* A season change re-reads the season's own episodes, and the episode the banner describes is chosen
   from that list: the spot is cleared when the list belongs to another season, and the list is only
   handed to the row once it is the one being browsed - so the banner can never describe an episode of
   the season the viewer has left. */
check(
  "and changing season re-reads the episodes and picks the new season's focused episode",
  page.includes('setSpotId("")') &&
    page.includes("episode.Id === spotId") &&
    page.includes("episode.Id === anchorId"),
  "Item.tsx",
)
check(
  "and the banner is drawn before the season's episodes - or its seasons - have arrived",
  (page.match(/<BrowseHero item=\{item\} series=\{series\} season=\{season\} progress=\{progress\} poster=\{poster\} \/>/g) || []).length >= 2 &&
    // The show's own banner is the page's head and is drawn by the page itself, with the show and
    // with no season chosen. It now carries the show's poster as well, so the match allows the
    // props' own formatting rather than one written-out line of JSX.
    /<BrowseHero[\s\S]{0,400}?item=\{series\}[\s\S]{0,400}?season=\{null\}[\s\S]{0,400}?\/>/.test(page),
  "Item.tsx",
)
/* The backdrop behind the banner is the series' own, pinned by the page from the item it is about:
   nothing on this page paints an episode's still, or a second smaller copy of the artwork, so the
   picture behind the copy can never become a thumbnail of whichever still the remote is on. */
check(
  "the page never swaps the stage to an episode's own still",
  !page.includes("useEpisodeStage") && !css.includes("look.stills") && !page.includes('data-stage=""'),
  "Item.tsx and styles.css",
)
check(
  "the banner takes the shared hero's own share of the television, stepped down for the season selector",
  /\.browse-hero\.stage-copy\s*\{[^}]*height:\s*auto[^}]*min-height:\s*calc\(var\(--app-height[^}]*0\.40\)/.test(css),
  "styles.css",
)
check(
  "and takes the shared hero's own share of the television as a floor, not a lid: the copy it carries - title, facts, season tabs, description - is what sets its height",
  /\.browse-hero\.stage-copy\s*\{[^}]*height:\s*auto[^}]*min-height:\s*calc\(var\(--app-height[^}]*0\.40\)/.test(css),
  "styles.css",
)
/* The show's page and the season's page, told apart by what each one draws. The show's page is the
   overview: its own banner, its own actions, and the seasons as posters. The season's page is the
   browser: the banner, the season selector on its own row, the row of stills, the episode described
   under the row, and the one band that settles it. The season selector on the browser is not a
   substitute for the posters on the overview - the viewer picks a season by recognising its picture
   there, and moves between seasons by pressing a tab here - and neither screen draws the other's
   browse surface. Each function's own source is read out of the page so a check can say what that
   screen draws, rather than what the file contains somewhere. */
function sourceOf(name: string, until: string) {
  const from = page.indexOf(`function ${name}(`)
  if (from < 0) return ""
  const to = page.indexOf(`function ${until}(`, from)
  return page.slice(from, to < 0 ? undefined : to)
}
const seriesScreen = sourceOf("SeriesBody", "EpisodeList")
const seasonScreen = sourceOf("SeasonBody", "SeriesBody")
const episodeRow = sourceOf("EpisodeList", "BrowseHero")
const seasonCard = sourceOf("SeasonCard", "SeriesBody")
check(
  "the show's page draws the seasons as posters, with the season's own artwork",
  seriesScreen.includes("<SeasonCard") &&
    seasonCard.includes('className={current ? "card poster season-card on" : "card poster season-card"}') &&
    seasonCard.includes("<MediaImage src={seasonArtSrc(season, series, width)}") &&
    seasonCard.includes('<span className="card-art">'),
  "Item.tsx",
)
check(
  "and a season the server has no poster for borrows the show's own rather than a bare tile",
  seasonCard.includes("seasonArtSrc(season, series, width)") && seasonCard.includes("fallback={primarySrc(series, width)}"),
  "Item.tsx",
)
check("the show's page is labelled with how many seasons it holds", seriesScreen.includes("{`Seasons (${seasons.length})`}"), "Item.tsx")
check(
  "and it draws no episode row of its own: browsing a season is the season's own page",
  seriesScreen.length > 0 && !seriesScreen.includes("EpisodeList") && seriesScreen.includes("<SeasonCard"),
  "Item.tsx",
)
check(
  "the season's page draws the season tabs on their own row under the banner",
  seasonScreen.includes("tabs={seasons && seasons.length > 1 ? <SeasonTabs") &&
    episodeRow.includes("{tabs}") &&
    /<BrowseHero[\s\S]*?\{tabs\}[\s\S]*?className="scroller episode-scroller"/.test(episodeRow),
  "Item.tsx",
)
check(
  "and its own banner, selector, row and band are the episode row's, not a second composition",
  episodeRow.includes("poster={poster}") &&
    /episode=\{spot\}/.test(episodeRow) &&
    episodeRow.includes('<div className="scroller episode-scroller">') &&
    episodeRow.includes('<div className="actions episode-actions">'),
  "Item.tsx",
)
check(
  "a season poster opens that season's own page",
  seasonCard.includes("to={`/item/${season.Id}`}"),
  "Item.tsx",
)
check(
  "and opening one notes the season as the viewer's place in the show",
  seasonCard.includes("onClick={() => rememberSeason(series.Id, season.Id)}"),
  "Item.tsx",
)
check(
  "a season tab replaces the page it is on, so Back leaves for the show in one press",
  /<Link\s+key=\{season\.Id\}\s+replace/.test(seasonScreen),
  "Item.tsx",
)
check(
  "the season being browsed is the one in the address, and a season that has not arrived yet is not shown",
  page.includes('const { id: routeSeasonId = "" } = useParams()') &&
    page.includes("const pending = Boolean(routeSeasonId) && routeSeasonId !== season.Id") &&
    page.includes("const browsed = wanted || (pending ? null : season)"),
  "Item.tsx",
)
check(
  "and the row never shows one season's episodes under another season's banner",
  page.includes("const episodes = listed && listed.key === listKey ? listed.items : null"),
  "Item.tsx",
)
check(
  "the season posters keep the app's progress bar and mark the season the viewer is in",
  /\.season-card \.season-bar\s*\{/.test(css) && /\.season-card\.on \.card-art::after\s*\{[^}]*background:\s*var\(--accent\)/.test(css),
  "styles.css",
)
check(
  "the season selector is a scrolled strip, not a snap container the engine cannot satisfy",
  /\.detail-body \.season-tabs\s*\{[^}]*scroll-snap-type:\s*none/.test(css),
  "styles.css",
)
/* The selector is a line of text, not a row of pills: the tab carries no border, no fill and no
   radius of its own, so the only mark on the line is the rule under the season being browsed. */
check(
  "the season selector is a line of text tabs rather than a row of filled pills",
  /\.season-tab\s*\{[^}]*border:\s*0/.test(css) &&
    /\.season-tab\s*\{[^}]*background:\s*none/.test(css) &&
    !/\.season-tab\s*\{[^}]*border-radius:\s*999px/.test(css) &&
    !/\.season-tab\s*\{[^}]*border:\s*1px solid/.test(css),
  "styles.css",
)
/* Two states, two selectors: the season being browsed is the `on` state, which the page sets from
   the season in the address, and where the remote is is the focus ring. Neither is drawn by the
   other, and the selected tab is never a filled pill as well as an underlined one. */
check(
  "the season being browsed is marked by the app's violet underline and by nothing else",
  /\.season-tab\.on\s*\{\s*color:\s*#f4f7ff;\s*\}/.test(css) &&
    !/\.season-tab\.on\s*\{[^}]*background/.test(css) &&
    !/\.season-tab\.on\s*\{[^}]*border-color/.test(css) &&
    /\.season-tab\.on::after\s*\{[^}]*background:\s*var\(--accent\)/.test(css),
  "styles.css",
)
check(
  "and the remote's own position is one restrained violet ring, drawn by focus alone",
  /\.season-tab:focus,[\s\S]{0,160}?outline:\s*2px solid var\(--focus\)/.test(css) &&
    !/\.season-tab:focus,[\s\S]{0,160}?box-shadow/.test(css) &&
    !/\.season-tab\.on[^{]*\{[^}]*outline/.test(css),
  "styles.css",
)
/* The palette's interactive accent is MIRU blue, so the browsed season is marked in it and nothing
   draws a second colour of its own. This assertion used to name the violet the tabs were drawn in
   before the palette was consolidated; it now names the approved blue they are drawn in. */
check(
  "and the browsed season is marked in the app's blue accent, not a second colour of its own",
  /--accent:\s*var\(--brand-blue\)/.test(css) &&
    !/\.season-tab[^{]*\{[^}]*var\(--accent-2\)/.test(css) &&
    /\.season-tab\.on::after\s*\{[^}]*background:\s*var\(--accent\)/.test(css),
  "styles.css",
)
check(
  "a season changes only when its tab is pressed, never when the remote merely rests on it",
  /active=\{browsed\.Id\}/.test(seasonScreen) &&
    !/onFocus=\{\(\) => rememberSeason/.test(seasonScreen) &&
    !/onMouseEnter=\{\(\) => rememberSeason/.test(seasonScreen),
  "Item.tsx",
)
check(
  "the tabs sit on their own row under the banner, above the row it browses",
  /<BrowseHero[\s\S]*?\{tabs\}[\s\S]*?className="scroller episode-scroller"/.test(page),
  "Item.tsx",
)
check(
  "and the episode in the banner states its own rhythm: its own lines stay one group, and its description stands clear of them",
  /\.hero-episode-info\s*\{\s*display:\s*grid;\s*gap:\s*6px;\s*\}/.test(css) &&
    /\.browse-hero \.overview\s*\{\s*margin-top:\s*3px;\s*\}/.test(css),
  "styles.css",
)
check(
  "and the tabs begin on the page's own content edge, with room for their ring",
  /\.detail-body \.season-tabs\s*\{[^}]*padding:\s*6px var\(--strip-pad\)/.test(css) &&
    /\.season-tab\s*\{[^}]*padding:\s*4px 0 10px/.test(css),
  "styles.css",
)
/* The one band under the row: the buttons are the app's own `.btn`, so they are all one height, and
   the band states its own gap rather than letting each control carry one. */
check(
  "the one band under the row that chose the episode is a row of the app's own buttons, at one height and one gap",
  /\.episode-actions\s*\{[^}]*margin-top:\s*14px[^}]*padding-inline:\s*var\(--strip-pad\)[^}]*align-items:\s*center[^}]*gap:\s*10px/.test(css) &&
    !/\.episode-spot-actions/.test(css),
  "styles.css",
)
/* The banner draws no layer of its own: the shared stage behind it is what keeps the copy legible,
   and a block's own gradient here put a dark rectangle over the show's artwork. */
check(
  "the banner draws no dark layer of its own over the artwork",
  !/\.browse-hero\.stage-copy::before\s*\{[^}]*display:\s*block/.test(css) && /\.hero\.stage-copy::before, \.detail-hero\.stage-copy::before\s*\{\s*display:\s*none/.test(css),
  "styles.css",
)
check(
  "an episode's own focus ring is the app's white ring too, on the row the remote walks",
  /\.episode:focus \.episode-art,[\s\S]{0,140}?outline:\s*2px solid var\(--focus\)/.test(css),
  "styles.css",
)
check(
  "and the show's banner steps down to pay for the season posters on the show's page",
  /\.series-head \.browse-hero\.stage-copy\s*\{[^}]*min-height:\s*calc\(var\(--app-height[^}]*0\.34\)/.test(css),
  "styles.css",
)
/* The picture behind a season page is the show's own. A season has no backdrop of its own on most
   servers, so the page rests on the item it is about - the season - and the season's own record
   carries the show's backdrop; the logo comes from the show the page reads. Both are what keeps the
   show's identity on screen while its episodes are browsed. */
check(
  "a season page rests on the show's own backdrop, borrowed from the season's parent",
  page.includes("usePinnedArt(") &&
    /ITEM_FIELDS = \[[\s\S]*?"ParentBackdropItemId"[\s\S]*?"ParentBackdropImageTags"/.test(readFileSync("src/lib/api.ts", "utf8")) &&
    /function backdropUrl\(item: Item, maxWidth: number\) \{\s*return ownBackdropUrl\(item, maxWidth\) \|\| parentBackdropUrl\(item, maxWidth\)/.test(
      readFileSync("src/lib/images.ts", "utf8"),
    ),
  "Item.tsx, api.ts and images.ts",
)
check(
  "the stills keep the size and shape the row is designed at",
  /\.episode-block \.episode-scroller\s*\{[^}]*width:\s*100%/.test(css) && /\.episode\s*\{[^}]*width:\s*360px/.test(css),
  "styles.css",
)

/* --------------------------------------------------------------------------- the show's own facts,
   its seasons at the app's poster size, and the description it holds

   Three things the show's page says about the show. The network it aired on is a fact about the show
   - the channel, not a door - so it is stated in the metadata line under the title with the run of
   years, the status and the rating (`metaFields`), and the page draws no separate row for it; a
   film's studio is untouched, because a film's studio is a door to browse the library by.    The seasons
   are posters drawn at a size of their own, two thirds of the show's own poster, so the show on
   the page reads as the main artwork and the seasons under it as parts of it: the row keeps the
   app's `size-*` class for the shared strip and padding rules, but the card width it states is the
   page's own hierarchy rather than the viewer's global Poster size.
   And the show's description is read in full where it stands, exactly as the season's page reads the
   episode the remote is on: there is no truncated preview and no control under it that opens the
   rest, in an overlay or anywhere else - there is no rest to open.

   Everything here is read from the page and the stylesheet it is drawn with; what the line actually
   states is `tools/metaCheck.ts`'s to check, against the real `metaFields`. */
const format = readFileSync("src/lib/format.ts", "utf8")
const banner = sourceOf("BrowseHero", "EpisodeWatched")

/* The line states at most two of the companies behind a show, and never its production status: a
   viewer deciding what to watch does not need a credits roll, and the rest of it - every company,
   the status, the original date - is in the Details drawer. */
check(
  "a show's line states at most two networks and never its production status",
  format.includes("for (const network of networkNames(item).slice(0, 2)) bits.push(network)") &&
    !format.includes("bits.push(item.Status)") &&
    /export function networkNames\(item: Item\): string\[\] \{\s*if \(item\.Type !== "Series"\) return \[\]\s*return studioLinks\(item\)\.map\(\(studio\) => studio\.name\)\s*\}/.test(
      format,
    ),
  "format.ts",
)
check(
  "and the show's page never draws that network a second time as a row of its own",
  page.includes('const studios = item.Type === "Series" ? [] : studioLinks(item)'),
  "Item.tsx",
)
check(
  "while every other title keeps its studios, which are doors to browse the library by, drawn as the quieter group of chips under the genres",
  page.includes('<p className="meta-links studio-pills scroller">') && page.includes("studioName="),
  "Item.tsx",
)
check(
  "a title's own description uses the shared Synopsis preview and overlay",
  page.includes("<Synopsis text={item.Overview}") && readFileSync("src/components/Synopsis.tsx", "utf8").includes("description-pop"),
  "Item.tsx and Synopsis.tsx",
)
/* A studio is the same door a genre is, one size down and a step back in colour: the genres keep the
   app's primary chip and the accent's cyan outline, while the studios take the app's own muted colour
   and a smaller box, so the page reads genre first and studio second. The ring a press draws is the
   same on both, because the hierarchy is in the chip rather than in what a press does. */
check(
  "a studio chip is the quieter, smaller group under the genres, in the app's muted colour rather than the accent",
  /\.meta-links\.studio-pills a,\s*\.meta-links\.studio-pills span\s*\{[^}]*min-height:\s*26px[^}]*color:\s*var\(--muted\)[^}]*font-size:\s*12\.5px/.test(
    css,
  ) &&
    /\.meta-links\.genre-pills a\s*\{[^}]*min-height:\s*32px[^}]*font-size:\s*14px/.test(css) &&
    /\.meta-links\.studio-pills a:focus,[\s\S]{0,200}?outline:\s*2px solid var\(--focus\)/.test(css) &&
    !/\.meta-links\.studio-pills[^{]*\{[^}]*var\(--accent\)/.test(css),
  "styles.css",
)
/* The studios are one line rather than a block, so a film with many of them keeps the hero's own
   height. The row is the app's own strip - the same `.scroller` a poster row is - so a row longer
   than the copy scrolls sideways, by the remote's own press and through the same engine, rather than
   wrapping onto a second line. Nothing in it shrinks: a long studio name keeps its own width and the
   row scrolls instead, which is what keeps the name at the size this group is set in. */
check(
  "the studio chips are one line that scrolls sideways rather than a block that wraps",
  page.includes('<p className="meta-links studio-pills scroller">') &&
    /\.meta-links\.studio-pills\.scroller\s*\{[^}]*flex-wrap:\s*nowrap/.test(css) &&
    /\.meta-links\.studio-pills\.scroller\s*\{[^}]*padding:\s*7px 0/.test(css) &&
    /\.meta-links\.studio-pills\.scroller a,\s*\.meta-links\.studio-pills\.scroller span\s*\{\s*flex:\s*0 0 auto;\s*\}/.test(css) &&
    /\.scroller\s*\{[^}]*overflow-x:\s*auto/.test(css),
  "Item.tsx and styles.css",
)
/* The colour hierarchy of the two groups. A genre chip is the app's primary chip: the dark
   translucent fill and the accent's cyan outline, and never the gradient - the gradient is the
   primary action's own, which is where a viewer expects the app's colour to be loudest. The studios
   take the app's muted colour and no gradient either. */
check(
  "a genre chip keeps the dark translucent fill and the brand-blue outline, and is never the gradient",
  /\.meta-links\.genre-pills a\s*\{[^}]*border:\s*1px solid rgba\(var\(--brand-blue-rgb\), 0\.42\)[^}]*background:\s*rgba\(0, 0, 0, 0\.34\)/.test(
    css,
  ) &&
    !/\.meta-links\.genre-pills[^{]*\{[^}]*gradient/.test(css) &&
    !/\.meta-links\.genre-pills[^{]*\{[^}]*var\(--neon\)/.test(css) &&
    /\.btn-primary\s*\{[^}]*background:\s*var\(--neon\)/.test(css),
  "styles.css",
)
/* The head ends with the title's action band, and the page's first row follows it: the band and the
   heading under it stand the page's own step apart, so a film's CAST carousel reads as the next
   thing on the page rather than as part of the band. */
check(
  "the action band and the first row of a film's page stand the page's own step apart",
  /\.detail-hero\.stage-copy \+ \.row\s*\{\s*margin-top:\s*22px;\s*\}/.test(css),
  "styles.css",
)
check(
  "a film's action band under the portrait takes the page's content boundary",
  /\.detail-actions\s*\{[^}]*padding-inline:\s*var\(--strip-pad\)/.test(css),
  "styles.css",
)

check(
  "the seasons are drawn as a strip of the app's own cards, at a size of their own under the show's poster",
  seriesScreen.includes("className={`scroller season-scroller size-${prefs.posterSize}`}") &&
    seriesScreen.includes("const { prefs } = usePrefs()") &&
    /\.season-block \.season-scroller\s*\{[^}]*--poster-w:\s*clamp\(/.test(css),
  "Item.tsx and styles.css",
)
check(
  "and a season's artwork is asked for at the size its card is drawn at",
  seasonCard.includes("const width = SEASON_ART_WIDTH") &&
    seasonCard.includes("seasonArtSrc(season, series, width)") &&
    seasonCard.includes("primarySrc(series, width)") &&
    !seasonCard.includes('artWidth("poster", prefs.posterSize)'),
  "Item.tsx",
)
check(
  "and the season's poster in the banner is the film's page's featured artwork, not a card's size",
  seasonPoster.includes("seasonArtSrc(season, series, FEATURED_ART_WIDTH)") &&
    !seasonPoster.includes('artWidth("poster", prefs.posterSize)') &&
    !seasonPoster.includes("usePrefs()") &&
    readFileSync("src/lib/images.ts", "utf8").includes("export const FEATURED_ART_WIDTH = 900") &&
    page.includes("const poster = primarySrc(item, FEATURED_ART_WIDTH)"),
  "Item.tsx and images.ts",
)
check(
  "the season posters take a size of their own - two thirds of the show's poster - rather than the global poster size",
  /\.season-block \.season-scroller\s*\{[^}]*--poster-w:\s*clamp\(150px,\s*11\.5vw,\s*200px\)/.test(css) &&
    /\.season-block \.season-scroller \.card,\s*\.season-block \.season-scroller \.card\.wide\s*\{\s*width:\s*var\(--poster-w\);\s*\}/.test(css) &&
    /\.series-poster\s*\{[^}]*width:\s*clamp\(240px,\s*17\.4vw,\s*300px\)/.test(css),
  "styles.css",
)
same("and Medium is what the app opens on, for the artwork as for the row", artWidth("poster"), artWidth("poster", "medium"))
check(
  "with Small below it and Large above, so a change of size is one the viewer can see",
  artWidth("poster", "small") < artWidth("poster", "medium") && artWidth("poster", "medium") < artWidth("poster", "large"),
  "images.ts",
)
check(
  "and a bigger or smaller season poster is still the app's own 2:3 poster",
  /\.card-art,\s*\.poster-lg,\s*\.episode-art,\s*\.photo-frame,\s*\.still-lg\s*\{[^}]*aspect-ratio:\s*2 \/ 3/.test(css) &&
    /\.card-art img,\s*\.card-art \.ph,[^}]*object-fit:\s*cover/.test(css),
  "styles.css",
)
check(
  "and the card keeps its own name, its watched count and its progress at every size",
  seasonCard.includes('className="card-sub"') &&
    seasonCard.includes("seasonSubtitle(count, progress)") &&
    seasonCard.includes('className="season-bar"'),
  "Item.tsx",
)
check(
  "and the seasons strip takes a tighter top padding than the shared strip, so the posters clear the fold under the banner",
  /\.season-block \.season-scroller\s*\{[^}]*align-items:\s*start[^}]*padding:\s*8px var\(--strip-pad\) 24px/.test(css),
  "styles.css",
)

check(
  "the description and the genre chips under it are set apart rather than a line apart",
  /\.browse-hero \.hero-synopsis\s*\{[^}]*margin-bottom:\s*9px/.test(css) && /\.browse-hero \.overview\s*\{\s*margin-top:\s*3px;\s*\}/.test(css),
  "styles.css",
)
check(
  "the show's own synopsis is read in full on the show's page, so no sentence ends in an ellipsis",
  banner.includes("<Synopsis text={description}") &&
    /\.series-head \.browse-hero \.overview\s*\{[^}]*-webkit-line-clamp:\s*none[^}]*overflow:\s*visible/.test(css),
  "Item.tsx and styles.css",
)
check(
  "and the shared preview and its overlay are still what every other page draws",
  readFileSync("src/components/Synopsis.tsx", "utf8").includes("description-pop") &&
    !banner.includes("more-link") &&
    !css.includes(".hero-more"),
  "Synopsis.tsx",
)

/* The season page stands on the show's backdrop. A season holds no wide artwork of its own, so the
   page that pinned the season was pinned to nothing and opened on a bare black screen: the artwork
   is the show's, and the page hands the rail to it the way the cinematic screens do. */
check(
  "a season's page stands on the show's own backdrop, not on the season's absent one",
  page.includes("usePinnedArt(series || (seasons ? browsed : null), true)") &&
    /usePinnedArt\(personPage \|\| status !== "ready" \|\| item\?\.Type === "Season" \? null : stageItem/.test(page),
  "Item.tsx",
)
check(
  "and the picture is the top of the page: the rail leaves the flow there as it does on the five cinematic screens",
  page.includes('item?.Type === "Season" ? "season-page" : ""') &&
    page.includes('useStageFullBleed(item?.Type === "Season")') &&
    // A show's own page keeps the rail in its row - only one of the two is handed the rail.
    !/useStageFullBleed\([^)]*Series/.test(page) &&
    /\.shell\.full-bleed > \.main > \.season-page \{[\s\S]{0,400}?padding-top: calc\(var\(--rail-h, 72px\) \+ 32px\);/.test(css),
  "Item.tsx and styles.css",
)

console.log(failures === 0 ? "\nAll season checks passed." : `\n${failures} check(s) failed.`)
if (failures > 0) throw new Error(`${failures} check(s) failed`)
