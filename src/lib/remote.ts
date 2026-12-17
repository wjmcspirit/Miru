const FOCUSABLE = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])"

const DPAD: Record<number, string> = {
  19: "ArrowUp",
  20: "ArrowDown",
  21: "ArrowLeft",
  22: "ArrowRight",
  23: "Enter",
  66: "Enter",
}

export function remoteKey(event: { key: string; keyCode?: number }) {
  if (event.key && event.key !== "Unidentified") return event.key
  return DPAD[event.keyCode ?? -1] || event.key
}

let backHolds = 0

export function holdBack() {
  backHolds += 1
  return () => {
    backHolds = Math.max(0, backHolds - 1)
  }
}

export function backHeld() {
  return backHolds > 0
}

export function isBackKey(event: { key: string; keyCode?: number }) {
  const key = remoteKey(event)
  return key === "Escape" || key === "BrowserBack" || key === "GoBack" || key === "Back" || event.keyCode === 4 || event.keyCode === 461 || event.keyCode === 10009
}

/**
 * Overlays that own the Back key while they are open.
 *
 * Android never hands the remote's Back key to the page as a keydown: Capacitor's App
 * plugin takes the press in the activity and fires the `backButton` event instead. An
 * overlay that only listened for Escape could therefore never be closed with the remote,
 * which is how a View/Sort/Filter menu used to trap the viewer - the television's Home
 * button was the only way out. Overlays register how they close here, and the Back
 * handlers offer the press to them before the page acts on it.
 */
type BackOwner = () => boolean

const backOwners: BackOwner[] = []
/** When a Back press was already answered on the keydown path. */
let backKeydownAt = Number.NEGATIVE_INFINITY
const BACK_ECHO_MS = 250

/** Register an overlay that answers Back while it is open. Returns the release. */
export function ownBack(owner: BackOwner) {
  backOwners.push(owner)
  return () => {
    const index = backOwners.indexOf(owner)
    if (index >= 0) backOwners.splice(index, 1)
  }
}

/**
 * The open overlay on top answers a Back press. `false` means no overlay wanted it, so
 * the page's own Back behaviour runs.
 */
export function takeBack() {
  // Some remotes also deliver the press to the page as an Escape keydown. Once that has
  // been answered the native event for the same press must not act again: it would close
  // the menu and then leave the page on a single press.
  if (performance.now() - backKeydownAt < BACK_ECHO_MS) return true
  for (let index = backOwners.length - 1; index >= 0; index -= 1) {
    if (backOwners[index]()) return true
  }
  return false
}

/** The keydown path answered a Back press: browser Escape, or a keyboard on the TV. */
export function noteBackKeydown() {
  backKeydownAt = performance.now()
}

/**
 * Controls that answer Left/Right themselves while they hold focus.
 *
 * A settings row has nothing beside it to visit: the control sits at the end of a row
 * whose other side is its own label, so moving focus sideways would walk off the row.
 * The value is what the press should move instead, which is how a slider behaves. A
 * control registers here, and `moveFocus` offers it the press before it looks for a
 * neighbour; `false` means "no step left", so the press is free to move on and the
 * viewer is never stuck at the end of a control.
 */
type ArrowAdjuster = (key: "ArrowLeft" | "ArrowRight") => boolean

const arrowAdjusters = new WeakMap<HTMLElement, ArrowAdjuster>()

/** Register a control that consumes Left/Right while it or anything inside it is focused. */
export function ownArrows(node: HTMLElement, adjust: ArrowAdjuster) {
  arrowAdjusters.set(node, adjust)
  return () => {
    arrowAdjusters.delete(node)
  }
}

/** The nearest registered control around whatever is focused, if it wants the press. */
function arrowAdjuster() {
  // A compact settings row is one line of controls - a shape, a size, the move buttons and a
  // switch - and the sideways press there belongs to walking that line. A switch keeps its own
  // Left/Right shortcut only where it sits alone on its row, as every other settings row does;
  // sharing a line, it turned its own row off instead of handing the remote back.
  const line = document.activeElement?.closest?.(".row-item")
  if (line && line.querySelectorAll(FOCUSABLE).length > 1) return null
  let node = document.activeElement instanceof HTMLElement ? document.activeElement : null
  while (node) {
    const adjust = arrowAdjusters.get(node)
    if (adjust) return adjust
    node = node.parentElement
  }
  return null
}

function visible(node: HTMLElement) {
  if (node.closest("[inert]")) return false
  const rect = node.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== "hidden"
}

export function focusables() {
  return [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible)
}

const TEXT_FIELDS = new Set(["text", "password", "search", "url", "email", "tel"])

/** Whether a control is a field the television's own keyboard would open for. */
export function isTextField(node: HTMLElement) {
  if (node instanceof HTMLTextAreaElement) return true
  if (!(node instanceof HTMLInputElement)) return false
  return TEXT_FIELDS.has((node.type || "text").toLowerCase())
}

/**
 * Is the page still drawing something of its own?
 *
 * A title's page is read in pieces - the show, its seasons, a season's episodes - and the rows
 * that arrive first are the ones drawn below the row the viewer came for. While a loading block
 * is on the page, the row the viewer came for may still be to come, so neither the landing nor a
 * borrowed seat rests the remote on a row of cards yet. See `landingControl`.
 */
export function pageIsDrawing() {
  return Boolean(document.querySelector(".main .status"))
}

/**
 * The control a page is entered on when the viewer has nothing to come back to.
 *
 * The page's own content, in the order a viewer reads it: the hero's primary action first - the Play
 * a library or a show opens on - then the page's browse surface, which is the row of cards the viewer
 * came for, and only then the hero's remaining controls. That order is what keeps a page browsing a
 * season off its season selector: the episode row is the browse surface, so the remote lands on the
 * episodes and the selector - the row of season tabs the page draws above them - is one press away.
 * It is also what keeps the season selector out of the page's memory: the seat a page files on the
 * way out is whatever the viewer was on, so a page entered on a tab filed a tab - a control linking to
 * another season - and returning to it put the focus ring back on the first season's tab however late
 * the season being browsed was.
 *
 * Only a control that is on the screen the page opens on is answered with, and while the page is
 * still drawing its own content nothing but the hero's primary action is. A title's own page is read
 * in pieces - the show, its seasons, a season's episodes - and the rows that arrive first are the ones
 * drawn below the row the viewer came for: the cast and the titles under it. Landing on one of those
 * rested the remote on a control the page was about to push off the bottom of the screen, and the page
 * was parked at that row rather than at its own head. The looking continues instead, and the page's
 * own row is taken the moment it is drawn.
 *
 * A page with none of those - settings, a form, a list of text - keeps the first control it offers,
 * and a text field is never chosen: entering a page must not open the television's keyboard. The
 * navigation rail is never chosen either, because a press of Down from the rail is how the viewer
 * enters a page, and the page has to be able to answer it with something of its own.
 */
export function landingControl(nodes: HTMLElement[]): HTMLElement | null {
  const controls = nodes.filter((node) => !node.closest(".topnav") && !isTextField(node))
  const shown = controls.filter(onScreen)
  const primary = shown.find((node) => node.closest(".hero .btn-primary, .detail-hero .btn-primary"))
  if (primary) return primary
  // The page is still reading something of its own: the row the viewer came for may be to come,
  // so no row of cards is the landing yet. The navigation holds the remote in the meantime.
  if (pageIsDrawing()) return null
  return (
    shown.find((node) => node.closest(".episode, .card")) ||
    shown.find((node) => node.closest(".hero, .detail-hero")) ||
    // A guide lands in its listings, not on the hero's Watch action and not on its time controls:
    // the hero follows whatever the viewer is on, and landing on Watch would open a channel on the
    // first press of OK.
    shown.find((node) => node.closest(".live-guide-cell, .live-guide-channel")) ||
    shown.find((node) => !node.closest(".live-hero")) ||
    shown[0] ||
    null
  )
}

interface FocusItem {
  node: HTMLElement
  rect: DOMRect
  cx: number
  cy: number
}

/**
 * One visibility/geometry pass per keypress; all helpers reuse these rects.
 *
 * `scope` measures the controls inside one band and nothing else. A sideways press is answered from
 * the band the viewer is in - the engine looks beside the control they are on, and a row with
 * nothing beside it answers with nothing - so the rest of the page is work that press never uses.
 * It is the press a viewer makes most, and on a page holding a hundred posters it is the difference
 * between measuring the row and measuring the whole library.
 */
function focusSnapshot(scope?: HTMLElement): FocusItem[] {
  const root: ParentNode = scope || document
  const items: FocusItem[] = []
  for (const node of root.querySelectorAll<HTMLElement>(FOCUSABLE)) {
    if (node.closest("[inert]")) continue
    const rect = node.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    if (getComputedStyle(node).visibility === "hidden") continue
    items.push({ node, rect, cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2 })
  }
  return items
}

function place(node: HTMLElement) {
  if (node.closest(".topnav")) return "rail"
  return "main"
}

let focusedMark: HTMLElement | null = null

function markFocus(node: HTMLElement) {
  if (focusedMark !== node) {
    document.querySelectorAll(".dpad-focus").forEach((el) => {
      if (el !== node) el.classList.remove("dpad-focus")
    })
    focusedMark = node
  }
  node.classList.add("dpad-focus")
}

/**
 * Land the remote on the control the page itself chose, without moving the page column.
 *
 * This is the landing: the page choosing where the viewer starts on a screen they have not
 * touched yet. The column is the viewer's, so the screen keeps the top its own navigation gave it
 * and only the rows are scrolled to show the control the remote rests on. A title's own page is
 * read in pieces, and the row the landing rests on while it is still being read is not the row the
 * viewer came for: moving the column for it left the season page parked part way down - the banner
 * above the episode row already scrolled off, the stills clipped by the top of the column - and the
 * page's own content arriving above it never put it back. See `openAtTop`, which is where a
 * screen's top comes from.
 *
 * A page putting the remote back on a control of its own - after a filter, a toggle, a list that
 * re-rendered - is `placeFocus`, which does bring that control into view: there the viewer is
 * already somewhere on the page, and the page is keeping them there. The landing is the one
 * placement that happens before the viewer has chosen anything.
 */
export function landOn(node: HTMLElement) {
  // A page that hands focus to a control of its own is the page deciding where the viewer
  // is; a restoration still waiting for that route is no longer what they asked for.
  stopRestore()
  focusNode(node, false)
}

