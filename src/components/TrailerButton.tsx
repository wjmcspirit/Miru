import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import { useNavigate } from "react-router-dom"
import * as api from "../lib/api"
import { backdropSrc, primarySrc, thumbSrc } from "../lib/images"
import { isBackKey, noteBackKeydown, ownBack } from "../lib/remote"
import { trailerSearch, youtubeEmbed, youtubeId, youtubeThumb } from "../lib/trailer"
import type { Item } from "../lib/types"
import { useSession } from "../session"
import { PlayIcon, TrailerIcon } from "./Icons"
import { TrailerPopup } from "./TrailerPopup"

interface Choice {
  id: string
  name: string
  source: string
  localId?: string
  url?: string
  image?: string | null
  imageFallback?: string | null
}

export function TrailerButton({
  item,
  onOpen,
  onlyWhenAvailable = false,
  iconOnly = false,
  tooltip = "Watch Trailer",
}: {
  item: Item
  onOpen?: (open: boolean) => void
  /** Render nothing unless the server holds a trailer that can actually play. */
  onlyWhenAvailable?: boolean
  /** Draw the compact 44 circle used by the hero's action row, with its label as a tooltip. */
  iconOnly?: boolean
  /** The words in the circle's tooltip; the accessible name stays explicit. */
  tooltip?: string
}) {
  const { userId } = useSession()
  const navigate = useNavigate()
  const [choices, setChoices] = useState<Choice[]>([])
  const [title, setTitle] = useState(item.Name || "Trailers")
  const [finding, setFinding] = useState(true)
  const [picking, setPicking] = useState(false)
  const [remote, setRemote] = useState<Choice | null>(null)
  // The title's own artwork stays behind the fallback, so a missing trailer reads as this title's
  // screen rather than a black rectangle with a message in it.
  const [art, setArt] = useState(() => backdropSrc(item) || primarySrc(item))
  // A title without a trailer on the server keeps the action: it opens the
  // YouTube search for the title in the same popup instead of the button
  // disappearing from the details page.
  const search = trailerSearch(item)

  useEffect(() => {
    let cancel = false
    const load = async () => {
      let target = item
      if (item.Type === "Episode" && item.SeriesId) target = await api.item(userId, item.SeriesId).catch(() => item)
      if (cancel) return
      const [saved, features, providerTrailers] = await Promise.all([
        api.localTrailers(userId, target.Id).catch(() => ({ Items: [] as Item[] })),
        api.specialFeatures(userId, target.Id).catch(() => [] as Item[]),
        api.metadataTrailers(target.Id).catch(() => []),
      ])
      if (cancel) return
      const parentArt = backdropSrc(target) || primarySrc(target)
      const local = new Map<string, Choice>()
      for (const trailer of [...(saved.Items || []), ...(features || []).filter((entry) => entry.ExtraType === "Trailer")]) {
        if (!trailer.Id || local.has(trailer.Id)) continue
        local.set(trailer.Id, {
          id: trailer.Id,
          name: trailer.Name || "Trailer",
          source: "On this server",
          localId: trailer.Id,
          image: thumbSrc(trailer) || parentArt,
        })
      }
      const remoteByVideo = new Map<string, Choice>()
      const addRemote = (url: string, name: string, official = false) => {
        const videoId = youtubeId(url)
        if (!videoId || !youtubeEmbed(url) || remoteByVideo.has(videoId)) return
        remoteByVideo.set(videoId, {
          id: videoId,
          name: name || "Trailer",
          source: official ? "Official YouTube trailer" : "YouTube",
          url,
          image: youtubeThumb(url, "max"),
          imageFallback: youtubeThumb(url, "hq"),
        })
      }
      for (const trailer of target.RemoteTrailers || []) {
        if (trailer.Url) addRemote(trailer.Url, trailer.Name || "Trailer")
      }
      for (const trailer of providerTrailers) addRemote(trailer.url, trailer.name, trailer.official)
      const remoteChoices = [...remoteByVideo.values()]
      setTitle(target.Name || item.Name || "Trailers")
      setArt(parentArt)
      setChoices([...local.values(), ...remoteChoices])
      setFinding(false)
    }
    setTitle(item.Name || "Trailers")
    setArt(backdropSrc(item) || primarySrc(item))
    setChoices([])
    setFinding(true)
    setPicking(false)
    setRemote(null)
    void load()
    return () => {
      cancel = true
    }
  }, [item, userId])

  useEffect(() => () => onOpen?.(false), [onOpen])

  function play(choice: Choice) {
    setPicking(false)
    if (choice.localId) {
      onOpen?.(false)
      navigate(`/play/${choice.localId}?resume=0`)
      return
    }
    const names = choices.map((entry) => entry.name)
    setRemote({ ...choice, name: choiceLabel(choice.name, Math.max(0, choices.indexOf(choice)), names) })
    onOpen?.(true)
  }

  function closeRemote() {
    setRemote(null)
    onOpen?.(false)
  }

  function openSearch() {
    setPicking(false)
    setRemote({ id: search, name: title, source: "YouTube", url: search })
    onOpen?.(true)
  }

  const label = choices.length > 1 ? "Trailers" : "Trailer"

  // The button is held back until a trailer is known, so an episode never shows
  // an action that would open a search instead of the trailer it promises.
  if (onlyWhenAvailable && !finding && choices.length === 0) return null

  return (
    <>
      <button
        className={iconOnly ? "btn action-circle" : "btn icon-btn"}
        type="button"
        disabled={finding}
        aria-busy={finding}
        aria-label={iconOnly ? (finding ? "Finding trailer" : tooltip) : undefined}
        onClick={() => {
          if (choices.length === 0) openSearch()
          else if (choices.length === 1) play(choices[0])
          else {
            setPicking(true)
            onOpen?.(true)
          }
        }}
      >
        <TrailerIcon size={iconOnly ? 20 : 16} />
        {!iconOnly && (finding ? "Finding trailer…" : label)}
        {iconOnly && <span className="action-tooltip" aria-hidden="true">{tooltip}</span>}
      </button>
      {picking && <TrailerChoices title={title} choices={choices} onPlay={play} onClose={() => { setPicking(false); onOpen?.(false) }} />}
      {remote?.url && <TrailerPopup url={remote.url} title={remote.name} image={art || undefined} onClose={closeRemote} />}
    </>
  )
}

