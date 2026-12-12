import type { HomeCardSize } from "./types"

/** The four measurements a landscape card shares across every Home shelf. */
export interface LandscapeCardSize {
  /** The card's outer width, before the focus scale. */
  width: number
  /** The artwork's height at the 16:9 shape. */
  height: number
  /** The artwork's corner radius. */
  radius: number
  /** The space between two cards in the strip. */
  gap: number
}

/** The poster widths stated by `.size-small`, `.size-medium` and `.size-large`. */
const POSTER_WIDTHS: Record<HomeCardSize, number> = { small: 132, medium: 168, large: 220 }
/** A landscape card is the poster turned on its side: 16:9 at the app's 1.78 ratio. */
const LANDSCAPE_RATIO = 1.78
/** The one card edge and strip gap the design system draws on every shelf. */
const CARD_RADIUS = 8
const CARD_GAP = 12

/**
 * The one landscape card size for a Home row. `Continue watching`, `Live TV` and every other row
 * switched to Landscape read this, so a size means the same width and height wherever it is used.
 * The height is the 16:9 height of the width rather than a second setting; a card cannot drift into
 * a different shape while its row changes size.
 */
export function getLandscapeCardSize(rowSize: HomeCardSize): LandscapeCardSize {
  const width = Math.round(POSTER_WIDTHS[rowSize] * LANDSCAPE_RATIO * 100) / 100
  return {
    width,
    height: Math.round(((width * 9) / 16) * 100) / 100,
    radius: CARD_RADIUS,
    gap: CARD_GAP,
  }
}