/**
 * Put the remote back on a control after the page lost the one it had.
 *
 * Android's WebView drops the focused element when it loses and regains focus (Chromium bug
 * 41379383): the television's screensaver takes the picture, and coming back leaves
 * document.activeElement on the body, or on a control that is no longer one. Every D-pad press
 * then has nowhere to move from, so the remote looks dead - the page still draws, but nothing
 * answers - until the app is restarted. The page answers with the landing a newly opened screen
 * gets, once, when it is on screen again.
 *
 * The player and an open overlay are left alone: they answer the remote's keys themselves, and a
 * press there is not a press on the page behind them.
 *
 * Returns true when there is nothing more to do - the remote already rests on a control, or the
 * screen owns its own keys - and false while the page has no control to land on yet, so the
 * caller can look again as the screen finishes laying out at the size the window came back with.
 */
export function restoreRemoteFocus(): boolean {
  if (document.querySelector(".player, .tool-pop, .trailer-pop, .description-pop")) return true
  const items = focusables()
  const current = document.activeElement
  if (current instanceof HTMLElement && items.includes(current)) return true
  const content = landingControl(items)
  if (!content) return false
  landOn(content)
  return true
}

/** Put the remote on a control, bringing it into view where the viewer already is. */
export function placeFocus(node: HTMLElement) {
  stopRestore()
  focusNode(node)
}

/**
 * Dismiss the full-description overlay without leaving the remote on the preview that opened it.
 *
 * The preview is still a control the viewer can reach, but closing the overlay is not asking to
 * rest on it again: the next control below in the page's own reading order takes the highlight,
 * without moving the column the viewer was already reading.
 */
export function leaveDescriptionOverlay(preview: HTMLElement) {
  stopRestore()
  preview.classList.remove("dpad-focus")
  if (focusedMark === preview) focusedMark = null
  preview.blur()
  if (returnMain === preview) returnMain = null
  const items = focusSnapshot().filter((item) => place(item.node) === "main")
  const current = items.find((item) => item.node === preview) || null
  let target: HTMLElement | null = null
  if (current) {
    const next = nearest(current, items, "ArrowDown")
    if (next && next.node !== preview) target = next.node
  }
  if (!target) {
    const pool = items.filter((item) => item.node !== preview && !item.node.classList.contains("synopsis-control"))
    target = contentAnchor(pool)
  }
  if (!target) return
  focusNode(target, false)
}

/**
 * Open a screen at its own top.
 *
 * The page column is one element for the life of the app - `Shell` draws it once and only the
 * screen inside it changes - so a destination would otherwise inherit the offset of the screen it
 * was opened from, and the same fault showed itself on every kind of page: the season opened from a
 * show's seasons row began part way down its own banner, with the show's logo and the top of the
 * season poster above the top of the column and the stills clipped by it, and a cast member opened
 * from a row near the bottom of a page began part way down their portrait and biography. It is put
 * back here, in the layout pass of the screen that opens and before the browser paints it, so the
 * offset of the screen being left is neither seen nor inherited. It is also what keeps a page's own
 * drawing - a row arriving late, a heading that grows - from being read as a place to be.
 *
 * The document behind the column is reset with it: it is the other container a viewer can end up
 * scrolled in (a WebView that scrolled itself to a focused control, a page drawn past the screen by
 * a rule the app does not own), and a destination opens at its top there too.
 *
 * A Back is not this: the screen the viewer returns to is the one they left, and the offset they
 * left it at is theirs. The restoration runs in the same layout pass, after this, and wins.
 */
export function openAtTop(column: HTMLElement | null = mainColumn()) {
  if (column) {
    if (column.scrollTop !== 0) column.scrollTop = 0
    if (column.scrollLeft !== 0) column.scrollLeft = 0
  }
  if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0)
}

/**
 * The options of an open toolbar menu, and where in them the viewer was: a press that
 * arrives after that option disappears (a filter or the data behind it changed) lands on
 * the nearest option that is left instead of the page behind the menu.
 */
let menuSeat = -1

function menuOptions(pop: HTMLElement) {
  return [...pop.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible)
}

function focusNode(node: HTMLElement, column = true) {
  markFocus(node)
  if (place(node) === "main" && !node.closest(".tool-pop, .trailer-pop, .description-pop")) returnMain = node
  rememberSeat(node)
  node.focus({ preventScroll: true })
  if (node.closest(".topnav")) {
    const rail = node.closest(".nav-pill")
    if (rail instanceof HTMLElement) scrollInside(rail, node)
    return
  }
  // A toolbar dropdown is a scrollable trap: keep the focused option visible
  // without letting reveal() scroll the page behind the open menu.
  const pop = node.closest<HTMLElement>(".tool-pop")
  if (pop) {
    const seat = menuOptions(pop).indexOf(node)
    if (seat >= 0) menuSeat = seat
    scrollInside(pop, node)
    return
  }
  reveal(node, column)
}

let revealToken = 0

function reveal(node: HTMLElement, column = true) {
  if (node.closest(".tool-pop, .trailer-pop, .description-pop")) return
  const token = ++revealToken
  const run = () => {
    if (token !== revealToken || !node.isConnected) return
    placeReveal(node, column)
  }
  run()
  requestAnimationFrame(() => {
    run()
    requestAnimationFrame(run)
  })
}

/**
 * Bring a control into view: its own row sideways, and - unless the page's own placement is
 * what put the remote here - the column as well. See `placeFocus`.
 */
export function placeReveal(node: HTMLElement, column = true) {
  const scroller = node.closest(".scroller")
  if (scroller instanceof HTMLElement) scrollRow(scroller, node)
  // A dialog scrolls itself: its wall of artwork, or its own sheet, is the box the remote brings a
  // control into view inside - and the page under the scrim is not moved at all, so closing the
  // dialog leaves the viewer where they were.
  const dialog = node.closest(".match-scrim")
  if (dialog instanceof HTMLElement) {
    const box = node.closest<HTMLElement>(".art-grid") || node.closest<HTMLElement>(".match-dialog")
    if (box) scrollInside(box, node)
    return
  }
  const main = node.closest(".main")
  if (!(main instanceof HTMLElement) || !column) return
  // The floating top navigation stands over the top of the column, so the part of the column a
  // control can be seen in begins under it.
  const view = () => {
    const box = main.getBoundingClientRect()
    const inset = navInset(box.top)
    return { top: box.top + inset, bottom: box.bottom, height: box.height - inset }
  }
  const hero = node.closest(".hero, .detail-hero")
  // A settings row is one question: its name, its hint and its control belong on screen together.
  // The control alone is not enough context on a long page, so a row that is not wholly visible is
  // parked near the top; a row already in view is left where it is and moving along it does not
  // scroll the page at all.
  const settingsRow = node.closest<HTMLElement>(".settings-row")
  if (settingsRow) {
    const rect = settingsRow.getBoundingClientRect()
    const box = view()
    if (rect.top < box.top + 8 || rect.bottom > box.bottom - 16) park(main, settingsRow, 16)
    return
  }
  // A row is brought into view as a whole - its heading, its strip and whatever it carries
  // with it - rather than just the control that took focus.
  //
  // The episodes of a season are the one block that is not parked at the top of the column. It
  // stands under the page's banner, and the banner is what says which series, which season and
  // which episode the row is showing; parking the block - which is what every other row does -
  // pushed the banner off the screen the moment the remote entered the row, and the page the
  // viewer was browsing stopped saying what they were browsing. The focused control is brought
  // into view by the least the page can move instead: a banner and a row that already fit on
  // the screen do not scroll at all, and a page that does not fit keeps as much of the banner
  // as it can.
  const episodes = node.closest<HTMLElement>(".episode-block")
  if (episodes) {
    placeWithin(main, node)
    return
  }
  // The guide reads as one block: its hours are pinned above the listings, and everything inside
  // its box - the listings and the recordings under them - scrolls with that box rather than with
  // the page. A focused control is brought into view inside the box, both ways. The recordings are
  // already centred in their own strip by `scrollRow` above. `scrollInside` cannot do the vertical
  // job here: it returns after a sideways move, and a guide that is wide as well as tall would
  // leave a card that is below the fold exactly where it was. On a narrow layout the box does not
  // scroll down at all - the page does - so the page is what brings the control into view.
  const guideBox = node.closest<HTMLElement>(".live-guide-scroll")
  if (guideBox) {
    if (guideBox.scrollHeight > guideBox.clientHeight + 8) {
      const frame = guideBox.getBoundingClientRect()
      const rect = node.getBoundingClientRect()
      if (rect.top < frame.top + 8 || rect.bottom > frame.bottom - 8) {
        const top = guideBox.scrollTop + (rect.top - frame.top - (frame.height - rect.height) / 2) / scrollScale(guideBox)
        guideBox.scrollTo({ top: Math.max(0, top), behavior: "auto" })
      }
    } else {
      placeWithin(main, node)
    }
    scrollInside(guideBox, node)
    return
  }
  const row = node.closest<HTMLElement>(".row, .season-block")
  if (hero && !row) {
    const rect = node.getBoundingClientRect()
    const box = view()
    if (rect.top >= box.top + 8 && rect.bottom <= box.bottom - 16 && main.scrollTop < 24) return
    main.scrollTop = 0
    const shown = node.getBoundingClientRect()
    const nextBox = view()
    if (shown.bottom > nextBox.bottom - 16) main.scrollTop += shown.bottom - nextBox.bottom + 24
    return
  }
  if (row) {
    // Full-bleed screens put the rail over the scroll column. Keep the row below the
    // rail's bottom edge so its heading and posters never slide underneath the tabs.
    // Home's menu is away by the time a row is parked, so the row sits a clean margin under the top edge.
    if (menuHides()) parkClear(main, row, 30)
    else park(main, row, menuStays() ? 30 : 8)
    return
  }
  // A library's toolbar (View, Sort, Filter) is the first stop under the feature: park it just
  // under the menu with the posters below it, as every row is.
  const toolbar = node.closest<HTMLElement>(".library-icons")
  if (toolbar && menuStays()) {
    park(main, toolbar, 30)
    return
  }
  const band = containerOf(node)
  if (band && kind(band) === "grid") {
    if (menuStays()) {
      park(main, node, 30)
      return
    }
    // On a television the menu has slid away by the time a grid is scrolled, so the row parks a
    // clean margin below the top edge; the row gap is wider than that margin (see styles), which
    // keeps the previous row's titles and years wholly off screen.
    if (document.documentElement.classList.contains("television")) parkClear(main, node, 40)
    else park(main, node, 16)
    return
  }
  const rect = node.getBoundingClientRect()
  const box = view()
  if (rect.top >= box.top + 12 && rect.bottom <= box.bottom - 20) return
  const slot = box.top + Math.min(96, box.height * 0.2)
  main.scrollTop += rect.top - slot
}

/**
 * Bring a control into view by the least the page can move.
 *
 * Used for a control inside a block that has to keep what is above it on screen - the episodes of
 * a season, under the page's banner. A control that is already wholly inside the column is left
 * alone, which is the whole point: a page whose banner and row fit on the screen does not move
 * under the viewer at all while the remote walks the row. Otherwise the page moves just far
 * enough - and no further - to put the control inside the column, clamped to the page's own ends.
 *
 * The distances here are rect measurements and the offset moved is a layout measurement, so the
 * two are converted before they are added, for the same reason `park` converts them: the
 * television build scales the whole app with a root zoom, and mixing the two overshoots by the
 * zoom factor at every press.
 */
