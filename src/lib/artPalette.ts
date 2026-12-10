/**
 * The colours a backdrop is read for.
 *
 * A featured title's picture is the page's own light: the backdrop is drawn on the right of the
 * screen, and the surface it dissolves into - to its left and under the rows - is mixed from the
 * colours in the picture itself rather than from the app's ink or a fixed gradient. Reading them
 * from the picture is what makes a red title light the page red, a green one green, and a dark one
 * stay dark, instead of every hero sharing one brand-tinted wash.
 *
 * Five colours come out of one read:
 *   - `dominant`: the hue the picture is mostly made of, at a depth that can light a page;
 *   - `secondary`: the strongest hue a sixth of the circle away from it, so the ambient has two
 *     colours in it rather than one flooded field;
 *   - `muted`: the colour of the picture's own quiet pixels - the grey it is tinted with - so the
 *     middle of the page is a reading rather than a formula;
 *   - `dark`: the far side of the dominant hue, deep - the colour the lower page falls into;
 *   - `deep`: near-black tinted with the dominant hue, the floor the ramp lands on.
 *
 * Every colour is returned subdued on purpose: it is a background for white text, not a poster.
 */
export type RGB = [number, number, number]

export interface ArtPalette {
  dominant: RGB
  secondary: RGB
  muted: RGB
  dark: RGB
  deep: RGB
}

/** How the picture is sampled: small enough to be free, wide enough to keep a hue's identity. */
const SAMPLE_WIDTH = 64
const SAMPLE_HEIGHT = 36
/** Twelve 30-degree buckets: enough to tell an orange frame from a red one, few enough to be stable. */
const HUE_BUCKETS = 12
/** Under this much saturated weight the picture is read as monochrome and kept as its own light. */
const MIN_COLOUR_WEIGHT = 0.5

function clamp(value: number, low: number, high: number) {
  return Math.min(high, Math.max(low, value))
}

/** The shorter way round the colour wheel between two hues, in degrees. */
export function hueDistance(left: number, right: number) {
  const turn = Math.abs(left - right) % 360
  return turn > 180 ? 360 - turn : turn
}

export function hslToRgb(hue: number, saturation: number, lightness: number): RGB {
  const h = ((hue % 360) + 360) % 360
  const s = clamp(saturation, 0, 1)
  const l = clamp(lightness, 0, 1)
  const chroma = (1 - Math.abs(2 * l - 1)) * s
  const prime = h / 60
  const second = chroma * (1 - Math.abs((prime % 2) - 1))
  let red = 0
  let green = 0
  let blue = 0
  if (prime < 1) [red, green, blue] = [chroma, second, 0]
  else if (prime < 2) [red, green, blue] = [second, chroma, 0]
  else if (prime < 3) [red, green, blue] = [0, chroma, second]
  else if (prime < 4) [red, green, blue] = [0, second, chroma]
  else if (prime < 5) [red, green, blue] = [second, 0, chroma]
  else [red, green, blue] = [chroma, 0, second]
  const lift = l - chroma / 2
  return [Math.round((red + lift) * 255), Math.round((green + lift) * 255), Math.round((blue + lift) * 255)]
}

export function rgbToHsl(red: number, green: number, blue: number) {
  const r = red / 255
  const g = green / 255
  const b = blue / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const lightness = (max + min) / 2
  const chroma = max - min
  if (chroma === 0) return { h: 0, s: 0, l: lightness }
  const s = chroma / (1 - Math.abs(2 * lightness - 1))
  let h = 0
  if (max === r) h = ((g - b) / chroma) % 6
  else if (max === g) h = (b - r) / chroma + 2
  else h = (r - g) / chroma + 4
  return { h: ((h * 60) + 360) % 360, s, l: lightness }
}

/**
 * Read a palette out of raw RGBA pixels.
 *
 * Pure on purpose: the browser hands it a canvas read and the checks hand it drawn frames, so the
 * reading itself is testable without a canvas. Weighting is what keeps the result honest -
 * saturated pixels count for more than grey ones, pixels on the artwork's own side of the frame
 * count for more than the side the copy covers, and a pixel's lightness lifts a hue rather than
 * deciding alone.
 */
