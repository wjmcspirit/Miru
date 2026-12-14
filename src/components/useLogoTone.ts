import { useEffect, useState } from "react"

export type LogoTone = "light" | "dark" | null

const cache = new Map<string, LogoTone>()

/** Reads a wordmark's own brightness so a card can keep its real colours instead of a flat white
 * silhouette: detailed logos turn into an unreadable blob when every pixel is forced white. */
export function useLogoTone(src: string | null): LogoTone {
  const [tone, setTone] = useState<LogoTone>(() => (src ? cache.get(src) ?? null : null))
  useEffect(() => {
    if (!src) {
      setTone(null)
      return
    }
    const known = cache.get(src)
    if (known !== undefined) {
      setTone(known)
      return
    }
    let closed = false
    const image = new Image()
    image.onload = () => {
      let result: LogoTone = null
      try {
        const w = 48
        const h = Math.max(1, Math.round((48 * image.naturalHeight) / Math.max(1, image.naturalWidth)))
        const canvas = document.createElement("canvas")
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext("2d")
        if (ctx) {
          ctx.drawImage(image, 0, 0, w, h)
          const data = ctx.getImageData(0, 0, w, h).data
          let sum = 0
          let weight = 0
          for (let i = 0; i < data.length; i += 4) {
            const a = data[i + 3] / 255
            if (a < 0.2) continue
            sum += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) * a
            weight += a
          }
          if (weight > 0) result = sum / weight / 255 < 0.42 ? "dark" : "light"
        }
      } catch {
        result = null
      }
      cache.set(src, result)
      if (!closed) setTone(result)
    }
    image.onerror = () => {
      cache.set(src, null)
    }
    image.src = src
    return () => {
      closed = true
    }
  }, [src])
  return tone
}
