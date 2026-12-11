/**
 * A focused check of Continue watching's artwork: which title owns the picture, and in what
 * order its pictures are tried.
 *
 * The chain is a pure decision (`resumeArtPlan`), so it is read here against the real module
 * rather than a copy. The stylesheet half guards the declarations the card needs - the 3dp brand
 * bar and the 2dp blue focus stroke - because a rendered television frame is not available in
 * this process.
 *
 * Run it with `npm run continuecheck`.
 */
import { readFileSync } from "node:fs"
import { continueShelf } from "../src/lib/continueShelf"
import { resumeCardDetail, upNextCardDetail } from "../src/lib/format"
import { mergeHomeRows } from "../src/lib/homeLayout"
import { resumeArtPlan } from "../src/lib/images"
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

function kinds(plan: ReturnType<typeof resumeArtPlan>) {
  return plan.sources.map((source) => source.kind).join(",")
}

function owners(plan: ReturnType<typeof resumeArtPlan>) {
  return [...new Set(plan.sources.map((source) => source.itemId))].join(",")
}

const SERIES = "series-1"
const EPISODE = "episode-1"

const fullSeries: Item = {
  Id: SERIES,
  Name: "Roswell",
  Type: "Series",
  ImageTags: { Primary: "poster-tag", Thumb: "thumb-tag", Logo: "logo-tag" },
  BackdropImageTags: ["backdrop-tag"],
}

const fullEpisode: Item = {
  Id: EPISODE,
  Name: "Baby, It's You",
  Type: "Episode",
  SeriesId: SERIES,
  SeriesName: "Roswell",
  SeriesPrimaryImageTag: "poster-tag",
  ParentBackdropItemId: SERIES,
  ParentBackdropImageTags: ["backdrop-tag"],
  ImageTags: { Primary: "episode-still", Thumb: "episode-still" },
  BackdropImageTags: ["episode-still"],
}

const full = resumeArtPlan(fullEpisode, fullSeries)
same("a series with all three pictures offers its title card first", kinds(full), "thumb,backdrop,poster")
same("and every picture belongs to the series, not the episode", owners(full), SERIES)
same(
  "and the first picture is the series thumb",
  full.sources[0],
  { kind: "thumb", itemId: SERIES, imageType: "Thumb", tag: "thumb-tag" },
)
same("and the wordmark is the series logo", full.logo, { itemId: SERIES, tag: "logo-tag" })
check(
  "no episode image can enter the chain",
  full.sources.every((source) => source.itemId !== EPISODE && source.tag !== "episode-still"),
)

const noThumb = resumeArtPlan(fullEpisode, { ...fullSeries, ImageTags: { Primary: "poster-tag", Logo: "logo-tag" } })
same("a series without a title card falls to its backdrop", kinds(noThumb), "backdrop,poster")
check("and keeps its wordmark for that backdrop", noThumb.logo?.itemId === SERIES)

const posterOnly = resumeArtPlan(
  { ...fullEpisode, ParentBackdropImageTags: [] },
  { ...fullSeries, ImageTags: { Primary: "poster-tag", Logo: "logo-tag" }, BackdropImageTags: [] },
)
same("a series with only a poster falls to the poster", kinds(posterOnly), "poster")

const parentFields = resumeArtPlan(
  {
    ...fullEpisode,
    ParentThumbItemId: SERIES,
    ParentThumbImageTag: "parent-thumb-tag",
    ParentLogoItemId: SERIES,
    ParentLogoImageTag: "parent-logo-tag",
  },
  null,
)
same("a resume response can supply the parent title card before the series record arrives", kinds(parentFields), "thumb,backdrop,poster")
same("and its parent wordmark is kept", parentFields.logo, { itemId: SERIES, tag: "parent-logo-tag" })

const landscapePrimary = resumeArtPlan(fullEpisode, {
  ...fullSeries,
  ImageTags: { Primary: "wide-primary", Logo: "logo-tag" },
  BackdropImageTags: ["backdrop-tag"],
  PrimaryImageAspectRatio: 1.78,
})
same("a landscape primary is not offered as a portrait poster", kinds(landscapePrimary), "backdrop")
check("and the wide fallback still has its backdrop", landscapePrimary.sources[0]?.kind === "backdrop")

