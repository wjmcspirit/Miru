import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { Link } from "react-router-dom"
import { criticLabel, episodeCode, isInProgress, progressPct, remainingLabel } from "../lib/format"
import { artWidth, artworkDecoded, primarySrc, seriesPosterSrc, thumbSrc } from "../lib/images"
import type { HomeCardSize, Item } from "../lib/types"
import { CheckIcon } from "./Icons"
import { MetaText } from "./Meta"
import { usePrefs } from "../session"
import { useStageActions } from "./Stage"

/**
 * How long a card on the first screen waits for its artwork before it draws it as it arrives.
 *
 * The wait is a start rather than a lock: a decode that never lands - a picture the browser has not
 * been asked for yet, a window that is not painting at all - must not leave a shelf of cards hidden.
 * The artwork is drawn when the wait runs out, exactly as it was before the hold existed.
 */
const ART_SETTLE_MS = 600

/**
 * Hold a card's artwork back until it has decoded, when that card is already on the screen.
 *
 * A grid or a season row mounts its cards in one commit, and the artwork on the first screen starts
 * decoding in that same frame: an image rastered while its JPEG is still decoding is painted as an
 * empty box and only repainted when the decode lands, which on a shelf of posters reads as artwork
 * that never arrives. The cards that are on the screen when they mount wait for their own decode
 * (`artworkDecoded`) and then draw the picture in one go - the box is already the size the artwork
 * will be, so nothing moves when it does. Nothing is revealed by a frame that has to come back for
 * the picture afterwards.
 *
 * Cards below the fold are left alone: they are not on the screen yet, and their own `loading` rule
 * decides when they are asked for at all - holding them would only take the pictures a scrolled row
 * needs out of the browser's hands.
 */
