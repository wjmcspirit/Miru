import type { ReactNode } from "react"

interface IconProps {
  size?: number
}

function Base({ size = 18, children }: IconProps & { children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}

export function HomeIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M4 11.5 12 5l8 6.5V20a1 1 0 0 1-1 1h-5v-5H10v5H5a1 1 0 0 1-1-1z" />
    </Base>
  )
}

/** A television: a channel's station bug when the guide has no network logo. */
export function TvIcon(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="3" y="6" width="18" height="13" rx="2.5" />
      <path d="M8 22h8M12 19v3M8 2l4 4 4-4" />
    </Base>
  )
}

export function HeartIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M12 20s-7-4.4-7-9a4 4 0 0 1 7-2 4 4 0 0 1 7 2c0 4.6-7 9-7 9z" />
    </Base>
  )
}

export function StarIcon({ size = 18, className }: IconProps & { className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <path
        d="m12 3.2 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function WorthIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="m12 3 1.5 5.5L19 10l-5.5 1.5L12 17l-1.5-5.5L5 10l5.5-1.5L12 3z" />
      <path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15zM5 3l.7 1.8L7.5 5.5l-1.8.7L5 8l-.7-1.8L2.5 5.5l1.8-.7L5 3z" />
    </Base>
  )
}

export function SearchIcon(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </Base>
  )
}

/**
 * A microphone, for the search screen's voice control: the recognizer the television already has,
 * opened for one search. Drawn with the same stroke and size as every other icon in the app.
 */
export function MicIcon(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0" />
      <path d="M12 18v3" />
    </Base>
  )
}

/**
 * The Settings destination: a gear, not the brightness dial it used to be drawn as.
 * The geometry is the conventional gear, drawn a little smaller than its own 24-unit
 * box so it sits at the same visual size as the other rail icons, and the strokes are
 * non-scaling so the rail's 1.7 weight is kept exactly.
 */
export function SettingsIcon(props: IconProps) {
  return (
    <Base {...props}>
      <g transform="translate(12 12) scale(0.85) translate(-12 -12)">
        <path
          vectorEffect="non-scaling-stroke"
          d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"
        />
        <circle vectorEffect="non-scaling-stroke" cx="12" cy="12" r="3" />
      </g>
    </Base>
  )
}

export function ServerIcon(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="4" y="4" width="16" height="6" rx="1.5" />
      <rect x="4" y="14" width="16" height="6" rx="1.5" />
      <path d="M7.2 7h.01M7.2 17h.01" />
    </Base>
  )
}

export function PlaybackIcon(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="12" cy="12" r="8" />
      <path d="M10.2 9.1 15 12l-4.8 2.9z" />
    </Base>
  )
}

export function SkipIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M4.5 7.2v9.6L11 12z" />
      <path d="M12 7.2v9.6L18.5 12z" />
    </Base>
  )
}

export function InfoIcon(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 11.2V16" />
      <path d="M12 8h.01" />
    </Base>
  )
}

export function TrailerIcon(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 4v16M17 4v16M3 8.5h4M3 12h4M3 15.5h4M17 8.5h4M17 12h4M17 15.5h4" />
    </Base>
  )
}

export function SeasonIcon(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="4" y="4" width="16" height="4.5" rx="1" />
      <rect x="4" y="10" width="16" height="4.5" rx="1" />
      <rect x="4" y="16" width="10" height="4.5" rx="1" />
    </Base>
  )
}

/** The extra destinations on a phone, where the bottom bar has room for one More tab. */
export function MoreIcon(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </Base>
  )
}

export function PlayIcon({ size = 18 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 5.5v13l11-6.5z" fill="currentColor" />
    </svg>
  )
}

export function PauseIcon({ size = 18 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 5h3.2v14H7zM13.8 5H17v14h-3.2z" fill="currentColor" />
    </svg>
  )
}

export function CheckIcon({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5 12 5 5 9-10" />
    </svg>
  )
}

/** Two ticks, for marking a whole season (or show) watched, as against one episode's single tick. */
export function CheckAllIcon({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m2 12.5 4.5 4.5 7-9" />
      <path d="m10.5 15.5 1.5 1.5 9-10" />
    </svg>
  )
}

export function ChevronIcon({ size = 16, direction = "left" }: IconProps & { direction?: "left" | "right" }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ transform: direction === "right" ? "scaleX(-1)" : undefined }}>
      <path d="m14.5 5-7 7 7 7" />
    </svg>
  )
}

export function VolumeIcon({ muted = false, size = 18 }: { muted?: boolean; size?: number }) {
  return (
    <Base size={size}>
      <path d="M4 10v4h3l4 3V7L7 10H4z" />
      {muted ? <path d="m16 10 4 4M20 10l-4 4" /> : <path d="M16 9.2a3.2 3.2 0 0 1 0 5.6" />}
    </Base>
  )
}

export function RewindIcon({ size = 26 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 7 3.5 12 8 17" />
      <path d="M4 12h9.5a5.5 5.5 0 1 1-1.6 3.9" />
    </svg>
  )
}

export function PreviousEpisodeIcon({ size = 24 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5.5 5h2.2v14H5.5z" fill="currentColor" />
      <path d="M19 5.5v13L9 12z" fill="currentColor" />
    </svg>
  )
}

export function NextEpisodeIcon({ size = 24 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M16.3 5h2.2v14h-2.2z" fill="currentColor" />
      <path d="M5 5.5v13L15 12z" fill="currentColor" />
    </svg>
  )
}

