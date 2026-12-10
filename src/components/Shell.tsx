import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { NavLink, Outlet, useLocation } from "react-router-dom"
import { isLiveTvLibrary, isMovieLibrary, isShowLibrary, railEntries } from "../lib/homeLayout"
import { LOGO_SRC } from "../lib/assets"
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
  onShowTip,
  onHideTip,
  children,
}: {
  to: string
  end?: boolean
  label: string
  onShowTip?: (label: string, node: HTMLElement) => void
  onHideTip?: (node: HTMLElement) => void
  children: ReactNode
}) {
  return (
    <NavLink
      to={to}
      end={end}
      aria-label={label}
      className={({ isActive }) => (isActive ? "nav active" : "nav")}
      onMouseEnter={onShowTip ? (event) => onShowTip(label, event.currentTarget) : undefined}
      onMouseLeave={onHideTip ? (event) => onHideTip(event.currentTarget) : undefined}
      onFocus={onShowTip ? (event) => onShowTip(label, event.currentTarget) : undefined}
      onBlur={onHideTip ? (event) => onHideTip(event.currentTarget) : undefined}
    >
      {children}
      <span className="nav-label" aria-hidden="true">
        {label}
      </span>
      <span className="nav-mark" aria-hidden="true" />
    </NavLink>
  )
}

interface RailTip {
  label: string
  left: number
  top: number
  node: HTMLElement
}


