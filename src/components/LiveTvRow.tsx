import { useEffect, useMemo, useRef, useState } from "react"
import { useLogoTone } from "./useLogoTone"
import { Link } from "react-router-dom"
import * as api from "../lib/api"
import { cachedLiveTvArtwork, type LiveTvArtwork } from "../lib/liveTvArtwork"
import { channelPlayHref, liveCardLines, liveProgress, programAt } from "../lib/liveTv"
import type { HomeCardSize, Item } from "../lib/types"
import { MediaImage } from "./Cards"
import { HeartIcon, TvIcon } from "./Icons"
import { Row } from "./Row"

/** The guide is a live thing: currents change under the viewer, so the row looks again. */
const REFRESH_MS = 60_000
const TICK_MS = 30_000

/**
 * Home's Live TV shelf: the channels the tuner actually offers, each with the programme airing
 * now. It is the Home row the existing "Live TV on Home" setting controls, not a second setting:
 * the row is left out entirely when the server has no channels.
 *
 * A live card never paints the broadcast's own freeze-frame. Its picture belongs to the series or
 * film that owns the programme: a title card, then the backdrop with the wordmark, then the
 * poster over a blurred fill. A channel with no owner art keeps a branded station template, so
 * news, sport and local broadcasts still look deliberate rather than empty.
 */
export function LiveTvRow({
  userId,
  libraryId,
  title,
  layout,
  size,
  onChannels,
}: {
  userId: string
  libraryId: string
  title: string
  layout: "poster" | "wide"
  size: HomeCardSize
  onChannels?: (count: number) => void
}) {
  const [channels, setChannels] = useState<Item[]>([])
  const [programs, setPrograms] = useState<Item[]>([])
  const [now, setNow] = useState(() => new Date())
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let closed = false
    setReady(false)
    setChannels([])
    setPrograms([])

    async function read() {
      const at = new Date()
      const [channelList, guide] = await Promise.all([
        api.channels(userId).catch(() => null),
        api.guidePrograms(userId, at, at),
      ])
      if (closed) return
      if (!channelList) {
        // A failed refresh keeps the row that is already on screen. A failed first read has
        // nothing to keep, and says so, so an empty account is not silently left blank.
        setReady(true)
        return
      }
      setChannels(channelList.Items || [])
      setPrograms(guide.Items || [])
      setNow(at)
      setReady(true)
    }

    void read()
    const timer = window.setInterval(read, REFRESH_MS)
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void read()
    }
    document.addEventListener("visibilitychange", refreshWhenVisible)
    return () => {
      closed = true
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", refreshWhenVisible)
    }
  }, [userId])

  useEffect(() => {
    if (!ready) return
    onChannels?.(channels.length)
  }, [channels.length, onChannels, ready])

  // Time left and the current programme move on between guide reads; tick the copy without asking
  // the server for the same listing again.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), TICK_MS)
    return () => window.clearInterval(timer)
  }, [])

  // A fresh random order each time the page loads. Each channel keeps its draw while the row stays
  // mounted, so the guide refresh and the clock tick never reshuffle cards under the viewer.
  const draws = useRef(new Map<string, number>())
  const airing = useMemo(
    () => [...channels]
      .sort((a, b) => {
        for (const id of [a.Id, b.Id]) if (!draws.current.has(id)) draws.current.set(id, Math.random())
        return draws.current.get(a.Id)! - draws.current.get(b.Id)!
      })
      .map((channel) => ({ channel, program: programAt(programs, channel.Id, now, channel.Name) })),
    [channels, programs, now],
  )

  if (channels.length === 0) return null

  return (
    <Row title={title} className={`size-${size}`} layout={layout} shelf="live" href={`/library/${libraryId}`}>
      {airing.map(({ channel, program }) => (
        <ChannelCard
          key={channel.Id}
          channel={channel}
          program={program}
          now={now}
          layout={layout}
          size={size}
          userId={userId}
        />
      ))}
    </Row>
  )
}

