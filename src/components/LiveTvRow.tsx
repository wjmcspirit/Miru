import { useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import * as api from "../lib/api"
import { artWidth, primarySrc } from "../lib/images"
import { cachedLiveTvArtwork } from "../lib/liveTvArtwork"
import { channelPlayHref, programAt, programTimeLabel, programmeLabels, timeLeft } from "../lib/liveTv"
import type { HomeCardSize, Item } from "../lib/types"
import { MediaImage } from "./Cards"
import { HeartIcon } from "./Icons"
import { Row } from "./Row"

/** The guide is a live thing: currents change under the viewer, so the row looks again. */
const REFRESH_MS = 60_000
const TICK_MS = 30_000

/**
 * Home's Live TV shelf: the channels the tuner actually offers, each with the programme airing
 * now. It is the Home row the existing "Live TV on Home" setting controls, not a second setting:
 * the row is left out entirely when the server has no channels. Cards resolve the airing episode
 * against library metadata before falling back to series art, landscape channel art or a logo.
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

  const airing = useMemo(
    () => channels.map((channel) => ({ channel, program: programAt(programs, channel.Id, now, channel.Name) })),
    [channels, programs, now],
  )

  if (channels.length === 0) return null

  return (
    <Row title={title} className={`size-${size}`} href={`/library/${libraryId}`}>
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
  const labels = program ? programmeLabels(program) : null
  const time = program ? timeLeft(program, now) || (program.StartDate ? programTimeLabel(program) : "") : ""
  const detail = program ? [labels?.sub || "", time].filter(Boolean).join("  ·  ") : ""
  const nowLabel = program ? [labels?.title, labels?.sub].filter(Boolean).join(", ") : ""
  const aria = `Watch ${name} live${number ? `, channel ${number}` : ""}.${
    nowLabel ? ` Now playing: ${nowLabel}.` : " No guide information."
  }${favorite ? " Favorite channel." : ""}`
  const programKey = program
    ? [program.Id, program.Name, program.EpisodeTitle, program.SeasonNumber, program.EpisodeNumber, program.SeriesName].join("|")
    : "no-program"
  const resolvedKey = `${userId}|${channel.Id}|${programKey}|${layout}|${size}`
  const [resolvedArtwork, setResolvedArtwork] = useState<{ key: string; src: string | null } | null>(null)

  useEffect(() => {
    let closed = false
    const key = resolvedKey
    setResolvedArtwork((current) => (current?.key === key ? current : { key, src: null }))
    void cachedLiveTvArtwork(userId, program, channel, layout, size).then((artwork) => {
      if (!closed) setResolvedArtwork({ key, src: artwork?.src || null })
    })
    return () => {
      closed = true
    }
  }, [userId, programKey, resolvedKey, layout, size])

  const artWidthPx = artWidth(layout, size)
  const episodeArtwork = resolvedArtwork?.key === resolvedKey ? resolvedArtwork.src : null
  const channelArtwork = primarySrc(channel, artWidthPx)
  const primaryArtwork = episodeArtwork || channelArtwork
  const channelLogoOnly = !episodeArtwork && Boolean(channelArtwork)

  return (
    <Link className={`card live-channel${wide ? " wide" : ""} labeled`} to={channelPlayHref(channel.Id)} aria-label={aria}>
      <span className="card-art live-channel-art">
        <MediaImage
          src={primaryArtwork}
          fallback={episodeArtwork ? channelArtwork : null}
          alt=""
          label={name}
          className={`live-channel-image${channelLogoOnly ? " is-channel-logo" : ""}`}
        />
        <span className="live-channel-mark" aria-hidden="true">
          <span className="live-dot" />
          <span>Live</span>
          {number ? <span className="live-channel-number">· {number}</span> : null}
        </span>
        {favorite ? (
          <span className="live-channel-fav" aria-hidden="true">
            <HeartIcon size={14} />
          </span>
        ) : null}
      </span>
      <span className="card-copy">
        <span className="live-channel-copy-channel">{name}{number ? ` · Ch ${number}` : ""}</span>
        <span className="card-title">{labels?.title || "No guide information"}</span>
        <span className="card-sub">{detail || (program ? labels?.title : "") || "No guide information"}</span>
      </span>
    </Link>
  )
}
