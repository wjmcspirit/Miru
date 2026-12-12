import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import * as api from "../lib/api"
import { isBackKey, noteBackKeydown, ownBack } from "../lib/remote"
import type { Item, RatingsDisplay } from "../lib/types"
import { usePrefs, useSession } from "../session"
import { StarIcon } from "./Icons"

function validScore(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 10 ? value : null
}

/** The external score, kept apart from everything the viewer has written. */
export function externalScore(item: Item, display: RatingsDisplay = "both"): number | null {
  if (display === "none") return null
  const critic = validScore(item.CriticRating)
  const community = validScore(item.CommunityRating)
  if (display === "community") return community
  if (display === "critic") return critic || community
  return critic || community
}

function format(score: number) {
  return score.toFixed(1)
}

/**
 * The viewer's own score for one title, plus the server mean, with the live updates the API
 * broadcasts when either changes. The hooks are separate from the item object so a hero does not
 * have to be re-read after the picker closes.
 */
export function useItemRating(item: Item) {
  const [rating, setRating] = useState<number | null>(validScore(item.UserRating ?? item.UserData?.Rating))
  const [average, setAverage] = useState<number | undefined>(item.ServerAverageRating)
  const [count, setCount] = useState(item.ServerRatingCount || 0)

  useEffect(() => {
    setRating(validScore(item.UserRating ?? item.UserData?.Rating))
    setAverage(item.ServerAverageRating)
    setCount(item.ServerRatingCount || 0)
  }, [item.Id, item.UserRating, item.UserData?.Rating, item.ServerAverageRating, item.ServerRatingCount])

  useEffect(
    () =>
      api.watchRatings((change) => {
        if (change.itemId !== item.Id) return
        setRating(change.rating)
        setAverage(change.average)
        setCount(change.count)
      }),
    [item.Id],
  )

  return { rating, average, count }
}

/**
 * The scores a title states in one line: the external score in the app's gold, then the viewer's
 * own score in Miru blue, then a server badge only once more than one account has rated it.
 */
export function RatingBadges({ item, className = "" }: { item: Item; className?: string }) {
  const { prefs } = usePrefs()
  const { rating, average, count } = useItemRating(item)
  const external = externalScore(item, prefs.ratings)
  if (prefs.ratings === "none") return null
  if (!external && !rating && count < 2) return null
  return (
    <span className={`rating-badges ${className}`.trim()}>
      {external && (
        <span className="rating-external" aria-label={`Critic score ${format(external)} out of 10`}>
          {format(external)} <StarIcon size={12} className="star" />
        </span>
      )}
      {rating != null && (
        <span className="rating-pill rating-you" aria-label={`Your rating ${format(rating)} out of 10`}>
          You {format(rating)} <StarIcon size={11} className="star" />
        </span>
      )}
      {count > 1 && average != null && (
        <span
          className="rating-pill rating-server"
          title={`Average of ${count} server ratings`}
          aria-label={`Server average ${format(average)} out of 10 from ${count} ratings`}
        >
          Server {format(average)} <StarIcon size={11} className="star" />
          <span className="rating-count">{count}</span>
        </span>
      )}
    </span>
  )
}

function canRate(item: Item) {
  return item.Type !== "Person" && item.Type !== "BoxSet" && item.Type !== "CollectionFolder" && item.Type !== "Folder"
}

/**
 * The compact rate control. It is a circular star in a hero's row of secondary actions and a
 * labelled button on a title's page; both open the same ten-point picker.
 */
