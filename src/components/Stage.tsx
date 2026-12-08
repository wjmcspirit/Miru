import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react"
import * as api from "../lib/api"
import { artworkFocus, backdropSrc, primarySrc, warmImage, wideBackdrop } from "../lib/images"
import type { Item } from "../lib/types"
import { useSession } from "../session"

interface StageLook {
  pace: "cinematic" | "focus" | "browse" | "cinema"
  retain: boolean
  atmosphere: boolean
  wide: boolean
  reel: boolean
}

const DEFAULT_LOOK: StageLook = {
  pace: "cinematic",
  retain: false,
  atmosphere: false,
  wide: false,
  reel: true,
}

const FILMOGRAPHY_LOOK: StageLook = {
  pace: "focus",
  retain: true,
  atmosphere: true,
  wide: true,
  reel: false,
}

/**
 * The cinematic hero: the one look Home, TV Shows, Movies, Collections and Favorites share.
 *
 * The artwork is the page rather than a band above it - it runs from the top of the window, behind
 * the rail and the shelves, and dissolves through its own colour at the bottom (see
 * `.stage.pace-cinema` in the stylesheet) - and it moves on the one controlled crossfade beat, so
 * the outgoing frame never lingers as a second picture under the incoming one.
 */
const CINEMA_LOOK: StageLook = {
  ...DEFAULT_LOOK,
  pace: "cinema",
}

/**
 * A show's page, and the page that browses one of its seasons: one still backdrop behind a page
 * that is already a wall of artwork.
 *
 * The picture is held back further than everywhere else - the wash reaches further across it and
 * begins its fade to the page's own ink sooner - and the reel is off: a trailer playing behind a
 * poster, a logo and a row of season posters is a second moving picture competing with the first. A
 * season is chosen by looking at it, so nothing behind it may move.
 */
const BROWSE_LOOK: StageLook = {
  ...DEFAULT_LOOK,
  pace: "browse",
  reel: false,
}

/**
 * A collection's page: a page of many titles, like a person's filmography.
 *
 * The collection's own art where it has some, and the widest among its members where it does not,
 * with the atmosphere showing while neither has loaded. The reel is off: a page that lists a
 * collection's films must not start playing one of their trailers behind them.
 *
 * The wash is the cinema one, which is what lets the picture end the page in its own colour: the
 * ramp dissolves the frame through the tone read from it (`artworkTone`) and lands on that tone's
 * deep shade, so the films under the head stand on a page made of the collection's own artwork
 * rather than on a fixed ink that is the same for every collection. Nothing else about the page's
 * composition changes: it is still the retained, wide, quiet picture a shelf of films wants.
 */
const COLLECTION_LOOK: StageLook = {
  ...DEFAULT_LOOK,
  pace: "cinema",
  retain: true,
  atmosphere: true,
  wide: true,
  reel: false,
}

const PACE_CLASS: Record<StageLook["pace"], string> = {
  cinematic: "",
  focus: "pace-focus",
  browse: "pace-browse",
  cinema: "pace-cinema",
}

interface StageActions {
  pin: (item: Item | null, posterFallback?: boolean, still?: boolean) => void
  hover: (item: Item | null) => () => void
  holdPin: (held: boolean) => void
  setLook: (look: StageLook | null) => void
  setFullBleed: (on: boolean) => void
}

interface StageState {
  pinned: Item | null
  hovered: Item | null
  /** Whether the page on screen hands the rail to its picture. See `useStageFullBleed`. */
  fullBleed: boolean
}

const FOCUS_SETTLE_MS = 260
const WARM_PREFETCH_MS = 120

const StageActionsContext = createContext<StageActions | null>(null)
const StageStateContext = createContext<StageState | null>(null)

