import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react"
import * as api from "../lib/api"
import { DEFAULT_PALETTE, paletteFromImage, rememberPalette, rememberedPalette, type ArtPalette, type RGB } from "../lib/artPalette"
import { artworkFocus, DEFAULT_ART_FOCUS, type ArtFocus } from "../lib/artFocus"
import { backdropSrc, primarySrc, warmImage, wideBackdrop } from "../lib/images"
import type { Item } from "../lib/types"
import { useSession } from "../session"

interface StageLook {
  pace: "cinematic" | "focus" | "browse" | "cinema"
  retain: boolean
  atmosphere: boolean
  wide: boolean
  reel: boolean
  /**
   * Whether the page is lit by its own artwork: the surface the picture dissolves into is mixed
   * from the colours read out of it (see `artPalette`). Every cinematic page asks for it, so the
   * artwork's own colour continues from the picture into the page around it.
   */
  dynamic: boolean
}

const DEFAULT_LOOK: StageLook = {
  pace: "cinematic",
  retain: false,
  atmosphere: false,
  wide: false,
  reel: true,
  dynamic: false,
}

const FILMOGRAPHY_LOOK: StageLook = {
  ...DEFAULT_LOOK,
  pace: "focus",
  retain: true,
  atmosphere: true,
  wide: true,
  reel: false,
}

/**
 * The cinematic hero: the one look Home, TV Shows, Movies, Collections, Favorites and Worth watching
 * share.
 *
 * The artwork is the page rather than a band above it: it runs behind the transparent rail and shelves,
 * then resolves into the flat content ink through three scrims. Its crop keeps the subject on the right.
 * It moves on the one controlled crossfade beat, so the outgoing frame never lingers as a second
 * picture under the incoming one. The page it lights is mixed from the colours read out of that same
 * picture, so every cinematic screen ends in the title's own colour rather than a fixed ink.
 */
const CINEMA_LOOK: StageLook = {
  ...DEFAULT_LOOK,
  pace: "cinema",
  dynamic: false,
}
/** Live TV uses the same cinematic palette sheets, with a guide-program landscape frame. */
const CINEMA_WIDE_LOOK: StageLook = {
  ...CINEMA_LOOK,
  wide: true,
  reel: false,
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
 * ramp dissolves the frame through the colours read out of it (`src/lib/artPalette.ts`) and lands
 * on the palette's deep shade, so the films under the head stand on a page made of the collection's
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
  // Every page hands the shell its own picture: the artwork the stage is showing is also the
  // ambient wash under the page (`.shell::before`). A framed hero writes `--ambient-art` itself and
  // wins; this is the fallback, so a detail or a grid page without a hero is not a flat ink. The
  // two writers use separate properties, so one clearing cannot take the other's picture away.
  useEffect(() => {
    const shell = document.querySelector<HTMLElement>(".shell")
    if (!shell) return
    if (art) shell.style.setProperty("--stage-ambient", `url("${art}")`)
    else shell.style.removeProperty("--stage-ambient")
    return () => {
      shell.style.removeProperty("--stage-ambient")
    }
  }, [art])

  return (
    <StageActionsContext.Provider value={actions}>
      <StageStateContext.Provider value={state}>
        <StageArt
          src={art}
          reelId={reelId}
          retain={look.retain}
          pace={look.pace}
          quick={artMotion.current === "quick"}
          atmosphere={look.atmosphere}
          dynamic={look.dynamic}
        />
        {children}
      </StageStateContext.Provider>
    </StageActionsContext.Provider>
  )
}

/** The fifteen numbers a palette is painted with, as custom properties.
 *
 * They are written on a sheet as well as on the stage: a sheet is a whole surface painted once
 * with one title's palette, and a title change turns one finished sheet over to the next by
 * opacity alone. That is the difference between a fade the compositor can run and a fade that
 * repaints every gradient reading the number, once per frame, for as long as it lasts.
 */
