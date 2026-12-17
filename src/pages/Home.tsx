import { useEffect, useMemo, useRef, useState } from "react"
import { useNavigationType } from "react-router-dom"
import { PosterCard, ResumeCard } from "../components/Cards"
import { HeroCarousel } from "../components/HeroCarousel"
import { LiveTvRow } from "../components/LiveTvRow"
import { Row } from "../components/Row"
import { Loading, Problem } from "../components/Status"

import { useThemeSong } from "../components/Theme"
import * as api from "../lib/api"
import { continueShelf, type ContinueEntry } from "../lib/continueShelf"
import { isCollectionsLibrary } from "../lib/collections"
import { resumeCardDetail, resumeCardTitle, upNextCardDetail, worthDetail } from "../lib/format"

import { itemCardHref } from "../lib/seasons"
import { featuredTitles } from "../lib/heroDeck"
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
import { airedDetail, airedShows, rediscoverTitles } from "../lib/airedRows"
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
/** How many of the newest films and shows are read to fill the feature with unwatched ones. */
const HOME_HERO_SCAN_LIMIT = 200

const unwatched = (item: Item) => !item.UserData?.Played

/** How many of the newest films are read to fill the film row with unwatched ones. */
const HOME_MOVIE_SCAN_LIMIT = 200
/** How many recent episodes to scan to find enough distinct shows for the Home shelf. */
const HOME_EPISODE_SCAN_LIMIT = 200
/** The Recently added episodes shelf only includes episodes added during this rolling window. */
const HOME_EPISODE_WINDOW_DAYS = 30

/** A new shelf is drawn each time Home is opened, without changing while it is on screen. */
function newWorthSeed() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

/** The draw behind the Rediscover shelf: one per launch of the app, so it holds still from page to page. */
const rediscoverSeed = Math.floor(Math.random() * 1e9)
/** The titles drawn this launch, per viewer: read once, so the shelf is the same on every visit. */
const rediscoverDrawn = new Map<string, Item[]>()

/** Where Home's column was when the viewer last left it, for a Back that returns to it. */
let homeScroll = 0