export function StageProvider({ children }: { children: ReactNode }) {
  const [pinned, setPinned] = useState<Item | null>(null)
  const [hovered, setHovered] = useState<Item | null>(null)
  const [held, setHeld] = useState(false)
  const [posterFallback, setPosterFallback] = useState(false)
  const [still, setStill] = useState(false)
  const [look, setLookState] = useState(DEFAULT_LOOK)
  const [fullBleed, setFullBleedState] = useState(false)
  const hoveredRef = useRef<Item | null>(null)
  const hoverTimer = useRef(0)
  const warmTimer = useRef(0)
  const hoverGeneration = useRef(0)
  const lookRef = useRef(look)
  const artMotion = useRef<"cinematic" | "quick">("cinematic")
  const seenArt = useRef<string | null | undefined>(undefined)
  const wasHoverDriven = useRef(false)
  lookRef.current = look
  const holdPin = useCallback((next: boolean) => setHeld(next), [])
  const setLook = useCallback((next: StageLook | null) => setLookState(next || DEFAULT_LOOK), [])
  const setFullBleed = useCallback((on: boolean) => setFullBleedState(on), [])
  const pin = useCallback((item: Item | null, fallback = false, nextStill = false) => {
    setPinned(item)
    setPosterFallback(fallback)
    setStill(nextStill)
  }, [])
  const hover = useCallback((item: Item | null) => {
    const generation = ++hoverGeneration.current
    window.clearTimeout(hoverTimer.current)
    window.clearTimeout(warmTimer.current)
    if (!item) {
      hoveredRef.current = null
      setHovered(null)
      return () => {
        if (generation !== hoverGeneration.current) return
        hoverGeneration.current += 1
      }
    }
    if (hoveredRef.current?.Id === item.Id) {
      return () => {
        if (generation !== hoverGeneration.current) return
        hoverGeneration.current += 1
      }
    }
    // Warm the backdrop shortly after focus rests, not on every press, so
    // quick remote scrolling stops downloading a full-size image per card.
    warmTimer.current = window.setTimeout(() => {
      if (generation !== hoverGeneration.current) return
      warmImage(focusArtwork(item, lookRef.current, false))
    }, WARM_PREFETCH_MS)
    hoverTimer.current = window.setTimeout(() => {
      if (generation !== hoverGeneration.current) return
      hoveredRef.current = item
      setHovered(item)
    }, FOCUS_SETTLE_MS)
    return () => {
      if (generation !== hoverGeneration.current) return
      window.clearTimeout(hoverTimer.current)
      window.clearTimeout(warmTimer.current)
      hoverGeneration.current += 1
    }
  }, [])
  useEffect(() => {
    return () => {
      hoverGeneration.current += 1
      window.clearTimeout(hoverTimer.current)
      window.clearTimeout(warmTimer.current)
    }
  }, [])
  // Stable actions: all four callbacks have empty dependency arrays, so this
  // memo never changes and action-only consumers (cards) never re-render when
  // the hovered or pinned item changes.
  const actions = useMemo<StageActions>(
    () => ({
      pin,
      hover,
      holdPin,
      setLook,
      setFullBleed,
    }),
    [holdPin, hover, pin, setLook, setFullBleed],
  )
  const state = useMemo<StageState>(() => ({ pinned, hovered, fullBleed }), [fullBleed, hovered, pinned])
  // A cinematic page with a featured title keeps that picture while the viewer browses its rows.
  // If the hero is between slides and its pin is briefly empty, the shelf still must not take over.
  const focus = still ? pinned : held ? pinned : hovered || pinned
  const pinnedFocus = Boolean(posterFallback && pinned && focus?.Id === pinned.Id)
  const art = focus ? focusArtwork(focus, look, pinnedFocus) : null
  const hoverDriven = Boolean(!still && hovered && focus?.Id === hovered.Id)
  if (art !== seenArt.current) {
    artMotion.current = hoverDriven || wasHoverDriven.current ? "quick" : "cinematic"
    seenArt.current = art
  }
  wasHoverDriven.current = hoverDriven
  const reelSource = still || !look.reel ? null : focus?.Id && focus.Id === pinned?.Id ? pinned : null
  const reelId = reelSource?.Type === "Movie" || reelSource?.Type === "Series" ? reelSource.Id : reelSource?.Type === "Episode" ? reelSource.SeriesId || null : null

  return (
    <StageActionsContext.Provider value={actions}>
      <StageStateContext.Provider value={state}>
        <StageArt src={art} reelId={reelId} retain={look.retain} pace={look.pace} quick={artMotion.current === "quick"} atmosphere={look.atmosphere} />
        {children}
      </StageStateContext.Provider>
    </StageActionsContext.Provider>
  )
}

