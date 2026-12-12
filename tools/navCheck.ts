/**
 * A focused check of the one thing this build had to get right for the remote: a press of
 * Back puts the viewer back on the item they left, in the row they left it in, at the offset
 * they left it at - never on Home, and never on the first item a page happened to render.
 *
 * It runs the real `remote.ts` against a small stand-in for the DOM: elements with classes,
 * attributes, rects and scroll offsets, a clock the check drives by hand, and the click
 * capture the remote's Enter arrives on. The routing around it - which route the router says
 * the viewer is on, and whether a navigation was a Back - belongs to React Router, so it is
 * fed in here exactly the way `RemoteNav` feeds it in.
 *
 * Run it with `npm run navcheck`.
 */
import { readFileSync } from "node:fs"
import {
  clearSeats,
  focusables,
  landingControl,
  landOn,
  leaveDescriptionOverlay,
  moveFocus,
  noteRoute,
  noteBackKeydown,
  openAtTop as openAtTopScreen,
  ownArrows,
  ownBack,
  placeFocus as placeFocusOn,
  railBack,
  railFocused,
  resetFocusState,
  restoreRemoteFocus,
  restoreSeat,
  takeBack,
  trackSeats,
} from "../src/lib/remote"
import { episodePlayHref } from "../src/lib/seasons"
import { focusedMenuOption, insideMenu, menuOptions, menuReturnTarget, menuStart, menuStep, revealMenuOption } from "../src/lib/playerMenu"

let failures = 0

