import { memo, useEffect, useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { rememberCard } from "../lib/focusItems"
import { criticLabel, episodeCode, isInProgress, progressPct, remainingLabel } from "../lib/format"
import { artWidth, primarySrc, resumeArtwork, seriesPosterSrc, thumbSrc } from "../lib/images"
import type { HomeCardSize, Item } from "../lib/types"
import { CheckIcon } from "./Icons"
import { MetaText } from "./Meta"
import { usePrefs } from "../session"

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
        <img className="ph-mark" src="/brand/supplied/tuvo-logo-icon.png" alt="" />
        {label ? <span className="ph-title">{label}</span> : null}
      </div>
    )
  }
  // Decode off the UI thread and let the browser request offscreen library posters only as needed.
  return (
    <img
      key={chosen}
      src={chosen}
      alt={alt}
      className={className ? `${className}${step > 0 ? " is-fallback" : ""}` : undefined}
      draggable={false}
      loading={loading ?? "lazy"}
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
  seriesArt?: boolean
  heading?: string
  detail?: string
}) {
  const { prefs } = usePrefs()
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
  // A card names its title in type, always. A wordmark is a hero's treatment and a title page's
  // head - at a row's size it is smaller than the name it replaces and reads as decoration rather
  // than a title, so the rows use type and the server's logos stay with the hero and page heads
  // (`TitleLogo`).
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

  rememberCard(item)
  return (
    <Link
      className={`card ${frame}${heading !== undefined ? " labeled" : ""}`}
      data-stage=""
      data-item-id={item.Id}
      to={href}
    >
      <span className="card-art">
        {/* Offscreen cards stay lazy so a large library does not flood the TV with image requests. */}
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

/**
 * A Continue watching card: one resume, painted from the series or film that owns the episode.
 *
 * The chain is the artwork the card may paint, in order: the owner's landscape title card, then
 * its backdrop with the wordmark laid over the corner, then its poster over a blurred dark fill.
 * An episode's own still is never in the chain, so a frame grab can never stand in for a show's
 * key art. The copy under the card still belongs to the episode, and the bar is the viewer's own
 * position in it.
 */
export const ResumeCard = memo(function ResumeCard({
  item,
  parent,
  layout,
  href,
  size = "medium",
  heading,
  detail,
  upNext = false,
}: {
  item: Item
  parent: Item | null
  layout: "poster" | "wide"
  href: string
  size?: HomeCardSize
  heading: string
  detail: string
  /** An unwatched episode after a completed one: no bar, a blue Up Next pill. */
  upNext?: boolean
}) {
  const width = artWidth(layout, size)
  const { sources, logo } = resumeArtwork(item, parent, layout, width)
  const [step, setStep] = useState(0)
  // A new title, a new shape or a newly arrived parent is a new chain: start it at its first
  // picture rather than carrying the last title's step into this one.
  useEffect(() => setStep(0), [item.Id, layout, parent?.Id])
  const chosen = sources[Math.min(step, sources.length - 1)] || null
  const progress = progressPct(item)
  const showProgress = !upNext && isInProgress(item)
  rememberCard(item)
  return (
    <Link className={`card ${layout} labeled resume`} data-stage="" data-item-id={item.Id} to={href}>
      <span className={chosen ? `card-art resume-art kind-${chosen.kind}` : "card-art resume-art"}>
        {/* The poster fallback is centred and cropped, never stretched, and a blurred copy of the
            same picture fills the frame behind it with the page's ink. */}
        {chosen?.kind === "poster" ? (
          <img className="resume-blur" src={chosen.src} alt="" aria-hidden="true" draggable={false} />
        ) : null}
        {chosen ? (
          <img
            key={chosen.src}
            className="resume-frame"
            src={chosen.src}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => setStep((value) => value + 1)}
          />
        ) : (
          <span className="resume-none" aria-hidden="true">M</span>
        )}
        {chosen?.kind === "backdrop" && logo ? <img className="resume-logo" src={logo} alt="" draggable={false} /> : null}
        {upNext ? <span className="up-next-pill">UP NEXT</span> : null}
        {showProgress && (
          <span className="progress" aria-hidden="true">
            <span style={{ width: `${progress}%` }} />
          </span>
        )}
      </span>
      <span className="card-copy">
        <span className="card-title">{heading}</span>
        <span className="card-sub">{detail}</span>
      </span>
    </Link>
  )
})