/**
 * Where the artwork's subject is kept when the frame is cropped to the screen.
 *
 * A backdrop is not always the shape of the screen, and the app fills the frame with it rather than
 * showing letterbox bands: the crop comes off the sides. A server's own artwork puts its cast right
 * of centre and its title treatment on the left, and the left of the screen is where Miru's copy
 * stands, so the crop is taken from the left - the further the artwork is from the screen's own
 * shape, the further right the frame is held. A frame as wide as the screen is not cropped sideways
 * at all and is left where the artwork put it.
 *
 * The vertical anchor keeps the top of the frame - faces, a title treatment, a skyline - and only
 * gives way as the artwork gets taller than the screen.
 */
/**
 * The artwork's own colour, as the wash under it is tinted.
 *
 * Read from the part of the frame the viewer is actually looking at - the right of it, above the
 * bottom ramp - rather than from the whole picture: the left of the frame is behind the copy and
 * under the darkest part of the wash, so sampling it would tint the page with a colour nobody sees.
 * Saturated pixels are what the wash is drawn from; a monochrome frame is read from its own light,
 * and only a frame too dark to read anything from leaves the page's own background in place.
 */
function artworkTone(image: HTMLImageElement) {
  try {
    const canvas = document.createElement("canvas")
    canvas.width = 32
    canvas.height = 20
    const context = canvas.getContext("2d", { willReadFrequently: true })
    if (!context) return null
    context.drawImage(image, 0, 0, 32, 20)
    const { data } = context.getImageData(11, 4, 21, 12)
    let red = 0
    let green = 0
    let blue = 0
    let weight = 0
    for (let index = 0; index < data.length; index += 4) {
      const r = data[index]
      const g = data[index + 1]
      const b = data[index + 2]
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      if (max < 28) continue
      const saturation = max === 0 ? 0 : (max - min) / max
      const sample = saturation * saturation * 4
      if (sample < 0.02) continue
      red += r * sample
      green += g * sample
      blue += b * sample
      weight += sample
    }
    if (weight < 1) return null
    const raw = [red / weight, green / weight, blue / weight]
    const spread = Math.max(...raw) - Math.min(...raw)
    // A frame with a colour of its own is read from that colour. A frame that is effectively
    // monochrome is read from its own light rather than thrown away: a black-and-white backdrop
    // still ends the page in its own dark grey, and Home's rows stand on it instead of on the
    // app's ink. Flattening it to that light also drops the small cast a monochrome picture picks
    // up on its way through a video encoder, so it cannot tint the page green.
    const light = raw[0] * 0.299 + raw[1] * 0.587 + raw[2] * 0.114
    const source = spread < 14 ? [light, light, light] : raw
    const tone = source.map((value) => Math.round(Math.min(126, value * 0.46))) as [number, number, number]
    const deep = tone.map((value) => Math.round(value * 0.5)) as [number, number, number]
    return { tone, deep }
  } catch {
    return null
  }
}

