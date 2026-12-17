import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useLocation, useNavigate, useNavigationType, useParams } from "react-router-dom"
import { PosterCard } from "../components/Cards"
import { HeroCarousel } from "../components/HeroCarousel"
import { useFocusedItem } from "../lib/focusItems"
import { SegmentedPills } from "../components/SegmentedPills"
import { Loading, Problem } from "../components/Status"
import { useCinemaStage, usePinnedArt, useStageActions } from "../components/Stage"
import * as api from "../lib/api"
import { favoriteVersion, keptShelf, rememberShelf } from "../lib/favoriteShelf"
import { collectionSizeLabel } from "../lib/collections"
import {
  FEATURED_LIMIT,
  favoriteCategories,
  favoriteCategory,
  favoriteCountLabel,
  favoriteHeroDeck,
  favoritesInCategory,
  type FavoriteCategory,
} from "../lib/heroDeck"
import { ownBackdropSrc } from "../lib/images"
import { keepDeck, keptDeck } from "../lib/heroSeat"
import { openAtTop, placeFocus } from "../lib/remote"
import { itemCardHref } from "../lib/seasons"
import type { Item } from "../lib/types"
import { usePrefs, useSession } from "../session"

/**
 * The favorite the page was showing when the viewer last left it.
 *
 * Kept beside the page rather than in a ref because the page is unmounted by the router: the ref
 * would be gone by the time they came back, and the hero would open on the same title again. It is
 * only a hint - `favoriteHeroDeck` uses it to keep a revisit from opening on the same favorite -
 * and the shelf itself is never reordered by it.
 */
let lastFavoriteHero = ""

/**
 * The viewer's own shelf: the titles they hearted, as a personal library rather than a grid with a
 * picture behind it.
 *
 * The page has the same shape as every other cinematic screen - the shared carousel over a heading,
 * a count and the grid - so a favorite is browsed the way anything else is. What is its own is the row of
 * categories across the top: All, Movies, TV Shows, Episodes, Collections and People, each of which
 * narrows what is drawn and gives that narrowing an address of its own, so Back is a step out of the
 * category rather than out of Favorites. All is what the page opens on, so a shelf the viewer has
 * not categorised is still the whole of what they saved.
 *
 * The list is the server's own answer to "what is favorited", one card each: an episode the viewer
 * hearted is a favorite of its own and is not folded into its series, and a favorited series does
 * not put its episodes here. A category the server cannot fill - People, on a server with no
 * endpoint that knows about people - is not offered at all.
 */
