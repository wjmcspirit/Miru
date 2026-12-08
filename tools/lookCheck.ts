/**
 * A focused check of the cinematic treatment: how the artwork behind a page is framed, what the
 * wash over it is made of, and how the text on it is set.
 *
 * Every page with a backdrop draws the one shared stage (`src/components/Stage.tsx` and the
 * `.stage-*` rules), so the treatment is stated once and this reads it rather than any one page's
 * screen. It cannot measure a rendered frame - that needs a browser on a television, and
 * `test-results/backdropMeasure.mjs` samples the pixels of one - so it guards the shape of the
 * rules instead: that the frame is filled and held where the artwork's own shape says, that the
 * wash is built only from the page's own background and the artwork's own colour, that the picture
 * leaves the screen through the wash rather than at an edge, and that the type over it is set to be
 * read from across the room without any of the composition's reserved sizes moving.
 *
 * Run it with `npm run lookcheck`. Like the other harnesses here it is a check rather than a suite:
 * delete it when the project grows a real test runner.
 */
import { readFileSync } from "node:fs"

let failures = 0

function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail ? ` - ${detail}` : ""}`)
}

const css = readFileSync("src/styles.css", "utf8")
const stage = readFileSync("src/components/Stage.tsx", "utf8")
const imagesLib = readFileSync("src/lib/images.ts", "utf8")
const hero = readFileSync("src/components/Hero.tsx", "utf8")

/** Every rule written for one selector, joined: a selector may be stated more than once. */
function rule(selector: string) {
  const flat = css.replace(/\r\n/g, "\n")
  const found: string[] = []
  let at = flat.indexOf(`\n${selector} {`)
  while (at >= 0) {
    const end = flat.indexOf("\n}", at)
    found.push(flat.slice(at, end))
    at = flat.indexOf(`\n${selector} {`, end)
  }
  return found.join("\n")
}

// --------------------------------------------------------------------------- the shared stage

/* Home's hero, a library's hero, a title's own page, a season's page, a person's filmography and a
   collection's page all stand on the one stage: the app draws it once, above the router, and each
   page only says what its own look is. */
const shell = readFileSync("src/components/Shell.tsx", "utf8")
check(
  "the stage is drawn once for the whole app rather than per page",
  /<StageProvider>/.test(shell) &&
    ["Home.tsx", "Library.tsx", "Item.tsx", "Favorites.tsx", "Search.tsx"].every(
      (page) => !/className="stage/.test(readFileSync(`src/pages/${page}`, "utf8")),
    ),
  "Shell.tsx and the pages",
)
/* The feature is the page's picture, not a second one in a box of its own: Home pins the stage to
   the slide it is showing and draws no artwork inside the hero, so the picture runs behind the
   navigation and the shelves as one continuous layer. Every page whose copy sits over a page-wide
   backdrop names the title whose artwork it is painting. */
check(
  "and the pages that carry a page-wide backdrop are the pages that pin artwork to it",
  ["Home.tsx", "Library.tsx", "Item.tsx"].every((page) =>
    /use(PinnedArt|HeroStage|FilmographyStage|CollectionStage)\(/.test(readFileSync(`src/pages/${page}`, "utf8")),
  ) &&
    /variant="cinema"/.test(readFileSync("src/pages/Home.tsx", "utf8")) &&
    // The cinema feature paints no picture of its own, and the band keeps its window onto the stage.
    /\{!cinema && \(\s*\n\s*<div className="carousel-art-window">/.test(readFileSync("src/components/HeroCarousel.tsx", "utf8")),
  "Home.tsx, Library.tsx, Item.tsx and HeroCarousel.tsx",
)
check(
  "the stage is painted before the page, so the page's own text is never behind its picture",
  /<StageArt[\s\S]{0,400}\{children\}/.test(stage),
  "Stage.tsx",
)

// --------------------------------------------------------------------------- framing the artwork

/* The frame is filled rather than letterboxed, and where it is held is read from the artwork's own
   shape: the crop is taken off the left - the side the copy is read on, and the side a server's
   artwork usually leaves quiet - so the subject the artwork put right of centre stays there. */
const img = rule(".stage-img")
check("the artwork fills the frame rather than being given a band of its own", /background-size:\s*cover/.test(img), img)
check(
  "and the frame is held where the artwork's own shape says it should be",
  /background-position:\s*var\(--art-focus-x\) var\(--art-focus-y\)/.test(img) &&
    /--art-focus-x:\s*58%/.test(rule(".stage")) &&
    /--art-focus-y:\s*10%/.test(rule(".stage")),
  "styles.css",
)
/* The reading is stated once, in the module both the page's stage and the cinema carousel read it
   from, so a featured picture and the page-wide one are framed by the same rule. */
check(
  "the reading comes from the artwork itself, and a crop is taken off the left as it gets taller",
  /export function artworkFocus\(image: HTMLImageElement\)/.test(imagesLib) &&
    /image\.naturalWidth/.test(imagesLib) &&
    /const ratio = width \/ height/.test(imagesLib) &&
    /ratio >= 1\.85\) return \{ x: 50/.test(imagesLib) &&
    /return \{ x: 70, y: 4 \}/.test(imagesLib) &&
    /import \{[^}]*artworkFocus[^}]*\} from "\.\.\/lib\/images"/.test(stage),
  "lib/images.ts and Stage.tsx",
)
check(
  "the wash is tinted with the artwork's own colour, read from the side of it the viewer is looking at",
  /getImageData\(11, 4, 21, 12\)/.test(stage) &&
    // The focus is read once and shared by the wash and the frame that is kept, so the assertion
    // takes either the call written inline or the one the picture is stored with.
    (/setFocus\(artworkFocus\(image\)\)/.test(stage) ||
      (/const nextFocus = artworkFocus\(image\)/.test(stage) && /setFocus\(nextFocus\)/.test(stage))),
  "Stage.tsx",
)
check(
  "the picture is neither crushed nor blurred away",
  /filter:\s*saturate\(0\.94\) brightness\(0\.86\)/.test(img) &&
    /filter:\s*blur\(2px\)/.test(rule(".stage.pace-focus .stage-img")),
  "styles.css",
)

// --------------------------------------------------------------------------- the wash over it

/* One wash, four layers, three sets of numbers. A page states where its copy stands and how much of
   the picture is left alone beyond it; it does not bring a gradient of its own. */
const scrim = rule(".stage-scrim")
const heroScrim = rule(".stage.pace-cinema .stage-scrim")
const focusScrim = rule(".stage.pace-focus .stage-scrim")
check("the wash is defined once, for every page that has a backdrop", /background:/.test(scrim), scrim)
check(
  "and the pages that share it state its numbers rather than a gradient of their own",
  /--scrim-pool:/.test(heroScrim) &&
    /--scrim-art-at:/.test(heroScrim) &&
    !/background:/.test(heroScrim) &&
    !/background:/.test(focusScrim),
  "styles.css",
)
check(
  "every colour in the wash is the page's own background or the artwork's own colour",
  /rgba\(var\(--bg-rgb\)/.test(scrim) &&
    /rgba\(var\(--art-r\), var\(--art-g\), var\(--art-b\)/.test(scrim) &&
    /rgba\(var\(--art-deep-r\), var\(--art-deep-g\), var\(--art-deep-b\)/.test(scrim) &&
    !/#[0-9a-f]{3,6}/i.test(scrim.replace(/background:|linear-gradient|radial-gradient/g, "")),
  "styles.css",
)
/* INK & EMBER: the page's background is one flat ink, not a wash of its own - the artwork behind a
   hero is the only picture on the screen. The stage still ramps to that same token, which is what
   lets the hero and the rows stand on one picture. */
check(
  "the page's own background is one ink, and the wash ends in that same token",
  /--bg: #0b0c0e/.test(css) &&
    /--bg-rgb: 11, 12, 14/.test(css) &&
    /background:\s*var\(--bg\)/.test(css) &&
    // The wash ends in one variable, and that variable is the page's ink everywhere except Home,
    // which reads the colour off its own artwork.
    /var\(--scrim-floor\) 100%/.test(scrim) && /--scrim-floor: var\(--bg\)/.test(scrim),
  "styles.css",
)
/* The picture leaves the screen through the wash rather than at an edge: the artwork's own mask
   fades out over the last half of the frame and the ramp under it reaches the page's background
   before the rows, which is what keeps the hero and the content below it on one picture. */
check(
  "the artwork leaves the screen through the wash rather than at an edge",
  /mask-image: linear-gradient\(to bottom, #000 0%, #000 46%/.test(img) &&
    /rgba\(0, 0, 0, 0\.14\) 92%, transparent 100%/.test(img) &&
    /var\(--scrim-floor\) 90%/.test(scrim),
  "styles.css",
)
/* Home's rows stand on the picture rather than under it, so its ramp ends in the deep tone read
   from the artwork itself instead of the app's ink - a different near-black for every title, dark
   enough for a poster's caption and never a stripe: one gradient, and only its last colour moves. */
check(
  "and the rows below the hero stand on the colour the artwork gave the page",
  /rgba\(var\(--scrim-floor-rgb\), 0\.94\) var\(--scrim-floor-at\)/.test(scrim) &&
    /--scrim-floor: var\(--bg\)/.test(scrim) &&
    /\.stage\.pace-cinema \.stage-scrim \{[\s\S]{0,700}?--scrim-floor-rgb: var\(--art-deep-r\), var\(--art-deep-g\), var\(--art-deep-b\)/.test(css) &&
    /\.stage\.pace-cinema \.stage-scrim \{[\s\S]{0,700}?--scrim-floor: rgb\(var\(--art-deep-r\) var\(--art-deep-g\) var\(--art-deep-b\)\)/.test(css),
  "styles.css",
)

// --------------------------------------------------------------------------- the type over it

/* Read from across the room: a section heading, a fact line, a card's own metadata and a title's
   description are set a step heavier and a step brighter than the text that sits on the page
   itself, and none of the sizes the composition reserves is touched - the fold checks measure
   those. */
/* A section heading stopped shouting: sentence case, 19 units, the page's own white. What makes it
   read from the couch now is its size and its tone against the ink, not a micro-caps label. */
const heading = rule(".row-head h2")
check(
  "a section heading is set to be read from the couch",
  /font-weight:\s*600/.test(heading) && /color:\s*var\(--text\)/.test(heading) && /font-size:\s*19px/.test(heading),
  heading,
)
check(
  "and a card's own metadata sits a step under its name rather than beside it",
  /--muted: #a7aebb/.test(css) &&
    /\.card-title \{[\s\S]{0,160}font-weight: 500;/.test(css) &&
    /\.card-sub \{[\s\S]{0,160}color: var\(--muted\)/.test(css),
  "styles.css",
)
const heroCopy = rule(".hero.stage-copy .overview")
check(
  "the description over a hero is brighter and heavier than a paragraph on a flat page",
  /font-weight:\s*500/.test(heroCopy) && /color:\s*#dbe2ee/.test(heroCopy) && /font-size:\s*17px/.test(heroCopy),
  heroCopy,
)
check(
  "the facts beside the title and the links under them are set the same way",
  /font-weight:\s*500/.test(rule(".meta-links a,\n.meta-links span")) &&
    /color:\s*#c9d2e0/.test(rule(".hero-copy .kicker,\n.detail-copy .kicker")),
  "styles.css",
)
check(
  "and every size the hero's composition reserves is the one it reserved before",
  /\.hero\.stage-copy \.overview \{[\s\S]{0,240}min-height: 4\.35em/.test(css) &&
    /\.hero\.stage-copy \.overview \{[\s\S]{0,240}-webkit-line-clamp: 3/.test(css) &&
    /\.hero\.stage-copy \.kicker \{[\s\S]{0,240}min-height: 2\.9em/.test(css) &&
    /\.hero\.stage-copy \.hero-title \{[\s\S]{0,200}height: 92px/.test(css) &&
    // The rule may open with an explanatory comment; what it may not do is put any other
    // declaration before its height, so the 40% share is still the first thing it states.
    /\.hero\.stage-copy \{\s*\n(?:\s*\/\*[\s\S]*?\*\/\s*\n)?\s*height: calc\(var\(--app-height, 100dvh\) \* 0\.40\)/.test(css),
  "styles.css",
)
check(
  "every surface draws descriptions through the shared Synopsis component",
  readFileSync("src/components/HeroCopy.tsx", "utf8").includes("<Synopsis text={item.Overview") &&
    readFileSync("src/pages/Item.tsx", "utf8").includes("<Synopsis text={item.Overview"),
  "HeroCopy.tsx and Item.tsx",
)
check("the shared clamp stays at three lines", /\.clamp\s*\{[^}]*-webkit-line-clamp:\s*3/.test(css), "styles.css")

/* The screen whose feature is a full-bleed picture draws its rail over the picture instead of
   stacking it in a row above the page: the navigation's own row and the column's top padding were
   what left a strip of ink between the two. The picture therefore starts at the window's top edge,
   and the rail is the last thing drawn on it - out of the flow, glass rather than a bar. */
check(
  "the screen with the full-bleed feature puts its rail over the picture, not above it",
  /\.shell\.full-bleed \{\s*\n\s*grid-template-rows: minmax\(0, 1fr\)/.test(css) &&
    /\.shell\.full-bleed > \.main \{\s*\n\s*padding-top: 0/.test(css) &&
    /const fullBleed =[\s\S]{0,80}?location\.pathname === "\/"/.test(readFileSync("src/components/Shell.tsx", "utf8")) &&
      // A category of Favorites is that same screen, so the family is what the shell tests - stated
      // once, for both the rail's placement and the boundary's key. An exact `/favorites` left the
      // rail in its own row above the picture on `/favorites/movies`.
      /const FAVORITES_SCREEN = \/\^\\\/favorites\(\\\/\|\$\)\//.test(readFileSync("src/components/Shell.tsx", "utf8")) &&
      // The error boundary is keyed on that same screen, so opening a category does not rebuild
      // the page and put the loading screen over a shelf that has not changed.
      /const screenKey = favoritesScreen \? "\/favorites" : location\.pathname/.test(readFileSync("src/components/Shell.tsx", "utf8")),
  "styles.css and Shell.tsx",
)
check(
  "and that rail is out of the flow, shaded by a gradient that ends clear rather than by a bar",
  /\.shell\.full-bleed > \.side \{[\s\S]{0,300}?position: absolute/.test(css) &&
    /\.shell\.full-bleed > \.side \{[\s\S]{0,1200}?linear-gradient/.test(css) &&
    /\.shell\.full-bleed > \.side \{[\s\S]{0,1400}?border-bottom-color: transparent/.test(css),
  "styles.css",
)
check(
  "and the picture reaches the top edge by the layout rather than by an offset or a pull",
  /\.hero\.hero-carousel\.cinema \{[\s\S]{0,600}?border-radius: 0/.test(css) &&
    !/\.hero\.hero-carousel\.cinema[^{]*\{[^}]*margin-top: -/.test(css),
  "styles.css",
)

// --------------------------------------------------------------------------- the artwork picker

/* Settings → Titles and artwork → Artwork opens a wall of the provider's posters and backdrops to
   pick from. Each tile's height comes from its own shape (`aspect-ratio`), and the wall is capped
   with a scroll (`max-height`). A grid whose rows are left at `auto` is squeezed to that cap and
   each tile then paints past its row, over the row below: measured at 1500×1090 the rows were 64px
   tall while every backdrop was 158px, so the whole wall overlapped and nothing could be chosen.
   The rows are sized to their tiles instead, which is what `grid-auto-rows: max-content` states. */
const artGrid = rule(".art-grid")
// Every rule written for the wall, not just the first: a later one that put the rows back to `auto`
// would still leave `max-content` in the file and pass a check that only looked for it anywhere.
// Any rule whose selector mentions the wall counts - `.match-dialog .art-grid` is just as able to
// put the rows back to `auto`, and a regex anchored on the class alone would miss it.
const artGridRows = [...css.replace(/\r\n/g, "\n").matchAll(/([^{}]*\.art-grid[^{}]*)\{([^}]*)\}/g)]
  .map((rule) => /grid-auto-rows:\s*([^;]+)/.exec(rule[2])?.[1].trim())
  .filter((value): value is string => Boolean(value))
check(
  "the artwork picker's rows are as tall as the pictures in them, so no tile covers the next",
  artGridRows.length > 0 &&
    artGridRows.every((value) => value === "max-content") &&
    /max-height:/.test(artGrid) &&
    /overflow:\s*auto/.test(artGrid) &&
    // The tile's height comes from its own shape, which is why the row has to follow it.
    /aspect-ratio:\s*2 \/ 3/.test(rule(".art-choice")) &&
    /aspect-ratio:\s*16 \/ 9/.test(rule(".art-grid.backdrop .art-choice")),
  artGridRows.join(", ") || "no rows rule found",
)
check(
  "and the wall's tile is ringed when the remote rests on it, like every other control",
  /\.art-choice:focus,\s*\n\.art-choice:focus-visible,\s*\n\.art-choice\.dpad-focus \{/.test(css),
  "styles.css",
)
// The same cap-and-scroll over aspect-ratio children is the trailer gallery's sheet, which had the
// same squeeze: its stage keeps 336px while the rows around it were cut to 41.
check(
  "and the trailer gallery's sheet sizes its rows by what is in them for the same reason",
  /grid-auto-rows:\s*max-content/.test(rule(".trailer-gallery .trailer-sheet")),
  rule(".trailer-gallery .trailer-sheet"),
)

console.log(failures === 0 ? "\nAll look checks passed." : `\n${failures} check(s) failed.`)
if (failures > 0) throw new Error(`${failures} check(s) failed`)
