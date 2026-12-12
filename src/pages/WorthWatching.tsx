import { useEffect, useMemo, useState } from "react"
import { PosterCard } from "../components/Cards"
import { HeroCarousel } from "../components/HeroCarousel"
import { SegmentedPills, type SegmentedPillOption } from "../components/SegmentedPills"
import { Loading, Problem } from "../components/Status"
import { useCinemaStage, usePinnedArt, useStageActions } from "../components/Stage"
import * as api from "../lib/api"
import { worthDetail } from "../lib/format"
import { ownBackdropSrc } from "../lib/images"
import { FEATURED_LIMIT, shuffle } from "../lib/heroDeck"
import { itemCardHref } from "../lib/seasons"
import type { Item } from "../lib/types"
import { usePrefs, useSession } from "../session"

/** The two kinds Worth watching draws. The endpoint itself only sends titles scored 7.5 or better. */
type WorthKind = "movies" | "shows"

const WORTH_KINDS: readonly (SegmentedPillOption<WorthKind> & { type: "Movie" | "Series"; noun: string; plural: string })[] = [
  { id: "movies", label: "Movies", type: "Movie", noun: "movie", plural: "movies" },
  { id: "shows", label: "TV Shows", type: "Series", noun: "TV show", plural: "TV shows" },
]

/** The threshold the server uses; the page names it in the count and applies it to the items it has. */
const WORTH_THRESHOLD = 7.5

/** The last kind chosen, kept for the session so a return to the page does not reset the filter. */
let lastWorthKind: WorthKind = "movies"

/** Recommendations as a full browse page, with the same rotating feature as the libraries. */
export function WorthWatchingPage() {
  const { userId } = useSession()
  const { prefs } = usePrefs()
  const { hover, holdPin } = useStageActions()
  const [items, setItems] = useState<Item[]>([])
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading")
  const [error, setError] = useState("")
  const [heroSlide, setHeroSlide] = useState<Item | null>(null)
  const [kind, setKind] = useState<WorthKind>(lastWorthKind)
  const activeKind = WORTH_KINDS.find((option) => option.id === kind) || WORTH_KINDS[0]

  function chooseKind(next: WorthKind) {
    if (next === kind) return
    lastWorthKind = next
    setHeroSlide(null)
    setKind(next)
  }

  function load() {
    setStatus("loading")
    setError("")
    api
      .worthWatching(userId, { all: true })
      .then((result) => {
        setItems(result.Items || [])
        setStatus("ready")
      })
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Could not load recommendations.")
        setStatus("error")
      })
  }

  useEffect(() => {
    let current = true
    setStatus("loading")
    setError("")
    api
      .worthWatching(userId, { all: true })
      .then((result) => {
        if (!current) return
        setItems(result.Items || [])
        setStatus("ready")
      })
      .catch((caught: unknown) => {
        if (!current) return
        setError(caught instanceof Error ? caught.message : "Could not load recommendations.")
        setStatus("error")
      })
    return () => {
      current = false
    }
  }, [userId])

  useEffect(() => {
    hover(null)
  }, [hover])

  // The server's shelf is the 7.5 pool. The client keeps the type in force and applies the same
  // floor to the scores it was sent, so a malformed or older answer cannot put a lower-rated title
  // under a count that says every title here is 7.5 or higher.
  const shown = useMemo(
    () =>
      items.filter(
        (item) =>
          item.Type === activeKind.type &&
          typeof item.CommunityRating === "number" &&
          item.CommunityRating >= WORTH_THRESHOLD,
      ),
    [items, activeKind.type],
  )

  const heroDeck = useMemo(() => shuffle(shown).slice(0, FEATURED_LIMIT), [shown])
  const heroItem = heroSlide && heroDeck.some((item) => item.Id === heroSlide.Id) ? heroSlide : heroDeck[0] || null

  useCinemaStage(Boolean(heroItem))
  useEffect(() => {
    holdPin(Boolean(heroItem))
    return () => holdPin(false)
  }, [heroItem, holdPin])
  usePinnedArt(heroItem, Boolean(heroItem && !ownBackdropSrc(heroItem)))

  if (status === "loading") return <Loading label="Loading recommendations" />
  if (status === "error") return <Problem message={error} onRetry={load} />

  const wide = prefs.libraryStyle === "landscape"
  const countLine = shown.length
    ? `${shown.length} ${shown.length === 1 ? activeKind.noun : activeKind.plural} rated ${WORTH_THRESHOLD} or higher`
    : `No ${activeKind.plural} rated ${WORTH_THRESHOLD} or higher`
  return (
    <div className="favorites-page worth-page">
      {heroItem && (
        <div className="library-hero">
          <HeroCarousel
            items={heroDeck}
            variant="plex"
            onActive={setHeroSlide}
            onTrailer={() => undefined}
            label="Worth watching"
          />
        </div>
      )}
      <header className="page-head library-head worth-head">
        <div>
          <p className="eyebrow">Picked for you</p>
          <h1>Worth watching</h1>
          <p className="count-line">{countLine}</p>
        </div>
        <SegmentedPills
          className="worth-filter"
          options={WORTH_KINDS}
          value={kind}
          onChange={chooseKind}
          label="Worth watching filter"
          navStop
          navEnterActive
        />
      </header>
      {shown.length === 0 ? (
        <div className="problem">
          <p>
            {items.length === 0
              ? "Movies and shows rated 7.5 or higher will appear here when their ratings are available."
              : `No ${activeKind.plural} rated ${WORTH_THRESHOLD} or higher yet.`}
          </p>
        </div>
      ) : (
        <div className={`grid ${wide ? "landscape" : "poster"} size-${prefs.posterSize}`}>
          {shown.map((item) => (
            <PosterCard
              key={item.Id}
              item={item}
              layout={wide ? "wide" : "poster"}
              size={prefs.posterSize}
              href={itemCardHref(item)}
              detail={worthDetail(item, prefs.ratings)}
            />
          ))}
        </div>
      )}
    </div>
  )
}