function StageArt({
  src,
  reelId,
  retain,
  pace,
  quick,
  atmosphere,
}: {
  src: string | null
  reelId: string | null
  retain: boolean
  pace: StageLook["pace"]
  quick: boolean
  atmosphere: boolean
}) {
  type StageFrame = { src: string; focus: { x: number; y: number }; portrait: boolean }
  const [current, setCurrent] = useState<StageFrame | null>(null)
  const [previous, setPrevious] = useState<StageFrame | null>(null)
  const [settled, setSettled] = useState(false)
  const [tone, setTone] = useState<[number, number, number]>([9, 9, 11])
  const [deep, setDeep] = useState<[number, number, number]>([9, 9, 11])
  const [focus, setFocus] = useState({ x: 58, y: 10 })
  const focusRef = useRef(focus)
  focusRef.current = focus

  useEffect(() => {
    if (!src) {
      if (retain) return
      setPrevious(null)
      setCurrent(null)
      setSettled(false)
      setTone([9, 9, 11])
      setDeep([9, 9, 11])
      setFocus({ x: 58, y: 10 })
      return
    }
    if (src === current?.src) return
    let cancel = false
    let applied = false
    const image = new Image()
    image.crossOrigin = "anonymous"
    const apply = (ok: boolean) => {
      if (cancel || applied) return
      applied = true
      if (!ok) {
        if (retain) return
        setSettled(false)
        setPrevious(current)
        setCurrent({ src, focus: focusRef.current, portrait: false })
        return
      }
      const next = artworkTone(image)
      const nextFocus = artworkFocus(image)
      const nextPortrait = image.naturalWidth > 0 && image.naturalHeight > 0 && image.naturalWidth / image.naturalHeight < 1.2
      setTone(next?.tone || [9, 9, 11])
      setDeep(next?.deep || [9, 9, 11])
      setFocus(nextFocus)
      setSettled(false)
      const outgoing = current
      setPrevious(outgoing)
      setCurrent({ src, focus: nextFocus, portrait: nextPortrait })
      // The outgoing frame leaves on the end of its fade. A window that is not painting - it is
      // occluded, or the viewer asked for less motion and the stylesheet drops every transition -
      // never reports that end, so the frame is dropped on a timer as well; it is two opaque
      // pictures stacked otherwise, with the older one still mounted underneath.
      if (outgoing) window.setTimeout(() => setPrevious((shown) => (shown?.src === outgoing.src ? null : shown)), 1600)
    }
    image.onload = () => apply(true)
    image.onerror = () => apply(false)
    image.src = src
    if (image.complete && image.naturalWidth > 0) apply(true)
    return () => {
      cancel = true
    }
  }, [current, retain, src])

  /**
   * Begin the incoming frame's fade, once it has been laid out.
   *
   * The fade is a class change, and a class change in the same frame as the element's creation
   * would be a still picture rather than a crossfade: two frames are waited for so the browser has
   * painted the new frame at zero opacity first. A window that is not painting - occluded, or a
   * page the app is not showing - never answers those frames, and the artwork would then stay on
   * the outgoing title for as long as the window is covered, which is exactly what a backdrop that
   * "does not change" looks like when the viewer comes back. The timer is the fallback for that:
   * the picture is shown either way, half a beat late at worst.
   */
  useEffect(() => {
    if (!current) return
    let settledNow = false
    let second = 0
    const show = () => {
      if (settledNow) return
      settledNow = true
      setSettled(true)
    }
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(show)
    })
    const fallback = window.setTimeout(show, 120)
    return () => {
      cancelAnimationFrame(first)
      cancelAnimationFrame(second)
      window.clearTimeout(fallback)
    }
  }, [current])

  // The hero carousel paints the featured title's picture in its own band, framed to match this
  // stage: it reads the same focus from the root rather than guessing at the artwork's shape, so the
  // band is a window onto the picture behind the page and not a second crop of it.
  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty("--art-focus-x", `${focus.x}%`)
    root.style.setProperty("--art-focus-y", `${focus.y}%`)
  }, [focus.x, focus.y])

  const tint = {
    "--art-r": tone[0],
    "--art-g": tone[1],
    "--art-b": tone[2],
    "--art-deep-r": deep[0],
    "--art-deep-g": deep[1],
    "--art-deep-b": deep[2],
    // Where the frame is held when it is cropped to the screen: read from the artwork's own shape
    // by `artworkFocus`, so the subject stays where the artwork put it and the left of the screen
    // stays the quiet side the copy is read on.
    "--art-focus-x": `${focus.x}%`,
    "--art-focus-y": `${focus.y}%`,
  } as CSSProperties

  return (
    <div className={["stage", PACE_CLASS[pace], quick ? "pace-quick" : ""].filter(Boolean).join(" ")} style={tint} aria-hidden="true">
      {atmosphere && (!current || (!previous && !settled)) && <div className="stage-atmosphere" />}
      {previous && previous.src !== current?.src && (
        <div
          key={previous.src}
          className={`stage-img on${previous.portrait ? " poster-art" : ""}`}
          style={{
            backgroundImage: `url("${previous.src}")`,
            "--art-focus-x": `${previous.focus.x}%`,
            "--art-focus-y": `${previous.focus.y}%`,
          } as CSSProperties}
        />
      )}
      {/*
        Once the incoming frame has finished its fade it is the only artwork on the screen: the
        outgoing one is dropped rather than left mounted underneath it. Two live full-bleed frames
        were what made the same picture read as two - an interrupted fade left the older crop on
        screen at full opacity, under a newer one at a slightly different scale.
      */}
      {current && (
        <div
          key={current.src}
          className={[settled ? "stage-img on" : "stage-img", current.portrait ? "poster-art" : ""].filter(Boolean).join(" ")}
          style={{
            backgroundImage: `url("${current.src}")`,
            "--art-focus-x": `${current.focus.x}%`,
            "--art-focus-y": `${current.focus.y}%`,
          } as CSSProperties}
          onTransitionEnd={() => setPrevious(null)}
        />
      )}
      <StageReel itemId={reelId} />
      <div className="stage-scrim" />
    </div>
  )
}

