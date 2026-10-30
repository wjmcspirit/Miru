import { Link } from "react-router-dom"
import { channelPlayHref, programAt, programTimeLabel, guideRow, guideSlots, type GuideSlot } from "../lib/liveTv"
import { primarySrc } from "../lib/images"
import type { Item } from "../lib/types"
import { MediaImage } from "./Cards"

export function LiveTvGuide({ channels, programs }: { channels: Item[]; programs: Item[] }) {
  const slots = guideSlots()
  if (channels.length === 0) return null
  const columns = `220px repeat(${slots.length}, minmax(140px, 1fr))`

  return (
    <section className="live-guide" aria-label="TV guide">
      <div className="row-head live-guide-head">
        <h2>Guide</h2>
        <p className="hint">OK on a channel or program to watch it.</p>
      </div>
      <div className="live-guide-scroll">
        <div className="live-guide-table" role="grid" aria-label="Channels and programs">
          <div className="live-guide-times" role="row" style={{ gridTemplateColumns: columns }}>
            <div className="live-guide-corner" aria-hidden="true" />
            {slots.map((slot) => (
              <div key={slot.start.toISOString()} className="live-guide-time" role="columnheader">
                {slot.label}
              </div>
            ))}
          </div>
          {channels.map((channel) => (
            <GuideChannelRow key={channel.Id} channel={channel} programs={programs} slots={slots} columns={columns} />
          ))}
        </div>
      </div>
    </section>
  )
}

function GuideChannelRow({
  channel,
  programs,
  slots,
  columns,
}: {
  channel: Item
  programs: Item[]
  slots: GuideSlot[]
  columns: string
}) {
  const segments = guideRow(programs, channel, slots)
  const play = channelPlayHref(channel.Id)
  return (
    <div className="live-guide-row" role="row" style={{ gridTemplateColumns: columns }}>
      <Link className="live-guide-channel" to={play} role="rowheader">
        <MediaImage src={primarySrc(channel)} alt="" className="live-guide-logo" />
        <span>{channel.Name || "Channel"}</span>
      </Link>
      {segments.map((segment, index) => {
        const title = segment.program?.Name || "No program information"
        const detail = segment.program ? programTimeLabel(segment.program) : ""
        return (
          <Link
            key={`${channel.Id}-${index}`}
            className={segment.program ? "live-guide-cell" : "live-guide-cell is-empty"}
            to={play}
            style={{ gridColumn: `span ${segment.slots}` }}
            role="gridcell"
            aria-label={segment.program ? `${channel.Name}: ${title}, ${detail}` : `${channel.Name}: ${title}`}
          >
            <strong>{title}</strong>
            {detail ? <span>{detail}</span> : null}
          </Link>
        )
      })}
    </div>
  )
}

export function liveChannelNote(programs: Item[], channel: Pick<Item, "Id" | "Name">) {
  return programAt(programs, channel.Id, new Date(), channel.Name)?.Name || ""
}