function placeWithin(main: HTMLElement, node: HTMLElement, pad = 16) {
  const scale = scrollScale(main)
  const box = main.getBoundingClientRect()
  const rect = node.getBoundingClientRect()
  const top = (rect.top - box.top) / scale
  const bottom = (rect.bottom - box.top) / scale
  const height = main.clientHeight
  if (top >= pad && bottom <= height - pad) return
  const move = top < pad ? top - pad : bottom - (height - pad)
  const max = main.scrollHeight - height
  glide(main, Math.max(0, Math.min(max, main.scrollTop + move)))
}

/**
 * How far the floating top navigation reaches down over a column whose top edge is at `top`, in
 * screen pixels. It is measured from the pills themselves rather than the header's scrim, which is
 * taller and only shades the artwork.
 */
/** A television page whose feature is drawn keeps the menu on screen, so rows park under it. */
function menuStays() {
  return document.documentElement.classList.contains("television") && Boolean(document.querySelector(".hero.plex")) && !menuHides()
}

/** A television's Home puts the menu away once the page is in its rows, so they park at the top. */
function menuHides() {
  return document.documentElement.classList.contains("television") && Boolean(document.querySelector(".home .hero.plex"))
}

function navInset(top: number) {
  let bottom = 0
  for (const node of document.querySelectorAll<HTMLElement>(".topnav .nav-pill, .topnav .utility-pill, .topnav .rail-brand")) {
    const rect = node.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) bottom = Math.max(bottom, rect.bottom)
  }
  return Math.max(0, bottom + 8 - top)
}

/**
 * Park a block at the top of the page column.
 *
 * The distance here is a rect measurement and the offset it moves is a layout measurement, so
 * the two are converted before they are added: on the television build the app is scaled with a
 * root zoom, and adding them directly over-scrolls the page by the zoom factor every time the
 * remote moves along a row - which is the whole page lurching under the viewer.
 */
/**
 * Move the page column to a scroll position. On a television the move glides rather than jumps, so a
 * press of the remote reads as the page sliding to its new place; elsewhere it is immediate.
 */
function glide(main: HTMLElement, top: number) {
  if (document.documentElement.classList.contains("television")) main.scrollTo({ top, behavior: "smooth" })
  else main.scrollTop = top
}

function parkClear(main: HTMLElement, target: HTMLElement, pad: number) {
  const mainTop = main.getBoundingClientRect().top
  const scale = scrollScale(main)
  const delta = (target.getBoundingClientRect().top - mainTop) / scale - pad
  if (Math.abs(delta) < 3) return
  const max = main.scrollHeight - main.clientHeight
  // The first rows sit just under the page title: parking one of them would leave half of the
  // title's second line clipped at the top edge, so a page this near its top returns to the top.
  const wanted = main.scrollTop + delta
  glide(main, wanted < 160 ? 0 : Math.max(0, Math.min(max, wanted)))
}

function park(main: HTMLElement, target: HTMLElement, pad: number) {
  const mainTop = main.getBoundingClientRect().top
  const scale = scrollScale(main)
  // The floating top navigation stands over the top of the column: a row is parked under it, so
  // its heading and posters never slide beneath the pills.
  const top = pad + navInset(mainTop) / scale
  const delta = (target.getBoundingClientRect().top - mainTop) / scale - top
  if (Math.abs(delta) < 3) return
  const max = main.scrollHeight - main.clientHeight
  glide(main, Math.max(0, Math.min(max, main.scrollTop + delta)))
}

/**
 * Screen pixels per layout pixel for a control the app's root zoom has scaled.
 *
 * The television build draws its layout on a 1700-wide canvas and scales the whole thing to the
 * screen, so a rect is measured in screen pixels while `scrollLeft`, `scrollTop`, `clientWidth`
 * and `offsetWidth` are all in layout pixels. Adding a rect distance to a scroll offset, or
 * subtracting a rect width from a client width, overshoots by the zoom factor - and an overshoot
 * in a row is a card that is still not on screen, and in a menu an option that has been pushed
 * out of its own box.
 */
function scrollScale(node: HTMLElement) {
  const box = node.getBoundingClientRect()
  if (node.offsetWidth <= 0 || box.width <= 0) return 1
  return box.width / node.offsetWidth
}

/**
 * Bring a control inside a sideways row into view, by the row's own offset rather than by
 * `scrollIntoView`: the row is the only thing that may move, and how far it moves is the
 * viewer's own sideways press rather than the browser's idea of the whole page.
 *
 * Every number here is a layout measurement - `offsetLeft`, `offsetWidth`, `clientWidth`,
 * `scrollWidth`, `scrollLeft` - so the row is moved in the units it is measured in and the
 * television build's root zoom cannot change the answer. The distance is read from the row's own
 * layout rather than from where the row happens to be scrolled, so the reveal running again a
 * frame later computes the same place and the row cannot creep. The control is centred, and
 * clamped to the row's own ends, so the first still needs no scrolling and the last cannot run
 * past the row.
 */
function scrollRow(scroller: HTMLElement, node: HTMLElement) {
  const middle = (scroller.clientWidth - node.offsetWidth) / 2
  const most = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
  const next = Math.max(0, Math.min(most, node.offsetLeft - middle))
  if (Math.abs(scroller.scrollLeft - next) > 1) scroller.scrollLeft = next
}

function scrollInside(scroller: HTMLElement, node: HTMLElement) {
  const box = scroller.getBoundingClientRect()
  // The same correction the rows need: a rect is measured in screen pixels while a scroll
  // offset is in layout pixels, and mixing the two pushes the focused option out of its own box.
  const scale = scrollScale(scroller)
  const rect = node.getBoundingClientRect()
  if (scroller.scrollWidth > scroller.clientWidth + 8) {
    if (rect.left >= box.left + 8 * scale && rect.right <= box.right - 8 * scale) return
    const left = scroller.scrollLeft + (rect.left - box.left - (box.width - rect.width) / 2) / scale
    scroller.scrollTo({ left: Math.max(0, left), behavior: "auto" })
    return
  }
  if (rect.top >= box.top + 4 * scale && rect.bottom <= box.bottom - 4 * scale) return
  const top = scroller.scrollTop + (rect.top - box.top - (box.height - rect.height) / 2) / scale
  scroller.scrollTo({ top: Math.max(0, top), behavior: "auto" })
}

function nearest(current: FocusItem, items: FocusItem[], key: "ArrowUp" | "ArrowDown") {
  const reach = Math.max(220, current.rect.width * 0.8)
  let best: FocusItem | null = null
  let bestScore = Number.POSITIVE_INFINITY
  for (const item of items) {
    if (item === current) continue
    const dx = item.cx - current.cx
    const dy = item.cy - current.cy
    if (key === "ArrowDown" && dy < 8) continue
    if (key === "ArrowUp" && dy > -8) continue
    // A control beside this one (the heart next to "View collection") is Left/Right, never Up/Down.
    if (overlapsY(current.rect, item.rect)) continue
    if (Math.abs(dx) > Math.max(reach, Math.abs(dy) * 2.2)) continue
    const score = Math.abs(dy) + Math.abs(dx) * 1.25
    if (score < bestScore) {
      best = item
      bestScore = score
    }
  }
  return best
}

function overlapsY(a: DOMRect, b: DOMRect) {
  return Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 8
}

function rowNeighbor(current: FocusItem, items: FocusItem[], key: "ArrowLeft" | "ArrowRight") {
  const rect = current.rect
  let best: FocusItem | null = null
  let bestDx = Number.POSITIVE_INFINITY
  let bestDy = Number.POSITIVE_INFINITY
  for (const item of items) {
    if (item === current) continue
    const other = item.rect
    if (!overlapsY(rect, other)) continue
    const dx = item.cx - current.cx
    if (key === "ArrowLeft" && dx > -8) continue
    if (key === "ArrowRight" && dx < 8) continue
    const distance = Math.abs(dx)
    const dy = Math.abs(item.cy - current.cy)
    if (distance < bestDx - 1 || (Math.abs(distance - bestDx) <= 1 && dy < bestDy)) {
      best = item
      bestDx = distance
      bestDy = dy
    }
  }
  return best
}

function stepList(current: FocusItem, items: FocusItem[], key: "ArrowUp" | "ArrowDown") {
  const index = items.indexOf(current)
  if (index < 0) return key === "ArrowDown" ? items[0] || null : items[items.length - 1] || null
  return items[index + (key === "ArrowDown" ? 1 : -1)] || null
}

const BAND =
  ".scroller, .grid, .card-board, .episodes, .library-icons, .letter-row, .filter-row, .actions, .synopsis-control, .meta-links, .settings-head, .settings-menu, .settings-tabs, .settings-row, .row-item, .choice, .seconds, .search-picks, .search-hits, .search-browse, .search-voice-row, .key-row, .person-filmography, .live-guide-table, .art-tabs, .art-grid, .manage-grid, .manage-toolbar, .manage-filters, .manage-rows, .manage-job-buttons"

function containerOf(node: HTMLElement) {
  return node.closest<HTMLElement>(BAND)
}