export function Shell() {
  const { libraries, userName } = useSession()
  const { prefs } = usePrefs()
  const location = useLocation()
  const [clock, setClock] = useState(() => new Date())
  const sideRef = useRef<HTMLElement>(null)
  const [iconOnly, setIconOnly] = useState(false)
  const [tip, setTip] = useState<RailTip | null>(null)
  const icon = 22
  // The rail is one saved list - Home, the libraries and Favorites - drawn in the order the viewer
  // gave it in settings, with a destination they turned off left out. Search and Settings are not
  // browsing destinations like these: they sit in the rail's right-hand group with the clock.
  const rail = useMemo(() => railEntries(libraries, prefs.navItems), [libraries, prefs.navItems])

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

  /**
   * The rail keeps its labels while they fit, on a desktop and on a television. When the labelled
   * destinations and the fixed right-hand controls no longer fit, it collapses to icon tabs and
   * shows each label as a tooltip. A handheld uses its bottom bar instead.
   */
  useLayoutEffect(() => {
    const side = sideRef.current
    if (!side) return
    let disposed = false

    function measure() {
      if (disposed) return
      const root = document.documentElement.classList
      if (root.contains("handheld")) {
        setIconOnly(false)
        return
      }
      const width = side!.clientWidth
      if (!width) return
      const style = getComputedStyle(side!)
      const pad = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
      const sideGap = parseFloat(style.columnGap) || 0
      const iconMode = side!.classList.contains("nav-icons")

      const outerWidth = (element: HTMLElement) => {
        const box = element.getBoundingClientRect()
        const computed = getComputedStyle(element)
        const margins = (parseFloat(computed.marginLeft) || 0) + (parseFloat(computed.marginRight) || 0)
        if (!iconMode || !element.classList.contains("nav")) return box.width + margins
        // An icon-only tab has its label absolutely positioned and invisible; its measured width
        // still says what the same tab needs when the label is in the line.
        const label = element.querySelector<HTMLElement>(".nav-label")
        const gap = parseFloat(computed.columnGap) || 0
        return box.width + margins + (label ? gap + label.getBoundingClientRect().width : 0)
      }

      const groupWidth = (group: HTMLElement) => {
        const items = [...group.children] as HTMLElement[]
        const gap = parseFloat(getComputedStyle(group).columnGap) || 0
        return items.reduce((total, item) => total + outerWidth(item), 0) + gap * Math.max(0, items.length - 1)
      }

      const brand = side!.querySelector<HTMLElement>(".brand")
      const nav = side!.querySelector<HTMLElement>(".side-nav")
      const end = side!.querySelector<HTMLElement>(".side-end")
      if (!brand || !nav || !end) return
      const navStyle = getComputedStyle(nav)
      const navExtra =
        (parseFloat(navStyle.paddingLeft) || 0) +
        (parseFloat(navStyle.paddingRight) || 0) +
        (parseFloat(navStyle.borderLeftWidth) || 0) +
        (parseFloat(navStyle.borderRightWidth) || 0) +
        (parseFloat(navStyle.marginLeft) || 0) +
        (parseFloat(navStyle.marginRight) || 0)
      // The destinations are centred, so each side column has to be as wide as the wider of the
      // logo and the utility cluster. A flex row's width would let a long right-hand cluster run
      // under the centred pill before the labels collapsed.
      const edge = Math.max(outerWidth(brand), outerWidth(end))
      const required =
        pad +
        sideGap * 2 +
        edge * 2 +
        groupWidth(nav) +
        navExtra
      // A few pixels of hysteresis keep a rounded label from flickering between the two modes.
      // A laptop narrower than 1400 cannot hold the labelled pill and the utility cluster on one
      // line without clipping the last destination, so it takes the icon shape before that. At
      // 1400 and above the seven named destinations always keep their labels; a transient font
      // or utility measurement must not drop them for the rest of the session.
      const narrowDesktop = !root.contains("television") && window.innerWidth < 1400
      const wideDesktop = !root.contains("television") && window.innerWidth >= 1400
      setIconOnly(wideDesktop ? false : narrowDesktop || (iconMode ? required > width - 14 : required > width - 2))
    }

    measure()
    // Only the rail's own width is observed. The compact shape changes the right-hand group's
    // width too; observing that would feed our own class change back into the measurement.
    const observer = new ResizeObserver(measure)
    observer.observe(side)
    window.addEventListener("resize", measure)
    void document.fonts?.ready.then(measure)
    return () => {
      disposed = true
      observer.disconnect()
      window.removeEventListener("resize", measure)
    }
  }, [rail, prefs.showClock, userName])

  useEffect(() => {
    if (!iconOnly) setTip(null)
  }, [iconOnly])

  useEffect(() => {
    if (!tip) return
    const clear = () => setTip(null)
    window.addEventListener("resize", clear)
    window.addEventListener("scroll", clear, true)
    return () => {
      window.removeEventListener("resize", clear)
      window.removeEventListener("scroll", clear, true)
    }
  }, [tip])

  function showTip(label: string, node: HTMLElement) {
    const side = sideRef.current
    if (!side) return
    const sideBox = side.getBoundingClientRect()
    const box = node.getBoundingClientRect()
    const center = box.left - sideBox.left + box.width / 2
    const half = Math.min(140, sideBox.width / 2)
    setTip({
      label,
      node,
      left: Math.min(Math.max(center, half), sideBox.width - half),
      top: box.bottom - sideBox.top + 8,
    })
  }

  function hideTip(node?: HTMLElement) {
    if (node && document.activeElement === node) return
    setTip((current) => (current && (!node || current.node === node) ? null : current))
  }

  // The five screens whose top is the cinematic hero - Home, the TV Shows, Movies and Collections
  // libraries, and Favorites - hand the transparent rail to the artwork: the shell draws it over
  // the page instead of in a row above it, so the column begins at the window's own top edge and the
  // stage runs behind the navigation. It is stated here, by route, rather than by the page
  // reaching up into the shell: the rail must not move when the page's first pictures arrive. A
  // library of another kind - music, photos - keeps the rail in its own row, because it has no
  // hero.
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
  // Live TV opens on its own cinematic hero - the channel and the programme airing now - so it hands
  // the rail to that hero as Home does, and its column is one screen tall with one scroller.
  const liveLibrary = Boolean(viewedLibrary && isLiveTvLibrary(viewedLibrary))
  // Favorites' categories are addresses of that one screen, not screens of their own - `/favorites/movies`
  // is the same shelf narrowed - so the family is tested rather than the one address. Testing the
  // address dropped the rail back into its own row, and the whole column down with it, the moment a
  // category opened.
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
      <header className={iconOnly ? "side nav-icons" : "side"} ref={sideRef}>
        {/* The approved MIRU lockup: the blue/orange mark and its white wordmark, kept as one
            image so the header uses the brand artwork without redrawing or recolouring it. */}
        <div className="brand">
          <img className="brand-logo" src={LOGO_SRC} alt="Miru" />
        </div>
        <nav className="side-nav" aria-label="Main">
          {rail.map((entry) => {
            if (entry.kind === "home") {
              return (
                <NavItem key={entry.kind} to="/" end label="Home" onShowTip={iconOnly ? showTip : undefined} onHideTip={iconOnly ? hideTip : undefined}>
                  <HomeIcon size={icon} />
                </NavItem>
              )
            }
            if (entry.kind === "favorites") {
              return (
                <NavItem key={entry.kind} to="/favorites" label="Favorites" onShowTip={iconOnly ? showTip : undefined} onHideTip={iconOnly ? hideTip : undefined}>
                  <HeartIcon size={icon} />
                </NavItem>
              )
            }
            if (entry.kind === "worth") {
              return (
                <NavItem key={entry.kind} to="/worth-watching" label="Worth watching" onShowTip={iconOnly ? showTip : undefined} onHideTip={iconOnly ? hideTip : undefined}>
                  <WorthIcon size={icon} />
                </NavItem>
              )
            }
            return (
              <NavItem
                key={entry.library.Id}
                to={`/library/${entry.library.Id}`}
                label={entry.library.Name || "Library"}
                onShowTip={iconOnly ? showTip : undefined}
                onHideTip={iconOnly ? hideTip : undefined}
              >
                {libraryNavIcon(entry.library)}
              </NavItem>
            )
          })}
        </nav>
        <div className="side-end">
          {/* Search and Settings close the rail on the right, next to the clock: Search · Settings · Time. */}
          <NavItem to="/search" label="Search" onShowTip={iconOnly ? showTip : undefined} onHideTip={iconOnly ? hideTip : undefined}>
            <SearchIcon size={icon} />
          </NavItem>
          <NavItem to="/settings" label="Settings" onShowTip={iconOnly ? showTip : undefined} onHideTip={iconOnly ? hideTip : undefined}>
            <SettingsIcon size={icon} />
          </NavItem>
          {prefs.showClock && <time className="clock">{clock.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>}
          {userName && (
            <p className="account" title={userName} aria-label={`Profile: ${userName}`}>
              <span className="account-mark" aria-hidden="true">{userName.slice(0, 1).toUpperCase()}</span>
              <span className="account-name">{userName}</span>
            </p>
          )}
        </div>
        {tip && (
          <span className="rail-tip" style={{ left: tip.left, top: tip.top }} aria-hidden="true">
            {tip.label}
          </span>
        )}
      </header>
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
 * handing the rail to the artwork.
 */
function ShellFrame({ routeFullBleed, children }: { routeFullBleed: boolean; children: ReactNode }) {
  const { fullBleed } = useStage()
  return <div className={routeFullBleed || fullBleed ? "shell full-bleed" : "shell"}>{children}</div>
}
