import { useEffect, useMemo, useRef, useState } from "react"
import { PosterCard, ResumeCard } from "../components/Cards"
import { HeroCarousel } from "../components/HeroCarousel"
import { LiveTvRow } from "../components/LiveTvRow"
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
import { isCollectionsLibrary } from "../lib/collections"
import { backdropSrc } from "../lib/images"
import { itemCardHref } from "../lib/seasons"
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
/** How many recent episodes to scan to find enough distinct shows for the Home shelf. */
const HOME_EPISODE_SCAN_LIMIT = 200
/** The Recently added episodes shelf only includes episodes added during this rolling window. */
const HOME_EPISODE_WINDOW_DAYS = 30

/** A new shelf is drawn each time Home is opened, without changing while it is on screen. */
function newWorthSeed() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

export function HomePage() {
  const { userId, userName, refreshLibraries } = useSession()
  const { prefs } = usePrefs()
  const [resumeItems, setResumeItems] = useState<Item[]>([])
  /** The series records behind the Continue watching episodes, so no card has to paint a still. */
  const [resumeParents, setResumeParents] = useState<Record<string, Item>>({})
  const [nextUpItems, setNextUpItems] = useState<Item[]>([])
  const [allViews, setAllViews] = useState<Item[]>([])
  const [liveCount, setLiveCount] = useState<number | null>(null)
  const [rows, setRows] = useState<LatestRow[]>([])
  /** The worth watching shelf, with the library its heading opens when the shelf is all one kind. */
  const [worthRow, setWorthRow] = useState<WorthRow | null>(null)
  /** The titles across the top of the screen: the newest films and series, five of them. */
  const [featured, setFeatured] = useState<Item[]>([])
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading")
  const [error, setError] = useState("")
  const worthSeed = useRef("")
  if (!worthSeed.current) worthSeed.current = newWorthSeed()

  function load(quiet = false) {
    if (!quiet) setStatus("loading")
    if (!quiet) setLiveCount(null)
    const run = async () => {
      const library = await api.views(userId)
      const all = library.Items || []
      const homeViews = all.filter((view) => !isLiveTvLibrary(view))
      setAllViews(all)
      // The rail draws its Movies, TV Shows and Collections from this same list, and it has its
      // own request - one that is retried for a while and then gives up. Home's request has just
      // succeeded, so the list is handed over rather than asked for a second time: the rail
      // recovers with Home, including when the viewer presses Retry here.
      void refreshLibraries(library.Items || [])
      const recentEpisodeCutoff = new Date(Date.now() - HOME_EPISODE_WINDOW_DAYS * 24 * 60 * 60 * 1000)
      const resumeList = await settle(api.resume(userId), { Items: [] })
      const progress = continueWatching(resumeList.Items || [])
      const resumeSeriesIds = [
        ...new Set(
          progress
            .filter((item) => item.Type === "Episode" && item.SeriesId)
            .map((item) => item.SeriesId as string),
        ),
      ]
      // Started with the other first shelves, so the series' title cards and wordmarks are in
      // hand before Continue watching is drawn. A failed read is null, not an empty list.
      const resumeSeriesTask =
        resumeSeriesIds.length > 0
          ? api.itemsByIds(userId, resumeSeriesIds).catch(() => null)
          : Promise.resolve({ Items: [] as Item[] })
      const [nextList, latestRows, resumeSeries] = await Promise.all([
        settle(api.nextUp(userId, undefined, HOME_ROW_LIMIT), { Items: [] }),
        Promise.all(
          homeViews.map(async (view) => {
            const items = isShowLibrary(view)
              ? await settle(
                  api
                    .recentEpisodes(userId, view.Id, 0, HOME_EPISODE_SCAN_LIMIT, {
                      minDateCreated: recentEpisodeCutoff,
                      includeAllImages: true,
                    })
                    .then((result) => oneEpisodePerSeries(result.Items || []).slice(0, HOME_ROW_LIMIT)),
                  [],
              )
              : isCollectionsLibrary(view)
                ? await settle(
                    api
                      .libraryItems(userId, view.Id, {
                        types: "BoxSet",
                        sort: "SortName",
                        order: "Ascending",
                        start: 0,
                        limit: HOME_ROW_LIMIT,
                      })
                      .then((result) => result.Items || []),
                    [],
                  )
                : await settle(api.latest(userId, view.Id, HOME_ROW_LIMIT), [])
            return { view, items }
          }),
        ),
        resumeSeriesTask,
      ])
      // A failed refresh keeps the parents already known rather than clearing every wordmark;
      // a shelf with no episodes clears the map because there is nothing left to paint.
      if (resumeSeries) {
        setResumeParents(
          Object.fromEntries((resumeSeries.Items || []).filter((item) => item.Id).map((item) => [item.Id as string, item])),
        )
      } else if (resumeSeriesIds.length === 0) {
        setResumeParents({})
      }
      const moviesView = homeViews.find(isMovieLibrary)
      const showsView = homeViews.find(isShowLibrary)
      // Get the usable Home on screen as soon as its shelves are ready. Featured titles,
      // series artwork lookup, and the optional recommendation shelf are follow-up work;
      // waiting for them made a local server feel like a remote service on every cold launch.
      setResumeItems(resumeList.Items || [])
      setNextUpItems(nextList.Items || [])
      setRows(latestRows)
      setStatus("ready")

      // These reads do not depend on each other, so do them together while the first shelves
      // are already usable. The series read adds show artwork to episode cards.
      const [recent, recentShows] = await Promise.all([
        settle(api.recentTitles(userId, FEATURED_LIMIT * 3), { Items: [] as Item[] }),
        showsView
          ? settle(api.seriesByRecentEpisodes(userId, showsView.Id, undefined, HOME_ROW_LIMIT), { Items: [] as Item[] })
          : Promise.resolve({ Items: [] as Item[] }),
      ])
      const featuredNow = featuredTitles(recent.Items || [])
      setFeatured(featuredNow)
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
      // Everything the screen already shows, by id: the hero's deck, Continue watching,
      // and every title in the rows above the shelf. The ids are the server's own.
      const shown = [
        ...featuredNow,
        ...progress,
        ...(nextList.Items || []),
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
      setWorthRow(worthItems.length > 0 ? { items: worthItems } : null)
      setRows(displayRows)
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

  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState !== "visible") return
      api.invalidateReads()
      load(true)
    }
    document.addEventListener("visibilitychange", refreshWhenVisible)
    return () => document.removeEventListener("visibilitychange", refreshWhenVisible)
    // `load` only closes over the current user and stable session actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId])

  const inProgress = useMemo(() => continueWatching(resumeItems), [resumeItems])
  // Live TV has no "latest" request: its row is the channels that exist now. It is still included
  // in the row key, because the existing Home rows setting saves a place and a switch for it.
  const liveView = allViews.find(isLiveTvLibrary) || null
  const libraryIds = [
    ...rows.map((row) => row.view.Id),
    ...(liveView ? [liveView.Id] : []),
  ]
  const libraryKey = libraryIds.join("\n")
  const sections = useMemo(
    () => mergeHomeRows(prefs.homeRows, libraryKey ? libraryKey.split("\n") : [], liveView?.Id),
    [libraryKey, liveView?.Id, prefs.homeRows],
  )
  const liveRowVisible = Boolean(
    liveView && sections.some((section) => section.id === libraryRowId(liveView.Id) && section.visible),
  )
  const pool =
    status === "ready"
      ? [...resumeItems, ...nextUpItems, ...rows.flatMap((row) => row.items), ...(worthRow?.items || [])]
      : []
  // The carousel's slide is the title on screen. Every part of the page that follows it - the theme
  // music - reads this one item, so nothing on Home can speak about a title that is not the slide.
  const [slide, setSlide] = useState<Item | null>(null)
  const spot = slide && featured.some((item) => item.Id === slide.Id) ? slide : featured[0] || null

  // The featured title is drawn in the cinema layout only: the compact layout starts at the rows,
  // and a feature turned off stays off without changing the layout the viewer chose.
  const cinema = prefs.showHero && prefs.homeStyle !== "compact"
  // Home's feature is lit by its own artwork: the name, the synopsis and the actions stand on the
  // colours read out of the picture beside them, not on a wash of a fixed hue.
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

  // A Live TV-only account still has something to watch: do not put the empty-account notice over
  // a row of channels. While the row is reading, `null` keeps the notice back rather than flashing it.
  const empty = pool.length === 0 && !(liveRowVisible && liveCount !== 0)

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
          // The resume shelf owns its shape: a film or an episode is painted from the title that
          // owns it, never from an episode still, and the viewer chooses wide key art or a poster.
          const resumeLayout = prefs.continueStyle === "poster" ? "poster" : "wide"
          return (
            <Row key={section.id} className={`size-${size}`} title="Continue watching">
              {/* Continue watching is a resume, not a browse: the card plays the title again from
                  where it stopped, the way Plex and Wholphin do. The same title's page is still a
                  press away from its library row, its series, or Search. */}
              {inProgress.map((item) => (
                <ResumeCard
                  key={item.Id}
                  item={item}
                  parent={item.SeriesId ? resumeParents[item.SeriesId] || null : null}
                  layout={resumeLayout}
                  size={size}
                  href={`/play/${item.Id}?resume=1`}
                  heading={resumeCardTitle(item)}
                  detail={resumeCardDetail(item, prefs.ratings)}
                />
              ))}
            </Row>
          )
        }
        if (section.id === "next" && nextUpItems.length > 0) {
          return (
            <Row key={section.id} className={`size-${size}`} title="Next up">
              {/* Next up is a play shelf: every card starts the episode the server says is
                  next, not its season or its portrait page. */}
              {nextUpItems.map((item) => (
                <PosterCard
                  key={item.Id}
                  item={item}
                  layout={layout}
                  size={size}
                  href={itemCardHref(item, "play")}
                />
              ))}
            </Row>
          )
        }
        if (section.id === "worth") {
          // Fewer than five titles is not a shelf: an almost-empty strip is worse than no row, and
          // the server already answered with nothing when the library had no such shelf to offer.
          if (!worthRow || worthRow.items.length < 5) return null
          return (
            <Row key={section.id} className={`size-${size}`} title="Worth watching" href="/worth-watching">
              {worthRow.items.map((item) => (
                <PosterCard
                  key={item.Id}
                  item={item}
                  layout={layout}
                  size={size}
                  detail={worthDetail(item, prefs.ratings)}
                  href={itemCardHref(item)}
                />
              ))}
            </Row>
          )
        }
        if (liveView && section.id === libraryRowId(liveView.Id)) {
          return (
            <LiveTvRow
              key={section.id}
              userId={userId}
              libraryId={liveView.Id}
              title={latestTitle(liveView)}
              layout={layout}
              size={size}
              onChannels={setLiveCount}
            />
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
