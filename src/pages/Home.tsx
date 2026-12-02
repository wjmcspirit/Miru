import { useEffect, useMemo, useRef, useState } from "react"
import { PosterCard } from "../components/Cards"
import { HeroCarousel } from "../components/HeroCarousel"
import { Row } from "../components/Row"
import { Loading, Problem } from "../components/Status"
import { useCinemaStage, usePinnedArt, useStage } from "../components/Stage"
import { useThemeSong } from "../components/Theme"
import * as api from "../lib/api"
import {
  continueWatching,
  resumeCardDetail,
  resumeCardTitle,
  worthDetail,
} from "../lib/format"
import { backdropSrc } from "../lib/images"
import { itemCardHref } from "../lib/seasons"
import { followingEpisodes } from "../lib/watch"
import { FEATURED_LIMIT, featuredTitles } from "../lib/heroDeck"
import {
  isLiveTvLibrary,
  isMovieLibrary,
  isShowLibrary,
  latestTitle,
  libraryRowId,
  mergeHomeRows,
  oneEpisodePerSeries,
  rowSize,
} from "../lib/homeLayout"
import type { Item } from "../lib/types"
import { usePrefs, useSession } from "../session"

interface LatestRow {
  view: Item
  items: Item[]
}

/**
 * The worth watching shelf, with the library its heading opens when the shelf is all one kind.
 */
interface WorthRow {
  items: Item[]
  href?: string
}

/** How many titles a browse row draws: enough to walk, few enough to stay one strip. */
const BROWSE_ROW_LIMIT = 20

async function settle<T>(work: Promise<T>, fallback: T) {
  try {
    return await work
  } catch {
    return fallback
  }
}

/** How many of each library's newest titles the Home rows draw. */
const HOME_ROW_LIMIT = 16

/** A new shelf is drawn each time Home is opened, without changing while it is on screen. */
function newWorthSeed() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

