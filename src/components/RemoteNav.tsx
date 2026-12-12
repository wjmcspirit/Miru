import { App as NativeApp } from "@capacitor/app"
import { Capacitor } from "@capacitor/core"
import { useEffect, useLayoutEffect, useRef } from "react"
import { useLocation, useNavigate, useNavigationType } from "react-router-dom"
import { useLocalProxy } from "../lib/media"
import { warmAround } from "../lib/images"
import { backHeld, clearSeats, focusables, isBackKey, isTextField, landingControl, landOn, moveFocus, noteRoute, openAtTop, pageIsDrawing, railBack, railFocused, remoteKey, resetFocusState, restoreRemoteFocus, restoreSeat, takeBack, trackSeats } from "../lib/remote"
import { useSession } from "../session"

const ARROWS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"])
/**
 * How long a landing keeps looking for a page's own content once that page has stopped drawing, in
 * 60ms looks: about two and a half seconds, which is enough for a row that arrives a frame or two
 * after the read it belongs to. A page that is still drawing has no count against it at all - see
 * `land` - so a read that runs long is waited for however long it takes. It stops the moment the
 * content is drawn, so the wait is only ever paid by a page that is slow - and never by a page that
 * has content already.
 */
const LAND_LOOKS = 40
/**
 * The control the landing has parked the remote on while its page had nothing of its own to offer:
 * the navigation rail, as a rule.
 *
 * It outlives one run of the landing's effect deliberately. A screen can mount twice - React mounts
 * a screen twice in development - or run the same pass again, and the second run used to read the
 * rail the first one had parked on as a focus the page had placed itself: it gave up, and a library
 * opened cold was left on the navigation with its cards or its guide drawn underneath. A control
 * the landing parked on is the landing's own until it takes the page's content or the viewer
 * presses anything, and both of those forget the hold.
 */
let held: HTMLElement | null = null

function stepSelect(select: HTMLSelectElement, delta: number) {
  const next = select.selectedIndex + delta
  if (next < 0 || next >= select.options.length) return
  select.selectedIndex = next
  select.dispatchEvent(new Event("change", { bubbles: true }))
}

function stepNumber(input: HTMLInputElement, delta: number) {
  const step = Number(input.step) > 0 ? Number(input.step) : 1
  const min = input.min === "" ? Number.NEGATIVE_INFINITY : Number(input.min)
  const max = input.max === "" ? Number.POSITIVE_INFINITY : Number(input.max)
  const value = Number(input.value)
  const base = Number.isFinite(value) ? value : 0
  const next = Math.min(max, Math.max(min, base + delta * step))
  if (next === base) return
  input.value = String(next)
  input.dispatchEvent(new Event("change", { bubbles: true }))
}

