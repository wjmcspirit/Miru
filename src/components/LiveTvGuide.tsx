import { Link } from "react-router-dom"
import { useEffect, useMemo, useRef, useState } from "react"
import {
  channelPlayHref,
  guideWindowExpired,
  nowMark,
  placedRow,
  programAt,
  programTimeLabel,
  type GuideWindow,
} from "../lib/liveTv"
import { primarySrc } from "../lib/images"
import type { Item } from "../lib/types"
import { MediaImage } from "./Cards"

/** How often the guide re-reads the clock, in milliseconds: twice a minute keeps the marker honest. */
const CLOCK_TICK = 30_000

function clockLabel(at: Date) {
  return at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
}

/** The half hours the window is divided into, each with where it falls across the track. */
function halfHours(span: GuideWindow) {
  const from = span.start.getTime()
  const length = span.end.getTime() - from
  const ticks: { at: Date; left: number; label: string }[] = []
  if (!(length > 0)) return ticks
  for (let at = from; at < from + length; at += 30 * 60_000) {
    const tick = new Date(at)
    ticks.push({ at: tick, left: (at - from) / length, label: clockLabel(tick) })
  }
  return ticks
}

function episodeCode(program: Item) {
  const season = program.SeasonNumber ?? program.ParentIndexNumber
  const episode = program.EpisodeNumber ?? program.IndexNumber
  if (!season && !episode) return ""
  const pad = (value: number) => String(value).padStart(2, "0")
  return `S${pad(season || 0)}E${pad(episode || 0)}`
}