function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail ? ` - ${detail}` : ""}`)
}

/** The real `placeFocus`, with the check's stand-in element standing in for a DOM one. */
function placeFocus(node: El) {
  placeFocusOn(node as unknown as HTMLElement)
}

/** A name for an element, so a failure says which one focus actually landed on. */
function label(node: El | null) {
  if (!node) return "nothing"
  const href = node.getAttribute("href")
  return `${node.tagName.toLowerCase()}.${node.className || "-"}${href ? `[${href}]` : ""}`
}

// ---------------------------------------------------------------------------
// The stand-in for the DOM
// ---------------------------------------------------------------------------

interface Rect {
  top: number
  left: number
  right: number
  bottom: number
  width: number
  height: number
}

const ZERO: Rect = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }

let clock = 0
let nextTimer = 0
let nextRaf = 0
const timers = new Map<number, { at: number; fn: () => void }>()
const rafs = new Map<number, (at: number) => void>()
const listeners = new Map<string, Set<(event: unknown) => void>>()
/** What the check has activated on purpose, so a restoration cannot activate anything. */
const activated: El[] = []
/** Observers currently watching the tree; the check fires them by hand. */
const watchers = new Set<Watcher>()

let active: El | null = null
let bodyNode: El | null = null

class El {
  tagName: string
  className: string
  attrs: Record<string, string> = {}
  parent: El | null = null
  children: El[] = []
  text = ""
  hidden = false
  connected = true
  scrollTop = 0
  scrollLeft = 0
  scrollHeight = 0
  clientHeight = 0
  scrollWidth = 0
  clientWidth = 0
  rect: Rect = ZERO

  constructor(tag: string, classes = "") {
    this.tagName = tag.toUpperCase()
    this.className = classes
  }

  get classes() {
    return this.className.split(/\s+/).filter(Boolean)
  }

  get classList() {
    return {
      contains: (name: string) => this.classes.includes(name),
      add: (name: string) => {
        if (!this.classes.includes(name)) this.className = `${this.className} ${name}`.trim()
      },
      remove: (name: string) => {
        this.className = this.classes.filter((entry) => entry !== name).join(" ")
      },
    }
  }

  get isConnected() {
    return this.connected
  }

  get textContent() {
    return this.text
  }

  get parentElement() {
    return this.parent
  }

  /** What the browser reports for `offsetLeft`: measured from the offsetParent's padding edge. */
  offsetLeftOverride: number | null = null

  get offsetLeft() {
    return this.offsetLeftOverride ?? this.rect.left
  }

  get offsetWidth() {
    return this.rect.width
  }

  /** What the browser reports for `offsetTop`: measured from the offsetParent's padding edge. */
  offsetTopOverride: number | null = null

  get offsetTop() {
    return this.offsetTopOverride ?? this.rect.top
  }

  get offsetHeight() {
    return this.rect.height
  }

  add(...nodes: El[]) {
    for (const node of nodes) {
      node.parent = this
      this.children.push(node)
    }
    return this
  }

  attr(name: string, value: string) {
    this.attrs[name] = value
    return this
  }

  getAttribute(name: string) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null
  }

  setAttribute(name: string, value: string) {
    this.attrs[name] = value
  }

  getBoundingClientRect() {
    return this.rect
  }

  /** Lay the element out, so the directional moves and the reveal have geometry to read. */
  place(top: number, left: number, width: number, height: number) {
    this.rect = { top, left, right: left + width, bottom: top + height, width, height }
    return this
  }

  focus() {
    active = this
  }

  blur() {
    if (active === this) active = null
  }

  scrollTo(options: { left?: number; top?: number } | number, y?: number) {
    if (typeof options === "number") {
      this.scrollLeft = options
      this.scrollTop = y ?? 0
      return
    }
    if (typeof options.left === "number") this.scrollLeft = options.left
    if (typeof options.top === "number") this.scrollTop = options.top
  }

  closest(selector: string) {
    let node: El | null = this
    while (node) {
      if (matches(node, selector)) return node
      node = node.parent
    }
    return null
  }

  contains(other: El | null) {
    let node = other ? other.parent : null
    while (node) {
      if (node === this) return true
      node = node.parent
    }
    return false
  }

  querySelectorAll(selector: string) {
    const found: El[] = []
    visit(this, (node) => {
      if (matches(node, selector)) found.push(node)
    })
    return found
  }

  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] || null
  }
}

function visit(root: El, each: (node: El) => void) {
  for (const child of root.children) {
    each(child)
    visit(child, each)
  }
}

/** Enough of a CSS matcher for the selectors `remote.ts` uses: tags, classes, attributes. */
function matches(node: El, selector: string) {
  return selector.split(",").some((part) => matchesOne(node, part.trim()))
}

/**
 * One selector against one element, descendants included: `.hero .btn-primary` asks for a primary
 * button anywhere under a hero, which is a selector the app's own landing rule uses and the check
 * has to be able to answer. Each part before the last has to match an ancestor, in order.
 */
function matchesOne(node: El, selector: string) {
  const parts = selector.split(/\s+/).filter(Boolean)
  const last = parts.pop()
  if (!last || !matchesCompound(node, last)) return false
  let at: El | null = node.parent
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    while (at && !matchesCompound(at, parts[index])) at = at.parent
    if (!at) return false
    at = at.parent
  }
  return true
}

const TOKEN = /^(?:\.([\w-]+)|\[([\w-]+)(?:[~|^$*]?=("[^"]*"|'[^']*'|[^\]]*))?\]|:not\(\[([\w-]+)\]\)|:not\(\.([\w-]+)\))/

function matchesCompound(node: El, selector: string) {
  let rest = selector
  const tag = /^[a-zA-Z][\w-]*/.exec(rest)
  if (tag) {
    if (node.tagName.toLowerCase() !== tag[0].toLowerCase()) return false
    rest = rest.slice(tag[0].length)
  }
  while (rest.length > 0) {
    const found = TOKEN.exec(rest)
    if (!found) return false
    const [, cls, attr, value, notAttr, notClass] = found
    if (cls && !node.classes.includes(cls)) return false
    if (attr) {
      const got = node.getAttribute(attr)
      if (got === null) return false
      if (value !== undefined && got !== value.replace(/^["']|["']$/g, "")) return false
    }
    if (notAttr && node.getAttribute(notAttr) !== null) return false
    if (notClass && node.classes.includes(notClass)) return false
    rest = rest.slice(found[0].length)
  }
  return true
}

// ---------------------------------------------------------------------------
// Wiring the stand-in into the globals `remote.ts` reaches for
// ---------------------------------------------------------------------------

const root = new El("html")
const doc = {
  documentElement: root,
  get body() {
    return bodyNode as El
  },
  get activeElement() {
    return (active || bodyNode) as El
  },
  querySelector: (selector: string) => root.querySelector(selector),
  querySelectorAll: (selector: string) => root.querySelectorAll(selector),
  defaultView: null as unknown,
}

const win = {
  addEventListener(type: string, fn: (event: unknown) => void) {
    const set = listeners.get(type) || new Set()
    set.add(fn)
    listeners.set(type, set)
  },
  removeEventListener(type: string, fn: (event: unknown) => void) {
    listeners.get(type)?.delete(fn)
  },
  setTimeout(fn: () => void, ms = 0) {
    nextTimer += 1
    timers.set(nextTimer, { at: clock + ms, fn })
    return nextTimer
  },
  clearTimeout(id: number) {
    timers.delete(id)
  },
  requestAnimationFrame(fn: (at: number) => void) {
    nextRaf += 1
    rafs.set(nextRaf, fn)
    return nextRaf
  },
  cancelAnimationFrame(id: number) {
    rafs.delete(id)
  },
  scrollTo(_x: number, y: number) {
    win.scrollY = y
  },
  scrollY: 0,
  innerWidth: 1920,
  innerHeight: 1080,
}

class Watcher {
  private callback: () => void
  constructor(callback: () => void) {
    this.callback = callback
  }
  observe() {
    watchers.add(this)
  }
  disconnect() {
    watchers.delete(this)
  }
  fire() {
    this.callback()
  }
}

/** An input or a textarea: the two controls the television's own keyboard opens for. */
class InputEl extends El {
  type = "text"
}

class TextAreaEl extends El {}

function installDom() {
  const globals = globalThis as unknown as Record<string, unknown>
  globals.HTMLElement = El
  globals.HTMLInputElement = InputEl
  globals.HTMLTextAreaElement = TextAreaEl
  globals.Element = El
  globals.Node = El
  globals.document = doc
  globals.window = win
  globals.performance = { now: () => clock }
  globals.MutationObserver = Watcher
  globals.getComputedStyle = (node: El) => ({ visibility: node.hidden ? "hidden" : "visible" })
  // `reveal` reaches for the frame callback on its own, the way a browser exposes it.
  globals.requestAnimationFrame = win.requestAnimationFrame
  globals.cancelAnimationFrame = win.cancelAnimationFrame
}

// ---------------------------------------------------------------------------
// Pages, and the clock the check drives by hand
// ---------------------------------------------------------------------------

/** Advance the clock in small steps, so a retry loop is exercised the way it runs for real. */
function run(ms: number) {
  const end = clock + ms
  while (clock < end) {
    clock = Math.min(end, clock + 20)
    drain()
  }
}

function drain() {
  for (let pass = 0; pass < 500; pass += 1) {
    const due = [...timers.entries()].filter(([, timer]) => timer.at <= clock)
    const frames = [...rafs.entries()]
    if (due.length === 0 && frames.length === 0) return
    for (const [id, timer] of due) {
      timers.delete(id)
      timer.fn()
    }
    for (const [id, frame] of frames) {
      rafs.delete(id)
      frame(clock)
    }
  }
}

/** A fresh screen: the rail on the left, an empty scrolling column on the right. */
function shell() {
  root.children = []
  bodyNode = new El("body")
  active = null
  const side = new El("header", "side")
  const nav = new El("nav", "rail side-nav")
  const rail = new El("a", "nav active").attr("href", "/")
  rail.text = "Home"
  rail.place(60, 24, 48, 48)
  nav.add(rail)
  side.add(nav)
  const main = new El("div", "main")
  main.place(0, 0, 1920, 1080)
  main.clientHeight = 1080
  main.scrollHeight = 6000
  const frame = new El("div", "shell")
  frame.add(side, main)
  bodyNode.add(frame)
  root.add(bodyNode)
  return { main, side, rail }
}

/**
 * Scroll the page column by `amount`, moving every rect inside it up with it - which is what a
 * browser reports for a page that has been scrolled, and the state a check has to model before it
 * can ask where the remote enters a page that is no longer at its own top.
 */
function scrollPage(main: El, amount: number) {
  main.scrollTop = amount
  visit(main, (node) => {
    node.rect = { ...node.rect, top: node.rect.top - amount, bottom: node.rect.bottom - amount }
  })
}

/** A home row: a heading, a sideways strip of posters, and optionally its See all link. */
function row(main: El, title: string, hrefs: string[], seeAllHref?: string) {
  const section = new El("section", "row size-medium")
  const head = new El("div", "row-head")
  const h2 = new El("h2")
  h2.text = title
  head.add(h2)
  const seeAll = seeAllHref ? new El("a", "see-all").attr("href", seeAllHref) : null
  if (seeAll) {
    seeAll.text = "See all"
    // The heading sits above the strip: the link is not one of the pictures.
    seeAll.place(0, 1800, 80, 24)
    head.add(seeAll)
  }
  const scroller = new El("div", "scroller")
  scroller.place(400, 0, 1600, 400)
  scroller.clientWidth = 1600
  scroller.scrollWidth = 4000
  const cards = hrefs.map((href, index) => {
    const card = new El("a", "card poster").attr("href", href)
    card.place(400, index * 200, 168, 252)
    scroller.add(card)
    return card
  })
  section.add(head, scroller)
  main.add(section)
  return { section, scroller, cards, seeAll }
}

/** Home's hero: its own "Details" link goes to the same title a row card does. */
function hero(main: El, href: string) {
  const section = new El("section", "hero stage-copy")
  const copy = new El("div", "hero-copy")
  const actions = new El("div", "actions")
  const details = new El("a", "btn").attr("href", href)
  details.text = "Details"
  details.place(120, 48, 140, 44)
  actions.add(details)
  copy.add(actions)
  section.add(copy)
  main.add(section)
  return { section, details }
}

/** The band under a title's portrait: playback actions. */
function detailHero(main: El) {
  const header = new El("header", "detail-hero stage-copy")
  const actions = new El("div", "actions detail-actions")
  const play = new El("a", "btn btn-primary").attr("href", "/play/MOVIE?resume=0")
  play.text = "Play"
  play.place(60, 48, 140, 44)
  actions.add(play)
  header.add(actions)
  main.add(header)
  return { header, play }
}

/** A library: one wrapping grid of posters. */
function grid(main: El, hrefs: string[], cols = 6) {
  const board = new El("div", "grid poster size-medium")
  const cards = hrefs.map((href, index) => {
    const card = new El("a", "card poster").attr("href", href)
    card.place(100 + Math.floor(index / cols) * 300, (index % cols) * 200, 168, 252)
    board.add(card)
    return card
  })
  main.add(board)
  return { board, cards }
}

/** A title's cast carousel: a row of people, with no heading to name it by. */
/** A row of people: a heading, and a sideways strip of cast or crew cards. */
function people(main: El, ids: string[], title = "Cast", top = 500) {
  const section = new El("section", "row size-medium people-row")
  const head = new El("div", "row-head")
  const h2 = new El("h2")
  h2.text = title
  head.add(h2)
  const scroller = new El("div", "scroller")
  scroller.place(top, 0, 1600, 300)
  scroller.clientWidth = 1600
  scroller.scrollWidth = 4000
  const links = ids.map((id, index) => {
    const link = new El("a", "person").attr("href", `/item/${id}`)
    link.place(top, index * 180, 150, 220)
    scroller.add(link)
    return link
  })
  section.add(head, scroller)
  main.add(section)
  return { section, scroller, links }
}

/** One group of search results, named by the heading above it. */
function searchGroup(main: El, title: string, hrefs: string[]) {
  const group = new El("section", "search-group search-results")
  const h2 = new El("h2")
  h2.text = title
  const hits = new El("div", "search-hits")
  const cards = hrefs.map((href, index) => {
    const card = new El("a", "card poster").attr("href", href)
    card.place(200, index * 200, 168, 252)
    hits.add(card)
    return card
  })
  group.add(h2, hits)
  main.add(group)
  return { group, hits, cards }
}

/** What the remote's Enter does to the focused control: a click on it, on the way in. */
function activate(node: El) {
  activated.push(node)
  const event = { type: "click", target: node, currentTarget: node, preventDefault() {}, stopPropagation() {} }
  for (const handler of [...(listeners.get("click") || [])]) handler(event)
}


// ---------------------------------------------------------------------------
// The cases
// ---------------------------------------------------------------------------

/**
 * A season browsing block: the heading, the row of episode stills, and the band under the row - the
 * shape the season page renders. The episode the remote is on is described in the banner above the
 * row rather than in a block under it, so nothing stands between the row and the band that settles
 * the episode it chose.
 */
function seasonBlock(main: El) {
  const section = new El("section", "episode-block")
  const head = new El("div", "row-head")
  const h2 = new El("h2")
  h2.text = "Season 2"
  head.add(h2)
  const scroller = new El("div", "scroller episode-scroller")
  scroller.place(780, 400, 1600, 268)
  scroller.clientWidth = 1600
  scroller.scrollWidth = 6000
  scroller.clientHeight = 268
  scroller.scrollHeight = 268
  // Each card carries the app's own destination for an episode in a season's row - OK on it plays
  // that episode - and the episode's id beside it, the way the page keeps it.
  const cards = ["EP1", "EP2", "EP3", "EP4"].map((id, index) => {
    const card = new El("a", "episode")
      .attr("href", episodePlayHref({ Id: id, Name: id, Type: "Episode" }))
      .attr("data-episode", id)
    card.place(780, 400 + index * 300, 280, 232)
    scroller.add(card)
    return card
  })
  const actions = new El("div", "actions episode-actions")
  actions.place(1060, 400, 700, 48)
  const play = new El("button", "btn icon-btn")
  play.text = "Play"
  play.place(1070, 400, 176, 48)
  const favorite = new El("button", "btn icon-btn")
  favorite.text = "Favorite"
  favorite.place(1070, 592, 148, 48)
  actions.add(play, favorite)
  section.add(head, scroller, actions)
  main.add(section)
  return { section, scroller, cards, play, favorite }
}

/**
 * One season's episode row as the page lays it out: a strip of twelve stills, each 360 wide with
 * a 14 gap, inside a scroller with the app's own 32 of padding either side. The strip is 1336
 * wide, so four stills and part of the fifth are on screen and the rest are a sideways press away
 * - and the strip clips, exactly as `overflow-x: auto` does on the television.
 *
 * The cards are laid out in the strip's own content coordinates, and each one is told what the
 * browser would report as its `offsetLeft`: its position inside the strip, which is what the
 * reveal measures a card with. The strip's own `scrollTo` clamps the way a browser does, so a
 * check cannot pass on a row that scrolled past its last still.
 */
function episodeRow(main: El, count: number, withActions = true) {
  const PADDING = 32
  const CARD = 360
  const GAP = 14
  const HEIGHT = 275
  const section = new El("section", "episode-block")
  const head = new El("div", "row-head")
  const h2 = new El("h2")
  h2.text = "Season 2"
  head.add(h2)
  const scroller = new El("div", "scroller episode-scroller")
  scroller.place(430, 400, 1336, HEIGHT)
  scroller.clientWidth = 1336
  scroller.clientHeight = HEIGHT
  scroller.scrollWidth = PADDING * 2 + count * CARD + (count - 1) * GAP
  scroller.scrollHeight = HEIGHT
  scroller.scrollTo = (options: { left?: number; top?: number } | number) => {
    const left = typeof options === "number" ? options : options.left ?? scroller.scrollLeft
    scroller.scrollLeft = Math.max(0, Math.min(scroller.scrollWidth - scroller.clientWidth, left))
  }
  const cards = Array.from({ length: count }, (_, index) => {
    // The destination is the app's own for a card in a season's row: OK on it plays the episode
    // the remote was on rather than opening the episode's own page. The episode's id is kept on
    // the card the way the page keeps it.
    const id = `EP${index + 1}`
    const card = new El("a", index === 1 ? "episode is-next" : "episode")
      .attr("href", episodePlayHref({ Id: id, Name: `Episode ${index + 1}`, Type: "Episode" }))
      .attr("data-episode", id)
    card.place(430, 400 + PADDING + index * (CARD + GAP), CARD, HEIGHT)
    card.offsetLeftOverride = PADDING + index * (CARD + GAP)
    scroller.add(card)
    return card
  })
  // The band under the row that chose the episode is one row: the watched state of the episode the
  // banner describes first - it settles the episode the row is on - and then the title's own actions,
  // the season's Play among them. They are the same `.btn` the page draws, laid out side by side in
  // one `.actions` band.
  const actions = new El("div", "actions episode-actions")
  actions.place(840, 400, 900, 48)
  const spotAction = new El("button", "btn icon-btn")
  spotAction.text = "Mark Watched"
  spotAction.place(850, 440, 176, 48)
  actions.add(spotAction)
  const play = new El("button", "btn btn-primary")
  play.text = "Play"
  play.place(850, 626, 176, 48)
  if (withActions) actions.add(play)
  section.add(head, scroller, actions)
  main.add(section)
  return { section, scroller, cards, play, spotAction, actions }
}

/**
 * The season page's own shape, as the app renders it: a head whose controls are the show's fact
 * links, then the episode block - the season selector on its own row under the banner, the row of
 * stills, and the band under the row, which carries the season and
 * focused-episode watched controls - then the cast, and then what the viewer might watch next.
 *
 * A season is a title that can be marked watched as a whole, and the band also offers the watched
 * toggle for the episode the row is on. That is the shape the reported bug happened in: with the
 * fact links under the row instead of in the head, Down from the row reached a genre label and Up
 * from the cast reached a label rather than the row.
 */
function seasonPage(main: El) {
  const hero = new El("header", "hero stage-copy browse-hero")
  hero.place(60, 0, 1920, 230)
  const links = new El("p", "meta-links genre-pills")
  const pills = ["/library/L1?genre=Drama", "/library/L1?genre=Crime"].map((href, index) => {
    const pill = new El("a", "").attr("href", href)
    pill.text = index === 0 ? "Drama" : "Crime"
    pill.place(240, 50 + index * 120, 110, 40)
    links.add(pill)
    return pill
  })
  hero.add(links)
  main.add(hero)

  // The row and the band under it. The band carries the season and focused-episode watched
  // controls, so the row's next step down the page is that band and then the cast.
  const block = episodeRow(main, 12, true)
  // The season selector, on its own row between the episode the page describes and the row it
  // browses: it is a strip of its own, so the remote reaches it on the way down and again on the
  // way back up, and pressing a pill changes the season the page is browsing.
  const tabs = new El("nav", "scroller season-tabs")
  tabs.place(404, 400, 1336, 26)
  const seasonTabs = ["S1", "S2", "S3"].map((id, index) => {
    const tab = new El("a", index === 1 ? "season-tab on" : "season-tab").attr("href", `/item/SERIES?season=${id}`)
    tab.text = `Season ${index + 1}`
    tab.place(406, 400 + index * 120, 110, 22)
    tabs.add(tab)
    return tab
  })
  // Splice it in where the page draws it: under the banner, above the row it browses.
  tabs.parent = block.section
  block.section.children.splice(1, 0, tabs)
  const cast = people(main, ["P1", "P2", "P3", "P4", "P5", "P6"], "Cast", 1200)
  const similar = row(main, "If you liked this", ["/item/S1", "/item/S2", "/item/S3"])
  similar.scroller.place(1500, 0, 1600, 300)
  similar.cards.forEach((card, index) => card.place(1500, index * 200, 168, 252))
  return { hero, links, pills, block, tabs, seasonTabs, cast, similar }
}

/** The part of the row's own contents the strip is showing, in the coordinates it lays out in. */
function rowWindow(scroller: El) {
  const left = scroller.rect.left + scroller.scrollLeft
  return { left, right: left + scroller.clientWidth }
}

/** Is the whole of this still inside what the row is showing? */
function inWindow(scroller: El, card: El) {
  const window = rowWindow(scroller)
  return card.rect.left >= window.left - 0.5 && card.rect.right <= window.right + 0.5
}

/**
 * The hero and the first row: Down leaves the hero's own actions for the first card under it,
 * and Up comes back to those actions rather than to the rail or to nothing.
 */
function testHeroAndFirstRow() {
  clearSeats()
  resetFocusState()
  const { main, rail } = shell()
  const spot = hero(main, "/item/MOVIE")
  const first = row(main, "Continue watching", ["/item/R1", "/item/R2", "/item/R3"])
  noteRoute("/")

  placeFocus(spot.details)
  moveFocus("ArrowDown")
  check("Down leaves the hero's actions for the first row", active === first.cards[0], label(active))

  moveFocus("ArrowRight")
  check("and the row walks sideways from there", active === first.cards[1], label(active))

  moveFocus("ArrowUp")
  check("Up comes back to the hero's actions", active === spot.details, label(active))

  // A column remembered from the row must not drag Down back into the middle of the shelf.
  moveFocus("ArrowDown")
  moveFocus("ArrowRight")
  moveFocus("ArrowRight")
  moveFocus("ArrowUp")
  moveFocus("ArrowDown")
  check("Down from the hero enters the shelf at its first visible card", active === first.cards[0], label(active))

  placeFocus(spot.details)
  moveFocus("ArrowLeft")
  check("Left from the hero's first action enters the rail", active === rail, label(active))
}

/**
 * A shelf's See all is the row's own action, but it sits in the heading rather than in the strip.
 * The remote walks the shelf to its last card, then Right steps onto See all; Down returns to the
 * first card and Up leaves for the hero or the row above. The hero -> first card -> hero loop must
 * keep its direct Up, because the link is not inserted into that vertical path.
 */
function testShelfSeeAll() {
  clearSeats()
  resetFocusState()
  const { main } = shell()
  const spot = hero(main, "/item/MOVIE")
  const first = row(main, "Continue watching", ["/item/R1", "/item/R2", "/item/R3"], "/library/1")
  const second = row(main, "Worth watching", ["/item/R4", "/item/R5"], "/library/2")
  const single = row(main, "Recently added", ["/item/R6"], "/library/3")
  noteRoute("/")

  // The loop the new stop must not disturb: Down from the hero lands on the first card, and Up
  // from that card returns to the hero rather than to the row's heading.
  placeFocus(spot.details)
  moveFocus("ArrowDown")
  check("Down still enters the shelf at its first card", active === first.cards[0], label(active))
  moveFocus("ArrowUp")
  check("Up from the first card still returns to the hero", active === spot.details, label(active))

  // The row is walked to its end, where Right steps off the strip and onto its See all.
  placeFocus(first.cards[0])
  moveFocus("ArrowRight")
  moveFocus("ArrowRight")
  check("Right walks the shelf to its last card", active === first.cards[2], label(active))
  moveFocus("ArrowRight")
  check("Right from the last card reaches the row's See all", active === first.seeAll, label(active))

  moveFocus("ArrowDown")
  check("Down from See all returns to the first card", active === first.cards[0], label(active))

  placeFocus(first.seeAll)
  moveFocus("ArrowUp")
  check("Up from See all returns to the hero", active === spot.details, label(active))

  placeFocus(first.seeAll)
  moveFocus("ArrowLeft")
  check("Left from See all returns to the last card", active === first.cards[2], label(active))

  // Every shelf has its own link, and the link above a lower shelf still leaves upwards to the row
  // above it rather than to the rail.
  placeFocus(second.cards[0])
  moveFocus("ArrowRight")
  check("Right walks the lower shelf to its last card", active === second.cards[1], label(active))
  moveFocus("ArrowRight")
  check("a lower shelf reaches its own See all", active === second.seeAll, label(active))
  moveFocus("ArrowUp")
  check(
    "Up from a lower shelf's See all reaches a card in the row above",
    active !== null && first.cards.includes(active as El),
    label(active),
  )

  // A one-card shelf has no walk to its end: Right from its only card is already the edge.
  placeFocus(single.cards[0])
  moveFocus("ArrowRight")
  check("a one-card shelf reaches See all in one press", active === single.seeAll, label(active))
  moveFocus("ArrowDown")
  check("and Down returns to its only card", active === single.cards[0], label(active))

  // The new stop must not disturb the ordinary vertical walk between rows. Clear the remembered
  // column first, so the check measures the rows rather than the lane the See all walk left.
  resetFocusState()
  placeFocus(first.cards[0])
  moveFocus("ArrowDown")
  check("Down from a shelf still enters the next row", active === second.cards[0], label(active))
  moveFocus("ArrowUp")
  check("Up from the next row still reaches the shelf above", active === first.cards[0], label(active))
}

/**
 * The rail's two ends, and the way out of it: Up stops on Search, Down stops on Profile, and Back
 * or Right returns to the exact card the viewer left. None of these presses may leave the page.
 */
function testRailClampAndBack() {
  clearSeats()
  resetFocusState()
  const page = shell()
  const nav = page.rail.parent as El
  const search = new El("a", "nav").attr("href", "/search")
  search.text = "Search"
  search.place(12, 24, 48, 48)
  nav.children.unshift(search)
  search.parent = nav
  // The profile is a real destination at the bottom of the rail, not a label beside the gear.
  const profile = new El("a", "rail-profile").attr("href", "/profiles")
  profile.text = "Miru"
  profile.place(156, 24, 48, 48)
  nav.add(profile)
  const first = row(page.main, "Continue watching", ["/item/R1", "/item/R2", "/item/R3"])
  noteRoute("/")

  placeFocus(first.cards[0])
  moveFocus("ArrowLeft")
  check("Left from the first card enters the rail on the active destination", active === page.rail, label(active))

  moveFocus("ArrowUp")
  check("Up reaches the rail's first destination, Search", active === search, label(active))
  moveFocus("ArrowUp")
  check("Up at Search is clamped", active === search, label(active))

  moveFocus("ArrowDown")
  moveFocus("ArrowDown")
  check("Down reaches the rail's last destination, Profile", active === profile, label(active))
  moveFocus("ArrowDown")
  check("Down at Profile is clamped", active === profile, label(active))

  check("Back in the rail returns to the card", railBack() && active === first.cards[0], label(active))
  check("and the rail no longer holds the remote", !railFocused())

  placeFocus(page.rail)
  moveFocus("ArrowRight")
  check("Right from the rail returns to the same card", active === first.cards[0], label(active))
}

/** One slide of a feature: its description above its action row, as the app draws them. */
function featureSlide(href: string) {
  const slide = new El("article", "carousel-slide")
  const copy = new El("div", "hero-copy hero-copy-plain")
  const synopsis = new El("button", "overview clamp synopsis-control")
  synopsis.text = "Description"
  synopsis.place(300, 60, 300, 40)
  const actions = new El("div", "actions")
  const play = new El("a", "btn btn-primary").attr("href", href)
  play.text = "Play"
  play.place(360, 60, 140, 44)
  actions.add(play)
  copy.add(synopsis, actions)
  slide.add(copy)
  return { slide, synopsis, actions, play }
}

/** A feature holding one slide, laid out in the page's own column. */
function feature(main: El) {
  const section = new El("section", "hero hero-carousel stage-copy cinema")
  const viewport = new El("div", "carousel-viewport")
  const track = new El("div", "carousel-track")
  viewport.add(track)
  section.add(viewport)
  main.add(section)
  return { section, track }
}

/** Remove a slide and everything it held, the way the browser disconnects a removed subtree. */
function removeSlide(track: El, slide: El) {
  visit(slide, (node) => {
    node.connected = false
  })
  slide.connected = false
  track.children = []
}

/**
 * A feature that turns while the rail holds the remote: the Play the viewer left went with its
 * slide, and Back must land on the live slide's own action - never on the copy's description.
 */
function testRailBackAfterHeroTurn() {
  // The beat turns the slide while the rail holds the remote, and the old slide is replaced.
  clearSeats()
  resetFocusState()
  const page = shell()
  const pageFeature = feature(page.main)
  const first = featureSlide("/play/ONE?resume=1")
  first.slide.attr("aria-hidden", "false")
  pageFeature.track.add(first.slide)
  noteRoute("/")

  placeFocus(first.play)
  moveFocus("ArrowLeft")
  check("Left from the feature's Play enters the rail", active === page.rail, label(active))

  const second = featureSlide("/play/TWO?resume=1")
  second.slide.attr("aria-hidden", "false")
  removeSlide(pageFeature.track, first.slide)
  pageFeature.track.add(second.slide)

  check("Back from the rail lands on the live slide's Play", railBack() && active === second.play, label(active))
  check("and never on the copy's description", active !== second.synopsis, label(active))

  // The seat is cleared on mount (the profile effect), and the feature turns after it: the rail
  // must still read the control it came from, not the description.
  clearSeats()
  resetFocusState()
  const wiped = shell()
  const wipedFeature = feature(wiped.main)
  const wipedFirst = featureSlide("/play/ONE?resume=1")
  wipedFirst.slide.attr("aria-hidden", "false")
  wipedFeature.track.add(wipedFirst.slide)
  noteRoute("/")
  placeFocus(wipedFirst.play)
  clearSeats()
  moveFocus("ArrowLeft")
  const wipedSecond = featureSlide("/play/TWO?resume=1")
  wipedSecond.slide.attr("aria-hidden", "false")
  removeSlide(wipedFeature.track, wipedFirst.slide)
  wipedFeature.track.add(wipedSecond.slide)
  check("Back lands on the live Play even after the seat was cleared", railBack() && active === wipedSecond.play, label(active))
  check("and the description is still not the answer", active !== wipedSecond.synopsis, label(active))

  // The turn has only started: the outgoing slide is still mounted, marked hidden, travelling out
  // of the picture. Back must read the live slide, not the control on its way off screen.
  clearSeats()
  resetFocusState()
  const mid = shell()
  const midFeature = feature(mid.main)
  const midFirst = featureSlide("/play/ONE?resume=1")
  midFirst.slide.attr("aria-hidden", "false")
  midFeature.track.add(midFirst.slide)
  noteRoute("/")
  placeFocus(midFirst.play)
  moveFocus("ArrowLeft")
  midFirst.slide.attr("aria-hidden", "true")
  midFirst.play.place(360, -2000, 140, 44)
  midFirst.synopsis.place(300, -2000, 300, 40)
  const midSecond = featureSlide("/play/TWO?resume=1")
  midSecond.slide.attr("aria-hidden", "false")
  midFeature.track.add(midSecond.slide)
  check("Back mid-slide lands on the live Play", railBack() && active === midSecond.play, label(active))
  check("and not on the leaving slide's Play", active !== midFirst.play, label(active))
}

/**
 * A library's hero, its View/Sort/Filter toolbar and its first poster are walked in both
 * directions. Down from the hero reaches the toolbar, Down again reaches the first poster, and Up
 * from that poster returns directly to the hero action row. The toolbar stays on the way down, so
 * it is still reachable.
 */
function testLibraryHeroToolbar() {
  clearSeats()
  resetFocusState()
  const page = shell()
  const spot = hero(page.main, "/play/MOVIE")
  // The real library draws its hero inside `.library-hero`, under the page's own `.library-page`
  // marker; Favorites shares `.library-hero` but not the library page marker.
  const pageRoot = new El("div", "library-page")
  pageRoot.place(0, 0, 1920, 1080)
  page.main.add(pageRoot)
  const heroWrap = new El("div", "library-hero")
  page.main.children = page.main.children.filter((child) => child !== spot.section)
  pageRoot.add(heroWrap)
  heroWrap.add(spot.section)
  const icons = new El("div", "library-icons")
  icons.place(300, 1200, 250, 44)
  const view = new El("button", "tool-btn")
  view.text = "View"
  view.place(300, 1200, 44, 44)
  const sort = new El("button", "tool-btn")
  sort.text = "Sort"
  sort.place(300, 1260, 44, 44)
  const filter = new El("button", "tool-btn")
  filter.text = "Filter"
  filter.place(300, 1320, 44, 44)
  icons.add(view, sort, filter)
  const board = new El("div", "grid poster size-medium")
  board.place(400, 0, 1920, 600)
  const first = new El("a", "card poster").attr("href", "/item/A")
  first.place(400, 0, 168, 252)
  board.add(first)
  pageRoot.add(icons, board)
  noteRoute("/library/1")

  // Down from the hero now reaches the toolbar, and Down again reaches the work. Both controls
  // stay on the D-pad path, while the poster's Up is the direct return to the hero.
  placeFocus(spot.details)
  moveFocus("ArrowDown")
  check("Down from a library hero reaches the toolbar", active === view, label(active))
  moveFocus("ArrowRight")
  check("Right walks the toolbar to Sort", active === sort, label(active))
  moveFocus("ArrowRight")
  check("and on to Filter", active === filter, label(active))
  moveFocus("ArrowDown")
  check("Down from the toolbar reaches the first poster", active === first, label(active))
  moveFocus("ArrowUp")
  check("Up from the first poster returns directly to the hero action", active === spot.details, label(active))
}

/**
 * A library whose first content is a row above its grid - Collections. The toolbar is still a
 * deliberate stop on the way down, but the first poster is the row's first card, not the grid's:
 * Up from it returns directly to the hero. The grid below is not the first poster, so its Up
 * returns to the row above and leaves the toolbar reachable from the hero.
 */
function testLibraryHeroRowAboveGrid() {
  clearSeats()
  resetFocusState()
  const page = shell()
  const spot = hero(page.main, "/play/MOVIE")
  const pageRoot = new El("div", "library-page")
  pageRoot.place(0, 0, 1920, 1080)
  page.main.add(pageRoot)
  const heroWrap = new El("div", "library-hero")
  page.main.children = page.main.children.filter((child) => child !== spot.section)
  pageRoot.add(heroWrap)
  heroWrap.add(spot.section)
  const icons = new El("div", "library-icons")
  icons.place(300, 1200, 250, 44)
  const view = new El("button", "tool-btn")
  view.text = "View"
  view.place(300, 1200, 44, 44)
  const sort = new El("button", "tool-btn")
  sort.text = "Sort"
  sort.place(300, 1260, 44, 44)
  const filter = new El("button", "tool-btn")
  filter.text = "Filter"
  filter.place(300, 1320, 44, 44)
  icons.add(view, sort, filter)
  pageRoot.add(icons)
  const recent = row(pageRoot, "Recently added collections", ["/item/C1", "/item/C2"])
  const board = new El("div", "grid poster size-medium")
  board.place(700, 0, 1920, 600)
  const first = new El("a", "card poster").attr("href", "/item/A")
  first.place(700, 0, 168, 252)
  const second = new El("a", "card poster").attr("href", "/item/B")
  second.place(700, 200, 168, 252)
  board.add(first, second)
  pageRoot.add(board)
  noteRoute("/library/collections")

  // The toolbar is still a stop on the way down, and Down from its first control reaches the row's
  // first poster. Both directions are measured: the hero reaches the toolbar, and the row's first
  // poster returns to the hero.
  placeFocus(spot.details)
  moveFocus("ArrowDown")
  check("Down from the hero still reaches the toolbar", active === view, label(active))
  moveFocus("ArrowRight")
  check("Right still walks the toolbar to Sort", active === sort, label(active))
  moveFocus("ArrowRight")
  check("and on to Filter", active === filter, label(active))
  moveFocus("ArrowDown")
  check("Down from Filter reaches the first poster in the row", active === recent.cards[0], label(active))

  moveFocus("ArrowUp")
  check("Up from the first row poster returns directly to the hero action", active === spot.details, label(active))

  // The direct Up did not remove the toolbar: it is still one press under the hero.
  moveFocus("ArrowDown")
  check("the toolbar is still the next stop under the hero", active === view, label(active))
  moveFocus("ArrowDown")
  check("and the row's first poster is still on the way down", active === recent.cards[0], label(active))

  // The grid below the row is not the first poster: its first card returns to the row, not the hero.
  moveFocus("ArrowDown")
  check("Down from the row enters the grid", active === first, label(active))
  moveFocus("ArrowUp")
  check("Up from the grid's first card returns to the row above, not to the hero", active === recent.cards[0], label(active))

  // A later row card is not the first poster: Up from it returns to the toolbar column it came
  // from, never straight to the hero.
  placeFocus(recent.cards[1])
  moveFocus("ArrowUp")
  check("Up from a later row poster reaches the toolbar, not the hero", active === sort, label(active))
}

/**
 * A library feature with two slides, both still mounted: the outgoing one is hidden and its copy
 * still sits in the picture while the incoming one is live. Up from the first poster is the live
 * slide's action row - not the row of the slide that is leaving, which is first in the track.
 */
function testLibraryHeroAfterSlideTurn() {
  clearSeats()
  resetFocusState()
  const page = shell()
  const pageRoot = new El("div", "library-page")
  pageRoot.place(0, 0, 1920, 1080)
  page.main.add(pageRoot)
  const body = new El("div", "library-body")
  pageRoot.add(body)
  const heroWrap = new El("div", "library-hero")
  body.add(heroWrap)
  const stage = feature(heroWrap)
  // The library draws its feature as the plex variant; the copy and its action row are the same.
  stage.section.classList.remove("cinema")
  stage.section.classList.add("plex")
  const outgoing = featureSlide("/play/OLD?resume=1")
  outgoing.slide.attr("aria-hidden", "true")
  const live = featureSlide("/play/NEW?resume=1")
  live.slide.attr("aria-hidden", "false")
  stage.track.add(outgoing.slide)
  stage.track.add(live.slide)
  const board = new El("div", "grid poster size-medium")
  board.place(700, 0, 1920, 600)
  const first = new El("a", "card poster").attr("href", "/item/A")
  first.place(700, 0, 168, 252)
  board.add(first)
  body.add(board)
  noteRoute("/library/1")

  check(
    "the outgoing slide is hidden and the live slide is not",
    outgoing.slide.getAttribute("aria-hidden") === "true" && live.slide.getAttribute("aria-hidden") === "false",
  )
  check(
    "the fixture is set the way the bug appears: the outgoing slide's row is first in document order",
    pageRoot.querySelector(".carousel-slide .actions") === outgoing.actions,
  )

  placeFocus(first)
  moveFocus("ArrowUp")
  check("Up from the first poster lands on the live slide's action row", active === live.play, label(active))
  check("and not on the outgoing slide's row", active !== outgoing.play, label(active))
  check("the live row is the marked control", live.play.classes.includes("dpad-focus"))
  check("the outgoing row is not marked", !outgoing.play.classes.includes("dpad-focus"))
}

/** A library grid is not a trap: its first poster's Left is the way back to the rail. */
function testGridRailExit() {
  clearSeats()
  resetFocusState()
  const page = shell()
  const board = grid(page.main, ["/item/A", "/item/B", "/item/C"])
  noteRoute("/library/movies")

  placeFocus(board.cards[0])
  moveFocus("ArrowLeft")
  check(
    "Left from the first poster of a library grid enters the rail",
    active !== null && Boolean(active.closest(".rail")),
    label(active),
  )
  moveFocus("ArrowRight")
  check("Right returns to that poster", active === board.cards[0], label(active))
}

/** A Home row poster -> details -> Back, on the same poster. */
function testHomeRow() {
  clearSeats()
  // The hero offers a link to the same title a row card does: the old memory took the first
  // href it found in the document, which was the hero's.
  const home = () => {
    const { main } = shell()
    const spot = hero(main, "/item/MOVIE")
    const recent = row(main, "Recently added", ["/item/MOVIE", "/item/OTHER", "/item/THIRD"])
    return { main, recent, spot }
  }
  const first = home()
  noteRoute("/")
  placeFocus(first.recent.cards[0])
  first.main.scrollTop = 620
  first.recent.scroller.scrollLeft = 340
  activate(first.recent.cards[0])

  shell()
  noteRoute("/item/MOVIE")
  let landed = false
  restoreSeat("/item/MOVIE", true, () => {
    landed = true
  })
  check("a screen with nothing remembered lands itself", landed)

  const back = home()
  noteRoute("/")
  let fellBack = false
  const cancel = restoreSeat("/", true, () => {
    fellBack = true
  })
  run(200)
  const order = back.main.querySelectorAll("a[href]")
  check(
    "the check is set up the way the bug appeared: the hero's link to the same title comes first",
    back.spot.details.getAttribute("href") === back.recent.cards[0].getAttribute("href") &&
      order.indexOf(back.spot.details) < order.indexOf(back.recent.cards[0]),
  )
  check("Back returns to the poster in its own row, not the hero link to the same title", active === back.recent.cards[0], label(active))
  check("Back is not answered by the generic landing", !fellBack)
  check("the returned poster is the marked, focused control", back.recent.cards[0].classes.includes("dpad-focus"))
  check("Back restores the column offset", back.main.scrollTop === 620, String(back.main.scrollTop))
  check("Back restores the row's sideways offset", back.recent.scroller.scrollLeft === 340, String(back.recent.scroller.scrollLeft))
  check("the poster was not activated a second time", activated.filter((node) => node === back.recent.cards[0]).length === 0)
  moveFocus("ArrowRight")
  check("the next D-pad press moves from the restored poster", active === back.recent.cards[1], label(active))
  cancel()
}

/** A cast carousel -> the actor's profile -> Back, with another row linking to the same actor. */
function testActorCarousel() {
  clearSeats()
  const movie = () => {
    const { main } = shell()
    detailHero(main)
    const cast = people(main, ["ACTOR_A", "ACTOR_B", "ACTOR_C"])
    const similar = row(main, "More like this", ["/item/ACTOR_B", "/item/OTHER"])
    return { main, cast, similar }
  }
  const first = movie()
  noteRoute("/item/MOVIE")
  placeFocus(first.cast.links[1])
  first.main.scrollTop = 480
  first.cast.scroller.scrollLeft = 260
  activate(first.cast.links[1])

  shell()
  noteRoute("/item/ACTOR_B")
  let landed = false
  restoreSeat("/item/ACTOR_B", true, () => {
    landed = true
  })
  check("an actor's own page opens with its own landing", landed)

  const back = movie()
  noteRoute("/item/MOVIE")
  let fellBack = false
  const cancel = restoreSeat("/item/MOVIE", true, () => {
    fellBack = true
  })
  run(200)
  check(
    "the check is set up the way the bug appeared: another row links to the same actor",
    back.similar.cards[0].getAttribute("href") === back.cast.links[1].getAttribute("href"),
  )
  check("Back returns to the exact actor in the cast carousel", active === back.cast.links[1], label(active))
  check("Back does not land on the other row that links to the same actor", active !== back.similar.cards[0], label(active))
  check("Back restores the carousel's sideways offset", back.cast.scroller.scrollLeft === 260, String(back.cast.scroller.scrollLeft))
  check("Back restores the column offset", back.main.scrollTop === 480, String(back.main.scrollTop))
  check("Back is not answered by the generic landing", !fellBack)
  check("the actor was not opened a second time", activated.filter((node) => node === back.cast.links[1]).length === 0)
  moveFocus("ArrowLeft")
  check("the next D-pad press moves from the restored actor", active === back.cast.links[0], label(active))
  cancel()
}


/** Library poster -> details -> Back. */
function testLibraryGrid() {
  clearSeats()
  const ids = Array.from({ length: 12 }, (_, index) => `/item/T${String(index).padStart(2, "0")}`)
  const library = () => {
    const { main } = shell()
    const board = grid(main, ids)
    return { main, board }
  }
  const first = library()
  noteRoute("/library/1")
  placeFocus(first.board.cards[7])
  first.main.scrollTop = 1400
  activate(first.board.cards[7])

  shell()
  noteRoute("/item/T07")
  restoreSeat("/item/T07", true, () => {})

  const back = library()
  noteRoute("/library/1")
  let fellBack = false
  const cancel = restoreSeat("/library/1", true, () => {
    fellBack = true
  })
  run(200)
  check("Back returns to the same poster in the library grid", active === back.board.cards[7], label(active))
  check("Back restores the library's column offset", back.main.scrollTop === 1400, String(back.main.scrollTop))
  check("Back is not answered by the generic landing", !fellBack)
  cancel()
}

/** Search console bands: the on-screen keyboard, voice row and library shortcuts. */
function testSearchConsole() {
  clearSeats()
  resetFocusState()
  const { main } = shell()
  const voice = new El("div", "search-voice-row")
  const mic = new El("button", "search-voice")
  mic.place(200, 120, 118, 48)
  const field = new InputEl("input", "")
  field.place(330, 120, 500, 48)
  voice.add(mic, field)
  const row1 = new El("div", "key-row")
  const keyA = new El("button", "key")
  keyA.place(200, 200, 100, 44)
  const keyB = new El("button", "key")
  keyB.place(310, 200, 100, 44)
  row1.add(keyA, keyB)
  const row2 = new El("div", "key-row")
  const keyD = new El("button", "key")
  keyD.place(200, 250, 100, 44)
  row2.add(keyD)
  const browse = new El("nav", "search-browse")
  const movies = new El("a", "").attr("href", "/library/M1")
  movies.place(200, 320, 120, 40)
  const shows = new El("a", "").attr("href", "/library/T1")
  shows.place(330, 320, 100, 40)
  browse.add(movies, shows)
  main.add(voice, row1, row2, browse)
  noteRoute("/search")

  placeFocus(keyA)
  moveFocus("ArrowDown")
  check("Down moves from one keyboard row to the next", active === keyD, label(active))

  placeFocus(mic)
  moveFocus("ArrowDown")
  check("Down from the voice row enters the keyboard", active === keyA, label(active))

  const remote = readFileSync("src/lib/remote.ts", "utf8")
  const css = readFileSync("src/styles.css", "utf8")
  check(
    "the search console's bands are registered with the focus engine",
    remote.includes(".key-row") && remote.includes(".search-voice-row") && remote.includes(".search-browse"),
    "src/lib/remote.ts",
  )
  check(
    "remote control turns off strip snap and card transitions that fight the focus engine",
    /html\.remote \.scroller\s*\{\s*scroll-snap-type:\s*none/.test(css) && /html\.remote \.card\s*\{\s*transition:\s*none/.test(css),
    "src/styles.css",
  )
}

/** Search result -> details -> Back, query and all. */
function testSearchResult() {
  clearSeats()
  const search = () => {
    const { main } = shell()
    const movies = searchGroup(main, "Movies", ["/item/DUNE", "/item/ARRIVAL"])
    const shows = searchGroup(main, "TV shows", ["/item/SEVERANCE"])
    return { main, movies, shows }
  }
  const first = search()
  noteRoute("/search?q=dune")
  placeFocus(first.movies.cards[0])
  activate(first.movies.cards[0])

  shell()
  noteRoute("/item/DUNE")
  restoreSeat("/item/DUNE", true, () => {})

  const back = search()
  noteRoute("/search?q=dune")
  let fellBack = false
  const cancel = restoreSeat("/search?q=dune", true, () => {
    fellBack = true
  })
  run(200)
  check("Back returns to the same search result, under the query it was found with", active === back.movies.cards[0], label(active))
  check("Back is not answered by the generic landing", !fellBack)
  cancel()

  // Another query is another screen, and has nothing remembered of its own.
  const other = shell()
  searchGroup(other.main, "Movies", ["/item/ARRIVAL"])
  noteRoute("/search?q=arrival")
  let landed = false
  restoreSeat("/search?q=arrival", true, () => {
    landed = true
  })
  check("a different query has no seat of its own", landed)
}


/** Home -> title -> actor, then Back twice: one level at a time, each context restored. */
function testNestedBack() {
  clearSeats()
  const home = () => {
    const { main } = shell()
    const recent = row(main, "Recently added", ["/item/MOVIE", "/item/OTHER"])
    return { main, recent }
  }
  const movie = () => {
    const { main } = shell()
    const cast = people(main, ["ACTOR_A", "ACTOR_B"])
    return { main, cast }
  }
  const start = home()
  noteRoute("/")
  placeFocus(start.recent.cards[0])
  activate(start.recent.cards[0])

  const title = movie()
  noteRoute("/item/MOVIE")
  placeFocus(title.cast.links[1])
  activate(title.cast.links[1])

  shell()
  noteRoute("/item/ACTOR_B")
  restoreSeat("/item/ACTOR_B", true, () => {})

  const step1 = movie()
  noteRoute("/item/MOVIE")
  const cancel1 = restoreSeat("/item/MOVIE", true, () => {})
  run(100)
  check("the first Back unwinds one level, to the actor it was opened from", active === step1.cast.links[1], label(active))

  const step2 = home()
  noteRoute("/")
  const cancel2 = restoreSeat("/", true, () => {})
  run(100)
  check("the second Back unwinds to the poster, not to a hard-coded Home", active === step2.recent.cards[0], label(active))
  cancel1()
  cancel2()
}

/** A list that renders after the route has changed is waited for, not abandoned. */
function testDelayedList() {
  clearSeats()
  const bare = () => {
    const { main } = shell()
    return { main }
  }
  const first = bare()
  const recent = row(first.main, "Recently added", ["/item/MOVIE", "/item/OTHER"])
  noteRoute("/")
  placeFocus(recent.cards[0])
  activate(recent.cards[0])

  shell()
  noteRoute("/item/MOVIE")
  restoreSeat("/item/MOVIE", true, () => {})

  const back = bare()
  noteRoute("/")
  let fellBack = false
  const cancel = restoreSeat("/", true, () => {
    fellBack = true
  })
  run(400)
  check("a row that has not rendered yet is not given up on", !fellBack)
  const late = row(back.main, "Recently added", ["/item/MOVIE", "/item/OTHER"])
  run(200)
  check("the poster is focused once the row arrives", active === late.cards[0], label(active))
  cancel()
}

/** An item that is genuinely gone falls back to its row; a row that is gone too, to the page. */
function testMissingTarget() {
  // The row is still there, the poster is not: the row's own first card is the answer.
  clearSeats()
  const first = shell()
  const recent = row(first.main, "Recently added", ["/item/MOVIE", "/item/OTHER"])
  noteRoute("/")
  placeFocus(recent.cards[0])
  activate(recent.cards[0])

  shell()
  noteRoute("/item/MOVIE")
  restoreSeat("/item/MOVIE", true, () => {})

  const back = shell()
  const moved = row(back.main, "Recently added", ["/item/OTHER", "/item/THIRD"])
  noteRoute("/")
  let fellBack = false
  const cancel = restoreSeat("/", true, () => {
    fellBack = true
  })
  run(1600)
  check("a poster that has left its row falls back to that row", active === moved.cards[0], label(active))
  check("the row fallback is not the generic landing", !fellBack)
  cancel()

  // Nothing of the origin is left: only then is the page allowed to land itself.
  clearSeats()
  const favs = shell()
  const board = row(favs.main, "Favorites", ["/item/FAV", "/item/OTHER"])
  noteRoute("/favorites")
  placeFocus(board.cards[0])
  activate(board.cards[0])

  shell()
  noteRoute("/item/FAV")
  restoreSeat("/item/FAV", true, () => {})

  shell()
  noteRoute("/favorites")
  let landed = false
  const cancel2 = restoreSeat("/favorites", true, () => {
    landed = true
  })
  run(6100)
  check("with the row gone as well, the page is allowed to land itself", landed)
  cancel2()
}

/** The rail is navigation, not a place in a page. */
function testRailIsNotASeat() {
  clearSeats()
  const page = shell()
  row(page.main, "Recently added", ["/item/OTHER"])
  noteRoute("/")
  activate(page.rail)
  let landed = false
  const cancel = restoreSeat("/", true, () => {
    landed = true
  })
  check("a press on the rail is not remembered as a position to return to", landed)
  cancel()
}

/** Clearing the records, and the overlay that owns Back, are both left as they were. */
function testClearingAndOverlays() {
  clearSeats()
  const page = shell()
  const recent = row(page.main, "Recently added", ["/item/MOVIE"])
  noteRoute("/")
  placeFocus(recent.cards[0])
  activate(recent.cards[0])
  clearSeats()
  let landed = false
  restoreSeat("/", true, () => {
    landed = true
  })
  check("a cleared record has nothing to return to", landed)

  let closed = false
  const release = ownBack(() => {
    closed = true
    return true
  })
  check("an open toolbar menu or popup still answers Back first", takeBack() === true && closed)
  release()
  check("with nothing open, Back belongs to the page again", takeBack() === false)
}

/**
 * The season page with the remote: Down leaves the seasons for the episode row, Right walks
 * that row, Down leaves it for the actions under the row, and Up climbs back through both.
 */
function testSeasonWalk() {
  clearSeats()
  resetFocusState()
  const page = shell()
  const seasons = row(page.main, "Seasons", ["/item/SERIES?season=S1", "/item/SERIES?season=S2"])
  const block = seasonBlock(page.main)
  noteRoute("/item/SERIES?season=S2")

  placeFocus(seasons.cards[1])
  moveFocus("ArrowDown")
  check("Down leaves the seasons for the episode row", active !== null && block.cards.includes(active), label(active))

  placeFocus(block.cards[0])
  moveFocus("ArrowRight")
  check("Right walks the episode row sideways", active === block.cards[1], label(active))
  moveFocus("ArrowRight")
  check("and keeps walking it", active === block.cards[2], label(active))

  moveFocus("ArrowDown")
  check("Down leaves the episode row for the actions under it", active === block.play || active === block.favorite, label(active))

  placeFocus(block.play)
  moveFocus("ArrowRight")
  check("Right walks the actions band", active === block.favorite, label(active))

  moveFocus("ArrowUp")
  check("Up comes back into the episode row", active !== null && block.cards.includes(active), label(active))
  moveFocus("ArrowUp")
  check("Up again leaves it for the seasons, not for the rail", active !== null && seasons.cards.includes(active), label(active))
}

/**
 * The season page with the remote: the moves the viewer reported broken.
 *
 * Down from the head reaches the season selector and then the episode row, Right and Left walk the
 * row, Down from the row reaches the one band under the episode's details - the episode's own
 * watched state first, with the title's own actions beside it on the same row - Right and Left walk
 * that band, Down from it reaches the cast, and Up comes back through all of them. None of it may
 * fall back to the navigation rail while the page has a step of its own in that direction.
 */
function testSeasonPageWalk() {
  clearSeats()
  resetFocusState()
  const page = shell()
  const season = seasonPage(page.main)
  noteRoute("/item/SEASON1")

  placeFocus(season.pills[0])
  moveFocus("ArrowDown")
  check("Down from the head reaches the season selector", active !== null && season.seasonTabs.includes(active), label(active))

  moveFocus("ArrowDown")
  check("and Down from the selector enters the episode row", active !== null && season.block.cards.includes(active), label(active))

  placeFocus(season.block.cards[0])
  moveFocus("ArrowRight")
  check("Right walks the episode row sideways", active === season.block.cards[1], label(active))
  moveFocus("ArrowLeft")
  check("and Left walks it back", active === season.block.cards[0], label(active))

  moveFocus("ArrowDown")
  check("Down from the episode row reaches the band that settles the episode", active === season.block.spotAction, label(active))

  moveFocus("ArrowRight")
  check("and Right walks that band sideways to the title's own actions", active === season.block.play, label(active))

  moveFocus("ArrowLeft")
  check("and Left walks it back to the episode's own watched state", active === season.block.spotAction, label(active))

  moveFocus("ArrowDown")
  check("and Down from the band reaches the cast", active !== null && season.cast.links.includes(active), label(active))

  moveFocus("ArrowUp")
  check(
    "Up from the cast returns to the band under the episode's details, never past it",
    active !== null && season.block.actions.children.includes(active as El),
    label(active),
  )

  moveFocus("ArrowUp")
  check("and Up again returns to the episode row", active !== null && season.block.cards.includes(active), label(active))

  moveFocus("ArrowUp")
  check("Up from the episode row returns to the season selector", active !== null && season.seasonTabs.includes(active), label(active))

  moveFocus("ArrowUp")
  check("and Up again returns to the head", active !== null && season.pills.includes(active), label(active))
  check("and never to the navigation rail", !(active instanceof El) || !active.closest(".side"), label(active))
}

/**
 * A press towards the page from the navigation rail enters the page's own content.
 *
 * The rail is a column beside the page, so Right from it is the viewer asking for what the page
 * holds - and the answer is the band they were last in, or the first one on screen. A page scrolled
 * down its own length used to answer with whichever band happened to sit nearest the top of the
 * screen, which on a season page is the cast: the remote landed below the episode row the viewer
 * had been browsing, and the row they came for was left above them, unvisited.
 */
function testRailEntry() {
  clearSeats()
  resetFocusState()
  const page = shell()
  const season = seasonPage(page.main)
  noteRoute("/item/SEASON1")

  // The viewer browses the row, and the page is left scrolled down it - the state the remote
  // returns to the rail from. The cast is what is on screen, and the row is above the top.
  placeFocus(season.block.cards[4])
  scrollPage(page.main, 900)
  placeFocus(page.rail)
  const cast = season.cast.links[0]
  const row = season.block.cards[4]
  check(
    "the check is set up the way the bug appeared: the cast is nearer the rail than the row",
    Math.abs(cast.rect.top - page.rail.rect.top) < Math.abs(row.rect.top - page.rail.rect.top) && row.rect.bottom < 0,
    `cast ${cast.rect.top}, row ${row.rect.top}, rail ${page.rail.rect.top}`,
  )

  moveFocus("ArrowRight")
  check(
    "Right from the rail returns to the row the viewer was in, not to the cast below it",
    active !== null && season.block.cards.includes(active),
    label(active),
  )
  check("and the cast is not what it lands on", active !== null && !season.cast.links.includes(active), label(active))
}

/**
 * A library page as the app draws it: the head with the library's own count, the toolbar at the
 * right of it - View, Sort, Filter and A-Z, the controls a viewer presses Down from - and the
 * grid of posters under them, in rows.
 *
 * The geometry is the one that produced the reported defect: the toolbar is at the right of the
 * header, so the poster nearest it is the last of the first row and the first poster is the
 * furthest from it. A press of Down answered with the nearest item therefore lands on the
 * right-hand end of the row, which is what the checks below are written against.
 */
function libraryPage(main: El, columns = 6, rows = 4, cardWidth = 168) {
  const cardHeight = Math.round(cardWidth * 1.5)
  const head = new El("header", "page-head library-head")
  head.place(60, 0, 1920, 220)
  const icons = new El("div", "library-icons")
  icons.place(140, 1400, 250, 44)
  const labels = ["View", "Sort", "Filter", "A to Z"]
  const tools = labels.map((label, index) => {
    const holder = new El("div", "tool")
    holder.place(140, 1400 + index * 50, 44, 44)
    const button = new El("button", index === labels.length - 1 ? "tool-btn tool-az" : "tool-btn").attr("aria-label", label)
    button.text = label
    button.place(140, 1400 + index * 50, 44, 44)
    holder.add(button)
    icons.add(holder)
    return button
  })
  head.add(icons)
  main.add(head)
  const board = new El("div", "grid poster size-medium")
  board.place(300, 0, 1920, rows * (cardHeight + 28))
  const cards = Array.from({ length: columns * rows }, (_, index) => {
    const column = index % columns
    const row = Math.floor(index / columns)
    const card = new El("a", "card poster").attr("href", `/item/M${index + 1}`)
    card.place(300 + row * (cardHeight + 28), 64 + column * (cardWidth + 14), cardWidth, cardHeight)
    board.add(card)
    return card
  })
  main.add(board)
  return { head, icons, tools, board, cards }
}

/** Where a control's own centre is, as the engine measures it. */
function centre(node: El) {
  return node.rect.left + node.rect.width / 2
}

/**
 * The library toolbar and the grid under it, without the hero marker: Down from any of the
 * toolbar's controls enters the grid at its first poster, and Up comes back to the control the
 * viewer left. The page with the hero is `testLibraryHeroToolbar`; this fixture keeps the
 * toolbar-to-grid path honest when the page has no featured title above it.
 */
function testLibraryToolbar() {
  clearSeats()
  resetFocusState()
  const page = shell()
  const library = libraryPage(page.main)
  noteRoute("/library/movies")
  const first = library.cards[0]
  const lastOfRow = library.cards[5]
  const az = library.tools[library.tools.length - 1]
  check(
    "the check is set up the way the bug appeared: the last poster of the first row is the one nearest the toolbar",
    Math.abs(centre(lastOfRow) - centre(az)) < Math.abs(centre(first) - centre(az)),
    `toolbar centre ${centre(az)}, first poster ${centre(first)}, last of the row ${centre(lastOfRow)}`,
  )

  for (const tool of library.tools) {
    const control = tool.getAttribute("aria-label") || ""
    placeFocus(tool)
    moveFocus("ArrowDown")
    check(`Down from the ${control} control lands on the first poster of the first row`, active === first, label(active))
    moveFocus("ArrowUp")
    check(`Up from that poster returns to the ${control} control`, active === tool, label(active))
  }

  // The grid is still walked the way it always was: sideways along a row, and a row at a time.
  placeFocus(first)
  moveFocus("ArrowRight")
  check("Right walks the first row", active === library.cards[1], label(active))
  moveFocus("ArrowRight")
  check("and keeps walking it", active === library.cards[2], label(active))
  moveFocus("ArrowLeft")
  moveFocus("ArrowLeft")
  check("Left walks it back to its first poster", active === first, label(active))
  moveFocus("ArrowDown")
  check("Down moves to the same column of the next row", active === library.cards[6], label(active))
  moveFocus("ArrowDown")
  check("and on to the row under it", active === library.cards[12], label(active))
  moveFocus("ArrowUp")
  check("Up comes back a row", active === library.cards[6], label(active))
  moveFocus("ArrowUp")
  check("and back to the first row", active === first, label(active))

  // Up from the first row, from a column the viewer walked to, still returns to the toolbar.
  placeFocus(library.cards[7])
  moveFocus("ArrowUp")
  moveFocus("ArrowUp")
  check(
    "Up from the first row returns to a toolbar control, whichever column the viewer is in",
    active !== null && library.tools.includes(active),
    label(active),
  )
}

/**
 * The same press on the shapes a library takes: a different poster size, a different number of
 * columns - which is what sorting or filtering to a shorter list leaves - a grid the viewer has
 * scrolled down, and the other grid band the app shares this navigation with.
 */
function testLibraryToolbarShapes() {
  const cases: { name: string; columns: number; rows: number; width: number; scroll: number }[] = [
    { name: "a large-poster grid", columns: 5, rows: 4, width: 220, scroll: 0 },
    { name: "a small-poster grid", columns: 8, rows: 4, width: 132, scroll: 0 },
    { name: "a grid narrowed to a handful of titles", columns: 3, rows: 2, width: 168, scroll: 0 },
    { name: "a grid the viewer has scrolled down", columns: 6, rows: 6, width: 168, scroll: 620 },
  ]
  for (const entry of cases) {
    clearSeats()
    resetFocusState()
    const page = shell()
    const library = libraryPage(page.main, entry.columns, entry.rows, entry.width)
    noteRoute("/library/tvshows")
    if (entry.scroll) scrollPage(page.main, entry.scroll)
    // The first poster the viewer can see: the first card of the first row that is on screen,
    // which is where a press of Down into a grid the viewer has scrolled starts.
    const expected = library.cards.find((card) => card.rect.bottom > 8 && card.rect.top < 1080 - 8)
    for (const tool of library.tools) {
      const control = tool.getAttribute("aria-label") || ""
      placeFocus(tool)
      moveFocus("ArrowDown")
      check(`${entry.name}: Down from the ${control} control lands on the first poster of the first visible row`, active === expected, label(active))
    }
  }

  // A collection's own page draws the other grid band, and it is entered the same way.
  clearSeats()
  resetFocusState()
  const page = shell()
  const library = libraryPage(page.main, 4, 3)
  library.board.className = "card-board"
  noteRoute("/item/BOXSET")
  placeFocus(library.tools[0])
  moveFocus("ArrowDown")
  check("a collection's board is entered at its own first card as well", active === library.cards[0], label(active))
}

/**
 * The Metadata toolbar, its filter bank and the controls that follow them. The real toolbar has
 * the View toggle at the right, above a filter bank that wraps onto a second line; the grid or the
 * list rows sit under both. This geometry is what made a geometric Down from the toggle land on
 * Clear match, so the fixture has to keep it.
 */
function metadataChrome(main: El) {
  const toolbar = new El("div", "manage-toolbar")
  toolbar.place(20, 40, 1840, 48)
  const viewGrid = new El("button", "manage-view-btn on")
  viewGrid.text = "Grid"
  viewGrid.place(20, 1690, 90, 36)
  const viewList = new El("button", "manage-view-btn")
  viewList.text = "List"
  viewList.place(20, 1780, 90, 36)
  toolbar.add(viewGrid, viewList)

  const filters = new El("div", "manage-filters")
  filters.place(250, 40, 1840, 86)
  const all = new El("button", "manage-filter on")
  all.text = "All titles 1,338"
  all.place(250, 40, 180, 34)
  const automatic = new El("button", "manage-filter")
  automatic.text = "Automatic"
  automatic.place(294, 40, 150, 34)
  filters.add(all, automatic)

  main.add(toolbar, filters)
  return { toolbar, viewGrid, viewList, filters, all, automatic }
}

/**
 * The Metadata screen's grid: Down from the View toggle reaches the filter bank and then the
 * first card, cards walk sideways, and Down from a card reaches its icon strip.
 */
function testManageGrid() {
  clearSeats()
  resetFocusState()
  const page = shell()
  noteRoute("/manage")
  const chrome = metadataChrome(page.main)

  const board = new El("ul", "manage-grid")
  board.place(390, 0, 1760, 520)
  const cards = Array.from({ length: 3 }, (_, index) => {
    const left = 40 + index * 575
    const card = new El("li", "manage-card")
    card.place(400, left, 550, 470)
    const link = new El("a", "manage-card-link").attr("href", `/item/M${index + 1}`)
    link.text = `Title ${index + 1}`
    link.place(410, left + 10, 530, 320)
    const actions = new El("span", "manage-icon-actions")
    actions.place(740, left + 10, 188, 28)
    const buttons = ["Identify", "Artwork", "Edit", "Refresh", "Clear", "Open"].map((text, step) => {
      const button = new El(step === 5 ? "a" : "button", "manage-icon-btn")
      button.text = text
      if (step === 5) button.attr("href", `/item/M${index + 1}`)
      button.place(740, left + 10 + step * 32, 28, 28)
      actions.add(button)
      return button
    })
    card.add(link, actions)
    board.add(card)
    return { card, link, actions, buttons }
  })
  page.main.add(board)

  placeFocus(chrome.viewGrid)
  moveFocus("ArrowDown")
  check("Down from the Metadata View toggle enters the filter bank", active === chrome.all, label(active))
  moveFocus("ArrowDown")
  check("and Down walks the filter bank's second line", active === chrome.automatic, label(active))
  moveFocus("ArrowDown")
  check("and Down from the filters enters the first card", active === cards[0].link, label(active))

  moveFocus("ArrowRight")
  check("Right walks the Metadata cards", active === cards[1].link, label(active))
  moveFocus("ArrowLeft")
  check("and Left walks them back", active === cards[0].link, label(active))

  moveFocus("ArrowDown")
  check("Down from a card enters its icon strip", active !== null && cards[0].buttons.includes(active), label(active))

  placeFocus(cards[0].buttons[0])
  moveFocus("ArrowRight")
  check("Right walks the card's icon actions", active === cards[0].buttons[1], label(active))
  moveFocus("ArrowRight")
  check("and Right again", active === cards[0].buttons[2], label(active))
  moveFocus("ArrowUp")
  check("Up from the icon strip returns to the card", active === cards[0].link, label(active))
}

/**
 * The Metadata screen's list. The action cluster is at the right of each row on one line.
 * Entering the list must land on the row's first action, and every action must still be reachable
 * by Down before the next title.
 */
function testManageList() {
  clearSeats()
  resetFocusState()
  const page = shell()
  noteRoute("/manage")
  const chrome = metadataChrome(page.main)

  const rows = new El("ul", "manage-rows")
  rows.place(390, 0, 1760, 620)
  const labels = ["Change match", "Artwork", "Edit", "Refresh", "Clear match", "Open"]
  const cards = Array.from({ length: 2 }, (_, index) => {
    const top = 400 + index * 200
    const row = new El("li", "manage-row")
    row.place(top, 40, 1800, 170)
    const title = new El("span", "card-title")
    title.text = `Title ${index + 1}`
    row.add(title)
    const actions = new El("span", "manage-actions")
    actions.place(top + 20, 1050, 700, 110)
    const buttons = labels.map((label, step) => {
      const button = new El("button", "btn")
      button.text = label
      button.place(top + 20, 1050 + step * 110, 100, 32)
      actions.add(button)
      return button
    })
    row.add(actions)
    rows.add(row)
    return { row, title, actions, buttons }
  })
  page.main.add(rows)

  placeFocus(chrome.viewList)
  moveFocus("ArrowDown")
  check("the list's View toggle enters the filter bank too", active === chrome.all, label(active))
  moveFocus("ArrowDown")
  moveFocus("ArrowDown")
  check("and Down from the filters lands on the first row's first action", active === cards[0].buttons[0], label(active))
  check("not on Clear match, which changes the library without a confirmation", active !== cards[0].buttons[4], label(active))

  const walked: string[] = []
  for (let step = 1; step < 6; step += 1) {
    moveFocus("ArrowDown")
    walked.push((active?.textContent || "nothing").trim())
  }
  check(
    "the list's Down reaches all six actions in order",
    walked.join(" | ") === labels.slice(1).join(" | "),
    walked.join(" | "),
  )
  moveFocus("ArrowDown")
  check("and then enters the next title", active === cards[1].buttons[0], label(active))

  placeFocus(cards[0].buttons[0])
  moveFocus("ArrowUp")
  check("Up from the first row returns to the filter bank", active !== null && chrome.filters.contains(active as El), label(active))
}



/**
 * The Favorites page as the app draws it: the hero at the top with its Play, Details, Favorite and
 * Trailers actions, the heading beside the row of categories - All, Movies, TV Shows, Episodes,
 * Collections and People - and the poster board under both.
 *
 * The categories sit at the right of the heading, as they do on the television, so their column is
 * nothing like the hero's: a press answered by the nearest control would put the remote on a
 * category chosen by where the hero button happened to be. The hero's own actions are a stack, so
 * Down walks them a control at a time and leaves the row at its end. The categories are an ordinary
 * strip on purpose, which is what makes Down from one of them a request for the posters under it
 * rather than a step along the row - see `testFavoritesWalk`.
 */
function favoritesPage(main: El, columns = 6, rows = 3, cardWidth = 168) {
  const cardHeight = Math.round(cardWidth * 1.5)
  const heroSection = new El("section", "hero stage-copy")
  heroSection.place(40, 0, 1920, 520)
  const copy = new El("div", "hero-copy")
  const actions = new El("div", "actions").attr("data-nav-flow", "stack")
  const labels = ["Play", "Details", "Favorite", "Trailers"]
  const controls = labels.map((label, index) => {
    const control = label === "Favorite" || label === "Trailers" ? new El("button", "btn icon-btn") : new El("a", "btn")
    control.text = label
    if (label === "Play") {
      control.className = "btn btn-primary"
      control.attr("href", "/play/MOVIE?resume=1")
    } else if (label === "Details") {
      control.attr("href", "/item/MOVIE")
    }
    control.place(560, 48 + index * 150, 140, 48)
    actions.add(control)
    return control
  })
  copy.add(actions)
  heroSection.add(copy)
  // The real Favorites page owns `.favorites-page`, and its hero sits in the shared
  // `.library-hero` wrapper. The library-page Up rule must not answer this page.
  const pageRoot = new El("div", "favorites-page")
  pageRoot.place(0, 0, 1920, 1080)
  main.add(pageRoot)
  const heroWrap = new El("div", "library-hero")
  pageRoot.add(heroWrap)
  heroWrap.add(heroSection)

  const head = new El("header", "page-head favorites-head")
  head.place(600, 0, 1920, 96)
  const filterRow = new El("div", "filter-row")
  filterRow.place(620, 1000, 840, 44)
  const filters = ["All", "Movies", "TV Shows", "Episodes", "Collections", "People"].map((label, index) => {
    const button = new El("button", "").attr("aria-pressed", index === 0 ? "true" : "false")
    button.text = label
    button.place(626, 1000 + index * 140, 120, 32)
    filterRow.add(button)
    return button
  })
  head.add(filterRow)
  pageRoot.add(head)

  const board = new El("div", "card-board size-medium")
  board.place(700, 0, 1920, rows * (cardHeight + 28))
  const cards = Array.from({ length: columns * rows }, (_, index) => {
    const column = index % columns
    const row = Math.floor(index / columns)
    const card = new El("a", "card poster").attr("href", `/item/F${index + 1}`)
    card.place(700 + row * (cardHeight + 28), 32 + column * (cardWidth + 14), cardWidth, cardHeight)
    board.add(card)
    return card
  })
  pageRoot.add(board)
  return { heroSection, actions, controls, head, filterRow, filters, board, cards }
}

/**
 * The Favorites page walked with the remote: Down from Play goes through the hero's own actions,
 * then into the categories, and from any category into the first poster of the grid - and Up
 * climbs back the same way.
 *
 * Two things are being held here. The first is the reported defect: the row of categories was not a
 * band the navigation engine knew, so Down from Trailers answered with the first poster directly,
 * and a fix that treats the row as an ordinary strip lands on the category in the hero button's
 * column - People - instead of on All. The second is what the row is now for: Left and Right walk
 * the categories one at a time and stop at each end, Down from *any* of them is a request for the
 * posters under it rather than a step to the next category or a jump to the far-right poster, and
 * Up from the first poster row comes back to the category the viewer left - not to the first one,
 * and not to the last.
 */
function testFavoritesWalk() {
  clearSeats()
  resetFocusState()
  const page = shell()
  const favorites = favoritesPage(page.main)
  noteRoute("/favorites")
  const [play, details, favorite, trailers] = favorites.controls
  const [all, movies, shows, episodes, collections, people] = favorites.filters
  const first = favorites.cards[0]
  const farRight = favorites.cards[5]

  // The page opens on the hero's Play, and Down walks the order the page is built in: the hero's
  // own actions, then the category the page is showing, then the posters under it.
  placeFocus(play)
  const down: [string, El][] = [
    ["Details", details],
    ["Favorite", favorite],
    ["Trailers", trailers],
    ["All", all],
    ["the first poster at the left of the first row", first],
  ]
  for (const [name, expected] of down) {
    moveFocus("ArrowDown")
    check(`Down reaches ${name}`, active === expected, label(active))
  }
  check("and never the poster at the far right of that row", active !== farRight, label(active))

  // The grid keeps the navigation it always had: sideways along a row, and a row at a time.
  moveFocus("ArrowRight")
  check("Right walks the first row of posters", active === favorites.cards[1], label(active))
  moveFocus("ArrowRight")
  check("and keeps walking it", active === favorites.cards[2], label(active))
  moveFocus("ArrowDown")
  check("Down moves to the same column of the next row", active === favorites.cards[8], label(active))
  moveFocus("ArrowDown")
  check("and on to the row under it", active === favorites.cards[14], label(active))
  moveFocus("ArrowUp")
  check("Up comes back a row", active === favorites.cards[8], label(active))
  moveFocus("ArrowUp")
  check("and back to the first row", active === favorites.cards[2], label(active))
  moveFocus("ArrowLeft")
  moveFocus("ArrowLeft")
  check("Left walks it back to its first poster", active === first, label(active))

  // Up from the first poster returns to the category the viewer left it from - All, the one the
  // page is showing - and then up the page the way it came down.
  moveFocus("ArrowUp")
  check("Up from the first poster returns to All", active === all, label(active))
  moveFocus("ArrowUp")
  check("Up from All returns to the hero's last action", active === trailers, label(active))
  moveFocus("ArrowUp")
  check("and Up from there walks the hero's actions back", active === favorite, label(active))

  // Sideways inside both rows remains the ordinary row movement.
  placeFocus(play)
  moveFocus("ArrowRight")
  check("Right walks the hero's actions", active === details, label(active))
  moveFocus("ArrowLeft")
  check("and Left walks them back", active === play, label(active))

  // Every category, in the order the page draws them, without skipping one.
  placeFocus(all)
  for (const [name, expected] of [
    ["Movies", movies],
    ["TV Shows", shows],
    ["Episodes", episodes],
    ["Collections", collections],
    ["People", people],
  ] as [string, El][]) {
    moveFocus("ArrowRight")
    check(`Right walks the categories to ${name}`, active === expected, label(active))
  }
  moveFocus("ArrowRight")
  check("and stops at the end of the category row", active === people, label(active))
  moveFocus("ArrowLeft")
  check("Left walks the categories back", active === collections, label(active))

  // Down from a category that is not the last one is the viewer asking for the posters under it:
  // the first poster of the first row, never the next category and never the far-right poster.
  for (const [name, tab] of [
    ["Movies", movies],
    ["Episodes", episodes],
    ["People", people],
  ] as [string, El][]) {
    placeFocus(tab)
    moveFocus("ArrowDown")
    check(`Down from ${name} selects the first poster on the left`, active === first, label(active))
    check(`and not the poster at the far right of the row`, active !== farRight, label(active))
    moveFocus("ArrowUp")
    check(`and Up returns to ${name}`, active === tab, label(active))
  }

  // The exact transition the report named, on its own: a page whose category row has not been
  // walked yet enters it at the category it is showing - All - and never at the one under the hero
  // button the viewer came down from, which is People.
  resetFocusState()
  placeFocus(trailers)
  moveFocus("ArrowDown")
  check("Down from Trailers focuses All", active === all, label(active))
  check("not People", active !== people, label(active))
  check("and not a poster", active !== null && !favorites.cards.includes(active), label(active))

  // A page the viewer has scrolled enters the grid at its first visible row, still at the left.
  clearSeats()
  resetFocusState()
  const scrolled = shell()
  const lower = favoritesPage(scrolled.main, 6, 5)
  scrollPage(scrolled.main, 420)
  noteRoute("/favorites")
  placeFocus(lower.filters[2])
  moveFocus("ArrowDown")
  const expected = lower.cards.find((card) => card.rect.bottom > 8 && card.rect.top < 1080 - 8)
  check("Down from a category enters a scrolled grid at its first visible poster", active === expected, label(active))
  moveFocus("ArrowUp")
  check("and Up from it returns to the category the viewer left", active === lower.filters[2], label(active))
}

/**
 * The Worth watching page as the app draws it: the hero at the top, the heading beside its two type
 * pills, and the filtered poster grid under both.
 *
 * The pills are a deliberate stop between the hero and the cards. The hero's actions are one row,
 * not a stack, and the page owns `.favorites-page`, so the remote's usual shortcut from a hero
 * action to the first card has to be stopped by `data-nav-stop` before it can skip the pills. The
 * row is entered on the pill in force, so the page opens on the type the viewer chose.
 */
function worthPage(main: El, kind: "movies" | "shows") {
  const pageRoot = new El("div", "favorites-page worth-page")
  pageRoot.place(0, 0, 1920, 1080)
  main.add(pageRoot)

  const heroWrap = new El("div", "library-hero")
  pageRoot.add(heroWrap)
  const heroSection = new El("section", "hero stage-copy")
  heroSection.place(40, 0, 1920, 520)
  heroWrap.add(heroSection)
  const copy = new El("div", "hero-copy")
  const actions = new El("div", "actions")
  actions.place(520, 0, 1920, 48)
  const heroId = kind === "movies" ? "M1" : "S1"
  const controls = ["Play", "Details", "Favorite", "Trailers"].map((label, index) => {
    const control = label === "Favorite" || label === "Trailers" ? new El("button", "btn icon-btn") : new El("a", "btn")
    control.text = label
    if (label === "Play") {
      control.className = "btn btn-primary"
      control.attr("href", `/play/${heroId}?resume=1`)
    } else if (label === "Details") {
      control.attr("href", `/item/${heroId}`)
    }
    control.place(522, 48 + index * 160, 140, 48)
    actions.add(control)
    return control
  })
  copy.add(actions)
  heroSection.add(copy)

  const head = new El("header", "page-head library-head worth-head")
  head.place(600, 0, 1920, 100)
  const filterRow = new El("div", "filter-row segmented-pills worth-filter")
    .attr("role", "group")
    .attr("aria-label", "Worth watching filter")
    .attr("data-nav-stop", "true")
    .attr("data-nav-enter", "active")
  filterRow.place(600, 1000, 300, 44)
  const movies = new El("button").attr("aria-pressed", kind === "movies" ? "true" : "false")
  movies.text = "Movies"
  movies.place(604, 1004, 120, 34)
  const shows = new El("button").attr("aria-pressed", kind === "shows" ? "true" : "false")
  shows.text = "TV Shows"
  shows.place(604, 1136, 120, 34)
  filterRow.add(movies, shows)
  head.add(filterRow)
  pageRoot.add(head)

  const board = new El("div", "grid poster size-medium")
  board.place(700, 0, 1920, 3 * (252 + 26))
  const cards = Array.from({ length: 18 }, (_, index) => {
    const column = index % 6
    const row = Math.floor(index / 6)
    const card = new El("a", "card poster").attr("href", `/item/${kind === "movies" ? "M" : "S"}${index + 1}`)
    card.place(700 + row * (252 + 26), 32 + column * (168 + 16), 168, 252)
    board.add(card)
    return card
  })
  pageRoot.add(board)
  return { controls, movies, shows, cards }
}

/**
 * Worth watching's two presses: the hero action reaches the type pills even though the cards are
 * the next band, and the pill reaches the first card of its filtered grid.
 *
 * The page with TV Shows in force matters most: its pill is the second button, so an arrival that
 * answers with the row's first pill would put the viewer on Movies while the page shows TV Shows -
 * and the grid under it would not be the grid the pill chose.
 */
function testWorthFilterWalk() {
  for (const kind of ["movies", "shows"] as const) {
    const name = kind === "movies" ? "Movies" : "TV Shows"
    const otherName = kind === "movies" ? "TV Shows" : "Movies"
    clearSeats()
    resetFocusState()
    const page = shell()
    const worth = worthPage(page.main, kind)
    noteRoute("/worth-watching")
    const [play, , , trailers] = worth.controls
    const pill = kind === "movies" ? worth.movies : worth.shows
    const other = kind === "movies" ? worth.shows : worth.movies
    const first = worth.cards[0]

    // The first and the last action of the row are both on the way down: the stop must answer the
    // same from either end of the row, whatever column the remote remembers there.
    for (const [where, control] of [
      ["first", play],
      ["last", trailers],
    ] as [string, El][]) {
      placeFocus(control)
      moveFocus("ArrowDown")
      check(`Down from the ${where} hero action lands on the active ${name} pill`, active === pill, label(active))
      check(`and not on the ${otherName} pill`, active !== other, label(active))
      moveFocus("ArrowDown")
      check(`Down from the ${where} hero action's pill lands on the first filtered poster`, active === first, label(active))
    }
  }
}