export function RemoteNav() {
  const navigate = useNavigate()
  const location = useLocation()
  const navigationType = useNavigationType()
  const { userId } = useSession()
  const route = location.pathname + location.search

  // Where the viewer was is remembered per route, so the memory has to be told which route is on
  // screen before anything can be remembered about it. It is told in the layout pass, beside the
  // placement below, because that placement is where a seat is filed: a route that had not been
  // noted yet would file the screen being left under the screen being opened.
  useLayoutEffect(() => {
    noteRoute(route)
  }, [route])

  // One listener for the life of the app: the remote's Enter reaches the page as a click on
  // the focused control, which is the last moment the origin still exists.
  useEffect(() => trackSeats(), [])

  // A different profile has no browsing history in this one's rows. The first profile is not a
  // change: clearing on mount would drop the seat the landing filed a moment earlier, and the
  // rail then has nothing on this page to come back to.
  const firstProfile = useRef(true)
  useEffect(() => {
    if (firstProfile.current) {
      firstProfile.current = false
      return
    }
    clearSeats()
  }, [userId])

  /**
   * Where a screen opens: at its own top, with the remote where the viewer left it only when Back
   * is what brought them here.
   *
   * The column below the rail is one element for the life of the app - Shell draws it once and only
   * the screen inside it changes - so a destination would otherwise inherit the offset of the
   * screen it was opened from. That one fault was the whole of it, and it showed on every kind of
   * page: a season opened from a show's seasons row began part way down its own banner, and a cast
   * member opened from a row near the bottom of a page began part way down their portrait and
   * biography. It is answered here, once, rather than on either page.
   *
   * Both halves are in the layout pass, before the browser paints: the offset being left is never
   * seen, and neither is the place a Back is about to put back. The restoration used to run after
   * the paint, so a Back painted the top of the screen first (and the row the seat's item was
   * revealed from) and then jumped to the place the viewer left - three offsets in three frames,
   * measured on a television.
   */
  useLayoutEffect(() => {
    openAtTop()
    resetFocusState()
    if (useLocalProxy()) return
    document.documentElement.classList.add("remote")
    let cancelled = false
    let attempts = 0
    let timer = 0
    /** A press of the viewer's own: the page is no longer the one choosing where focus goes. */
    const takenOver = () => {
      held = null
      window.clearTimeout(timer)
    }
    /**
     * The landing a page gets when there is nothing to return to, or when the item the
     * viewer left is genuinely gone: the first control of the page's own content, never the
     * navigation rail, and never the body. Prefer a non-text control so entering a page
     * never opens the TV keyboard; the viewer can still move onto a field to type.
     *
     * A page whose own content is still on its way - a title page while the server answers,
     * and an episode row while its season is read - has nothing of its own to offer at that
     * moment, and the rail used to win the landing there: the viewer opened a season and the
     * remote sat on the navigation above the row they came for. The navigation still holds
     * the remote while the page is empty, so a press is never lost, but the landing keeps
     * looking and moves to the page's own content the moment it is drawn - which is what
     * puts the remote on the episode row rather than on the rail. Looking ends the instant
     * the viewer presses anything themselves: the landing must never pull focus away from
     * someone who has already started.
     */
    const land = () => {
      if (cancelled) return
      const current = document.activeElement
      // Stop if the viewer or the page already moved focus somewhere of its own. A control the
      // landing itself parked on is neither, including when an earlier run of this landing is what
      // parked there: the hold above is the whole reason a cold load gets off the rail.
      if (current instanceof HTMLElement && current !== document.body && current !== held) return
      // The hold is where the landing last left the remote. If the remote is not there any more -
      // the screen that held it was replaced - the rail is taken up again rather than the column
      // left with nothing, because a press that lands on the body is a press the app never sees.
      if (held && held !== current) held = null
      const items = focusables()
      const content = landingControl(items)
      if (content) {
        held = null
        landOn(content)
        return
      }
      // Nothing of the page's own is drawn yet: the rail holds the remote in the meantime,
      // and the looking below is what takes it to the page the moment the page arrives.
      if (!held && items[0]) {
        held = items[0]
        landOn(items[0])
      }
      // A page still reading something of its own can draw the row the viewer came for at any
      // moment, and a library read on a slow network outlasts any count of looks: while it says it
      // is drawing, the count starts again. Once it has finished, a short while longer covers a row
      // that arrives a frame after it - and an empty page that never draws is given up on rather
      // than looked at for the life of the app.
      if (pageIsDrawing()) attempts = 0
      if (attempts < LAND_LOOKS) {
        attempts += 1
        timer = window.setTimeout(land, 60)
      }
    }
    window.addEventListener("keydown", takenOver, true)
    // Back is a real history step and the screen it lands on is the one the viewer left, so
    // its record is honoured even when the page has put focus somewhere of its own - offsets
    // and all. A plain visit only borrows the record's control, once the page has drawn it and
    // only if the viewer can see it; the column keeps the top this pass has just given it.
    // The action is read from the render that changed the path, so this still runs exactly
    // when it always did - a new screen, never a query typed into the one already open.
    const cancel = restoreSeat(route, navigationType === "POP", land)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      window.removeEventListener("keydown", takenOver, true)
      cancel()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname])

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    const handle = NativeApp.addListener("backButton", () => {
      // An open overlay owns Back first. Android never hands the remote's Back key to the
      // page as a keydown, so for a toolbar menu this event is the only place the press
      // can be seen at all - without this it closed nothing and trapped the viewer.
      if (takeBack()) return
      // An overlay that only listens for keydown (the trailer sheet, media info) closes
      // itself there instead of leaving the page.
      if (backHeld()) return
      // The navigation drawer is not a history level: Back closes it and puts the remote back
      // on the page, the same as Right does. Without this, Back left the screen entirely.
      if (railFocused()) {
        railBack()
        return
      }
      const player = document.querySelector(".player")
      if (player) {
        player.dispatchEvent(new KeyboardEvent("keydown", { key: "Back", bubbles: true }))
        return
      }
      if (location.pathname === "/" || location.pathname === "/connect") {
        void NativeApp.exitApp()
        return
      }
      navigate(-1)
    })
    return () => {
      void handle.then((listener) => listener.remove())
    }
  }, [location.pathname, navigate])

  /**
   * The television's screensaver takes the picture and gives it back: Android's WebView drops the
   * control the page had focused when it loses and regains focus (Chromium bug 41379383), and the
   * remote then has nowhere to move from - every press does nothing, so the app looks frozen, until
   * it is restarted. Land the remote on the screen's own control the moment the app is back, the
   * same landing a screen gets when it opens.
   *
   * The page is still the size it was while the screensaver was up for a frame or two, and a
   * television measures its controls again as the window comes back, so the look is repeated for a
   * moment instead of being given up on before the screen has drawn.
   */
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    let timer = 0
    let looks = 0
    // Capacitor repeats the last app state to a listener that has just been added, so only a
    // state that really was away and has come back counts: a launch is not a return.
    let away = false
    const look = () => {
      if (restoreRemoteFocus()) return
      looks += 1
      if (looks < 20) timer = window.setTimeout(look, 120)
    }
    const restore = () => {
      window.clearTimeout(timer)
      looks = 0
      timer = window.setTimeout(look, 80)
    }
    const onVisible = () => {
      if (!document.hidden) restore()
    }
    document.addEventListener("visibilitychange", onVisible)
    const handle = NativeApp.addListener("appStateChange", ({ isActive }) => {
      if (!isActive) {
        away = true
        return
      }
      if (!away) return
      away = false
      restore()
    })
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener("visibilitychange", onVisible)
      void handle.then((listener) => listener.remove())
    }
  }, [])

  useEffect(() => {
    if (Capacitor.isNativePlatform()) return
    function onPointer(event: PointerEvent) {
      if (event.pointerType !== "mouse") return
      document.documentElement.classList.remove("remote")
    }
    window.addEventListener("pointermove", onPointer)
    return () => window.removeEventListener("pointermove", onPointer)
  }, [])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (location.pathname.startsWith("/play/")) return
      const key = remoteKey(event)
      const target = event.target instanceof HTMLElement ? event.target : null
      const field = target?.closest("input, textarea, select")
      // Settings holds no text fields, and Back there always means "up one level": even
      // while a toggle holds focus it belongs to the page, not to the control, and
      // blurring the control first would cost the viewer a second press.
      const settingsBack = isBackKey(event) && location.pathname.startsWith("/settings")
      if (field instanceof HTMLElement && !settingsBack) {
        if (isBackKey(event)) {
          event.preventDefault()
          field.blur()
          return
        }
        if (key === "Enter" && field instanceof HTMLInputElement && field.type === "checkbox") {
          event.preventDefault()
          field.click()
          return
        }
        if (key === "Enter" && field instanceof HTMLSelectElement) {
          event.preventDefault()
          return
        }
        if (!ARROWS.has(key)) return
        if (isTextField(field) && (key === "ArrowLeft" || key === "ArrowRight")) return
        if (field instanceof HTMLSelectElement && (key === "ArrowLeft" || key === "ArrowRight")) {
          event.preventDefault()
          stepSelect(field, key === "ArrowRight" ? 1 : -1)
          return
        }
        if (field instanceof HTMLInputElement && field.type === "number" && (key === "ArrowLeft" || key === "ArrowRight")) {
          event.preventDefault()
          stepNumber(field, key === "ArrowRight" ? 1 : -1)
          return
        }
        event.preventDefault()
        moveFocus(key)
        return
      }
      document.documentElement.classList.add("remote")
      if (isBackKey(event)) {
        // Escape is the Back key for a keyboard, and an open overlay answers it here too,
        // whichever path the press arrived on.
        if (takeBack()) {
          event.preventDefault()
          return
        }
        if (backHeld()) return
        // The drawer closes on Back and returns the remote to the page before the screen does.
        if (railFocused()) {
          event.preventDefault()
          railBack()
          return
        }
        if (location.pathname === "/" || location.pathname === "/connect") return
        event.preventDefault()
        navigate(-1)
        return
      }
      if (!ARROWS.has(key)) return
      event.preventDefault()
      moveFocus(key)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [location.pathname, navigate])

  // The picture under the ring starts with the press, not with the browser's own lazy margin. A
  // card's artwork is `loading="lazy"`, and a television on a slow link can show the placeholder
  // filling in under the ring because the request began only once the card was near the screen;
  // `warmAround` asks for it - and for the two beside it once the ring stops - so a step along a
  // row lands on a picture that is already on its way.
  useEffect(() => {
    function onFocus(event: FocusEvent) {
      const target = event.target
      if (target instanceof HTMLElement) warmAround(target)
    }
    document.addEventListener("focusin", onFocus, true)
    return () => document.removeEventListener("focusin", onFocus, true)
  }, [])

  return null
}