const noParent = resumeArtPlan(
  {
    ...fullEpisode,
    ParentBackdropItemId: SERIES,
    ParentBackdropImageTags: ["backdrop-tag"],
    SeriesPrimaryImageTag: undefined,
  },
  null,
)
same("before the series record arrives, the resume backdrop still paints", kinds(noParent), "backdrop,poster")
same("and the pictures are still the series' own", owners(noParent), SERIES)
check("and no episode still is used", noParent.sources.every((source) => source.itemId !== EPISODE))

const noArt = resumeArtPlan(
  { Id: EPISODE, Name: "No art", Type: "Episode", SeriesId: SERIES, ImageTags: { Primary: "episode-still", Thumb: "episode-still" } },
  null,
)
same("an episode with only its own still offers the series poster instead", kinds(noArt), "poster")
check("and still never offers the episode", noArt.sources.every((source) => source.itemId === SERIES))

const film: Item = {
  Id: "film-1",
  Name: "12 Rounds",
  Type: "Movie",
  ImageTags: { Primary: "film-poster", Thumb: "film-thumb", Logo: "film-logo" },
  BackdropImageTags: ["film-backdrop"],
}
const filmPlan = resumeArtPlan(film, null)
same("a film offers its own title card first", kinds(filmPlan), "thumb,backdrop,poster")
same("and the film owns every picture", owners(filmPlan), "film-1")
same("and its wordmark is its own", filmPlan.logo, { itemId: "film-1", tag: "film-logo" })

const filmNoThumb = resumeArtPlan({ ...film, ImageTags: { Primary: "film-poster", Logo: "film-logo" } }, null)
same("a film without a title card falls to its backdrop", kinds(filmNoThumb), "backdrop,poster")

const minutes = (value: number) => value * 60 * 10_000_000

function episode(
  id: string,
  seriesId: string,
  name: string,
  season: number,
  number: number,
  userData: Item["UserData"] = {},
): Item {
  return {
    Id: id,
    Type: "Episode",
    Name: name,
    SeriesId: seriesId,
    SeriesName: `Series ${seriesId}`,
    ParentIndexNumber: season,
    IndexNumber: number,
    RunTimeTicks: minutes(42),
    UserData: userData,
  }
}

const inProgressA = episode("a1", "series-a", "A One", 2, 19, {
  PlaybackPositionTicks: minutes(22),
  LastPlayedDate: "2026-12-10T05:00:00Z",
})
const nextA = episode("a2", "series-a", "A Two", 2, 20)
const nextB = episode("b1", "series-b", "B One", 2, 1)
const playedB = episode("b0", "series-b", "B Zero", 1, 24, {
  Played: true,
  LastPlayedDate: "2026-12-09T16:00:00Z",
})
const specialB = episode("b2", "series-b", "B Special", 0, 1)
const regularB = episode("b3", "series-b", "B Regular", 2, 1)
const nextC = episode("c1", "series-c", "C One", 1, 1)
const inProgressD = episode("d1", "series-d", "D One", 1, 1, {
  PlaybackPositionTicks: minutes(10),
  LastPlayedDate: "2026-12-09T18:00:00Z",
})
const nextD = episode("d2", "series-d", "D Two", 1, 2)
const playedE = episode("e0", "series-e", "E Zero", 1, 1, {
  Played: true,
  LastPlayedDate: "2026-12-09T12:00:00Z",
})
const nextE = episode("e1", "series-e", "E One", 1, 2, { Played: true })
const filmInProgress: Item = {
  Id: "film-1",
  Type: "Movie",
  Name: "Film",
  RunTimeTicks: minutes(100),
  UserData: { PlaybackPositionTicks: minutes(30), LastPlayedDate: "2026-12-09T20:00:00Z" },
}