export function RatingAction({
  item,
  iconOnly = false,
  className = "",
  tooltip = "Rate this title",
}: {
  item: Item
  iconOnly?: boolean
  className?: string
  /** The words in the circle's tooltip; the accessible name stays "Rate this title". */
  tooltip?: string
}) {
  const { userId } = useSession()
  const { rating, average, count } = useItemRating(item)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const trigger = useRef<HTMLButtonElement>(null)
  if (!canRate(item) || !item.Id) return null
  const label = rating != null ? `You ${format(rating)}` : "Rate"

  // Return the remote to the control that opened the picker, including when the picker closes
  // itself after a save. Otherwise a D-pad user is left with focus nowhere after every rating.
  function close() {
    // The trigger stays mounted while the dialog is a portal, so focus it before the dialog goes.
    trigger.current?.focus()
    setOpen(false)
  }

  async function save(value: number | null) {
    if (saving) return
    setSaving(true)
    setError("")
    try {
      await api.setRating(userId, item.Id, value)
      close()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save your rating.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <button
        ref={trigger}
        className={iconOnly ? `btn action-circle rating-action ${className}`.trim() : `btn icon-btn rating-action ${className}`.trim()}
        type="button"
        aria-label="Rate this title"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setError("")
          setOpen(true)
        }}
      >
        <StarIcon size={iconOnly ? 20 : 16} className="star" />
        {!iconOnly && label}
        {iconOnly && <span className="action-tooltip" aria-hidden="true">{tooltip}</span>}
      </button>
      {open && (
        <RatingDialog
          title={item.Name || "this title"}
          rating={rating}
          average={average}
          count={count}
          saving={saving}
          error={error}
          onSave={(value) => void save(value)}
          onClose={() => {
            if (!saving) close()
          }}
        />
      )}
    </>
  )
}

function RatingDialog({
  title,
  rating,
  average,
  count,
  saving,
  error,
  onSave,
  onClose,
}: {
  title: string
  rating: number | null
  average?: number
  count: number
  saving: boolean
  error: string
  onSave: (value: number | null) => void
  onClose: () => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const seat = useRef<HTMLButtonElement>(null)
  // A half-star score has no exact button; focus its nearest whole star so the remote starts
  // where the viewer is, not at the first star.
  const seated = rating == null ? 10 : Math.min(10, Math.max(1, Math.round(rating)))

  useEffect(() => {
    const release = ownBack(() => {
      onClose()
      return true
    })
    function onKey(event: KeyboardEvent) {
      if (isBackKey(event)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        noteBackKeydown()
        onClose()
        return
      }
      if (!event.key.startsWith("Arrow")) return
      const buttons = [...(root.current?.querySelectorAll<HTMLButtonElement>(".rating-stars button") || [])].filter(
        (button) => !button.disabled,
      )
      if (buttons.length === 0) return
      event.preventDefault()
      event.stopImmediatePropagation()
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
      // The ten stars are a 5 x 2 grid, so Left/Right move one star and Up/Down move one row.
      const columns = 5
      const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" ? -columns : columns
      const back = step < 0
      const next = current < 0 ? (back ? buttons.length - 1 : 0) : (current + step + buttons.length) % buttons.length
      buttons[next]?.focus()
    }
    window.addEventListener("keydown", onKey, true)
    return () => {
      release()
      window.removeEventListener("keydown", onKey, true)
    }
  }, [onClose])

  useEffect(() => {
    seat.current?.focus()
  }, [])

  return createPortal(
    <div className="rating-pop" role="dialog" aria-modal="true" aria-label={`Rate ${title}`}>
      <div className="rating-backdrop" onClick={onClose} />
      <div className="rating-dialog" ref={root}>
        <p className="kicker">Your rating</p>
        <h2>{title}</h2>
        <p className="rating-current">
          {rating != null ? `You rated this ${format(rating)} out of 10.` : "Choose a score from 1 to 10."}
          {count > 1 && average != null ? ` Server average ${format(average)} from ${count} ratings.` : ""}
        </p>
        <div className="rating-stars" role="group" aria-label="Rating from 1 to 10">
          {Array.from({ length: 10 }, (_, index) => index + 1).map((value) => (
            <button
              key={value}
              ref={value === seated ? seat : undefined}
              className={`rating-star ${rating != null && value <= rating ? "on" : ""}`}
              type="button"
              disabled={saving}
              aria-label={`Rate ${value} out of 10`}
              aria-pressed={rating === value}
              onClick={() => onSave(value)}
            >
              <StarIcon size={22} className="star" />
              <span>{value}</span>
            </button>
          ))}
        </div>
        {error && <p className="rating-error">{error}</p>}
        <div className="rating-actions">
          {rating != null && (
            <button className="btn tiny" type="button" disabled={saving} onClick={() => onSave(null)}>
              Remove rating
            </button>
          )}
          <button className="btn tiny" type="button" disabled={saving} onClick={onClose}>
            {saving ? "Saving…" : "Close"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