export function LiveTvGuide({
  channels,
  programs,
  libraryName,
  count,
  span,
  coverage,
  onToday,
}: {
  channels: Item[]
  programs: Item[]
  libraryName: string
  count: string
  span: GuideWindow
  coverage: GuideWindow | null
  onToday: () => void
}) {
  const [inspection, setInspection] = useState<{ channel: Item; program: Item | null } | null>(null)
  const [now, setNow] = useState(() => new Date())
  const boxRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), CLOCK_TICK)
    return () => clearInterval(timer)
  }, [])
  const ticks = useMemo(() => halfHours(span), [span])
  // The guide is the clock's own four hours and nothing else. When that window runs out it moves on
  // by itself, so NOW never slides off the edge.
  useEffect(() => {
    if (guideWindowExpired(span, now)) onToday()
  }, [now, onToday, span])
  if (channels.length === 0) return null
  const liveAt = nowMark(span, now)
  // A window that is not the clock's own - earlier, later, another day - has no "now" to read the
  // panel from, so it opens on what is airing when the window does.
  const anchor = liveAt === null ? new Date(span.start.getTime() + 60_000) : now
  const firstChannel = channels[0]
  const details =
    inspection && channels.some((channel) => channel.Id === inspection.channel.Id)
      ? inspection
      : { channel: firstChannel, program: programAt(programs, firstChannel.Id, anchor, firstChannel.Name) }
  const program = details.program
  const title = program?.EpisodeTitle || program?.Name || "No program information"
  const seriesName = program?.EpisodeTitle && program.Name !== program.EpisodeTitle ? program.Name : ""
  const code = program ? episodeCode(program) : ""
  const detailMeta = [details.channel.Name || "Channel", program ? programTimeLabel(program) : "No listing"].join(" · ")
  const art = program && (program.ImageTags?.Primary || program.SeriesPrimaryImageTag)
    ? primarySrc(program, 320)
    : primarySrc(details.channel, 240)
  const windowLabel = `${clockLabel(span.start)} – ${clockLabel(span.end)}`
  const horizon = coverage ? ` · listings to ${clockLabel(coverage.end)}` : ""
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
    <section className="live-guide" aria-label="TV guide">
      <div className="live-guide-overview">
        <header className="page-head library-head live-tv-library-head">
          <div>
            <p className="eyebrow">Library</p>
            <h1>{libraryName}</h1>
            <p className="count-line">{count}</p>
          </div>
        </header>
        <div className="live-guide-detail" aria-label="Selected program">
          <MediaImage src={art} alt="" className="live-guide-detail-art" />
          <div className="live-guide-detail-copy">
            <p className="live-guide-detail-meta">{detailMeta}</p>
            <h3>{title}</h3>
            <p className="live-guide-detail-series">
              {[seriesName, code].filter(Boolean).join(" · ") || "\u00a0"}
            </p>
            {/* The synopsis keeps its two lines whether or not this programme has one: the panel
                sits above the guide, so a shorter panel would move the whole grid as the viewer
                moves between programmes. */}
            <p className="live-guide-detail-overview">{program?.Overview || "\u00a0"}</p>
          </div>
          <Link className="btn btn-primary live-guide-watch" to={channelPlayHref(details.channel.Id)}>
            Watch
          </Link>
        </div>
      </div>
      <div className="row-head live-guide-head">
        <div className="live-guide-heading">
          <h2>Guide</h2>
          <p className="live-guide-window">
            {windowLabel}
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
      {programs.length === 0 && (
        <p className="live-guide-empty">No listings for this time. Try NOW.</p>
      )}
      <div className="live-guide-scroll" ref={boxRef}>
        <div className="live-guide-table" role="grid" aria-label="Channels and programs">
          <div className="live-guide-times" role="row">
            <div className="live-guide-corner" aria-hidden="true" />
            <div className="live-guide-time-track">
              {ticks.map((tick) => (
                <span key={tick.at.toISOString()} className="live-guide-time" style={{ left: `${tick.left * 100}%` }}>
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
          {channels.map((channel) => (
            <GuideChannelRow
              key={channel.Id}
              channel={channel}
              programs={programs}
              span={span}
              now={now}
              onInspect={(entry) => setInspection({ channel, program: entry })}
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
      </div>
    </section>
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
        <MediaImage src={primarySrc(channel, 120)} alt="" className="live-guide-logo" />
        <span className="live-guide-channel-copy">
          {number ? <span className="live-guide-channel-number">{number}</span> : null}
          <span className="live-guide-channel-name">{channel.Name || "Channel"}</span>
        </span>
      </Link>
      <div className="live-guide-track">
        {cells.map((cell) => {
          const at = cell.start.toISOString()
          const bounds = { left: `${cell.left * 100}%`, width: `${cell.width * 100}%` }
          if (!cell.program) {
            return (
              <span
                key={at}
                className="live-guide-cell is-empty"
                role="gridcell"
                aria-label={`${channel.Name}: no listing`}
                style={bounds}
              >
                <div className="live-guide-cell-inner">
                  <span className="live-guide-cell-unavailable">Unavailable</span>
                </div>
              </span>
            )
          }
          const entry = cell.program
          const title = entry.EpisodeTitle || entry.Name || "Program"
          // The timeline already says when; the second line is only the show an episode belongs to,
          // which is the one thing a bare episode title cannot tell the viewer.
          const showTitle = entry.EpisodeTitle && entry.Name !== entry.EpisodeTitle ? entry.Name : ""
          // A listing whose sliver of the window is only a few minutes wide cannot hold a readable
          // title. It is drawn as the bar it is, rather than as a card of clipped letters; its
          // aria-label still says what it is.
          const sliver = cell.width < 0.05
          return (
            <Link
              key={`${at}-${entry.Id}`}
              className={`live-guide-cell${sliver ? " is-sliver" : ""}${current?.Id === entry.Id ? " is-now" : ""}`}
              to={play}
              role="gridcell"
              style={{
                left: `calc(${cell.left * 100}% + 2px)`,
                width: `calc(${cell.width * 100}% - 4px)`,
              }}
              aria-label={`${channel.Name}: ${title}${showTitle ? `, ${showTitle}` : ""}, ${programTimeLabel(entry)}`}
              onMouseEnter={() => onInspect(entry)}
              onFocus={() => onInspect(entry)}
            >
              {sliver ? null : (
                <div className="live-guide-cell-inner">
                  <strong>{title}</strong>
                  {showTitle ? <span>{showTitle}</span> : null}
                </div>
              )}
            </Link>
          )
        })}
      </div>
    </div>
  )
}

export function liveChannelNote(programs: Item[], channel: Pick<Item, "Id" | "Name">) {
  return programAt(programs, channel.Id, new Date(), channel.Name)?.Name || ""
}