const shelf = continueShelf([inProgressA, filmInProgress, inProgressD], [nextA, nextB, nextC, nextD, nextE], [playedB, playedE])
same(
  "one shelf holds in-progress titles and the next episode of a finished series",
  shelf.map((entry) => entry.item.Id),
  ["a1", "film-1", "d1", "b1"],
)
check("the in-progress episode is not repeated by NextUp", shelf.filter((entry) => entry.item.SeriesId === "series-a").length === 1)
check("an in-progress episode keeps its own card", shelf[0].item.Id === "a1" && !shelf[0].upNext)
check("a film keeps its own card", shelf[1].item.Id === "film-1" && !shelf[1].upNext)
check("a series with an in-progress episode does not also get an Up Next card", !shelf.some((entry) => entry.item.Id === "a2" || entry.item.Id === "d2"))
check("an untouched series is not Up Next", !shelf.some((entry) => entry.item.Id === "c1"))
check("a finished series with no next episode is removed", !shelf.some((entry) => entry.item.Id === "e1"))
check("the next episode is marked Up Next", shelf[3].item.Id === "b1" && shelf[3].upNext)
check(
  "Up Next is ordered by the completed predecessor's activity",
  shelf.map((entry) => entry.item.Id).join(",") === "a1,film-1,d1,b1",
)

same("an Up Next card states the episode's full runtime", upNextCardDetail(nextB), "S2:E1  ·  B One  ·  42m")
same("an in-progress card states the time left", resumeCardDetail(inProgressA), "S2:E19  ·  A One  ·  20m left")

const nextInProgress = episode("a3", "series-a", "A Three", 2, 21, {
  PlaybackPositionTicks: minutes(5),
  LastPlayedDate: "2026-12-10T06:00:00Z",
})
const fromNextUp = continueShelf([], [nextInProgress], [])
check(
  "a NextUp response that is already in progress becomes the in-progress card",
  fromNextUp.length === 1 && fromNextUp[0].item.Id === "a3" && !fromNextUp[0].upNext,
)

const specialShelf = continueShelf([], [specialB], [playedB], new Map([["series-b", [specialB, regularB]]]))
check(
  "a Season 0 special gives way to an unwatched regular episode",
  specialShelf.length === 1 && specialShelf[0].item.Id === "b3" && specialShelf[0].upNext,
)
const specialOnly = continueShelf([], [specialB], [playedB], new Map([["series-b", [specialB]]]))
check(
  "a Season 0 special is kept when no regular episode is left",
  specialOnly.length === 1 && specialOnly[0].item.Id === "b2" && specialOnly[0].upNext,
)
const specialNoMap = continueShelf([], [specialB], [playedB])
check("without an episode list the server's special is kept", specialNoMap.length === 1 && specialNoMap[0].item.Id === "b2")

const playedA = episode("a1", "series-a", "A One", 2, 19, {
  Played: true,
  LastPlayedDate: "2026-12-10T05:00:00Z",
})
const advanced = continueShelf([], [nextA], [playedA])
check(
  "a finished episode advances the same series to its next episode",
  advanced.length === 1 && advanced[0].item.Id === "a2" && advanced[0].upNext,
)

const olderA = episode("a0", "series-a", "A Zero", 2, 18, {
  PlaybackPositionTicks: minutes(5),
  LastPlayedDate: "2026-12-09T10:00:00Z",
})
const deduped = continueShelf([olderA, inProgressA], [], [])
check("one series keeps its most recently played in-progress episode", deduped.length === 1 && deduped[0].item.Id === "a1")
check("a series with every episode finished has no card", continueShelf([], [], [playedE]).length === 0)
check("a next episode without a completed predecessor is not Up Next", continueShelf([], [nextC], []).length === 0)
check("a played next episode is not Up Next", continueShelf([], [nextE], [playedE]).length === 0)

const merged = mergeHomeRows([{ id: "next", visible: true, style: "landscape" }], [])
check("the old Next up row is dropped from Home", !merged.some((row) => row.id === "next"))