/**
 * The player's subtitle popup as it is drawn: a capped, scrolling `.pop-menu` above the transport,
 * with Off and every track among the style rows, and the chip that opened it in the second row.
 * Rows are 48 high with 8 between them and the popup shows 160 at a time, so a long list has to
 * scroll to keep the row the remote is on visible.
 */
function playerPopup(main: El, labels: string[], currentIndex: number, defaultIndex = -1) {
  const pop = new El("div", "pop-menu")
  pop.place(300, 1200, 360, 160)
  pop.clientHeight = 160
  pop.scrollHeight = labels.length * 56
  const buttons = labels.map((label, index) => {
    const button = new El("button", "")
    button.text = label
    button.place(300 + index * 56, 1210, 340, 48)
    button.offsetTopOverride = index * 56
    if (index === currentIndex) button.attr("data-menu-current", "true")
    if (index === defaultIndex) button.attr("data-menu-default", "true")
    pop.add(button)
    return button
  })
  main.add(pop)
  const transport = new El("div", "transport-secondary")
  const chip = new El("button", "transport-chip")
  chip.text = "Subtitles"
  chip.place(900, 1300, 160, 48)
  const fallback = new El("button", "transport-chip")
  fallback.text = "Speed"
  fallback.place(900, 1480, 120, 48)
  transport.add(chip, fallback)
  main.add(transport)
  return { pop, buttons, chip, fallback }
}