export function HomePage() {
  const navigationType = useNavigationType()
  const { userId, userName, refreshLibraries } = useSession()
  const { prefs } = usePrefs()
  const [continueEntries, setContinueEntries] = useState<ContinueEntry[]>([])
  /** The series records behind the Continue watching cards, in progress or up next. */
  const [resumeParents, setResumeParents] = useState<Record<string, Item>>({})
  const [allViews, setAllViews] = useState<Item[]>([])
  const [liveCount, setLiveCount] = useState<number | null>(null)
  const [rows, setRows] = useState<LatestRow[]>([])
  /** The worth watching shelf, with the library its heading opens when the shelf is all one kind. */
  const [worthRow, setWorthRow] = useState<WorthRow | null>(null)
  /** The titles across the top of the screen: the newest films and series, five of them. */
  const [featured, setFeatured] = useState<Item[]>([])
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading")
  const [error, setError] = useState("")
  /** Under each Recently aired card: the latest unwatched episode, and how many there are. */
  const [airedNotes, setAiredNotes] = useState<Record<string, string>>({})
  const [rediscover, setRediscover] = useState<Item[]>([])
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
      const [resumeList, nextList] = await Promise.all([
        settle(api.resume(userId), { Items: [] }),
        settle(api.nextUp(userId, undefined, HOME_ROW_LIMIT), { Items: [] }),
      ])
      // Every series either list names, so its title card and wordmark are in hand before the
      // unified shelf is drawn. A failed read is null, not an empty list.
      const seriesIds = [
        ...new Set(
          [...(resumeList.Items || []), ...(nextList.Items || [])]
            .filter((item) => item.Type === "Episode" && item.SeriesId)
            .map((item) => item.SeriesId as string),
        ),
      ]
      // A Season 0 special is only Up Next when the series has no regular episode left. The
      // episode list is read only for a series NextUp actually names a special for.
      const specialSeriesIds = [
        ...new Set(
          (nextList.Items || [])
            .filter((item) => item.Type === "Episode" && item.SeriesId && item.ParentIndexNumber === 0)
            .map((item) => item.SeriesId as string),
        ),
      ]
      const specialEpisodesTask =
        specialSeriesIds.length > 0
          ? Promise.all(
              specialSeriesIds.map(async (id) => {
                const result = await settle(api.episodes(userId, id), { Items: [] })
                return [id, result.Items || []] as const
              }),
            ).then((entries) => new Map(entries))
          : Promise.resolve(new Map<string, Item[]>())
      const resumeSeriesTask =
        seriesIds.length > 0
          ? api.itemsByIds(userId, seriesIds).catch(() => null)
          : Promise.resolve({ Items: [] as Item[] })
      // The show row is what aired lately and is still unwatched; the newest additions are kept
      // apart, because the television's feature is drawn from them.
      const airedTask = Promise.all(
        homeViews.filter(isShowLibrary).map(async (view) => {
          const list = await settle(api.unwatchedEpisodesByAirDate(userId, view.Id), { Items: [] as Item[] })
          return [view.Id, airedShows(list.Items || []).slice(0, HOME_ROW_LIMIT)] as const
        }),
      )
      const [playedList, latestRows, resumeSeries, specialEpisodes] = await Promise.all([
        settle(api.playedEpisodeActivity(userId), { Items: [] }),
        Promise.all(
          homeViews.map(async (view) => {
            const items = isShowLibrary(view)
              ? await settle(
                  api
                    .recentEpisodes(userId, view.Id, 0, HOME_EPISODE_SCAN_LIMIT, {
                      minDateCreated: recentEpisodeCutoff,
                      includeAllImages: true,
                    })
                    // Unwatched only: these episodes take turns in the television's feature.
                    .then((result) => oneEpisodePerSeries((result.Items || []).filter(unwatched)).slice(0, HOME_ROW_LIMIT)),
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
                : isMovieLibrary(view)
                  ? // The film row is what is new and not yet watched, newest first: read well past the
                    // row's length, so it still fills once the watched ones are taken out.
                    await settle(
                      api
                        .latest(userId, view.Id, HOME_MOVIE_SCAN_LIMIT)
                        .then((list) => list.filter((item) => !item.UserData?.Played).slice(0, HOME_ROW_LIMIT)),
                      [],
                    )
                  : await settle(api.latest(userId, view.Id, HOME_ROW_LIMIT), [])
            return { view, items }
          }),
        ),
        resumeSeriesTask,
        specialEpisodesTask,
      ])
      const shelf = continueShelf(resumeList.Items || [], nextList.Items || [], playedList.Items || [], specialEpisodes)
      // A failed refresh keeps the parents already known rather than clearing every wordmark;
      // a shelf with no episodes clears the map because there is nothing left to paint.
      if (resumeSeries) {
        setResumeParents(
          Object.fromEntries((resumeSeries.Items || []).filter((item) => item.Id).map((item) => [item.Id as string, item])),
        )
      } else if (seriesIds.length === 0) {
        setResumeParents({})
      }
      const moviesView = homeViews.find(isMovieLibrary)
      const showsView = homeViews.find(isShowLibrary)
      const aired = new Map(await airedTask)
      const shownRows = (list: LatestRow[]) =>
        list.map((row) => (isShowLibrary(row.view) ? { ...row, items: (aired.get(row.view.Id) || []).map((show) => show.item) } : row))
      setAiredNotes(Object.fromEntries([...aired.values()].flat().map((show) => [show.item.Id, airedDetail(show)])))
      // Get the usable Home on screen as soon as its shelves are ready. Featured titles,
      // series artwork lookup, and the optional recommendation shelf are follow-up work;
      // waiting for them made a local server feel like a remote service on every cold launch.
      setContinueEntries(shelf)
      setRows(shownRows(latestRows))
      setStatus("ready")

      // These reads do not depend on each other, so do them together while the first shelves
      // are already usable. The series read adds show artwork to episode cards.
      const [recent, recentShows] = await Promise.all([
        settle(api.recentTitles(userId, HOME_HERO_SCAN_LIMIT), { Items: [] as Item[] }),
        showsView
          ? settle(api.seriesByRecentEpisodes(userId, showsView.Id, undefined, HOME_ROW_LIMIT), { Items: [] as Item[] })
          : Promise.resolve({ Items: [] as Item[] }),
      ])
      // The feature shows nothing already watched: no watched film, and no show with every episode
      // watched.
      const fresh = (recent.Items || []).filter(unwatched)
      let featuredNow = featuredTitles(fresh)
      // On a television the feature turns through the six newest additions, films and episodes taking
      // turns: three films, then three episodes of the newest shows, each with its artwork.
      if (document.documentElement.classList.contains("television")) {
        const films = featuredTitles(fresh, 30).filter((item) => item.Type === "Movie").slice(0, 3)
        const filmIds = new Set(films.map((item) => item.Id))
        const episodes = latestRows
          .filter((row) => isShowLibrary(row.view))
          .flatMap((row) => oneEpisodePerSeries(row.items))
          .filter((item) => item.Type === "Episode" && item.Id)
          .slice(0, 3)
        const turns: Item[] = []
        for (let i = 0; i < 3; i += 1) {
          if (films[i]) turns.push(films[i])
          if (episodes[i]) turns.push(episodes[i])
        }
        const more = featuredNow.filter((item) => !filmIds.has(item.Id) && !turns.some((turn) => turn.Id === item.Id))
        const deck = [...turns, ...more].slice(0, 6)
        if (deck.length > 0) featuredNow = deck
      }
      setFeatured(featuredNow)
      const seriesById = new Map((recentShows.Items || []).filter((item) => item.Id).map((item) => [item.Id, item]))
      const displayRows = shownRows(latestRows).map((row) => {
        if (!isShowLibrary(row.view)) return row
        const items = row.items.map((item) => {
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
        ...shelf.map((entry) => entry.item),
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
      let drawnTitles = rediscoverDrawn.get(userId)
      if (!drawnTitles) {
        const every = (view: Item | undefined, types: string) =>
          view
            ? settle(api.libraryItems(userId, view.Id, { types, sort: "SortName", order: "Ascending", start: 0, limit: 5000 }), { Items: [] as Item[] })
            : Promise.resolve({ Items: [] as Item[] })
        const [shows, films] = await Promise.all([every(showsView, "Series"), every(moviesView, "Movie")])
        drawnTitles = rediscoverTitles(shows.Items || [], films.Items || [], rediscoverSeed, BROWSE_ROW_LIMIT)
        if (drawnTitles.length > 0) rediscoverDrawn.set(userId, drawnTitles)
      }
      setRediscover(drawnTitles)
      // Nothing new left unwatched: the feature turns through what Rediscover found unwatched. With
      // none of those either it is left out, and the rows start at the top.
      if (featuredNow.length === 0) setFeatured(drawnTitles.filter((item) => unwatched(item) && item.BackdropImageTags?.length).slice(0, 6))
    }
    run().catch((caught: unknown) => {
      setError(caught instanceof Error ? caught.message : "Could not load your libraries.")
      setStatus("error")
    })
  }

  // Marking something watched takes it off the unwatched shelf at once.
  useEffect(() => {
    const onPlayed = () => load(true)
    window.addEventListener("tuvo-played", onPlayed)
    return () => window.removeEventListener("tuvo-played", onPlayed)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId])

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
      ? [...continueEntries.map((entry) => entry.item), ...rows.flatMap((row) => row.items), ...(worthRow?.items || [])]
      : []
  // The carousel's slide is the title on screen. Every part of the page that follows it - the theme
  // music - reads this one item, so nothing on Home can speak about a title that is not the slide.
  const [slide, setSlide] = useState<Item | null>(null)
  const spot = slide && featured.some((item) => item.Id === slide.Id) ? slide : featured[0] || null

  // On a television, Back to Home puts the column where it was. Home draws its shelves in turns, so
  // the remembered place is put back as soon as the page is tall enough to hold it, and only while the
  // viewer has not pressed anything since.
  useEffect(() => {
    if (!document.documentElement.classList.contains("television")) return
    const main = document.querySelector<HTMLElement>(".main")
    if (!main) return
    const record = () => {
      if (status === "ready") homeScroll = main.scrollTop
    }
    main.addEventListener("scroll", record, { passive: true })
    return () => main.removeEventListener("scroll", record)
  }, [status])
  useEffect(() => {
    if (!document.documentElement.classList.contains("television")) return
    if (navigationType !== "POP" || homeScroll < 60 || status !== "ready") return
    const target = homeScroll
    let pressed = false
    const press = () => {
      pressed = true
    }
    window.addEventListener("keydown", press, true)
    const started = performance.now()
    const timer = window.setInterval(() => {
      const main = document.querySelector<HTMLElement>(".main")
      if (pressed || !main || performance.now() - started > 2500) {
        window.clearInterval(timer)
        return
      }
      const room = main.scrollHeight - main.clientHeight
      if (room >= target - 4 && Math.abs(main.scrollTop - target) > 4) main.scrollTop = target
    }, 120)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener("keydown", press, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status])

  // The featured title is drawn in the cinema layout only: the compact layout starts at the rows,
  // and a feature turned off stays off without changing the layout the viewer chose.
  const cinema = prefs.showHero && prefs.homeStyle !== "compact"
  // The feature is one feathered plate of the title's artwork in the corner of a dark page, not the
  // page itself. The house stage is not used here: it would paint the same frame across the whole
  // screen behind the shelves. The body class keeps it out of the way while Home is on screen - and
  // gives the page the one #121212 ink the design is drawn on.
  useEffect(() => {
    document.body.classList.add("plex-home")
    return () => document.body.classList.remove("plex-home")
  }, [])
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
        <HeroCarousel items={featured} variant="plex" onActive={setSlide} onTrailer={() => undefined} label="Featured on Home" />
      ) : null}
      {empty && (
        <div className="problem">
          <p>{userName ? `${userName}, this account has nothing to play yet.` : "This account has nothing to play yet."} Add media in the TUVO dashboard, then come back.</p>
        </div>
      )}
      {sections.map((section) => {
        if (!section.visible) return null
        // The row's own size, or the one shared poster size when the viewer has never sized this
        // row for itself: every screen draws with that one value.
        const size = rowSize(section, prefs.posterSize)
        if (section.id === "continue" && continueEntries.length > 0) {
          // The unified shelf owns its shape: a film or an episode is painted from the title that
          // owns it, never from an episode still, and the viewer chooses wide key art or a poster.
          const resumeLayout = prefs.continueStyle === "poster" ? "poster" : "wide"
          return (
            <Row key={section.id} className={`size-${size}`} layout={resumeLayout} shelf="continue" title="Continue watching">
              {/* One card per series. An in-progress episode plays from where it stopped; an
                  unwatched next episode plays from the start and carries the Up Next pill. The
                  key is the series, so a finished episode advances the same card in place. */}
              {continueEntries.map(({ item, upNext }) => (
                <ResumeCard
                  key={item.SeriesId || item.Id}
                  item={item}
                  parent={item.SeriesId ? resumeParents[item.SeriesId] || null : null}
                  layout={resumeLayout}
                  size={size}
                  href={upNext ? `/play/${item.Id}` : `/play/${item.Id}?resume=1`}
                  heading={resumeCardTitle(item)}
                  detail={upNext ? upNextCardDetail(item) : resumeCardDetail(item, prefs.ratings)}
                  upNext={upNext}
                />
              ))}
            </Row>
          )
        }
        // Every other row draws the shape saved on the row itself. Continue watching is the
        // exception: its shape is `prefs.continueStyle`, read above, so its row entry's `style`
        // is never consulted.
        const layout = section.style === "landscape" ? "wide" : "poster"
        if (section.id === "worth") {
          // Fewer than five titles is not a shelf: an almost-empty strip is worse than no row, and
          // the server already answered with nothing when the library had no such shelf to offer.
          if (!worthRow || worthRow.items.length < 5) return null
          return (
            <Row key={section.id} className={`size-${size}`} layout={layout} shelf="worth" title="Worth watching" href="/worth-watching">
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
        if (section.id === "rediscover") {
          if (rediscover.length === 0) return null
          return (
            <Row key={section.id} className={`size-${size}`} layout={layout} title="Rediscover">
              {rediscover.map((item) => (
                <PosterCard key={item.Id} item={item} layout={layout} size={size} href={itemCardHref(item)} />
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
          <Row key={section.id} className={`size-${size}`} layout={layout} title={latestTitle(row.view)} href={`/library/${row.view.Id}`}>
            {row.items.map((item) => (
              <PosterCard
                key={item.Id}
                item={item}
                layout={layout}
                size={size}
                seriesArt={seriesArt}
                heading={seriesArt ? item.SeriesName || item.Name || "" : undefined}
                detail={seriesArt ? airedNotes[item.Id] : undefined}
                href={itemCardHref(item)}
              />
            ))}
          </Row>
        )
      })}
    </div>
  )
}
