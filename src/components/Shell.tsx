import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Link, NavLink, Outlet, useLocation } from "react-router-dom"
import { isLiveTvLibrary, isMovieLibrary, isShowLibrary, railEntries } from "../lib/homeLayout"
import { isCollectionsLibrary } from "../lib/collections"
import { isBackKey, noteBackKeydown, ownBack } from "../lib/remote"
import { LOGO_SRC, MARK_SRC } from "../lib/assets"
import { usePrefs, useSession } from "../session"
import { ErrorBoundary } from "./ErrorBoundary"
import { ChevronIcon, HeartIcon, HomeIcon, LibraryIcon, MoreIcon, SearchIcon, SettingsIcon, WorthIcon } from "./Icons"
import { Screensaver } from "./Screensaver"
import { StageProvider, useStage } from "./Stage"

/**
 * Favorites is one screen under every category of it: `/favorites/movies` is the same shelf narrowed,
 * not a screen of its own. The rail's placement and the boundary's key both read this, so the shape
 * of that address is stated once rather than kept in step in two places.
 */
const FAVORITES_SCREEN = /^\/favorites(\/|$)/

function NavItem({
  to,
  end = false,
  label,
  children,
}: {
  to: string
  end?: boolean
  label: string
  children: ReactNode
}) {
  return (
    <NavLink
      to={to}
      end={end}
      aria-label={label}
      className={({ isActive }) => (isActive ? "nav active" : "nav")}
    >
      {children}
      <span className="nav-label" aria-hidden="true">
        {label}
      </span>
      <span className="nav-mark" aria-hidden="true" />
    </NavLink>
  )
}