const trailerUrls = new Map<string, string | null>()

function StageReel({ itemId }: { itemId: string | null }) {
  const { userId } = useSession()
  const [url, setUrl] = useState<string | null>(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    setVisible(false)
    if (!itemId || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setUrl(null)
      return
    }
    if (trailerUrls.has(itemId)) {
      setUrl(trailerUrls.get(itemId) || null)
      return
    }
    let cancel = false
    Promise.all([api.localTrailers(userId, itemId), api.specialFeatures(userId, itemId).catch(() => [] as Item[])])
      .then(async ([list, features]) => {
        const trailer = [...(list.Items || []), ...features.filter((entry) => entry.ExtraType === "Trailer")].find((entry) => entry.Id)
        if (!trailer?.Id) {
          trailerUrls.set(itemId, null)
          if (!cancel) setUrl(null)
          return
        }
        const file = await api.item(userId, trailer.Id)
        const next = api.directVideoUrl(file)
        trailerUrls.set(itemId, next)
        if (!cancel) setUrl(next)
      })
      .catch(() => {
        trailerUrls.set(itemId, null)
        if (!cancel) setUrl(null)
      })
    return () => {
      cancel = true
    }
  }, [itemId, userId])

  if (!url) return null
  return (
    <video
      key={url}
      className={visible ? "stage-reel on" : "stage-reel"}
      src={url}
      muted
      autoPlay
      loop
      playsInline
      onPlaying={() => setVisible(true)}
      onLoadedMetadata={(event) => {
        const video = event.currentTarget
        const mute = () => {
          for (const track of video.textTracks) track.mode = "disabled"
        }
        mute()
        video.textTracks.addEventListener("addtrack", mute)
      }}
      onError={() => {
        if (itemId) trailerUrls.set(itemId, null)
        setUrl(null)
        setVisible(false)
      }}
    />
  )
}

/** Actions are stable; subscribing here never re-renders on hover/pin changes. */
export function useStageActions() {
  const value = useContext(StageActionsContext)
  if (!value) throw new Error("Stage is unavailable.")
  return value
}

/** Full access including hovered/pinned; use only where the view depends on them. */
export function useStage() {
  const actions = useContext(StageActionsContext)
  const state = useContext(StageStateContext)
  if (!actions || !state) throw new Error("Stage is unavailable.")
  return { ...state, ...actions }
}

export function usePinnedArt(item: Item | null, posterFallback = false, still = false, active = true) {
  const { pin } = useStageActions()
  const id = item?.Id || ""
  useEffect(() => {
    if (!active) return
    pin(item, posterFallback, still)
  }, [active, id, item, pin, posterFallback, still])
  useEffect(() => {
    if (!active) return
    return () => pin(null)
  }, [active, pin])
}