const css = readFileSync("src/styles.css", "utf8")
const home = readFileSync("src/pages/Home.tsx", "utf8")
const cards = readFileSync("src/components/Cards.tsx", "utf8")
const layout = readFileSync("src/lib/homeLayout.ts", "utf8")
const storage = readFileSync("src/lib/storage.ts", "utf8")
const editor = readFileSync("src/components/HomeEditor.tsx", "utf8")

check(
  "the card's bar is 3dp of white track",
  /\.card\.resume \.progress \{[\s\S]{0,220}?height: 3px;[\s\S]{0,160}?background: rgba\(255, 255, 255, 0\.22\);/.test(css),
)
check("and its progress is brand blue", /\.card\.resume \.progress > span \{ background: #00b7ff; \}/.test(css))
check(
  "and a focused resume card takes the 2dp brand-blue stroke",
  /\.card\.resume:focus \.card-art,[\s\S]{0,300}?outline: 2px solid #00b7ff;/.test(css),
)
check(
  "and focus keeps the wordmark shadow and the poster blur",
  /\.card:focus \.card-art \.resume-logo,[\s\S]{0,320}?filter: drop-shadow/.test(css) &&
    /\.card:focus \.card-art \.resume-blur,[\s\S]{0,320}?filter: blur\(20px\)/.test(css),
)
check(
  "the poster fallback is cropped, not stretched, over a blurred fill",
  /\.card-art\.resume-art \.resume-blur \{[\s\S]{0,260}?filter: blur\(20px\)/.test(css) &&
    /\.card-art\.resume-art \.resume-frame \{[\s\S]{0,160}?object-fit: cover;/.test(css),
)
check(
  "the resume row draws the new card and the chosen shape",
  /<ResumeCard[\s\S]{0,320}?layout=\{resumeLayout\}/.test(home) && /prefs\.continueStyle === "poster"/.test(home),
)
check(
  "Home draws one Continue watching shelf and no Next up row",
  /title="Continue watching"/.test(home) && !/title="Next up"/.test(home) && !/nextUpItems/.test(home),
)
check("Home builds the shelf from resume, NextUp and played activity", /continueShelf\(/.test(home) && /playedEpisodeActivity\(/.test(home))
check("an Up Next card uses the runtime line", /upNextCardDetail\(item\)/.test(home))
check(
  "an Up Next card draws the pill and no progress bar",
  /upNext \? <span className="up-next-pill">UP NEXT<\/span> : null/.test(cards) &&
    /const showProgress = !upNext && isInProgress\(item\)/.test(cards),
)
check(
  "the Up Next pill is dark glass with a 1dp blue border",
  /\.card\.resume \.up-next-pill \{[\s\S]{0,600}?background: rgba\(18, 18, 18, 0\.82\);/.test(css) &&
    /\.card\.resume \.up-next-pill \{[\s\S]{0,600}?border: 1px solid #00b7ff;/.test(css),
)
check(
  "and its word is bold blue uppercase",
  /\.card\.resume \.up-next-pill \{[\s\S]{0,700}?color: #00b7ff;[\s\S]{0,200}?font-weight: 700;[\s\S]{0,200}?text-transform: uppercase;/.test(css),
)
check("the old Next up row is no longer a known Home row", !/known = new Set\(\["continue", "next"/.test(layout) && !/id === "next"/.test(layout))
check("a saved Next up row is not treated as a built-in row", !/row\.id === "continue" \|\| row\.id === "next"/.test(storage))
check("the new setting defaults to landscape", /continueStyle: "landscape"/.test(storage))
check(
  "and the Continue watching row offers the same Poster and Landscape shapes as every other row",
  /const continueRow = row\.id === "continue"/.test(editor) &&
    /value=\{continueRow \? prefs\.continueStyle : row\.style\}/.test(editor) &&
    /setPrefs\(\{ continueStyle: style \}\)/.test(editor) &&
    !/Continue Watching Card Style/.test(editor),
)

if (failures > 0) throw new Error(`${failures} check(s) failed`)
console.log("\nAll Continue watching checks passed.")