export function HomePage() {
  const { userId, userName, refreshLibraries } = useSession()
  const { prefs } = usePrefs()
  const [resumeItems, setResumeItems] = useState<Item[]>([])
  const [upcomingItems, setUpcomingItems] = useState<Item[]>([])
  const [rows, setRows] = useState<LatestRow[]>([])
  /** The worth watching shelf, with the library its heading opens when the shelf is all one kind. */
  const [worthRow, setWorthRow] = useState<WorthRow | null>(null)
  /** The titles across the top of the screen: the newest films and series, five of them. */
  const [featured, setFeatured] = useState<Item[]>([])
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading")
  const [error, setError] = useState("")
  const worthSeed = useRef("")
  if (!worthSeed.current) worthSeed.current = newWorthSeed()

  function load() {
    setStatus("loading")
    const run = async () => {
      const library = await api.views(userId)
      const homeViews = (library.Items || []).filter((view) => !isLiveTvLibrary(view))
      // The rail draws its Movies, TV Shows and Collections from this same list, and it has its
      // own request - one that is retried for a while and then gives up. Home's request has just
      // succeeded, so the list is handed over rather than asked for a second time: the rail
      // recovers with Home, including when the viewer presses Retry here.
      void refreshLibraries(library.Items || [])
      const [resumeList, playedList, latestRows] = await Promise.all([
        settle(api.resume(userId), { Items: [] }),
        settle(api.playedEpisodes(userId), { Items: [] }),
        Promise.all(
          homeViews.map(async (view) => ({
            view,
            items: await settle(api.latest(userId, view.Id, HOME_ROW_LIMIT), []),
          })),
        ),
      ])
      const progress = continueWatching(resumeList.Items || [])
      const following = await followingEpisodes(userId, playedList.Items || [], progress)
      // Home's featured carousel: the five most recently added films and series, newest first.
      // A few more than five are asked for so the same filter the screen always uses - films and
      // series, each once - chooses the five from a list the server already ordered.
      const recent = await settle(api.recentTitles(userId, FEATURED_LIMIT * 3), { Items: [] as Item[] })
      const featuredNow = featuredTitles(recent.Items || [])
      const moviesView = homeViews.find(isMovieLibrary)
      const showsView = homeViews.find(isShowLibrary)
      // A show's poster is the row's artwork, so it has to know the show rather than the episode.
      // The series list is already the one this screen used for browsing; here it supplies the
      // poster tag the episode response does not always carry.
      const recentShows = showsView
        ? await settle(api.seriesByRecentEpisodes(userId, showsView.Id, undefined, HOME_ROW_LIMIT), {
            Items: [] as Item[],
          })
        : { Items: [] as Item[] }
      const seriesById = new Map((recentShows.Items || []).filter((item) => item.Id).map((item) => [item.Id, item]))
      const displayRows = latestRows.map((row) => {
        if (!isShowLibrary(row.view)) return row
        const items = oneEpisodePerSeries(row.items).map((item) => {
          const series = item.SeriesId ? seriesById.get(item.SeriesId) : undefined
          const tag = series?.ImageTags?.Primary || series?.PrimaryImageTag
          return tag ? { ...item, SeriesPrimaryImageTag: tag } : item
        })
        return { ...row, items }
      })
      // Everything the screen already shows, by id: the hero's deck, Continue watching and Next up,
      // and every title in the rows above the shelf. The ids are the server's own.
      const shown = [
        ...featuredNow,
        ...progress,
        ...following,
        ...displayRows.flatMap((row) => row.items),
      ]
        .map((item) => item.Id)
        .filter(Boolean)
      // The shelf itself: well-rated films and shows the library holds that are not on screen,
      // chosen from the scores and genres the server already cached. A new seed on every Home load
      // makes the selection turn over, while the screen in front of the viewer stays still.
      const worthList =
        moviesView || showsView
          ? await settle(
              api.worthWatching(userId, {
                limit: BROWSE_ROW_LIMIT,
                exclude: [...new Set(shown)],
                seed: worthSeed.current,
              }),
              { Items: [] as Item[] },
            )
          : { Items: [] as Item[] }
      const worthItems = (worthList.Items || []).slice(0, BROWSE_ROW_LIMIT)
      const worthKinds = new Set(worthItems.map((item) => item.Type))
      const worthHref =
        worthKinds.size === 1 && worthKinds.has("Movie") && moviesView
          ? `/library/${moviesView.Id}`
          : worthKinds.size === 1 && worthKinds.has("Series") && showsView
            ? `/library/${showsView.Id}`
            : undefined
      setWorthRow(worthItems.length > 0 ? { items: worthItems, href: worthHref } : null)
      setResumeItems(resumeList.Items || [])
      setUpcomingItems(following)
      setRows(displayRows)
      setFeatured(featuredNow)
      setStatus("ready")
    }
    run().catch((caught: unknown) => {
      setError(caught instanceof Error ? caught.message : "Could not load your libraries.")
      setStatus("error")
    })
  }

  useEffect(() => {
    load()
    // Reload when the signed-in user changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId])

  const inProgress = useMemo(() => continueWatching(resumeItems), [resumeItems])
  const views = rows.map((row) => row.view)
  const libraryKey = views.map((view) => view.Id).join("\n")
  const sections = useMemo(() => mergeHomeRows(prefs.homeRows, libraryKey ? libraryKey.split("\n") : []), [libraryKey, prefs.homeRows])
  const pool =
    status === "ready"
      ? [...resumeItems, ...upcomingItems, ...rows.flatMap((row) => row.items), ...(worthRow?.items || [])]
      : []
  // The carousel's slide is the title on screen. Every part of the page that follows it - the theme
  // music - reads this one item, so nothing on Home can speak about a title that is not the slide.
  const [slide, setSlide] = useState<Item | null>(null)
  const spot = slide && featured.some((item) => item.Id === slide.Id) ? slide : featured[0] || null

  // The featured title is drawn in the cinema layout only: the compact layout starts at the rows,
  // and a feature turned off stays off without changing the layout the viewer chose.
  const cinema = prefs.showHero && prefs.homeStyle !== "compact"
  useCinemaStage(cinema)
  // The picture is the page's rather than the band's: the stage paints the featured title's own
  // backdrop from the top edge of the window down behind the shelves - one continuous layer under
  // the rail, the copy and the rows - and Home's fade turns the bottom of it into the colour read
  // from that picture. It is pinned to the slide, so a poster the pointer crosses on its way to the
  // rows cannot change the picture behind the copy, and a title with no backdrop at all falls back
  // to its poster drawn whole. The carousel itself paints no picture: a second copy inside a box of
  // its own would be a different crop of the same image, with an edge where the box ends.
  usePinnedArt(cinema ? spot : null, Boolean(cinema && spot && !backdropSrc(spot)))
  const { holdPin } = useStage()
  useEffect(() => {
    holdPin(cinema)
    return () => holdPin(false)
  }, [cinema, holdPin])
  // Theme music follows only the featured title, not every hovered card, so
  // browsing rows no longer fires a themeSongs request per dwell.
  useThemeSong(cinema ? spot?.Id : undefined)

  if (status === "loading") return <Loading label="Opening your library" />
  if (status === "error") return <Problem message={error} onRetry={load} />

  const empty = pool.length === 0

  return (
    <div className={prefs.density === "compact" ? "home dense" : "home"}>
      {cinema && featured.length > 0 ? (
        <HeroCarousel items={featured} variant="cinema" onActive={setSlide} onTrailer={() => undefined} label="Featured on Home" />
      ) : null}
      {empty && (
        <div className="problem">
          <p>{userName ? `${userName}, this account has nothing to play yet.` : "This account has nothing to play yet."} Add media in the Miru dashboard, then come back.</p>
        </div>
      )}
      {sections.map((section) => {
        if (!section.visible) return null
        const layout = section.style === "landscape" ? "wide" : "poster"
        // The row's own size, or the one shared poster size when the viewer has never sized this
        // row for itself: every screen draws with that one value.
        const size = rowSize(section, prefs.posterSize)
        if (section.id === "continue" && inProgress.length > 0) {
          return (
            <Row key={section.id} className={`size-${size}`} title="Continue watching">
              {/* Continue watching is a resume, not a browse: the card plays the title again from
                  where it stopped, the way Plex and Wholphin do. The same title's page is still a
                  press away from its library row, its series, or Search. */}
              {inProgress.map((item) => (
                <PosterCard
                  key={item.Id}
                  item={item}
                  layout="poster"
                  size={size}
                  seriesArt={item.Type === "Episode"}
                  href={`/play/${item.Id}?resume=1`}
                  heading={resumeCardTitle(item)}
                  detail={resumeCardDetail(item, prefs.ratings)}
                />
              ))}
            </Row>
          )
        }
        if (section.id === "next" && upcomingItems.length > 0) {
          return (
            <Row key={section.id} className={`size-${size}`} title="Next up">
              {upcomingItems.map((item) => (
                <PosterCard key={item.Id} item={item} layout={layout} size={size} href={itemCardHref(item, "play")} />
              ))}
            </Row>
          )
        }
        if (section.id === "worth") {
          // Fewer than five titles is not a shelf: an almost-empty strip is worse than no row, and
          // the server already answered with nothing when the library had no such shelf to offer.
          if (!worthRow || worthRow.items.length < 5) return null
          return (
            <Row key={section.id} className={`size-${size}`} title="Worth watching" href={worthRow.href}>
              {worthRow.items.map((item) => (
                <PosterCard
                  key={item.Id}
                  item={item}
                  layout="poster"
                  size={size}
                  detail={worthDetail(item, prefs.ratings)}
                  href={itemCardHref(item)}
                />
              ))}
            </Row>
          )
        }
        const row = rows.find((entry) => libraryRowId(entry.view.Id) === section.id)
        if (!row || row.items.length === 0) return null
        const seriesArt = isShowLibrary(row.view)
        return (
          <Row key={section.id} className={`size-${size}`} title={latestTitle(row.view)} href={`/library/${row.view.Id}`}>
            {row.items.map((item) => (
              <PosterCard
                key={item.Id}
                item={item}
                layout={layout}
                size={size}
                seriesArt={seriesArt}
                href={itemCardHref(item)}
              />
            ))}
          </Row>
        )
      })}
    </div>
  )
}
