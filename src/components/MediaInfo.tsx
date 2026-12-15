import { useEffect, useRef } from "react"
import { createPortal } from "react-dom"
import { channelsLabel } from "../lib/format"
import { mediaReport, type MediaGroup } from "../lib/mediaInfo"
import { holdBack, isBackKey } from "../lib/remote"
import type { Item } from "../lib/types"

/**
 * The file behind a title, read as a short viewer-facing report rather than a technician's dump.
 *
 * It is the second of the page's two information views. Details says what a title is and who made
 * it; this says how the copy plays - container, picture, sound and subtitle languages - in one
 * compact card. Codec profiles, levels, colour primaries, raw subtitle codecs and stream flags are
 * deliberately left out: they are not what a viewer needs in order to decide whether to press Play.
 */
export function MediaInfo({ item, onClose }: { item: Item; onClose: () => void }) {
  const report = mediaReport(item)
  const files = report.groups.filter((group) => group.title.startsWith("File"))
  const videos = report.groups.filter((group) => group.title.startsWith("Video"))
  const audios = report.groups.filter((group) => group.title.startsWith("Audio"))
  const subtitles = report.groups.filter((group) => group.title.startsWith("Subtitle"))
  const file = files[0]
  const video = videos[0]
  const sheet = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const release = holdBack()
    function onKey(event: KeyboardEvent) {
      if (isBackKey(event)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        onClose()
        return
      }
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") {
        if (event.key.startsWith("Arrow")) {
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      sheet.current?.scrollBy({ top: event.key === "ArrowDown" ? 160 : -160, behavior: "smooth" })
    }
    window.addEventListener("keydown", onKey, true)
    return () => {
      release()
      window.removeEventListener("keydown", onKey, true)
    }
  }, [onClose])

  const fact = (group: MediaGroup | undefined, label: string) =>
    group?.facts.find((entry) => entry.label === label)?.value || ""
  const resolution = resolutionName(fact(video, "Resolution"))
  const container = fact(file, "Container")
  const size = fact(file, "File size")
  const runtime = fact(file, "Runtime")
  const bitrate = fact(file, "Bitrate")
  const codec = fact(video, "Codec")
  const hdr = [...new Set([fact(video, "Range"), fact(video, "Dolby Vision")].filter(Boolean))]
  const audioTracks = audios.map((group, index) => ({
    key: `${group.title}:${index}`,
    language: fact(group, "Language") || "Audio",
    format: audioFormat(fact(group, "Codec")),
    channels: channelName(fact(group, "Layout"), fact(group, "Channels")),
    default: fact(group, "Default") === "Yes",
  }))
  const studioNames = (item.Studios || []).map((studio) => studio.Name || "").filter(Boolean)
  const subtitleLanguages = [...new Set(subtitles.map((group) => fact(group, "Language")).filter(Boolean))]

  return createPortal(
    <div className="info-pop media-pop" role="dialog" aria-modal="true" aria-label="Media info">
      <div className="info-backdrop" onClick={onClose} />
      <div className="info-sheet media-sheet" ref={sheet}>
        <header className="media-head">
          <div className="media-head-copy">
            <p className="media-eyebrow">Media info</p>
            <p className="media-title">{item.Name || "This file"}</p>
          </div>
          <button className="btn tiny" type="button" onClick={onClose} autoFocus>
            Close
          </button>
        </header>

        <div className="media-overview">
          <div className="media-overview-main">
            {resolution ? <span className="media-quality">{resolution}</span> : null}
            <span className="media-format">{codec || (audioTracks.length ? "Audio" : "Media")}</span>
            {hdr.map((label) => (
              <span className="media-badge" key={label}>
                {label}
              </span>
            ))}
          </div>
          <dl className="media-facts">
            {container || size ? (
              <div>
                <dt>File</dt>
                <dd>{[container, size].filter(Boolean).join("  ·  ")}</dd>
              </div>
            ) : null}
            {runtime ? (
              <div>
                <dt>Runtime</dt>
                <dd>{runtime}</dd>
              </div>
            ) : null}
            {bitrate ? (
              <div>
                <dt>Bitrate</dt>
                <dd>{bitrate}</dd>
              </div>
            ) : null}
            {studioNames.length ? (
              <div>
                <dt>Studios</dt>
                <dd>{studioNames.join("  ·  ")}</dd>
              </div>
            ) : null}
          </dl>
          {files.length > 1 ? <p className="media-note">Showing the primary file of {files.length}.</p> : null}
        </div>

        <section className="media-section">
          <h3>Audio</h3>
          {audioTracks.length ? (
            <div className="media-audio-list">
              {audioTracks.map((track) => (
                <div className="media-audio-track" key={track.key}>
                  <span className="media-audio-language">{track.language}</span>
                  <span className="media-audio-format">{[track.channels, track.format].filter(Boolean).join("  ·  ")}</span>
                  {track.default ? <span className="media-default">Default</span> : null}
                </div>
              ))}
            </div>
          ) : (
            <p className="media-empty">No audio track reported.</p>
          )}
        </section>

        <section className="media-section">
          <h3>Subtitles</h3>
          {subtitleLanguages.length ? (
            <p className="media-subtitle-list">{subtitleLanguages.join("  ·  ")}</p>
          ) : (
            <p className="media-empty">None</p>
          )}
        </section>
      </div>
    </div>,
    document.body,
  )
}

/** A resolution a viewer recognises, rather than the exact frame size. */
function resolutionName(value: string) {
  const [width, height] = value.split("×").map((part) => Number(part))
  if (!width || !height) return ""
  if (width >= 3500 || height >= 2000) return "4K"
  if (width >= 2400) return "1440p"
  if (width >= 1800) return "1080p"
  if (width >= 1200) return "720p"
  return `${height}p`
}

/** The sound format as a viewer knows it, not as a codec table names it. */
function audioFormat(value: string) {
  const codec = (value.split(" ")[0] || "").toUpperCase()
  switch (codec) {
    case "AC3":
      return "Dolby Digital"
    case "E-AC3":
      return "Dolby Digital Plus"
    case "TRUEHD":
      return "Dolby TrueHD"
    case "DTS":
      return "DTS"
    case "AAC":
      return "AAC"
    case "FLAC":
      return "FLAC"
    case "OPUS":
      return "Opus"
    case "MP3":
      return "MP3"
    default:
      return codec
  }
}

function channelName(layout: string, count: string) {
  const clean = layout.replace(/\(.*\)/g, "").trim()
  if (clean) {
    if (/^stereo$/i.test(clean)) return "Stereo"
    if (/^mono$/i.test(clean)) return "Mono"
    return clean
  }
  const channels = Number(count)
  return channels ? channelsLabel(channels) : ""
}