export function FavoritesPage() {
  const { userId } = useSession()
  const { prefs } = usePrefs()
  const { hover, holdPin } = useStageActions()
  // The shelf the last visit read, painted before this visit reads again. See `favoriteShelf`.
  const kept = keptShelf(userId)
  const [items, setItems] = useState<Item[]>(kept?.items || [])
  // Whether the server answered for the people the viewer favorited: a server that cannot is not
  // offered a People category, rather than being offered one that can never hold anything. Until
  // the answer arrives the shelf offers none - and the address is not corrected before then (see
  // below), so a link to People still opens People on a server that has people.
  const [people, setPeople] = useState(kept ? kept.people : false)
  const [status, setStatus] = useState<"loading" | "ready" | "error">(kept ? "ready" : "loading")
  const [error, setError] = useState("")
  // The same removal, drawn: the page's own hero offers the button a title's page does, on the
  // favorite it is featuring, and the grid leaves with it as soon as the server accepts the press.
  // The copy a later visit paints is pruned by `favoriteWritten`, which hears the write whether or
  // not the page is mounted; this is the copy on screen now.
  useEffect(
    () =>
      api.watchFavorites(({ userId: changed, itemId, favorite }) => {
        if (favorite || changed !== userId) return
        setItems((current) =>
          current.some((item) => item.Id === itemId) ? current.filter((item) => item.Id !== itemId) : current,
        )
      }),
    [userId],
  )
  // The category is the address, not a piece of state: `/favorites` is the whole shelf and
  // `/favorites/movies` is one of them. A screen with a URL of its own is what makes Back work -
  // the browser's Back button, the remote's Back key and Android's all end a screen the same way -
  // instead of the row narrowing in place and Back leaving Favorites for whatever page came before.
  const { category: requested = "" } = useParams()
  const navigate = useNavigate()
  const { pathname } = useLocation()

  /** Reads the shelf. `again` is the viewer pressing Retry, the one time the shelf is put away. */
  function load(again = false) {
    if (again) setStatus("loading")
    // The write count when this answer was asked for. A removal numbered after it cannot be in
    // the answer, which is what the filter below is for.
    const askedAt = favoriteVersion()
    api
      .favorites(userId)
      .then((result) => {
        // A removal numbered after this answer was asked for cannot be in it, so the shelf kept
        // beside the page filters it out here, rather than the page drawing the card again for a
        // moment when the answer lands.
        const shelf = rememberShelf(userId, result.Items, result.people, askedAt)
        setItems(shelf.items)
        setPeople(shelf.people)
        setStatus("ready")
      })
      .catch((caught: unknown) => {
        // A refresh that fails with a shelf already on screen leaves it as it was: what the viewer
        // is looking at was true a moment ago, and a problem screen over it would be a worse answer
        // than the shelf itself. With nothing behind the read there is nothing to keep.
        if (keptShelf(userId)) return
        setError(caught instanceof Error ? caught.message : "Could not load favorites.")
        setStatus("error")
      })
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId])

  useEffect(() => {
    hover(null)
  }, [hover])

  /** Choosing a category opens its own screen; All closes it again. */
  function choose(next: FavoriteCategory) {
    if (next === category) return
    if (next === "all") {
      // Closing the narrow screen is a step back, not a new screen after it: when this visit has a
      // shelf behind the category, the browser's own back is taken, so Back after closing a
      // category leaves Favorites instead of reopening the category the viewer has just left. A
      // category opened from a link has no shelf behind it and is replaced by it instead.
      // `idx` is React Router's own record of where this entry sits in the visit - 0 is the first
      // entry, the one a link opens - and it survives the replace a category-to-category press
      // makes, so a shelf behind the screen is the only thing that lets a step back be taken.
      const index = (window.history.state as { idx?: number } | null)?.idx
      if (typeof index === "number" && index > 0) navigate(-1)
      else navigate("/favorites", { replace: true })
      return
    }
    // The row is one screen: a second category in the same walk swaps the screen it is showing
    // rather than stacking a third, so Back from any category lands on the whole shelf.
    navigate(`/favorites/${next}`, { replace: category !== "all" })
  }

  // The categories this server can fill, and the one the address names. A URL naming nothing - or
  // one this shelf does not offer, such as People on a server that does not answer for people, or a
  // link from another version - is All, and the address is put right below.
  const focusedTitle = useFocusedItem()
  const categories = useMemo(() => favoriteCategories(people), [people])
  const chosen = useMemo(
    () => (categories.some((option) => option.id === requested) ? (requested as FavoriteCategory) : "all"),
    [categories, requested],
  )
  const category = favoriteCategory(people, chosen)
  // Every screen here owns exactly one address, and anything else that reaches it - a stale link to
  // a category this shelf no longer offers, `/favorites/all`, a stray capital or a trailing slash -
  // is put right in the address bar rather than left to name a screen it is not. Nothing is
  // renamed before the shelf has been read, though: which categories exist is the server's answer,
  // and a link naming People must not be rewritten out from under a server that does have people.
  useEffect(() => {
    if (status !== "ready") return
    const address = category === "all" ? "/favorites" : `/favorites/${category}`
    if (pathname !== address) navigate(address, { replace: true })
  }, [status, category, pathname, navigate])

  // That screen boundary is put back here, in both directions and before the paint: the same job
  // `RemoteNav` does for a route, at the column's own top and with the ring on the category the
  // shelf is showing. A category entered from a shelf scrolled part way down therefore opens on its
  // hero rather than at the offset the last screen was left at, and Back to All opens at the top.
  // A card the viewer was resting on belongs to the grid that has just been rebuilt, so it is not
  // where they are any more; the pressed category - the control the press was about - takes the
  // highlight instead, and is on the screen the press has just returned to.
  const row = useRef<HTMLDivElement | null>(null)
  const lastCategory = useRef(category)
  useLayoutEffect(() => {
    if (lastCategory.current === category) return
    lastCategory.current = category
    openAtTop()
    const button = row.current?.querySelector<HTMLElement>('button[aria-pressed="true"]')
    if (button && document.activeElement !== button) placeFocus(button)
  }, [category])
  const shown = useMemo(() => favoritesInCategory(items, category), [items, category])
  // The hero features the same favorites the grid is showing, so a category can never leave a title
  // in the hero that the grid beneath it has hidden. Its order is a fresh sample of that list -
  // `shown` keeps the server's own order for the poster grid - and the title the page was last
  // showing is kept out of the opening slide, so a revisit does not feature it again.
  //
  // Every category that holds anything is featured, whatever it holds: an episode is featured as its
  // own episode, on the show's backdrop and with its own Play; a collection is opened rather than
  // played, and a person is opened on their own page (`HeroCopy` answers for both). A category that
  // holds nothing is drawn without a hero, rather than with a slide that leads somewhere else.
  // The seat this page keeps its hero in: the same shelf and category comes back to the deck it was
  // showing, rather than a fresh sample of a shelf that has not changed.
  const heroSeat = `favorites:${userId}:${category}`
  // A kept deck is only trusted for the favourites still on the shelf: a title unfavorited while
  // the page was open must not go on being featured, and a deck that lost slides is picked again.
  const arrival = useNavigationType()
  const keptHero = useMemo(() => {
    const kept = arrival === "POP" ? keptDeck(heroSeat) : null
    if (!kept) return null
    const alive = kept.filter((slide) => shown.some((item) => item.Id === slide.Id))
    return alive.length ? alive : null
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heroSeat, shown])
  const heroDeck = useMemo(
    () => keptHero || favoriteHeroDeck(shown, FEATURED_LIMIT, lastFavoriteHero),
    // The last title is read when the deck is built, not watched: a turn that changes it must not
    // rebuild the deck and restart the beat.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shown, keptHero],
  )
  // The deck this visit picked is the one the session keeps: a reload must not re-download a
  // favourite's backdrop and wordmark to feature a different one. A deck that lost a slide to the
  // check above is written back so the session stops carrying the removed title.
  useEffect(() => {
    const stored = keptDeck(heroSeat)
    if (!stored || stored.length !== heroDeck.length) keepDeck(heroSeat, heroDeck)
  }, [heroDeck, heroSeat])
  const [heroSlide, setHeroSlide] = useState<Item | null>(null)
  const heroItem =
    heroSlide && heroDeck.some((entry) => entry.Id === heroSlide.Id) ? heroSlide : heroDeck[0] || null
  useEffect(() => {
    if (heroItem) lastFavoriteHero = heroItem.Id
  }, [heroItem])

  useCinemaStage(Boolean(heroItem))
  // A page of the viewer's own titles rests on one of them, not on whatever a poster under the
  // pointer happens to be: the hero names a title, so it keeps the stage while it is showing.
  const holdHero = Boolean(heroItem)
  useEffect(() => {
    holdPin(holdHero)
    return () => holdPin(false)
  }, [holdHero, holdPin])
  // A favorite with no backdrop of its own shows its own poster rather than the shelf's picture.
  usePinnedArt(heroItem, Boolean(heroItem && !ownBackdropSrc(heroItem)))

  if (status === "loading") return <Loading label="Loading favorites" />
  if (status === "error") return <Problem message={error} onRetry={() => load(true)} />

  const label = categories.find((option) => option.id === category)?.label || ""
  const count = favoriteCountLabel(category, shown.length)
  // The line names the category the viewer is looking at, even when that category holds nothing: a
  // shelf with no favorites at all still reads "Episodes · 0 episodes" once Episodes is chosen, and
  // only All speaks for the shelf as a whole.
  // An empty category does not report "0 episodes": it is just named, and the empty page below says
  // what to do about it.
  const countLine =
    category === "all"
      ? items.length === 0
        ? "Nothing saved yet"
        : count
      : shown.length === 0
        ? label
        : `${label}  ·  ${count}`
  const empty = emptyFavorites(category)
  // The shelf is a library grid like any other, so it takes the viewer's own Shape and Size: the
  // same columns at the same width and the same gap as TV Shows and Movies, at the same setting.
  // Every card in it is the grid's shape - a hearted episode is cropped the way every other card
  // in the grid is, rather than being a second, wider object in a shelf of posters.
  const wide = prefs.libraryStyle === "landscape"
  return (
    <div className="favorites-page">
      {heroItem && (
        <div className="library-hero">
          <HeroCarousel
            items={focusedTitle ? [focusedTitle] : heroDeck}
            variant="plex"
            onActive={setHeroSlide}
            onTrailer={() => undefined}
            label="Featured favorites"
          />
        </div>
      )}
      <header className="page-head favorites-head">
        <div>
          <p className="eyebrow">Saved</p>
          <h1>Favorites</h1>
          <p className="count-line">{countLine}</p>
        </div>
        {/* The categories sit on the heading's own row, the way a library's tools do, so they cost
            the poster row no height at all. The row is deliberately not a `data-nav-flow="stack"`:
            Down from a category is the viewer asking for the posters under it, and Up from the
            first poster row comes back to the category they left - see `remote.ts`. */}
        <SegmentedPills
          className="favorites-filter"
          options={categories}
          value={category}
          onChange={choose}
          label="Favorite categories"
          rowRef={row}
        />
      </header>
      {shown.length === 0 ? (
        // An empty category invites the viewer to add one, in words that fit the tab they are on,
        // and says how: the heart button on a title's page or card.
        <div className="problem">
          <p>{empty.title}</p>
          <p className="hint">{empty.hint}</p>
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
              detail={item.Type === "BoxSet" ? collectionSizeLabel(item.ChildCount) : undefined}
            />
          ))}
        </div>
      )}
    </div>
  )
}


/** What an empty Favorites tab says: an invitation, and how to add one. */
function emptyFavorites(category: FavoriteCategory): { title: string; hint: string } {
  switch (category) {
    case "movies":
      return { title: "Add some favorite movies", hint: "Tap the heart on a movie and it will wait here." }
    case "shows":
      return { title: "Add some favorite shows", hint: "Tap the heart on a show and it will wait here." }
    case "episodes":
      return { title: "Add some favorite episodes", hint: "Open an episode and tap its heart to keep it here." }
    case "collections":
      return { title: "Add some favorite collections", hint: "Open a collection and tap its heart to keep it here." }
    case "people":
      return { title: "Add some favorite people", hint: "Open a person's page and tap the heart to keep them here." }
    default:
      return { title: "Add some favorites", hint: "Tap the heart on any movie, show or episode and it will wait here." }
  }
}
