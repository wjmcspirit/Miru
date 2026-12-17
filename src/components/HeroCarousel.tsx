import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { paletteFromImage, rememberedPalette, rememberPalette } from "../lib/artPalette"
import { CAROUSEL_DWELL_MS } from "../lib/heroDeck"
import { heroArt, loadImage, primarySrc } from "../lib/images"
import { ownArrows } from "../lib/remote"
import type { Item } from "../lib/types"
import { HeroCopy } from "./HeroCopy"
import { usePageVisible, useShellAmbient } from "./Stage"

/** How far a finger or a pointer must travel before it is read as a swipe rather than a press. */
const SWIPE_MIN = 48
/** How long the track takes to settle on a slide; the outgoing copy stays mounted for it. */
const SLIDE_MS = 420

/** Where the remote's ring rests inside the feature: an action, or the description above them. */
type Seat = { kind: "action"; index: number } | { kind: "synopsis" }

/**
 * The featured carousel: one complete slide per title, with the viewer and a beat moving it.
 *
 * Every slide holds its own copy - title, facts, description and actions - so a slide is one title
 * from edge to edge and nothing on it can describe a different title. Moving the carousel moves the
 * whole track: the copy never updates on its own while the picture stays behind.
 *
 * It is driven by a swipe and by Left/Right while anything in the feature holds the remote's focus -
 * the same `ownArrows` contract a settings row uses, so a sideways press belongs to the feature the
 * viewer is on instead of walking off to the rail or the row under it, and every vertical press
 * still walks the page. The position is drawn as a row of dots under the copy's actions: there are
 * no arrow buttons to walk to, because the feature is one title at a time and the remote already
 * owns the sideways press. On the cinema variant it also turns itself every twenty seconds; any
 * change to the slide - the viewer's or the beat's own - restarts that clock, and a deck of one has
 * nothing to turn to.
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
  variant?: "band" | "cinema" | "plex"
}) {
  const cinema = variant === "cinema"
  // The Plex feature: the artwork is one feathered frame in the top-right of the screen rather
  // than the page itself, and the copy is the open column on the page's ink at the left.
  const plex = variant === "plex"
  const slides = useMemo(() => items.filter((item) => item && item.Id), [items])
  const [index, setIndex] = useState(0)
  const [leaving, setLeaving] = useState<number | null>(null)
  const [drag, setDrag] = useState(0)
  const [trailerOpen, setTrailerOpen] = useState(false)
  const root = useRef<HTMLElement>(null)
  const dragStart = useRef<{ x: number; y: number; live: boolean } | null>(null)
  const dragged = useRef(0)
  const shown = useRef(0)
  // Where the focus is inside the slide, so a turn takes the ring with it. A slide change replaces
  // the copy, which would otherwise unmount the control under the ring and hand the focus back to
  // the page. The description is a stop of its own on the remote, not one of the actions, so it is
  // a seat of its own: an ordinal among the actions alone reads it as "not in the feature" and
  // loses the ring the moment the deck turns under it.
  const at = useRef<Seat | null>(null)
  const leavingTimer = useRef(0)
  const onTrailerRef = useRef(onTrailer)
  onTrailerRef.current = onTrailer
  const handleTrailer = useCallback((open: boolean) => {
    setTrailerOpen(open)
    onTrailerRef.current(open)
  }, [])
  const last = Math.max(slides.length - 1, 0)
  const current = slides[Math.min(index, last)] || null

  /**
   * The colour behind the framed picture: the dominant colour of the artwork itself.
   *
   * The stage reads a palette for the page it paints; the framed feature needs the same reading
   * for one picture, because the glow belongs to the title on screen and must turn with it. A
   * palette already read for that url is reused, and a picture that cannot be read leaves the
   * frame with the brand's blue rather than guessing a colour.
   */
  const ambientSrc = plex && current ? heroArt(current) || primarySrc(current, 1600) : null
  useShellAmbient(ambientSrc)
  const [glow, setGlow] = useState("")
  useEffect(() => {
    if (!plex || !current) return
    const src = heroArt(current) || primarySrc(current, 1600)
    if (!src) {
      setGlow("")
      return
    }
    const known = rememberedPalette(src)
    if (known) {
      setGlow(known.dominant.join(", "))
      return
    }
    let live = true
    const image = new Image()
    image.onload = () => {
      if (!live) return
      const palette = paletteFromImage(image)
      if (!palette) return
      rememberPalette(src, palette)
      setGlow(palette.dominant.join(", "))
    }
    image.src = src
    return () => {
      live = false
    }
  }, [plex, current])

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

  const go = useCallback(
    (step: number) => {
      if (slides.length < 2) return
      const base = shown.current
      const next = (base + step + slides.length) % slides.length
      // The deck is advanced here rather than on the render: a held remote repeats faster than a
      // screen paints, and two presses that both read the slide the viewer started from would
      // move the deck once instead of twice. The ref is the slide the viewer has asked for, so
      // every press counts from the last one.
      shown.current = next
      // The outgoing copy stays mounted for the length of the slide so it travels out with its
      // own picture instead of blinking off the moment the track moves.
      setLeaving(base)
      window.clearTimeout(leavingTimer.current)
      leavingTimer.current = window.setTimeout(() => setLeaving(null), SLIDE_MS)
      setIndex(next)
    },
    [slides.length],
  )

  // A deck that is rebuilt under the viewer - a shelf that reloads, a library whose filter changed
  // - can leave the ref past the end of the new deck, so it follows what is really on screen.
  useEffect(() => {
    shown.current = Math.min(index, last)
  }, [index, last])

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

  // The feature owns the sideways press: Left and Right are the previous and the next title,
  // wherever in it the remote rests - the copy's actions and its description included - so the
  // press never walks out to the rail or the row under the feature. The navigation offers a
  // sideways press to the nearest registered control before it looks for a neighbour (`ownArrows`),
  // which is how a settings row and the library's letters already behave; Up and Down are
  // untouched, so the page above and below the feature stays one press away. A slide that turns takes the ring with it to the same
  // action on the incoming slide (the effect below), so changing titles never loses the viewer's
  // place.
  useLayoutEffect(() => {
    const node = root.current
    if (!node) return
    return ownArrows(node, (key) => {
      const active = document.activeElement
      if (!(active instanceof HTMLElement) || !node.contains(active)) return false
      // The actions are a row first: Left and Right walk its buttons, so Details, Favorite and
      // Watched are reachable and Left from the first action leaves for the rail. Only Right at
      // the row's last button turns the deck; the copy's description still turns it both ways.
      // On a television the feature is one stop (see the effect below): Left and Right always turn it.
      const tv = document.documentElement.classList.contains("television")
      const actions = actionsOf(Math.min(shown.current, last))
      const seat = actions.indexOf(active)
      if (!tv && seat >= 0 && (key === "ArrowLeft" || seat < actions.length - 1)) return false
      // Held OK opened the small button row: Left and Right walk it instead of turning the deck.
      if (tv && extras.current && seat >= 0) return false
      if (slides.length < 2) return false
      go(key === "ArrowLeft" ? -1 : 1)
      return true
    })
  }, [go, last, slides.length])

  // On a television the feature is a single stop for the remote, as in Plex or Jellyfin: Down from
  // the menu lands on the primary action, Left and Right turn the deck, OK plays, and Down leaves for
  // the first shelf. The description toggle and the secondary buttons are taken out of the remote's
  // reach (inert), so the ring never stops on them. Touch and pointer keep every control.
  useLayoutEffect(() => {
    if (!document.documentElement.classList.contains("television")) return
    const node = root.current
    if (!node) return
    for (const slide of node.querySelectorAll<HTMLElement>(".carousel-slide")) {
      slide.querySelectorAll<HTMLElement>(".synopsis-control").forEach((control) => {
        control.inert = true
      })
      slide.querySelectorAll<HTMLElement>(".actions a, .actions button").forEach((control, at) => {
        control.inert = at > 0 && !extras.current
      })
    }
  })

  // Holding OK on the featured title opens the small button row (heart, watched, trailer); a tap plays.
  // Up, Down, Back or leaving the feature closes it again.
  const extras = useRef(false)
  useEffect(() => {
    const node = root.current
    if (!node || !document.documentElement.classList.contains("television")) return
    let down = 0
    let held = false
    const close = () => {
      if (!extras.current) return
      extras.current = false
      node.querySelectorAll<HTMLElement>(".actions a, .actions button").forEach((control) => {
        const slide = control.closest(".actions")
        const first = slide?.querySelector<HTMLElement>("a, button")
        control.inert = control !== first
      })
      const active = document.activeElement
      if (active instanceof HTMLElement && active.inert) {
        const slot = Math.min(shown.current, last)
        actionsOf(slot)[0]?.focus({ preventScroll: true })
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const active = document.activeElement
      if (!(active instanceof HTMLElement) || !node.contains(active)) return
      if (extras.current && ["ArrowUp", "ArrowDown", "Escape", "Backspace", "GoBack"].includes(event.key)) {
        close()
        return
      }
      if (event.key !== "Enter" || extras.current) return
      const primary = actionsOf(Math.min(shown.current, last))[0]
      if (active !== primary) return
      // Hold the press back: a tap plays on release, a hold opens the row.
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        down = Date.now()
        held = false
        return
      }
      if (!held && Date.now() - down > 600) {
        held = true
        extras.current = true
        const slot = Math.min(shown.current, last)
        const buttons = actionsOf(slot)
        buttons.forEach((control) => {
          control.inert = false
        })
        buttons[1]?.focus({ preventScroll: true })
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "Enter") return
      const active = document.activeElement
      if (!(active instanceof HTMLElement) || !node.contains(active) || extras.current) return
      const primary = actionsOf(Math.min(shown.current, last))[0]
      if (active === primary && down && !held) {
        event.preventDefault()
        down = 0
        primary.click()
      }
      held = false
    }
    const onFocusOut = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && node.contains(event.relatedTarget)) return
      close()
    }
    document.addEventListener("keydown", onKeyDown, true)
    document.addEventListener("keyup", onKeyUp, true)
    node.addEventListener("focusout", onFocusOut)
    return () => {
      document.removeEventListener("keydown", onKeyDown, true)
      document.removeEventListener("keyup", onKeyUp, true)
      node.removeEventListener("focusout", onFocusOut)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last])

  /** The action controls of the slide at `slot`, in the order its copy draws them. */
  function actionsOf(slot: number) {
    const slide = root.current?.querySelectorAll<HTMLElement>(".carousel-slide")[slot]
    if (!slide) return [] as HTMLElement[]
    return Array.from(slide.querySelectorAll<HTMLElement>(".actions a, .actions button"))
  }

  /** Where a control of the slide at `slot` sits, or null for anything outside it. */
  function seatOf(slot: number, control: Element | null): Seat | null {
    const slide = root.current?.querySelectorAll<HTMLElement>(".carousel-slide")[slot]
    if (!(control instanceof HTMLElement) || !slide?.contains(control)) return null
    if (control.closest(".synopsis-control")) return { kind: "synopsis" }
    const index = actionsOf(slot).indexOf(control)
    return index < 0 ? null : { kind: "action", index }
  }

  useLayoutEffect(() => {
    const seat = at.current
    if (!seat) return
    // Only a slide that turns under the ring takes the ring with it. A deck that is rebuilt while
    // the viewer is elsewhere on the page - a Favorites category switching the shelf its hero
    // samples - changes the featured title too, and that is not a turn they asked for: the remote
    // stays where they left it.
    if (!root.current?.contains(document.activeElement)) return
    const slot = Math.min(index, last)
    const slide = root.current?.querySelectorAll<HTMLElement>(".carousel-slide")[slot]
    if (!slide) return
    const actions = actionsOf(slot)
    // A title whose description fits its box has nothing to open, so the incoming slide's primary
    // action takes the ring instead of the focus falling out of the feature.
    const wanted =
      seat.kind === "synopsis"
        ? slide.querySelector<HTMLElement>(".synopsis-control:not([disabled])")
        : actions[Math.min(seat.index, actions.length - 1)]
    const incoming = wanted || actions[0]
    if (!incoming) return
    for (const control of slide.querySelectorAll<HTMLElement>(".actions a, .actions button, .synopsis-control")) {
      control.classList.remove("dpad-focus")
    }
    incoming.classList.add("dpad-focus")
    // The track is turned with a transform, never with the box's own scrolling, so anything that
    // scrolls the window under the transform slides the copy out of the picture while the stage
    // and the dots stay where they are - a blank feature on a television that nothing else would
    // put right. So the focus must not scroll, and anything that scrolled before it is put back.
    incoming.focus({ preventScroll: true })
    const viewport = root.current?.querySelector<HTMLElement>(".carousel-viewport")
    if (viewport?.scrollLeft) viewport.scrollLeft = 0
    if (viewport?.scrollTop) viewport.scrollTop = 0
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
  // The framed feature draws its own dots under the buttons it belongs to, rather than at the
  // bottom edge of the screen where they read as part of the row below.
  const pager =
    slides.length > 1 ? (
      <div className="carousel-dots plex-pager" aria-hidden="true">
        {slides.map((item, slot) => (
          <span key={item.Id} className={slot === Math.min(index, last) ? "carousel-dot on" : "carousel-dot"} />
        ))}
      </div>
    ) : null

  return (
    <section
      ref={root}
      className={
        cinema
          ? "hero hero-carousel stage-copy cinema"
          : plex
            ? "hero hero-carousel stage-copy plex"
            : "hero hero-carousel stage-copy"
      }
      style={plex && glow ? ({ "--hero-glow": glow } as CSSProperties) : undefined}
      role="region"
      aria-roledescription="carousel"
      aria-label={label}
      onFocus={() => {
        at.current = seatOf(Math.min(index, last), document.activeElement)
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) at.current = null
      }}
    >
      <div
        className="carousel-viewport"
        // The remote's own focus is brought into view by the page as well as by this feature, and
        // a scroll inside the window would move the copy out from under the transform for good:
        // the window has nothing to scroll to, so a scroll it takes is always put back.
        onScroll={(event) => {
          const node = event.currentTarget
          if (node.scrollLeft) node.scrollLeft = 0
          if (node.scrollTop) node.scrollTop = 0
        }}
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
                {plex && (
                  <div className="plex-art-stage" aria-hidden="true">
                    <div className="plex-art-window">
                      <div className="plex-art-frame">
                        <div
                          className={poster ? "plex-art poster-art" : "plex-art"}
                          style={near && src ? { backgroundImage: `url("${src}")` } : undefined}
                        />
                      </div>
                    </div>
                  </div>
                )}
                {!cinema && !plex && (
                  <div className="carousel-art-window">
                    <div
                      className={poster ? "carousel-art poster-art" : "carousel-art"}
                      style={near && src ? { backgroundImage: `url("${src}")` } : undefined}
                    />
                  </div>
                )}
                {!cinema && !plex && <div className="carousel-scrim" />}
                {copy && (
                  <HeroCopy
                    key={item.Id}
                    // A film's own copy has no eyebrow of its own; the feature says what it is,
                    // because the viewer is choosing between a film and a show.
                    face={{ item, eyebrow: (cinema || plex) && item.Type === "Movie" ? "Movie" : undefined }}
                    onTrailer={handleTrailer}
                    plain={plex}
                    pager={plex ? pager : undefined}
                  />
                )}
              </article>
            )
          })}
        </div>
      </div>
      {!plex && (
        <div className="carousel-dots" aria-hidden="true" hidden={slides.length < 2}>
          {slides.map((item, slot) => (
            <span key={item.Id} className={slot === Math.min(index, last) ? "carousel-dot on" : "carousel-dot"} />
          ))}
        </div>
      )}
      <p className="carousel-status" aria-live="polite">
        {current.Name ? `${current.Name}, ${position} of ${slides.length}` : ""}
      </p>
    </section>
  )
}
