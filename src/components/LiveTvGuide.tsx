import { Link } from "react-router-dom"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  channelPlayHref,
  guideWindowStale,
  listingsReach,
  nowMark,
  placedRow,
  programAt,
  programmeLabels,
  programWhenLabel,
  timeLeft,
  type GuideWindow,
} from "../lib/liveTv"
import { cachedLiveTvArtwork } from "../lib/liveTvArtwork"
import { primarySrc } from "../lib/images"
import { itemCardHref } from "../lib/seasons"
import type { Item } from "../lib/types"
import * as api from "../lib/api"
import { usePinnedArt, useShellAmbient } from "./Stage"
import { HeartIcon, PlayIcon } from "./Icons"
import { MediaImage, PosterCard } from "./Cards"
import { Row } from "./Row"

/** How often the guide re-reads the clock, in milliseconds: twice a minute keeps the marker honest. */
const CLOCK_TICK = 30_000

function clockLabel(at: Date) {
  return at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
}

/** The half hours the window is divided into, each with where it falls across the track. */
function halfHours(span: GuideWindow) {
  const from = span.start.getTime()
  const length = span.end.getTime() - from
  const ticks: { at: Date; left: number; label: string; end: boolean }[] = []
  if (!(length > 0)) return ticks
  for (let at = from; at <= from + length; at += 30 * 60_000) {
    const tick = new Date(at)
    ticks.push({ at: tick, left: (at - from) / length, label: clockLabel(tick), end: at === from + length })
  }
  return ticks
}

