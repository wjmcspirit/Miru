import { memo, useEffect, useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { criticLabel, episodeCode, isInProgress, progressPct, remainingLabel } from "../lib/format"
import { artWidth, logoSrc, primarySrc, seriesLogoSrc, seriesPosterSrc, thumbSrc } from "../lib/images"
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
        <img className="ph-mark" src="/miru-m.png" alt="" />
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
      className={className}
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
  showLogo = false,
  seriesLogo = false,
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
  showLogo?: boolean
  /** Draw the logo of the series an episode belongs to, for a card that names the series. */
  seriesLogo?: boolean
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
  // A wordmark is a title's name in its own type. It replaces the name on the card only where the
  // card is asked to draw one, and only while the title setting still draws captions at all; a
  // missing or unreadable wordmark leaves the card exactly as it was, with the name in type.
  const logoSizes = { maxWidth: artWidth(frame, size), maxHeight: 120 }
  const logo = showLogo && showTitle && prefs.preferLogos ? (seriesLogo ? seriesLogoSrc(item, logoSizes) : logoSrc(item, logoSizes)) : null
  const [failedLogo, setFailedLogo] = useState("")
  const drawLogo = logo !== null && failedLogo !== logo
  const name = drawLogo ? (
    <img
      className="card-logo"
      key={logo}
      src={logo}
      alt={title}
      draggable={false}
      loading="lazy"
      decoding="async"
      onError={() => setFailedLogo(logo)}
    />
  ) : (
    <span className="card-title">{title}</span>
  )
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
          {showLogo ? <span className="card-name">{name}</span> : name}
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