function choiceLabel(name: string, index: number, names: string[]) {
  const key = name.trim().toLowerCase()
  if (names.filter((entry) => entry.trim().toLowerCase() === key).length < 2) return name
  const order = names.slice(0, index + 1).filter((entry) => entry.trim().toLowerCase() === key).length
  return `${name} ${order}`
}

function TrailerArt({ src, fallback }: { src?: string | null; fallback?: string | null }) {
  const [url, setUrl] = useState(src || fallback || "")
  useEffect(() => setUrl(src || fallback || ""), [src, fallback])
  if (!url) {
    return (
      <span className="trailer-art-empty">
        <TrailerIcon size={28} />
      </span>
    )
  }
  return (
    <img
      src={url}
      alt=""
      onLoad={(event) => {
        if (event.currentTarget.naturalWidth > 120 || !fallback || url === fallback) return
        setUrl(fallback)
      }}
      onError={() => {
        if (fallback && url !== fallback) setUrl(fallback)
        else setUrl("")
      }}
    />
  )
}

function TrailerChoices({ title, choices, onPlay, onClose }: { title: string; choices: Choice[]; onPlay: (choice: Choice) => void; onClose: () => void }) {
  const [active, setActive] = useState(0)
  const names = choices.map((choice) => choice.name)
  const current = choices[Math.min(active, choices.length - 1)]

  useEffect(() => {
    // Android hands Back to the activity rather than to the page, so an overlay that only
    // listened for Escape could not be left with the remote: the gallery is registered as the
    // owner of the press, and the keydown path marks the press answered so its native echo
    // cannot also close the page behind it.
    const release = ownBack(() => {
      onClose()
      return true
    })
    function onKey(event: KeyboardEvent) {
      if (!isBackKey(event)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      noteBackKeydown()
      onClose()
    }
    window.addEventListener("keydown", onKey, true)
    return () => {
      release()
      window.removeEventListener("keydown", onKey, true)
    }
  }, [onClose])

  if (!current) return null

  return createPortal(
    <div className="trailer-pop trailer-gallery" role="dialog" aria-modal="true" aria-label="Trailers">
      <div className="trailer-backdrop" onClick={onClose} />
      <div className="trailer-sheet">
        <div className="trailer-bar">
          <div className="trailer-heading">
            <p className="kicker">Trailers</p>
            <h2>{title}</h2>
          </div>
          <button className="btn tiny trailer-close" type="button" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="trailer-stage" onClick={() => onPlay(current)}>
          <TrailerArt src={current.image} fallback={current.imageFallback} />
          <span className="trailer-source">{current.source}</span>
          <span className="trailer-play">
            <PlayIcon size={28} />
          </span>
        </div>
        <div className="trailer-strip">
          {choices.map((choice, index) => {
            const label = choiceLabel(choice.name, index, names)
            return (
              <button
                key={choice.id}
                className="trailer-card"
                type="button"
                autoFocus={index === 0}
                aria-current={index === active ? "true" : undefined}
                aria-label={`${label}, ${choice.source}`}
                onFocus={() => setActive(index)}
                onMouseEnter={() => setActive(index)}
                onClick={() => onPlay(choice)}
              >
                <span className="trailer-card-art">
                  <TrailerArt src={choice.image} fallback={choice.imageFallback} />
                </span>
                <span className="trailer-card-name">{label}</span>
              </button>
            )
          })}
        </div>
      </div>
    </div>,
    document.body,
  )
}