function kind(band: HTMLElement): "strip" | "grid" | "list" {
  if (
    band.classList.contains("grid") ||
    band.classList.contains("card-board") ||
    band.classList.contains("episodes") ||
    // Search results and the library strip are wrapping rows of cards, so they navigate
    // as a grid: sideways along a row, and a whole row at a time up and down.
    band.classList.contains("search-picks") ||
    band.classList.contains("search-hits") ||
    // The Live TV guide is a table of channels by time. It is walked as a grid - sideways along
    // one channel's listings, and a row at a time up and down - and, being a band, it is also
    // what a press of Down from the rail lands on. Without that the press had no band between the
    // rail and the Channels grid under the guide, so it skipped the whole guide.
    band.classList.contains("live-guide-table") ||
    band.classList.contains("search-browse") ||
    // The artwork picker is a wall of posters or backdrops: sideways along a row, a row at a time
    // up and down. The Metadata screen's grid is read the same way: cards and the actions under
    // them are one wrapping surface, not a stack of unrelated rows.
    band.classList.contains("art-grid") ||
    band.classList.contains("manage-grid") ||
    // The Metadata filters wrap onto more than one line at narrow widths; they are one band,
    // entered at their beginning, so Down from a filter reaches the titles instead of skipping
    // them for whichever action happens to sit nearest.
    band.classList.contains("manage-filters")
  ) {
    return "grid"
  }
  if (
    band.classList.contains("search-voice-row") ||
    // One row of keys is walked sideways like any other strip, not as a wrapping grid.
    band.classList.contains("key-row") ||
    band.classList.contains("scroller") ||
    band.classList.contains("actions") ||
    // The hero's description is a control of its own above the actions: Up from the action row
    // reaches it, and Down comes back to the row. It is a one-control line, not a grid.
    band.classList.contains("synopsis-control") ||
    band.classList.contains("filter-row") ||
    band.classList.contains("library-icons") ||
    band.classList.contains("letter-row") ||
    band.classList.contains("meta-links") ||
    band.classList.contains("settings-row") ||
    // A compact settings row - one Home row's shape, move buttons and switch, or one top-bar
    // destination's - is the same kind of line as a settings row, and so is the tab bar over them:
    // Left and Right walk the line, Up and Down leave it for the line above or below.
    band.classList.contains("row-item") ||
    band.classList.contains("settings-tabs") ||
    band.classList.contains("settings-head") ||
    band.classList.contains("choice") ||
    band.classList.contains("seconds") ||
    // The picker's Posters/Backdrops tabs, and the buttons under the wall: one line each, walked
    // sideways, with Up and Down leaving for the wall or landing on it.
    band.classList.contains("art-tabs") ||
    // The Metadata toolbar is one line above the filters. Registering it keeps Down on a
    // deliberate path: View -> filters -> first title. The action cluster sits at the right of a
    // row, so a geometric answer used to land on Clear match, one unconfirmed press away from
    // changing the library.
    band.classList.contains("manage-toolbar") ||
    band.classList.contains("manage-job-buttons")
  ) {
    return "strip"
  }
  // The Metadata list's rows are one list band: Down walks title to title, through every action
  // in a row first, and Up comes back the other way.
  return "list"
}

function ordered(items: FocusItem[]) {
  return [...items].sort((a, b) => {
    if (Math.abs(a.rect.top - b.rect.top) > Math.max(20, a.rect.height * 0.45)) return a.rect.top - b.rect.top
    return a.rect.left - b.rect.left
  })
}

function bandsOf(items: FocusItem[]) {
  const bands: HTMLElement[] = []
  for (const item of items) {
    const band = containerOf(item.node)
    if (!band || bands.includes(band)) continue
    bands.push(band)
  }
  return bands.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
}

let lane = 0

function rememberLane(node: FocusItem, items: FocusItem[]) {
  const index = ordered(items).indexOf(node)
  if (index >= 0) lane = index
}

/**
 * The rows a wrapping grid is laid out in, top to bottom, each in its own visual order.
 *
 * A grid's own geometry is its rows: items sharing a top line are one row, and the order inside
 * a row is left to right. Grouping them is what lets a vertical press into a grid be answered by
 * a row rather than by whichever card happens to share a coordinate.
 */
function gridRows(items: FocusItem[]) {
  const rows: FocusItem[][] = []
  for (const item of [...items].sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left)) {
    const row = rows[rows.length - 1]
    const slack = Math.max(12, item.rect.height * 0.4)
    if (row && Math.abs(item.rect.top - row[0].rect.top) <= slack) row.push(item)
    else rows.push([item])
  }
  return rows
}

/** The rows of a grid the viewer can see, in the order the grid lays them out. */
function shownRows(rows: FocusItem[][]) {
  const box = (mainColumn() || document.documentElement).getBoundingClientRect()
  return rows.filter((row) => row[row.length - 1].rect.bottom > box.top + 8 && row[0].rect.top < box.bottom - 8)
}

/**
 * A band whose controls are walked with Up and Down as well as sideways.
 *
 * A hero's actions and the Favorites filter row are short, horizontal rows that are *also* the
 * page's vertical focus order: Down from any of the hero's buttons goes to the button after it,
 * and Down from the last filter goes into the grid. The page marks such a band with
 * `data-nav-flow="stack"`; every other band keeps the app's ordinary behaviour, where a vertical
 * press leaves it for the band above or below.
 */
function stacked(band: HTMLElement) {
  return band.getAttribute("data-nav-flow") === "stack"
}

/**
 * The control on a line that sits closest to the column the viewer came from.
 *
 * Settings lines are made of unlike controls - a switch, one or two groups of choices, a stepper,
 * the move buttons - and no two rows hold the same number of them, so the column is the position
 * the viewer expects to keep: an ordinal in the row would land on a different question whenever the
 * row above had more buttons. A grid read upwards answers the same way.
 */
function nearestColumn(items: FocusItem[], from: FocusItem) {
  let best = items[0]
  let bestDx = Number.POSITIVE_INFINITY
  for (const item of items) {
    const dx = Math.abs(item.cx - from.cx)
    if (dx < bestDx) {
      best = item
      bestDx = dx
    }
  }
  return best
}

/** The first control in visual order that the page column is actually showing. */
function firstShown(items: FocusItem[]): FocusItem | null {
  const box = (mainColumn() || document.documentElement).getBoundingClientRect()
  return (
    items.find((item) => item.rect.right > box.left + 8 && item.rect.left < box.right - 8) ||
    items[0] ||
    null
  )
}

function landing(band: HTMLElement, items: FocusItem[], from: FocusItem, dir: number) {
  const list = ordered(items)
  if (list.length === 0) return null
  // A segmented choice is entered on the choice in force. It is a strip, so Down from it still
  // leaves for the grid under it; only the arrival from above reads the pressed pill. This is
  // answered before the hero's usual first-card shortcut, or the press would pass the pills.
  if (dir > 0 && band.getAttribute("data-nav-enter") === "active") {
    return list.find((item) => item.node.getAttribute("aria-pressed") === "true") || list[0]
  }
  // The first row under the hero is entered at the first card the viewer can see. Keeping the
  // column a previous row was left in (the `lane` below) put the remote part way along the shelf
  // the viewer had just pressed Down to reach.
  if (dir > 0 && from.node.closest(".hero .actions, .detail-hero .actions")) return firstShown(list)
  if (kind(band) === "list") return dir < 0 ? list[list.length - 1] : list[0]
  // A stack is entered at the end it is walked from: Down arrives on its first control, Up on its
  // last, so a press never lands in the middle of a row it has not visited yet.
  if (stacked(band)) return dir < 0 ? list[list.length - 1] : list[0]
  if (kind(band) === "strip") {
    // A settings line keeps the column the press came from; the tab bar is entered on the section
    // in force instead.
    if (band.classList.contains("settings-tabs")) {
      // The tab bar is one row of sections: Up from the page arrives on the tab in force - the
      // section the viewer is reading - rather than on whichever tab the control they left happens
      // to sit above.
      return list.find((item) => item.node.getAttribute("aria-selected") === "true") || list[0]
    }
    if (band.classList.contains("settings-row") || band.classList.contains("row-item")) return nearestColumn(list, from)
    // The library's View/Sort/Filter toolbar is a utility line, not a column of cards: leaving it
    // Down enters the content at its first poster, just as a grid is entered at its first card.
    // Keeping the toolbar's column here sent Down from Filter to the row's third poster.
    if (from.node.closest(".library-icons")) return list[0]
    return list[Math.min(lane, list.length - 1)]
  }
  /* A grid is read from its own beginning. A press of Down from a band above it - a heading, the
     library toolbar, the top of a page - lands on the first item of the first row the viewer can
     see, which is where the grid starts. Answering with the item nearest the control they left
     instead put the remote at the right-hand end of the first row: the library's toolbar sits at
     the right of the header, so the card nearest it is the last one, and a viewer pressing Down
     for the first title landed on the one furthest from it. A press of Up into a grid comes back
     to the row at the bottom of the screen, at the column the viewer is in. */
  const rows = gridRows(list)
  const shown = shownRows(rows)
  if (dir < 0) return nearestColumn(shown[shown.length - 1] || rows[rows.length - 1], from)
  return (shown[0] || rows[0])[0]
}

/**
 * Where Down enters the page when the remote is on the navigation rail.
 *
 * The rail sits above the page, so a press of Down from it is the viewer asking for the page's
 * own content - and the answer is the band they were last in, which is the row they were browsing
 * or the head they landed on, and failing that the first band of the page that is on screen.
 *
 * Measuring the straight-line distance from the rail to every control instead answers with
 * whichever band happens to sit nearest the top of the screen. On a page scrolled down its own
 * length that is a band below the one the viewer came from - on a season page the cast, with the
 * episode row left above them, unvisited - and a row scrolled sideways could even answer with a
 * still that is off the left edge, which drags the row back to its beginning under the viewer.
 */
function enterRow(from: FocusItem, items: FocusItem[]) {
  // Live TV: the way in from the menu is the hero's Watch Live, then Down is the guide.
  const watch = items.find((item) => item.node.classList.contains("live-guide-watch") && onScreen(item.node))
  if (watch) return watch
  const bands = bandsOf(items)
  if (bands.length === 0) return null
  const box = (mainColumn() || document.documentElement).getBoundingClientRect()
  const shown = bands.filter((band) => band.getBoundingClientRect().bottom > box.top + 8)
  const remembered = alive(returnMain) ? bands.find((band) => band.contains(returnMain)) : undefined
  const chosen = remembered || shown[0] || bands[bands.length - 1]
  // The copy's description is a stop inside the feature, never the way into the page: entering
  // from the rail lands on the feature's own action row, not on the text above it.
  const band =
    chosen.classList.contains("synopsis-control") && chosen.closest(".hero")
      ? bands.find((candidate) => candidate.classList.contains("actions") && candidate.closest(".hero")) || chosen
      : chosen
  const inside = items.filter((item) => band.contains(item.node))
  const pool = inside.length > 0 ? inside : items
  const within = pool.filter((item) => item.rect.right > box.left + 4 && item.rect.left < box.right - 4)
  const list = within.length > 0 ? within : pool
  // A wrapping grid is entered at its own beginning - the first row on screen - keeping the column
  // the press came from. Measuring the whole grid instead answered with whichever row happened to
  // line up with the control the press came from, which on the Live TV guide was a listing several
  // channels down: the guide was entered part way through, past its first rows.
  if (kind(band) === "grid") {
    const rows = gridRows(ordered(list))
    return nearestColumn(shownRows(rows)[0] || rows[0] || list, from)
  }
  // Down into a hero always lands on its primary button (Play / View collection); the circle
  // buttons beside it are one press to the right, however near they sit under the menu tab.
  if (band.closest(".hero")) {
    const first = ordered(list)[0]
    if (first) return first
  }
  return nearestColumn(list, from)
}

function alive(node: HTMLElement | null): node is HTMLElement {
  return !!node && node.isConnected && visible(node)
}

let returnSide: HTMLElement | null = null
let returnMain: HTMLElement | null = null
// The last listing the remote was on in the guide. The guide's panel stands above its grid rather
// than inside it, so Down from the panel's Watch action has no listing of its own to land in: the
// viewer returns to the card they were reading, not to the timeline's NOW control.