function paletteStyle(palette: ArtPalette, deep: RGB): CSSProperties {
  const [r, g, b] = palette.dominant
  const [altR, altG, altB] = palette.secondary
  const [muteR, muteG, muteB] = palette.muted
  const [darkR, darkG, darkB] = palette.dark
  return {
    "--art-r": r,
    "--art-g": g,
    "--art-b": b,
    "--art-deep-r": deep[0],
    "--art-deep-g": deep[1],
    "--art-deep-b": deep[2],
    "--art-alt-r": altR,
    "--art-alt-g": altG,
    "--art-alt-b": altB,
    "--art-mute-r": muteR,
    "--art-mute-g": muteG,
    "--art-mute-b": muteB,
    "--art-dark-r": darkR,
    "--art-dark-g": darkG,
    "--art-dark-b": darkB,
    "--art-accent-r": 0,
    "--art-accent-g": 183,
    "--art-accent-b": 255,
  } as CSSProperties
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
 * The vertical reading holds the frame a step below its top edge rather than at it: a still whose
 * subject stands high in its own frame is the one the navigation would cover, so the frame is held
 * lower and only gives way as the artwork gets taller than the screen.
 */
function StageArt({
  src,
  reelId,
  retain,
  pace,
  quick,
  atmosphere,
  dynamic,
}: {
  src: string | null
  reelId: string | null
  retain: boolean
  pace: StageLook["pace"]
  quick: boolean
  atmosphere: boolean
  dynamic: boolean
}) {
  // A frame carries its own palette: the colours are read from the picture and stored with it, so
  // the wash on screen is always the wash of the artwork on screen, in the same render.
  type StageFrame = { src: string; focus: ArtFocus; portrait: boolean; palette: ArtPalette }
  const [current, setCurrent] = useState<StageFrame | null>(null)
  const [previous, setPrevious] = useState<StageFrame | null>(null)
  const [settled, setSettled] = useState(false)
  // The colours read out of the picture on screen. `DEFAULT_PALETTE` is the page's own ink, so a
  // frame that has not been read yet - or one the page is not allowed to read - leaves the stage
  // exactly as it was rather than flashing a guess.
  const palette = current?.palette || DEFAULT_PALETTE
  // The colour fade is a crossfade of two finished sheets rather than an animation of the fifteen
  // palette numbers. A registered number that changes is a repaint of every gradient that reads it,
  // and the cinematic stage paints it into two full-screen surfaces; the compositor turns two
  // painted sheets over by opacity without repainting anything, which is what lets the fade stay
  // smooth on a television.
  const [sheets, setSheets] = useState<{ painted: [ArtPalette, ArtPalette]; front: number }>({
    painted: [DEFAULT_PALETTE, DEFAULT_PALETTE],
    front: 0,
  })
  useEffect(() => {
    if (!dynamic) return
    setSheets((current) => {
      // The sheet in front can already hold this reading (a pinned frame re-rendered, a carousel
      // that never moved): painting it again would be a fade from a colour to itself.
      if (current.painted[current.front] === palette) return current
      // The new palette is written into the sheet that is not on screen, and that sheet is brought
      // forward in the same commit: it is painted with the new title's colours while it is still
      // invisible, and only then does its opacity begin to move. A title that arrives during a fade
      // takes the field at once instead, which is the price of a two-sheet crossfade - a third
      // sheet would be needed to blend an interruption smoothly, and the picture is crossfading
      // anyway.
      const next = 1 - current.front
      const painted = current.painted.slice() as [ArtPalette, ArtPalette]
      painted[next] = palette
      return { painted, front: next }
    })
  }, [palette, dynamic])
  const [focus, setFocus] = useState<ArtFocus>(DEFAULT_ART_FOCUS)
  const focusRef = useRef(focus)
  focusRef.current = focus

  useEffect(() => {
    if (!src) {
      if (retain) return
      setPrevious(null)
      setCurrent(null)
      setSettled(false)
      setFocus(DEFAULT_ART_FOCUS)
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
        setCurrent({ src, focus: focusRef.current, portrait: false, palette: dynamic ? rememberedPalette(src) || DEFAULT_PALETTE : DEFAULT_PALETTE })
        return
      }
      // One read per picture, at the moment it is decoded: the colours the page is lit with are
      // committed with the frame, so the wash and the picture crossfade together and the page can
      // never show the previous title's light behind the new title's artwork.
      // A picture the viewer has already been shown is not read twice: its palette is kept by the
      // artwork's URL, so turning the carousel back to a title costs one decoded frame and nothing
      // else. Only a picture seen for the first time is sampled.
      // Brand surfaces are fixed: only a look that explicitly asks to be lit by its artwork reads
      // the picture at all. The streaming heroes never sample, so no slide can change the UI's
      // accent or the page's ink.
      const nextPalette = dynamic ? rememberedPalette(src) || paletteFromImage(image) : DEFAULT_PALETTE
      if (dynamic && nextPalette) rememberPalette(src, nextPalette)
      // The reading is kept by URL in `artFocus`, so a picture the viewer has already seen - and
      // turned back to - is held exactly where it was the first time.
      const nextFocus = artworkFocus(image, src)
      const nextPortrait = image.naturalWidth > 0 && image.naturalHeight > 0 && image.naturalWidth / image.naturalHeight < 1.2
      setFocus(nextFocus)
      setSettled(false)
      const outgoing = current
      setPrevious(outgoing)
      setCurrent({ src, focus: nextFocus, portrait: nextPortrait, palette: nextPalette || DEFAULT_PALETTE })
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

  // The copy's local contrast pool is mixed from the same palette as the page, but it stands
  // outside the stage. The deep shade is published at the root as well, so the pool belongs to
  // the title on screen instead of falling back to the page's ink.
  const [deepR, deepG, deepB] = palette.deep
  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty("--art-deep-r", String(deepR))
    root.style.setProperty("--art-deep-g", String(deepG))
    root.style.setProperty("--art-deep-b", String(deepB))
  }, [deepB, deepG, deepR])
  const [dominantR, dominantG, dominantB] = palette.dominant
  // A page lit by its picture ends on the palette's own deep shade. The browse looks, which are
  // not lit by their own art, keep the shared half-tone they always had.
  const deep: RGB = dynamic
    ? palette.deep
    : [Math.round(dominantR / 2), Math.round(dominantG / 2), Math.round(dominantB / 2)]
  // The stage still states the numbers for the pages whose wash reads them (and fades them);
  // the cinematic pages paint their own sheets from each frame's palette, so nothing on them is
  // left to animate here.
  const tint = {
    ...paletteStyle(palette, deep),
    // Where the frame is held when it is cropped to the screen: read from the artwork's own shape
    // by `artworkFocus`, so the subject stays where the artwork put it and the left of the screen
    // stays the quiet side the copy is read on.
    "--art-focus-x": `${focus.x}%`,
    "--art-focus-y": `${focus.y}%`,
  } as CSSProperties

  return (
    <div
      className={["stage", PACE_CLASS[pace], quick ? "pace-quick" : "", dynamic ? "art-dynamic" : ""].filter(Boolean).join(" ")}
      style={tint}
      aria-hidden="true"
    >
      {/* The surface the picture dissolves into, mixed from its own colours: the dominant hue,
          the muted one and the dark complement, kept deep enough for white copy to stand on. It is
          under the picture rather than over it, so the artwork keeps its own light across its full
          width. It is drawn twice, on two sheets, so a title change is a crossfade of two finished
          fields rather than an animation of the numbers they were mixed from. */}
      {dynamic && (
        <div className="stage-ambient">
          {sheets.painted.map((colours, index) => (
            <div
              key={index}
              className={sheets.front === index ? "stage-sheet stage-field is-front" : "stage-sheet stage-field"}
              style={paletteStyle(colours, colours.deep)}
            />
          ))}
        </div>
      )}
      {atmosphere && (!current || (!previous && !settled)) && <div className="stage-atmosphere" />}
      {/* One shared artwork frame: the dynamic hero holds a full-width backdrop with its own scrims;
          the other looks use a full bleed. A portrait fallback is a whole card on the field. */}
      <div className={current?.portrait || previous?.portrait ? "stage-art poster-mode" : "stage-art"}>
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
          outgoing one is dropped rather than left mounted underneath it. Two live full-bleed
          frames were what made the same picture read as two - an interrupted fade left the older
          crop on screen at full opacity, under a newer one at a slightly different scale.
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
        {/* A background trailer uses the same full-width frame and lower palette transition. */}
        <StageReel itemId={reelId} />
      </div>
      {/* The lower ramp is painted from the same paired palette sheets as the backdrop field, so
          the artwork and the page beneath it transition together when the featured title changes. */}
      <div className="stage-scrim">
        {dynamic && (
          <>
            {sheets.painted.map((colours, index) => (
              <div
                key={`ramp-${index}`}
                className={sheets.front === index ? "stage-sheet stage-ramp is-front" : "stage-sheet stage-ramp"}
                style={paletteStyle(colours, colours.deep)}
              />
            ))}
          </>
        )}
      </div>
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
 * A page whose top is the stage itself hands the rail to the picture, the way the cinematic screens
 * do: the shell draws the transparent rail over the page instead of in a row above it, so the column
 * begins at the window's own top edge and the stage runs behind the navigation.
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
 * A page whose top is a cinematic hero: Home, TV Shows, Movies, Collections, Favorites and Worth
 * watching.
 *
 * Every one of them asks for the same look - the artwork is the page, and the page below it is the
 * colour the artwork gave it - so the six cannot drift apart. Hover-driven changes on the same
 * screen still use the quick pace.
 */
export function useCinemaStage(enabled = true, wide = false) {
  const { setLook } = useStageActions()
  const look = wide ? CINEMA_WIDE_LOOK : CINEMA_LOOK
  useEffect(() => {
    if (!enabled) return
    setLook(look)
    return () => setLook(null)
  }, [enabled, look, setLook])
}

/**
 * Paint the shell's ambient field with one picture.
 *
 * The framed heroes publish the artwork of the title they are showing; the shell draws it once, as
 * a heavily blurred and very quiet wash under the page, and fades it into the solid ink before the
 * lower rows. A page without a featured picture clears it, so no title's colour is left behind on
 * the next screen.
 */
export function useShellAmbient(src: string | null | undefined) {
  useEffect(() => {
    const shell = document.querySelector<HTMLElement>(".shell")
    if (!shell) return
    if (src) shell.style.setProperty("--ambient-art", `url("${src}")`)
    else shell.style.removeProperty("--ambient-art")
    return () => {
      shell.style.removeProperty("--ambient-art")
    }
  }, [src])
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