function useFirstScreenArt(url: string | null, art: RefObject<HTMLImageElement | null>) {
  const [waiting, setWaiting] = useState(false)
  useLayoutEffect(() => {
    const image = art.current
    const box = image && url ? image.getBoundingClientRect() : null
    const onScreen = Boolean(box && box.bottom > 0 && box.top < window.innerHeight && box.right > 0 && box.left < window.innerWidth)
    if (!image || !onScreen) {
      setWaiting(false)
      return
    }
    let live = true
    const settle = () => {
      if (!live) return
      live = false
      window.clearTimeout(timer)
      setWaiting(false)
    }
    const timer = window.setTimeout(settle, ART_SETTLE_MS)
    setWaiting(true)
    void artworkDecoded(image).then(settle, settle)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [art, url])
  return waiting
}

export function MediaImage({
  src,
  fallback,
  placeholder,
  alt,
  label,
  className,
  loading,
}: {
  src: string | null
  fallback?: string | null
  placeholder?: ReactNode
  alt: string
  label?: string
  className?: string
  loading?: "eager" | "lazy"
}) {
  const [step, setStep] = useState(0)
  const chain = [src, fallback].filter((url, index, list): url is string => Boolean(url) && list.indexOf(url) === index)
  const chosen = chain[step] || null
  const art = useRef<HTMLImageElement | null>(null)
  // Artwork on the first screen is decoded before the card draws it: see `useFirstScreenArt`.
  const waiting = useFirstScreenArt(chosen, art)
  useEffect(() => setStep(0), [src, fallback])
  if (!chosen) {
    if (placeholder) {
      return (
        <div className={`ph ${className || ""}`} aria-hidden="true">
          {placeholder}
        </div>
      )
    }
    return (
      <div className={`ph ${className || ""}`} aria-hidden="true">
        <img className="ph-mark" src="/miru-m.png" alt="" />
        {label ? <span className="ph-title">{label}</span> : null}
      </div>
    )
  }
  // Every piece of artwork the app draws goes through here, and a poster is a few hundred kilobytes
  // of JPEG: decoded on the main thread, that is a frame the remote waits behind while the viewer
  // walks a row. `async` lets the browser decode it off that thread and paint the card as soon as it
  // is ready - the same thing the preloader asks for when it warms a backdrop (`lib/images.ts`),
  // asked for on the images the viewer actually sees. A card that is already on the screen settles
  // that decode before it draws at all (`useFirstScreenArt`), so its picture is never a box that has
  // to be painted a second time once the decode lands.
  return (
    <img
      key={chosen}
      ref={art}
      src={chosen}
      alt={alt}
      className={[className, waiting ? "art-waiting" : null].filter(Boolean).join(" ") || undefined}
      draggable={false}
      loading={loading}
      decoding="async"
      onError={() => setStep((value) => value + 1)}
    />
  )
}

export const PosterCard = memo(function PosterCard({
  item,
  layout,
  href,
  remaining = false,
  note = "",
  size = "medium",
  art = true,
  seriesArt = false,
  heading,
  detail,
}: {
  item: Item
  layout: "poster" | "wide"
  href: string
  remaining?: boolean
  note?: string
  size?: HomeCardSize
  art?: boolean
  seriesArt?: boolean
  heading?: string
  detail?: string
}) {
  const { prefs } = usePrefs()
  const { hover } = useStageActions()
  const release = useRef(0)
  const cancelHover = useRef<(() => void) | null>(null)
  useEffect(
    () => () => {
      window.clearTimeout(release.current)
      cancelHover.current?.()
    },
    [],
  )

  function point(item: Item | null) {
    cancelHover.current = hover(item)
  }

  function stayingOnCard(target: EventTarget | null) {
    return target instanceof Element && Boolean(target.closest("[data-stage]"))
  }

  function releaseArt(target: EventTarget | null) {
    if (stayingOnCard(target)) return
    window.clearTimeout(release.current)
    release.current = window.setTimeout(() => {
      const active = document.activeElement
      if (active instanceof Element && active.closest("[data-stage]")) return
      point(null)
    }, 0)
  }
  // Series artwork is a poster-only treatment. A row's selected shape still controls its frame:
  // landscape episode rows use the episode still, while poster rows can use the series poster.
  const useSeriesArt = seriesArt && layout === "poster"
  const frame = layout
  const width = artWidth(frame, size)
  const seriesImage = useSeriesArt ? seriesPosterSrc(item, width) : null
  const image = useSeriesArt ? seriesImage : frame === "wide" ? thumbSrc(item, width) : primarySrc(item, width)
  const progress = progressPct(item)
  // A card draws a bar exactly while the title is something to carry on with - the same rule
  // Continue watching and a title's own page ask - so the row and the page never disagree about
  // whether a card is part way through.
  const showProgress = isInProgress(item)
  const title = heading ?? item.Name ?? "Untitled"
  const showTitle = heading !== undefined || layout === "wide" || prefs.showTitles
  const subtitle = detail !== undefined ? detail : [
    note,
    note
      ? ""
      : item.Type === "Episode"
        ? [episodeCode(item), item.SeriesName].filter(Boolean).join("  ·  ")
        : item.Type === "Series"
          ? item.ProductionYear
            ? String(item.ProductionYear)
            : ""
          : item.Artists?.[0] || (item.ProductionYear ? String(item.ProductionYear) : ""),
    remaining ? remainingLabel(item) : "",
    criticLabel(item, false, prefs.ratings),
  ]
    .filter(Boolean)
    .join("  ·  ")

  return (
    <Link
      className={`card ${frame}${heading !== undefined ? " labeled" : ""}`}
      data-stage=""
      to={href}
      onMouseEnter={art ? () => point(item) : undefined}
      onMouseLeave={
        art
          ? (event) => {
              if (event.currentTarget === document.activeElement) return
              if (stayingOnCard(event.relatedTarget)) return
              point(null)
            }
          : undefined
      }
      onFocus={
        art
          ? () => {
              window.clearTimeout(release.current)
              point(item)
            }
          : undefined
      }
      onBlur={art ? (event) => releaseArt(event.relatedTarget) : undefined}
    >
      <span className="card-art">
        {/* Artwork is fetched as the card is drawn, not deferred: a card's strip is a clipped
            scroller, and a lazy image inside one is left unpainted until that strip is scrolled. A
            row is already a handful of titles at a bounded width (see `ART_WIDTH`), which is what
            keeps a page from asking for a library's worth of pictures. */}
        <MediaImage src={image} alt="" label={showTitle ? undefined : title} />
        {item.UserData?.Played && (
          <span className="played-mark">
            <CheckIcon />
          </span>
        )}
        {item.UserData?.UnplayedItemCount ? <span className="count-pill">{item.UserData.UnplayedItemCount}</span> : null}
        {showProgress && (
          <span className="progress" aria-hidden="true">
            <span style={{ width: `${progress}%` }} />
          </span>
        )}
      </span>
      {showTitle && (
        <span className="card-copy">
          <span className="card-title">{title}</span>
          {subtitle && (
            <span className="card-sub">
              <MetaText text={subtitle} />
            </span>
          )}
        </span>
      )}
    </Link>
  )
})