// ---------------------------------------------------------------------------
// Returning to where the viewer was
//
// Back is a real history step (RemoteNav calls navigate(-1)), so the screen the viewer
// lands on is the one they left. What a route cannot carry is the control that was focused
// there and how far the page was scrolled: both live in the DOM, and both are gone by the
// time the router has swapped the view. This module keeps that context as plain data - a
// stable key for the control, the identity of the row or grid that held it, and the scroll
// offsets of the page - so a press of Back puts the viewer back on the exact item, in the
// exact row, at the exact offset, instead of on Home or on whichever item a page happened
// to render first.
// ---------------------------------------------------------------------------

/** The lists a control can live in. A control's identity is only unique inside one. */
const SECTIONS =
  ".row, .season-block, .episode-block, .search-group, .grid, .card-board, .episodes, .manage-grid, .manage-toolbar, .manage-filters, .manage-rows, .library-icons, .letter-row, .filter-row, .settings-menu"

/** Bands that scroll on their own, so where they were scrolled is part of the seat. */
const LANES = ".scroller, .grid, .card-board, .episodes, .library-icons, .letter-row, .settings-menu"

/**
 * Where the viewer was on one route. Plain data only: nothing here points at a DOM node,
 * so a record can neither go stale nor hold a screen alive.
 */
interface NavSeat {
  /** Stable identity of the control. */
  key: string
  /** Identity of the row, grid or strip that held it. */
  band: string
  /** Ordinal among controls in that band that share the same key. */
  seat: number
  /** Whether the control was on the feature, whose slide can turn while the rail holds the remote. */
  hero: boolean
  /** Offset of the scrolling column when the viewer left. */
  top: number
  /** Offset of every sideways band, by band identity. */
  lanes: [string, number, number][]
}

const seats = new Map<string, NavSeat>()
/** Enough for every route a session visits, and then some. */
const SEAT_MAX = 60
/** How long a Back keeps looking for its item before it settles for the row. */
const SEAT_WAIT_MS = 6000
/** How long a plain visit borrows a remembered item before the page lands itself. */
const SEAT_SOON_MS = 1500
/** How long a row is given to produce the item before its first card is used instead. */
const SEAT_GRACE_MS = 1200
/** Longer while a page is still paging: a library grid pulls the next page in as it scrolls. */
const SEAT_GRACE_MORE_MS = 3200

/** The route on screen, so a departure can be filed against it. */
let seatRoute = ""
/** The live restoration, while it is waiting for a page to render its item. */
let cancelRestore: (() => void) | null = null

/**
 * The route on screen, as the router sees it. Told before anything can be remembered about
 * it, and any restoration still waiting for the route being left is dropped: its answer can
 * no longer be about the screen in front of the viewer.
 */
export function noteRoute(route: string) {
  if (route === seatRoute) return
  seatRoute = route
  stopRestore()
}

/** Drop every record: a different profile starts with no browsing history of its own. */
export function clearSeats() {
  seats.clear()
}

function stopRestore() {
  const cancel = cancelRestore
  cancelRestore = null
  if (cancel) cancel()
}

/**
 * Start remembering where the viewer was.
 *
 * One listener on the capture phase is enough: the remote's Enter reaches the page as a
 * click on the focused control, so which control is being activated - and where the page
 * and its rows are scrolled at that moment - is known before the router swaps the screen.
 */
export function trackSeats() {
  function onActivate(event: Event) {
    const from = event.target instanceof Element ? event.target : null
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    rememberSeat(from?.closest<HTMLElement>(FOCUSABLE) || focused)
  }
  window.addEventListener("click", onActivate, true)
  return () => window.removeEventListener("click", onActivate, true)
}

function rememberSeat(node: HTMLElement | null) {
  if (!node || !seatRoute) return
  // The rail is navigation rather than a place in a page, and an option in an open menu is
  // not a place in a page either: neither is what Back should return to.
  if (node.closest(".topnav, .tool-pop, .trailer-pop, .description-pop")) return
  const seat = captureSeat(node)
  if (!seat) return
  seats.delete(seatRoute)
  seats.set(seatRoute, seat)
  while (seats.size > SEAT_MAX) {
    const oldest = seats.keys().next().value
    if (!oldest) break
    seats.delete(oldest)
  }
}

function classesOf(node: HTMLElement) {
  return node.className.split(/\s+/).filter(Boolean).sort().join(".")
}

function sectionOf(node: HTMLElement) {
  return node.closest<HTMLElement>(SECTIONS)
}

/** The heading a list names itself with, if it has one. */
function ownHeading(band: HTMLElement) {
  for (const child of band.children) {
    if (!(child instanceof HTMLElement)) continue
    if (child.tagName === "H2") return child.textContent || ""
    if (!child.classList.contains("row-head")) continue
    for (const inner of child.children) {
      if (inner instanceof HTMLElement && inner.tagName === "H2") return inner.textContent || ""
    }
  }
  return ""
}

/**
 * The identity of a row, grid or strip.
 *
 * A heading is the best name a list can give: "Continue watching" is the same row whether
 * it is the first row or the fifth, and whether a row above it happens to be shown today. A
 * band without a heading falls back to its own classes, counted among the same kind of band
 * beside it, which is stable for the rows that have no title to go by - a cast carousel, the
 * library grid, the settings list.
 */
function bandKey(band: HTMLElement | null): string {
  if (!band) return ""
  const named = band.getAttribute("data-nav-row")
  if (named) return named
  const title = ownHeading(band).replace(/\s+/g, " ").trim()
  if (title) return `t:${title}`
  // A band that wraps rather than heads - one group of search results, one season's episode
  // list - is named by the group around it, which is the heading the viewer sees above it.
  const group = band.parentElement
  const groupTitle = group instanceof HTMLElement ? ownHeading(group).replace(/\s+/g, " ").trim() : ""
  if (groupTitle) return `t:${groupTitle}`
  const name = classesOf(band)
  let seat = 0
  const parent = band.parentElement
  if (parent) {
    for (const child of parent.children) {
      if (child === band) break
      if (child instanceof HTMLElement && classesOf(child) === name) seat += 1
    }
  }
  return `s:${name}#${seat}`
}

/**
 * The identity of a control: what the app said it is, otherwise where it points, otherwise
 * its own label. An item's href carries the item's id, so the same title opened from two
 * rows - or a person who appears twice in one cast list - is still recognised on the way
 * back, and a card that was focused is told apart from the hero link that goes to the same
 * title by the row it was in.
 */
function controlKey(node: HTMLElement): string {
  const named = node.getAttribute("data-nav-key")
  if (named) return `n:${named}`
  const href = node.closest<HTMLAnchorElement>("a[href]")?.getAttribute("href")
  if (href) return `h:${href}`
  const label = (node.getAttribute("aria-label") || node.textContent || "").replace(/\s+/g, " ").trim()
  return `c:${node.tagName.toLowerCase()}:${label.slice(0, 96)}`
}

/** Where a control sits among the controls beside it that share its key. */
function controlSeat(node: HTMLElement, key: string, band: HTMLElement | null) {
  const scope: ParentNode = band || document.body
  const peers = [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((peer) => controlKey(peer) === key)
  if (peers.length < 2) return 0
  const index = peers.indexOf(node)
  return index < 0 ? 0 : index
}

function mainColumn() {
  return document.querySelector<HTMLElement>(".main")
}

/** Every band that is scrolled away from its own beginning, by band identity. */
function laneOffsets(): [string, number, number][] {
  const root: ParentNode = mainColumn() || document.body
  const found: [string, number, number][] = []
  for (const lane of root.querySelectorAll<HTMLElement>(LANES)) {
    if (lane.scrollWidth <= lane.clientWidth + 4 && lane.scrollHeight <= lane.clientHeight + 4) continue
    const key = bandKey(sectionOf(lane) || lane)
    if (!key || found.some((entry) => entry[0] === key)) continue
    found.push([key, lane.scrollLeft, lane.scrollTop])
    if (found.length >= 40) break
  }
  return found
}

/** Everything needed to put the viewer back on one control, as plain data. */
export function captureSeat(node: HTMLElement): NavSeat | null {
  if (!node.isConnected) return null
  const key = controlKey(node)
  if (!key) return null
  const band = sectionOf(node)
  const main = mainColumn()
  return {
    key,
    band: bandKey(band),
    seat: controlSeat(node, key, band),
    hero: Boolean(node.closest(".hero")),
    top: main ? main.scrollTop : window.scrollY || 0,
    lanes: laneOffsets(),
  }
}

function bandFor(key: string): HTMLElement | null {
  if (!key) return null
  for (const band of document.querySelectorAll<HTMLElement>(SECTIONS)) {
    if (bandKey(band) === key) return band
  }
  return null
}

function laneFor(band: string): HTMLElement | null {
  const root: ParentNode = mainColumn() || document.body
  for (const lane of root.querySelectorAll<HTMLElement>(LANES)) {
    if (bandKey(sectionOf(lane) || lane) === band) return lane
  }
  return null
}

function firstControl(band: HTMLElement): HTMLElement | null {
  return [...band.querySelectorAll<HTMLElement>(FOCUSABLE)].find((node) => visible(node) && !node.closest(".topnav")) || null
}

/**
 * The control a seat names, if it is on screen.
 *
 * A control that has moved to another row is still the control the viewer asked for - but
 * only once the row they left has gone entirely. While that row is still there, the item
 * has left it, and the row's own first card is the closer answer.
 */
function seatTarget(seat: NavSeat): HTMLElement | null {
  const matching = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (node) => !node.closest(".topnav") && visible(node) && controlKey(node) === seat.key,
  )
  if (matching.length === 0) return null
  if (!seat.band) return matching[seat.seat] || matching[0]
  const inside = matching.filter((node) => bandKey(sectionOf(node)) === seat.band)
  if (inside.length > 0) return inside[seat.seat] || inside[0]
  return bandFor(seat.band) ? null : matching[seat.seat] || matching[0]
}

/**
 * Can the column hold the place this seat names?
 *
 * A page that pages in as it scrolls asks for its next page by being scrolled, so it is written to
 * whether it is tall enough or not. Every other page can only be scrolled as far as the content it
 * has drawn, and a place past that is clamped to the end of it and painted there.
 */
function holdsSeat(main: HTMLElement, seat: NavSeat) {
  return Boolean(main.querySelector(".more-sentinel")) || main.scrollHeight - main.clientHeight + 1 >= seat.top
}

/**
 * Put the place the viewer left back: the column, and every row that was scrolled.
 *
 * A place the page cannot hold yet is not written at all. The browser clamps an offset past the
 * end of the page to its end, and the clamped place is painted like any other: a Back to a season
 * whose place was 955 settled at 192, then 569, then 955 in three paints, because the page draws
 * its head, then its frame, then its episodes, and the offset went in against each of them. The
 * page's own content arrives in pieces, so the place goes in the moment the page is tall enough to
 * hold it - which is the next look, a few milliseconds later.
 */
