import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { CAROUSEL_DWELL_MS } from "../lib/heroDeck"
import { heroArt, loadImage, primarySrc } from "../lib/images"
import { ownArrows } from "../lib/remote"
import type { Item } from "../lib/types"
import { ChevronIcon } from "./Icons"
import { HeroCopy } from "./HeroCopy"
import { usePageVisible } from "./Stage"

/** How far a finger or a pointer must travel before it is read as a swipe rather than a press. */
const SWIPE_MIN = 48
/** How long the track takes to settle on a slide; the outgoing copy stays mounted for it. */
const SLIDE_MS = 420

/**
 * The featured carousel: one complete slide per title, with the viewer and a beat moving it.
 *
 * Every slide holds its own copy - title, facts, description and actions - so a slide is one title
 * from edge to edge and nothing on it can describe a different title. Moving the carousel moves the
 * whole track: the copy never updates on its own while the picture stays behind.
 *
 * It is driven by a swipe, by the Previous and Next controls beside its indicators, and by
 * Left/Right while one of those controls holds the remote's focus - the same `ownArrows` contract a
 * settings row uses, so the sideways press belongs to the control the viewer is on and every other
 * arrow press still walks the page. On the cinema variant it also turns itself every twenty
 * seconds; any change to the slide - the viewer's or the beat's own - restarts that clock, and a
 * deck of one has nothing to turn to.
 */
