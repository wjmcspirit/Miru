import { useEffect, useMemo, useState, type ReactNode } from "react"
import { Link, NavLink, Outlet, useLocation } from "react-router-dom"
import { isLiveTvLibrary, isMovieLibrary, isShowLibrary, railEntries } from "../lib/homeLayout"
import { LOGO_SRC, MARK_SRC } from "../lib/assets"
import { usePrefs, useSession } from "../session"
import { ErrorBoundary } from "./ErrorBoundary"
import { HeartIcon, HomeIcon, LibraryIcon, SearchIcon, SettingsIcon, WorthIcon } from "./Icons"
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
  const icon = 22
  // The rail is one saved list - Home, the libraries and Favorites - drawn in the order the viewer
  // gave it in settings, with a destination they turned off left out. Search is the first entry
  // under the mark; Settings, the profile and the clock are the rail's own bottom group. The top of
  // the screen carries no bar at all.
  const rail = useMemo(() => railEntries(libraries, prefs.navItems), [libraries, prefs.navItems])
  const profileName = userName || "Miru"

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
  const fullBleed =
    location.pathname === "/" || favoritesScreen || location.pathname === "/worth-watching" || cinemaLibrary || liveLibrary
  // The screen the column is showing, for the boundary's key below: every category of Favorites is
  // the same screen, so opening one must not rebuild the page (and re-read the whole shelf) when
  // nothing about the data it shows has changed.
  const screenKey = favoritesScreen ? "/favorites" : location.pathname

  return (
    <StageProvider>
    <ShellFrame routeFullBleed={fullBleed}>
      {/* The rail is the screen's only navigation: a solid #121212 column with a 1dp right edge. It
          holds the mark, Search and the browsing destinations, then Settings, the profile and the
          clock at its bottom. The top of the page carries no bar, so the feature starts cleanly
          under the open edge of the screen. */}
      <nav className="rail" aria-label="Main">
        {/* The mark is the rail's own: the icon alone at 64, the lockup with the wordmark once
            the drawer opens. The picture is the approved artwork, not a redrawn copy of it. */}
        <Link to="/" className="rail-brand" aria-label="Miru home">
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
          <div className="rail-profile" title={`Profile: ${profileName}`} aria-label={`Profile: ${profileName}`}>
            <span className="rail-avatar" aria-hidden="true">{profileName.slice(0, 1).toUpperCase()}</span>
            <span className="rail-profile-name">{profileName}</span>
          </div>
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
