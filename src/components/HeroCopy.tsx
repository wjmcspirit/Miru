import { useRef, useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import * as api from "../lib/api"
import { collectionSizeLabel } from "../lib/collections"
import { episodeCode, isInProgress } from "../lib/format"
import { openLabel } from "../lib/heroDeck"
import { itemCardHref } from "../lib/seasons"
import { useSession } from "../session"
import type { Item } from "../lib/types"
import { HeartIcon, InfoIcon, PlayIcon } from "./Icons"
import { MetaLine } from "./Meta"
import { TitleLogo } from "./Title"
import { Synopsis } from "./Synopsis"
import { TrailerButton } from "./TrailerButton"

export interface HeroFace {
  item: Item
  presentation?: "new-episode"
  playHref?: string
  playLabel?: string
  detail?: string
  eyebrow?: string
  /** `"stack"`: the remote walks the hero's actions with Up and Down as well as sideways. */
  flow?: "stack"
}

/**
 * Everything a featured title says about itself, for one title.
 *
 * It is one block of copy - what the title is called, what it is, what it is about, and what a
 * viewer can do with it - and it is drawn from the item it is handed and nothing else. A screen that
 * shows a different title renders a different copy or none at all, so the text can never describe
 * one title over another title's picture.
 *
 * `leading` and `trailing` are the caller's own controls in the same row of actions: a carousel
 * brackets the row with its Previous and Next controls, and a single-slide hero passes nothing.
 */
export function HeroCopy({
  face,
  onTrailer,
  leading,
  trailing,
}: {
  face: HeroFace
  onTrailer: (open: boolean) => void
  leading?: ReactNode
  trailing?: ReactNode
}) {
  const { userId } = useSession()
  const { item, presentation, playHref, playLabel, detail, eyebrow: givenEyebrow, flow } = face
  // The favorite is the copy's own state, the way the trailer button's is: this block is
  // keyed on the item, so a copy that moves to the next title starts from whatever the
  // server says about that title, and a press that fails puts the button back where it was.
  // The button is never disabled while a press is in flight - a disabled control drops the
  // remote's focus - so the guard is a ref instead.
  const [favorite, setFavorite] = useState<boolean | null>(null)
  const saving = useRef(false)
  const favorited = favorite ?? Boolean(item.UserData?.IsFavorite)
  const series = item.Type === "Series"
  const episode = item.Type === "Episode"
  // A collection, an album, a playlist and a photo album are not played but opened: a hero that
  // featured one and offered to play it would be offering something that leads nowhere. A person is
  // the same answer - their page is a filmography, not something to play - so a person a shelf
  // features is opened on that page. Every other title - a film, a series, an episode, a video - has
  // a playback page of its own.
  const openable = item.Type === "BoxSet" || item.Type === "MusicAlbum" || item.Type === "Playlist" || item.Type === "PhotoAlbum" || item.Type === "Person"
  const freshEpisode = presentation === "new-episode" && episode
  const href = playHref || (series || openable ? `/item/${item.Id}` : `/play/${item.Id}?resume=1`)
  // The same rule every other screen asks: a title is something to carry on with only while
  // `isInProgress` says it is, so the hero's button never says Resume for a title the row below
  // it would not offer, or for one already watched.
  const label = playLabel || (series ? "View series" : openable ? openLabel(item.Type) : isInProgress(item) ? "Resume" : "Play")
  const detailsTo = item.Type === "Episode" ? itemCardHref(item) : `/item/${item.Id}`
  const episodeLine = [episodeCode(item), item.Name].filter(Boolean).join(" · ")
  const eyebrow =
    givenEyebrow ??
    (episode
      ? freshEpisode
        ? ""
        : [item.SeriesName, episodeCode(item)].filter(Boolean).join(" · ")
      : item.Type && item.Type !== "Movie"
        ? labelFor(item.Type)
        : "")
  // A show states how long it runs in seasons where an episode states its own name: both are what
  // the line under the title is for, and neither is invented - the server's own count is drawn,
  // and a show it does not count simply has no line there.
  const seasons = series && item.ChildCount ? `${item.ChildCount} ${item.ChildCount === 1 ? "season" : "seasons"}` : ""
  const under =
    detail ||
    (episode ? (freshEpisode ? episodeLine : item.Name) : seasons) ||
    // A collection says how many titles are in it, where a show says how many seasons it has.
    (item.Type === "BoxSet" ? collectionSizeLabel(item.ChildCount) : "")

  async function toggleFavorite() {
    if (saving.current) return
    const next = !favorited
    saving.current = true
    setFavorite(next)
    try {
      await api.setFavorite(userId, item.Id, next)
    } catch {
      setFavorite(!next)
    } finally {
      saving.current = false
    }
  }

  return (
    <div className="hero-copy">
      <p className="eyebrow">{eyebrow}</p>
      {/* One box for the title, of one height: a logo, a name in type and the name of an
          episode all sit in the same space, so nothing under them moves when the hero turns
          to a title the server describes at a different length. */}
      <div className="hero-title">
        <TitleLogo key={item.Id} item={item} />
      </div>
      <p className="hero-episode">{under}</p>
      {/* The line states what the title is, not what it is like. Its genres are drawn as doors on
          its own page, where each one opens the library narrowed to that genre, so a hero's line
          carries the title's own facts and every hero says the same thing about the title it
          features. */}
      <MetaLine item={item} />
      {/* A title the server has not described simply has no description line: the copy is the
          title, its facts and its actions, and nothing is invented to fill the space where a
          synopsis would be. */}
      {item.Overview ? <Synopsis text={item.Overview} title={item.Name || "Description"} /> : null}
      <div className="actions" data-nav-flow={flow}>
        {leading}
        <Link className="btn btn-primary" to={href}>
          <PlayIcon />
          {label}
        </Link>
        {/* Details is offered unless the primary action already opens it: a series' own button
            opens the series, so a second one saying the same thing is one stop too many for the
            remote. */}
        {href !== detailsTo && (
          <Link className="btn" to={detailsTo}>
            <InfoIcon size={16} />
            Details
          </Link>
        )}
        {/* The same favorite the title's own page offers, so the action the viewer reaches
            for after watching a trailer is here as well. It is a real action, not a stop
            for the remote to cross on the way to something else. */}
        {item.Type !== "Person" && (
          <button
            className={`btn icon-btn ${favorited ? "on" : ""}`}
            type="button"
            aria-pressed={favorited}
            onClick={() => void toggleFavorite()}
          >
            <HeartIcon size={16} />
            {favorited ? "Favorited" : "Favorite"}
          </button>
        )}
        {(item.Type === "Movie" || item.Type === "Series" || episode) && <TrailerButton key={item.Id} item={item} onOpen={onTrailer} />}
        {trailing}
      </div>
    </div>
  )
}

function labelFor(type: string) {
  if (type === "MusicAlbum") return "Album"
  if (type === "Series") return "Series"
  if (type === "BoxSet") return "Collection"
  return type
}
