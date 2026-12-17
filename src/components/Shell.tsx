import { userImageUrl } from "../lib/images"
import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react"
import { Link, NavLink, Outlet, useLocation } from "react-router-dom"
import { isLiveTvLibrary, isMovieLibrary, isShowLibrary, navLabel, railEntries } from "../lib/homeLayout"
import { isCollectionsLibrary } from "../lib/collections"
import { LOGO_SRC, MARK_SRC } from "../lib/assets"
import { usePrefs, useSession } from "../session"
import { ErrorBoundary } from "./ErrorBoundary"
import { HeartIcon, HomeIcon, LibraryIcon, SearchIcon, SettingsIcon } from "./Icons"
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
      title={label}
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
  const { libraries, userName, userId } = useSession()
  const { prefs } = usePrefs()
  const location = useLocation()
  const icon = 20
  // The top navigation is one saved list - Home, the libraries and Favorites - drawn in the order the
  // viewer gave it in Settings > Navigation Menu, with a destination they turned off left out. Home is
  // locked first. Collections and Live TV only appear once they hold something.
  const rail = useMemo(() => railEntries(libraries, prefs.navItems), [libraries, prefs.navItems])
  const profileName = userName || "TUVO"

  // Every destination keeps its name while there is room. Only when the labelled pill would run into
  // the Search / Settings / profile pill does the bar fall back to icons alone (each keeps its name
  // as a tooltip). It is measured, not guessed from a breakpoint: the labelled width is read with
  // the labels in place, so a longer list of libraries tips it over exactly when it must.
  const topnavRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const bar = topnavRef.current
    if (!bar) return
    const fit = () => {
      const pill = bar.querySelector<HTMLElement>(".nav-pill")
      const brand = bar.querySelector<HTMLElement>(".rail-brand")
      const utility = bar.querySelector<HTMLElement>(".utility-pill")
      if (!pill || !brand || !utility) return
      bar.classList.remove("nav-compact")
      // The television keeps the names: its sizes are set to fit them.
      if (document.documentElement.classList.contains("television")) return
      const style = getComputedStyle(bar)
      const pad = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
      const gap = parseFloat(style.columnGap) || 16
      // The pill is centred between two equal-share columns, so what it may take is the width left by
      // the wider of the two outer blocks on each side of it.
      const side = Math.max(brand.offsetWidth, utility.offsetWidth)
      // A margin on top of the measured room: the pill also has a ceiling of its own in the style
      // sheet, so a pill that is wider than what it is allowed to draw is compact too, not clipped.
      const room = bar.clientWidth - pad - 2 * side - 2 * gap - 24
      if (pill.scrollWidth > Math.min(room, pill.clientWidth) + 1) bar.classList.add("nav-compact")
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(bar)
    // The labels are drawn in a web font that arrives after the first measure, and a television
    // changes its scale after the window is first laid out: measure again when either settles.
    void document.fonts?.ready.then(fit)
    window.addEventListener("resize", fit)
    window.addEventListener("load", fit)
    const later = window.setTimeout(fit, 1500)
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", fit)
      window.removeEventListener("load", fit)
      window.clearTimeout(later)
    }
  }, [rail.length])

  // On the television the bar moves away once the page is scrolled down, so rows never slide behind
  // it; it comes back at the top of the page and whenever the remote's focus is in it (Back from a
  // row jumps there).
  useEffect(() => {
    const bar = topnavRef.current
    if (!bar) return
    const top = () => Math.max(window.scrollY, document.documentElement.scrollTop, ...Array.from(document.querySelectorAll<HTMLElement>(".main")).map((el) => el.scrollTop))
    const update = () => {
      // A page with a feature (Home and the libraries) keeps the bar on screen: its rows are parked
      // just below it, one at a time. Other pages still let it slide away.
      // Home is the exception on a television: its menu goes away once the page is in its rows.
      const kept = Boolean(document.querySelector(".hero.plex")) && !document.querySelector(".home .hero.plex")
      const away = document.documentElement.classList.contains("television") && !kept && top() > 40 && !bar.contains(document.activeElement)
      bar.classList.toggle("topnav-away", away)
      // Once the page has moved past its top, the bar's backing turns solid so nothing reads through it.
      bar.classList.toggle("topnav-solid", top() > 40)
    }
    update()
    window.addEventListener("scroll", update, true)
    document.addEventListener("focusin", update, true)
    document.addEventListener("focusout", () => window.setTimeout(update, 0), true)
    return () => {
      window.removeEventListener("scroll", update, true)
      document.removeEventListener("focusin", update, true)
    }
  }, [])

  function libraryNavIcon(library: (typeof libraries)[number], size = icon) {
    const kind = (library.CollectionType || "").toLowerCase()
    const name = (library.Name || "").toLowerCase()
    if (isShowLibrary(library)) return <LibraryIcon type="tvshows" name={library.Name} size={size} />
    if (kind === "movies" || name === "movies") return <LibraryIcon type="movies" name={library.Name} size={size} />
    if (isCollectionsLibrary(library)) return <LibraryIcon type="boxsets" name={library.Name} size={size} />
    if (isLiveTvLibrary(library)) return <LibraryIcon type="livetv" name={library.Name} size={size} />
    return <LibraryIcon type={library.CollectionType} name={library.Name} size={size} />
  }

  // Every screen in the shell is full-bleed now: there is no sidebar, so the hero artwork runs from
  // the left edge of the window to the right, and the floating pills sit over its top edge on a
  // scrim. Live TV keeps its own column class for the guide's layout.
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

  const destinations = rail.map((entry) => {
    if (entry.kind === "home") return { key: "home", to: "/", end: true, label: "Home", icon: (size: number) => <HomeIcon size={size} /> }
    if (entry.kind === "favorites") return { key: "favorites", to: "/favorites", end: false, label: "Favorites", icon: (size: number) => <HeartIcon size={size} /> }
    return {
      key: entry.library.Id,
      to: `/library/${entry.library.Id}`,
      end: false,
      label: navLabel(entry.library),
      icon: (size: number) => libraryNavIcon(entry.library, size),
    }
  })

  return (
    <StageProvider>
    <ShellFrame routeFullBleed={fullBleed}>
      {/* The floating top navigation. It is one band over the page, not a column beside it: a
          top-edge scrim so bright artwork never washes out the controls, the TUVO logo at the top
          left (the wide lockup on desktop and TV, the ribbon icon alone on a narrow screen), the
          frosted center pill with the destinations, and the frosted utility pill at the top right
          with Search, Settings and the profile. It keeps the `rail` class because the remote's
          navigation treats it as the one navigation surface (see lib/remote.ts). */}
      {/* One shared gradient the active destination's icon strokes point at (see styles.css). */}
      <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id="tuvo-active-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ff6b00" />
            <stop offset="0.55" stopColor="#ff8a3d" />
            <stop offset="1" stopColor="#00e5ff" />
          </linearGradient>
        </defs>
      </svg>
      <header className="topnav" ref={topnavRef}>
        <Link to="/" className="rail-brand" aria-label="TUVO home">
          {/* The supplied artwork, drawn as it is: never restyled, redrawn or given a tagline. */}
          <img className="brand-wide" src={LOGO_SRC} alt="" aria-hidden="true" decoding="async" />
          <img className="brand-icon" src={MARK_SRC} alt="" aria-hidden="true" decoding="async" />
        </Link>
        <nav className="nav-pill" aria-label="Main">
          {destinations.map((item) => (
            <NavItem key={item.key} to={item.to} end={item.end} label={item.label}>
              {item.icon(icon)}
            </NavItem>
          ))}
        </nav>
        <div className="utility-pill">
          <NavItem to="/search" label="Search">
            <SearchIcon size={icon} />
          </NavItem>
          <NavItem to="/settings" label="Settings">
            <SettingsIcon size={icon} />
          </NavItem>
          <Link className="rail-profile" to="/profiles" title={`Profile: ${profileName}`} aria-label={`Profile: ${profileName}`}>
            <span className="rail-avatar" aria-hidden="true">
              {profileName.slice(0, 1).toUpperCase()}
              {userId ? (
                <img
                  className="rail-avatar-img"
                  src={userImageUrl(userId)}
                  alt=""
                  onError={(event) => { event.currentTarget.style.display = "none" }}
                />
              ) : null}
            </span>
          </Link>
        </div>
      </header>
      {/* The column every screen is drawn in. Where it sits when a screen opens is the
          navigation's business, not this component's: see `openAtTop` and `restoreSeat`. */}
      <div className={liveLibrary ? "main live-main" : "main"}>
        {/* A screen that throws is contained here rather than at the root, so the navigation stays
            on screen and the remote can still walk out of it: the boundary is keyed on the screen,
            so leaving the broken page clears it and the app carries on. */}
        <ErrorBoundary key={screenKey}>
          <Outlet />
        </ErrorBoundary>
      </div>
      {/* On a phone or a narrow window the center pill's destinations move to this bottom bar, in the
          same saved order; the logo icon and the utility pill stay at the top. */}
      <nav className="mobile-bottom-nav" aria-label="Destinations">
        {destinations.map((item) => (
          <NavLink key={item.key} to={item.to} end={item.end} className={({ isActive }) => (isActive ? "mobile-tab active" : "mobile-tab")}>
            {item.icon(22)}
            <span>{item.label}</span>
          </NavLink>
        ))}
      </nav>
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