export function Shell() {
  const { libraries, userName } = useSession()
  const { prefs } = usePrefs()
  const location = useLocation()
  const [clock, setClock] = useState(() => new Date())
  const [moreOpen, setMoreOpen] = useState(false)
  const [phonePortrait, setPhonePortrait] = useState(() =>
    document.documentElement.classList.contains("phone-portrait"),
  )
  const sheetOpen = moreOpen && phonePortrait
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const moreSheetRef = useRef<HTMLElement>(null)
  const restoreMoreFocus = useRef(false)
  const icon = 22
  // The rail is one saved list - Home, the libraries and Favorites - drawn in the order the viewer
  // gave it in settings, with a destination they turned off left out. Search is the first entry
  // under the mark; Settings, the profile and the clock are the rail's own bottom group. The top of
  // the screen carries no bar at all.
  const rail = useMemo(() => railEntries(libraries, prefs.navItems), [libraries, prefs.navItems])
  const profileName = userName || "TUVO"
  // The phone's fixed destinations are the five the shell promises, not the rail's saved order:
  // the rail can grow with a server's libraries, while the bottom bar stays thumb-sized. A server
  // that does not report one of them keeps a disabled tab in its place.
  const showsLibrary = libraries.find(isShowLibrary) || null
  const moviesLibrary = libraries.find(isMovieLibrary) || null
  const liveTvLibrary = libraries.find(isLiveTvLibrary) || null
  const collectionsLibrary = libraries.find(isCollectionsLibrary) || null

  function libraryNavIcon(library: (typeof libraries)[number]) {
    const kind = (library.CollectionType || "").toLowerCase()
    const name = (library.Name || "").toLowerCase()
    if (isShowLibrary(library)) {
      return (
        <LibraryIcon type="tvshows" name={library.Name} size={icon} />
      )
    }
    if (kind === "movies" || name === "movies") {
      return <LibraryIcon type="movies" name={library.Name} size={icon} />
    }
    if (kind === "boxsets" || name === "collections" || name === "collection") {
      return <LibraryIcon type="boxsets" name={library.Name} size={icon} />
    }
    if (isLiveTvLibrary(library)) {
      return <LibraryIcon type="livetv" name={library.Name} size={icon} />
    }
    return <LibraryIcon type={library.CollectionType} name={library.Name} size={icon} />
  }

  useEffect(() => {
    if (!prefs.showClock) return
    const timer = window.setInterval(() => setClock(new Date()), 30_000)
    return () => window.clearInterval(timer)
  }, [prefs.showClock])

  // A phone menu is a route-adjacent sheet: opening a destination closes it, and Back closes it
  // before the page underneath sees the press. While it is open the page, the top bar and the
  // bottom bar are inert, so the sheet is the only thing a keyboard or a switch can reach.
  function closeMore() {
    restoreMoreFocus.current = true
    setMoreOpen(false)
  }
  useEffect(() => setMoreOpen(false), [location.pathname])
  // The document owns the phone's shape: index.html writes `phone-portrait` before the first paint
  // and on every resize. The sheet is only drawn in that shape. Reading the same class keeps one
  // owner for it, and a rotation releases the page's inert state without inventing a second close
  // rule; turning upright again restores an open sheet.
  useEffect(() => {
    const root = document.documentElement
    const sync = () => setPhonePortrait(root.classList.contains("phone-portrait"))
    const observer = new MutationObserver(sync)
    observer.observe(root, { attributes: true, attributeFilter: ["class"] })
    sync()
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (sheetOpen || !restoreMoreFocus.current) return
    restoreMoreFocus.current = false
    moreButtonRef.current?.focus()
  }, [sheetOpen])
  useEffect(() => {
    if (!sheetOpen) return
    const background = [
      document.querySelector<HTMLElement>(".shell > .main"),
      document.querySelector<HTMLElement>(".mobile-topbar"),
      document.querySelector<HTMLElement>(".mobile-bottom-nav"),
    ].filter((node): node is HTMLElement => Boolean(node))
    background.forEach((node) => node.setAttribute("inert", ""))
    const release = ownBack(() => {
      closeMore()
      return true
    })
    function onKey(event: KeyboardEvent) {
      if (!isBackKey(event)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      noteBackKeydown()
      closeMore()
    }
    const sheet = moreSheetRef.current
    const first = sheet?.querySelector<HTMLElement>(".mobile-sheet-row:not(.is-disabled)")
    ;(first || sheet?.querySelector<HTMLElement>(".mobile-sheet-done"))?.focus()
    window.addEventListener("keydown", onKey, true)
    return () => {
      release()
      window.removeEventListener("keydown", onKey, true)
      background.forEach((node) => node.removeAttribute("inert"))
    }
  }, [sheetOpen])

  // The five screens whose top is the cinematic hero - Home, the TV Shows, Movies and Collections
  // libraries, and Favorites - hand the top bar and the rail to the picture: the shell draws them
  // over the page instead of in rows above it, so the column begins at the window's own top edge.
  // It is stated here, by route, rather than by the page reaching up into the shell: the rail must
  // not move when the page's first pictures arrive. A library of another kind - music, photos -
  // keeps its page in the column below the top bar, because it has no hero.
  const viewedLibrary = useMemo(() => {
    const match = /^\/library\/([^/]+)/.exec(location.pathname)
    if (!match) return null
    return libraries.find((library) => library.Id === match[1]) || null
  }, [libraries, location.pathname])
  const cinemaLibrary = Boolean(
    viewedLibrary &&
      (isMovieLibrary(viewedLibrary) ||
        isShowLibrary(viewedLibrary) ||
        (viewedLibrary.CollectionType || "").toLowerCase() === "boxsets"),
  )
  const liveLibrary = Boolean(viewedLibrary && isLiveTvLibrary(viewedLibrary))
  const favoritesScreen = FAVORITES_SCREEN.test(location.pathname)
  const moreScreen =
    favoritesScreen ||
    location.pathname === "/worth-watching" ||
    Boolean(collectionsLibrary && location.pathname === `/library/${collectionsLibrary.Id}`)
  const fullBleed =
    location.pathname === "/" || favoritesScreen || location.pathname === "/worth-watching" || cinemaLibrary || liveLibrary
  // The screen the column is showing, for the boundary's key below: every category of Favorites is
  // the same screen, so opening one must not rebuild the page (and re-read the whole shelf) when
  // nothing about the data it shows has changed.
  const screenKey = favoritesScreen ? "/favorites" : location.pathname

  return (
    <StageProvider>
    <ShellFrame routeFullBleed={fullBleed}>
      {/* A portrait phone gives the navigation a top bar and a bottom bar, and gives the rail back
          to the wider screens: the rail stays in the DOM for the television and the desktop, but
          this compact chrome is the only navigation the phone draws. */}
      <header className="mobile-topbar">
        <Link to="/" className="mobile-brand" aria-label="TUVO home">
          <img src={LOGO_SRC} alt="" aria-hidden="true" />
        </Link>
        <div className="mobile-top-actions">
          <Link
            className={location.pathname.startsWith("/search") ? "mobile-icon-btn active" : "mobile-icon-btn"}
            to="/search"
            aria-label="Search"
          >
            <SearchIcon size={20} />
          </Link>
          <Link
            className={location.pathname.startsWith("/settings") ? "mobile-icon-btn active" : "mobile-icon-btn"}
            to="/settings"
            aria-label="Settings"
          >
            <SettingsIcon size={20} />
          </Link>
          <Link className="mobile-avatar" to="/profiles" aria-label={`Profile: ${profileName}`} title={`Profile: ${profileName}`}>
            <img src={MARK_SRC} alt="" aria-hidden="true" />
          </Link>
        </div>
      </header>
      {/* The rail is the screen's only navigation: a solid #121212 column with a 1dp right edge. It
          holds the mark, Search and the browsing destinations, then Settings, the profile and the
          clock at its bottom. The top of the page carries no bar, so the feature starts cleanly
          under the open edge of the screen. */}
      <nav className="rail" aria-label="Main">
        {/* The mark is the rail's own: the icon alone at 64, the lockup with the wordmark once
            the drawer opens. The picture is the approved artwork, not a redrawn copy of it. */}
        <Link to="/" className="rail-brand" aria-label="TUVO home">
          <img className="rail-mark" src={MARK_SRC} alt="" aria-hidden="true" />
          <img className="rail-lockup" src={LOGO_SRC} alt="" aria-hidden="true" />
        </Link>
        <div className="rail-links">
          {/* Search leads the rail: it is the first destination under the mark, not a utility. */}
          <NavItem to="/search" label="Search">
            <SearchIcon size={icon} />
          </NavItem>
          {rail.map((entry) => {
            if (entry.kind === "home") {
              return (
                <NavItem key={entry.kind} to="/" end label="Home">
                  <HomeIcon size={icon} />
                </NavItem>
              )
            }
            if (entry.kind === "favorites") {
              return (
                <NavItem key={entry.kind} to="/favorites" label="Favorites">
                  <HeartIcon size={icon} />
                </NavItem>
              )
            }
            if (entry.kind === "worth") {
              return (
                <NavItem key={entry.kind} to="/worth-watching" label="Worth watching">
                  <WorthIcon size={icon} />
                </NavItem>
              )
            }
            return (
              <NavItem key={entry.library.Id} to={`/library/${entry.library.Id}`} label={entry.library.Name || "Library"}>
                {libraryNavIcon(entry.library)}
              </NavItem>
            )
          })}
        </div>
        {/* The bottom group: a solid rail panel, not a floating pill. The clock is never drawn at
            64; it appears with the names once the drawer is out. */}
        <div className="rail-utility">
          <NavItem to="/settings" label="Settings">
            <SettingsIcon size={icon} />
          </NavItem>
          {/* The profile is the rail's last stop, not a label: the remote can reach it, Back closes
              the drawer from it, and OK opens the profile picker. */}
          <Link className="rail-profile" to="/profiles" title={`Profile: ${profileName}`} aria-label={`Profile: ${profileName}`}>
            <span className="rail-avatar" aria-hidden="true">{profileName.slice(0, 1).toUpperCase()}</span>
            <span className="rail-profile-name">{profileName}</span>
          </Link>
          {prefs.showClock && (
            <time className="rail-clock">
              {clock.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", hour12: true })}
            </time>
          )}
        </div>
      </nav>
      {/* The column every screen is drawn in. Where it sits when a screen opens is the
          navigation's business, not this component's: see `openAtTop` and `restoreSeat`. */}
      <div className={liveLibrary ? "main live-main" : "main"}>
        {/* A screen that throws is contained here rather than at the root, so the rail stays on
            screen and the remote can still walk out of it: the boundary is keyed on the screen,
            so leaving the broken page clears it and the app carries on. A Favorites category is
            the same screen as the shelf, which is why it keeps the same key: a remount would throw
            away the favourites just read and put the loading screen over a shelf that has not
            changed. */}
        <ErrorBoundary key={screenKey}>
          <Outlet />
        </ErrorBoundary>
      </div>
      {/* The phone's five fixed destinations, on the solid ink with the one blue active mark. */}
      <nav className="mobile-bottom-nav" aria-label="Phone navigation">
        <NavLink to="/" end className={({ isActive }) => (isActive ? "mobile-tab active" : "mobile-tab")}>
          <HomeIcon size={22} />
          <span>Home</span>
        </NavLink>
        {showsLibrary ? (
          <NavLink
            to={`/library/${showsLibrary.Id}`}
            className={({ isActive }) => (isActive ? "mobile-tab active" : "mobile-tab")}
          >
            <LibraryIcon type="tvshows" name={showsLibrary.Name} size={22} />
            <span>TV Shows</span>
          </NavLink>
        ) : (
          <span className="mobile-tab is-disabled" aria-disabled="true">
            <LibraryIcon type="tvshows" size={22} />
            <span>TV Shows</span>
          </span>
        )}
        {moviesLibrary ? (
          <NavLink
            to={`/library/${moviesLibrary.Id}`}
            className={({ isActive }) => (isActive ? "mobile-tab active" : "mobile-tab")}
          >
            <LibraryIcon type="movies" name={moviesLibrary.Name} size={22} />
            <span>Movies</span>
          </NavLink>
        ) : (
          <span className="mobile-tab is-disabled" aria-disabled="true">
            <LibraryIcon type="movies" size={22} />
            <span>Movies</span>
          </span>
        )}
        {liveTvLibrary ? (
          <NavLink
            to={`/library/${liveTvLibrary.Id}`}
            className={({ isActive }) => (isActive ? "mobile-tab active" : "mobile-tab")}
          >
            <LibraryIcon type="livetv" name={liveTvLibrary.Name} size={22} />
            <span>Live TV</span>
          </NavLink>
        ) : (
          <span className="mobile-tab is-disabled" aria-disabled="true">
            <LibraryIcon type="livetv" size={22} />
            <span>Live TV</span>
          </span>
        )}
        <button
          ref={moreButtonRef}
          className={sheetOpen || moreScreen ? "mobile-tab active" : "mobile-tab"}
          type="button"
          aria-controls="mobile-more-sheet"
          aria-expanded={sheetOpen}
          onClick={() => (sheetOpen ? closeMore() : setMoreOpen(true))}
        >
          <MoreIcon size={22} />
          <span>More</span>
        </button>
      </nav>
      {sheetOpen && (
        <div className="mobile-more-layer">
          <button className="mobile-sheet-scrim" type="button" aria-label="Close More menu" onClick={closeMore} />
          <section ref={moreSheetRef} className="mobile-more-sheet" id="mobile-more-sheet" role="dialog" aria-modal="true" aria-label="More">
            <span className="mobile-sheet-handle" aria-hidden="true" />
            <div className="mobile-sheet-head">
              <h2>More</h2>
              <button className="mobile-sheet-done" type="button" onClick={closeMore}>
                Done
              </button>
            </div>
            <div className="mobile-sheet-rows">
              {collectionsLibrary ? (
                <NavLink
                  to={`/library/${collectionsLibrary.Id}`}
                  className={({ isActive }) => (isActive ? "mobile-sheet-row active" : "mobile-sheet-row")}
                  onClick={closeMore}
                >
                  <LibraryIcon type="boxsets" name={collectionsLibrary.Name} size={22} />
                  <span>Collections</span>
                  <ChevronIcon size={18} direction="right" />
                </NavLink>
              ) : (
                <button className="mobile-sheet-row is-disabled" type="button" disabled>
                  <LibraryIcon type="boxsets" size={22} />
                  <span>Collections</span>
                </button>
              )}
              <NavLink
                to="/worth-watching"
                className={({ isActive }) => (isActive ? "mobile-sheet-row active" : "mobile-sheet-row")}
                onClick={closeMore}
              >
                <WorthIcon size={22} />
                <span>Worth watching</span>
                <ChevronIcon size={18} direction="right" />
              </NavLink>
              <NavLink
                to="/favorites"
                className={({ isActive }) => (isActive ? "mobile-sheet-row active" : "mobile-sheet-row")}
                onClick={closeMore}
              >
                <HeartIcon size={22} />
                <span>Favorites</span>
                <ChevronIcon size={18} direction="right" />
              </NavLink>
            </div>
          </section>
        </div>
      )}
      <Screensaver />
    </ShellFrame>
    </StageProvider>
  )
}

/**
 * The frame the rail and the column are drawn in.
 *
 * It stands inside the stage because one of the screens whose top is the picture is not a route of
 * its own: a season's page opens at `/item/`, the address a film uses, so it cannot be told apart
 * from the address alone. Home, Favorites and the three libraries say so by route - the rail must
 * not move when their first pictures arrive - and a page that knows what it is says so from the
 * stage instead (see `useStageFullBleed`). Either way there is one class and one set of rules for
 * handing the bar to the artwork.
 */
function ShellFrame({ routeFullBleed, children }: { routeFullBleed: boolean; children: ReactNode }) {
  const { fullBleed } = useStage()
  return <div className={routeFullBleed || fullBleed ? "shell full-bleed" : "shell"}>{children}</div>
}