function applySeat(seat: NavSeat) {
  const main = mainColumn()
  if (main) {
    if (holdsSeat(main, seat) && Math.abs(main.scrollTop - seat.top) > 1) main.scrollTop = seat.top
  } else {
    window.scrollTo(0, seat.top)
  }
  for (const [band, left, top] of seat.lanes) {
    const lane = laneFor(band)
    if (!lane) continue
    if (Math.abs(lane.scrollLeft - left) > 1) lane.scrollLeft = left
    if (Math.abs(lane.scrollTop - top) > 1) lane.scrollTop = top
  }
}

/** Is the control inside the window the viewer is looking through? */
function onScreen(node: HTMLElement) {
  const box = (node.closest<HTMLElement>(".main") || document.documentElement).getBoundingClientRect()
  const rect = node.getBoundingClientRect()
  return rect.bottom > box.top + 4 && rect.top < box.bottom - 8 && rect.right > box.left + 4 && rect.left < box.right - 4
}

/**
 * Put the scroll back where it was, and keep it there while the focus that follows settles.
 *
 * Revealing a focused card centres it and pins its row to the top of the column, which is
 * not where the viewer left the page. The remembered offset wins, unless it would leave the
 * item off screen - then the item's own reveal is the better answer. The reveal waits until the
 * column is actually holding the remembered place: while the page is still drawing, a reveal
 * would pin the row to the top of the column - a place the viewer was never at - and that place
 * would be painted before the page arrived.
 */
function nudge(seat: NavSeat, node: HTMLElement) {
  const settle = () => {
    if (!node.isConnected) return
    applySeat(seat)
    const main = mainColumn()
    if (!main || !holdsSeat(main, seat)) return
    if (!onScreen(node)) placeReveal(node)
  }
  settle()
  window.requestAnimationFrame(() => {
    settle()
    window.requestAnimationFrame(settle)
  })
}

/**
 * Put focus back on the seat recorded for `route`, waiting for the page to render it.
 *
 * `insist` is a press of Back: then the item the viewer left is what the press asked for, it
 * wins even over a page that has put focus somewhere of its own, and the offsets the viewer
 * left - the column and every row - go back with it, because the screen they are returning to
 * is the one they left. A plain visit only borrows the seat's control, and only once the page
 * has drawn it: the screen keeps the top its own navigation gave it, so a season opened again
 * from a show's seasons row begins at its own head rather than at the offset it was left at,
 * and the rows are not put back where they were either. `onGiveUp` runs when nothing of the
 * origin can be recovered at all - the caller's own landing, which is the only generic fallback
 * in this path.
 */
export function restoreSeat(route: string, insist: boolean, onGiveUp: () => void): () => void {
  stopRestore()
  const seat = seats.get(route)
  if (!seat) {
    onGiveUp()
    return () => {}
  }
  let done = false
  let timer = 0
  let watcher: MutationObserver | null = null
  let rowSeen = 0
  const started = performance.now()
  const limit = insist ? SEAT_WAIT_MS : SEAT_SOON_MS

  const stop = () => {
    done = true
    window.clearTimeout(timer)
    watcher?.disconnect()
    watcher = null
  }

  const settle = (node: HTMLElement) => {
    stop()
    cancelRestore = null
    // The focus itself never moves the column: a Back's place is the offsets below, and a plain
    // visit keeps the top the screen opened at. The row the control is in is still brought to it.
    focusNode(node, false)
    // The remembered offsets are the viewer's place on the screen they left. A Back puts them
    // back and keeps them while the focus that follows settles; a plain visit does not move the
    // column at all, so the screen it opens stays at its own top.
    if (insist) nudge(seat, node)
  }

  const giveUp = () => {
    stop()
    cancelRestore = null
    onGiveUp()
  }

  const attempt = () => {
    if (done) return
    window.clearTimeout(timer)
    watcher?.disconnect()
    watcher = null
    // A page that has put focus somewhere of its own keeps it - unless this is a Back.
    const active = document.activeElement
    const claimed = active instanceof HTMLElement && active !== document.body && active !== document.documentElement
    if (claimed && !insist) {
      stop()
      return
    }
    // Nothing of the seat goes back while the page is still drawing its own content. An offset
    // put on a page whose head is all that has arrived is clamped by the browser to what that
    // short page can hold, and the clamped place is painted: a Back measured on a television
    // settled at 569 before it reached the 955 the viewer had left. The wait below is what picks
    // the seat up the moment the page has drawn, and the page's own landing answers for it if the
    // page never does.
    if (!pageIsDrawing()) {
      // The offsets go back first: a library grid that pages in as it scrolls then loads the
      // page the item was on while the search below is still running.
      if (insist) applySeat(seat)
      const exact = seatTarget(seat)
      // A plain visit borrows the seat's control only when the viewer can see it: the screen keeps
      // the top its own navigation gave it, so a control the remembered offset used to bring into
      // view is not one the viewer is looking at, and resting the remote on it would leave the
      // focus ring off the screen until they pressed something.
      if (exact && (insist || onScreen(exact))) {
        settle(exact)
        return
      }
      if (!insist) {
        // Nothing else of the seat is borrowed by a plain visit: the row's first card is not the
        // place the viewer left, and the page's own landing answers better.
        giveUp()
        return
      }
      const row = bandFor(seat.band)
      if (row) {
        if (!rowSeen) rowSeen = performance.now()
        const grace = document.querySelector(".more-sentinel") ? SEAT_GRACE_MORE_MS : SEAT_GRACE_MS
        const first = firstControl(row)
        if (first && performance.now() - rowSeen >= grace) {
          settle(first)
          return
        }
      }
    }
    if (performance.now() - started >= limit) {
      giveUp()
      return
    }
    timer = window.setTimeout(attempt, 60)
    if (typeof MutationObserver !== "undefined" && document.body) {
      watcher = new MutationObserver(() => {
        watcher?.disconnect()
        watcher = null
        attempt()
      })
      watcher.observe(document.body, { childList: true, subtree: true })
    }
  }

  cancelRestore = stop
  attempt()
  return stop
}

function cross(from: HTMLElement, to: HTMLElement) {
  if (place(from) === "rail" && place(to) === "main") {
    returnSide = from
    returnMain = to
  } else if (place(from) === "main" && place(to) === "rail") {
    returnMain = from
    returnSide = to
  }
  focusNode(to)
}

/** Is the remote inside the navigation rail? */
export function railFocused() {
  const active = document.activeElement
  return active instanceof HTMLElement && Boolean(active.closest(".topnav"))
}

/**
 * The live control on the feature's current slide: its first action, the Play it opens on.
 *
 * A feature turns under the rail - the beat moves it on, or a shelf reloads its deck - and the
 * control the viewer left goes with its slide. The incoming slide's own action is the same stop;
 * the copy's description is not a control the viewer chose, so it is never the answer. The
 * outgoing slide stays mounted for the length of the slide, so only a control that is on screen
 * counts: the one travelling out is not.
 */
function heroAction(): HTMLElement | null {
  const hero = document.querySelector<HTMLElement>(".hero")
  if (!hero) return null
  // The outgoing slide stays mounted for the length of the slide, and it is already marked
  // hidden: the active slide is the one to read, so the control travelling out is never it.
  const slide = hero.querySelector<HTMLElement>('.carousel-slide[aria-hidden="false"]') || hero
  const actions = slide.querySelector<HTMLElement>(".actions")
  return actions ? ordered(focusSnapshot(actions))[0]?.node || null : null
}

function scrolledDown() {
  return Array.from(document.querySelectorAll<HTMLElement>(".main")).some((el) => el.scrollTop > 40)
}

/**
 * The main control the rail should go back to.
 *
 * The node the rail was entered from is the first answer, but a hero turn or a reload can replace
 * it while the drawer is out. The seat kept when it was focused names the same control, and a
 * page that has lost it offers the first thing it is showing rather than the body.
 */
function mainFromRail(from?: FocusItem, items?: FocusItem[]): HTMLElement | null {
  // Down from the top menu always lands on the page's primary hero button (Play, View collection,
  // Watch Live), whatever was focused before: never a remembered spot, never the circle buttons.
  if (from?.node.closest(".topnav")) {
    // Home's menu can be called up over the rows with Back; Down goes back to the same card.
    if (menuHides() && scrolledDown() && alive(returnMain)) return returnMain
    const pool = items || focusSnapshot()
    const primary = pool.find(
      (item) => item.node.matches(".live-guide-watch, .hero .btn-primary, .detail-hero .btn-primary") && onScreen(item.node),
    )
    if (primary) return primary.node
  }
  // The node the rail was entered from is the first answer. A hero that turned keeps its
  // outgoing copy mounted for the length of the slide, so a control that is still connected may
  // be travelling off screen: only one on screen counts.
  const backFromHero = Boolean(returnMain?.closest(".hero"))
  if (alive(returnMain) && (!backFromHero || onScreen(returnMain))) return returnMain
  // The seat `focusNode` already files for the route is the node to come back to: it is not
  // taken when the rail gains focus, and it survives a hero turn or a row that reloads.
  const remembered = seatRoute ? seats.get(seatRoute) : null
  const exact = remembered ? seatTarget(remembered) : null
  // A feature that turned under the rail took the control the seat names with its slide. Its
  // live slide's first action is the same stop - the Play the viewer left - and the copy's
  // description, which is not a control they chose, is never the answer. A control still
  // mounted but travelling out with its slide is not on screen, so it does not count either.
  if ((backFromHero || remembered?.hero) && (!exact || !onScreen(exact))) {
    const live = heroAction()
    if (live) return live
  }
  if (exact) return exact
  const all = items || focusSnapshot()
  // With no place remembered yet, enter the page the way Right always has: its first band on
  // screen, at the column the press came from - the hero's Play rather than its description.
  if (from) {
    const entered = enterRow(from, all)
    if (entered) return entered.node
  }
  return contentAnchor(all)
}

/**
 * Back from a row of content: jump the focus straight up to the floating top navigation.
 *
 * On the browsing screens - Home, the libraries and Favorites - a Back press from a poster, a hero
 * action or any other control in the page's rows lands on the pill's current destination instead of
 * unwinding the history. The press after that is on the navigation itself, so it is the ordinary
 * Back: a step up the history, or leaving the app from Home. Returns false when there is nothing to
 * do (the focus is already in the navigation, or the screen is not a browsing screen), so the caller
 * falls through to its usual Back.
 */