export function paletteFromPixels(pixels: ArrayLike<number>, width: number, height: number): ArtPalette | null {
  if (!(width > 0) || !(height > 0) || pixels.length < width * height * 4) return null
  const buckets = Array.from({ length: HUE_BUCKETS }, () => ({ r: 0, g: 0, b: 0, weight: 0, lushness: 0 }))
  // The pixels with almost no colour in them: not nothing, but the grey the picture is tinted
  // through, which is exactly the muted colour the page's middle is made of.
  const quiet = { r: 0, g: 0, b: 0, weight: 0 }
  let colourWeight = 0
  let lightSum = 0
  let lightWeight = 0
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4
      const r = pixels[at]
      const g = pixels[at + 1]
      const b = pixels[at + 2]
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      const lightness = (0.299 * r + 0.587 * g + 0.114 * b) / 255
      // Near-black and near-white say nothing about a hue, and a very grey pixel would drag every
      // average towards the middle of the wheel: both still count towards the picture's own light.
      if (max >= 24) {
        lightSum += lightness
        lightWeight += 1
      }
      if (max < 24 || min > 236) continue
      const saturation = max === 0 ? 0 : (max - min) / max
      if (saturation < 0.14) {
        if (lightness > 0.05 && lightness < 0.85) {
          const weight = 0.3 + lightness
          quiet.r += r * weight
          quiet.g += g * weight
          quiet.b += b * weight
          quiet.weight += weight
        }
        continue
      }
      // The right of the frame is the picture the viewer looks at; the left is under the copy and
      // the darkest part of the wash, so its colour is a hint rather than the page's light - a vivid
      // left edge the viewer never sees must not decide what colour the page is.
      const side = x >= width / 2 ? 1 : 0.35
      const weight = Math.pow(saturation, 1.6) * (0.35 + lightness) * side
      const bucket = Math.min(HUE_BUCKETS - 1, Math.floor((rgbToHsl(r, g, b).h / 360) * HUE_BUCKETS))
      const slot = buckets[bucket]
      slot.r += r * weight
      slot.g += g * weight
      slot.b += b * weight
      slot.weight += weight
      slot.lushness += saturation * weight
      colourWeight += weight
    }
  }
  const averageLight = lightWeight > 0 ? lightSum / lightWeight : 0.24
  if (colourWeight < MIN_COLOUR_WEIGHT) {
    // A frame with nothing above the black gate - a black title card, a fade to black - has no
    // light to give. No palette is returned, so the page keeps its own ink rather than being
    // lifted into a grey the artwork never had.
    if (lightWeight === 0) return null
    // A monochrome picture is kept as its own light rather than tinted with a hue it does not have:
    // black-and-white artwork ends the page in its own grey.
    const light = clamp(0.10 + averageLight * 0.22, 0.10, 0.26)
    return {
      dominant: grey(light),
      secondary: grey(light * 0.78),
      muted: grey(light * 0.92),
      dark: grey(light * 0.36),
      deep: grey(light * 0.18),
    }
  }
  const filled = buckets
    .map((slot, index) => ({ ...slot, hue: ((index + 0.5) * 360) / HUE_BUCKETS }))
    .filter((slot) => slot.weight > 0)
    .sort((left, right) => right.weight - left.weight)
  const dominant = filled[0]
  const first = {
    h: rgbToHsl(dominant.r / dominant.weight, dominant.g / dominant.weight, dominant.b / dominant.weight).h,
    s: clamp(dominant.lushness / dominant.weight, 0.2, 0.9),
  }
  // The second colour is the strongest bucket at least a sixth of the circle away, so the ambient
  // has two hues in it. A picture of one hue has none to give: its second colour is its own hue a
  // step to the cool side, which is what a lighter or shaded part of the same frame would be.
  const apart = filled.find((slot) => hueDistance(slot.hue, first.h) >= 45)
  const second = apart
    ? {
        h: rgbToHsl(apart.r / apart.weight, apart.g / apart.weight, apart.b / apart.weight).h,
        s: clamp(apart.lushness / apart.weight, 0.18, 0.8),
      }
    : { h: first.h - 28, s: first.s * 0.7 }
  // Depth is kept relative to the picture: a dark frame lights a dark page, a bright one a warm
  // one. Nothing is allowed to reach the lightness where white copy would stop being readable.
  const dominantLight = clamp(0.10 + averageLight * 0.26, 0.13, 0.3)
  const secondaryLight = clamp(dominantLight * 0.78, 0.1, 0.23)
  // The muted colour is the picture's own quiet pixels when it has any: grey artwork gives grey
  // back, a warm picture gives the warm grey its shadows are made of. A picture with no quiet
  // pixels has no quiet colour to give, and the dominant hue is used with its colour taken out.
  const quietColour = quiet.weight > 0.4 ? rgbToHsl(quiet.r / quiet.weight, quiet.g / quiet.weight, quiet.b / quiet.weight) : null
  return {
    dominant: hslToRgb(first.h, clamp(first.s * 1.08, 0.22, 0.66), dominantLight),
    secondary: hslToRgb(second.h, clamp(second.s, 0.22, 0.6), secondaryLight),
    muted: quietColour
      ? hslToRgb(quietColour.h, clamp(quietColour.s, 0.04, 0.2), clamp(quietColour.l * 0.6, 0.08, 0.22))
      : hslToRgb(first.h, 0.18, dominantLight * 0.9),
    dark: hslToRgb(first.h + 180, 0.4, clamp(dominantLight * 0.42, 0.055, 0.12)),
    deep: hslToRgb(first.h, 0.32, clamp(dominantLight * 0.22, 0.03, 0.07)),
  }
}

