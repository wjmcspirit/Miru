import { hslToRgb, rgbToHsl } from "./artPalette"
import type { ArtPalette, RGB } from "./artPalette"

export const FALLBACK_HERO_ACCENT: RGB = [14, 165, 233]

const DARK_SURFACE: RGB = [18, 18, 18]
const DARK_INK: RGB = [11, 15, 20]
const WHITE_INK: RGB = [255, 255, 255]
const VIBRANT_SATURATION = 0.24

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function linear(value: number) {
  const channel = value / 255
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
}

export function relativeLuminance([red, green, blue]: RGB) {
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
}

export function contrastRatio(left: RGB, right: RGB) {
  const a = relativeLuminance(left)
  const b = relativeLuminance(right)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function inkFor(color: RGB) {
  return contrastRatio(color, DARK_INK) >= contrastRatio(color, WHITE_INK) ? DARK_INK : WHITE_INK
}

/**
 * Keep the active artwork's hue, but lift or lower its lightness and saturation until it reads as
 * an accent on the app's dark surface and one of the two allowed button inks has WCAG AA contrast.
 */
export function heroAccent(palette: ArtPalette): { color: RGB; ink: RGB } {
  const dominant = rgbToHsl(...palette.dominant)
  const secondary = rgbToHsl(...palette.secondary)
  const source =
    dominant.s >= VIBRANT_SATURATION
      ? dominant
      : secondary.s >= VIBRANT_SATURATION
        ? secondary
        : null
  if (!source) return { color: FALLBACK_HERO_ACCENT, ink: inkFor(FALLBACK_HERO_ACCENT) }

  const saturation = clamp(source.s, 0.58, 0.84)
  const preferredLightness = clamp(source.l, 0.42, 0.76)
  let best: { color: RGB; ink: RGB; distance: number } | null = null
  for (let step = 28; step <= 90; step += 1) {
    const color = hslToRgb(source.h, saturation, step / 100)
    if (contrastRatio(color, DARK_SURFACE) < 3) continue
    const darkContrast = contrastRatio(color, DARK_INK)
    const whiteContrast = contrastRatio(color, WHITE_INK)
    if (Math.max(darkContrast, whiteContrast) < 4.5) continue
    const distance = Math.abs(step / 100 - preferredLightness)
    if (!best || distance < best.distance) {
      best = { color, ink: darkContrast >= whiteContrast ? DARK_INK : WHITE_INK, distance }
    }
  }
  return best
    ? { color: best.color, ink: best.ink }
    : { color: FALLBACK_HERO_ACCENT, ink: inkFor(FALLBACK_HERO_ACCENT) }
}
