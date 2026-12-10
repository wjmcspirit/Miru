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

const css = readFileSync("src/styles.css", "utf8")
const home = readFileSync("src/pages/Home.tsx", "utf8")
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
check("the new setting defaults to landscape", /continueStyle: "landscape"/.test(storage))
check(
  "and the Home settings offer both shapes",
  /Continue Watching Card Style/.test(editor) && /Landscape \(16:9\)/.test(editor) && /Portrait Poster \(2:3\)/.test(editor),
)

if (failures > 0) throw new Error(`${failures} check(s) failed`)
console.log("\nAll Continue watching checks passed.")
