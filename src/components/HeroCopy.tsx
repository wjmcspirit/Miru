import { Fragment, useRef, useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import * as api from "../lib/api"
import { collectionSizeLabel } from "../lib/collections"
import { canMarkWatched, episodeCode, formatRuntime, isInProgress } from "../lib/format"
import { openLabel } from "../lib/heroDeck"
import { itemCardHref } from "../lib/seasons"
import { usePrefs, useSession } from "../session"
import type { Item } from "../lib/types"
import { CheckIcon, HeartIcon, InfoIcon, PlayIcon } from "./Icons"
import { MetaLine, MetaText, SEPARATOR } from "./Meta"
import { RatingAction, RatingBadges, externalScore } from "./Rating"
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
 */
export function HeroCopy({
  face,
  onTrailer,
  plain = false,
  pager,
}: {
  face: HeroFace
  onTrailer: (open: boolean) => void
  /**
   * The open copy: the badge, the title, one fact line, the description and the buttons on the
   * page's own ink, with no floating blocks and no pane. Home's feature uses it.
   */
  plain?: boolean
  /** The carousel's dots, drawn under the actions in the open copy. */
  pager?: ReactNode
}) {
  const { userId } = useSession()
  const { item, presentation, playHref, playLabel, detail, eyebrow: givenEyebrow, flow } = face
  // The favorite is the copy's own state, the way the trailer button's is: this block is
  // keyed on the item, so a copy that moves to the next title starts from whatever the
  // server says about that title, and a press that fails puts the button back where it was.
  // The button is never disabled while a press is in flight - a disabled control drops the
  // remote's focus - so the guard is a ref instead.
  const [favorite, setFavorite] = useState<boolean | null>(null)
  const [watched, setWatched] = useState<boolean | null>(null)
  const saving = useRef(false)
  const savingWatched = useRef(false)
  const favorited = favorite ?? Boolean(item.UserData?.IsFavorite)
  const isWatched = watched ?? Boolean(item.UserData?.Played)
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
  // The open copy leaves a film's eyebrow blank on the television, where the picture is the
  // label. A phone has the copy under its picture, so it states the one word there as well.
  const mobileEyebrow = !eyebrow && (item.Type === "Movie" || item.Type === "Series") ? item.Type : ""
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

  // The watched mark follows the same rule as the favourite: the server seeds it and a press
  // that fails puts it back where it was.
  async function toggleWatched() {
    if (savingWatched.current) return
    const next = !isWatched
    savingWatched.current = true
    setWatched(next)
    try {
      await api.setPlayed(userId, item.Id, next)
    } catch {
      setWatched(!next)
    } finally {
      savingWatched.current = false
    }
  }

  // One box for the title, of one height, in both shapes: a logo, a name in type and the name of
  // an episode all sit in the same space, so nothing under them moves when the hero turns to a
  // title the server describes at a different length.
  const title = (
    <div className="hero-title">
      <TitleLogo key={item.Id} item={item} />
    </div>
  )
  const favoriteLabel = favorited ? "Remove from Favorites" : "Add to Favorites"
  const watchedLabel = isWatched ? "Mark as Unwatched" : "Mark as Watched"
  // On a television the feature carries no buttons, as in Plex and Wholphin; titles open from the shelves.
  const tvHero = document.documentElement.classList.contains("television")
  // On a television the feature carries one button, as in Plex: Details for a film or a show, Play for
  // an episode. The rest of the row of controls is left to the title's own page.
  const tvButton = (
    <div className="actions" data-nav-flow={flow}>
      {episode ? (
        <Link className="btn btn-primary" to={href} aria-label={label}>
          <PlayIcon size={18} />
          <span className="btn-label">{label}</span>
        </Link>
      ) : (
        <Link className="btn btn-primary" to={detailsTo} aria-label="Details">
          <InfoIcon size={18} />
          <span className="btn-label">Details</span>
        </Link>
      )}
    </div>
  )
  const actions = tvHero ? tvButton : (
    <div className="actions" data-nav-flow={flow}>
      {/* The one filled button: the title's primary action, with the play mark and bold ink. */}
      <Link className="btn btn-primary" to={href} aria-label={label}>
        <PlayIcon size={18} />
        <span className="btn-label">{label}</span>
      </Link>
      {/* Everything else is a 44 circle. The words are the tooltip and the accessible name, so the
          row stays one clean line of marks on a television. Details is offered unless the primary
          action already opens it: a series' own button opens the series, so a second one saying
          the same thing is one stop too many for the remote. */}
      {href !== detailsTo && (
        <Link className="btn action-circle" to={detailsTo} aria-label="Details">
          <InfoIcon size={20} />
          <span className="action-tooltip" aria-hidden="true">Details</span>
        </Link>
      )}
      {/* The phone's one-row design keeps an Info circle even when the primary action already
          opens the same page. It is hidden everywhere else, where a duplicate stop would only
          make the remote cross the same action twice. */}
      {href === detailsTo && (
        <Link className="btn action-circle hero-info-mobile" to={detailsTo} aria-label="Details">
          <InfoIcon size={20} />
          <span className="action-tooltip" aria-hidden="true">Details</span>
        </Link>
      )}
      {/* The same favorite the title's own page offers, so the action the viewer reaches
          for after watching a trailer is here as well. It is a real action, not a stop
          for the remote to cross on the way to something else. */}
      {item.Type !== "Person" && (
        <button
          className={`btn action-circle ${favorited ? "on" : ""}`}
          type="button"
          aria-pressed={favorited}
          aria-label={favoriteLabel}
          onClick={() => void toggleFavorite()}
        >
          <HeartIcon size={20} />
          <span className="action-tooltip" aria-hidden="true">{favoriteLabel}</span>
        </button>
      )}
      <RatingAction item={item} iconOnly />
      {canMarkWatched(item) && (
        <button
          className={`btn action-circle watched-action ${isWatched ? "on" : ""}`}
          type="button"
          aria-pressed={isWatched}
          aria-label={watchedLabel}
          onClick={() => void toggleWatched()}
        >
          <CheckIcon size={20} />
          <span className="action-tooltip" aria-hidden="true">{watchedLabel}</span>
        </button>
      )}
      {(item.Type === "Movie" || item.Type === "Series" || episode) && (
        <TrailerButton key={item.Id} item={item} onOpen={onTrailer} iconOnly />
      )}
    </div>
  )

  // The open copy: the badge, the title, one fact line, the description and the buttons. It is a
  // single column on the page's own ink - no floating block above a pane and no pane at all - and
  // a series' season count joins the fact line rather than standing on a line of its own.
  // The television's open copy, in Plex's order: the title's logo, an episode's own name, one line
  // of facts, a short synopsis, then the one button. There is no pill saying Movie or Series; the
  // picture and the shelf already say what it is.
  if (plain && tvHero) {
    return (
      <div className="hero-copy hero-copy-plain hero-copy-tv">
        {title}
        {/* The slot is always there, so the facts, synopsis and button sit at the same height for a
            film as for an episode and do not move when the hero turns. */}
        <p className="tv-episode-name">{episode ? item.Name : ""}</p>
        {episode ? <TvEpisodeFacts item={item} /> : <SplitMeta item={item} fallback={under} />}
        {item.Overview ? <Synopsis text={item.Overview} title={item.Name || "Description"} /> : <div className="tv-synopsis-slot" aria-hidden="true" />}
        {actions}
        {pager}
      </div>
    )
  }

  if (plain) {
    return (
      <div className="hero-copy hero-copy-plain">
        <p className="eyebrow">
          {eyebrow}
          {mobileEyebrow ? <span className="eyebrow-mobile-type">{mobileEyebrow}</span> : null}
        </p>
        {title}
        <SplitMeta item={item} fallback={under} />
        {item.Overview ? <Synopsis text={item.Overview} title={item.Name || "Description"} /> : null}
        {actions}
        {pager}
      </div>
    )
  }

  return (
    <div className="hero-copy hero-copy-glass">
      {/* The badge and the title stand on the picture itself: they are the hero's own name, and a
          pane behind them would read as one block with the facts under it. The 15-unit gap below
          them is the copy's own rhythm, not the pane's padding. */}
      <div className="hero-float">
        <p className="eyebrow">{eyebrow}</p>
        {title}
      </div>
      {/* The pane is the compact one: the facts, the description and the buttons, and nothing
          else. It is the same dark glass as the navigation's pills, so a neon or nearly white
          frame cannot wash out the words that are read and pressed. */}
      <div className="hero-glass">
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
        {actions}
      </div>
    </div>
  )
}

/** An episode's fact line on the television: season and episode, air date, length, certificate. */
function TvEpisodeFacts({ item }: { item: Item }) {
  const code = [item.ParentIndexNumber, item.IndexNumber].every((n) => n != null) ? `S${item.ParentIndexNumber} • E${item.IndexNumber}` : episodeCode(item)
  const aired = item.PremiereDate ? new Date(item.PremiereDate) : null
  const date = aired && !Number.isNaN(aired.getTime()) ? aired.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : ""
  const length = formatRuntime(item.RunTimeTicks)
  const fields = [code, date, length].filter(Boolean)
  if (!fields.length && !item.OfficialRating) return null
  return (
    <p className="kicker hero-split-meta tv-episode-facts">
      {fields.map((text, index) => (
        <span key={index}>{text}</span>
      ))}
      {item.OfficialRating ? <span className="tv-rating">{item.OfficialRating}</span> : null}
    </p>
  )
}

/**
 * The hero's one fact line: year, certificate, score and a pair of genres, in that order.
 *
 * The open copy is a poster's own pitch, so it states the four things a viewer chooses by and
 * leaves the rest to the title's page. A field the server did not send is left out, and the
 * rating's star is drawn by the same rule as every other rating in the app.
 */
function SplitMeta({ item, fallback }: { item: Item; fallback?: string }) {
  const { prefs } = usePrefs()
  const fields = [
    item.ProductionYear ? String(item.ProductionYear) : "",
    item.OfficialRating || "",
    (item.Genres || []).slice(0, 2).join(", "),
  ].filter(Boolean)
  const hasRating =
    prefs.ratings !== "none" &&
    Boolean(
      externalScore(item, prefs.ratings) ||
        item.UserRating ||
        item.UserData?.Rating ||
        (item.ServerRatingCount || 0) > 1,
    )
  // A collection can have none of those fields; its count is the one fact it always has.
  if (!fields.length && !hasRating) return fallback ? <p className="kicker hero-split-meta">{fallback}</p> : null
  return (
    <p className="kicker hero-split-meta">
      {fields.map((text, index) => (
        <Fragment key={index}>
          {index > 0 ? SEPARATOR : null}
          <MetaText text={text} />
        </Fragment>
      ))}
      {hasRating && fields.length > 0 ? SEPARATOR : null}
      <RatingBadges item={item} />
    </p>
  )
}

function labelFor(type: string) {
  if (type === "MusicAlbum") return "Album"
  if (type === "Series") return "Series"
  if (type === "BoxSet") return "Collection"
  return type
}