export function LiveTvGuide({
  channels,
  programs,
  span,
  coverage,
  onToday,
  userId,
  recordings,
}: {
  channels: Item[]
  programs: Item[]
  span: GuideWindow
  coverage: GuideWindow | null
  onToday: () => void
  userId: string
  recordings: Item[]
}) {
  const [inspection, setInspection] = useState<{ channel: Item; program: Item | null } | null>(null)
  const [now, setNow] = useState(() => new Date())
  const [favourites, setFavourites] = useState<Record<string, boolean>>({})
  const [saving, setSaving] = useState(false)
  // The failure belongs to the channel the write was for, not to whichever channel the viewer has
  // moved on to: the hero under the pointer must not blame a channel they did not choose.
  const [error, setError] = useState<{ channelId: string; message: string } | null>(null)
  const [heroArtwork, setHeroArtwork] = useState<{ item: Item; src: string } | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const screenRef = useRef<HTMLElement>(null)
  // A television gives the guide the screen under its one-bar hero: the rows are measured against
  // the box the page gives them, so the tuner's channels sit on the screen without a scroll. The CSS
  // keeps the floor a row needs for two lines of a programme's name; a guide with more channels than
  // that floor allows keeps its scroller, as before.
  useLayoutEffect(() => {
    const box = boxRef.current
    const guide = screenRef.current
    if (!box || !guide || !document.documentElement.classList.contains("television")) return
    const fit = () => {
      const count = guide.querySelectorAll(".live-guide-table > .live-guide-row").length || channels.length
      if (!count || box.clientHeight < 120) return
      const style = getComputedStyle(guide)
      const table = guide.querySelector<HTMLElement>(".live-guide-table")
      const tableStyle = table ? getComputedStyle(table) : style
      const gap = parseFloat(tableStyle.rowGap) || 5
      const time = parseFloat(style.getPropertyValue("--guide-time-h")) || 32
      const padding = (parseFloat(tableStyle.paddingTop) || 8) + (parseFloat(tableStyle.paddingBottom) || 10)
      const row = Math.floor((box.clientHeight - padding - time - gap * count) / count)
      guide.style.setProperty("--guide-row-h", `${Math.max(36, Math.min(84, row))}px`)
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(box)
    return () => observer.disconnect()
  }, [channels.length])
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), CLOCK_TICK)
    return () => clearInterval(timer)
  }, [])
  const ticks = useMemo(() => halfHours(span), [span])
  /**
   * The guide is two rolling hours on the clock. When a new half hour begins the window moves on,
   * but never under the remote: a press that changed the listings mid-walk would take the card the
   * viewer is on out of the grid. The roll waits until focus has left the screen, and the canvas'
   * own press or the next visit picks it up.
   */
  const rollIfSafe = useCallback(() => {
    // An expired window is always stale, so the half-hour test covers both a screen that is a tick
    // behind and one that has not re-read the clock since it was opened.
    if (!guideWindowStale(span, new Date())) return
    const active = document.activeElement as HTMLElement | null
    if (active && screenRef.current?.contains(active)) return
    setInspection(null)
    onToday()
  }, [onToday, span])
  useEffect(() => {
    rollIfSafe()
  }, [now, rollIfSafe])
  const liveAt = nowMark(span, now)
  // A window that is not the clock's own - another day, or one the viewer has not jumped from -
  // has no "now" to read the hero from, so it opens on what is airing when the window does.
  const anchor = liveAt === null ? new Date(span.start.getTime() + 60_000) : now
  const firstChannel = channels[0] || null
  const details = firstChannel &&
    inspection && channels.some((channel) => channel.Id === inspection.channel.Id)
      ? inspection
      : firstChannel
        ? { channel: firstChannel, program: programAt(programs, firstChannel.Id, anchor, firstChannel.Name) }
        : null
  const channel = details?.channel || null
  const program = details?.program || null
  const artworkKey = channel
    ? [channel.Id, program?.Id, program?.EpisodeTitle, program?.SeasonNumber, program?.EpisodeNumber, program?.SeriesName].join("|")
    : ""

  // The selected guide item is pinned to the shared Stage: focus moves change the image and the
  // Stage reads/crossfades its palette once, while a brief lookup keeps the outgoing art in place.
  usePinnedArt(heroArtwork?.item || null, false, true, Boolean(channel))
  useShellAmbient(heroArtwork?.src || null)
  useEffect(() => {
    let closed = false
    if (!channel) {
      setHeroArtwork(null)
      return () => {
        closed = true
      }
    }
    const timer = window.setTimeout(() => {
      void cachedLiveTvArtwork(userId, program, channel, "wide", "large").then((artwork) => {
        if (!closed) setHeroArtwork(artwork ? { item: artwork.item, src: artwork.src } : null)
      })
    }, 140)
    return () => {
      closed = true
      window.clearTimeout(timer)
    }
  }, [userId, artworkKey])

  if (!channel) return null
  const number = channel.ChannelNumber ? String(channel.ChannelNumber) : ""
  // The hero names the programme the viewer is choosing, and the line under it is the episode: the
  // same two lines the guide's cards draw, from the same rule.
  const labels = program ? programmeLabels(program) : { title: "No programme information", sub: "" }
  const when = program ? programWhenLabel(program, now) : "No listing"
  const left = program ? timeLeft(program, now) : ""
  const start = Date.parse(program?.StartDate || "")
  const end = Date.parse(program?.EndDate || "")
  const isLive = Number.isFinite(start) && Number.isFinite(end) && start <= now.getTime() && end > now.getTime()
  const isUpcoming = Number.isFinite(start) && start > now.getTime()
  const statusLabel = !program ? "No listing" : isLive ? "Live" : isUpcoming ? "Upcoming" : "Aired"
  const favourite = favourites[channel.Id] ?? Boolean(channel.UserData?.IsFavorite)
  const windowLabel = `${clockLabel(span.start)} – ${clockLabel(span.end)}`
  const horizon = coverage ? ` · listings to ${listingsReach(coverage.end, span.start)}` : ""
  const dayLabel = span.start.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })
  const heroArtSrc = heroArtwork?.src || ""
  // The shelf under the hero: what each channel is showing now, with the official key art the
  // programme's owner provides. A channel with no programme is left out rather than invented.
  const nowOn = channels
    .map((entry) => ({
      channel: entry,
      program: programAt(programs, entry.Id, now, entry.Name),
    }))
    .filter((row): row is { channel: Item; program: Item } => Boolean(row.program))
    .slice(0, 8)

  async function toggleFavourite() {
    const selectedChannel = channel
    if (!selectedChannel || saving) return
    const next = !favourite
    setError(null)
    setFavourites((current) => ({ ...current, [selectedChannel.Id]: next }))
    setSaving(true)
    try {
      await api.setFavorite(userId, selectedChannel.Id, next)
    } catch {
      setFavourites((current) => ({ ...current, [selectedChannel.Id]: !next }))
      setError({ channelId: selectedChannel.Id, message: "The channel could not be favorited. Try again." })
    } finally {
      setSaving(false)
    }
  }

  // NOW is the guide's one control: it puts the window back on the clock and brings the current
  // time into view for a box that has been scrolled along. The window is rebuilt first, so the
  // marker is moved on the next frame, when it belongs to the new window.
  function jumpToNow() {
    onToday()
    const box = boxRef.current
    if (!box) return
    requestAnimationFrame(() => {
      const marker = box.querySelector<HTMLElement>(".live-guide-now-line")
      if (!marker) return
      const gutter = box.querySelector<HTMLElement>(".live-guide-channel")?.getBoundingClientRect().width || 0
      const centred = marker.offsetLeft - Math.max(0, (box.clientWidth - gutter) / 2)
      box.scrollTo({ left: Math.max(0, centred), behavior: "smooth" })
    })
  }

  return (
    <section
      className="live-guide"
      aria-label="TV guide"
      ref={screenRef}
      onBlur={(event) => {
        // Focus leaving the screen is the safe moment for a roll that was put off while the remote
        // was walking the guide.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) rollIfSafe()
      }}
    >
      <header className="live-hero" aria-label={`${channel.Name || "Channel"}: ${labels.title}`}>
        <div className="live-hero-copy">
          <p className="live-hero-eyebrow">
            <span className={`live-hero-status${program ? (isLive ? "" : " is-upcoming") : " is-empty"}`}>{statusLabel}</span>
            {number ? (
              <>
                <span className="live-hero-sep" aria-hidden="true">•</span>
                <span className="live-hero-channel-number">CH {number}</span>
              </>
            ) : null}
          </p>
          <h1>{labels.title}</h1>
          {labels.sub ? <p className="live-hero-episode">{labels.sub}</p> : null}
          <p className="live-hero-meta">
            {when}
            {left ? ` · ${left}` : ""}
          </p>
          <p className="live-hero-overview">{program?.Overview || "No synopsis for this programme."}</p>
          <div className="live-hero-actions">
            <Link className="btn btn-primary live-guide-watch" to={channelPlayHref(channel.Id)}>
              <PlayIcon size={18} />
              Watch Live
            </Link>
            <button
              className={`btn action-circle live-hero-favourite${favourite ? " on" : ""}`}
              type="button"
              aria-pressed={favourite}
              aria-label={favourite ? "Remove from Favorites" : "Add to Favorites"}
              disabled={saving}
              onClick={toggleFavourite}
            >
              <HeartIcon size={20} />
              <span className="action-tooltip" aria-hidden="true">
                {favourite ? "Remove from Favorites" : "Add to Favorites"}
              </span>
            </button>
          </div>
          {error?.channelId === channel.Id ? <p className="live-hero-error" role="status">{error.message}</p> : null}
        </div>
        {/* The framed stage: the programme's own key art, never a broadcast still. */}
        <div className={heroArtSrc ? "live-hero-art" : "live-hero-art is-empty"} aria-hidden="true">
          <div className="live-hero-frame" style={heroArtSrc ? { backgroundImage: `url("${heroArtSrc}")` } : undefined} />
          {!heroArtSrc && <span className="live-hero-frame-label">{channel.Name || "Live"}</span>}
        </div>
      </header>
      <div className="live-guide-body">
        <div className="live-guide-head">
          <div className="live-guide-heading">
            <h2>Guide</h2>
            <p className="live-guide-window">
              {dayLabel} · {windowLabel}
              {horizon}
            </p>
          </div>
          <div className="live-guide-controls">
            <button
              className={`live-guide-btn live-guide-now${liveAt !== null ? " is-live" : ""}`}
              type="button"
              onClick={jumpToNow}
            >
              NOW
            </button>
          </div>
        </div>
        <NowOnShelf rows={nowOn} now={now} userId={userId} onInspect={setInspection} />
        {programs.length === 0 && <p className="live-guide-empty">No listings for this time. Try NOW.</p>}
        <div className="live-guide-scroll" ref={boxRef}>
          <div className="live-guide-table" role="grid" aria-label="Channels and programmes">
            <div className="live-guide-times" role="row">
              <div className="live-guide-corner" aria-hidden="true" />
              <div className="live-guide-time-track">
                {ticks.map((tick) => (
                  <span
                    key={tick.at.toISOString()}
                    className={`live-guide-time${tick.end ? " is-end" : ""}`}
                    style={{ left: `${tick.left * 100}%` }}
                  >
                    {tick.label}
                  </span>
                ))}
                {liveAt !== null && (
                  <span className="live-guide-now-label" style={{ left: `${liveAt * 100}%` }}>
                    NOW
                  </span>
                )}
              </div>
            </div>
            {channels.map((entry) => (
              <GuideChannelRow
                key={entry.Id}
                channel={entry}
                programs={programs}
                span={span}
                now={now}
                onInspect={(selected) => setInspection({ channel: entry, program: selected })}
              />
            ))}
            {liveAt !== null && (
              <span
                className="live-guide-now-line"
                aria-hidden="true"
                style={{
                  left: `calc(var(--guide-pad) + var(--guide-channel-w) + var(--guide-gap) + (100% - var(--guide-pad) * 2 - var(--guide-channel-w) - var(--guide-gap)) * ${liveAt})`,
                }}
              />
            )}
          </div>
          {recordings.length > 0 && (
            <div className="live-guide-recordings">
              <Row title="Recordings" className="size-medium">
                {recordings.map((entry) => (
                  <PosterCard key={entry.Id} item={entry} layout="wide" size="medium" href={itemCardHref(entry)} />
                ))}
              </Row>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}

/**
 * What each channel is showing now, as a shelf of official key art.
 *
 * The guide's cards are time-shaped and text-led; this row is the one place the programmes' own
 * artwork is the subject. A programme whose owner cannot be found keeps a branded card with its
 * channel, never a frame of the broadcast.
 */
function NowOnShelf({
  rows,
  now,
  userId,
  onInspect,
}: {
  rows: { channel: Item; program: Item }[]
  now: Date
  userId: string
  onInspect: (row: { channel: Item; program: Item }) => void
}) {
  const [art, setArt] = useState<Record<string, string>>({})
  const keys = rows.map((row) => `${row.channel.Id}|${row.program.Id}`).join("|")
  useEffect(() => {
    let live = true
    for (const row of rows) {
      const key = `${row.channel.Id}|${row.program.Id}`
      if (art[key] !== undefined) continue
      void cachedLiveTvArtwork(userId, row.program, row.channel, "wide", "medium").then((found) => {
        if (!live) return
        setArt((current) => ({ ...current, [key]: found?.src || "" }))
      })
    }
    return () => {
      live = false
    }
    // Read once per set of programmes; the art map is read inside, and adding to it must not
    // start the lookups again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys, userId])
  if (!rows.length) return null
  return (
    <div className="live-shelf" aria-label="On now">
      <div className="live-shelf-head">
        <h3>On now</h3>
        <span>{rows.length} channels</span>
      </div>
      <div className="live-shelf-row">
        {rows.map((row) => {
          const key = `${row.channel.Id}|${row.program.Id}`
          const src = art[key]
          const { title, sub } = programmeLabels(row.program)
          const startMs = Date.parse(row.program.StartDate || "")
          const endMs = Date.parse(row.program.EndDate || "")
          const share =
            Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
              ? Math.min(1, Math.max(0, (now.getTime() - startMs) / (endMs - startMs)))
              : 0
          return (
            <Link
              key={key}
              className="live-shelf-card"
              to={channelPlayHref(row.channel.Id)}
              onMouseEnter={() => onInspect(row)}
              onFocus={() => onInspect(row)}
            >
              <span
                className={src ? "live-shelf-art" : "live-shelf-art is-empty"}
                style={src ? { backgroundImage: `url("${src}")` } : undefined}
              >
                <span className="live-shelf-time">{programWhenLabel(row.program, now)}</span>
                {share > 0 && share < 1 ? (
                  <span className="live-shelf-progress" style={{ width: `${share * 100}%` }} aria-hidden="true" />
                ) : null}
              </span>
              <span className="live-shelf-copy">
                <strong>{title}</strong>
                <span>
                  {row.channel.Name || "Channel"}
                  {sub ? ` · ${sub}` : ""}
                </span>
              </span>
            </Link>
          )
        })}
      </div>
    </div>
  )
}

function GuideChannelRow({
  channel,
  programs,
  span,
  now,
  onInspect,
}: {
  channel: Item
  programs: Item[]
  span: GuideWindow
  now: Date
  onInspect: (program: Item | null) => void
}) {
  const cells = placedRow(programs, channel, span)
  const play = channelPlayHref(channel.Id)
  const current = programAt(programs, channel.Id, now, channel.Name)
  const number = channel.ChannelNumber ? String(channel.ChannelNumber) : ""
  return (
    <div className="live-guide-row" role="row">
      <Link
        className="live-guide-channel"
        to={play}
        role="rowheader"
        onMouseEnter={() => onInspect(current)}
        onFocus={() => onInspect(current)}
      >
        <MediaImage src={primarySrc(channel, 160)} alt="" className="live-guide-logo" />
        <span className="live-guide-channel-copy">
          {number ? <span className="live-guide-channel-number">{number}</span> : null}
          <span className="live-guide-channel-name">{channel.Name || "Channel"}</span>
        </span>
      </Link>
      <div className="live-guide-track">
        {cells.map((cell) => {
          const at = cell.start.toISOString()
          if (!cell.program) {
            return (
              <span
                key={at}
                className="live-guide-cell is-empty"
                role="gridcell"
                aria-label={`${channel.Name}: no listing`}
                style={{ left: `${cell.left * 100}%`, width: `${cell.width * 100}%` }}
              >
                <div className="live-guide-cell-inner">
                  <span className="live-guide-cell-unavailable">Unavailable</span>
                </div>
              </span>
            )
          }
          const entry = cell.program
          // The card names the programme the viewer is choosing; the second line is the episode it
          // is - its number and its own title - from the same rule the hero uses.
          const { title, sub } = programmeLabels(entry)
          // A listing whose sliver of the window is only a few minutes wide cannot hold a readable
          // title. It is drawn as the bar it is, rather than as a card of clipped letters; its
          // aria-label still says what it is.
          const sliver = cell.width < 0.05
          const startMs = Date.parse(entry.StartDate || "")
          const endMs = Date.parse(entry.EndDate || "")
          const liveShare =
            Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
              ? Math.min(1, Math.max(0, (now.getTime() - startMs) / (endMs - startMs)))
              : 0
          return (
            <Link
              key={`${at}-${entry.Id}`}
              className={`live-guide-cell${sliver ? " is-sliver" : ""}`}
              to={play}
              role="gridcell"
              style={{
                left: `calc(${cell.left * 100}% + 2px)`,
                width: `calc(${cell.width * 100}% - 4px)`,
              }}
              aria-label={`${channel.Name}: ${title}${sub ? `, ${sub}` : ""}, ${programWhenLabel(entry, now)}`}
              onMouseEnter={() => onInspect(entry)}
              onFocus={() => onInspect(entry)}
            >
              {sliver ? null : (
                <div className="live-guide-cell-inner">
                  <strong>{title}</strong>
                  {sub ? <span>{sub}</span> : null}
                </div>
              )}
              {liveShare > 0 && liveShare < 1 ? (
                <span className="live-guide-progress" style={{ width: `${liveShare * 100}%` }} aria-hidden="true" />
              ) : null}
            </Link>
          )
        })}
      </div>
    </div>
  )
}