/**
 * The subtitle popup with the remote: it opens on the current choice, walks every row without
 * leaving the popup, scrolls a long list, and hands focus back to the chip that opened it.
 *
 * The reported defect was that the popup opened on the first `aria-pressed` control - the
 * subtitle-size button - so the first OK changed the size of the captions instead of choosing a
 * track. The other half of it was Back: the player answered the keydown but did not claim the
 * native back press or record that it had answered it, so the same press could close the menu and
 * then leave playback. Both are checked here, along with the rows and the scrolling.
 */
function testPlayerPopup() {
  clearSeats()
  resetFocusState()
  const page = shell()
  const popup = playerPopup(page.main, ["Small", "Medium", "Large", "Higher", "Lower", "Off", "English", "Français (Forced) — SDH"], 6, 5)
  noteRoute("/play/MOVIE")
  const options = menuOptions(page.main)
  check("the subtitle popup offers every row it draws", options.length === popup.buttons.length, `${options.length} of ${popup.buttons.length}`)
  check("the popup opens on the current subtitle choice", menuStart(options) === popup.buttons[6], label(menuStart(options)))
  popup.buttons[6].attr("data-menu-current", "false")
  check("and on Off when the remembered track is no longer in the plan", menuStart(options) === popup.buttons[5], label(menuStart(options)))
  popup.buttons[6].attr("data-menu-current", "true")
  placeFocus(popup.buttons[6])
  check("the current row holds the remote", focusedMenuOption(options) === popup.buttons[6], label(focusedMenuOption(options)))
  check("Down walks to the next row", menuStep(options, popup.buttons[6], "ArrowDown") === popup.buttons[7], label(menuStep(options, popup.buttons[6], "ArrowDown")))
  check("Up walks back to Off", menuStep(options, popup.buttons[6], "ArrowUp") === popup.buttons[5], label(menuStep(options, popup.buttons[6], "ArrowUp")))
  check("Up at the first row stays there", menuStep(options, popup.buttons[0], "ArrowUp") === popup.buttons[0], label(menuStep(options, popup.buttons[0], "ArrowUp")))
  check("Down at the last row stays there", menuStep(options, popup.buttons[7], "ArrowDown") === popup.buttons[7], label(menuStep(options, popup.buttons[7], "ArrowDown")))
  check("a lost focus starts again on the current row", menuStep(options, null, "ArrowDown") === popup.buttons[6], label(menuStep(options, null, "ArrowDown")))

  placeFocus(popup.chip)
  check("a control behind the popup is not mistaken for one of its rows", focusedMenuOption(options) === null, label(focusedMenuOption(options)))
  check("and the popup tells its own controls from the player's", insideMenu(popup.buttons[6]) && !insideMenu(popup.chip))

  popup.pop.scrollTop = 0
  revealMenuOption(popup.buttons[6])
  check("moving to Off scrolls it into the popup's window", popup.pop.scrollTop === 232, String(popup.pop.scrollTop))
  revealMenuOption(popup.buttons[7])
  check("and the last row scrolls further", popup.pop.scrollTop === 288, String(popup.pop.scrollTop))
  revealMenuOption(popup.buttons[0])
  check("coming back to the first row scrolls up", popup.pop.scrollTop === 0, String(popup.pop.scrollTop))

  check("the remote returns to the chip that opened the popup", menuReturnTarget(popup.chip, page.main) === popup.chip, label(menuReturnTarget(popup.chip, page.main)))
  popup.chip.connected = false
  check("and to the transport when that chip has gone", menuReturnTarget(popup.chip, page.main) === popup.fallback, label(menuReturnTarget(popup.chip, page.main)))

  const player = readFileSync("src/pages/Player.tsx", "utf8")
  const css = readFileSync("src/styles.css", "utf8")
  check("the open popup claims Back in the shared overlay layer", /ownBack\(\(\) => \{[\s\S]{0,80}?closeMenu\(\)/.test(player), "Player.tsx")
  check(
    "and the keydown path tells the shared layer it answered Back",
    /noteBackKeydown\(\)/.test(player) && /stopImmediatePropagation/.test(player),
    "Player.tsx",
  )
  check(
    "Back closes the popup before the player is left",
    /if \(menuOpen\.current\) \{\s*closeMenu\(\)\s*return\s*\}[\s\S]{0,600}?leave\(\)/.test(player),
    "Player.tsx",
  )
  check(
    "the popup keeps every direction and Tab to itself",
    /const options = menuOptions\(rootRef\.current\)/.test(player) &&
      /key === "ArrowLeft" \|\| key === "ArrowRight" \|\| key === "Tab"/.test(player) &&
      /event\.preventDefault\(\)[\s\S]{0,80}?event\.stopPropagation\(\)/.test(player),
    "Player.tsx",
  )
  check(
    "and OK cannot activate a control behind the popup when focus is lost",
    /\/\/ OK activates the row itself[\s\S]{0,700}?const current = focusedMenuOption\(options\)[\s\S]{0,120}?if \(current\) current\.click\(\)\s*else \{[\s\S]{0,120}?menuStart\(options\)/.test(player),
    "Player.tsx",
  )
  check(
    "focus is restored only after the popup leaves the tree",
    /if \(menu \|\| !restoreMenu\.current\) return/.test(player) && /menuReturnTarget\(menuButton\.current, rootRef\.current\)/.test(player),
    "Player.tsx",
  )
  check(
    "the popup draws Off and every track, marking the current one",
    /subtitleOptions\(plan\.subtitles, subtitleIndex\)/.test(player) &&
      /data-menu-current=\{option\.current \? "true" : undefined\}/.test(player) &&
      /data-menu-default=\{option\.index == null \? "true" : undefined\}/.test(player),
    "Player.tsx",
  )
  check("audio rows keep their own current track", /audioOptions\(plan\.audio, audioIndex\)/.test(player), "Player.tsx")
  check(
    "a title with no subtitle tracks does not offer an empty subtitles menu",
    /plan && plan\.subtitles\.length > 0/.test(player),
    "Player.tsx",
  )
  check(
    "choosing a row applies the subtitle and closes the popup",
    /function chooseSubtitle\(index: number \| null, burn: boolean\)[\s\S]{0,400}?setSubtitleIndex\(index\)[\s\S]{0,80}?closeMenus?\(\)/.test(player) &&
      /onClick=\{\(\) => chooseSubtitle\(option\.index, option\.burn\)\}/.test(player),
    "Player.tsx",
  )
  check(
    "and the chosen track reaches both playback engines",
    /nativePlayer\.subtitle\(\{ url: choice\.src \}\)/.test(player) && /video\.textTracks\[track\]\.mode =/.test(player),
    "Player.tsx",
  )
  check(
    "audio selection still closes and reports to the native player",
    /function chooseAudio\(index: number\)[\s\S]{0,200}?closeMenus?\(\)/.test(player) && /nativePlayer\s*\.\s*selectAudio\(\{ ordinal \}\)/.test(player),
    "Player.tsx",
  )
  check(
    "the popup scrolls and long names wrap",
    /\.pop-menu \{[^}]*overflow: auto/.test(css) && /\.pop-menu \{[^}]*overflow-wrap: anywhere/.test(css),
    "styles.css",
  )

  // The shared Back layer, exercised the way the player uses it: the open popup claims the native
  // press, and a keydown that has already answered it keeps the native echo from being acted on
  // again. That echo was the second half of the reported defect - one press closed the menu and
  // then left playback.
  let closed = 0
  const release = ownBack(() => {
    closed += 1
    return true
  })
  check("an open popup claims the native Back press", takeBack() === true && closed === 1)
  release()
  noteBackKeydown()
  let echoed = 0
  const releaseEcho = ownBack(() => {
    echoed += 1
    return true
  })
  check("the native echo of a Back already answered is not acted on again", takeBack() === true && echoed === 0)
  releaseEcho()
  run(300)
  const releaseLater = ownBack(() => {
    closed += 1
    return true
  })
  check("and a later press is answered by the popup again", takeBack() === true && closed === 2)
  releaseLater()
}




/**
 * A settings row as the page draws it: one `.settings-row` band with unlike controls on its line.
 * The controls are placed individually so a check can speak about their columns; the
 * `.settings-choice` wrappers are the real control groups, but they are not bands of their own -
 * the row is what the navigation engine sees.
 */
interface SettingsLine {
  id: string
  top: number
  el: El
  controls: El[]
}

function settingsLine(main: El, id: string, top: number): SettingsLine {
  const el = new El("div", "settings-row settings-rows").attr("data-row", id)
  el.place(top, 100, 1280, 72)
  const line: SettingsLine = { id, top, el, controls: [] }
  main.add(el)
  return line
}

function settingsChoice(line: SettingsLine, key: string, labels: string[], selected: number, left: number, gap = 90, width = 80) {
  const group = new El("div", "settings-choice").attr("data-key", key)
  const buttons = labels.map((label, index) => {
    const button = new El("button", "btn tiny")
    button.text = label
    button.place(line.top + 14, left + index * gap, width, 44)
    button.attr("data-choice", "")
    button.attr("data-key", key)
    button.attr("data-value", label)
    if (index === selected) button.attr("aria-pressed", "true")
    group.add(button)
    line.controls.push(button)
    return button
  })
  line.el.add(group)
  return buttons
}

function settingsMove(line: SettingsLine, left: number) {
  const group = new El("div", "settings-choice settings-move")
  const up = new El("button", "btn tiny").attr("data-move", "-1").attr("data-row", line.id)
  const down = new El("button", "btn tiny").attr("data-move", "1").attr("data-row", line.id)
  up.text = "↑"
  down.text = "↓"
  up.place(line.top + 14, left, 80, 44)
  down.place(line.top + 14, left + 90, 80, 44)
  group.add(up, down)
  line.el.add(group)
  line.controls.push(up, down)
  return { up, down }
}

function settingsSwitch(line: SettingsLine, key: string, left = 800) {
  const holder = new El("label", "switch")
  const input = new El("input", "").attr("type", "checkbox").attr("data-key", key)
  input.place(line.top + 20, left, 44, 30)
  holder.add(input)
  line.el.add(holder)
  line.controls.push(input)
  return input
}

function settingsButton(line: SettingsLine, label: string, action: string, left: number, width = 160) {
  const button = new El("button", "btn")
  button.text = label
  button.attr("data-action", action)
  button.place(line.top + 14, left, width, 44)
  line.el.add(button)
  line.controls.push(button)
  return button
}

function settingsStepper(line: SettingsLine, key: string, left: number) {
  const group = new El("div", "settings-stepper")
  const minus = new El("button", "btn tiny").attr("data-step", "-1").attr("data-key", key)
  const plus = new El("button", "btn tiny").attr("data-step", "1").attr("data-key", key)
  minus.text = "−"
  plus.text = "+"
  minus.place(line.top + 14, left, 60, 44)
  plus.place(line.top + 14, left + 120, 60, 44)
  group.add(minus, plus)
  line.el.add(group)
  line.controls.push(minus, plus)
  return { minus, plus }
}

function settingsPick(line: SettingsLine, key: string, left: number) {
  const trigger = new El("button", "settings-value").attr("data-action", "pick").attr("data-key", key)
  trigger.text = "Open"
  trigger.place(line.top + 14, left, 260, 44)
  line.el.add(trigger)
  line.controls.push(trigger)
  return trigger
}


/**
 * Settings with the remote: a Customize page made of nested, multi-control rows, and enough of the
 * other sections to prove the same model reaches them.
 *
 * The reported defect was that Left and Right were kept by the controls themselves. A choice moved
 * its value instead of letting the viewer look at the options; a stepper never let focus reach the
 * increase button; and a move control reordered the row instead of moving to its other button, so
 * the down button could not be reached at all by the D-pad and the row jumped while navigating.
 * These checks walk the row, activate with OK, and verify the rows below keep a sensible column.
 */
function testSettingsNavigation() {
  clearSeats()
  resetFocusState()
  const page = shell()
  const main = page.main
  main.classList.add("settings")
  const state = {
    hero: true,
    libraryShape: "Poster",
    posterSize: "Medium",
    visible: "Show",
    shape: "Poster",
    rewind: 10,
    order: [] as string[],
    actions: [] as string[],
  }
  const lines: SettingsLine[] = []
  const byKey = new Map<string, El[]>()
  const rowByButton = new Map<El, SettingsLine>()
  const remember = (key: string, buttons: El[]) => byKey.set(key, buttons)

  const head = new El("header", "settings-head")
  head.place(60, 100, 1280, 60)
  const back = new El("button", "settings-back")
  back.text = "Settings"
  back.place(70, 100, 120, 44)
  head.add(back)
  main.add(head)

  const featured = settingsLine(main, "featured", 120)
  lines.push(featured)
  const heroSwitch = settingsSwitch(featured, "hero")

  const library = settingsLine(main, "library", 200)
  lines.push(library)
  const libraryShapes = settingsChoice(library, "libraryShape", ["Poster", "Landscape"], 0, 600)
  remember("libraryShape", libraryShapes)

  const homeLine = (id: string, top: number) => {
    const line = settingsLine(main, id, top)
    lines.push(line)
    const visible = settingsChoice(line, `${id}.visible`, ["Show", "Hide"], 0, 450)
    const shape = settingsChoice(line, `${id}.shape`, ["Poster", "Landscape"], 0, 650)
    const move = settingsMove(line, 850)
    remember(`${id}.visible`, visible)
    remember(`${id}.shape`, shape)
    rowByButton.set(move.up, line)
    rowByButton.set(move.down, line)
    return { line, visible, shape, ...move }
  }
  const a = homeLine("home-a", 300)
  const b = homeLine("home-b", 380)
  const c = homeLine("home-c", 460)

  const poster = settingsLine(main, "poster", 540)
  lines.push(poster)
  const posterSizes = settingsChoice(poster, "posterSize", ["Small", "Medium", "Large"], 1, 600)
  remember("posterSize", posterSizes)

  const homeSize = settingsLine(main, "home-size", 620)
  lines.push(homeSize)
  const homeSizes = settingsChoice(homeSize, "home-size", ["Small", "Medium", "Large"], 1, 600)
  remember("home-size", homeSizes)

  const nav = settingsLine(main, "nav-a", 700)
  lines.push(nav)
  const navVisible = settingsChoice(nav, "nav-a.visible", ["Show", "Hide"], 0, 500)
  const navMove = settingsMove(nav, 700)
  remember("nav-a.visible", navVisible)
  rowByButton.set(navMove.up, nav)
  rowByButton.set(navMove.down, nav)

  const titles = settingsLine(main, "titles", 780)
  lines.push(titles)
  settingsSwitch(titles, "titles")

  const logo = settingsLine(main, "logo", 860)
  lines.push(logo)
  settingsSwitch(logo, "logo")

  const ratings = settingsLine(main, "ratings", 940)
  lines.push(ratings)
  const ratingsPick = settingsPick(ratings, "ratings", 750)

  const playback = settingsLine(main, "playback", 1020)
  lines.push(playback)
  const rewind = settingsStepper(playback, "rewind", 700)

  const server = new El("div", "actions")
  server.place(1100, 100, 1280, 72)
  const serverButtons = ["Test connection", "Sign out", "Forget server"].map((label, index) => {
    const button = new El("button", "btn")
    button.text = label
    button.attr("data-action", label.toLowerCase().replace(/\s+/g, "-"))
    button.place(1114, 400 + index * 180, 160, 44)
    server.add(button)
    return button
  })
  main.add(server)

  const about = settingsLine(main, "about", 1180)
  lines.push(about)
  const aboutButton = settingsButton(about, "Check for updates", "update", 700, 220)
  state.order = lines.filter((line) => line.id.startsWith("home-") && line.id !== "home-size").map((line) => line.id)

  function shiftRects(dy: number) {
    visit(main, (node) => {
      node.rect = { ...node.rect, top: node.rect.top - dy, bottom: node.rect.bottom - dy }
    })
  }

  function sync(before: number) {
    const dy = main.scrollTop - before
    if (dy !== 0) shiftRects(dy)
  }

  function focus(node: El) {
    const before = main.scrollTop
    placeFocus(node)
    sync(before)
  }

  function step(key: string) {
    const before = main.scrollTop
    moveFocus(key)
    sync(before)
  }

  function resetViewport() {
    if (!main.scrollTop) return
    shiftRects(-main.scrollTop)
    main.scrollTop = 0
  }

  function reorder(button: El, delta: number) {
    const row = rowByButton.get(button)
    if (!row) return
    const index = lines.indexOf(row)
    const target = lines[index + delta]
    if (!target) return
    const rowTop = row.top
    const targetTop = target.top
    const moveLine = (line: SettingsLine, top: number) => {
      const dy = top - line.top
      line.top = top
      line.el.rect = { ...line.el.rect, top: top, bottom: top + line.el.rect.height }
      for (const control of line.controls) {
        control.rect = { ...control.rect, top: control.rect.top + dy, bottom: control.rect.bottom + dy }
      }
    }
    moveLine(row, targetTop)
    moveLine(target, rowTop)
    lines[index] = target
    lines[index + delta] = row
    const at = main.children.indexOf(row.el)
    const other = main.children.indexOf(target.el)
    main.children[at] = target.el
    main.children[other] = row.el
    state.order = lines.filter((line) => line.id.startsWith("home-") && line.id !== "home-size").map((line) => line.id)
    window.requestAnimationFrame(() => {
      if (button.isConnected) placeFocus(button)
    })
  }

  function onClick(event: Event) {
    const target = event.target
    if (!(target instanceof El)) return
    const key = target.getAttribute("data-key") || ""
    const value = target.getAttribute("data-value")
    if (target.tagName === "INPUT" && key === "hero") {
      state.hero = !state.hero
      return
    }
    if (value != null && key) {
      if (key === "libraryShape") state.libraryShape = value
      else if (key === "posterSize") state.posterSize = value
      else if (key === "home-a.visible") state.visible = value
      else if (key === "home-a.shape") state.shape = value
      for (const sibling of byKey.get(key) || []) sibling.attr("aria-pressed", sibling === target ? "true" : "false")
      return
    }
    const increment = target.getAttribute("data-step")
    if (increment) {
      state.rewind += Number(increment)
      return
    }
    const move = target.getAttribute("data-move")
    if (move) {
      reorder(target, Number(move))
      return
    }
    const action = target.getAttribute("data-action")
    if (action) state.actions.push(action)
  }
  window.addEventListener("click", onClick)
  noteRoute("/settings/customize")
  // A Customize row is one line of controls: every option and both move buttons are stops.
  focus(a.visible[0])
  const right = [a.visible[1], a.shape[0], a.shape[1], a.up, a.down]
  for (const expected of right) {
    step("ArrowRight")
    check(`Right reaches ${expected.text} in the Home row`, active === expected, label(active))
  }
  step("ArrowRight")
  check("Right stays at the end of the row", active === a.down, label(active))
  check("browsing the row changed no setting", state.visible === "Show" && state.shape === "Poster")
  for (let press = 0; press < 5; press += 1) step("ArrowLeft")
  check("Left walks the row back to its first control", active === a.visible[0], label(active))

  // Up from the first row reaches the section's Back chip, and Down comes back to the row. The
  // Back chip is also the section's way out to the rail; the settings rows above keep their Left
  // for their own values.
  focus(heroSwitch)
  step("ArrowUp")
  check("Up from the first row reaches the Back chip", active === back, label(active))
  step("ArrowLeft")
  check("Left from the Back chip reaches the rail", active === page.rail, label(active))
  step("ArrowRight")
  check("Right from the rail returns to the Back chip", active === back, label(active))
  step("ArrowDown")
  check("and Down comes back to the first row", active === heroSwitch, label(active))

  // Down and Up land on the control at the same horizontal position, not at a fixed ordinal.
  focus(a.visible[0])
  step("ArrowDown")
  check("Down keeps the visibility column", active === b.visible[0], label(active))
  focus(a.shape[0])
  step("ArrowDown")
  check("Down keeps the shape column", active === b.shape[0], label(active))
  focus(a.shape[1])
  step("ArrowDown")
  check("and the other shape column", active === b.shape[1], label(active))
  focus(a.down)
  step("ArrowDown")
  check("and the move-down column", active === b.down, label(active))
  step("ArrowUp")
  check("Up comes back to the same move-down control", active === a.down, label(active))
  focus(a.shape[0])
  step("ArrowUp")
  check(
    "Up enters the row above at its horizontal position rather than its first control",
    active !== null && [libraryShapes[0], libraryShapes[1]].includes(active),
    label(active),
  )

  // Library shape is the other two-option segmented control above the Home rows.
  focus(libraryShapes[0])
  step("ArrowRight")
  check("Right walks the library shape to Landscape", active === libraryShapes[1], label(active))
  step("ArrowLeft")
  check("and Left walks it back", active === libraryShapes[0], label(active))

  // The three poster sizes are three controls of the same row, all reachable in order.
  focus(posterSizes[0])
  step("ArrowRight")
  check("Right walks the poster sizes to Medium", active === posterSizes[1], label(active))
  step("ArrowRight")
  check("and on to Large", active === posterSizes[2], label(active))
  step("ArrowRight")
  check("and stops at the last size", active === posterSizes[2], label(active))
  step("ArrowLeft")
  check("Left walks the sizes back", active === posterSizes[1], label(active))

  // OK activates a switch in place and the checkbox keeps the focus.
  focus(heroSwitch)
  activate(heroSwitch)
  check("OK flips the focused switch", state.hero === false, String(state.hero))
  check("and the switch keeps the focus", active === heroSwitch, label(active))

  // OK is what applies a choice, and the focused control keeps the focus.
  focus(a.visible[1])
  activate(a.visible[1])
  check("OK applies the focused visibility choice", state.visible === "Hide", state.visible)
  check("the chosen option is the one marked", a.visible[1].getAttribute("aria-pressed") === "true")
  check("and the focus stays on it", active === a.visible[1], label(active))
  focus(a.shape[1])
  activate(a.shape[1])
  check("OK applies the focused shape choice", state.shape === "Landscape", state.shape)
  focus(posterSizes[2])
  activate(posterSizes[2])
  check("OK applies the focused poster size", state.posterSize === "Large", state.posterSize)
  check("and the focus stays on the size that was chosen", active === posterSizes[2], label(active))

  // The stepper's increase button is now a stop of its own; OK, not walking, changes the value.
  focus(rewind.minus)
  step("ArrowRight")
  check("Right reaches the increase button", active === rewind.plus, label(active))
  step("ArrowRight")
  check("and stays there at the end of the row", active === rewind.plus, label(active))
  const beforeRewind = state.rewind
  activate(rewind.plus)
  check("OK steps the value", state.rewind === beforeRewind + 1, String(state.rewind))
  check("and keeps the increase button focused", active === rewind.plus, label(active))

  // A picker alone on its row leaves Left to the row walk and the rail; Right still steps it.
  let picked = 0
  const releasePick = ownArrows(ratingsPick, (key) => {
    if (key !== "ArrowRight") return false
    picked += 1
    return true
  })
  focus(ratingsPick)
  step("ArrowLeft")
  check("Left from a picker at the edge of its row enters the rail", active === page.rail, label(active))
  step("ArrowRight")
  check("Right from the rail returns to the picker", active === ratingsPick, label(active))
  step("ArrowRight")
  check(
    "and Right still steps the picker",
    active === ratingsPick && picked === 1,
    `${label(active)}, ${picked} step(s)`,
  )
  releasePick()

  // A move button is reached with Left/Right and applied with OK; the row does not jump while
  // the viewer is walking to it.
  focus(a.down)
  const beforeOrder = state.order.join(",")
  activate(a.down)
  run(20)
  check("OK moves the row down its list", state.order[0] === "home-b" && state.order[1] === "home-a", state.order.join(","))
  check("the row had not moved while the viewer walked to the button", beforeOrder === "home-a,home-b,home-c", beforeOrder)
  check("and focus stays on the move button after the row changes places", active === a.down, label(active))

  // The bottom of the page scrolls to the focused row, and the other sections are reached by the
  // same Up/Down and Left/Right rules.
  resetViewport()
  focus(ratingsPick)
  const beforeScroll = main.scrollTop
  step("ArrowDown")
  check("Down reaches the playback stepper", active === rewind.minus || active === rewind.plus, label(active))
  check("and the page scrolls to keep it visible", main.scrollTop > beforeScroll, `${beforeScroll} -> ${main.scrollTop}`)
  const stepperRect = active.getBoundingClientRect()
  check(
    "the focused stepper control is inside the page window",
    stepperRect.top >= 0 && stepperRect.bottom <= 1080,
    `${stepperRect.top}..${stepperRect.bottom}`,
  )
  step("ArrowDown")
  check("Down reaches the Server actions", active !== null && serverButtons.includes(active), label(active))
  const serverRect = active.getBoundingClientRect()
  check(
    "and that action is inside the page window",
    serverRect.top >= 0 && serverRect.bottom <= 1080,
    `${serverRect.top}..${serverRect.bottom}`,
  )
  step("ArrowDown")
  check("Down reaches the About action", active === aboutButton, label(active))
  const aboutRect = aboutButton.getBoundingClientRect()
  check(
    "the About row is scrolled fully into view",
    aboutRect.top >= 0 && aboutRect.bottom <= 1080,
    `${aboutRect.top}..${aboutRect.bottom}`,
  )
  step("ArrowUp")
  check("Up comes back to the Server actions", active !== null && serverButtons.includes(active), label(active))

  // The rows with a single control are not a dead end either: their buttons are still stops.
  focus(serverButtons[0])
  step("ArrowRight")
  check("Right walks the Server actions", active === serverButtons[1], label(active))
  step("ArrowRight")
  check("and the last one", active === serverButtons[2], label(active))
  step("ArrowRight")
  check("and stops at the end of that row", active === serverButtons[2], label(active))
  step("ArrowLeft")
  check("Left walks them back", active === serverButtons[1], label(active))
  activate(serverButtons[1])
  check("OK activates the focused Server action", state.actions.includes("sign-out"), state.actions.join(","))

  // The wiring behind the checks above: the three multi-control rows are ordinary controls now,
  // and the section's Back owns the press itself.
  const settings = readFileSync("src/pages/Settings.tsx", "utf8")
  const controls = readFileSync("src/components/SettingsControls.tsx", "utf8")
  const remote = readFileSync("src/lib/remote.ts", "utf8")
  const css = readFileSync("src/styles.css", "utf8")
  check(
    "choices, steppers and move buttons leave Left and Right to the focus walk",
    (controls.match(/useArrows</g) || []).length === 3,
    `${(controls.match(/useArrows</g) || []).length} registrations`,
  )
  const switchBody = controls.slice(controls.indexOf("export function Switch"), controls.indexOf("export function Choice"))
  const pickBody = controls.slice(controls.indexOf("export function Pick"), controls.indexOf("export function MoveControl"))
  check(
    "a switch and a picker leave Left to the row walk",
    /if \(key !== "ArrowRight"\) return false/.test(switchBody) &&
      /if \(key !== "ArrowRight"\) return false/.test(pickBody),
    "SettingsControls.tsx",
  )
  check(
    "a moved row hands the remote back to the same button",
    /function move\(button: HTMLButtonElement, delta: number\)[\s\S]{0,220}?placeFocus\(button\)/.test(controls),
    "SettingsControls.tsx",
  )
  check(
    "Back from a section returns to the Settings list",
    /function backToSettings\(\) \{\s*navigate\("\/settings", \{ replace: true \}\)\s*\}/.test(settings) &&
      /ownBack\(\(\) => \{[\s\S]{0,320}?noteBackKeydown\(\)[\s\S]{0,80}?backToSettings\(\)/.test(settings) &&
      /onClick=\{backToSettings\}/.test(settings),
    "Settings.tsx",
  )
  check(
    "a section opens on its first enabled control",
    /\.settings-section button:not\(\[disabled\]\), \.settings-section input:not\(\[disabled\]\)/.test(settings),
    "Settings.tsx",
  )
  // The About button only: a disabled control elsewhere in Settings is not this check's business.
  const updateAt = settings.indexOf("aria-disabled={updateBusy}")
  const updateButton = settings.slice(Math.max(0, updateAt - 200), updateAt + 600)
  check(
    "a busy update button stays in the focus order",
    /const updateBusy = Boolean\(updating\) \|\| checking/.test(settings) &&
      updateButton.includes("aria-disabled={updateBusy}") &&
      !/\sdisabled=\{/.test(updateButton) &&
      /if \(updatePress\.current \|\| updateBusy\) return/.test(settings),
    "Settings.tsx",
  )
  check("and the busy state is drawn", /\.settings \.btn\[aria-disabled="true"\]/.test(css), "styles.css")
  check(
    "a selector opens on its chosen value and gives the remote back when it closes",
    /const selected = list\?\.querySelector<HTMLElement>\('button\[aria-pressed="true"\]'\)/.test(controls) &&
      /if \(selected\) placeFocus\(selected\)/.test(controls) &&
      /if \(lost && trigger\.current\) placeFocus\(trigger\.current\)/.test(controls),
    "SettingsControls.tsx",
  )
  check(
    "a settings row is entered at the control in the same column",
    /band\.classList\.contains\("settings-row"\)/.test(remote),
    "remote.ts",
  )
  check(
    "and the whole row is kept in view",
    /node\.closest<HTMLElement>\("\.settings-row"\)/.test(remote),
    "remote.ts",
  )
  check(
    "a section's Back chip is part of the same row walk",
    /\.settings-head/.test(remote) && /band\.classList\.contains\("settings-head"\)/.test(remote),
    "remote.ts",
  )
}

/** The Settings landing page: one card per category, in a list the remote walks. */
function settingsCards(main: El) {
  main.classList.add("settings")
  const menu = new El("nav", "settings-menu")
  const names = ["Customize", "Appearance", "Playback", "Server", "About"]
  const cards = names.map((name, index) => {
    const card = new El("a", "settings-card").attr("href", `/settings/${name.toLowerCase()}`)
    card.text = name
    card.place(200 + index * 90, 100, 860, 72)
    menu.add(card)
    return card
  })
  main.add(menu)
  return cards
}

/**
 * The redesigned Home & layout page as the remote meets it: a tab bar over the sections, the
 * settings rows under it, and the compact rows - one Home row or one top-bar destination - each a
 * single line of a shape, a size, the move buttons and a switch.
 *
 * What is checked is the page's shape rather than its markup. Up and Down move a line at a time and
 * keep the column, Left and Right walk the controls drawn on the line without leaving it, and Up
 * from the page arrives on the tab that is in force rather than on the tab nearest the control the
 * viewer left. The switch at the end of the line is the one that used to take the sideways press for
 * itself: it turned its own row off instead of handing the remote back.
 */
function testCompactLayoutWalk() {
  clearSeats()
  resetFocusState()
  const { main, rail } = shell()
  main.classList.add("settings")

  /** A control's own name, so a failure says which control the remote actually landed on. */
  const named = (node: El | null) => (node ? node.getAttribute("data-name") || label(node) : "nothing")

  const head = new El("header", "settings-head")
  head.place(40, 100, 1280, 50)
  const back = new El("button", "settings-back").attr("data-name", "back")
  back.text = "Settings"
  back.place(50, 100, 120, 44)
  head.add(back)
  main.add(head)

  const tabBar = new El("nav", "settings-tabs").attr("role", "tablist")
  tabBar.place(110, 100, 900, 44)
  const addTab = (name: string, text: string, left: number, width: number, selected = false) => {
    const button = new El("button", "settings-tab").attr("data-name", name).attr("role", "tab")
    button.text = text
    button.attr("aria-selected", selected ? "true" : "false")
    button.place(114, left, width, 40)
    tabBar.add(button)
    return button
  }
  const homeTab = addTab("tab:home", "Home Experience", 100, 180)
  const lookTab = addTab("tab:appearance", "Appearance", 300, 150, true)
  const navTab = addTab("tab:navigation", "Navigation", 470, 150)
  main.add(tabBar)

  // The first setting's control sits at the right of the page, so the tab nearest it is the last
  // one: a page whose Up answered by column would open on Navigation instead of the section the
  // viewer is reading.
  const featured = new El("div", "settings-row").attr("data-name", "featured-row")
  featured.place(170, 100, 1200, 70)
  const featuredFace = new El("label", "switch")
  const featuredSwitch = new El("input", "").attr("type", "checkbox").attr("data-name", "featured")
  featuredSwitch.place(190, 690, 44, 30)
  featuredFace.add(featuredSwitch)
  featured.add(featuredFace)
  main.add(featured)

  const hero = new El("div", "settings-row").attr("data-name", "hero-row")
  hero.place(250, 100, 1200, 70)
  const beats = [10, 15, 20, 30].map((seconds, index) => {
    const button = new El("button", "btn tiny").attr("data-name", `beat:${seconds}`)
    button.text = `${seconds} s`
    button.place(264, 600 + index * 90, 80, 44)
    hero.add(button)
    return button
  })
  main.add(hero)

  // The row directly over the compact list, with its two options on the right of the page as Home
  // opening draws them: Down from here has a column to keep, and the first control it could land
  // on is the wrong answer.
  const opening = new El("div", "settings-row").attr("data-name", "opening-row")
  opening.place(310, 100, 1200, 70)
  const cinema = new El("button", "btn tiny").attr("data-name", "opening:cinema")
  cinema.text = "Cinema"
  cinema.place(324, 1100, 90, 44)
  const compact = new El("button", "btn tiny").attr("data-name", "opening:compact")
  compact.text = "Compact"
  compact.place(324, 1200, 100, 44)
  opening.add(cinema, compact)
  main.add(opening)

  /**
   * One compact row as "Size each row" draws it: shape, size, the move buttons and the switch are
   * eight controls on one line. They are placed one by one so a check can speak about a column.
   */
  function compactRow(id: string, top: number) {
    const row = new El("div", "row-item").attr("data-name", `row:${id}`)
    row.place(top, 100, 1200, 50)
    const control = (name: string, text: string, left: number, width: number) => {
      const button = new El("button", "btn tiny").attr("data-name", `${id}:${name}`)
      button.text = text
      button.place(top + 4, left, width, 44)
      row.add(button)
      return button
    }
    const poster = control("poster", "Poster", 600, 80)
    const landscape = control("landscape", "Landscape", 690, 100)
    const small = control("small", "Small", 800, 80)
    const medium = control("medium", "Medium", 890, 80)
    const large = control("large", "Large", 980, 80)
    const up = control("up", "↑", 1070, 44)
    const down = control("down", "↓", 1130, 44)
    const face = new El("label", "switch")
    const toggle = new El("input", "").attr("type", "checkbox").attr("data-name", `${id}:switch`)
    toggle.place(top + 10, 1180, 44, 30)
    face.add(toggle)
    row.add(face)
    main.add(row)
    return { row, face, poster, toggle, controls: [poster, landscape, small, medium, large, up, down, toggle] }
  }
  const episodes = compactRow("episodes", 380)
  const movies = compactRow("movies", 440)
  const nextUp = compactRow("next", 500)

  const actions = new El("div", "actions")
  actions.place(570, 100, 400, 70)
  const sizes = new El("button", "btn tiny").attr("data-name", "size-each-row")
  sizes.text = "Size each row"
  sizes.place(584, 100, 160, 44)
  actions.add(sizes)
  main.add(actions)

  // ------------------------------------------------------------------ the tab bar
  // The section in force is the second tab and the control left is beside the last one, so a page
  // whose Up answered by column would open Navigation and one that answered by ordinal would open
  // Home Experience. Neither is the section the viewer is reading.
  placeFocus(featuredSwitch)
  moveFocus("ArrowUp")
  check(
    "Up from the page lands on the tab that is in force, not the one nearest the control left",
    active === lookTab,
    named(active),
  )
  moveFocus("ArrowRight")
  check("Left and Right walk the tabs beside it", active === navTab, named(active))
  moveFocus("ArrowRight")
  check("where the last tab spends the press rather than wrapping to the first", active === navTab, named(active))
  moveFocus("ArrowLeft")
  check("and Left comes back along the same row", active === lookTab, named(active))
  moveFocus("ArrowLeft")
  check("to the first section", active === homeTab, named(active))
  moveFocus("ArrowLeft")
  check("Left at the first tab enters the rail", active === rail, named(active))
  moveFocus("ArrowRight")
  check("Right returns to that tab", active === homeTab, named(active))

  // ------------------------------------------------------- settings rows and compact rows
  moveFocus("ArrowDown")
  check("Down from the tab bar enters the page's first setting", active === featuredSwitch, named(active))
  moveFocus("ArrowDown")
  check("and the next Down reaches the row under it, at the column it was left in", active === beats[1], named(active))
  moveFocus("ArrowDown")
  check("and the row under that is the one over the compact list", opening.contains(active), named(active))

  placeFocus(compact)
  moveFocus("ArrowDown")
  check(
    "a compact row is entered at the column the viewer came from, not at its first control",
    active === episodes.toggle,
    named(active),
  )

  placeFocus(episodes.poster)
  moveFocus("ArrowDown")
  check("a compact row keeps the column it was left in", active === movies.poster, named(active))
  moveFocus("ArrowDown")
  check("and the next Down is the row after it", active === nextUp.poster, named(active))
  moveFocus("ArrowDown")
  check("down off the last row is the button beneath the list", active === sizes, named(active))
  moveFocus("ArrowUp")
  check("and Up returns to the row it left", nextUp.row.contains(active), named(active))
  moveFocus("ArrowUp")
  moveFocus("ArrowUp")
  check("Up walks the compact rows back the same way", active === episodes.poster, named(active))
  moveFocus("ArrowUp")
  check("and out of the list to the settings row above it", opening.contains(active), named(active))

  // ------------------------------------------------------------- one line, end to end
  placeFocus(episodes.poster)
  const rightWalk: string[] = []
  for (let step = 1; step < episodes.controls.length; step += 1) {
    moveFocus("ArrowRight")
    rightWalk.push(`${named(active)}${active === episodes.controls[step] ? "" : " !"}`)
  }
  check(
    "Left and Right walk a compact row's eight controls in the order they are drawn",
    rightWalk.every((entry) => !entry.endsWith("!")),
    rightWalk.join(" → "),
  )
  const leftWalk: string[] = []
  for (let step = episodes.controls.length - 2; step >= 0; step -= 1) {
    moveFocus("ArrowLeft")
    leftWalk.push(`${named(active)}${active === episodes.controls[step] ? "" : " !"}`)
  }
  check(
    "and Left walks them all the way back to the shape it started on",
    leftWalk.every((entry) => !entry.endsWith("!")),
    leftWalk.join(" → "),
  )
  moveFocus("ArrowLeft")
  check("Left at the first control of a line enters the rail", active === rail, named(active))
  moveFocus("ArrowRight")
  check("and Right returns to that control", active === episodes.poster, named(active))

  // A switch registers its own Left/Right - Left is off, Right is on. On a compact row that would
  // take the press away from the line: the viewer could walk right onto it and never walk back.
  let rowToggles = 0
  const releaseRow = ownArrows(episodes.face, () => {
    rowToggles += 1
    return true
  })
  placeFocus(episodes.toggle)
  moveFocus("ArrowLeft")
  check(
    "a switch on a compact row hands Left to the walk instead of turning its own row off",
    active === episodes.controls[6] && rowToggles === 0,
    `${named(active)}, ${rowToggles} toggle(s)`,
  )
  moveFocus("ArrowRight")
  moveFocus("ArrowRight")
  check(
    "and at the end of the line the press is spent there rather than leaving the row",
    active === episodes.toggle && rowToggles === 0,
    `${named(active)}, ${rowToggles} toggle(s)`,
  )
  releaseRow()

  // A switch alone on its settings row: Left is the row's way out to the navigation; Right still
  // flips it in place.
  let lone = 0
  const releaseLone = ownArrows(featuredFace, (key) => {
    if (key !== "ArrowRight") return false
    lone += 1
    return true
  })
  placeFocus(featuredSwitch)
  moveFocus("ArrowLeft")
  check("Left from a switch alone on its row enters the rail", active === rail, named(active))
  moveFocus("ArrowRight")
  check("Right from the rail returns to the switch", active === featuredSwitch, named(active))
  moveFocus("ArrowRight")
  check(
    "and Right still flips the switch itself",
    active === featuredSwitch && lone === 1,
    `${named(active)}, ${lone} toggle(s)`,
  )
  releaseLone()
}

/**
 * The Settings landing is a menu of destinations, not a settings line: Left from its first card
 * reaches the navigation, and Right from the rail returns to that card. The viewer must not need
 * a trip Back to the landing to reach the rail.
 */
function testSettingsLandingRail() {
  clearSeats()
  resetFocusState()
  const page = shell()
  const cards = settingsCards(page.main)
  noteRoute("/settings")
  placeFocus(cards[0])
  moveFocus("ArrowLeft")
  check("Left from the first Settings card reaches the rail", active === page.rail, label(active))
  moveFocus("ArrowRight")
  check("Right from the rail returns to that Settings card", active === cards[0], label(active))
}

/**
 * Back from a section returns to the Settings list with the remote on the category that opened
 * it. The old handler was `navigate(-1)`, which left Settings entirely for a section opened from a
 * deep link or after a reload; the section now owns the press and names its parent route.
 */
function testSettingsBack() {
  clearSeats()
  resetFocusState()
  const landing = shell()
  const cards = settingsCards(landing.main)
  noteRoute("/settings")
  placeFocus(cards[0])
  moveFocus("ArrowDown")
  check("Down walks the Settings categories", active === cards[1], label(active))
  moveFocus("ArrowUp")
  check("and Up walks them back", active === cards[0], label(active))
  placeFocus(cards[0])
  activate(cards[0])

  const section = shell()
  section.main.classList.add("settings")
  const line = settingsLine(section.main, "featured", 120)
  settingsSwitch(line, "hero")
  noteRoute("/settings/customize")

  let returned = false
  const release = ownBack(() => {
    returned = true
    return true
  })
  check("a Settings section claims Back before the app", takeBack() === true && returned)
  release()

  // A Favorites category is a screen with an address of its own: `/favorites/movies` is Movies and
  // `/favorites` is the whole shelf, so Back from a category is the history step back to the shelf
  // - the browser's Back button, a remote's Back key and Android's all end a screen the same way.
  // It used to be a piece of state that claimed the Back key: that returned the remote to the shelf
  // but left the address on `/favorites`, so a browser's Back button left Favorites entirely for
  // whatever page came before it, and a title opened from a category came back to All.
  const favoritesSource = readFileSync("src/pages/Favorites.tsx", "utf8")
  const appSource = readFileSync("src/App.tsx", "utf8")
  check(
    "a favorites category is a route of its own, so Back returns to the shelf it narrows",
    /useParams\(\)/.test(favoritesSource) &&
      /navigate\(`\/favorites\/\$\{next\}`/.test(favoritesSource) &&
      /navigate\("\/favorites", \{ replace: true \}\)/.test(favoritesSource) &&
      /path="\/favorites\/:category\?"/.test(appSource),
    "Favorites.tsx, App.tsx",
  )
  check(
    "and a category opens and closes like a screen: at the column's top, before the paint, with the ring on the category showing",
    /useLayoutEffect\(\(\) => \{[\s\S]{0,220}?openAtTop\(\)[\s\S]{0,400}?placeFocus\(button\)[\s\S]{0,60}?\}, \[category\]\)/.test(
      favoritesSource,
    ),
    "Favorites.tsx",
  )

  const back = shell()
  const again = settingsCards(back.main)
  noteRoute("/settings")
  let gaveUp = false
  const cancel = restoreSeat("/settings", false, () => {
    gaveUp = true
  })
  run(100)
  check("Back returns focus to the category the section was opened from", active === again[0], label(active))
  check("and the generic landing was not needed", !gaveUp)
  cancel()
}









/**
 * The season page's episode row with the remote walking it: the row itself is what has to
 * scroll, and the episode the remote lands on has to be inside what the row is showing.
 *
 * The complaint was that the stills run past the right edge of the screen and the row never
 * follows, so the remote ends up on an episode nobody can see. What is checked here is the
 * behaviour that has to hold instead, at every press rather than at the two ends: the episode
 * row is the band that moves, the still the remote lands on is inside the row's own window,
 * the row scrolls whenever that still would otherwise be outside it, the first and last
 * episodes are reached without the row running past its own ends, focus never leaves the row
 * for the navigation, and neither the page nor the season strip above is scrolled by any of it.
 */
function testEpisodeRowScroll() {
  clearSeats()
  resetFocusState()
  const page = shell()
  const seasons = row(page.main, "Seasons", ["/item/SERIES?season=S1", "/item/SERIES?season=S2"])
  const block = episodeRow(page.main, 12)
  noteRoute("/item/SEASON1")

  placeFocus(block.cards[0])
  check("the row starts at its own beginning", block.scroller.scrollLeft === 0, String(block.scroller.scrollLeft))
  check(
    "the row is narrower than its stills, so it has something to scroll",
    block.scroller.scrollWidth > block.scroller.clientWidth,
    `${block.scroller.clientWidth} of ${block.scroller.scrollWidth}`,
  )

  // Right, one press at a time, from the first episode to the last.
  const missed: string[] = []
  let scrolled = 0
  for (let step = 1; step < block.cards.length; step += 1) {
    const card = block.cards[step]
    const before = block.scroller.scrollLeft
    const wasInside = inWindow(block.scroller, card)
    moveFocus("ArrowRight")
    if (active !== card) missed.push(`${step}: landed on ${label(active)}`)
    if (!block.scroller.contains(active)) missed.push(`${step}: focus left the row`)
    if (!inWindow(block.scroller, card)) missed.push(`${step}: still ${step} outside the row's window`)
    if (!wasInside && block.scroller.scrollLeft === before) missed.push(`${step}: the row did not follow`)
    if (block.scroller.scrollLeft !== before) scrolled += 1
  }
  check("Right walks the row a still at a time, each one inside it", missed.length === 0, missed.join("; "))
  check("and the row followed the remote as it went", scrolled > 0, `${scrolled} of ${block.cards.length - 1} presses moved it`)
  check("the last episode the remote reached is inside the row", inWindow(block.scroller, block.cards[11]))
  check(
    "the row stopped at its own end rather than running past it",
    block.scroller.scrollLeft === block.scroller.scrollWidth - block.scroller.clientWidth,
    `${block.scroller.scrollLeft} of ${block.scroller.scrollWidth - block.scroller.clientWidth}`,
  )
  check("focus never left the row for the navigation", !(active instanceof El) || !active.closest(".side"), label(active))

  // One more press at the last episode: nothing moves, and focus is not pushed out of the row.
  const atEnd = block.scroller.scrollLeft
  moveFocus("ArrowRight")
  check("Right at the last episode leaves the remote where it is", active === block.cards[11], label(active))
  check("and does not scroll the row any further", block.scroller.scrollLeft === atEnd, String(block.scroller.scrollLeft))

  // Left, all the way back: the same walk in reverse.
  const back: string[] = []
  for (let step = block.cards.length - 2; step >= 0; step -= 1) {
    const card = block.cards[step]
    const before = block.scroller.scrollLeft
    const wasInside = inWindow(block.scroller, card)
    moveFocus("ArrowLeft")
    if (active !== card) back.push(`${step}: landed on ${label(active)}`)
    if (!block.scroller.contains(active)) back.push(`${step}: focus left the row`)
    if (!inWindow(block.scroller, card)) back.push(`${step}: still ${step} outside the row's window`)
    if (!wasInside && block.scroller.scrollLeft === before) back.push(`${step}: the row did not follow`)
  }
  check("Left walks the row back the same way, each still inside it", back.length === 0, back.join("; "))
  check("and brings the row back to its own beginning", block.scroller.scrollLeft === 0, String(block.scroller.scrollLeft))
  check("the first episode is where the remote is", active === block.cards[0], label(active))

  // One more press at the first episode: nothing moves, and focus is not pushed out of the row.
  moveFocus("ArrowLeft")
  check("Left at the first episode leaves the remote where it is", active === block.cards[0], label(active))
  check("and the row stays at its own beginning", block.scroller.scrollLeft === 0, String(block.scroller.scrollLeft))

  // Nothing else on the page moved: not the strip above, not the page itself.
  check("the season strip above was never scrolled by the episode row", seasons.scroller.scrollLeft === 0, String(seasons.scroller.scrollLeft))
  check("and the page itself was never scrolled sideways", page.main.scrollLeft === 0, String(page.main.scrollLeft))
}

/**
 * The season page's episode row with the remote on it: walking the row must play nothing, and OK on
 * an episode must play the episode the remote was on - not the episode's own page, and not the
 * first episode of the season.
 *
 * The cards carry the app's own destination for an episode in a season's row, so the route the
 * remote's OK follows is the route the app renders, and the id on the card is the one the route
 * names. A move only moves focus; nothing here is played until the viewer confirms a selection.
 */
function testEpisodeRowPlays() {
  clearSeats()
  resetFocusState()
  const page = shell()
  const block = episodeRow(page.main, 4)
  noteRoute("/item/SEASON1")

  // Walking the row: Right and Left move the ring and nothing else.
  placeFocus(block.cards[0])
  const before = activated.length
  moveFocus("ArrowRight")
  moveFocus("ArrowRight")
  moveFocus("ArrowLeft")
  check("walking the episode row plays nothing", activated.length === before, `${activated.length - before} played by a move`)
  check("and the remote is still on an episode of that row", active !== null && block.cards.includes(active), label(active))

  // OK on the third episode: the card the viewer was on is the one that is played.
  const card = block.cards[2]
  placeFocus(card)
  activate(card)
  const href = card.getAttribute("href") || ""
  const id = card.getAttribute("data-episode") || ""
  check("OK on an episode follows the play route", href.startsWith("/play/"), href)
  check("and the route names the episode the remote was on", href.startsWith(`/play/${id}`), href)
  check("so the episode's own page is not a step in playing", !href.startsWith("/item/"), href)
  check(
    "and it is never the first episode of the season",
    href !== block.cards[0].getAttribute("href"),
    `${href} vs ${block.cards[0].getAttribute("href")}`,
  )
}

/**
 * Back from the player returns to the episode that was played, in the episode row it was played
 * from and with the season still being browsed - not to the season card the row belongs to.
 */
function testSeasonBack() {
  clearSeats()
  resetFocusState()
  const first = shell()
  row(first.main, "Seasons", ["/item/SERIES?season=S1", "/item/SERIES?season=S2"])
  const opened = seasonBlock(first.main)
  noteRoute("/item/SERIES?season=S2")
  placeFocus(opened.cards[2])
  activate(opened.cards[2])

  shell()
  noteRoute("/play/EP3?resume=0")
  restoreSeat("/play/EP3?resume=0", true, () => {})

  const back = shell()
  const seasons = row(back.main, "Seasons", ["/item/SERIES?season=S1", "/item/SERIES?season=S2"])
  const block = seasonBlock(back.main)
  noteRoute("/item/SERIES?season=S2")
  let landed = false
  const cancel = restoreSeat("/item/SERIES?season=S2", true, () => {
    landed = true
  })
  run(200)
  check("Back returns to the exact episode, in its own row", active === block.cards[2], label(active))
  check("and not to the season the row belongs to", active !== seasons.cards[1], label(active))
  check("Back is not answered by the generic landing", !landed)
  cancel()
}

/**
 * A collection's page: the grid of titles it holds, opened from a title and returned to by Back
 * - on the same poster, in the same grid, at the same offset.
 */
function testCollectionGrid() {
  clearSeats()
  resetFocusState()
  const ids = Array.from({ length: 9 }, (_, index) => `/item/M${String(index).padStart(2, "0")}`)
  const collection = () => {
    const { main } = shell()
    return { main, board: grid(main, ids) }
  }
  const first = collection()
  noteRoute("/item/BOXSET")
  placeFocus(first.board.cards[5])
  first.main.scrollTop = 620
  activate(first.board.cards[5])

  shell()
  noteRoute("/item/M05")
  restoreSeat("/item/M05", true, () => {})

  const back = collection()
  noteRoute("/item/BOXSET")
  let fellBack = false
  const cancel = restoreSeat("/item/BOXSET", true, () => {
    fellBack = true
  })
  run(200)
  check("Back returns to the same title in the collection", active === back.board.cards[5], label(active))
  check("Back restores the collection's column offset", back.main.scrollTop === 620, String(back.main.scrollTop))
  check("Back is not answered by the generic landing", !fellBack)
  cancel()
}

/**
 * A title's page: the row of collections it is part of, opened from there and returned to by
 * Back, with the row's sideways offset where the viewer left it.
 */
function testCollectionsRow() {
  clearSeats()
  resetFocusState()
  const title = () => {
    const { main } = shell()
    return { main, row: row(main, "Part of", ["/item/BOX1", "/item/BOX2"]) }
  }
  const first = title()
  noteRoute("/item/MOVIE")
  placeFocus(first.row.cards[1])
  first.row.scroller.scrollLeft = 260
  activate(first.row.cards[1])

  shell()
  noteRoute("/item/BOX2")
  restoreSeat("/item/BOX2", true, () => {})

  const back = title()
  noteRoute("/item/MOVIE")
  let fellBack = false
  const cancel = restoreSeat("/item/MOVIE", true, () => {
    fellBack = true
  })
  run(200)
  check("Back returns to the collection the viewer opened", active === back.row.cards[1], label(active))
  check("Back restores the row's sideways offset", back.row.scroller.scrollLeft === 260, String(back.row.scroller.scrollLeft))
  check("Back is not answered by the generic landing", !fellBack)
  cancel()
}

/**
 * A person's page: the filmography, opened from there and returned to by Back - on the same
 * poster, with the row's sideways offset and the column's offset where the viewer left them.
 */
function testPersonFilmography() {
  clearSeats()
  resetFocusState()
  const personPage = () => {
    const { main } = shell()
    detailHero(main)
    const films = row(main, "Movies in Library", ["/item/F1", "/item/F2", "/item/F3", "/item/F4"])
    return { main, films }
  }
  const first = personPage()
  noteRoute("/item/ACTOR")
  placeFocus(first.films.cards[2])
  first.main.scrollTop = 300
  first.films.scroller.scrollLeft = 180
  activate(first.films.cards[2])

  shell()
  noteRoute("/item/F3")
  restoreSeat("/item/F3", true, () => {})

  const back = personPage()
  noteRoute("/item/ACTOR")
  let fellBack = false
  const cancel = restoreSeat("/item/ACTOR", true, () => {
    fellBack = true
  })
  run(200)
  check("Back returns to the same title in the filmography", active === back.films.cards[2], label(active))
  check("Back restores the filmography's sideways offset", back.films.scroller.scrollLeft === 180, String(back.films.scroller.scrollLeft))
  check("Back restores the column offset", back.main.scrollTop === 300, String(back.main.scrollTop))
  check("Back is not answered by the generic landing", !fellBack)
  cancel()
}

/**
 * The whole journey, and Back out of it one level at a time: a title, the actor it names, a title
 * of theirs, and then back to the filmography card that was opened and on to the actor it started
 * from. Nothing here is a second memory of its own - both steps are the seat the page was left on.
 */
function testPersonChain() {
  clearSeats()
  resetFocusState()
  const movie = () => {
    const { main } = shell()
    detailHero(main)
    const cast = people(main, ["ACTOR_A", "ACTOR_B", "ACTOR_C"])
    return { main, cast }
  }
  const personPage = () => {
    const { main } = shell()
    detailHero(main)
    const films = row(main, "Movies in Library", ["/item/F1", "/item/F2"])
    return { main, films }
  }

  const first = movie()
  noteRoute("/item/MOVIE")
  placeFocus(first.cast.links[1])
  activate(first.cast.links[1])

  const opened = personPage()
  noteRoute("/item/ACTOR_B")
  let landed = false
  restoreSeat("/item/ACTOR_B", true, () => {
    landed = true
  })
  check("the actor's page opens with its own landing", landed)
  placeFocus(opened.films.cards[1])
  activate(opened.films.cards[1])

  shell()
  noteRoute("/item/F2")
  restoreSeat("/item/F2", true, () => {})

  const backToPerson = personPage()
  noteRoute("/item/ACTOR_B")
  let fellBackToPerson = false
  const cancelPerson = restoreSeat("/item/ACTOR_B", true, () => {
    fellBackToPerson = true
  })
  run(200)
  check("the first Back returns to the title of theirs that was opened", active === backToPerson.films.cards[1], label(active))
  check("the first Back is not answered by the generic landing", !fellBackToPerson)
  cancelPerson()

  const backToMovie = movie()
  noteRoute("/item/MOVIE")
  let fellBackToMovie = false
  const cancelMovie = restoreSeat("/item/MOVIE", true, () => {
    fellBackToMovie = true
  })
  run(200)
  check("the second Back returns to the title it started from, on the actor it named", active === backToMovie.cast.links[1], label(active))
  check("the second Back is not answered by the generic landing", !fellBackToMovie)
  cancelMovie()
}

/** A director is reachable in the crew row, and Back returns to that director. */
function testCrewRow() {
  clearSeats()
  resetFocusState()
  const movie = () => {
    const { main } = shell()
    detailHero(main)
    people(main, ["ACTOR_A", "ACTOR_B"])
    const crew = people(main, ["DIRECTOR", "WRITER"], "Crew", 800)
    return { main, crew }
  }
  const first = movie()
  noteRoute("/item/MOVIE")
  placeFocus(first.crew.links[0])
  activate(first.crew.links[0])

  shell()
  noteRoute("/item/DIRECTOR")
  restoreSeat("/item/DIRECTOR", true, () => {})

  const back = movie()
  noteRoute("/item/MOVIE")
  let fellBack = false
  const cancel = restoreSeat("/item/MOVIE", true, () => {
    fellBack = true
  })
  run(200)
  check("Back returns to the director in the crew row", active === back.crew.links[0], label(active))
  check("Back does not land on the writer beside them", active !== back.crew.links[1], label(active))
  check("Back is not answered by the generic landing", !fellBack)
  cancel()
}

/** A title's genre and studio labels, as its page draws them: a row of doors. */
function pills(main: El, hrefs: string[], top = 300) {
  const row = new El("p", "meta-links genre-pills")
  const links = hrefs.map((href, index) => {
    const link = new El("a", "").attr("href", href)
    link.place(top, 40 + index * 150, 140, 44)
    row.add(link)
    return link
  })
  main.add(row)
  return { row, links }
}

/**
 * A genre is a door, and Back comes out of it the way it went in: the label opens the library it
 * lives in narrowed to that genre, a result opens the title it names, and Back unwinds through the
 * results to the label that was pressed - one level at a time, on the seat each page was left on.
 */
function testGenreDiscovery() {
  clearSeats()
  resetFocusState()
  const genreRoute = "/library/LIB?genre=G1&genreName=Science%20Fiction"
  const ids = Array.from({ length: 8 }, (_, index) => `/item/R${index}`)
  const titlePage = () => {
    const { main } = shell()
    detailHero(main)
    const labels = pills(main, ["/library/LIB?genre=G2&genreName=Drama", genreRoute])
    return { main, labels }
  }
  const results = () => {
    const { main } = shell()
    return { main, board: grid(main, ids) }
  }

  const first = titlePage()
  noteRoute("/item/MOVIE")
  placeFocus(first.labels.links[1])
  first.main.scrollTop = 260
  activate(first.labels.links[1])

  const opened = results()
  noteRoute(genreRoute)
  let landed = false
  restoreSeat(genreRoute, true, () => {
    landed = true
  })
  check("the genre's results open with their own landing", landed)
  placeFocus(opened.board.cards[4])
  opened.main.scrollTop = 700
  activate(opened.board.cards[4])

  shell()
  noteRoute("/item/R4")
  restoreSeat("/item/R4", true, () => {})

  const backToResults = results()
  noteRoute(genreRoute)
  let fellBack = false
  const cancelResults = restoreSeat(genreRoute, true, () => {
    fellBack = true
  })
  run(200)
  check("Back returns to the same title in the genre's results", active === backToResults.board.cards[4], label(active))
  check("Back restores the results' column offset", backToResults.main.scrollTop === 700, String(backToResults.main.scrollTop))
  check("Back is not answered by the generic landing", !fellBack)
  cancelResults()

  const backToTitle = titlePage()
  noteRoute("/item/MOVIE")
  let fellBackTitle = false
  const cancelTitle = restoreSeat("/item/MOVIE", true, () => {
    fellBackTitle = true
  })
  run(200)
  check("and then to the genre label it was pressed from", active === backToTitle.labels.links[1], label(active))
  check("Back does not land on the other genre beside it", active !== backToTitle.labels.links[0], label(active))
  check("the second Back is not answered by the generic landing", !fellBackTitle)
  cancelTitle()
}

/** A studio is the same door, on the same page, with the studio's own id. */
function testStudioDiscovery() {
  clearSeats()
  resetFocusState()
  const studioRoute = "/library/LIB?studio=S1&studioName=A24"
  const titlePage = () => {
    const { main } = shell()
    detailHero(main)
    const labels = pills(main, ["/library/LIB?genre=G1&genreName=Drama", studioRoute])
    return { main, labels }
  }
  const first = titlePage()
  noteRoute("/item/MOVIE")
  placeFocus(first.labels.links[1])
  activate(first.labels.links[1])

  const opened = shell()
  const board = grid(opened.main, ["/item/R1", "/item/R2"])
  noteRoute(studioRoute)
  restoreSeat(studioRoute, true, () => {})
  placeFocus(board.cards[0])
  activate(board.cards[0])

  shell()
  noteRoute("/item/R1")
  restoreSeat("/item/R1", true, () => {})

  const back = titlePage()
  noteRoute("/item/MOVIE")
  let fellBack = false
  const cancel = restoreSeat("/item/MOVIE", true, () => {
    fellBack = true
  })
  run(200)
  check("Back returns to the studio label the viewer pressed", active === back.labels.links[1], label(active))
  check("Back is not answered by the generic landing", !fellBack)
  cancel()
}

// ---------------------------------------------------------------------------
// A film's two groups of fact links, and the band under them
// ---------------------------------------------------------------------------

/**
 * A film's genres and the studios drawn under them.
 *
 * Both groups are the same kind of door - a link into the library the film lives in, narrowed to that
 * genre or that studio - so they are walked as one column rather than as two controls that happen to
 * sit together: Down from the genre chips reaches the studio chips, Down again reaches the film's own
 * actions, and Up comes back through both. The studio chips are the quieter group on the screen, and
 * a press on one opens the studio's own results exactly as it did before they were restyled - the
 * hierarchy is in the chip, not in what a press does.
 */
function testFilmFactLinks() {
  clearSeats()
  resetFocusState()
  const { main } = shell()
  const head = new El("header", "detail-hero stage-copy")
  head.place(60, 0, 1440, 420)
  const copy = new El("div", "detail-copy")
  const overview = new El("p", "overview")
  overview.text = "The whole of the film's description, read where it stands."
  overview.place(96, 400, 640, 96)
  const genres = new El("p", "meta-links genre-pills")
  const genreChips = ["Action", "Fantasy"].map((name, index) => {
    const chip = new El("a", "").attr("href", `/library/LIB?genre=${name}&genreName=${name}`)
    chip.text = name
    chip.place(204, 400 + index * 150, 140, 32)
    genres.add(chip)
    return chip
  })
  const studios = new El("p", "meta-links studio-pills")
  const studioChips = ["Lakeshore Entertainment", "Screen Gems"].map((name, index) => {
    const chip = new El("a", "").attr("href", `/library/LIB?studio=${name}&studioName=${name}`)
    chip.text = name
    chip.place(246, 400 + index * 150, 150, 26)
    studios.add(chip)
    return chip
  })
  copy.add(overview, genres, studios)
  const band = new El("div", "actions detail-actions")
  const play = new El("a", "btn btn-primary").attr("href", "/play/MOVIE?resume=0")
  play.text = "Play"
  play.place(300, 400, 140, 44)
  band.add(play)
  head.add(copy, band)
  main.add(head)
  episodeRow(main, 12)
  noteRoute("/item/MOVIE")

  placeFocus(genreChips[0])
  moveFocus("ArrowDown")
  check("Down from a film's genre chips reaches the studio chips under them", active === studioChips[0], label(active))
  moveFocus("ArrowDown")
  check("and Down again reaches the film's own actions", active === play, label(active))
  moveFocus("ArrowUp")
  check("Up from the actions comes back to the studio chips", active === studioChips[0], label(active))
  moveFocus("ArrowUp")
  check("and Up again returns to the genre chips", active === genreChips[0], label(active))
  check(
    "a studio chip is the same door a genre chip is: the library this film lives in, narrowed to that studio",
    studioChips[0].getAttribute("href") === "/library/LIB?studio=Lakeshore Entertainment&studioName=Lakeshore Entertainment" &&
      genreChips[0].getAttribute("href") === "/library/LIB?genre=Action&genreName=Action",
    `${genreChips[0].getAttribute("href")} / ${studioChips[0].getAttribute("href")}`,
  )
}

/**
 * A film's studio chips: one line that scrolls sideways.
 *
 * The row is the app's own strip - the same `.scroller` a poster row is - so the remote walks it
 * exactly as it walks a row of stills: Right moves a chip at a time, the strip follows the remote
 * when the chip it landed on is past what the copy is showing, and it stops at its own end rather
 * than running past it. A studio row longer than the copy is therefore still one line the viewer can
 * read and press, rather than a block that wraps the hero taller or a row of names squeezed to fit.
 */
function testStudioStrip() {
  clearSeats()
  resetFocusState()
  const { main } = shell()
  const head = new El("header", "detail-hero stage-copy")
  head.place(60, 0, 1440, 420)
  const copy = new El("div", "detail-copy")
  // The strip as the stylesheet draws it: one line, the chips' own 8px apart, with the row's own
  // padding inside it, and a copy narrower than the studios it holds.
  const CHIP = 150
  const GAP = 8
  const PADDING = 7
  const WIDTH = 720
  const count = 8
  const strip = new El("p", "meta-links studio-pills scroller")
  strip.place(96, 400, WIDTH, 40)
  strip.clientWidth = WIDTH
  strip.clientHeight = 40
  // The row's own content: the padding either side of the chips, the chips themselves and the gaps
  // between them - the width the strip has to scroll, exactly as a poster row states its own.
  strip.scrollWidth = PADDING * 2 + count * CHIP + (count - 1) * GAP
  strip.scrollHeight = 40
  strip.scrollTo = (options: { left?: number; top?: number } | number) => {
    const left = typeof options === "number" ? options : options.left ?? strip.scrollLeft
    strip.scrollLeft = Math.max(0, Math.min(strip.scrollWidth - strip.clientWidth, left))
  }
  const chips = Array.from({ length: count }, (_, index) => {
    const chip = new El("a", "").attr("href", `/library/LIB?studio=S${index + 1}&studioName=Studio%20${index + 1}`)
    chip.text = `Studio ${index + 1}`
    chip.place(96 + PADDING, 400 + PADDING + index * (CHIP + GAP), CHIP, 26)
    chip.offsetLeftOverride = PADDING + index * (CHIP + GAP)
    strip.add(chip)
    return chip
  })
  copy.add(strip)
  const band = new El("div", "actions detail-actions")
  const play = new El("a", "btn btn-primary").attr("href", "/play/MOVIE?resume=0")
  play.text = "Play"
  play.place(360, 400, 140, 44)
  band.add(play)
  head.add(copy, band)
  main.add(head)
  episodeRow(main, 12)
  noteRoute("/item/MOVIE")

  placeFocus(chips[0])
  check("the studio row starts at its own beginning", strip.scrollLeft === 0, String(strip.scrollLeft))
  check(
    "the row is longer than the copy shows, so it has something to scroll",
    strip.scrollWidth > strip.clientWidth,
    `${strip.clientWidth} of ${strip.scrollWidth}`,
  )

  const missed: string[] = []
  let scrolled = 0
  for (let step = 1; step < chips.length; step += 1) {
    const chip = chips[step]
    const before = strip.scrollLeft
    const wasInside = inWindow(strip, chip)
    moveFocus("ArrowRight")
    if (active !== chip) missed.push(`${step}: landed on ${label(active)}`)
    if (!inWindow(strip, chip)) missed.push(`${step}: still outside what the row shows`)
    if (!wasInside && strip.scrollLeft === before) missed.push(`${step}: the row did not follow`)
    if (strip.scrollLeft !== before) scrolled += 1
  }
  check("Right walks the studio chips one at a time, each one inside the row", missed.length === 0, missed.join("; "))
  check("and the row followed the remote as it went", scrolled > 0, `${scrolled} of ${chips.length - 1} presses moved it`)
  check("the last studio the remote reached is inside the row", inWindow(strip, chips[count - 1]))

  const back: string[] = []
  for (let step = chips.length - 2; step >= 0; step -= 1) {
    const chip = chips[step]
    const before = strip.scrollLeft
    const wasInside = inWindow(strip, chip)
    moveFocus("ArrowLeft")
    if (active !== chip) back.push(`${step}: landed on ${label(active)}`)
    if (!inWindow(strip, chip)) back.push(`${step}: still outside what the row shows`)
    if (!wasInside && strip.scrollLeft === before) back.push(`${step}: the row did not follow`)
  }
  check("Left walks them back the same way, each one inside the row", back.length === 0, back.join("; "))
  check("and brings the row back to its own beginning", strip.scrollLeft === 0, String(strip.scrollLeft))
  check(
    "a studio chip is still the door a genre chip is: the library this film lives in, narrowed to that studio",
    (chips[0].getAttribute("href") || "").includes("?studio=S1&studioName="),
    chips[0].getAttribute("href") || "",
  )
}

// ---------------------------------------------------------------------------
// What the remote can reach has to be drawn when it is reached
// ---------------------------------------------------------------------------

/**
 * A panel that has faded out is not a target.
 *
 * The player's chrome is the case that matters: it dims rather than unmounting, so its transport
 * buttons and its seek bar stay in the tree while nothing is painted. Without `inert` they are
 * ordinary focusable controls with a rect of their own, and a press moves the focus ring onto one
 * of them - the ring is then nowhere the viewer can see it, and the press after that starts from
 * a control they never chose. The engine already skips anything inside `[inert]`; this is the
 * check that the panel is marked, and that the skipping really happens.
 */
function testFadedPanel() {
  clearSeats()
  resetFocusState()
  const { main } = shell()
  const strip = row(main, "Continue watching", ["/item/A", "/item/B"])
  placeFocus(strip.cards[0])

  // The player's chrome, faded out but still in the tree, directly under the card.
  const chrome = new El("div", "chrome hidden").attr("inert", "")
  const transport = new El("button", "transport-btn")
  transport.place(400, 300, 60, 60)
  chrome.add(transport)
  main.add(chrome)

  moveFocus("ArrowDown")
  check("a faded panel does not collect the focus ring", active !== transport, label(active))
  check(
    "and the engine does not offer its controls at all",
    !focusables().includes(transport as unknown as HTMLElement),
    label(transport),
  )

  // The same button is offered again the moment the panel is on screen: without this the two
  // checks above would pass on a button that was never reachable in the first place.
  chrome.attr("inert", null)
  check(
    "the same control is offered again as soon as the panel is not inert",
    focusables().includes(transport as unknown as HTMLElement),
    label(transport),
  )
}

/** The declarations the checks above rest on, read as they are written. */
function testFocusDeclarations() {
  const css = readFileSync("src/styles.css", "utf8")
  const player = readFileSync("src/pages/Player.tsx", "utf8")

  check(
    "the player's chrome leaves the remote's reach while it is faded out",
    /chrome hidden"[\s\S]{0,600}?inert=\{!showChrome\}/.test(player),
    "Player.tsx",
  )
  check(
    "and the player takes the focus back and clears the bar's rings before the chrome fades",
    /chromeRef\.current\?\.contains\(document\.activeElement\)[\s\S]{0,120}?rootRef\.current\?\.focus\(\)[\s\S]{0,160}?querySelectorAll\("\.dpad-focus"\)[\s\S]{0,120}?classList\.remove\("dpad-focus"\)[\s\S]{0,160}?setChrome\(false\)/.test(
      player,
    ),
    "Player.tsx",
  )
  check(
    "and a control behind a bar that is fading back in waits for the commit that can focus it",
    /if \(node\.closest\("\[inert\]"\)\)[\s\S]{0,120}?pendingFocus\.current = node/.test(player) &&
      /const node = pendingFocus\.current[\s\S]{0,160}?node\.closest\("\[inert\]"\)[\s\S]{0,120}?applyFocus\(node\)/.test(
        player,
      ),
    "Player.tsx",
  )
  // The stylesheet takes the browser's own outline away with a global `:focus` rule, so every
  // control the remote can land on has to draw a ring of its own. These did not.
  for (const control of [".text-link", ".more-link", ".center-play", ".manage-view-btn", ".manage-filter", ".manage-stat"]) {
    check(
      `${control} draws a focus ring`,
      css.includes(`${control}:focus`) && css.includes(`${control}.dpad-focus`),
      "styles.css",
    )
  }
  // The episode row scrolls because the strip is a scroll container narrower than its contents.
  // A grid item is as wide as its contents unless it is told otherwise, so the row has to say
  // so: without it `scrollWidth` and `clientWidth` are the same number and the remote can land
  // on a still the page has clipped. The stills keep the width they are designed at, too - the
  // row is not fixed by shrinking every episode until the season fits on one screen.
  check(
    "the episode row is told it may be narrower than the stills it holds",
    /\.episode-scroller\s*\{[^}]*min-width:\s*0/.test(css),
    "styles.css",
  )
  check(
    "and its stills keep the width they are designed at",
    /\.episode\s*\{[^}]*width:\s*360px/.test(css) && /\.episode\s*\{[^}]*flex:\s*0 0 auto/.test(css),
    "styles.css",
  )
  // The still inside the card is 16:9 artwork, drawn by the one shared rule: a card that grew
  // without it would stretch a picture into the frame instead of showing it.
  check(
    "and the still keeps the 16:9 shape the artwork is drawn in",
    /\.card\.wide \.card-art,\s*\.episode-art,[\s\S]{0,80}?aspect-ratio:\s*16\s*\/\s*9/.test(css),
    "styles.css",
  )
  // The page's own content boundary, taken once. The episode block's own details used to state
  // insets of their own - 0 and 40 - which left the episode's synopsis 32 design units to the
  // left of the heading above it and the Play button 8 to the right of the still below it, and
  // moved again at 1440p and 4K, where the boundary grows with the panel. Those details are the
  // banner's copy now, and it takes the shared hero's own inset - the one Home's copy and a
  // library's copy take - so the title, the facts and the synopsis begin where the season chips
  // and the first still begin.
  check(
    "the banner's copy takes the page's own content boundary",
    /\.hero\.stage-copy \.hero-copy\s*\{[^}]*padding:\s*16px var\(--strip-pad\)/.test(css),
    "styles.css",
  )
  check(
    "and the block around the banner, the row and the actions states no inset of its own",
    /\.episode-block\s*\{[^}]*\}/.test(css) && !/\.episode-block\s*\{[^}]*padding/.test(css),
    "styles.css",
  )
  check(
    "the actions under the row begin on that same boundary",
    /\.episode-actions\s*\{[^}]*padding-inline:\s*var\(--strip-pad\)/.test(css),
    "styles.css",
  )
  // A title page has nothing of its own to focus while the server answers, and the navigation
  // used to win the landing there: the viewer opened a season and the remote sat on the rail
  // above the episode row they came for. The landing has to hold the rail only as a place to
  // keep the remote alive, keep looking for the page's own content, and let go of it the moment
  // the viewer presses anything themselves.
  const nav = readFileSync("src/components/RemoteNav.tsx", "utf8")
  check(
    "the landing holds the rail only while the page has no content of its own",
    /if \(!held && items\[0\]\)[\s\S]{0,200}?landOn\(items\[0\]\)/.test(nav),
    "RemoteNav.tsx",
  )
  check(
    "and keeps looking for the page's own content rather than settling for it",
    /attempts < LAND_LOOKS/.test(nav) && /const LAND_LOOKS = 40/.test(nav),
    "RemoteNav.tsx",
  )
  check(
    "while a press of the viewer's own ends the looking",
    /window\.addEventListener\("keydown", takenOver, true\)/.test(nav) && /current !== held/.test(nav),
    "RemoteNav.tsx",
  )

  // A rating's star is one colour on every screen that draws a rating: MIRU's approved orange,
  // taken from the one token. The glyph is wrapped by `MetaText`, so the text colour around it
  // cannot reach it - a card's subtitle, a hero's facts line and a title's own page all draw it
  // the same way - and nothing else is tinted with that orange: a favorite heart, a button's state
  // and a focus ring keep the colours they had. There is no outlined star to keep distinct: the app
  // draws one filled star beside the rating, and the rating's own value is the text beside it.
  const meta = readFileSync("src/components/Meta.tsx", "utf8")
  const cards = readFileSync("src/components/Cards.tsx", "utf8")
  const hero = readFileSync("src/components/HeroCopy.tsx", "utf8")
  const itemPage = readFileSync("src/pages/Item.tsx", "utf8")
  check("the star is drawn from one token, and that token is MIRU orange", css.includes("--star: var(--brand-orange);"), "styles.css")
  check("and the star's class is that token and nothing else", /\.star\s*\{\s*color:\s*var\(--star\);\s*\}/.test(css), "styles.css")
  check(
    "nothing but a star is drawn in the star colour",
    (css.match(/var\(--star\)/g) || []).length === 1,
    `${(css.match(/var\(--star\)/g) || []).length} uses`,
  )
  /* A title's head draws `HeroFacts`, which passes each chosen fact through `MetaText`; the focused
     episode in a season's banner still draws the shared `MetaLine`. Both go through the one star
     renderer, which is what this asks. */
  check(
    "every rating goes through the one star renderer",
    cards.includes("MetaText text={subtitle}") &&
      hero.includes("<MetaLine item={item}") &&
      (itemPage.match(/<HeroFacts item=\{/g) || []).length >= 2 &&
      itemPage.includes("<MetaText text={entry.text} />") &&
      itemPage.includes("MetaText text={facts}") &&
      meta.includes("export function MetaLine(") &&
      meta.includes("<MetaText text={text} />"),
    "Meta.tsx, Cards.tsx, Hero.tsx and Item.tsx",
  )
  check(
    "the star is one filled glyph, hidden from a screen reader, with the rating's text untouched",
    meta.includes('STAR = "★"') && meta.includes('aria-hidden="true"') && !/☆/.test(meta),
    "Meta.tsx",
  )
  check(
    "and no screen states a star colour of its own",
    !/\.star\s*\{[^}]*#[0-9a-f]{3,8}/i.test(css) && !/star[^\n]*color/i.test(cards) && !/star[^\n]*color/i.test(hero),
    "styles.css, Cards.tsx and Hero.tsx",
  )
}

/**
 * Where a screen opens, and which container says so.
 *
 * The column below the rail is one element for the life of the app: only the screen inside it
 * changes, so a screen the viewer opens inherited the offset of the screen they left. On a
 * television, selecting a season from a show's seasons row opened the season page part way down -
 * the banner above the episode row already scrolled off, the stills clipped by the top of the
 * column - because the landing had rested the remote on a row the page drew before its episodes
 * and parked the column there, and the column was never put back when the page's own content
 * arrived above it. What has to hold instead: a screen opens at its own top, the page's own
 * placement never moves the column, and a plain visit never inherits the offsets a Back is meant
 * to bring back.
 */
function testScreenOpensAtTop() {
  clearSeats()
  resetFocusState()

  // A column with a page in it, scrolled down by the viewer's own browsing.
  const { main } = shell()
  main.place(70, 0, 1920, 400)
  main.clientHeight = 400
  main.scrollHeight = 2400
  main.scrollTop = 620
  openAtTopScreen(main)
  check("a screen opened in the column is put at its own top", main.scrollTop === 0, String(main.scrollTop))
  openAtTopScreen(main)
  check("and a column already at its top is left alone", main.scrollTop === 0, String(main.scrollTop))
  check("a screen with no column at all is not a failure", (openAtTopScreen(null), true))

  // The page's own placement: the season's first still sits under the fold, so revealing it the way
  // a press does would move the column - and the landing must not, because the viewer is looking at
  // the top of a screen they have not touched yet.
  const landing = shell()
  landing.main.place(70, 0, 1920, 400)
  landing.main.clientHeight = 400
  landing.main.scrollHeight = 2400
  const block = episodeRow(landing.main, 4)
  noteRoute("/item/S1")
  landOn(block.cards[0] as unknown as HTMLElement)
  run(120)
  check(
    "the check is set up the way the bug appeared: the still the landing rests on is below the fold",
    block.cards[0].rect.bottom > 70 + landing.main.clientHeight,
    `still ends ${block.cards[0].rect.bottom}, column ends ${70 + landing.main.clientHeight}`,
  )
  check("the page's own placement does not move the column", landing.main.scrollTop === 0, String(landing.main.scrollTop))
  check("but it does put the remote on the page's own row", active === block.cards[0], label(active))
  moveFocus("ArrowDown")
  check(
    "and the viewer's own press still brings what it reaches into view",
    landing.main.scrollTop > 0,
    String(landing.main.scrollTop),
  )

  // A season the viewer walked down its own page, left by pressing OK on an episode: the seat
  // remembers the episode, the column and the row. Back brings all three back; opening the season
  // again from the show's page brings back the episode and nothing else.
  clearSeats()
  resetFocusState()
  const walked = shell()
  walked.main.place(70, 0, 1920, 1080)
  walked.main.clientHeight = 1080
  walked.main.scrollHeight = 2400
  const walkedBlock = episodeRow(walked.main, 12)
  noteRoute("/item/S1")
  placeFocus(walkedBlock.cards[2])
  walked.main.scrollTop = 178
  walkedBlock.scroller.scrollLeft = 640
  activate(walkedBlock.cards[2])

  const back = shell()
  back.main.place(70, 0, 1920, 1080)
  back.main.clientHeight = 1080
  back.main.scrollHeight = 2400
  const backBlock = episodeRow(back.main, 12)
  noteRoute("/item/S1")
  const cancelBack = restoreSeat("/item/S1", true, () => {})
  run(200)
  check("Back opens the screen where the viewer left it", back.main.scrollTop === 178, String(back.main.scrollTop))
  check(
    "with the row the episode was in where it was",
    backBlock.scroller.scrollLeft === 640,
    String(backBlock.scroller.scrollLeft),
  )
  check("and the remote on the episode it was played from", active === backBlock.cards[2], label(active))
  cancelBack()

  const again = shell()
  again.main.place(70, 0, 1920, 1080)
  again.main.clientHeight = 1080
  again.main.scrollHeight = 2400
  const againBlock = episodeRow(again.main, 12)
  noteRoute("/item/S1")
  let landed = false
  const cancelPlain = restoreSeat("/item/S1", false, () => {
    landed = true
  })
  run(200)
  check("a season opened again begins at its own top", again.main.scrollTop === 0, String(again.main.scrollTop))
  check("the episode it was left on is still where the remote rests", active === againBlock.cards[2], label(active))
  check(
    "and the row shows that episode rather than the offset it was left at",
    inWindow(againBlock.scroller, againBlock.cards[2]) && againBlock.scroller.scrollLeft !== 640,
    `scrolled ${againBlock.scroller.scrollLeft}, episode at ${againBlock.cards[2].rect.left}`,
  )
  check("and the page's own landing was not needed", !landed)
  cancelPlain()

  // The wiring: one owner for where a screen opens, in the layout pass of the screen that opens,
  // before the browser paints it - not on a timer, and not by a margin or a hidden block.
  const shellSource = readFileSync("src/components/Shell.tsx", "utf8")
  const nav = readFileSync("src/components/RemoteNav.tsx", "utf8")
  const remoteSource = readFileSync("src/lib/remote.ts", "utf8")
  const artSource = readFileSync("src/lib/images.ts", "utf8")
  const itemSource = readFileSync("src/pages/Item.tsx", "utf8")
  check(
    "the page column is the app's own, and the navigation is what finds it",
    /export function openAtTop\(column: HTMLElement \| null = mainColumn\(\)\)/.test(remoteSource),
    "remote.ts",
  )
  check(
    "a screen is put back at its own top in the navigation's own layout pass",
    /useLayoutEffect\(\(\) => \{\s*openAtTop\(\)\s*resetFocusState\(\)/.test(nav) &&
      nav.indexOf("openAtTop()") < nav.indexOf("restoreSeat(route") &&
      !nav.slice(nav.indexOf("openAtTop()"), nav.indexOf("restoreSeat(route")).includes("useEffect("),
    "RemoteNav.tsx",
  )
  check(
    "and the restoration is started in that same pass, so both are in place before the paint",
    /const cancel = restoreSeat\(route, navigationType === "POP", land\)[\s\S]{0,300}?\}, \[location\.pathname\]\)/.test(nav),
    "RemoteNav.tsx",
  )
  check(
    "the route is noted in the layout pass too, before the seat a screen files is filed",
    /useLayoutEffect\(\(\) => \{\s*noteRoute\(route\)\s*\}, \[route\]\)/.test(nav) &&
      nav.indexOf("noteRoute(route)") < nav.indexOf("restoreSeat(route"),
    "RemoteNav.tsx",
  )
  check(
    "and the column is not reset by anything else, on a render or on a timer",
    !shellSource.includes("openAtTop(") && !/setTimeout\([^)]*openAtTop/.test(nav),
    "Shell.tsx",
  )
  // The picture under the ring is asked for on the press that landed there, not when the browser's
  // lazy margin notices the card, and the two beside it once the ring stops - so a step along a row
  // lands on a picture already on its way rather than on a placeholder filling in. The ask is the
  // card's own kind of request (`preloadPicture`, no CORS), or the browser treats it as a second
  // picture and the card still waits for its own.
  check(
    "and the picture under the ring is asked for on the press, with the ones beside it as it rests",
    /export function warmAround/.test(artSource) &&
      /preloadPicture\(pictureOf\(card\)\)/.test(artSource) &&
      /WARM_BESIDE_MS/.test(artSource) &&
      /export function preloadPicture[\s\S]{0,600}?const image = new Image\(\)[\s\S]{0,80}?image\.decoding = "async"[\s\S]{0,80}?image\.src = url/.test(artSource) &&
      /document\.addEventListener\("focusin", onFocus, true\)/.test(nav) &&
      /warmAround\(target\)/.test(nav),
    "images.ts and RemoteNav.tsx",
  )
  check(
    "a page still reading its own row says so, so the landing waits for it",
    itemSource.includes('{!seasons && <Loading label="Loading seasons" />}'),
    "Item.tsx",
  )
  check(
    "a page whose read has not come back yet is loading, not unavailable",
    /if \(status === "error"\) return <Problem/.test(itemSource) && !/status === "error" \|\| !item/.test(itemSource),
    "Item.tsx",
  )
  check(
    "the landing is the one placement that does not move the column",
    /export function landOn\(node: HTMLElement\) \{[\s\S]{0,200}?focusNode\(node, false\)/.test(remoteSource) &&
      /export function placeFocus\(node: HTMLElement\) \{\s*stopRestore\(\)\s*focusNode\(node\)/.test(remoteSource),
    "remote.ts",
  )
  check(
    "and the landing is what the navigation uses",
    /const content = landingControl\(items\)[\s\S]{0,160}?landOn\(content\)/.test(nav),
    "RemoteNav.tsx",
  )
  // A landing that runs twice - React mounts a screen twice in development, and a route can run
  // the same pass again - found the rail the first run had parked the remote on and read it as a
  // placement the page had made itself: it gave up, and a library opened cold was left on the
  // navigation with its cards or its guide drawn underneath. The hold outlives the run, which is
  // what the guard beside it recognises, and the landing's own content or a press forgets it.
  check(
    "a landing that runs again takes the page from the control it parked on",
    nav.includes("let held: HTMLElement | null = null") &&
      nav.indexOf("let held: HTMLElement | null = null") < nav.indexOf("export function RemoteNav") &&
      /current !== document\.body && current !== held/.test(nav) &&
      /held = null\s*landOn\(content\)/.test(nav) &&
      /const takenOver = \(\) => \{\s*held = null/.test(nav),
    "RemoteNav.tsx",
  )
  check(
    "and a hold whose control is gone is taken up again rather than left empty",
    /if \(held && held !== current\) held = null/.test(nav),
    "RemoteNav.tsx",
  )
  // A slow page is not given up on either: while a screen says it is still drawing, the count of
  // looks starts again, so a library read that outlasts the count is still landed on when it comes.
  check(
    "and a page that is slow to draw is still landed on, however long its read runs",
    /import \{[^}]*pageIsDrawing[^}]*\} from "\.\.\/lib\/remote"/.test(nav) &&
      /if \(pageIsDrawing\(\)\) attempts = 0/.test(nav),
    "RemoteNav.tsx",
  )
  check(
    "only a Back puts the remembered offsets back, and nothing puts them back for the focus",
    remoteSource.includes("if (insist) applySeat(seat)") &&
      remoteSource.includes("if (insist) nudge(seat, node)") &&
      /stop\(\)\s*cancelRestore = null\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*focusNode\(node, false\)/.test(remoteSource),
    "remote.ts",
  )
  check(
    "and a place the page cannot hold yet is not written to it",
    /function holdsSeat\(main: HTMLElement, seat: NavSeat\)/.test(remoteSource) &&
      /if \(holdsSeat\(main, seat\) && Math\.abs\(main\.scrollTop - seat\.top\) > 1\) main\.scrollTop = seat\.top/.test(
        remoteSource,
      ),
    "remote.ts",
  )
}

/**
 * Every kind of destination, opened from a page that was scrolled somewhere else.
 *
 * One fault produced all of these, and it was in the container every screen shares rather than in
 * any page: the column below the rail lives for the life of the app, so whatever offset the screen
 * being left had, the screen being opened inherited - a season from a show's seasons row, a cast
 * member from a row near the bottom of a season, a film from a person's filmography, a collection
 * from a show's page. The policy these checks hold: a new destination starts at its own top, Back
 * comes back to the place - and the row - the viewer left, and a season changed within the same
 * season browser keeps its top.
 */
function testDetailDestinations() {
  // The column every screen shares, in the design units a 1080p television draws.
  const page = shell()
  const main = page.main
  main.place(70, 0, 1920, 774)
  main.clientHeight = 774
  main.scrollHeight = 2400

  /** A season page: its block, its episode row, and the cast row under it. */
  function seasonPage(offset: number) {
    main.children = []
    const block = episodeRow(main, 12)
    const cast = row(main, "Cast", ["/item/P1", "/item/P2", "/item/P3"])
    cast.scroller.place(620, 50, 1600, 280)
    cast.cards.forEach((card, index) => card.place(620, 50 + index * 200, 168, 252))
    main.scrollHeight = 2400
    // The page as the viewer left it: the offset, and every rect inside it moved up with it, which
    // is what a browser reports for a page that has been scrolled.
    scrollPage(main, offset)
    return { block, cast }
  }

  /** A cast member's page: their portrait and copy at the head, then their filmography. */
  function personPage() {
    main.children = []
    const head = new El("header", "detail-hero stage-copy")
    head.place(102, 50, 1920, 488)
    const portrait = new El("div", "poster-lg")
    portrait.place(102, 50, 320, 480)
    head.add(portrait)
    const copy = new El("div", "detail-copy")
    copy.add(new El("p", "eyebrow"))
    copy.add(new El("h1"))
    copy.add(new El("p", "overview"))
    head.add(copy)
    const films = row(main, "Movies in Library", ["/item/FM1", "/item/FM2", "/item/FM3"])
    films.scroller.place(620, 50, 1600, 280)
    films.cards.forEach((card, index) => card.place(620, 50 + index * 200, 168, 252))
    main.scrollHeight = 2400
    return { head, films }
  }

  // The season page the viewer walked down to its cast, and the cast member they pressed OK on.
  clearSeats()
  resetFocusState()
  const season = seasonPage(955)
  noteRoute("/item/S3")
  placeFocus(season.cast.cards[0])
  const leftAt = 955
  main.scrollTop = leftAt
  activate(season.cast.cards[0])

  // The destination: the same column, a different screen in it. The column is put back at its top
  // before the seat is asked for anything, exactly as the navigation does it, and the landing the
  // navigation hands the restoration is the page's own placement.
  const person = personPage()
  noteRoute("/item/P1")
  openAtTopScreen(main)
  let landed = false
  const cancelPerson = restoreSeat("/item/P1", false, () => {
    landed = true
    const content = landingControl(focusables())
    if (content) landOn(content)
  })
  run(200)
  check("a cast member opens at the top of their own page", main.scrollTop === 0, String(main.scrollTop))
  check(
    "with their portrait and name on it, not the row they were opened from",
    person.head.rect.top >= 70 && person.films.cards[0].rect.top > person.head.rect.bottom,
    `head ${person.head.rect.top}..${person.head.rect.bottom}, films ${person.films.cards[0].rect.top}`,
  )
  check(
    "and the remote rests on their own page",
    active !== null && (person.films.cards.includes(active) || person.head.contains(active)),
    label(active),
  )
  check("the cast member's page is answered by its own landing", landed)
  cancelPerson()

  // Back: the season page returns to the place the viewer left it at, on the cast member they left.
  const back = seasonPage(0)
  noteRoute("/item/S3")
  const cancelBack = restoreSeat("/item/S3", true, () => {})
  run(200)
  check("Back returns the season page to the place it was left at", main.scrollTop === leftAt, String(main.scrollTop))
  check("and the remote to the cast member it was left on", active === back.cast.cards[0], label(active))
  cancelBack()

  // A season changed within the same season browser: a new screen, at its own top.
  main.scrollTop = 178
  const changed = episodeRow(main, 12)
  noteRoute("/item/S4")
  openAtTopScreen(main)
  let changedFromLanding = false
  const cancelChange = restoreSeat("/item/S4", false, () => {
    changedFromLanding = true
  })
  run(200)
  check("a season changed in the same browser opens at its own top", main.scrollTop === 0, String(main.scrollTop))
  check(
    "and the remote is on the row the new season browsed, not on an offset from the last one",
    changedFromLanding || active === changed.cards[0],
    label(active),
  )
  cancelChange()
}

/**
 * The control a page is entered on.
 *
 * The order the landing looks in is the order a viewer reads a page: the hero's primary action, then
 * the page's browse surface, then the hero's remaining controls. It is what keeps a page that browses
 * a season off its season selector - the episode row is the browse surface and the selector is the
 * row of season tabs the page draws above it, so the remote lands on the episodes and the selector is
 * one press away. It is also what keeps the selector out of the page's memory: the seat a page files
 * on the way out is whatever the viewer was on, so a page entered on a tab filed a tab - a control
 * linking to another season - and returning to that page put the focus ring back on the first
 * season's tab, however late the season being browsed was. That is the defect these checks are here
 * to keep out.
 *
 * The landing is answered from the screen the page opens on, and only once the page has finished
 * drawing its own content - the season page's defect, measured on a television: the episodes are the
 * last thing a season page reads, and while they were in the air the first card drawn was the cast's.
 * The remote rested on a cast card, the page was parked at that row, and when the episodes arrived
 * above it the season page was left part way down - banner gone, stills clipped by the top of the
 * column. What has to hold instead is that the landing waits for the row the viewer came for, and
 * that it never rests on a control the viewer cannot see.
 */
function testLandingPolicy() {
  const nodes = (list: El[]) => list as unknown as HTMLElement[]

  function box(tag: string, classes: string, parent: El | null = null) {
    const node = new El(tag, classes)
    if (parent) {
      node.parent = parent
      parent.children.push(node)
    }
    return node
  }

  // The page's own column, in the design units a 1080p television draws: the rail takes the top of
  // the screen, and the column under it is what the viewer looks through.
  const { main, rail } = shell()
  main.place(70, 0, 1920, 774)
  main.clientHeight = 774
  main.scrollHeight = 2400
  const hero = box("header", "hero stage-copy browse-hero", main).place(102, 0, 1920, 496)
  box("div", "hero-copy", hero)
  // The season selector is the page's own control row, drawn under the episode it describes and
  // above the row it browses - not a control of the hero's.
  const pills = box("nav", "scroller season-tabs", main).place(606, 50, 1336, 49)
  const firstPill = box("a", "season-tab", pills).place(606, 50, 110, 22)
  const selectedPill = box("a", "season-tab on", pills).place(606, 170, 110, 22)
  const row = box("div", "scroller episode-scroller", main).place(655, 50, 1336, 288)
  const episode = box("a", "episode", row).place(663, 50, 360, 202)

  check(
    "a page that browses a season is entered on its episode row, not on its season selector",
    landingControl(nodes([rail, firstPill, selectedPill, episode])) === (episode as unknown as HTMLElement),
    label(landingControl(nodes([rail, firstPill, selectedPill, episode])) as unknown as El),
  )
  check(
    "so the seat such a page files is an episode rather than a pill that links to another season",
    landingControl(nodes([rail, selectedPill, firstPill, episode])) === (episode as unknown as HTMLElement),
    label(landingControl(nodes([rail, selectedPill, firstPill, episode])) as unknown as El),
  )
  // A control that opens the rest of a description is the description's own, so a page is never
  // entered on it: the remote lands on the page's own content, and arriving somewhere cannot open
  // text the viewer did not ask for.
  const more = box("button", "more-link", hero).place(560, 380, 120, 40)
  check(
    "and a description's own reveal control is not where a page lands either",
    landingControl(nodes([rail, more, episode])) === (episode as unknown as HTMLElement),
    label(landingControl(nodes([rail, more, episode])) as unknown as El),
  )

  // A hero's primary action is where a library or a show opens: it outranks the cards under it.
  const play = box("a", "btn btn-primary", hero).place(500, 380, 176, 48)
  check(
    "a page whose hero carries the play action is entered on that action",
    landingControl(nodes([rail, play, episode])) === (play as unknown as HTMLElement),
    label(landingControl(nodes([rail, play, episode])) as unknown as El),
  )

  const poster = box("a", "card poster", main).place(600, 50, 168, 252)
  check(
    "a page of cards is entered on its first card",
    landingControl(nodes([rail, poster, episode])) === (poster as unknown as HTMLElement),
    label(landingControl(nodes([rail, poster, episode])) as unknown as El),
  )
  check(
    "a page with nothing but its own hero is entered on the hero's first control",
    landingControl(nodes([rail, firstPill])) === (firstPill as unknown as HTMLElement),
    label(landingControl(nodes([rail, firstPill])) as unknown as El),
  )
  check("and the rail is never the landing, even when it is all the page has", landingControl(nodes([rail])) === null)

  const field = new InputEl("input", "search-field").place(600, 400, 400, 48)
  check(
    "a text field is never the landing: entering a page must not open the television's keyboard",
    landingControl(nodes([rail, field, poster])) === (poster as unknown as HTMLElement),
    label(landingControl(nodes([rail, field, poster])) as unknown as El),
  )

  // A row below the bottom of the column is not a place the remote may rest: the page opens at its
  // own top, so a control there is one the viewer cannot see, and the focus ring with it.
  const below = box("a", "card poster", main).place(1200, 50, 168, 252)
  check(
    "a card below the screen the page opens on is not the landing",
    landingControl(nodes([rail, below, episode])) === (episode as unknown as HTMLElement),
    label(landingControl(nodes([rail, below, episode])) as unknown as El),
  )
  check(
    "and a page whose only content is below that screen is not landed on at all",
    landingControl(nodes([rail, below])) === null,
    label(landingControl(nodes([rail, below])) as unknown as El),
  )

  // The season page's own defect: the episodes are the last thing it reads, and the cast is drawn
  // first. While the page is still drawing, the remote waits for the row the viewer came for.
  const castRow = box("div", "row people-row", main).place(700, 50, 1600, 280)
  const castCard = box("a", "card person", castRow).place(700, 50, 168, 252)
  const loading = box("div", "status", main).place(600, 50, 240, 24)
  check(
    "the check is set up the way the bug appeared: the cast is drawn on the screen where the episode row will be",
    castCard.rect.top > 70 && castCard.rect.top < 836,
    `cast ${castCard.rect.top}..${castCard.rect.bottom} against the column's 70..844`,
  )
  check(
    "a page still drawing its own content is not landed on a card, even one on the screen",
    landingControl(nodes([rail, castCard])) === null,
    label(landingControl(nodes([rail, castCard])) as unknown as El),
  )
  main.children = main.children.filter((child) => child !== loading)
  check(
    "and the row the viewer came for is taken once it is drawn",
    landingControl(nodes([rail, episode, castCard])) === (episode as unknown as HTMLElement),
    label(landingControl(nodes([rail, episode, castCard])) as unknown as El),
  )
  check(
    "with nothing left to draw, a page of cards is landed on its first card again",
    landingControl(nodes([rail, castCard])) === (castCard as unknown as HTMLElement),
    label(landingControl(nodes([rail, castCard])) as unknown as El),
  )
}

/**
 * A truncated description preview is a control the remote can land on; a short one is not.
 */
function testSynopsisControl() {
  clearSeats()
  resetFocusState()
  const { main } = shell()
  const hero = new El("header", "hero stage-copy browse-hero")
  hero.place(60, 0, 1920, 300)
  const synopsis = new El("div", "hero-synopsis")
  const written = new El("button", "overview clamp synopsis-control")
  written.text =
    "A description long enough to be cut short in the preview. It keeps going so the clamp has something to hold back, and the remote can press OK to read the rest in the overlay."
  written.place(120, 200, 720, 72)
  synopsis.add(written)
  const links = new El("p", "meta-links genre-pills")
  const chips = ["/library/L1?genre=Drama", "/library/L1?genre=Crime"].map((href, index) => {
    const chip = new El("a", "").attr("href", href)
    chip.text = index === 0 ? "Drama" : "Crime"
    chip.place(240 + index * 150, 240, 110, 40)
    links.add(chip)
    return chip
  })
  hero.add(synopsis, links)
  main.add(hero)
  noteRoute("/item/SERIES")

  check(
    "a truncated description preview is a control the remote can land on",
    focusables().includes(written as unknown as HTMLElement),
    label(active),
  )
  check(
    "and the banner's copy holds no separate read-more link under it",
    hero.querySelectorAll(".hero-more, .more-link").length === 0,
    label(active),
  )
  placeFocus(written as unknown as HTMLElement)
  check("and the remote can rest on the description preview without opening anything", active === written, label(active))
}

/** Closing the full-description overlay leaves the preview unhighlighted and lands below it. */
function testDescriptionOverlayClose() {
  clearSeats()
  resetFocusState()
  const { main } = shell()
  const hero = new El("header", "hero stage-copy browse-hero")
  hero.place(60, 0, 1920, 300)
  const synopsis = new El("div", "hero-synopsis")
  const written = new El("button", "overview clamp synopsis-control")
  written.text = "A long description the preview clamps while the overlay holds the rest."
  written.place(120, 200, 720, 72)
  const links = new El("p", "meta-links genre-pills")
  const chip = new El("a", "").attr("href", "/library/L1?genre=Drama")
  chip.text = "Drama"
  chip.place(450, 290, 110, 40)
  links.add(chip)
  synopsis.add(written)
  hero.add(synopsis, links)
  main.add(hero)
  noteRoute("/item/SERIES")

  placeFocus(written)
  leaveDescriptionOverlay(written as unknown as HTMLElement)
  check(
    "closing the description overlay leaves the preview without the remote highlight",
    !written.classes.includes("dpad-focus"),
    written.className,
  )
  check(
    "and puts the remote on the next control below the preview",
    active === chip,
    label(active),
  )
}

/**
 * The television's screensaver hands the picture back with the page's focus gone: Android's
 * WebView drops the focused element across a focus loss (Chromium bug 41379383), and every D-pad
 * press then has nowhere to move from - the app looks frozen until it is restarted. Coming back
 * lands the remote on the page's own control, and leaves a screen that already holds one, or that
 * answers its own keys, alone.
 */
function testScreensaverFocusRestore() {
  clearSeats()
  resetFocusState()
  const { main } = shell()
  const layout = new El("button", "settings-value")
  layout.text = "Home & layout"
  layout.place(120, 200, 600, 80)
  const about = new El("button", "settings-value")
  about.text = "About"
  about.place(120, 300, 600, 80)
  main.add(layout, about)
  noteRoute("/settings")

  active = null
  check("the screensaver leaves the page with nothing focused", doc.activeElement === bodyNode, label(active))
  check(
    "coming back puts the remote on the page's own control",
    restoreRemoteFocus() && active === layout,
    label(active),
  )

  resetFocusState()
  placeFocus(about)
  check(
    "a page that still holds a control keeps it",
    restoreRemoteFocus() && active === about,
    label(active),
  )

  resetFocusState()
  active = null
  const playing = shell()
  const player = new El("div", "player")
  player.place(0, 0, 1920, 1080)
  playing.main.add(player)
  check(
    "the player answers its own keys and is left alone",
    restoreRemoteFocus() && active === null,
    label(active),
  )

  resetFocusState()
  shell()
  noteRoute("/settings")
  check(
    "a page with nothing to land on is looked at again rather than given up on",
    restoreRemoteFocus() === false && active === null,
    label(active),
  )
}

installDom()
trackSeats()
testLandingPolicy()
testHomeRow()
testHeroAndFirstRow()
testShelfSeeAll()
testActorCarousel()
testLibraryGrid()
testSearchConsole()
testSearchResult()
testNestedBack()
testDelayedList()
testMissingTarget()
testRailIsNotASeat()
testSeasonWalk()
testSeasonPageWalk()
testSynopsisControl()
testDescriptionOverlayClose()
testScreensaverFocusRestore()
testRailEntry()
testLibraryToolbar()
testLibraryToolbarShapes()
testManageGrid()
testManageList()
testFavoritesWalk()
testWorthFilterWalk()
testPlayerPopup()
testSettingsNavigation()
testCompactLayoutWalk()
testSettingsBack()
testSettingsLandingRail()
testEpisodeRowScroll()
testEpisodeRowPlays()
testSeasonBack()
testCollectionGrid()
testCollectionsRow()
testPersonFilmography()
testPersonChain()
testCrewRow()
testGenreDiscovery()
testStudioDiscovery()
testFilmFactLinks()
testStudioStrip()
testClearingAndOverlays()
testFadedPanel()
testFocusDeclarations()
testScreenOpensAtTop()
/**
 * The artwork picker: a dialog the remote has to be able to use on its own.
 *
 * The wall of posters is taller than the box it is drawn in, so a press that moves down it has to
 * scroll the wall - not the Manage page behind the scrim, which would leave the viewer picking
 * from pictures they cannot see and closing the dialog somewhere else on the page. The check is
 * the geometry the report was about: the tab row lands the remote in the wall, the wall brings the
 * focused tile into its own window, and the page under the dialog does not move.
 */
function testArtworkDialog() {
  const { main } = shell()
  const scrim = new El("div", "match-scrim")
  scrim.place(0, 0, 1920, 1080)
  const dialog = new El("div", "match-dialog")
  dialog.place(80, 400, 920, 720)
  const head = new El("div", "match-head")
  const close = new El("button", "btn icon-btn")
  close.text = "Close"
  close.place(100, 1240, 44, 44)
  head.add(close)
  const tabs = new El("div", "art-tabs")
  tabs.place(100, 420, 300, 40)
  const postersTab = new El("button", "on").attr("role", "tab").attr("aria-selected", "true")
  postersTab.text = "Posters"
  postersTab.place(100, 420, 90, 34)
  const backdropsTab = new El("button").attr("role", "tab").attr("aria-selected", "false")
  backdropsTab.text = "Backdrops"
  backdropsTab.place(100, 520, 110, 34)
  tabs.add(postersTab, backdropsTab)
  const wall = new El("div", "art-grid")
  wall.place(200, 420, 880, 320)
  wall.clientHeight = 320
  wall.scrollHeight = 900
  // Two rows of three, the second one below the wall's own window: the press that reaches it has to
  // move the wall, which is what the report's overlapped, unreachable pictures came down to.
  const tiles = [0, 1, 2, 3, 4, 5].map((index) => {
    const tile = new El("button", "art-choice")
    tile.place(210 + Math.floor(index / 3) * 290, 430 + (index % 3) * 290, 270, 160)
    wall.add(tile)
    return tile
  })
  dialog.add(head, tabs, wall)
  scrim.add(dialog)
  // The scrim is rendered inside the page column (`.main`), which is what makes the guard real: a
  // reveal that is not taught about the dialog finds `.main` and parks the tile in the page, and
  // this page's offset moves. Scrim on the body would let both halves pass without testing anything.
  main.add(scrim)

  postersTab.focus()
  moveFocus("ArrowDown")
  run(60)
  check("Down from the picker's tabs lands in its wall", active !== null && wall.children.includes(active as El), label(active))

  const firstTile = active as El
  moveFocus("ArrowDown")
  run(60)
  check("and Down moves to the row below the first", active !== null && active !== firstTile, label(active))
  check(
    "the wall scrolls itself to keep that tile in view",
    wall.scrollTop > 0,
    `wall ${wall.scrollTop}`,
  )
  // The tile is below the wall's window and the page column holds the scrim: without the dialog
  // being its own scroller, parking that tile moves `.main` instead (measured: ~194px).
  check(
    "and the page column under the dialog is not scrolled to reach it",
    main.scrollTop === 0,
    `page ${main.scrollTop}`,
  )

  // The remote losing its place - a screensaver taking the picture, the browser dropping focus - and
  // coming back to a press: it lands on the tab in force, not on the close button or the other tab.
  postersTab.attr("aria-selected", "false")
  backdropsTab.attr("aria-selected", "true")
  active = null
  moveFocus("ArrowDown")
  run(60)
  check("a press with the remote's focus lost lands inside the dialog", active !== null && (active as El).closest(".match-scrim") === scrim, label(active))
  check("and it lands on the tab in force, not on the first control", active === backdropsTab, label(active))
}

testRailClampAndBack()
testRailBackAfterHeroTurn()
testLibraryHeroToolbar()
testLibraryHeroRowAboveGrid()
testLibraryHeroAfterSlideTurn()
testGridRailExit()
testDetailDestinations()
testArtworkDialog()
console.log(failures === 0 ? "\nAll navigation checks passed." : `\n${failures} navigation check(s) failed.`)
if (failures > 0) throw new Error(`${failures} navigation check(s) failed`)