export function ForwardIcon({ size = 26 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m16 7 4.5 5L16 17" />
      <path d="M20 12H10.5a5.5 5.5 0 1 0 1.6 3.9" />
    </svg>
  )
}

export function CaptionsIcon({ size = 20 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2.5" y="5.5" width="19" height="13" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M7.2 10.2a2.1 2.1 0 0 0-1.6.7 2.3 2.3 0 0 0 0 2.2 2.1 2.1 0 0 0 1.6.7M13.6 10.2a2.1 2.1 0 0 0-1.6.7 2.3 2.3 0 0 0 0 2.2 2.1 2.1 0 0 0 1.6.7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

export function AudioIcon({ size = 20 }: IconProps) {
  return (
    <Base size={size}>
      <path d="M4 10v4h3l4 3V7L7 10H4z" />
      <path d="M16 8.4a4.4 4.4 0 0 1 0 7.2" />
      <path d="M18.4 6.2a7 7 0 0 1 0 11.6" />
    </Base>
  )
}

export function ChaptersIcon({ size = 20 }: IconProps) {
  return (
    <Base size={size}>
      <path d="M5 7h14M5 12h14M5 17h9" />
    </Base>
  )
}

export function FullscreenIcon({ size = 22 }: IconProps) {
  return (
    <Base size={size}>
      <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />
    </Base>
  )
}

export function LibraryIcon({ type, name, size = 18 }: { type?: string; name?: string; size?: number }) {
  const kind = (type || "").toLowerCase()
  const label = (name || "").toLowerCase()
  if (kind === "movies" || label === "movies") {
    return (
      <Base size={size}>
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="M8 5v14M16 5v14M3 9.5h5M3 14.5h5M16 9.5h5M16 14.5h5" />
      </Base>
    )
  }
  if (kind === "boxsets" || label === "collections" || label === "collection") {
    return (
      <Base size={size}>
        <rect x="8" y="9" width="12" height="11" rx="1.4" />
        <rect x="4" y="4" width="12" height="11" rx="1.4" />
      </Base>
    )
  }
  if (kind === "tvshows" || label === "shows" || label === "tv shows") {
    return (
      <Base size={size}>
        <rect x="3.5" y="6" width="17" height="12" rx="1.5" />
        <path d="M8 20h8" />
      </Base>
    )
  }
  if (type === "music" || type === "musicvideos") {
    return (
      <Base size={size}>
        <path d="M9 18V6l10-2v12" />
        <circle cx="7" cy="18" r="2.2" />
        <circle cx="17" cy="16" r="2.2" />
      </Base>
    )
  }
  if (type === "photos") {
    return (
      <Base size={size}>
        <rect x="4" y="5" width="16" height="14" rx="1.5" />
        <path d="m4 15 4.5-4 3.2 3 2.2-2L20 16" />
      </Base>
    )
  }
  if (type === "livetv") {
    return (
      <Base size={size}>
        <path d="M5 8h14v9H5z" />
        <path d="M8 8 12 4l4 4" />
      </Base>
    )
  }
  return (
    <Base size={size}>
      <rect x="4" y="4" width="16" height="16" rx="1.6" />
      <path d="M8 16.5 10.2 13l2 2.2 1.6-1.7L16.5 16" />
    </Base>
  )
}

export function ViewIcon(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="4" y="4" width="7" height="7" rx="1.2" />
      <rect x="13" y="4" width="7" height="7" rx="1.2" />
      <rect x="4" y="13" width="7" height="7" rx="1.2" />
      <rect x="13" y="13" width="7" height="7" rx="1.2" />
    </Base>
  )
}

export function GenreIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M4 8.5 12 4l8 4.5-8 4.5z" />
      <path d="m4 12.5 8 4.5 8-4.5" />
      <path d="m4 16.5 8 4.5 8-4.5" />
    </Base>
  )
}

export function ListIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <path d="M4 6h2M4 12h2M4 18h2" />
    </Base>
  )
}

export function SortIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M8 5v14M5 8l3-3 3 3M16 19V5M13 16l3 3 3-3" />
    </Base>
  )
}

export function FilterIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M4 6h16M7 12h10M10 18h4" />
    </Base>
  )
}

/** A target, for identifying a title or changing its match. */
export function TargetIcon(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="12" r="2.5" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
    </Base>
  )
}

/** A picture, for the artwork picker. */
export function ImageIcon(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="m4 17 5-5 4 4 3-3 4 4" />
    </Base>
  )
}

/** A pencil, for editing a title's metadata. */
export function PencilIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z" />
      <path d="m13.5 6.5 3 3" />
    </Base>
  )
}

/** Two arrows in a circle, for refreshing a matched title. */
export function RefreshIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M20 11a8 8 0 0 0-14.5-4.5L4 8" />
      <path d="M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.5 4.5L20 16" />
      <path d="M20 20v-4h-4" />
    </Base>
  )
}

/** A broken link, for clearing a match. */
export function UnlinkIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="m9 15-2.5 2.5a3.5 3.5 0 0 1-5-5L4 10" />
      <path d="m15 9 2.5-2.5a3.5 3.5 0 0 1 5 5L20 14" />
      <path d="m3 3 18 18" />
    </Base>
  )
}

/** An arrow leaving a box, for opening the title's own page. */
export function ExternalIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M14 4h6v6" />
      <path d="M20 4 11 13" />
      <path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" />
    </Base>
  )
}
