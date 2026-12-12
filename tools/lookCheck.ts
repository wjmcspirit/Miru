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
import { artworkFocus } from "../src/lib/artFocus"
import { hueDistance, paletteFromPixels, rgbToHsl } from "../src/lib/artPalette"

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
const paletteLib = readFileSync("src/lib/artPalette.ts", "utf8")
const accentLib = readFileSync("src/lib/heroAccent.ts", "utf8")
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
  "the library and a title's page still pin their artwork to the page-wide backdrop",
  ["Library.tsx", "Item.tsx"].every((page) =>
    /use(PinnedArt|HeroStage|FilmographyStage|CollectionStage)\(/.test(readFileSync(`src/pages/${page}`, "utf8")),
  ),
  "Library.tsx and Item.tsx",
)
/* Home is not a page-wide backdrop any more: its feature is one feathered plate of the title's
   artwork in the corner of a dark page, so the house stage is deliberately not used there. */
check(
  "Home's feature is a feathered frame of its own, not the page's stage",
  /variant="plex"/.test(readFileSync("src/pages/Home.tsx", "utf8")) &&
    !/usePinnedArt\(|useCinemaStage\(/.test(readFileSync("src/pages/Home.tsx", "utf8")) &&
    /<div className="plex-art-window"/.test(readFileSync("src/components/HeroCarousel.tsx", "utf8")) &&
    /\.plex-art-window[\s\S]{0,600}?mask-image/.test(css),
  "Home.tsx, HeroCarousel.tsx and styles.css",
)
check(
  "the stage is painted before the page, so the page's own text is never behind its picture",
  /<StageArt[\s\S]{0,400}\{children\}/.test(stage),
  "Stage.tsx",
)
/* The rail is a drawer over a full-bleed picture. While it is open, every hero copy adds the
   drawer's width to the boundary it already stands on, so the title, its facts and its buttons
   are read beside the names rather than under them. A narrow feature gives the step back from
   its own width, so the copy cannot be pushed past the band's right edge. */
check(
  "the open rail steps the feature's copy aside rather than covering it",
  /\.shell:has\(> \.rail:hover\),[\s\S]{0,160}?--rail-w: var\(--rail-open\)/.test(css) &&
    /\.shell \.hero\.plex \.carousel-slide \{[\s\S]{0,300}?padding: 24px 24px 24px 24px/.test(css) &&
    /\.shell \.live-hero \{[\s\S]{0,900}?padding: 18px 24px 18px 24px/.test(css),
  "styles.css",
)
check(
  "the top is open: no utility bar, and the column begins 24 under it",
  /\.shell > \.main,[\s\S]{0,200}?grid-row: 1;[\s\S]{0,120}?padding: 24px 24px 80px 0;/.test(css) &&
    !/<header className="side"/.test(shell) &&
    /<Link to="\/" className="rail-brand"[\s\S]{0,900}?<NavItem to="\/search" label="Search">/.test(shell) &&
    /className="rail-utility"/.test(shell) &&
    /<NavItem to="\/settings" label="Settings">/.test(shell) &&
    /className="rail-profile"/.test(shell) &&
    /className="rail-clock"/.test(shell),
  "styles.css and Shell.tsx",
)
check(
  "the feature's right column is 62% and its card is the same rectangle in both drawer states",
  // The card is the 62 column less the stage's 24 on each side. The open rail is in the sum, so
  // the drawer cannot resize the card; the height is read from the design canvas as well.
  /--feature-card-w: min\(\s*calc\(\(var\(--app-width, 100vw\) - var\(--rail-open\) - 48px\) \* 0\.62 - 48px\),[\s\S]{0,200}?calc\(\(var\(--app-height, 100vh\) - 96px\) \* 16 \/ 9\)/.test(css) &&
    /\.shell \.hero\.plex \{[\s\S]{0,900}?--hero-card-w: var\(--feature-card-w\)/.test(css) &&
    /\.shell \.hero\.plex \.plex-art-stage \{[\s\S]{0,300}?padding: 24px/.test(css) &&
    /\.shell \.hero\.plex \.plex-art-window \{[\s\S]{0,400}?aspect-ratio: 16 \/ 9/.test(css) &&
    // The halo is centred on the card, so the padding around it is lit equally on all four sides.
    /\.shell \.hero\.plex \.plex-art-window \{[\s\S]{0,900}?box-shadow:\s*\n\s*0 0 38px 0 rgba\(var\(--hero-glow/.test(css),
  "styles.css",
)
check(
  "the featured artwork lights the page through a 42-blur, 22% field that fades into the ink",
  /\.shell::before \{[\s\S]{0,900}?background-image: var\(--ambient-art, var\(--stage-ambient, none\)\)[\s\S]{0,400}?filter: blur\(42px\)[\s\S]{0,200}?opacity: 0\.22[\s\S]{0,700}?mask-image: linear-gradient\(to bottom, #000 0%, #000 36%,[\s\S]{0,200}?transparent 94%\)/.test(css) &&
    /shell\.style\.setProperty\("--ambient-art"/.test(stage) &&
    /shell\.style\.setProperty\("--stage-ambient"/.test(stage) &&
    /useShellAmbient\(ambientSrc\)/.test(readFileSync("src/components/HeroCarousel.tsx", "utf8")) &&
    /useShellAmbient\(heroArtwork\?\.src/.test(readFileSync("src/components/LiveTvGuide.tsx", "utf8")),
  "styles.css, Stage.tsx and the two heroes",
)
check(
  "the featured row is one 44 orange pill and 44 circles whose words are tooltips",
  /\.shell \.hero\.plex \.actions \.btn \{[\s\S]{0,400}?height: 44px;[\s\S]{0,200}?padding: 0 22px;/.test(css) &&
    /\.shell \.hero\.plex \.actions \.action-circle \{[\s\S]{0,300}?width: 44px;[\s\S]{0,100}?height: 44px;/.test(css) &&
    /\.action-tooltip \{[\s\S]{0,500}?background: rgba\(18, 18, 18, 0\.94\)/.test(css) &&
    // The primary stays solid brand orange; the secondary marks take brand blue on hover/focus.
    /\.shell \.hero\.plex \.actions \.btn-primary,[\s\S]{0,400}?background: var\(--ds-orange\)/.test(css) &&
    /\.shell \.hero\.plex \.actions \.action-circle:hover,[\s\S]{0,220}?border-color: var\(--ds-blue\)/.test(css),
  "styles.css",
)
check(
  "the featured marks include Mark as Watched",
  /canMarkWatched/.test(readFileSync("src/components/HeroCopy.tsx", "utf8")) &&
    /api\.setPlayed/.test(readFileSync("src/components/HeroCopy.tsx", "utf8")) &&
    /Mark as Watched/.test(readFileSync("src/components/HeroCopy.tsx", "utf8")),
  "HeroCopy.tsx",
)
check(
  "the rail is solid ink with a 1dp edge and a tinted active pill",
  /\.shell > \.rail,[\s\S]{0,1000}?background: #121212;[\s\S]{0,200}?border-right: 1px solid rgba\(255, 255, 255, 0\.10\)/.test(css) &&
    /\.shell > \.rail:hover \.nav\.active,[\s\S]{0,140}?background: rgba\(0, 183, 255, 0\.16\)/.test(css),
  "styles.css",
)
check(
  "the phone shell keeps the rail and has no retired bottom bar",
  !/--tabbar-h/.test(css) &&
    !/html\.handheld \.side-nav/.test(css) &&
    !/html\.handheld \.side \{/.test(css) &&
    !/html\.handheld \.shell \{[^}]*padding-bottom/.test(css),
  "styles.css",
)
check(
  "the phone gives each Settings category a full-width, readable card",
  /html\.phone-portrait \.settings-menu \{\s*grid-template-columns: minmax\(0, 1fr\);/.test(css) &&
    /html\.phone-portrait \.settings-card \{\s*grid-template-columns: minmax\(0, 1fr\) auto;/.test(css) &&
    /html\.phone-portrait \.settings-card-value \{\s*grid-column: 1;/.test(css),
  "styles.css",
)
check(
  "the phone library grid fits three posters or two landscape cards across",
  /html\.phone-portrait \.grid\.poster,[\s\S]{0,200}?grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/.test(css) &&
    /html\.phone-portrait \.grid\.landscape,[\s\S]{0,200}?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/.test(css),
  "styles.css",
)
check(
  "the phone stacks a show or season head above its copy",
  /html\.phone-portrait \.browse-hero \{\s*display: grid;[\s\S]{0,200}?grid-template-columns: minmax\(0, 1fr\)/.test(css) &&
    /html\.phone-portrait \.browse-hero \.hero-copy \{\s*width: 100%;[\s\S]{0,120}?max-width: 100%/.test(css) &&
    /html\.phone-portrait \.detail-copy \{\s*padding: 0;/.test(css) &&
    /html\.phone-portrait \.detail-copy \.logo-title,[\s\S]{0,200}?max-height: 64px/.test(css),
  "styles.css",
)
check(
  "the phone stacks each Home & layout row and wraps its controls",
  /html\.phone-portrait \.layout-settings \.row-item \{\s*display: grid;[\s\S]{0,160}?grid-template-columns: minmax\(0, 1fr\);/.test(css) &&
    /html\.phone-portrait \.layout-settings \.row-item-tools \{[\s\S]{0,160}?flex-wrap: wrap;/.test(css) &&
    /html\.phone-portrait \.layout-settings \.row-list \{ min-width: 0; \}/.test(css),
  "styles.css",
)
check(
  "the phone search gives suggestions and results the same three-column shelf",
  /html\.phone-portrait \.search-picks,\s*\nhtml\.phone-portrait \.search-hits \{\s*display: grid;[\s\S]{0,160}?repeat\(3, minmax\(0, 1fr\)\)/.test(css),
  "styles.css",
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
    /--art-focus-y:\s*34%/.test(rule(".stage")),
  "styles.css",
)
/* The reading is stated once, in the module both the page's stage and the cinema carousel read it
   from, so a featured picture and the page-wide one are framed by the same rule. */
const focusLib = readFileSync("src/lib/artFocus.ts", "utf8")
check(
  "the reading comes from the artwork's own shape, held below its top edge",
  /export function artworkFocus\(image: HTMLImageElement, src\?: string\)/.test(focusLib) &&
    /image\.naturalWidth/.test(focusLib) &&
    /const ratio = width \/ height/.test(focusLib) &&
    /ratio >= 1\.85\) return \{ x: 52, y: 38 \}/.test(focusLib) &&
    /return \{ x: 66, y: 26 \}/.test(focusLib) &&
    /import \{[^}]*artworkFocus[^}]*\} from "\.\.\/lib\/artFocus"/.test(stage),
  "lib/artFocus.ts and Stage.tsx",
)
/* The mechanism, run rather than read: the reading a frame's shape gives it, and the reading kept by
   URL so a carousel turn back to a title does not read its frame again. */
const stillFrame = { naturalWidth: 1920, naturalHeight: 1080 } as HTMLImageElement
const tallFrame = { naturalWidth: 1440, naturalHeight: 1080 } as HTMLImageElement
const readOnce = artworkFocus(stillFrame, "https://miru.test/read.jpg")
const readAgain = artworkFocus(stillFrame, "https://miru.test/read.jpg")
const tall = artworkFocus(tallFrame, "https://miru.test/tall.jpg")
check(
  "a frame is held by its own shape, and the reading is kept by URL",
  readOnce.x === 58 &&
    readOnce.y === 34 &&
    readAgain === readOnce &&
    tall.x === 62 &&
    tall.y === 30,
  "lib/artFocus.ts",
)
/* The artwork reaches the window's top edge and runs behind the rail. A subject the picture put
   high is seen through the transparent navigation; the frame owes it no offset tile. */
check(
  "the artwork reaches the top edge and runs behind the transparent navigation",
  /--art-safe-top:\s*0px/.test(rule(".stage.pace-cinema")) &&
    /inset:\s*0/.test(rule(".stage.pace-cinema .stage-art")) &&
    /-webkit-mask-image:\s*none/.test(rule(".stage.pace-cinema .stage-art")) &&
    /inset:\s*0 0 auto auto/.test(rule(".stage.art-dynamic .stage-art")) &&
    (/<div className="stage-art">/.test(stage) || /<div className=\{[^}]*"stage-art[^}]*\}>/.test(stage)),
  "styles.css and Stage.tsx",
)
check(
  "the palette is read from the frame that is about to be painted",
  /rememberedPalette\(src\) \|\| paletteFromImage\(image\)/.test(stage) &&
    /rememberPalette\(src, nextPalette\)/.test(stage) &&
    // The palette is stored on the frame it was read from, so the wash and the picture are one
    // state and can never be a title apart.
    /palette: nextPalette \|\| DEFAULT_PALETTE/.test(stage) &&
    /const palette = current\?\.palette \|\| DEFAULT_PALETTE/.test(stage) &&
    /dynamic \? "art-dynamic"/.test(stage),
  "Stage.tsx",
)
/* One read per artwork, kept by URL: the carousel turning back and forth must not re-scan a frame
   it has already read, and the cache is bounded because a session browses a library. */
check(
  "an artwork's palette is read once and remembered by its URL",
  /const palettes = new Map/.test(paletteLib) &&
    /export function rememberedPalette\(url: string\)/.test(paletteLib) &&
    /export function rememberPalette\(url: string, palette: ArtPalette\)/.test(paletteLib) &&
    /palettes\.size > 48/.test(paletteLib) &&
    // No dependency of its own: the read is a canvas and arithmetic, nothing imported.
    !/^import /m.test(paletteLib),
  "lib/artPalette.ts",
)
check(
  "the palette is the picture's own four colours, not the app's branding",
  /dominant: hslToRgb\(first\.h/.test(paletteLib) &&
    /secondary: hslToRgb\(second\.h/.test(paletteLib) &&
    // The muted colour is read from the picture's own quiet pixels where it has any.
    /muted: quietColour/.test(paletteLib) &&
    /quiet\.weight > 0\.4/.test(paletteLib) &&
    /hslToRgb\(first\.h, 0\.18/.test(paletteLib) &&
    /dark: hslToRgb\(first\.h \+ 180/.test(paletteLib) &&
    /hueDistance\(slot\.hue, first\.h\) >= 45/.test(paletteLib) &&
    !/--accent|cyan|amber/.test(paletteLib),
  "lib/artPalette.ts",
)
check(
  "and every colour is kept dark enough for white copy to stand on it",
  /clamp\(0\.10 \+ averageLight \* 0\.26, 0\.13, 0\.3\)/.test(paletteLib) &&
    /clamp\(dominantLight \* 0\.42, 0\.055, 0\.12\)/.test(paletteLib),
  "lib/artPalette.ts",
)
/* The reading is exercised on drawn frames rather than only described: five pictures of five
   different hues, through the same function the page uses. A blue frame must light a blue page, a
   red one a red page, and a dark one a dark page - not one shared tint, and never a colour bright
   enough to wash out the copy. */
function sampled(base: [number, number, number], accent: [number, number, number]) {
  const width = 32
  const height = 18
  const pixels = new Array(width * height * 4).fill(255)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4
      // The left third is the shaded side of a frame and the rest is its lit side, as a backdrop
      // with a subject on the right actually is.
      const colour = x < width * 0.34 ? base : accent
      pixels[at] = colour[0]
      pixels[at + 1] = colour[1]
      pixels[at + 2] = colour[2]
    }
  }
  return paletteFromPixels(pixels, width, height)
}
const artworks: { name: string; base: [number, number, number]; accent: [number, number, number]; hue: number }[] = [
  { name: "blue", base: [18, 44, 28], accent: [44, 108, 198], hue: 218 },
  { name: "red", base: [44, 22, 60], accent: [176, 38, 46], hue: 357 },
  { name: "green", base: [54, 46, 16], accent: [42, 122, 62], hue: 137 },
  { name: "orange", base: [40, 26, 60], accent: [204, 108, 26], hue: 28 },
  { name: "dark", base: [30, 12, 26], accent: [18, 54, 64], hue: 193 },
]
for (const artwork of artworks) {
  const read = sampled(artwork.base, artwork.accent)
  const dominant = read ? rgbToHsl(...read.dominant) : null
  const secondary = read ? rgbToHsl(...read.secondary) : null
  const brightest = read ? Math.max(...read.dominant) : 0
  check(
    `a ${artwork.name} backdrop lights a ${artwork.name} page, and stays a background`,
    Boolean(read && dominant && secondary) &&
      hueDistance(dominant!.h, artwork.hue) <= 26 &&
      // Read as a page's light rather than a poster: under a third of white, and never bright.
      dominant!.l <= 0.31 &&
      brightest <= 160 &&
      // The second colour is a different part of the wheel, not the first one again.
      hueDistance(dominant!.h, secondary!.h) >= 44 &&
      // The complement is on the far side, and darker than the colour it answers.
      read!.dark[0] + read!.dark[1] + read!.dark[2] < read!.dominant[0] + read!.dominant[1] + read!.dominant[2],
    read ? `${artwork.name}: dominant ${read.dominant.join(",")} secondary ${read.secondary.join(",")}` : "no palette",
  )
}
{
  // A dark frame stays dark: its page must not be lifted into a mid-tone just because it has a hue.
  const dark = sampled([30, 12, 26], [18, 54, 64])
  check(
    "a dark backdrop leaves the page dark",
    Boolean(dark) && rgbToHsl(...dark!.dominant).l <= 0.17 && Math.max(...dark!.deep) <= 20,
    dark ? `dominant ${dark.dominant.join(",")}` : "no palette",
  )
  // A frame with no colour of its own is kept as its own light instead of being tinted.
  const monochrome = sampled([34, 34, 34], [186, 186, 186])
  check(
    "a monochrome backdrop ends the page in its own grey",
    Boolean(monochrome) && monochrome!.dominant[0] === monochrome!.dominant[1] && monochrome!.dominant[1] === monochrome!.dominant[2],
    monochrome ? `dominant ${monochrome.dominant.join(",")}` : "no palette",
  )
  check("a frame too small to read gives no palette rather than a guess", paletteFromPixels([1, 2, 3], 2, 2) === null)
  // A black title card has no light to give: the page must keep its own ink rather than be lifted
  // into a grey the artwork never had.
  check(
    "a black frame leaves the page on its own ink rather than a grey",
    paletteFromPixels(new Array(16 * 16 * 4).fill(0), 16, 16) === null &&
      paletteFromPixels(new Array(16 * 16 * 4).fill(12), 16, 16) === null,
  )
}
check(
  "the picture keeps its own brightness and colour",
  /filter:\s*none/.test(img) &&
    /filter:\s*none/.test(rule(".hero-carousel .carousel-art")) &&
    // No filter dims the artwork; the only colour over it is the lower palette ramp.
    !/brightness\(0\.[0-8]/.test(img),
  "styles.css",
)

/* The composition the palette is poured into: the picture standing on the right with no edge of its
   own, the field under it built only from those colours, and one fade that moves both at once. */
const dynamic = rule(".stage.art-dynamic")
const dynamicArt = rule(".stage.art-dynamic .stage-art")
const dynamicImg = rule(".stage.art-dynamic .stage-img")
const posterArt = rule(".stage.art-dynamic .stage-img.poster-art")
const scrims = rule(".stage.art-dynamic .stage-art::after")
const dynamicScrim = rule(".stage.art-dynamic .stage-scrim")
const sheet = rule(".stage-sheet")
const field = rule(".stage-field")
const ramp = rule(".stage.art-dynamic .stage-ramp")
const ink = rule(".stage.art-dynamic .stage-ink")
const bed = rule(".stage.art-dynamic .stage-bed")
check(
  "the artwork is a full-bleed backdrop held at the top-right",
  /inset:\s*0 0 auto auto/.test(dynamicArt) &&
    /width:\s*var\(--stage-art-w\)/.test(dynamicArt) &&
    /height:\s*var\(--stage-art-h\)/.test(dynamicArt) &&
    /mask-image:\s*none/.test(dynamicArt) &&
    /--stage-art-w:\s*100vw/.test(dynamic) &&
    /--stage-art-h:\s*calc\(var\(--app-height, 100dvh\) \* 0\.75\)/.test(dynamic) &&
    /background-position:\s*100% 0%/.test(dynamicImg) &&
    /background-size:\s*cover/.test(dynamicImg),
  "styles.css",
)
check(
  "a portrait fallback is a whole card, not a cropped panel",
  /background-size:\s*contain/.test(posterArt) &&
    /aspect-ratio:\s*2 \/ 3/.test(posterArt) &&
    /border-radius:\s*18px/.test(posterArt) &&
    /poster-mode/.test(stage),
  "styles.css and Stage.tsx",
)
check(
  "the phone stacks the artwork band above the copy",
  /\.stage\.art-dynamic \.stage-art \{\s*inset:\s*0 0 auto;/.test(css) &&
    /height:\s*max\(100dvh, 680px\)/.test(css) &&
    /html\.handheld \.hero-carousel\.cinema \.carousel-dots/.test(css),
  "styles.css",
)
check(
  "the navigation is a left rail that opens to its names",
  /<nav className="rail"/.test(shell) &&
    /--rail-rest: 64px/.test(css) &&
    /--rail-open: 220px/.test(css) &&
    /\.shell > \.rail \{[\s\S]{0,500}?width:\s*var\(--rail-rest\)/.test(css) &&
    /\.shell > \.rail:hover,\s*\n\.shell > \.rail:focus-within \{[\s\S]{0,200}?width:\s*var\(--rail-open\)/.test(css) &&
    /\.shell > \.rail \.nav\.active svg \{[^}]*color: var\(--ds-blue\)/.test(css) &&
    /\.nav\.active::before \{[\s\S]{0,220}?width:\s*3px[\s\S]{0,120}?#00b7ff/.test(css) &&
    /\.shell \.hero\.plex \.carousel-slide \{[\s\S]{0,320}?grid-template-columns: minmax\(0, 1fr\) calc\(var\(--hero-card-w\) \+ 48px\)/.test(css),
  "Shell.tsx and styles.css",
)
const navLabel = rule(".nav-label")
const navSvg = rule(".nav svg")
check(
  "the menu labels are semibold and the icon strokes are 1.75",
  /font-weight:\s*600/.test(navLabel) && /stroke-width:\s*1\.75px/.test(navSvg),
  "styles.css",
)
check(
  "the rail is a solid #121212 surface with a 1dp right edge",
  /\.shell > \.rail,[\s\S]{0,500}?background: #121212;[\s\S]{0,200}?border-right: 1px solid rgba\(255, 255, 255, 0\.10\)/.test(css),
  "styles.css",
)
check(
  "the bottom group is the rail's own solid panel: Settings, the profile name and the clock",
  /\.shell > \.rail \.rail-utility \{[\s\S]{0,300}?background: #121212/.test(css) &&
    /\.shell > \.rail \.rail-profile-name \{ display: none;/.test(css) &&
    /\.shell > \.rail:hover \.rail-profile-name,[\s\S]{0,100}?display: block/.test(css) &&
    /\.shell > \.rail \.rail-clock \{ display: none;/.test(css) &&
    /\.shell > \.rail:hover \.rail-clock,[\s\S]{0,100}?display: block/.test(css),
  "styles.css",
)
check(
  "the active destination is a 3dp blue edge, a blue mark and a 16% blue pill",
  /\.shell > \.rail \.nav\.active::before \{[\s\S]{0,260}?width: 3px[\s\S]{0,160}?background: var\(--ds-blue\)/.test(css) &&
    /\.shell > \.rail:hover \.nav\.active,[\s\S]{0,160}?background: rgba\(0, 183, 255, 0\.16\)/.test(css) &&
    /\.shell > \.rail \.nav\.active \{ background: transparent; border: 0; box-shadow: none; color: var\(--ds-blue\)/.test(css),
  "styles.css",
)
check(
  "the See all action is a plain line of text, not a pill",
  /\.row-head \.see-all,\s*\n\.row-head \.see-all:hover,[\s\S]{0,400}?border: 0;[\s\S]{0,120}?background: none;/.test(css) &&
    /\.row-head \.see-all:hover,\s*\n\.row-head \.see-all:focus-visible,[\s\S]{0,200}?color: #fff;/.test(css),
  "styles.css",
)
check(
  "the field it dissolves into is mixed from the picture's own colours",
  /radial-gradient\(\s*120% 100% at 4% 4%/.test(field) &&
    /rgba\(var\(--art-r\), var\(--art-g\), var\(--art-b\), 0\.94\)/.test(field) &&
    /rgba\(var\(--art-alt-r\), var\(--art-alt-g\), var\(--art-alt-b\), 0\.72\)/.test(field) &&
    /rgba\(var\(--art-mute-r\), var\(--art-mute-g\), var\(--art-mute-b\), 0\.3\)/.test(field) &&
    /rgb\(var\(--art-dark-r\) var\(--art-dark-g\) var\(--art-dark-b\)\) 100%/.test(field) &&
    // No fixed hue anywhere in the field: every colour in it is a palette number.
    !/#[0-9a-f]{3,8}/i.test(field),
  "styles.css",
)
check(
  "the picture is feathered by the three asymmetric scrims",
  /linear-gradient\(90deg,\s*rgba\(18, 18, 18, 0\.96\) 0%,\s*rgba\(18, 18, 18, 0\.96\) 26%,\s*rgba\(18, 18, 18, 0\.65\) 46%,\s*rgba\(18, 18, 18, 0\) 68%\)/.test(scrims) &&
    /linear-gradient\(0deg,\s*#121212 0%,\s*#121212 12%,\s*rgba\(18, 18, 18, 0\) 45%\)/.test(scrims) &&
    /linear-gradient\(180deg,\s*rgba\(18, 18, 18, 0\.70\) 0%,\s*rgba\(18, 18, 18, 0\) 18%\)/.test(scrims) &&
    /radial-gradient\([\s\S]{0,80}?rgba\(var\(--hero-accent-r\), var\(--hero-accent-g\), var\(--hero-accent-b\), 0\.06\)/.test(scrims),
  "styles.css",
)
check(
  "a title change turns two painted sheets over instead of animating the palette",
  // Nothing on the cinematic stage animates a palette number any more: that is a repaint of every
  // gradient that reads it, once per frame, for the length of the fade.
  !/\.stage\.art-dynamic[^{]*\{[^}]*transition:[^}]*--art-/.test(css) &&
    // Each sheet is a whole surface painted from one frame's palette, and the fade is one opacity
    // - the one property in it the compositor owns.
    /transition:\s*opacity 0\.9s ease-in-out/.test(sheet) &&
    /\.stage-sheet\.is-front \{ opacity: 1; \}/.test(css) &&
    // One pair per surface - the field and the lower ramp - each with a front.
    (stage.match(/sheets\.painted\.map\(/g) || []).length === 2 &&
    ["field", "ramp"].every((surface) => stage.includes(`stage-sheet stage-${surface} is-front`)) &&
    // The field's two sheets are opaque, so the incoming one is painted while it is invisible and
    // the outgoing one is only dropped once it is covered: the page's ink never shows through the
    // pair mid-fade.
    /\.stage-field:not\(\.is-front\) \{ transition: opacity 0\.2s linear 0\.9s; \}/.test(css) &&
    /transition:\s*none/.test(dynamicScrim) &&
    /prefers-reduced-motion[\s\S]{0,700}?\.stage-sheet,/.test(css) &&
    /prefers-reduced-motion[\s\S]{0,700}?\.stage\.art-dynamic \.stage-img \{ transition: none !important; \}/.test(css),
  "styles.css and Stage.tsx",
)
const copyText = rule(".hero.stage-copy .hero-copy,\n.detail-hero.stage-copy .hero-copy,\n.detail-hero.stage-copy .detail-copy")
/* A hero's copy is read from the navigation's own dark glass, one pane around the title, its facts,
   its description and its buttons - so a neon or nearly white frame can no longer wash any of it
   out. The copy's column keeps no fill of its own; the pane inside it is what carries the ink. */
const glass = rule(".hero-glass")
check(
  "the hero's copy is read from the navigation's dark glass, not from the picture",
  /background: rgba\(18, 18, 18, 0\.74\)/.test(glass) &&
    /backdrop-filter: blur\(18px\)/.test(glass) &&
    /border: 1px solid rgba\(255, 255, 255, 0\.14\)/.test(glass) &&
    /border-radius: 22px/.test(glass) &&
    /width: min\(460px, 100%\)/.test(glass) &&
    /padding: 16px 20px/.test(glass) &&
    !/background:/.test(copyText),
  "styles.css",
)
check(
  "the page under the hero is the flat #121212 shelf, not a second wash",
  /\.stage\.art-dynamic \{[\s\S]{0,100}?background: #121212/.test(css) &&
    /\.stage\.art-dynamic \.stage-ambient,\s*\n\.stage\.art-dynamic \.stage-scrim \{\s*\n\s*display: none;/.test(css),
  "styles.css",
)
check(
  "the cinematic background trailer plays inside the picture's frame, not over it",
  /left:\s*0/.test(rule(".stage.art-dynamic .stage-reel")) &&
    /width:\s*100%/.test(rule(".stage.art-dynamic .stage-reel")) &&
    /object-fit:\s*cover/.test(rule(".stage.art-dynamic .stage-reel")) &&
    /object-position:\s*var\(--art-focus-x\) var\(--art-focus-y\)/.test(rule(".stage.art-dynamic .stage-reel")) &&
    /(<div className="stage-art">|<div className=\{[^}]*"stage-art[^}]*\}>)[\s\S]{0,3000}<StageReel/.test(stage),
  "styles.css and Stage.tsx",
)
check(
  "every page that still uses the house stage keeps the fixed brand surface",
  /const CINEMA_LOOK: StageLook = \{[\s\S]{0,160}?dynamic:\s*false/.test(stage) &&
    ["Library.tsx", "Favorites.tsx", "WorthWatching.tsx"].every((page) =>
      /useCinemaStage\(/.test(readFileSync(`src/pages/${page}`, "utf8")),
    ) &&
    !/useDynamicCinemaStage/.test(stage),
  "Stage.tsx and the pages that use it",
)
check(
  "the accent is clamped so it reads on the page and under either ink",
  /const FALLBACK_HERO_ACCENT: RGB = \[14, 165, 233\]/.test(accentLib) &&
    /const DARK_SURFACE: RGB = \[18, 18, 18\]/.test(accentLib) &&
    /contrastRatio\(color, DARK_SURFACE\) < 3/.test(accentLib) &&
    /Math\.max\(darkContrast, whiteContrast\) < 4\.5/.test(accentLib),
  "heroAccent.ts",
)

// --------------------------------------------------------------------------- the wash over it

/* One lower ramp is stated for the pages that are not lit by their own artwork; the cinematic
   pages paint the same ramp as two sheets. Both are built only from palette numbers. */
const scrim = rule(".stage-scrim")
const heroScrim = rule(".stage.pace-cinema .stage-scrim")
const dynamicScrimRule = rule(".stage.art-dynamic .stage-scrim")
const focusScrim = rule(".stage.pace-focus .stage-scrim")
check(
  "the shared lower wash is one palette ramp, not a fixed gradient",
  /background:/.test(scrim) &&
    /rgba\(var\(--art-r\), var\(--art-g\), var\(--art-b\)/.test(scrim) &&
    /rgb\(var\(--art-deep-r\) var\(--art-deep-g\) var\(--art-deep-b\)\) 100%/.test(scrim) &&
    !/#[0-9a-f]{3,8}/i.test(scrim.replace(/background:|linear-gradient|radial-gradient/g, "")),
  "styles.css",
)
check(
  "the cinematic page resolves into the fixed brand ink rather than a sampled colour",
  /--scrim-art-at: 62%/.test(heroScrim) &&
    /background:[\s\S]{0,600}?#121212 72%/.test(heroScrim) &&
    /background:\s*none/.test(dynamicScrimRule) &&
    /transition:\s*none/.test(dynamicScrimRule) &&
    !/background:/.test(focusScrim),
  "styles.css",
)
/* The picture leaves the screen through the wash rather than at an edge: the artwork's own mask
   fades out over the lower half of the frame and the ramp under it reaches the artwork's deep
   shade before the rows, which is what keeps the hero and the content below it on one picture. */
check(
  "the primary action is brand orange with white ink",
  /\.btn-primary,\s*\n\.hero \.actions \.btn-primary \{[\s\S]{0,400}?background: linear-gradient\(90deg, #ff8a00 0%, #ff6b00 100%\);[\s\S]{0,200}?color: #ffffff;/.test(css),
  "styles.css",
)
check(
  "the active navigation pill and carousel dot take brand blue",
  /\.nav\.active \{[\s\S]{0,300}?background: rgba\(0, 183, 255, 0\.18\);[\s\S]{0,200}?box-shadow: inset 0 0 0 1px rgba\(0, 183, 255, 0\.55\);/.test(css) &&
    /\.hero-carousel \.carousel-dot\.on \{[\s\S]{0,160}?background: #00b7ff/.test(css),
  "styles.css",
)
check(
  "the category eyebrow is a brand-blue badge with visible ink",
  /\.hero\.stage-copy \.eyebrow \{[\s\S]{0,400}?background: #00b7ff;[\s\S]{0,200}?-webkit-text-fill-color: #061018;/.test(css),
  "styles.css",
)
check(
  "the hero keeps the exact open scrim stops over a full-brightness picture",
  /\.hero-carousel\.cinema::before \{[\s\S]{0,700}?rgba\(18, 18, 18, 0\.88\) 22%[\s\S]{0,200}?rgba\(18, 18, 18, 0\.42\) 38%[\s\S]{0,200}?rgba\(18, 18, 18, 0\) 54%/.test(css) &&
    /rgba\(18, 18, 18, 0\.45\) 0%, rgba\(18, 18, 18, 0\) 12%/.test(css) &&
    /#121212 0%, #121212 8%, rgba\(18, 18, 18, 0\) 30%/.test(css) &&
    /\.stage\.pace-cinema \.stage-img \{ filter: none; \}/.test(css),
  "styles.css",
)
check(
  "the page's own ink remains the fallback where there is no artwork",
  /--bg: #121212/.test(css) && /--bg-rgb: 18, 18, 18/.test(css) && /background:\s*var\(--bg\)/.test(css),
  "styles.css",
)
/* The cinematic rows stand on the picture rather than under it, so the ramp ends in the deep tone
   read from the artwork itself instead of the app's ink - a different near-black for every title,
   dark enough for a poster's caption and never a stripe. */
check(
  "and the rows below the hero stand on the same flat ink the scrim resolves to",
  /background: #121212/.test(dynamic) &&
    /linear-gradient\(0deg,\s*#121212 0%,\s*#121212 12%/.test(scrims) &&
    /display: none/.test(dynamicScrim),
  "styles.css",
)
check(
  "no second full-width wash darkens the artwork",
  !/linear-gradient\(90deg/.test(rule(".stage-scrim")) &&
    !/linear-gradient\(90deg/.test(rule(".hero::before,\n.detail-hero::before")) &&
    /linear-gradient\(180deg/.test(rule(".hero::before,\n.detail-hero::before")),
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
/* A card names its title in type. A wordmark - a title's name in its own artwork - is a hero's and
   a title page's head, set at the size it was drawn for; under a poster it is smaller than the name
   it replaces, so the rows do not draw one. This assertion keeps the option from creeping back into
   a card. */
const cardSource = readFileSync("src/components/Cards.tsx", "utf8")
check(
  "a row card names its title in type, never with a wordmark",
  /className="card-title"/.test(cardSource) &&
    /\{title\}/.test(cardSource) &&
    !/card-logo|logoSrc|preferLogos|showLogo|seriesLogo/.test(cardSource) &&
    // The wordmark renderer still exists for the hero and the page heads.
    /export function TitleLogo/.test(readFileSync("src/components/Title.tsx", "utf8")),
  "Cards.tsx and Title.tsx",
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

// --------------------------------------------------------------------------- the rating picker

/* Gold belongs to a chosen score, not to the control around it. The picker's buttons and numbers
   stay in the ordinary muted control colour, while the filled (and hovered) stars alone turn gold.
   The round Rate button beside a title keeps the same ordinary border as its siblings: a title that
   already has a score must not turn that whole button gold. */
const ratingStar = rule(".rating-star")
check(
  "the rating picker tints its stars, not its numbers or buttons",
  /color: var\(--muted\)/.test(ratingStar) &&
    /color: var\(--faint\); \}/.test(rule(".rating-star .star")) &&
    /\.rating-star\.on \.star,\s*\n\.rating-star:hover \.star \{ color: var\(--star\); \}/.test(css) &&
    !/\n\.rating-star\.on\s*\{/.test(css) &&
    !/\.rating-action\.on/.test(css),
  "styles.css",
)

console.log(failures === 0 ? "\nAll look checks passed." : `\n${failures} check(s) failed.`)
if (failures > 0) throw new Error(`${failures} check(s) failed`)
