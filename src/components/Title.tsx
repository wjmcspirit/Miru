import { useEffect, useRef, useState } from "react"
import { logoSrc, probeLogoSrc } from "../lib/images"
import type { Item } from "../lib/types"
import { usePrefs } from "../session"
import { usePageVisible } from "./Stage"

/** Backoff after a logo request comes back empty. The server fetches wordmarks in the background;
 * a page opened while its title is still in that queue should pick the wordmark up without a
 * visit. The burst covers the usual download, then the watch settles to once every five minutes
 * while this title is the one on screen. */
const RETRY_DELAYS = [1200, 2500, 5000, 10_000, 20_000, 30_000, 30_000, 30_000, 30_000, 30_000, 30_000, 30_000, 30_000]
const RETRY_TAIL_MS = 5 * 60_000
const PROBE_TIMEOUT_MS = 10_000
const VISIBLE_TIMEOUT_MS = 30_000

/** A retry gets its own URL so a cached 404 cannot stand in for a wordmark that has since arrived. */
function retrySrc(src: string, attempt: number) {
  if (attempt === 0) return src
  return `${src}${src.includes("?") ? "&" : "?"}logo=${attempt}`
}

export function TitleLogo({ item }: { item: Item }) {
  const { prefs } = usePrefs()
  const visible = usePageVisible()
  const known = prefs.preferLogos ? logoSrc(item) : null
  const name = item.Type === "Episode" ? item.SeriesName || item.Name : item.Name
  const [attempt, setAttempt] = useState(0)
  const [failed, setFailed] = useState(false)
  const [shown, setShown] = useState(Boolean(known))
  const [probing, setProbing] = useState(false)
  /** Once a tagged picture has failed, keep asking the untagged endpoint for this title. Returning
   * to the tag after a successful probe would make the same broken picture win again. */
  const [useProbe, setUseProbe] = useState(false)
  const image = useRef<HTMLImageElement | null>(null)
  // A title with no logo tag is not necessarily a title with no wordmark: the server may still be
  // downloading one. Ask the image endpoint without a tag, since that is the endpoint that will
  // begin answering the moment the file is there, even if this page's item was read too early.
  const probe = prefs.preferLogos ? probeLogoSrc(item) : null
  const candidate = known && !useProbe ? known : probe

  // A different title, or a logo tag that has just arrived on this one, starts the watch over.
  useEffect(() => {
    setAttempt(0)
    setFailed(false)
    setShown(Boolean(known))
    setProbing(false)
    setUseProbe(false)
  }, [item.Id, known, prefs.preferLogos])

  // A failed picture is not final while the page is open. Wait, then ask again with a fresh URL.
  // A probe that is still in flight owns the next attempt, so the timer never races it.
  useEffect(() => {
    if (!failed || !candidate || !visible || probing) return
    const delay = RETRY_DELAYS[attempt] ?? RETRY_TAIL_MS
    const timer = window.setTimeout(() => {
      setAttempt((current) => current + 1)
      setFailed(false)
    }, delay)
    return () => window.clearTimeout(timer)
  }, [attempt, candidate, failed, probing, visible])

  // While the name is in type, probe off-screen: a successful wordmark swaps the name for the
  // artwork without first drawing an empty image or its alt text.
  useEffect(() => {
    if (!candidate || shown || !visible) return
    let cancelled = false
    let timer = 0
    const request = new Image()
    const stop = () => {
      window.clearTimeout(timer)
      request.onload = null
      request.onerror = null
    }
    setProbing(true)
    timer = window.setTimeout(() => {
      if (cancelled) return
      cancelled = true
      stop()
      setProbing(false)
      setFailed(true)
    }, PROBE_TIMEOUT_MS)
    request.onload = () => {
      if (cancelled) return
      cancelled = true
      stop()
      setProbing(false)
      setFailed(false)
      setShown(true)
    }
    request.onerror = () => {
      if (cancelled) return
      cancelled = true
      stop()
      setProbing(false)
      setFailed(true)
    }
    request.src = retrySrc(candidate, attempt)
    return () => {
      cancelled = true
      stop()
    }
  }, [attempt, candidate, shown, visible])

  // A tagged picture that hangs never calls onError. Give it more time than a hidden probe, then
  // fall back to the untagged endpoint rather than leaving the name up forever.
  useEffect(() => {
    if (!candidate || !shown) return
    const timer = window.setTimeout(() => {
      if (image.current?.complete && image.current.naturalWidth > 0) return
      setUseProbe(true)
      setShown(false)
      setFailed(true)
    }, VISIBLE_TIMEOUT_MS)
    return () => window.clearTimeout(timer)
  }, [candidate, shown])

  if (!candidate || !shown) return <h1>{name || "Untitled"}</h1>
  const src = retrySrc(candidate, attempt)
  return (
    <img
      ref={image}
      className="logo-title"
      key={src}
      src={src}
      alt={name || "Title"}
      onError={() => {
        setUseProbe(true)
        setShown(false)
        setFailed(true)
      }}
    />
  )
}
