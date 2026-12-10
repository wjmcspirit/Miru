/**
 * Where an artwork keeps its subject, as a background position - the one framing mechanism every
 * surface that crops a picture reads.
 *
 * The server records no focal point, so a frame is read from its own shape: a very wide still is
 * held on its middle, a 16:9 frame a little right of centre, and a squarer frame further right
 * again, where a portrait-ish still puts its faces. The vertical reading is deliberately a step
 * below the top edge rather than at it: a picture whose subject stands high in its own frame is the
 * one that disappears under the navigation when the frame is cropped to the screen, so the frame is
 * held lower and the head stays in the picture. The pages whose top is the picture also start the
 * artwork below the rail (see `.stage-art` in the stylesheet), so no reading can put a subject
 * behind the navigation.
 *
 * A reading is cached by URL, so a picture already read is never measured twice and a title
 * turned away from and back keeps the place it had. A frame that needs a point of its own is held
 * by the `--art-focus-x` and `--art-focus-y` variables on its own layer - the stage writes them
 * from this reading, so a one-off frame can state its own without changing how every other frame
 * is read. No pixel work, no detection library: the shape is the only information the server
 * gives, and it is enough for a sensible default.
 */
export interface ArtFocus {
  x: number
  y: number
}

/** The frame's place when an artwork has no shape to read (or has not loaded): right of centre and
 *  a step below the top edge. */
export const DEFAULT_ART_FOCUS: ArtFocus = { x: 58, y: 34 }

const reads = new Map<string, ArtFocus>()

/** Read a frame's subject position from its own shape. */
function shapeFocus(width: number, height: number): ArtFocus {
  if (!width || !height) return DEFAULT_ART_FOCUS
  const ratio = width / height
  if (ratio >= 1.85) return { x: 52, y: 38 }
  if (ratio >= 1.6) return { x: 58, y: 34 }
  if (ratio >= 1.3) return { x: 62, y: 30 }
  return { x: 66, y: 26 }
}

/** The point a decoded frame is held at: the reading of its shape, kept by URL. */
export function artworkFocus(image: HTMLImageElement, src?: string): ArtFocus {
  const key = src || image.currentSrc || image.src
  if (key) {
    const read = reads.get(key)
    if (read) return read
  }
  const focus = shapeFocus(image.naturalWidth, image.naturalHeight)
  if (key) reads.set(key, focus)
  return focus
}