export function HeroCarousel({
  items,
  onActive,
  onTrailer,
  label = "Featured",
  variant = "band",
}: {
  items: Item[]
  /** The title on screen, so the page can paint the stage behind it with the same title. */
  onActive?: (item: Item) => void
  onTrailer: (open: boolean) => void
  label?: string
  /**
   * `"cinema"`: the feature is the screen - the page's own stage behind it, and the copy and
   * controls standing on it - rather than a band that is a window onto the page's stage. Every
   * cinematic page (Home, TV Shows, Movies, Collections, Favorites) uses it.
   */
  variant?: "band" | "cinema"
}) {
  const cinema = variant === "cinema"
  const slides = useMemo(() => items.filter((item) => item && item.Id), [items])
  const [index, setIndex] = useState(0)
  const [leaving, setLeaving] = useState<number | null>(null)
  const [drag, setDrag] = useState(0)
  const [trailerOpen, setTrailerOpen] = useState(false)
  const root = useRef<HTMLElement>(null)
  const pager = useRef<HTMLDivElement>(null)
  const dragStart = useRef<{ x: number; y: number; live: boolean } | null>(null)
  const dragged = useRef(0)
  const shown = useRef(0)
  // Where the focus is inside the slide: the ordinal of the action it is on, or -1 for the pager
  // and for nothing at all. A slide change replaces the copy, so the incoming slide's own control
  // in that same place takes the focus instead of the ring falling off the page.
  const at = useRef(-1)
  const leavingTimer = useRef(0)
  const onTrailerRef = useRef(onTrailer)
  onTrailerRef.current = onTrailer
  const handleTrailer = useCallback((open: boolean) => {
    setTrailerOpen(open)
    onTrailerRef.current(open)
  }, [])
  const last = Math.max(slides.length - 1, 0)
  const current = slides[Math.min(index, last)] || null

  useEffect(() => {
    if (index > last) setIndex(last)
  }, [index, last])

  useEffect(() => {
    if (current) onActive?.(current)
  }, [current, onActive])

  // The neighbours' artwork is decoded before the viewer reaches it, so a swipe or a press lands
  // on a picture that is already there. The poster fallback is decoded too: it is the artwork the
  // slide paints when the title owns no backdrop.
  const next = slides[(Math.min(index, last) + 1) % Math.max(slides.length, 1)] || null
  const prev = slides[(Math.min(index, last) - 1 + slides.length) % Math.max(slides.length, 1)] || null
  useEffect(() => {
    for (const item of [next, prev, current]) {
      if (!item) continue
      const art = heroArt(item) || primarySrc(item, 1600)
      if (art) void loadImage(art)
    }
  }, [current, next, prev])

  shown.current = Math.min(index, last)
  const go = useCallback(
    (step: number) => {
      if (slides.length < 2) return
      const base = shown.current
      // The outgoing copy stays mounted for the length of the slide so it travels out with its
      // own picture instead of blinking off the moment the track moves.
      setLeaving(base)
      window.clearTimeout(leavingTimer.current)
      leavingTimer.current = window.setTimeout(() => setLeaving(null), SLIDE_MS)
      setIndex((base + step + slides.length) % slides.length)
    },
    [slides.length],
  )

  useEffect(() => () => window.clearTimeout(leavingTimer.current), [])

  // The beat: every cinematic hero turns itself over, and every change of slide restarts the clock -
  // the viewer's own press as much as the beat's turn, so a press never lands a second before the
  // next one. A rebuilt deck that lands a different title at the same index is a new slide and
  // restarts the clock too; one that still shows the same title does not. Held while the app is
  // not on screen (`usePageVisible`): a carousel that has been running in a background tab comes
  // back on a slide nobody chose. A deck of one has nothing to turn to, so it stands still and the
  // controls around it are not drawn.
  const visible = usePageVisible()
  useEffect(() => {
    if (slides.length < 2 || !visible || trailerOpen) return
    const timer = window.setTimeout(() => go(1), CAROUSEL_DWELL_MS)
    return () => window.clearTimeout(timer)
  }, [go, index, slides.length, trailerOpen, visible, current?.Id])

  // The Previous and Next controls own the sideways press while they hold focus.
  useLayoutEffect(() => {
    const node = pager.current
    if (!node) return
    return ownArrows(node, (key) => {
      if (!node.contains(document.activeElement)) return false
      go(key === "ArrowLeft" ? -1 : 1)
      return true
    })
  }, [go])

  /** The controls the remote can land on inside the slide that is showing. */
  function controlsOf(slot: number) {
    const slide = root.current?.querySelectorAll<HTMLElement>(".carousel-slide")[slot]
    if (!slide) return [] as HTMLElement[]
    return Array.from(slide.querySelectorAll<HTMLElement>(".actions a, .actions button"))
  }

  useLayoutEffect(() => {
    const place = at.current
    if (place < 0) return
    // Only a slide that turns under the ring takes the ring with it. A deck that is rebuilt while
    // the viewer is elsewhere on the page - a Favorites category switching the shelf its hero
    // samples - changes the featured title too, and that is not a turn they asked for: the remote
    // stays where they left it.
    if (!root.current?.contains(document.activeElement)) return
    const controls = controlsOf(Math.min(index, last))
    const incoming = controls[Math.min(place, controls.length - 1)]
    if (!incoming) return
    for (const control of controls) control.classList.remove("dpad-focus")
    incoming.classList.add("dpad-focus")
    incoming.focus()
    // Keyed on the slide, not on the deck: a rebuilt deck that still shows the same title is the
    // same slide and must not move the viewer's focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.Id])

  function begin(event: React.PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "mouse" && event.button !== 0) return
    // A press that starts on a control is that control's press, never a swipe.
    if (event.target instanceof Element && event.target.closest("a, button")) return
    dragStart.current = { x: event.clientX, y: event.clientY, live: false }
  }

  function move(event: React.PointerEvent<HTMLDivElement>) {
    const start = dragStart.current
    if (!start) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (!start.live) {
      // The gesture is read once it is clearly sideways: a vertical drag belongs to the page's
      // shelves, and a short one is still a press.
      if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy)) return
      start.live = true
    }
    dragged.current = dx
    setDrag(dx)
  }

  function end() {
    const start = dragStart.current
    dragStart.current = null
    const travelled = dragged.current
    dragged.current = 0
    setDrag(0)
    if (!start?.live) return
    if (Math.abs(travelled) < SWIPE_MIN) return
    go(travelled < 0 ? 1 : -1)
  }

  if (!current) return null

  const offset = Math.min(index, last) * -100
  const transform = drag ? `translate3d(calc(${offset}% + ${drag}px), 0, 0)` : `translate3d(${offset}%, 0, 0)`
  const position = Math.min(index, last) + 1

  return (
    <section
      ref={root}
      className={cinema ? "hero hero-carousel stage-copy cinema" : "hero hero-carousel stage-copy"}
      role="region"
      aria-roledescription="carousel"
      aria-label={label}
      onFocus={() => {
        const active = document.activeElement
        at.current = active instanceof HTMLElement ? controlsOf(Math.min(index, last)).indexOf(active) : -1
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) at.current = -1
      }}
    >
      <div
        className="carousel-viewport"
        onPointerDown={begin}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onPointerLeave={() => {
          if (dragStart.current && !dragStart.current.live) dragStart.current = null
        }}
      >
        <div
          className="carousel-track"
          style={{ transform, transition: drag ? "none" : undefined }}
        >
          {slides.map((item, slot) => {
            // The slide's art is the title's own backdrop, or the backdrop of the show that holds
            // one for an episode; a title with no backdrop at all paints its own poster, whole.
            const art = heroArt(item)
            const poster = !art
            const src = art || primarySrc(item, 1600)
            const near = Math.abs(slot - Math.min(index, last)) <= 1
            const copy = slot === Math.min(index, last) || slot === leaving
            return (
              <article
                key={item.Id}
                className="carousel-slide"
                aria-roledescription="slide"
                aria-label={`${slot + 1} of ${slides.length}`}
                aria-hidden={slot !== Math.min(index, last)}
              >
                {/* The band is a window onto the page's stage, so it paints its own crop of the
                    same picture. The cinema feature is the stage itself: the picture already runs
                    behind this box, the navigation and the shelves, and a second copy inside the
                    box would be a different crop of the same image with an edge of its own. */}
                {!cinema && (
                  <div className="carousel-art-window">
                    <div
                      className={poster ? "carousel-art poster-art" : "carousel-art"}
                      style={near && src ? { backgroundImage: `url("${src}")` } : undefined}
                    />
                  </div>
                )}
                {!cinema && <div className="carousel-scrim" />}
                {copy && (
                  <HeroCopy
                    key={item.Id}
                    // A film's own copy has no eyebrow of its own; the feature says what it is,
                    // because the viewer is choosing between a film and a show.
                    face={{ item, eyebrow: cinema && item.Type === "Movie" ? "Movie" : undefined }}
                    onTrailer={handleTrailer}
                  />
                )}
              </article>
            )
          })}
        </div>
      </div>
      <div className="carousel-pager" ref={pager} hidden={slides.length < 2}>
        <button className="carousel-arrow" type="button" aria-label="Previous featured title" onClick={() => go(-1)}>
          <ChevronIcon direction="left" size={20} />
        </button>
        <button className="carousel-arrow" type="button" aria-label="Next featured title" onClick={() => go(1)}>
          <ChevronIcon direction="right" size={20} />
        </button>
      </div>
      <div className="carousel-dots" aria-hidden="true" hidden={slides.length < 2}>
        {slides.map((item, slot) => (
          <span key={item.Id} className={slot === Math.min(index, last) ? "carousel-dot on" : "carousel-dot"} />
        ))}
      </div>
      <p className="carousel-status" aria-live="polite">
        {current.Name ? `${current.Name}, ${position} of ${slides.length}` : ""}
      </p>
    </section>
  )
}