function ChannelCard({
  channel,
  program,
  now,
  layout,
  size,
  userId,
}: {
  channel: Item
  program: Item | null
  now: Date
  layout: "poster" | "wide"
  size: HomeCardSize
  userId: string
}) {
  const wide = layout === "wide"
  const name = channel.Name || "Channel"
  const number = channel.ChannelNumber ? String(channel.ChannelNumber) : ""
  const favorite = Boolean(channel.UserData?.IsFavorite)
  const info = liveCardLines(program, channel, now)
  const fraction = liveProgress(program, now)
  const aria = `Watch ${name} live${number ? `, channel ${number}` : ""}. ${
    program ? `Now playing: ${info.title}${info.detail ? `, ${info.detail}` : ""}.` : "No guide information."
  }${favorite ? " Favorite channel." : ""}`
  const programKey = program
    ? [program.Id, program.Name, program.EpisodeTitle, program.SeasonNumber, program.EpisodeNumber, program.SeriesName].join("|")
    : "no-program"
  const resolvedKey = `${userId}|${channel.Id}|${programKey}|${layout}|${size}`
  const [resolved, setResolved] = useState<{ key: string; value: LiveTvArtwork | null } | null>(null)

  useEffect(() => {
    let closed = false
    const key = resolvedKey
    setResolved((current) => (current?.key === key ? current : { key, value: null }))
    void cachedLiveTvArtwork(userId, program, channel, layout, size).then((value) => {
      if (!closed) setResolved({ key, value })
    })
    return () => {
      closed = true
    }
  }, [userId, programKey, resolvedKey, layout, size])

  const art = resolved?.key === resolvedKey ? resolved.value : null
  const kind = art?.kind
  const template = !art || kind === "channel"
  const seriesLogo = art?.logo || null
  const logoTone = useLogoTone(seriesLogo)
  // The hidden template's station logo and the backdrop wordmark are different pictures with
  // different jobs; one failing must not hide the other.
  const [stationLogoBroken, setStationLogoBroken] = useState(false)
  const [backdropLogoBroken, setBackdropLogoBroken] = useState(false)

  useEffect(() => {
    setStationLogoBroken(false)
    setBackdropLogoBroken(false)
  }, [seriesLogo])

  return (
    <Link className={`card live-channel${wide ? " wide" : ""} labeled`} to={channelPlayHref(channel.Id)} aria-label={aria}>
      <span className="card-art live-channel-art">
        {art && kind === "poster" ? (
          <img className="live-channel-blur" src={art.src} alt="" aria-hidden="true" draggable={false} />
        ) : null}
        {art && kind !== "channel" ? (
          <MediaImage src={art.src} alt="" label={info.title} className="live-channel-image" />
        ) : null}
        {art && kind === "channel" ? (
          <MediaImage src={art.src} alt="" label={info.title} className="live-channel-station-bg" />
        ) : null}
        <span className={`live-channel-template${template ? "" : " is-hidden"}`} aria-hidden="true">
          <span className="live-channel-station">
            {seriesLogo && !stationLogoBroken ? (
              <img className="live-channel-station-logo" src={seriesLogo} alt="" onError={() => setStationLogoBroken(true)} />
            ) : (
              <TvIcon size={26} />
            )}
            {number ? <span className="live-channel-station-number">CH {number}</span> : null}
          </span>
          <span className="live-channel-template-title">{info.title}</span>
        </span>
        <span className="live-channel-scrim" aria-hidden="true" />
        {kind === "backdrop" ? (
          seriesLogo && !backdropLogoBroken ? (
            <img className={`live-channel-logo${logoTone ? ` tone-${logoTone}` : ""}`} src={seriesLogo} alt="" aria-hidden="true" onError={() => setBackdropLogoBroken(true)} />
          ) : (
            <span className="live-channel-title-badge">{info.title}</span>
          )
        ) : null}
        <span className="live-channel-mark">
          <span className="live-dot" aria-hidden="true" />
          <span>LIVE</span>
          {number ? <span className="live-channel-number">• CH {number}</span> : null}
        </span>
        <span className="live-channel-network" aria-hidden="true">
          <TvIcon size={12} />
          {number ? <span>{number}</span> : null}
        </span>
        {fraction != null ? (
          <span className="live-channel-progress" aria-hidden="true">
            <span style={{ width: `${(fraction * 100).toFixed(1)}%` }} />
          </span>
        ) : null}
      </span>
      <span className="card-copy">
        <span className="card-title">{info.title}</span>
        <span className="live-channel-copy-channel">
          <span>{info.channel}</span>
          {favorite ? <HeartIcon size={11} /> : null}
        </span>
        <span className="card-sub">{info.detail || (program ? "" : "No guide information")}</span>
      </span>
    </Link>
  )
}