export function backToNav(): boolean {
  const active = document.activeElement
  if (active instanceof HTMLElement && active.closest(".topnav")) return false
  const nav = document.querySelector<HTMLElement>(".topnav")
  if (!nav) return false
  const browsing = /^\/($|library\/|favorites|worth-watching)/.test(window.location.pathname)
  if (!browsing) return false
  if (active instanceof HTMLElement && active.closest(".tool-pop, .trailer-pop, .description-pop, .match-scrim")) return false
  // Home in its rows on a television: bring the menu back over the page without moving the page. The
  // bar is still off screen at this moment, so its tab is taken directly.
  if (menuHides() && scrolledDown()) {
    const current = nav.querySelector<HTMLElement>(".nav.active") || nav.querySelector<HTMLElement>(".nav-pill .nav")
    if (current) {
      nav.classList.remove("topnav-away")
      focusNode(current)
      return true
    }
  }
  const tabs = focusSnapshot(nav).map((item) => item.node).filter((node) => !node.classList.contains("rail-brand"))
  const tab = tabs.find((node) => node.classList.contains("nav") && node.classList.contains("active")) || tabs[0]
  if (!tab) return false
  // The menu belongs to the top of the page (on a television it slides away as the page scrolls), so
  // Back takes the page to its top as it brings the menu back, and nothing shows behind the menu.
  window.scrollTo({ top: 0 })
  document.querySelectorAll<HTMLElement>(".main").forEach((el) => { el.scrollTop = 0 })
  if (active instanceof HTMLElement && active !== document.body && place(active) === "main") cross(active, tab)
  else focusNode(tab)
  return true
}

/**
 * Back while the navigation holds the remote: the way back to the page. Kept for the one caller that
 * still wants the page itself (a screen reader's escape), never the remote's Back key.
 */
export function railBack(): boolean {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || !active.closest(".topnav")) return false
  const all = focusSnapshot()
  const from = all.find((item) => item.node === active) || null
  const target = mainFromRail(from || undefined, all)
  if (target) {
    cross(active, target)
    return true
  }
  active.blur()
  return true
}

/**
 * Where a press lands when nothing measurable is focused. Focus sits on <body>
 * whenever the control the viewer was using unmounts (a closing overlay, a hero
 * that swapped its copy, a row that rerendered), and a control can miss one
 * frame's snapshot while content reloads. Neither is a request to visit the top
 * navigation, so the answer is always a content target: the last content node
 * the viewer used, otherwise the first content item on screen, otherwise the
 * top of the page.
 */
function contentAnchor(items: FocusItem[]) {
  if (alive(returnMain)) return returnMain
  const main = items.filter((item) => place(item.node) === "main")
  const shown = main.find((item) => item.rect.bottom > 0 && item.rect.top < window.innerHeight && item.rect.right > 0 && item.rect.left < window.innerWidth)
  return (shown || main[0])?.node || null
}

/**
 * The band a sideways press is answered from, when it is one that can be answered from a band alone.
 *
 * A strip or a grid answers Left and Right from its own controls and nothing else: the neighbour is
 * found beside the control the viewer is on, and when there is none the press simply does nothing -
 * it never leaves the band. So that press is measured against the band it is made in, and the rest
 * of the page is not measured at all.
 *
 * Every other press is given the whole page: a vertical press needs the bands above and below, the
 * rail and a toolbar's open menu answer sideways presses from their own controls, and a control that
 * belongs to no band has to be able to reach the ones beside it anywhere.
 */
function sidewaysScope(key: string, active: HTMLElement | null) {
  if (key !== "ArrowLeft" && key !== "ArrowRight") return undefined
  // A control that is no longer in the page has no band on screen to be measured, which is also how
  // the press below treats one.
  if (!active || !active.isConnected) return undefined
  if (active.closest(".topnav, .tool-pop, .trailer-pop, .description-pop")) return undefined
  const band = containerOf(active)
  if (!band) return undefined
  const sort = kind(band)
  return sort === "strip" || sort === "grid" ? band : undefined
}

/**
 * The See all link above a shelf, when that shelf has one.
 *
 * The link is in the row's heading rather than in its strip, so the ordinary sideways search never
 * reaches it. It is still the row's own action, and the end of the shelf is the one place the
 * remote can step off the strip and onto it without putting a stop between the hero and the first
 * card.
 */
function rowSeeAll(node: HTMLElement): HTMLElement | null {
  const row = node.closest<HTMLElement>(".row")
  const link = row?.querySelector<HTMLElement>(".row-head .see-all")
  return link && visible(link) ? link : null
}

function rowScroller(node: HTMLElement): HTMLElement | null {
  return node.closest<HTMLElement>(".row")?.querySelector<HTMLElement>(".scroller") || null
}

function rowCards(node: HTMLElement): FocusItem[] {
  const scroller = rowScroller(node)
  return scroller ? ordered(focusSnapshot(scroller)) : []
}

/**
 * The hero action row above a library grid, when this card belongs to a library page.
 *
 * The grid is under the toolbar rather than under the hero, so the library's own hero cannot be
 * found by walking up from a poster. It is found by the page marker instead: `.library-page` is
 * the library's own page, and `.library-hero` alone is shared with Favorites. A carousel keeps its
 * outgoing copy mounted during a slide, so the active slide's actions are the row Up returns to.
 */
function libraryHeroAction(node: HTMLElement): HTMLElement | null {
  const page = node.closest<HTMLElement>(".library-page")
  const active = page?.querySelector<HTMLElement>(".carousel-slide[aria-hidden=\"false\"] .actions")
  const actions = active || page?.querySelector<HTMLElement>(".hero .actions, .detail-hero .actions")
  return actions ? ordered(focusSnapshot(actions))[0]?.node || null : null
}

/**
 * Whether this card is the first poster of a library page.
 *
 * The library's toolbar stands between the hero and the content, and the first card the viewer
 * meets under it is the page's first poster. Collections draws a "Recently added collections" row
 * above its grid, so its first poster is a row card; every other library draws the grid first.
 * Only the first card of the first band of cards is the first poster. A card in the grid below the
 * row, or in a second row, keeps the ordinary Up to the band above.
 */
function libraryFirstPoster(node: HTMLElement): boolean {
  const page = node.closest<HTMLElement>(".library-page")
  if (!page) return false
  const band = containerOf(node)
  if (!band) return false
  const bands = [...page.querySelectorAll<HTMLElement>(".row .scroller, .grid, .card-board")].filter(
    (candidate) => visible(candidate) && Boolean(candidate.querySelector(".card")),
  )
  if (bands.length === 0) return false
  bands.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
  if (bands[0] !== band) return false
  const first = ordered(focusSnapshot(band))[0]
  return first?.node === node
}