function grey(lightness: number): RGB {
  const value = Math.round(clamp(lightness, 0, 1) * 255)
  return [value, value, value]
}

/** The palette the stage starts from before a picture has been read: the page's own ink. It is the
 * same ink the stylesheet's `@property` initials and the stage's own fallbacks state, so there is
 * one colour for "nothing read yet" rather than three that nearly agree. */
export const DEFAULT_PALETTE: ArtPalette = {
  dominant: [9, 9, 11],
  secondary: [9, 9, 11],
  muted: [9, 9, 11],
  dark: [9, 9, 11],
  deep: [9, 9, 11],
}

/** Read the palette of a picture that has already decoded. Never throws: a frame it cannot read
 * gives no palette, and the caller keeps the colour it already had rather than guessing. */
export function paletteFromImage(image: HTMLImageElement): ArtPalette | null {
  try {
    const canvas = document.createElement("canvas")
    canvas.width = SAMPLE_WIDTH
    canvas.height = SAMPLE_HEIGHT
    const context = canvas.getContext("2d", { willReadFrequently: true })
    if (!context) return null
    context.drawImage(image, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT)
    const { data } = context.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT)
    return paletteFromPixels(data, SAMPLE_WIDTH, SAMPLE_HEIGHT)
  } catch {
    // A picture the page is not allowed to read (no CORS header, a decode it never finished) is
    // simply not read: the page keeps the palette it had rather than guessing at one.
    return null
  }
}

/**
 * Palettes read this session, by the artwork's URL.
 *
 * The cache is written and read by the stage itself: the frame it has just decoded is read once
 * and remembered under that frame's URL, and a picture the viewer turns back to is answered from
 * here without a second canvas read. It is bounded because a session browses a library, not a
 * screenful of it.
 */
const palettes = new Map<string, ArtPalette>()

export function rememberedPalette(url: string): ArtPalette | null {
  return palettes.get(url) || null
}

export function rememberPalette(url: string, palette: ArtPalette) {
  palettes.set(url, palette)
  if (palettes.size > 48) {
    const oldest = palettes.keys().next().value
    if (oldest !== undefined) palettes.delete(oldest)
  }
}