/**
 * The artwork a control's focus asks the stage for.
 *
 * A page that browses a season never asks for an episode's own still: the banner and the row
 * stand on the series' backdrop, and an episode is chosen by the row's own card, so the picture
 * behind the page cannot become a thumbnail of whichever still the remote happens to be on.
 */
function focusArtwork(item: Item, look: StageLook, pinnedFocus: boolean) {
  if (look.wide) return wideBackdrop(item)
  return backdropSrc(item) || (pinnedFocus ? primarySrc(item, 1600) : null)
}

/**
 * A page whose top is the stage itself hands the rail to the picture, the way the five cinematic
 * screens do: the shell draws the rail over the page instead of in a row above it, so the artwork
 * reaches the top edge of the window and no strip of ink stands between the navigation and it.
 *
 * Home, Favorites and the three libraries say so by route, because a route is known before the page
 * draws. A season's page is not a route of its own - it opens from its show, at `/item/`, the same
 * address a film uses - so it says so from the item it is showing, in a layout effect, so the rail
 * has left the flow by the frame the page first paints.
 */
export function useStageFullBleed(enabled = true) {
  const { setFullBleed } = useStageActions()
  useLayoutEffect(() => {
    if (!enabled) return
    setFullBleed(true)
    return () => setFullBleed(false)
  }, [enabled, setFullBleed])
}

/** A show's page and a season's: one restrained backdrop. See `BROWSE_LOOK`. */
export function useBrowseStage(enabled = true) {
  const { setLook } = useStageActions()
  useEffect(() => {
    if (!enabled) return
    setLook(BROWSE_LOOK)
    return () => setLook(null)
  }, [enabled, setLook])
}

export function useFilmographyStage(enabled = true) {
  const { hover, setLook } = useStageActions()
  useEffect(() => {
    if (!enabled) return
    setLook(FILMOGRAPHY_LOOK)
    hover(null)
    return () => {
      setLook(null)
      hover(null)
    }
  }, [enabled, hover, setLook])
}

/** A collection's page: the collection's art, or the widest among its members. See above. */
export function useCollectionStage(enabled = true) {
  const { setLook } = useStageActions()
  useEffect(() => {
    if (!enabled) return
    setLook(COLLECTION_LOOK)
    return () => setLook(null)
  }, [enabled, setLook])
}

/**
 * A page whose top is a cinematic hero: Home, TV Shows, Movies, Collections, Favorites.
 *
 * Every one of them asks for the same look - the artwork is the page, and the page below it is the
 * colour the artwork gave it - so the five cannot drift apart. Hover-driven changes on the same
 * screen still use the quick pace.
 */
export function useCinemaStage(enabled = true) {
  const { setLook } = useStageActions()
  useEffect(() => {
    if (!enabled) return
    setLook(CINEMA_LOOK)
    return () => setLook(null)
  }, [enabled, setLook])
}

/** Whether this page is on screen: watched live, so backgrounding the app stops a rotating hero. */
export function usePageVisible() {
  const [visible, setVisible] = useState(() => document.visibilityState !== "hidden")
  useEffect(() => {
    const sync = () => setVisible(document.visibilityState !== "hidden")
    sync()
    document.addEventListener("visibilitychange", sync)
    return () => document.removeEventListener("visibilitychange", sync)
  }, [])
  return visible
}

/**
 * Whether this page may move artwork on its own: Miru has to be on screen and
 * `prefers-reduced-motion` has to be off. Both are watched live, so backgrounding
 * the app or asking for less motion stops a rotating hero or backdrop immediately
 * and lets it start again when the viewer comes back.
 */
export function useArtMotion() {
  const [allowed, setAllowed] = useState(pageAllowsArtMotion)
  useEffect(() => {
    const sync = () => setAllowed(pageAllowsArtMotion())
    sync()
    document.addEventListener("visibilitychange", sync)
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)")
    motion.addEventListener("change", sync)
    return () => {
      document.removeEventListener("visibilitychange", sync)
      motion.removeEventListener("change", sync)
    }
  }, [])
  return allowed
}

function pageAllowsArtMotion() {
  return document.visibilityState !== "hidden" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
}