export function moveFocus(key: string) {
  // A press from the remote is the viewer taking over: a restoration still waiting for a
  // slow page is over, and this press moves from wherever focus is.
  stopRestore()
  // A slider or a choice gets the sideways press first: on a settings row the value is
  // what should move, not the focus.
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const adjust = arrowAdjuster()
    if (adjust && adjust(key)) return
  }
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  // An open dialog owns the remote. A press that arrives while focus is still on the page behind
  // the scrim lands inside the dialog instead, and every press after it is measured in the dialog
  // only: its tabs, its wall of artwork and the buttons under it, never the manage page's rows
  // showing through. Escape still closes it - that press is the overlay's own, not this engine's.
  const dialog = document.querySelector<HTMLElement>(".match-scrim, .update-pop")
  const scope = dialog || undefined
  if (dialog && (!active || !dialog.contains(active))) {
    const controls = focusSnapshot(dialog).map((item) => item.node)
    // The dialog's own close button is the first control in its markup and the last thing a viewer
    // pressing a direction wants: a tab or a picture is where a dialog opens for the remote.
    const first =
      controls.find((node) => node.getAttribute("role") === "tab" && node.getAttribute("aria-selected") === "true") ||
      controls.find((node) => node.getAttribute("role") === "tab") ||
      controls.find((node) => node.classList.contains("art-choice")) ||
      landingControl(controls)
    if (first) {
      focusNode(first)
      return
    }
  }
  const activeBand = active && (key === "ArrowUp" || key === "ArrowDown") ? containerOf(active) : null
  const verticalGrid = activeBand && kind(activeBand) === "grid" ? activeBand : null
  let items = focusSnapshot(sidewaysScope(key, active) || verticalGrid || scope)
  if (items.length === 0) return
  let current = active ? items.find((item) => item.node === active) || null : null
  // A vertical press inside a wrapping library grid only needs the cards in that grid. Measuring
  // every control on a long page for each D-pad step makes the TV remote feel hesitant. Expand to
  // the full page only at the grid edge, when the next press must leave it for another section.
  if (verticalGrid && current && (key === "ArrowUp" || key === "ArrowDown")) {
    const next = nearest(current, items, key)
    if (next) {
      focusNode(next.node)
      return
    }
    items = focusSnapshot(scope)
    current = items.find((item) => item.node === active) || null
  }
  if (!current) {
    // A control that is still connected and focusable is only missing from this
    // frame's snapshot: its focus is valid, so leave it where it is and let the
    // next press measure it again.
    if (active && active !== document.body && active !== document.documentElement && active.isConnected && !active.closest("[inert]")) return
    // An open toolbar menu owns focus: an option that went away leaves the press on the
    // nearest option that is left, never on the content behind the menu.
    const pop = document.querySelector<HTMLElement>(".tool-pop")
    if (pop) {
      const options = menuOptions(pop)
      const next = options[Math.min(Math.max(menuSeat, 0), options.length - 1)]
      if (next) {
        focusNode(next)
        return
      }
    }
    const anchor = contentAnchor(items)
    if (anchor) {
      focusNode(anchor)
      return
    }
    // A page with no content at all can still offer the navigation, but only on
    // a deliberate Up/Left/Right: Down never sends focus to the top navigation.
    const nav = items.find((item) => place(item.node) === "rail")
    if (nav && key !== "ArrowDown") focusNode(nav.node)
    return
  }
  // The See all link is the row's own action: Down returns to the shelf's first card, Left to the
  // last card the viewer can walk to, and Up leaves for the band above. Keeping it out of the
  // strip's vertical path is what leaves hero -> first card -> hero untouched.
  const seeAll = current.node.classList.contains("see-all") ? current.node : null
  if (seeAll) {
    const scroller = rowScroller(seeAll)
    if (scroller) {
      const cards = rowCards(seeAll)
      const first = cards[0]
      const last = cards[cards.length - 1]
      if (key === "ArrowDown" && first) {
        focusNode(first.node)
        return
      }
      if (key === "ArrowLeft" && last) {
        focusNode(last.node)
        return
      }
      if (key === "ArrowUp") {
        const all = focusSnapshot()
        const bands = bandsOf(all)
        const index = bands.indexOf(scroller)
        const above = index > 0 ? bands[index - 1] : null
        const next = above ? landing(above, all.filter((item) => above.contains(item.node)), current, -1) : null
        if (next) {
          focusNode(next.node)
          return
        }
      }
    }
  }
  // The end of a shelf is its See all: one press right from the last card, and back with Left.
  if (key === "ArrowRight" && current.node.closest(".row .scroller")) {
    const link = rowSeeAll(current.node)
    if (link) {
      const cards = rowCards(current.node)
      if (cards[cards.length - 1]?.node === current.node) {
        focusNode(link)
        return
      }
    }
  }
  const trap = current.node.closest(".tool-pop, .trailer-pop, .description-pop")
  if (trap instanceof HTMLElement) {
    const inside = items.filter((item) => trap.contains(item.node))
    let next: FocusItem | null = null
    if (trap.classList.contains("trailer-gallery")) {
      if (key === "ArrowLeft" || key === "ArrowRight") next = rowNeighbor(current, inside, key)
      else if (key === "ArrowUp" && current.node.classList.contains("trailer-card")) next = inside.find((item) => item.node.classList.contains("trailer-close")) || null
      else if (key === "ArrowDown" && current.node.classList.contains("trailer-close")) {
        next = inside.find((item) => item.node.getAttribute("aria-current") === "true" && item.node.classList.contains("trailer-card")) || inside.find((item) => item.node.classList.contains("trailer-card")) || null
      }
    } else {
      next = key === "ArrowUp" || key === "ArrowDown" ? stepList(current, inside, key) : key === "ArrowLeft" || key === "ArrowRight" ? rowNeighbor(current, inside, key) : null
    }
    if (next && next !== current) focusNode(next.node)
    return
  }
  const main = items.filter((item) => place(item.node) === "main")
  const rail = items.filter((item) => place(item.node) === "rail")
  const menu = current.node.closest(".topnav")
  if (menu instanceof HTMLElement) {
    // The navigation is a floating bar across the top: Left and Right walk its destinations - the
    // center pill, then Search, Settings and the profile in the utility pill - and Down is the way
    // into the page, back to the control the viewer came up from. Up has nowhere to go.
    // The logo is a mouse/Tab shortcut to Home, not a stop on the remote's row.
    const tabs = ordered(items.filter((item) => menu.contains(item.node) && !item.node.classList.contains("rail-brand")))
    if (current.node.classList.contains("rail-brand")) {
      if (key === "ArrowRight" && tabs[0]) focusNode(tabs[0].node)
      else if (key === "ArrowDown") {
        const target = mainFromRail(current, items)
        if (target) cross(current.node, target)
      }
      return
    }
    if (key === "ArrowLeft" || key === "ArrowRight") {
      const index = tabs.indexOf(current)
      const next = tabs[index + (key === "ArrowRight" ? 1 : -1)]
      if (index >= 0 && next) focusNode(next.node)
      return
    }
    if (key === "ArrowDown") {
      const target = mainFromRail(current, items)
      if (target) cross(current.node, target)
      return
    }
    return
  }
  const band = containerOf(current.node)
  const inside = band ? main.filter((item) => band.contains(item.node)) : []
  // The first poster is the first card of the first band of cards under the library's toolbar.
  // It may be a row - Collections puts "Recently added collections" above its grid - or the grid
  // itself. Up from it takes the direct route back to the hero, so the toolbar stays on the Down
  // path, where it is still one press from the hero. A card in a later band, such as the grid
  // below that row, is not the first poster: Up from it is the ordinary move to the row above.
  if (key === "ArrowUp" && current.node.closest(".library-icons")) {
    const heroAction = libraryHeroAction(current.node)
    if (heroAction) {
      focusNode(heroAction)
      return
    }
  }
  if (key === "ArrowUp" && libraryFirstPoster(current.node)) {
    const toolbar = main.find((item) => item.node.closest(".library-icons") && onScreen(item.node))
    if (toolbar) {
      focusNode(ordered(main.filter((item) => item.node.closest(".library-icons")))[0].node)
      return
    }
    const heroAction = libraryHeroAction(current.node)
    if (heroAction) {
      focusNode(heroAction)
      return
    }
  }
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const pool = band && kind(band) !== "list" ? inside : main
    const beside = rowNeighbor(current, pool, key)
    if (beside) {
      if (band && kind(band) === "strip") rememberLane(beside, inside)
      focusNode(beside.node)
      return
    }
    // The navigation is a bar above the page now, not a column beside it: a press at the left edge
    // of a row stays in the row. Up from the top of the page, or Back from a content row (see
    // `backToNav`), is the way to the navigation.
    return
  }
  if (key === "ArrowUp" || key === "ArrowDown") {
    const dir = key === "ArrowDown" ? 1 : -1
    if (!band) {
      if (key === "ArrowDown" && current.node.classList.contains("live-guide-watch")) {
        // Always the guide's left edge: the first channel's programme on now, never a centre cell.
        const cells = main.filter((item) => item.node.classList.contains("live-guide-cell"))
        const top = Math.min(...cells.map((item) => item.rect.top))
        const first = cells.filter((item) => item.rect.top < top + 12).sort((a, b) => a.rect.left - b.rect.left)[0]
        const back = first?.node || null
        if (back) {
          focusNode(back)
          return
        }
      }
      const next = nearest(current, main, key)
      if (next) focusNode(next.node)
      else if (dir < 0) focusMenu(current.node, rail.map((item) => item.node))
      return
    }
    // The guide's panel stands above its grid rather than inside it, so Up from the top row would
    // otherwise leave the guide for the navigation rail and the panel's Watch action could never be
    // reached from the remote. Inside the grid Up still steps by channel; only where there is no
    // channel above does the press reach the panel, and the press after that reaches the rail.
    if (key === "ArrowUp" && band.classList.contains("live-guide-table") && !nearest(current, inside, key)) {
      const watch = main.find((item) => item.node.classList.contains("live-guide-watch"))
      if (watch) {
        focusNode(watch.node)
        return
      }
    }
    // A stack is walked a control at a time: the press steps to the next control in the row, and
    // only at the row's own end does it leave for the band above or below. This is what puts
    // Down on Trailers at All rather than at a filter chosen by the hero button's column, and what
    // makes Up from All return to the hero action the viewer came down from.
    if (stacked(band)) {
      const list = ordered(inside)
      const step = list[list.indexOf(current) + dir]
      if (step) {
        focusNode(step.node)
        return
      }
      const bands = bandsOf(main)
      const neighbor = bands[bands.indexOf(band) + dir]
      const next = neighbor ? landing(neighbor, main.filter((item) => neighbor.contains(item.node)), current, dir) : nearest(current, main, key)
      if (next) focusNode(next.node)
      else if (dir < 0) focusMenu(current.node, rail.map((item) => item.node))
      return
    }
    if (kind(band) !== "strip") {
      const next = kind(band) === "grid" ? nearest(current, inside, key) : stepList(current, ordered(inside), key)
      if (next) {
        focusNode(next.node)
        return
      }
    }
    if (band && kind(band) === "strip") rememberLane(current, inside)
    const bands = bandsOf(main)
    const index = band ? bands.indexOf(band) : -1
    // A library's View/Sort/Filter toolbar is a real stop on the way down: Down from the hero
    // reaches it, and Down again reaches the first poster. Home and Favorites still skip utility
    // bands for the first card, and a library with no toolbar keeps that shortcut too.
    const libraryPage = current.node.closest<HTMLElement>(".library-page")
    const libraryHero = current.node.closest(".home, .favorites-page") || libraryPage
    // A page can put a deliberate stop between its hero and its cards, such as Worth watching's
    // type pills. The usual shortcut to the first card must not skip it, even when another band
    // sits between the actions and the stop.
    const after = bands.slice(index + 1)
    const firstCard = after.findIndex((candidate) => candidate.querySelector(".card, .episode"))
    const stop = after.findIndex((candidate) => candidate.getAttribute("data-nav-stop") === "true")
    const stopped = stop >= 0 && (firstCard < 0 || stop < firstCard)
    const media =
      dir > 0 && current.node.closest(".hero .actions, .detail-hero .actions") && libraryHero && !stopped
        ? after.find((candidate) => candidate.querySelector(".card, .episode"))
        : undefined
    const neighbor = media || bands[index + dir]
    const next = neighbor ? landing(neighbor, main.filter((item) => neighbor.contains(item.node)), current, dir) : nearest(current, main, key)
    if (next) focusNode(next.node)
    else if (dir < 0) focusMenu(current.node, rail.map((item) => item.node))
  }
}

/** Clear cross-page focus memory (return targets and strip lane). */
export function resetFocusState() {
  lane = 0
  menuSeat = -1
  returnSide = null
  returnMain = null
}

/**
 * May a sideways press from this control leave for the navigation?
 *
 * A media surface or a control on a Settings page answers Left with the rail: a shelf of cards,
 * a library grid, the hero's actions, and every row, tab and Back chip in Settings. The press
 * walks a row to its left edge first; the next Left is the way out. A filter row or an episode
 * strip keeps the press at its own first control, and a control inside an open overlay belongs
 * to the overlay, never to the rail behind it.
 */
function railEntryAllowed(from: HTMLElement) {
  if (from.closest(".tool-pop, .trailer-pop, .description-pop, .match-scrim")) return false
  return Boolean(
    from.closest(".row .scroller, .grid, .card-board, .hero .actions, .detail-hero .actions, .settings"),
  )
}

/**
 * The top-bar tab a title page belongs to: a film opens under Movies, a show or season under TV
 * Shows, a collection under Collections. The bar does not light one of them on a title's own
 * page, so Up from the page would otherwise land on Home, or on wherever the viewer last passed.
 */
function ownTab(options: HTMLElement[]): HTMLElement | null {
  const page = document.querySelector<HTMLElement>(".detail")
  if (!page) return null
  const wanted = page.classList.contains("collection-page")
    ? /collection/i
    : page.classList.contains("movie-page")
      ? /^\s*movies?\s*$/i
      : page.classList.contains("browse-page")
        ? /tv\s*shows?|^\s*shows?\s*$|series/i
        : null
  if (!wanted) return null
  return options.find((item) => item.classList.contains("nav") && wanted.test(item.getAttribute("aria-label") || item.textContent || "")) || null
}

function focusMenu(from: HTMLElement, side: HTMLElement[]) {
  // A sideways press can be answered from a scoped shelf or grid, where the rail's controls were
  // never measured. Read them from the rail itself then, so the first card can still leave.
  const rail = document.querySelector<HTMLElement>(".topnav")
  const options =
    side.length > 0 ? side : rail && railEntryAllowed(from) ? focusSnapshot(rail).map((item) => item.node) : []
  // The rail opens on the page the viewer is looking at, not on whatever destination they last
  // passed through. The remembered rail item is the fallback for a page the rail does not name -
  // a title, a person, a season.
  const active = options.find((item) => item.classList.contains("nav") && item.classList.contains("active"))
  const remembered = alive(returnSide) ? returnSide : null
  const tab = active || ownTab(options) || remembered || options.find((item) => item.classList.contains("nav"))
  if (tab) cross(from, tab)
}
