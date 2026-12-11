/**
 * The Home fold, measured rather than reasoned about - and the season page's episode row with it.
 *
 * `tools/foldProbe.html` draws Home from the app's own stylesheet and reports, in design units,
 * where the first row's artwork and its caption end relative to the bottom edge of the screen.
 * This drives that page in a headless browser at 1080p, 1440p and 4K and checks the two things
 * the viewer sees: the artwork is above the fold, and so is the caption under it.
 *
 * `tools/seasonProbe.html` draws a season page's episode row the same way - the real classes, the
 * app's own navigation engine bundled into the page - and walks it with the remote from the first
 * episode to the last and back. The viewer's complaint was that the cards run past the right edge
 * and the row never follows; the checks below state what has to be true instead: the strip is
 * narrower than its own contents (so it has something to scroll), it follows the remote at both
 * ends, the card the remote lands on is inside it, focus stays in the row, and the page itself
 * never moves sideways. The same page measures the banner that carries the show and the episode the
 * remote is on: the show's logo begins level with the season poster's top edge, and the episode is
 * described in the banner rather than under the row.
 *
 * The viewport is set through the DevTools protocol rather than with `--window-size`, because a
 * window cannot be larger than the desktop it opens on: a 4K panel would otherwise be measured at
 * whatever height the machine running the check happens to have.
 *
 * It is the only harness here that needs a real layout engine, and it says so: with no browser to
 * drive it fails with a message naming the paths it looked in and the environment variable that
 * overrides them, rather than passing on nothing.
 *
 * Run it with `npm run foldcheck`.
 */
import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

let failures = 0

function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail ? ` - ${detail}` : ""}`)
}

/** The browsers this knows how to drive, in the order it looks for them. */
function findBrowser() {
  const named = process.env.MIRU_CHROME
  if (named) return existsSync(named) ? named : null
  const candidates = [
    `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env["ProgramFiles(x86)"]}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${process.env["ProgramFiles(x86)"]}\\Microsoft\\Edge\\Application\\msedge.exe`,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ]
  return candidates.find((path) => path && existsSync(path)) ?? null
}

/** A panel, as the television reports it: a width and a height in CSS pixels. */
interface Panel {
  name: string
  width: number
  height: number
}

const PANELS: Panel[] = [
  { name: "1080p", width: 1920, height: 1080 },
  { name: "1440p", width: 2560, height: 1440 },
  { name: "4K", width: 3840, height: 2160 },
]

/** A box on a page, in the design units the television layout is drawn in. */
interface Box {
  top: number
  bottom: number
  left: number
  right: number
  height: number
}

/**
 * A group of fact-link chips: how many doors it holds, how many rows they are drawn in, how big each
 * one is, whether the group is one line that scrolls or a row that wraps, and what the chips are
 * painted with. A group that does not fit the copy's width either wraps onto the next line (the
 * genres) or scrolls sideways inside the strip (the studios).
 */
interface ChipGroup {
  count: number
  rows: number
  height: number
  font: number
  /** The furthest right any chip in the group reaches. */
  widest: number
  top: number
  bottom: number
  /** One line that does not wrap. */
  nowrap: boolean
  /** The group is longer than the box it is drawn in, so it scrolls sideways. */
  scrolls: boolean
  /** A chip whose own text is wider than the box it was given: text squeezed to fit. */
  squashed: boolean
  fill: string
  outline: string
  gradient: string
  text: string
}

/**
 * A title's own page as it is drawn: its poster and its copy, the description in that copy, the two
 * groups of fact links under it and the band of its own actions under those.
 */
interface DetailPage {
  lefts: { poster: number; copy: number; actions: number; heading: number; row: number; grid: number }
  edges: { logo: number; group: number; row: number; grid: number }
  screen: number
  wide: number
  overflow: number
  film: {
    /** The lines the description occupies, and what its own box says about the text inside it. */
    lines: number
    clamped: string
    clipped: boolean
    /** Controls under the description that open the rest of it: a title's own page draws none. */
    reveal: number
    description: Box
    copy: Box
    head: Box
    genres: ChipGroup
    studios: ChipGroup
    actions: Box
    /** The space between the band of actions and the first heading the page draws under it. */
    castGap: number
    /** What the page's primary action is painted with: the app's gradient, and nothing else here. */
    primaryGradient: string
  }
}

interface FoldReport {
  /** Which first row was measured: a row of posters, or a row of landscape cards. */
  row: "poster" | "wide"
  viewport: { width: number; height: number }
  zoom: number
  fold: number
  rectScale: number
  rail: number
  hero: { top: number; bottom: number }
  rowTop: number
  headingBottom: number
  /** The home screen's one left edge, in design units: the hero's copy, the heading, the card. */
  lefts: { hero: number; heading: number; card: number }
  /** The header's outer edges in design units: the logo's left, the group's right, the strip's. */
  edges: { logo: number; group: number; strip: number }
  art: { top: number; bottom: number; height: number }
  caption: { top: number; bottom: number; height: number }
  copy: { top: number; bottom: number; height: number; actionsBottom: number; synopsisBottom: number; actionsTop: number }
  parts: { eyebrow: number; "hero-title": number; "hero-episode": number; kicker: number; overview: number; actions: number }
  artInside: boolean
  captionInside: boolean
  /** The library page's own fold, measured in the same run: its hero, its heading and its grid. */
  library: {
    hero: { top: number; bottom: number; height: number }
    head: { top: number; bottom: number }
    count: { top: number; bottom: number }
    tools: { top: number; bottom: number }
    gridTop: number
    art: { top: number; bottom: number; height: number }
    caption: { top: number; bottom: number; height: number }
    /** The copy the library's hero carries: the description, the buttons, and the title's own box. */
    copy: {
      top: number
      bottom: number
      height: number
      synopsisBottom: number
      actionsTop: number
      title: number
      /** The copy's own box, padding included: what the hero is as tall as when the copy needs more
          room than the share of the screen the composition stands at. */
      box: number
    }
    /** The description itself, as it is drawn: its own box, its lines, and whether any of it was cut
        off - a clamped paragraph reports its content as taller than the box it was given. */
    description: { top: number; bottom: number; height: number; lineHeight: number; lines: number; clipped: boolean }
    /** Whether the whole copy stayed inside the hero, and whether the page under it followed. */
    copyInside: boolean
    headFollowsHero: boolean
    lefts: { hero: number; heading: number; card: number }
    edges: { logo: number; group: number; grid: number }
    headInside: boolean
    countInside: boolean
    toolsInside: boolean
    gridTopInside: boolean
    artInside: boolean
    captionInside: boolean
  }
  /** A film's own page, measured in the same run: its copy, its fact links and its action band. */
  detail: DetailPage
}

/** Just enough of the DevTools protocol to set a viewport and read a value back. */
class Session {
  private socket: WebSocket
  private next = 0
  private waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()

  private constructor(socket: WebSocket) {
    this.socket = socket
    socket.addEventListener("message", (event: MessageEvent) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message: string } }
      if (message.id === undefined) return
      const pending = this.waiting.get(message.id)
      if (!pending) return
      this.waiting.delete(message.id)
      if (message.error) pending.reject(new Error(message.error.message))
      else pending.resolve(message.result)
    })
  }

  static async open(url: string) {
    const socket = new WebSocket(url)
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve())
      socket.addEventListener("error", () => reject(new Error("could not attach to the browser")))
    })
    return new Session(socket)
  }

  send(method: string, params: Record<string, unknown> = {}) {
    const id = (this.next += 1)
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate(expression: string) {
    const result = (await this.send("Runtime.evaluate", { expression, returnByValue: true })) as {
      result?: { value?: unknown }
    }
    return result.result?.value
  }

  close() {
    this.socket.close()
  }
}

async function waitFor<T>(what: string, attempt: () => Promise<T | null>, timeout = 20_000) {
  const until = Date.now() + timeout
  for (;;) {
    const value = await attempt().catch(() => null)
    if (value) return value
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
}

/**
 * One browser, kept open for every panel so the measurements share a run. The viewport override
 * is what makes a 4K panel measurable on a smaller desktop: the page sees exactly that viewport,
 * and nothing else on the machine has to be that size.
 *
 * `query` is what the probe is asked for on top of the page it draws - `?synopsis=long` for the
 * tallest copy a library's hero can carry, and so on - the same way `measureSeason` asks for one.
 */
async function measureAll(browser: string, probe: string, panels: Panel[], query = "") {
  const port = 9400 + Math.floor(Math.random() * 400)
  const profile = mkdtempSync(join(tmpdir(), "miru-fold-"))
  const child = spawn(
    browser,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  )

  try {
    const target = await waitFor("the browser to start", async () => {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`)
      const list = (await response.json()) as { type: string; webSocketDebuggerUrl?: string }[]
      return list.find((entry) => entry.type === "page" && entry.webSocketDebuggerUrl) ?? null
    })
    const session = await Session.open(target.webSocketDebuggerUrl as string)
    try {
      await session.send("Page.enable")
      const reports: { panel: Panel; report: FoldReport }[] = []
      for (const panel of panels) {
        for (const row of ["poster", "wide"] as const) {
          await session.send("Emulation.setDeviceMetricsOverride", {
            width: panel.width,
            height: panel.height,
            deviceScaleFactor: 1,
            mobile: false,
          })
        await session.send("Page.navigate", { url: `${probe}?row=${row}${query.replace(/^\?/, "&")}` })
        const text = await waitFor(`${panel.name} to measure itself`, async () => {
          const value = await session.evaluate("document.getElementById('probe').textContent")
          return typeof value === "string" && value !== "pending" ? value : null
        })
        const report = JSON.parse(text as string) as FoldReport
        if (report.viewport.width !== panel.width || report.viewport.height !== panel.height) {
          throw new Error(
            `asked for ${panel.width}x${panel.height}, the browser measured ${report.viewport.width}x${report.viewport.height}`,
          )
        }
        if (report.row !== row) throw new Error(`asked for a first row of ${row} cards, measured ${report.row}`)
        reports.push({ panel, report })
        }
      }
      return reports
    } finally {
      session.close()
    }
  } finally {
    child.kill()
    // Chrome keeps the profile's files open for a moment after it is told to stop; a failed
    // tidy-up is not a reason to lose the measurement, so it is left to the system to clear.
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    } catch {
      /* the temporary profile can wait for the next sweep of the temp folder */
    }
  }
}
/** What the season row probe reports: the strip, the two ends of the walk, and the season row. */
interface SeasonStrip {
  clientWidth: number
  scrollWidth: number
  scrollLeft: number
  left: number
  right: number
  index: number
  inRow: boolean
  cardLeft: number
  cardRight: number
  cardInside: boolean
  /** The still with the ring a focused card draws 3 units outside itself, inside the row. */
  ringInside: boolean
  /** Whether this still was outside the row before the press that reached it. */
  needed: boolean
  /** The still's own width, in the design units the row is drawn in. */
  artWidth: number
}

/** Where one press of the walk left the remote, and which group of the page that control is in. */
interface WalkStep {
  name: string
  group: "hero" | "episodes" | "actions" | "cast" | "seasons" | "rail" | "other" | "none"
  inRow: boolean
}

/** The browse page's own shape, in design units, measured before the remote touched it. */
interface BrowseShape {
  /** The height of the television's canvas, which is what the layout is drawn against. */
  fold: number
  banner: { top: number; bottom: number }
  bannerHeight: number
  /** The season's own poster, in the banner beside the copy: the page's featured artwork. */
  poster: { top: number; bottom: number; width: number; height: number; radius: string }
  /** The film page's own featured poster, measured in the same engine: the box a season's has to be. */
  filmPoster: { width: number; height: number; radius: string }
  /** The show's own logo, and the title's box it sits in at the top of the banner's copy. */
  logo: { top: number; bottom: number; height: number }
  title: { top: number; bottom: number; height: number }
  /** The episode the remote is on, described in the banner under the show's logo. */
  episode: { top: number; bottom: number; height: number }
  /** The copy the banner carries: it has to fit inside the banner rather than be clipped by it. */
  copy: { top: number; bottom: number; height: number }
  /**
   * The episode's own description, drawn in full in the banner: its box, how many lines it takes,
   * and whether any of it is hidden. Nothing is cut off it and no control is drawn under it.
   */
  description: { top: number; bottom: number; height: number; lines: number; clamped: string; clipped: boolean } | null
  /**
   * The control that reveals the rest of the show's own synopsis when it does not fit, when a page
   * draws one: `null` on a page that draws none, which is every page whose description is an
   * episode's.
   */
  reveal: { top: number; bottom: number; width: number; height: number } | null
  season: { top: number; bottom: number }
  block: { top: number }
  row: { top: number; bottom: number }
  art: { top: number; bottom: number; width: number; height: number }
  actions: { top: number }
  /** The one content boundary, as each block of the page begins on it. */
  edges: { poster: number; copy: number; episode: number; season: number; row: number; actions: number }
}

/** The season page walked with the remote: where each press of the walk landed. */
interface SeasonWalkReport {
  shape: "season" | "series"
  fromRail: WalkStep[]
  /** Down from the season selector on the season's page. */
  fromTabs: WalkStep[]
  /** Down from the seasons row on the show's page, which has no episode row to reach. */
  fromSeasons: WalkStep[]
  fromHero: WalkStep[]
  across: WalkStep[]
  rowDown: WalkStep[]
  /** Along the one band under the episode's details, sideways: the episode's action, then the title's. */
  bandAcross: WalkStep[]
  backUp: WalkStep[]
  castUp: WalkStep[]
  rowUp: WalkStep[]
  railAgain: WalkStep[]
  page: { top: number; left: number }
  rowScrollLeft: number
  /** Where the row had scrolled to at the end of the walk across it, in design units. */
  rowScrollAfterAcross: number
  /** The focused still and the row's box, in the design units the layout is drawn in. */
  art: { width: number; height: number }
  cardWidth: number
  strip: { left: number; right: number }
  /** The page's content boundary, as every block of the page begins on it. */
  edges: {
    poster: number
    copy: number
    title: number
    spot: number
    season: number
    row: number
    actions: number
    castHeading: number
    castCard: number
  }
  /** The same measurement taken before the remote touched the page. */
  rowArt: { width: number; height: number }
  /** On a show's page: where the seasons row and its first poster sit, in design units. */
  seasonRow: {
    fold: number
    top: number
    bottom: number
    cardTop: number
    cardBottom: number
    /** The card's own width, which is the app's poster size the page was drawn at. */
    cardWidth: number
    /** The artwork inside the card, which has to keep the app's 2:3 poster shape. */
    art: { width: number; height: number }
    artBottom: number
  } | null
  /**
   * On a show's page: the show's own head - the banner that describes the show, the band of the show's
   * own actions under it and the row of seasons under that - measured with the whole of the show's
   * description drawn in the banner.
   */
  showHead: {
    fold: number
    banner: { top: number; bottom: number; height: number }
    copy: { top: number; bottom: number }
    /** The show's own description: the whole of it, how many lines it takes, and whether anything is
        hidden. `reveal` counts the controls under it that open the rest of it, of which there are none. */
    synopsis: {
      top: number
      bottom: number
      height: number
      lines: number
      clamped: string
      clipped: boolean
      reveal: number
    }
    actions: { top: number; bottom: number }
    seasonRow: { top: number }
  } | null
}

/** Where one press of the library walk left the remote, and which group of the page that is. */
interface LibraryStep {
  name: string
  group: "toolbar" | "grid" | "rail" | "other" | "none"
  /** Which poster of the grid, when the press landed in the grid. */
  index: number
  left: number
}

/** The library toolbar and grid walked with the remote: where each press of the walk landed. */
interface LibraryWalkReport {
  size: "small" | "medium" | "large"
  scroll: number
  fromToolbar: LibraryStep[]
  backToToolbar: LibraryStep[]
  across: LibraryStep[]
  backAcross: LibraryStep[]
  downRow: LibraryStep[]
  upRow: LibraryStep[]
  scrolled: LibraryStep
  page: { top: number; left: number }
  /** The toolbar's controls, and the first row of posters, in the design units the page is drawn in. */
  tools: { label: string; left: number; centre: number }[]
  firstRow: { index: number; left: number; centre: number; width: number; height: number }[]
  grid: { left: number; right: number }
  cardWidth: number
  art: { width: number; height: number }
  rows: number
  columns: number
}

interface SeasonReport {
  strip: { clientWidth: number; scrollWidth: number; left: number; right: number }
  page: { left: number; right: number }
  atEnd: SeasonStrip
  atStart: SeasonStrip
  /** Every press of the walk, right to the last episode and back to the first. */
  right: SeasonStrip[]
  left: SeasonStrip[]
  railScrollLeft: number
  pageScrollLeft: number
  /** The row's own `scroll-snap-type`: it must not be a snap container. */
  snapType: string
  /** Where the page column sat while the remote walked the row, top edge. */
  pageScrollTop: { before: number; atStart: number; atEnd: number; back: number }
  /** The season selector's own box, and what it is made of: a strip that grows needs explaining. */
  seasonBox: { height: number; tab: { width: number; height: number }; padding: string; gap: string; font: string; wrap: string }
  /**
   * The one band under the episode's details: every control on it, where each one sits and how tall
   * it is. A season page carries one row of them - the episode's own watched state and the title's
   * own actions - so the row has to hold them all on one line, at one height.
   */
  actionsRow: { count: number; tops: number[]; heights: number[]; width: number; wraps: boolean }
  /** Where each block of the page begins, so the order they are read in can be asserted. */
  order: {
    title: number
    eyebrow: number
    facts: number
    episode: number
    episodeFacts: number
    overview: number
    links: number
    seasons: number
    row: number
    actions: number
  }
  pristine: BrowseShape
  seasonStrip: { clientWidth: number; scrollWidth: number; scrollLeft: number; left: number; right: number; cardIndex: number; cardInside: boolean }
}

/**
 * The season page's episode row, measured in the same browser: twelve episodes in the strip, and
 * the app's own navigation engine walking right along them. A grid item is as wide as its
 * contents unless it is told otherwise, so before the strip was given a width it could be
 * narrower than, `scrollWidth` and `clientWidth` were the same number - the row had nothing to
 * scroll, the page clipped the cards past its right edge, and the remote could land on an episode
 * that was not on screen with the row never following.
 */
async function measurePage<T>(browser: string, probe: string, panels: Panel[], query = "") {
  const port = 9400 + Math.floor(Math.random() * 400)
  const profile = mkdtempSync(join(tmpdir(), "miru-season-"))
  const child = spawn(
    browser,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  )

  try {
    const target = await waitFor("the browser to start", async () => {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`)
      const list = (await response.json()) as { type: string; webSocketDebuggerUrl?: string }[]
      return list.find((entry) => entry.type === "page" && entry.webSocketDebuggerUrl) ?? null
    })
    const session = await Session.open(target.webSocketDebuggerUrl as string)
    try {
      await session.send("Page.enable")
      const reports: { panel: Panel; report: T }[] = []
      for (const panel of panels) {
        await session.send("Emulation.setDeviceMetricsOverride", {
          width: panel.width,
          height: panel.height,
          deviceScaleFactor: 1,
          mobile: false,
        })
        await session.send("Page.navigate", { url: probe + query })
        const text = await waitFor(`${panel.name} to measure the page`, async () => {
          const value = await session.evaluate("document.getElementById('probe').textContent")
          return typeof value === "string" && value !== "pending" ? value : null
        })
        reports.push({ panel, report: JSON.parse(text as string) as T })
      }
      return reports
    } finally {
      session.close()
    }
  } finally {
    child.kill()
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    } catch {
      /* the temporary profile can wait for the next sweep of the temp folder */
    }
  }
}

/** The episode row probe: the row's own geometry and where the remote's walk left it. */
function measureSeason(browser: string, probe: string, panels: Panel[], query = "") {
  return measurePage<SeasonReport>(browser, probe, panels, query)
}



// The harness is bundled into node_modules before it runs, so the probe page is found from the
// project root rather than from this file's own folder.
const probe = pathToFileURL(resolve("tools/foldProbe.html")).href
const browser = findBrowser()
if (!browser) {
  console.log("FAIL no browser to measure with")
  console.log("     set MIRU_CHROME to a Chrome or Edge executable, or open")
  console.log(`     ${probe} by hand and read the report it prints.`)
  throw new Error("no browser to measure with")
}

console.log(`Measuring with ${browser}\n`)
for (const { panel, report } of await measureAll(browser, probe, PANELS)) {
  const slack = Math.round((report.fold - report.caption.bottom) * 10) / 10
  console.log(`${panel.name}, first row of ${report.row} cards - ${report.viewport.width}x${report.viewport.height}`)
  console.log(
    `     canvas ${report.fold} units  rail ${report.rail}  hero ${report.hero.top}..${report.hero.bottom}\n` +
      `     copy ${report.copy.top}..${report.copy.bottom} (${report.copy.height} tall, actions end ${report.copy.actionsBottom})\n` +
      `     description ends ${report.copy.synopsisBottom}, the actions begin ${report.copy.actionsTop} - ` +
      `a ${Math.round((report.copy.actionsTop - report.copy.synopsisBottom) * 10) / 10} step\n` +
      `     lines: eyebrow ${report.parts.eyebrow}  title ${report.parts["hero-title"]}  episode ${report.parts["hero-episode"]}  ` +
      `kicker ${report.parts.kicker}  synopsis ${report.parts.overview}  actions ${report.parts.actions}\n` +
      `     heading ends ${report.headingBottom}  art ${report.art.top}..${report.art.bottom} (${report.art.height} tall)  ` +
      `caption ends ${report.caption.bottom} - clears the fold by ${slack} units`,
  )
  check(
    `${panel.name} (${report.row}): the first row's artwork is above the fold`,
    report.artInside,
    `ends at ${report.art.bottom} of ${report.fold}`,
  )
  check(
    `${panel.name} (${report.row}): and so is the caption under it`,
    report.captionInside,
    `ends at ${report.caption.bottom} of ${report.fold}`,
  )
  check(
    `${panel.name} (${report.row}): the row follows the hero rather than overlapping it`,
    report.rowTop >= report.hero.bottom,
    `row starts at ${report.rowTop}, hero ends at ${report.hero.bottom}`,
  )
  /* The home screen's one left edge. The hero's card, the heading over the row and the first card
     in it are three different boxes, and the viewer reads down the left of the screen: a heading
     that begins somewhere else is the complaint this answers. Measured rather than asserted of
     the stylesheet, because it is the rendered edge that has to agree; the copy inside the card
     is inset by the card's own padding, as text inside a card is. */
  check(
    `${panel.name} (${report.row}): the hero's card, the heading and the first card share a left edge`,
    Math.abs(report.lefts.hero - report.lefts.heading) <= 1 && Math.abs(report.lefts.heading - report.lefts.card) <= 1,
    `hero ${report.lefts.hero}, heading ${report.lefts.heading}, card ${report.lefts.card}`,
  )
  /* The header sits on the same pair of boundaries the page below it does. Its left edge is the
     logo's own visible edge, and its right edge is the outer edge of the group on the right of it,
     so a header inset that does not match the content's is a logo floating to the left of the
     title and controls hanging past the last poster. Measured, at every panel size. */
  check(
    `${panel.name} (${report.row}): the logo begins where the hero's card and the first card begin`,
    Math.abs(report.edges.logo - report.lefts.hero) <= 1 && Math.abs(report.edges.logo - report.lefts.card) <= 1,
    `logo ${report.edges.logo}, hero ${report.lefts.hero}, card ${report.lefts.card}`,
  )
  check(
    `${panel.name} (${report.row}): the right-hand group ends where the strip's content ends`,
    Math.abs(report.edges.group - report.edges.strip) <= 1,
    `group ends at ${report.edges.group}, the strip's content at ${report.edges.strip}`,
  )
  check(
    `${panel.name} (${report.row}): the hero is a fixed share of the screen, not a floor of its own`,
    report.hero.bottom - report.hero.top < report.fold * 0.45,
    `hero is ${Math.round((report.hero.bottom - report.hero.top) * 10) / 10} of ${report.fold}`,
  )
  check(
    `${panel.name} (${report.row}): the title, facts, synopsis and actions all fit inside the hero`,
    report.copy.top >= report.hero.top - 0.5 && report.copy.actionsBottom <= report.hero.bottom + 0.5,
    `copy ${report.copy.top}..${report.copy.actionsBottom} in hero ${report.hero.top}..${report.hero.bottom}`,
  )
  check(
    `${panel.name} (${report.row}): and the title's own box is the height the composition reserves, not a box the copy squeezed`,
    report.parts["hero-title"] >= 91.5 && report.parts["hero-title"] <= 92.5,
    `title box ${report.parts["hero-title"]}`,
  )
  /* The description is the last of the copy's lines and the row of actions is what the viewer came
     for, so the buttons stand a deliberate step below the description rather than on the copy's own
     6px rhythm. The hero pays for that step out of the room it leaves above its copy - which is what
     the check above measures - so the step can never push the title, the facts or the synopsis out
     of the hero, and the hero's own height, the heading under it and the first row of posters are
     untouched by it. */
  check(
    `${panel.name} (${report.row}): the description and the row of actions are set a deliberate step apart`,
    report.copy.actionsTop - report.copy.synopsisBottom >= 12 && report.copy.actionsTop - report.copy.synopsisBottom <= 20,
    `description ends ${report.copy.synopsisBottom}, actions begin ${report.copy.actionsTop}`,
  )
  /* The metadata line - the year, the runtime, what is left, the rating, the scores and the finish
     time - is held to the same two rows the synopsis beside it is: a longer line wraps inside the
     box the hero reserves for it rather than pushing the synopsis, the actions or the first row of
     posters below the fold. */
  check(
    `${panel.name} (${report.row}): the metadata line stays in the rows the hero reserves for it`,
    report.parts.kicker > 0 && report.parts.kicker <= report.parts.overview * 1.05,
    `line ${report.parts.kicker}, synopsis ${report.parts.overview}`,
  )
  /* The library page's own fold, measured in the same run. A library's hero is the same `Hero`
     component Home uses, so it stands at the same share of the screen - and the heading, the count,
     the tools and the top of the grid have to be on screen under it. That is what a library page drawn
     from `.hero`'s own 520px floor could not do: on the 844-unit canvas that floor is 62% of the
     screen, and the heading, the count and the whole first row sat below the bottom edge.

     The share is a floor rather than a height, but the description is held to three lines like every
     other hero, so a long synopsis no longer grows the block. `?synopsis=long` below still measures
     the longest one a server sends. */
  const library = report.library
  const share = report.fold * 0.42
  console.log(
    `     library: hero ${library.hero.top}..${library.hero.bottom} (${library.hero.height} tall, ` +
      `a share of ${Math.round(share * 10) / 10})  ` +
      `head ends ${library.head.bottom}  count ends ${library.count.bottom}  tools end ${library.tools.bottom}\n` +
      `     grid starts ${library.gridTop}  art ${library.art.top}..${library.art.bottom}  caption ends ${library.caption.bottom}`,
  )
  /* A library opens on featured titles drawn by the same cinematic hero Home uses - so it stands at
     the one cinema share of the screen, and the library's own name, count and tools follow it above
     the grid. What has to be true is that the hero is the one composition rather than a band of its
     own, that its copy stays inside it, and that the heading, the count, the tools and the first
     row of posters are still on the screen under it. */
  check(
    `${panel.name} (${report.row}): a library opens on a featured title at the cinema share of the screen`,
    library.hero.height >= report.fold * 0.63 && library.hero.height <= report.fold * 0.69,
    `hero ${library.hero.height} of ${report.fold}`,
  )
  check(
    `${panel.name} (${report.row}): and the library's heading, count and tools follow it on screen`,
    library.headInside &&
      library.head.top >= library.hero.bottom - 0.5 &&
      library.countInside &&
      library.toolsInside,
    `hero ends ${library.hero.bottom}, heading ${library.head.top}..${library.head.bottom}, ` +
      `count ends ${library.count.bottom}, tools end ${library.tools.bottom} of ${report.fold}`,
  )
  check(
    `${panel.name} (${report.row}): the grid begins on screen, not below the bottom edge`,
    library.gridTopInside,
    `grid starts ${library.gridTop} of ${report.fold}`,
  )
  check(
    `${panel.name} (${report.row}): and the first row's posters begin on the screen under the hero`,
    library.art.top < report.fold && library.art.bottom > library.art.top,
    `art ${library.art.top}..${library.art.bottom} of ${report.fold}`,
  )
  /* The library's heading and its first card sit on the page's one inset, and the hero's copy is set
     on the same token (`--content-pad`, the page's inset plus the strip's): the probe's synthetic
     hero copy is measured against the stylesheet's own statement rather than a second pad the
     probe has no page column for. */
  check(
    `${panel.name} (${report.row}): the library's heading and its first card share a left edge`,
    Math.abs(library.lefts.heading - library.lefts.card) <= 1,
    `heading ${library.lefts.heading}, card ${library.lefts.card}`,
  )
  check(
    `${panel.name} (${report.row}): and the hero's copy stands on that same page inset`,
    /\.hero\.hero-carousel \.hero-copy \{\s*\n\s*padding-left: var\(--content-pad\)/.test(readFileSync("src/styles.css", "utf8")) &&
      /--content-pad: calc\(var\(--page-pad\) \+ var\(--strip-pad\)\)/.test(readFileSync("src/styles.css", "utf8")),
    "styles.css",
  )
  check(
    `${panel.name} (${report.row}): and the header lines up with the library's content too`,
    Math.abs(library.edges.logo - library.lefts.heading) <= 1 && Math.abs(library.edges.group - library.edges.grid) <= 1,
    `logo ${library.edges.logo}, heading ${library.lefts.heading}, group ends ${library.edges.group}, grid content ends ${library.edges.grid}`,
  )
  /* The copy a library's hero carries - the title, the facts, the description and the row of buttons
     under it - measured the way Home's is. It is what the viewer reads before the grid, so the whole
     of it has to stay inside the hero, the title's own box has to be the height the composition
     reserves rather than a box the copy squeezed, and the buttons have to stand the deliberate step
     below the description that the page states for itself. None of it may reach the heading, the
     tools or the first row of posters under the hero. */
  const libraryCopy = library.copy
  console.log(
    `     library copy: ${libraryCopy.top}..${libraryCopy.bottom} (${libraryCopy.height} tall, title box ${libraryCopy.title})  ` +
      `description ends ${libraryCopy.synopsisBottom}, the actions begin ${libraryCopy.actionsTop}`,
  )
  check(
    `${panel.name} (${report.row}): a library's hero copy stays inside the hero it is drawn in`,
    libraryCopy.top >= library.hero.top - 0.5 && libraryCopy.bottom <= library.hero.bottom + 0.5,
    `copy ${libraryCopy.top}..${libraryCopy.bottom} in hero ${library.hero.top}..${library.hero.bottom}`,
  )
  check(
    `${panel.name} (${report.row}): the hero carries the title in its own box, its facts, its description and its actions`,
    libraryCopy.height > 100 && libraryCopy.title >= 112 && libraryCopy.title <= 113,
    `copy ${libraryCopy.height} tall, title box ${libraryCopy.title}`,
  )
  check(
    `${panel.name} (${report.row}): and nothing in the copy reaches the library's heading under the hero`,
    libraryCopy.bottom <= library.head.top - 8,
    `copy ends ${libraryCopy.bottom}, the heading begins ${library.head.top}`,
  )
  /* A film's page - the page type that used to begin at the page's own edge, `--strip-pad` to the
     left of everything else and off the header's logo. Its hero is the compact `.detail-hero`, not a
     `.hero`, and its poster and copy sit in a two-column grid, so it is the page that drifts first
     if the boundary is ever stated per page rather than once. Measured at every panel size, against
     the same logo and the same right-hand group the other pages are measured against. */
  const detail = report.detail
  console.log(
    `     detail: poster ${detail.lefts.poster}  copy ${detail.lefts.copy}  actions ${detail.lefts.actions}  heading ${detail.lefts.heading}  ` +
      `row card ${detail.lefts.row}  grid card ${detail.lefts.grid}`,
  )
  check(
    `${panel.name} (${report.row}): a film's poster, its heading and the first card of each block share one left edge`,
    Math.abs(detail.lefts.poster - detail.lefts.heading) <= 1 &&
      Math.abs(detail.lefts.heading - detail.lefts.row) <= 1 &&
      Math.abs(detail.lefts.row - detail.lefts.grid) <= 1,
    `poster ${detail.lefts.poster}, heading ${detail.lefts.heading}, row ${detail.lefts.row}, grid ${detail.lefts.grid}`,
  )
  check(
    `${panel.name} (${report.row}): the film's action band begins on the same edge as its poster`,
    Math.abs(detail.lefts.poster - detail.lefts.actions) <= 1,
    `poster ${detail.lefts.poster}, actions ${detail.lefts.actions}`,
  )
  check(
    `${panel.name} (${report.row}): and it is the same edge Home's copy begins on`,
    Math.abs(detail.lefts.poster - report.lefts.hero) <= 1,
    `film ${detail.lefts.poster}, home ${report.lefts.hero}`,
  )
  check(
    `${panel.name} (${report.row}): its copy keeps its own column, inside the boundary`,
    detail.lefts.copy > detail.lefts.poster,
    `poster ${detail.lefts.poster}, copy ${detail.lefts.copy}`,
  )
  check(
    `${panel.name} (${report.row}): the header lines up with a film's page as well`,
    Math.abs(detail.edges.logo - detail.lefts.poster) <= 1 && Math.abs(detail.edges.group - detail.edges.grid) <= 1,
    `logo ${detail.edges.logo}, poster ${detail.lefts.poster}, group ends ${detail.edges.group}, grid content ends ${detail.edges.grid}`,
  )
  check(
    `${panel.name} (${report.row}): and none of the page's blocks reach past the screen's right edge`,
    detail.wide <= detail.screen && detail.overflow <= 0.5,
    `widest box ends at ${detail.wide} of ${detail.screen}, overflow ${detail.overflow}`,
  )
  /* The film head's copy, as the page draws it: the whole of the description, the two groups of
     fact links under it, and the band of the film's own actions under those. The description is what
     this page is for and it is read in full where it stands - nothing clamped off it and no control
     under it that opens the rest, because there is no rest - and the two groups of doors under it are
     one hierarchy rather than two kinds of control: the genres keep the app's primary chip and the
     studios are the quieter, smaller group. Both groups wrap when they hold more names than one row
     takes, and none of it overlaps the band below it. */
  const film = detail.film
  console.log(
    `     film copy: description ${film.lines} lines (clamped ${film.clamped}, clipped ${film.clipped}, reveal ${film.reveal})  ` +
      `genres ${film.genres.count} in ${film.genres.rows} row(s) at ${film.genres.height}x${film.genres.font}  ` +
      `studios ${film.studios.count} in ${film.studios.rows} row(s) at ${film.studios.height}x${film.studios.font}` +
      `${film.studios.scrolls ? " (the row scrolls)" : ""}\n` +
      `     film page: ${film.castGap} between the action band and the CAST heading  ` +
      `genres ${film.genres.fill} within ${film.genres.outline}, studios ${film.studios.text} within ${film.studios.outline}`,
  )
  check(
    `${panel.name} (${report.row}): a film's description is held to three lines, with the shared preview opening the rest`,
    film.lines <= 4 && film.clipped === true && film.clamped === "3" && film.reveal >= 1,
    `lines ${film.lines}, clamped ${film.clamped}, clipped ${film.clipped}, reveal ${film.reveal}`,
  )
  check(
    `${panel.name} (${report.row}): and the copy it is drawn in fits inside the head it belongs to`,
    film.copy.top >= film.head.top - 0.5 && film.copy.bottom <= film.head.bottom + 0.5,
    `copy ${film.copy.top}..${film.copy.bottom} in head ${film.head.top}..${film.head.bottom}`,
  )
  check(
    `${panel.name} (${report.row}): the studio chips are the quieter group - smaller, and set in smaller type, than the genre chips`,
    film.studios.count > 0 && film.studios.height < film.genres.height && film.studios.font < film.genres.font,
    `studios ${film.studios.height}x${film.studios.font}, genres ${film.genres.height}x${film.genres.font}`,
  )
  /* The two groups of doors are drawn differently, and deliberately: a genre wraps inside the copy,
     because every genre a title has is worth reading at once, while the studios are one line that
     scrolls sideways inside the strip - the row is longer than the copy, and the remote's own press
     is what brings a chip into view, exactly as it does a poster in a row. Neither group is squeezed
     to fit: no chip's own text is wider than the box it was given, so a long studio name is read at
     the size the group is set in rather than shrunk to whatever the copy has left. */
  check(
    `${panel.name} (${report.row}): the genres wrap inside the copy and the studios are one line that scrolls`,
    film.genres.widest <= film.copy.right + 0.5 &&
      !film.genres.squashed &&
      film.studios.rows === 1 &&
      film.studios.nowrap &&
      film.studios.scrolls &&
      !film.studios.squashed,
    `genres ${film.genres.rows} row(s) to ${film.genres.widest}, studios ${film.studios.rows} row(s) to ${film.studios.widest} of the copy's ${film.copy.right}, ` +
      `scrolls ${film.studios.scrolls}, squeezed ${film.genres.squashed}/${film.studios.squashed}`,
  )
  /* The page's own rhythm between its head and its rows: the action band ends the head, and the first
     heading a film draws - CAST - stands a deliberate step under it, so the carousel below reads as
     the next thing on the page rather than as part of the band. */
  check(
    `${panel.name} (${report.row}): the action band and the CAST heading stand a deliberate step apart`,
    film.castGap >= 20 && film.castGap <= 24,
    `${film.castGap} between the band and the heading`,
  )
  /* The colour hierarchy, read from the rendered page rather than from the stylesheet: a genre chip is
     the app's own dark translucent fill with the accent's cyan outline and no gradient at all, a
     studio chip is the muted grey-blue the quieter group is drawn in, and the app's gradient belongs
     to the page's primary action and to nothing else on it. */
  check(
    `${panel.name} (${report.row}): a genre chip keeps a dark fill and a hairline of the accent, with no gradient`,
    film.genres.gradient === "none" &&
      film.genres.fill.includes("0, 0, 0") &&
      film.genres.outline.includes("0, 183, 255"),
    `fill ${film.genres.fill}, outline ${film.genres.outline}, background ${film.genres.gradient}`,
  )
  check(
    `${panel.name} (${report.row}): a studio chip is the quieter group, in the muted ink, with no gradient either`,
    film.studios.gradient === "none" &&
      film.studios.text.includes("167, 174, 187") &&
      film.studios.outline.includes("246, 242, 233"),
    `text ${film.studios.text}, outline ${film.studios.outline}, background ${film.studios.gradient}`,
  )
  check(
    `${panel.name} (${report.row}): and the primary action is a solid accent, the one filled control on the page`,
    !film.primaryGradient.includes("gradient"),
    `the primary action is painted with ${film.primaryGradient}`,
  )
  check(
    `${panel.name} (${report.row}): and the description, the two groups and the action band follow one another without overlapping`,
    film.description.bottom <= film.genres.top + 0.5 &&
      film.genres.bottom <= film.studios.top + 0.5 &&
      film.studios.bottom <= film.actions.top + 0.5,
    `description ends ${film.description.bottom}, genres ${film.genres.top}..${film.genres.bottom}, ` +
      `studios ${film.studios.top}..${film.studios.bottom}, actions from ${film.actions.top}`,
  )
  console.log("")
}

/* The same library page with the longest description a server sends. The preview stays at three
   lines and the hero keeps the share it reserves; the heading, count, tools and grid still follow it. */
console.log("\nThe library page with a description several times the length of the usual one\n")
for (const { panel, report } of await measureAll(browser, probe, PANELS, "?synopsis=long")) {
  const library = report.library
  const written = library.description
  const step = Math.round((library.copy.actionsTop - library.copy.synopsisBottom) * 10) / 10
  console.log(
    `     ${panel.name}: hero ${library.hero.top}..${library.hero.bottom} (${library.hero.height} tall, ` +
      `${Math.round((library.hero.height / report.fold) * 100)}% of the screen)\n` +
      `     description ${written.lines} lines ${written.top}..${written.bottom} (${written.height} tall, clipped ${written.clipped})\n` +
      `     heading ${library.head.top}..${library.head.bottom}  count ends ${library.count.bottom}  ` +
      `tools end ${library.tools.bottom}  grid begins ${library.gridTop}  ` +
      `art ${library.art.top}..${library.art.bottom} of ${report.fold}`,
  )
  /* The hero's description is held to the same three-line preview as every other hero, so however
     long the server's synopsis is the copy - and the hero with it - stays the size the page
     reserves, and the library's heading and grid still follow it. */
  check(
    `${panel.name} (long description): the description is held to its preview and does not grow the hero`,
    written.lines <= 4 && written.clipped === true && library.hero.height <= report.fold * 0.69,
    `description ${written.lines} lines ${written.top}..${written.bottom}, hero ${library.hero.height} of ${report.fold}`,
  )
  check(
    `${panel.name} (long description): and the library's heading and grid still begin under the hero`,
    library.head.top >= library.hero.bottom - 0.5 && library.gridTop >= library.head.bottom - 0.5 && library.gridTopInside,
    `hero ends ${library.hero.bottom}, head ends ${library.head.bottom}, grid begins ${library.gridTop}`,
  )
  console.log("")
}

// The probe drives the app's own navigation engine, so the engine is bundled for the page the way
// the app bundles it: one file, loaded before the probe's own script. The bundler is run as the
// npm scripts run it, because its own library reaches for `require` and cannot be bundled.
/* The bundler's `bin/esbuild` is a JavaScript entry on Windows and the binary itself on the other
   platforms, so the desktop the check is written on and the machine that builds the app both run
   the bundler rather than needing the same one. */
const bundler = resolve("node_modules/esbuild/bin/esbuild")
const bundlerArgs = [
  "src/lib/remote.ts",
  "--bundle",
  "--format=iife",
  "--global-name=miruRemote",
  "--log-level=warning",
  "--outfile=node_modules/.miru/remoteProbe.js",
]
execFileSync(
  process.platform === "win32" ? process.execPath : bundler,
  process.platform === "win32" ? [bundler, ...bundlerArgs] : bundlerArgs,
  { stdio: ["ignore", "ignore", "inherit"] },
)

const seasonProbe = pathToFileURL(resolve("tools/seasonProbe.html")).href
console.log("\nThe season page's episode row, with the remote walking right along it\n")

for (const { panel, report } of await measureSeason(browser, seasonProbe, PANELS)) {
  const steps = [...report.right, ...report.left]
  const movedRight = report.right.filter((step, index) => step.scrollLeft !== (index === 0 ? 0 : report.right[index - 1].scrollLeft)).length
  const movedLeft = report.left.filter(
    (step, index) => step.scrollLeft !== (index === 0 ? report.right[report.right.length - 1].scrollLeft : report.left[index - 1].scrollLeft),
  ).length
  const end = report.strip.scrollWidth - report.strip.clientWidth
  console.log(`${panel.name} - ${panel.width}x${panel.height}`)
  console.log(
    `     strip ${report.strip.clientWidth} wide, ${report.strip.scrollWidth} of cards\n` +
      `     at the end:  episode ${report.atEnd.index} at ${report.atEnd.cardLeft}..${report.atEnd.cardRight} ` +
      `inside ${report.strip.left}..${report.strip.right}, scrolled ${report.atEnd.scrollLeft}\n` +
      `     back at the start: episode ${report.atStart.index} at ${report.atStart.cardLeft}..${report.atStart.cardRight}, ` +
      `scrolled ${report.atStart.scrollLeft}\n` +
      `     ${report.right.length} presses right and ${report.left.length} back: every still inside the row ` +
      `${steps.filter((step) => step.cardInside).length}/${steps.length}, the ring inside ` +
      `${steps.filter((step) => step.ringInside).length}/${steps.length}, the row moved on ${movedRight} presses ` +
      `right and ${movedLeft} back, stills ${report.right[0]?.artWidth ?? 0} design units wide`,
  )
  check(
    `${panel.name}: the episode row is wider than the screen, so it has something to scroll`,
    report.strip.scrollWidth > report.strip.clientWidth,
    `strip ${report.strip.clientWidth} of ${report.strip.scrollWidth}`,
  )
  check(
    `${panel.name}: the row stays inside the page, whatever else the block carries`,
    report.strip.left >= report.page.left - 0.5 && report.strip.right <= report.page.right + 0.5,
    `strip ${report.strip.left}..${report.strip.right} against the page's ${report.page.left}..${report.page.right}`,
  )
  /* The measurement that tells a stated width from a derived one. The row's viewport is the
     page's column and nothing else, so the page's own padding is what sits either side of it. A
     row narrower than that has had its width derived by the engine from something else - and an
     engine that derives it from the stills instead makes the row as wide as the whole season,
     which is a row that runs past the screen and has nothing of its own to scroll. This is the
     defect, stated as a measurement rather than as a rule. */
  check(
    `${panel.name}: the row fills the page's column, rather than a width an engine derived`,
    Math.abs(report.strip.left - report.page.left - (report.page.right - report.strip.right)) <= 1,
    `margins ${report.strip.left - report.page.left} left and ${report.page.right - report.strip.right} right`,
  )
  /* The row is scrolled by the focus engine, never by the engine's own snapping: a still in this
     row carries no `scroll-snap-align`, so a snap container here is one the engine can never
     satisfy - and what an engine does with a programmatic scroll inside one it cannot satisfy is
     not the same on every WebView. */
  check(
    `${panel.name}: the row is not a snap container the engine can fight`,
    report.snapType === "none",
    `scroll-snap-type is ${report.snapType}`,
  )
  /* Walking a row sideways must not move the page up or down either: the row is the only thing
     that may move, and a page that shifts under the viewer is the same defect seen from the other
     axis. Measured across the walk rather than at its ends. */
  check(
    `${panel.name}: and walking the row never moved the page up or down`,
    report.pageScrollTop.atStart === report.pageScrollTop.atEnd && report.pageScrollTop.atEnd === report.pageScrollTop.back,
    `page top ${report.pageScrollTop.before} -> ${report.pageScrollTop.atStart} -> ${report.pageScrollTop.atEnd} -> ${report.pageScrollTop.back}`,
  )
  check(
    `${panel.name}: the row scrolled to follow the remote to the last episode`,
    report.atEnd.scrollLeft > 0 && report.atEnd.index > 0,
    `episode ${report.atEnd.index}, scrolled ${report.atEnd.scrollLeft}`,
  )
  check(
    `${panel.name}: the last episode the remote reached is inside the row`,
    report.atEnd.cardInside,
    `card ${report.atEnd.cardLeft}..${report.atEnd.cardRight} against ${report.strip.left}..${report.strip.right}`,
  )
  check(
    `${panel.name}: and focus stayed in the row rather than leaving it`,
    report.atEnd.inRow && report.atStart.inRow,
    `end ${report.atEnd.inRow}, start ${report.atStart.inRow}`,
  )
  check(
    `${panel.name}: walking back brings the row back with it`,
    report.atStart.index === 0 && report.atStart.cardInside && report.atStart.scrollLeft < report.atEnd.scrollLeft,
    `episode ${report.atStart.index} at ${report.atStart.cardLeft}..${report.atStart.cardRight}, scrolled ${report.atStart.scrollLeft}`,
  )
  check(
    `${panel.name}: the page itself did not move sideways`,
    report.pageScrollLeft === 0,
    `page scrolled ${report.pageScrollLeft}`,
  )
  check(
    `${panel.name}: the season row above it follows the remote too`,
    report.seasonStrip.scrollWidth <= report.seasonStrip.clientWidth ||
      (report.seasonStrip.scrollLeft > 0 && report.seasonStrip.cardInside),
    `strip ${report.seasonStrip.clientWidth} of ${report.seasonStrip.scrollWidth}, scrolled ${report.seasonStrip.scrollLeft}, card inside ${report.seasonStrip.cardInside}`,
  )
  // Every press of the walk, not only the two ends: the viewer's complaint is about the episode
  // the remote lands on part way along the row, which is where a row that followed only at its
  // ends would still be wrong.
  const outside = steps.filter((step) => !step.cardInside)
  check(
    `${panel.name}: every episode the remote reached is inside the row, going right and back`,
    outside.length === 0,
    outside.map((step) => `${step.index} at ${step.cardLeft}..${step.cardRight}`).join(", "),
  )
  check(
    `${panel.name}: every one of them keeps its focus ring inside the row too`,
    steps.every((step) => step.ringInside),
    steps.filter((step) => !step.ringInside).map((step) => String(step.index)).join(", "),
  )
  check(
    `${panel.name}: and focus was in the row at every press`,
    steps.every((step) => step.inRow),
    steps.filter((step) => !step.inRow).map((step) => String(step.index)).join(", "),
  )
  // The row has to move for a still that was not already showing - unless it has reached its own
  // end, where there is nowhere left to scroll to.
  const stuck = report.right.filter(
    (step, index) => step.needed && step.scrollLeft === (index === 0 ? 0 : report.right[index - 1].scrollLeft) && step.scrollLeft !== end,
  )
  check(
    `${panel.name}: the row moved for every still that was not already in view`,
    stuck.length === 0,
    stuck.map((step) => `${step.index} at ${step.cardLeft}..${step.cardRight}`).join(", "),
  )
  /* The row stops at its own end rather than running past it. The offset the browser reports is
     quantised to the panel's own pixels - at 1080p the television build's zoom makes one layout
     unit about 1.28 of them - so the row is allowed the one unit that rounding costs it. */
  check(
    `${panel.name}: the first episode needed no scrolling, and the last did not run past the row's end`,
    report.right[0] !== undefined && report.right[0].scrollLeft === 0 && Math.abs(report.atEnd.scrollLeft - end) <= 1,
    `start ${report.right[0]?.scrollLeft ?? "?"}, end ${report.atEnd.scrollLeft} of ${end}`,
  )
  check(
    `${panel.name}: the top navigation was never scrolled sideways`,
    report.railScrollLeft === 0,
    `rail scrolled ${report.railScrollLeft}`,
  )
  // The row is not fixed by shrinking every episode: the stills keep the size the row is drawn
  // at, which is what keeps several of them readable from across the room. 360 design units of
  // the 1500-unit canvas, with the 16:9 still the card carries inside it.
  check(
    `${panel.name}: the stills keep the width the row is designed at`,
    report.right.length > 0 && report.right.every((step) => step.artWidth === report.right[0].artWidth) && report.right[0].artWidth === 360,
    `${report.right[0]?.artWidth ?? 0} design units`,
  )
  /* The page's own hierarchy, measured at every panel size: the cinematic banner that names the show
     across the top with the season's own poster in it and the episode the remote is on described under
     its logo, the season selector on its own row under the banner, the row of stills under the
     selector, and the one band under the row that settles the episode it chose. Everything here is
     measured from the real stylesheet, in the design units the layout is drawn in, so a panel size
     cannot change the answer. */
  const shape = report.pristine
  console.log(
    `     banner ${shape.banner.top}..${shape.banner.bottom} (${shape.bannerHeight} tall)  ` +
      `poster ${shape.poster.width}x${shape.poster.height} at ${shape.poster.top}..${shape.poster.bottom}  ` +
      `seasons ${shape.season.top}..${shape.season.bottom}  row ${shape.row.top}..${shape.row.bottom}  ` +
      `still ${shape.art.top}..${shape.art.bottom} of the ${shape.fold}-unit canvas\n` +
      `     copy ${shape.copy.top}..${shape.copy.bottom} (${shape.copy.height} tall)  ` +
      `logo ${shape.logo.top}..${shape.logo.bottom}  episode ${shape.episode.top}..${shape.episode.bottom}\n` +
      `     description ${shape.description ? `${shape.description.lines} lines ${shape.description.top}..${shape.description.bottom}` : "none"}  ` +
      `reveal ${shape.reveal ? "drawn" : "none"}  film poster ${shape.filmPoster.width}x${shape.filmPoster.height} r${shape.filmPoster.radius}\n` +
      `     edges poster/copy/episode/season/row/actions ${shape.edges.poster}/${shape.edges.copy}/${shape.edges.episode}/${shape.edges.season}/${shape.edges.row}/${shape.edges.actions}\n` +
      `     selector ${shape.seasonBox.height} tall, tab ${shape.seasonBox.tab.width}x${shape.seasonBox.tab.height}, ` +
      `padding ${shape.seasonBox.padding}, gap ${shape.seasonBox.gap}, font ${shape.seasonBox.font}, wrap ${shape.seasonBox.wrap}`,
  )
  check(
    `${panel.name}: the season's own poster stands in the banner, beside the copy`,
    shape.poster.top >= shape.banner.top - 1 &&
      shape.poster.bottom <= shape.banner.bottom + 1 &&
      shape.edges.copy > shape.edges.poster,
    `poster ${shape.poster.top}..${shape.poster.bottom} in banner ${shape.banner.top}..${shape.banner.bottom}, copy at ${shape.edges.copy}`,
  )
  /* The featured artwork is the film page's own box, measured in this same engine: the season's head
     and a film's head are drawn at one size, in the app's one 2:3 poster shape, so a season poster is
     never a size of its own and the viewer's Poster size setting never decides it. */
  check(
    `${panel.name}: and it is the featured poster a film's own page draws, to the unit and to the radius`,
    shape.poster.width === shape.filmPoster.width &&
      shape.poster.height === shape.filmPoster.height &&
      shape.poster.radius === shape.filmPoster.radius &&
      Math.abs(shape.poster.width - 320) < 1 &&
      Math.abs(shape.poster.height - 480) < 1,
    `season ${shape.poster.width}x${shape.poster.height} r${shape.poster.radius}, film ${shape.filmPoster.width}x${shape.filmPoster.height} r${shape.filmPoster.radius}`,
  )
  check(
    `${panel.name}: and it is drawn as the app's own 2:3 poster box`,
    Math.abs(shape.poster.width / shape.poster.height - 2 / 3) < 0.01,
    `${shape.poster.width}x${shape.poster.height}`,
  )
  /* The show's logo is the banner's first line on this page, and the season's poster is the banner's
     tallest block: the two begin on the same line, so the logo's top is level with the poster's top
     edge and the copy is read down from it rather than stacked up from the bottom of the banner. */
  check(
    `${panel.name}: the show's logo begins level with the season poster's own top edge`,
    Math.abs(shape.logo.top - shape.poster.top) <= 0.5 && Math.abs(shape.title.top - shape.poster.top) <= 0.5,
    `logo at ${shape.logo.top}, title's box at ${shape.title.top}, poster at ${shape.poster.top}`,
  )
  /* The head of the page is on the screen the page opens on: the whole of the featured artwork and
     the whole of the season selector. The banner is as tall as that artwork - a film's head is as
     tall as its poster for the same reason - so the row of stills below it is entered on screen and
     its caption is a short scroll away, which is measured here rather than assumed. */
  check(
    `${panel.name}: the featured artwork and the season selector are on screen when the page opens`,
    shape.poster.top >= 0 && shape.poster.bottom <= shape.fold && shape.season.bottom <= shape.fold,
    `poster ${shape.poster.top}..${shape.poster.bottom} and selector to ${shape.season.bottom} of the ${shape.fold}-unit canvas`,
  )
  check(
    `${panel.name}: and the carousel has been entered on screen, under the selector`,
    shape.art.top < shape.fold && shape.art.top >= shape.season.bottom - 1,
    `stills start at ${shape.art.top}, selector ends at ${shape.season.bottom}, of ${shape.fold}`,
  )
  check(
    `${panel.name}: the season selector sits under the banner, and the row of stills under the selector`,
    shape.season.top >= shape.banner.bottom - 1 && shape.season.bottom <= shape.row.top + 1,
    `banner ends ${shape.banner.bottom}, seasons ${shape.season.top}..${shape.season.bottom}, row starts at ${shape.row.top}`,
  )
  /* The episode the remote is on is described in the banner, under the show's logo, and nothing under
     the row repeats it: the row chooses the episode, the banner says which one it is, and the band
     under the row settles it. */
  check(
    `${panel.name}: the episode the remote is on is described in the banner, under the show's logo`,
    shape.episode.top >= shape.logo.bottom - 0.5 && shape.episode.bottom <= shape.banner.bottom + 0.5,
    `episode ${shape.episode.top}..${shape.episode.bottom}, logo ends at ${shape.logo.bottom}, banner ${shape.banner.top}..${shape.banner.bottom}`,
  )
  /* The episode's description is read in full where it stands: the banner is a floor rather than a
     height, so it grows with the text the server sent instead of clamping it behind a control, and
     the selector and the row under it follow. What is asserted is the whole of the text - none of
     it clamped off, none of it outside the banner that carries it. */
  const written = shape.description
  check(
    `${panel.name}: the episode's own description is read in full in the banner, not clamped`,
    written !== null &&
      written.clamped === "none" &&
      written.clipped === false &&
      written.lines > 3 &&
      written.top >= shape.episode.top - 0.5 &&
      written.bottom <= shape.banner.bottom + 0.5,
    `description ${written ? `${written.lines} lines ${written.top}..${written.bottom}, clamped ${written.clamped}, clipped ${written.clipped}` : "none"}, reveal ${shape.reveal ? "drawn" : "none"}, banner ${shape.banner.top}..${shape.banner.bottom}`,
  )
  check(
    `${panel.name}: and the row and the band under it are the only things below the banner`,
    shape.row.top >= shape.banner.bottom - 1 && shape.actions.top >= shape.row.bottom - 1,
    `banner ends ${shape.banner.bottom}, row at ${shape.row.top}, band at ${shape.actions.top}`,
  )
  /* The order the page is read in, which is what the viewer asked for: the show's logo, the season
     line, the show's facts, the episode the remote is on with its own facts and its description, the
     show's fact links - all of it in the banner - then the season selector, then the row it browses,
     and then the one band under the row. */
  check(
    `${panel.name}: the page reads logo, season, show facts, episode, episode facts, description, links, selector, row, band - in that order`,
    shape.order.title < shape.order.eyebrow &&
      shape.order.eyebrow < shape.order.facts &&
      shape.order.facts < shape.order.episode &&
      shape.order.episode < shape.order.episodeFacts &&
      shape.order.episodeFacts < shape.order.overview &&
      shape.order.overview < shape.order.links &&
      shape.order.links < shape.order.seasons &&
      shape.order.seasons < shape.order.row &&
      shape.order.row < shape.order.actions,
    `logo ${shape.order.title}, season ${shape.order.eyebrow}, facts ${shape.order.facts}, episode ${shape.order.episode}, ` +
      `episode facts ${shape.order.episodeFacts}, description ${shape.order.overview}, links ${shape.order.links}, ` +
      `selector ${shape.order.seasons}, row ${shape.order.row}, band ${shape.order.actions}`,
  )
  /* The band under the row is one row: the watched state of the episode the banner describes and the
     title's own actions share it, so every control begins on the same line and is the same height
     whatever each one does. A band that wrapped, or a button drawn at another size, is what this
     catches. */
  const band = shape.actionsRow
  const bandTops = [...new Set(band.tops.map((top) => Math.round(top)))]
  const bandHeights = [...new Set(band.heights.map((height) => Math.round(height)))]
  console.log(
    `     band: ${band.count} controls on ${bandTops.length} line(s) of ${band.width} units, ` +
      `tops ${band.tops.join("/")}, heights ${band.heights.join("/")}`,
  )
  check(
    `${panel.name}: the watched actions and the title's own actions share one row under the row that chose the episode`,
    band.count >= 3 && bandTops.length === 1 && !band.wraps,
    `${band.count} controls on ${bandTops.length} line(s), tops ${band.tops.join(", ")}, wraps ${band.wraps}`,
  )
  check(
    `${panel.name}: and every control on it is the same height, so the row reads as one row`,
    bandHeights.length === 1,
    `heights ${band.heights.join(", ")}`,
  )
  check(
    `${panel.name}: the row sits directly under the season selector, with no heading between them`,
    shape.row.top - shape.season.bottom <= 16,
    `${Math.round((shape.row.top - shape.season.bottom) * 10) / 10} units between them`,
  )
  check(
    `${panel.name}: the banner is drawn at the season's poster, and keeps the shared hero's own share of the television`,
    shape.bannerHeight >= shape.poster.height - 1 && shape.bannerHeight >= shape.fold * 0.4 - 1,
    `banner ${shape.bannerHeight} of ${shape.fold}, poster ${shape.poster.height}`,
  )
  /* The head of the page is what the screen the page opens on has to hold, and the carousel under it
     is what the viewer scrolls to: the featured artwork is a film's own featured artwork, so the row
     of stills and its caption are a scroll away rather than crushed to fit - which is what the two
     checks above measure. What this states is that the banner itself is still on the screen the page
     opens on, rather than scrolled past. */
  check(
    `${panel.name}: the banner begins on screen, so the show the page is about is the first thing read`,
    shape.banner.top < shape.fold,
    `banner at ${shape.banner.top} of ${shape.fold}`,
  )
  check(
    `${panel.name}: the season's poster, the season selector, the first still and the band under the row share one left edge`,
    Math.abs(shape.edges.poster - shape.edges.season) <= 1 &&
      Math.abs(shape.edges.season - shape.edges.row) <= 1 &&
      Math.abs(shape.edges.row - shape.edges.actions) <= 1,
    `poster ${shape.edges.poster}, season ${shape.edges.season}, row ${shape.edges.row}, actions ${shape.edges.actions}`,
  )
  check(
    `${panel.name}: and the episode the banner describes begins in the copy, to the right of the poster`,
    shape.edges.episode > shape.edges.poster && Math.abs(shape.edges.episode - shape.edges.copy) <= 1,
    `poster ${shape.edges.poster}, copy ${shape.edges.copy}, episode ${shape.edges.episode}`,
  )
  check(
    `${panel.name}: and the banner's copy sits to the right of the poster, as a title's page draws its copy`,
    shape.edges.copy > shape.edges.poster,
    `poster ${shape.edges.poster}, copy ${shape.edges.copy}`,
  )
  check(
    `${panel.name}: and the copy the banner carries fits inside the banner rather than being clipped by it`,
    shape.copy.top >= shape.banner.top - 0.5 && shape.copy.bottom <= shape.banner.bottom + 0.5,
    `copy ${shape.copy.top}..${shape.copy.bottom} inside banner ${shape.banner.top}..${shape.banner.bottom}`,
  )
  console.log("")
}

/* The same page with the worst copy a banner can carry: an episode whose name runs long, a description
   several times the length of a usual one, and a show with more genres and studios than one row of
   fact links can hold. The episode's description is read in full, so the banner grows with the text
   rather than cutting it off: what is asserted here is that the whole of it is drawn, that the copy is
   inside the banner, and that the season selector and the row of stills follow the banner rather than
   being overlapped by it. */
console.log("\nThe same page with a long episode name, a long description and a full row of fact links\n")

for (const { panel, report } of await measureSeason(browser, seasonProbe, PANELS, "?full=1")) {
  const shape = report.pristine
  const written = shape.description
  console.log(
    `     ${panel.name}: copy ${shape.copy.height} tall inside a banner of ${shape.bannerHeight}, ` +
      `description ${written ? `${written.lines} lines ${written.top}..${written.bottom}` : "none"} ` +
      `(clipped ${written ? written.clipped : "?"}), ` +
      `selector ${shape.season.top}..${shape.season.bottom}, row ${shape.row.top}..${shape.row.bottom} of ${shape.fold}`,
  )
  check(
    `${panel.name} (long copy): the banner is not clipped by the copy it carries`,
    shape.copy.top >= shape.banner.top - 0.5 && shape.copy.bottom <= shape.banner.bottom + 0.5,
    `copy ${shape.copy.top}..${shape.copy.bottom} inside banner ${shape.banner.top}..${shape.banner.bottom}`,
  )
  check(
    `${panel.name} (long copy): the episode's description is still read in full, and the banner grows to hold it`,
    written !== null &&
      written.clamped === "none" &&
      written.clipped === false &&
      written.lines > 3 &&
      written.top >= shape.episode.top - 0.5 &&
      written.bottom <= shape.banner.bottom + 0.5,
    `description ${written ? `${written.lines} lines ${written.top}..${written.bottom}, clamped ${written.clamped}, clipped ${written.clipped}` : "none"}, reveal ${shape.reveal ? "drawn" : "none"}, banner ${shape.banner.top}..${shape.banner.bottom}`,
  )
  /* And the page below the banner follows it: the season selector, the row of stills and the band
     under the row stand in order under the text rather than under it. */
  check(
    `${panel.name} (long copy): and the season selector and the row of stills follow the banner rather than overlapping it`,
    shape.season.top >= shape.banner.bottom - 1 && shape.row.top >= shape.season.bottom - 1 && shape.actions.top >= shape.row.bottom - 1,
    `banner ends ${shape.banner.bottom}, selector ${shape.season.top}..${shape.season.bottom}, row ${shape.row.top}..${shape.row.bottom}, band at ${shape.actions.top}`,
  )
  console.log("")
}

/**
 * The library toolbar walked with the remote, measured in the same browser.
 *
 * The viewer's complaint was that a press of Down from the toolbar - the poster-size control, the
 * sort control, the filter control or A-Z - put the remote on a title at the far right of the
 * first poster row instead of the first title on the left. Both are measured here at every panel
 * size, from a real layout and the app's own navigation engine: the toolbar sits at the right of
 * the header and the poster nearest it is the last of the row, and every press of Down still has
 * to land on the first poster, at the grid's own left edge.
 *
 * The same walk is measured at each poster size, because a size change must not change where the
 * remote lands, and the artwork inside the card is measured with it so a bigger or smaller card
 * is still the same 2:3 poster rather than a stretched one.
 */
const libraryWalkProbe = pathToFileURL(resolve("tools/libraryWalkProbe.html")).href
console.log("\nThe library toolbar, with the remote pressing Down from each of its controls\n")

const LIBRARY_SIZES: ("small" | "medium" | "large")[] = ["small", "medium", "large"]

for (const { panel, report } of await measurePage<LibraryWalkReport>(browser, libraryWalkProbe, PANELS)) {
  const step = (entry: LibraryStep) => `${entry.name}${entry.index >= 0 ? ` (#${entry.index})` : ""}`
  const first = report.firstRow[0]
  const lastOfRow = report.firstRow[report.firstRow.length - 1]
  const az = report.tools[report.tools.length - 1]
  console.log(`${panel.name} - ${panel.width}x${panel.height}`)
  console.log(
    `     toolbar ${report.tools.map((tool) => `${tool.label} at ${tool.left}`).join(", ")}\n` +
      `     first row ${report.firstRow.map((card) => `${card.index} at ${card.left}`).join(", ")}\n` +
      `     down: ${report.fromToolbar.map(step).join(", ")}   up: ${report.backToToolbar.map(step).join(", ")}\n` +
      `     across ${report.across.map(step).join(", ")}   back ${report.backAcross.map(step).join(", ")}   ` +
      `rows down ${report.downRow.map(step).join(", ")}   rows up ${report.upRow.map(step).join(", ")}`,
  )
  check(
    `${panel.name}: the check is set up the way the bug appeared - the last poster of the row is nearest the toolbar`,
    Math.abs(lastOfRow.centre - az.centre) < Math.abs(first.centre - az.centre),
    `toolbar ${az.label} at ${az.centre}, first poster ${first.centre}, last of the row ${lastOfRow.centre}`,
  )
  check(
    `${panel.name}: Down from every toolbar control lands on the first poster of the row`,
    report.fromToolbar.length === report.tools.length && report.fromToolbar.every((entry) => entry.group === "grid" && entry.index === 0),
    report.fromToolbar.map(step).join(", "),
  )
  check(
    `${panel.name}: and that poster begins at the grid's own left edge`,
    first.left > report.grid.left && first.left < report.grid.left + report.cardWidth,
    `poster ${first.left}, grid ${report.grid.left}..${report.grid.right}, card ${report.cardWidth}`,
  )
  check(
    `${panel.name}: Up from it returns to the control the viewer left`,
    report.backToToolbar.length === report.tools.length &&
      report.backToToolbar.every((entry, index) => entry.group === "toolbar" && entry.name === report.tools[index].label),
    report.backToToolbar.map(step).join(", "),
  )
  check(
    `${panel.name}: Right and Left still walk the row`,
    report.across.map((entry) => entry.index).join(",") === "1,2" && report.backAcross.map((entry) => entry.index).join(",") === "1,0",
    `${report.across.map(step).join(", ")} / ${report.backAcross.map(step).join(", ")}`,
  )
  check(
    `${panel.name}: Down and Up still move a row at a time, in the same column`,
    report.downRow.map((entry) => entry.index).join(",") === `${report.columns},${report.columns * 2}` &&
      report.upRow.map((entry) => entry.index).join(",") === `${report.columns},0`,
    `${report.downRow.map(step).join(", ")} / ${report.upRow.map(step).join(", ")}`,
  )
  check(
    `${panel.name}: and none of it scrolled the page sideways`,
    report.page.left === 0,
    `page scrolled ${report.page.left}`,
  )
  console.log("")
}

for (const size of LIBRARY_SIZES) {
  for (const { panel, report } of await measurePage<LibraryWalkReport>(browser, libraryWalkProbe, PANELS, `?size=${size}`)) {
    check(
      `${panel.name} (${size} posters): Down from every toolbar control lands on the first poster`,
      report.size === size && report.fromToolbar.every((entry) => entry.group === "grid" && entry.index === 0),
      report.fromToolbar.map((entry) => `${entry.name}${entry.index >= 0 ? ` (#${entry.index})` : ""}`).join(", "),
    )
    check(
      `${panel.name} (${size} posters): and the artwork keeps its 2:3 poster shape`,
      Math.abs(report.art.width / report.art.height - 2 / 3) < 0.01,
      `${report.art.width}x${report.art.height}, card ${report.cardWidth}`,
    )
    check(
      `${panel.name} (${size} posters): and the grid still walks the way it did, sideways and a row at a time`,
      report.across.map((entry) => entry.index).join(",") === "1,2" &&
        report.backAcross.map((entry) => entry.index).join(",") === "1,0" &&
        report.downRow.map((entry) => entry.index).join(",") === `${report.columns},${report.columns * 2}`,
      `${report.across.map((entry) => entry.index).join(",")} / ${report.downRow.map((entry) => entry.index).join(",")} of ${report.columns} columns`,
    )
  }
}

/** Where one press of the Favorites walk left the remote, named by the control it landed on. */
interface FavoritesStep {
  name: string
  inRow: boolean
  inGrid: boolean
  inRail: boolean
}

/** One box of the Favorites page, in the design units the layout is drawn in. */
interface FavoritesBox {
  top: number
  bottom: number
  left: number
  right: number
  width: number
  height: number
}

/** The Favorites page's own shape, measured before the remote touched it. */
interface FavoritesShape {
  fold: number
  hero: FavoritesBox
  head: FavoritesBox
  row: FavoritesBox
  tabs: FavoritesBox[]
  board: FavoritesBox
  firstCard: FavoritesBox
  /** The first poster's own artwork, which is what has to be on the screen - the caption under it
      is below the fold on a library's first row at 1080p too, and is reached by pressing Down. */
  firstArt: FavoritesBox
  lastCard: FavoritesBox
  page: FavoritesBox
  /** The one content boundary: the hero's copy, the heading and the first poster begin on it, and
      the row of categories ends where the grid's own last poster ends. */
  edges: { copy: number; heading: number; poster: number; row: number; grid: number }
  /** Whether all six categories are on one line rather than wrapped onto a second. */
  tabsOnOneLine: boolean
}

/** The Favorites page walked with the remote: where each press of the walk landed. */
interface FavoritesReport {
  shape: FavoritesShape
  fromHero: FavoritesStep[]
  fromCategory: { tab: number; landed: FavoritesStep }[]
  backToCategory: { tab: number; landed: FavoritesStep }[]
  across: FavoritesStep[]
  back: FavoritesStep[]
  pageTop: number
  pageLeft: number
}

/**
 * The Favorites page walked with the remote, measured from a real layout and the app's own
 * navigation engine.
 *
 * What is asserted here is the page the category row is for. The row is the page's own control, and
 * the press the viewer makes from it is a request for the posters under it: Down from *any*
 * category - not only the last one, and never a step to the next category - selects the first
 * poster at the left of the first visible row, and Up from it comes back to the category the viewer
 * left rather than to the first or the last. Right and Left walk the six categories one at a time
 * and stop at each end. No press of the walk falls back to the navigation rail, and the row, its
 * tabs and the first poster row are all on the screen the viewer opens the page on.
 */
const favoritesWalkProbe = pathToFileURL(resolve("tools/favoritesWalkProbe.html")).href
console.log("\nThe Favorites page walked with the remote: the categories, and the posters under them\n")

const FAVORITE_TAB_NAMES = ["all", "movies", "tv-shows", "episodes", "collections", "people"]

for (const { panel, report } of await measurePage<FavoritesReport>(browser, favoritesWalkProbe, PANELS)) {
  const shape = report.shape
  const landed = (step: FavoritesStep) => `${step.name}${step.inGrid ? " (grid)" : ""}${step.inRow ? " (row)" : ""}`
  console.log(`${panel.name} - ${panel.width}x${panel.height}`)
  console.log(
    `     hero ends ${shape.hero.bottom}  head ${shape.head.top}..${shape.head.bottom}  ` +
      `categories ${shape.row.top}..${shape.row.bottom} (${shape.row.width} wide, ${shape.tabs.length} tabs)\n` +
      `     grid starts ${shape.board.top}  first poster ${shape.firstArt.top}..${shape.firstArt.bottom} of the ${shape.fold}-unit canvas  ` +
      `edges ${shape.edges.copy}/${shape.edges.heading}/${shape.edges.poster} and ${shape.edges.row}/${shape.edges.grid}\n` +
      `     from the hero: ${report.fromHero.map(landed).join(" -> ")}   ` +
      `across: ${report.across.map((step) => step.name).join(" -> ")}   back: ${report.back.map((step) => step.name).join(" -> ")}`,
  )
  check(
    `${panel.name}: the row of categories is between the hero and the grid, and all six are on one line`,
    shape.row.top >= shape.hero.bottom - 1 && shape.row.bottom <= shape.board.top + 1 && shape.tabs.length === 6 && shape.tabsOnOneLine,
    `row ${shape.row.top}..${shape.row.bottom}, hero ends ${shape.hero.bottom}, grid starts ${shape.board.top}, one line ${shape.tabsOnOneLine}`,
  )
  check(
    `${panel.name}: and the row stays inside the page's own column`,
    shape.row.left >= shape.page.left - 0.5 && shape.row.right <= shape.page.right + 0.5,
    `row ${shape.row.left}..${shape.row.right} against the page's ${shape.page.left}..${shape.page.right}`,
  )
  check(
    `${panel.name}: the grid starts on the screen, with its first row of posters under the categories`,
    shape.board.top <= shape.fold && shape.firstArt.top >= shape.row.bottom - 1 && shape.firstArt.bottom <= shape.fold,
    `grid starts ${shape.board.top}, artwork ${shape.firstArt.top}..${shape.firstArt.bottom} of ${shape.fold}, categories end at ${shape.row.bottom}`,
  )
  check(
    `${panel.name}: the hero's copy, the heading and the first poster share one left edge`,
    Math.abs(shape.edges.copy - shape.edges.heading) <= 1 && Math.abs(shape.edges.heading - shape.edges.poster) <= 1,
    `copy ${shape.edges.copy}, heading ${shape.edges.heading}, poster ${shape.edges.poster}`,
  )
  check(
    `${panel.name}: and the row of categories ends where the grid's own posters end`,
    Math.abs(shape.edges.row - shape.edges.grid) <= 1,
    `row ends at ${shape.edges.row}, the grid's last poster at ${shape.edges.grid}`,
  )
  check(
    `${panel.name}: Down from the hero's own last action enters the categories, not the grid`,
    report.fromHero[0] !== undefined && report.fromHero[0].inRow,
    report.fromHero.map(landed).join(" -> ") || "nothing",
  )
  check(
    `${panel.name}: Right walks the six categories in order, one at a time, and stops at the end`,
    report.across.map((step) => step.name).join(",") ===
      "category-movies,category-tv-shows,category-episodes,category-collections,category-people,category-people",
    report.across.map((step) => step.name).join(", "),
  )
  check(
    `${panel.name}: and Left walks them back`,
    report.back.map((step) => step.name).join(",") === "category-collections,category-episodes",
    report.back.map((step) => step.name).join(", "),
  )
  check(
    `${panel.name}: Down from every category reaches the first poster of the grid, never the far-right one`,
    report.fromCategory.length === 4 && report.fromCategory.every((step) => step.landed.inGrid && step.landed.name === "poster-1"),
    report.fromCategory.map((step) => `${step.tab}: ${landed(step.landed)}`).join(", "),
  )
  check(
    `${panel.name}: and Up from that poster returns to the category the viewer left`,
    report.backToCategory.length === 4 &&
      report.backToCategory.every((step) => step.landed.inRow && step.landed.name === `category-${FAVORITE_TAB_NAMES[step.tab]}`),
    report.backToCategory.map((step) => `${step.tab}: ${landed(step.landed)}`).join(", "),
  )
  const walked = [
    ...report.fromHero,
    ...report.fromCategory.map((step) => step.landed),
    ...report.backToCategory.map((step) => step.landed),
    ...report.across,
    ...report.back,
  ]
  check(
    `${panel.name}: no press of the walk fell back to the navigation rail`,
    !walked.some((step) => step.inRail),
    walked.filter((step) => step.inRail).map((step) => step.name).join(", "),
  )
  check(`${panel.name}: and none of it scrolled the page sideways`, report.pageLeft === 0, `page scrolled ${report.pageLeft}`)
  console.log("")
}

/** One measured press of the timing probe: what it cost the DOM, and where focus landed. */
interface TimingStep {
  key: string
  landed: string
  ms: number
  frameMs: number
  queries: number
  nodes: number
  rects: number
  styles: number
  focuses: number
}

/** What one walk of presses cost, worst press first. */
interface TimingCost {
  presses: number
  msAvg: number
  msMax: number
  frameMsMax: number
  queries: number
  nodes: number
  rects: number
  styles: number
}

/** What the timing probe reports about one page: its size, and what a press costs on it. */
interface TimingReport {
  viewport: { width: number; height: number }
  fold: number
  gridCards: number
  stripCards: number
  columns: number
  elements: number
  find: { controls: number; ms: number; queries: number; nodes: number; rects: number; styles: number }
  row: {
    landed: string
    scrollLeft: number
    scrollWidth: number
    clientWidth: number
    insideRow: boolean
    snapType: string
    cost: TimingCost
  }
  held: { presses: number; landed: string; scrollLeft: number; ms: number; queries: number; nodes: number; rects: number; styles: number }
  fromToolbar: TimingStep
  acrossRow: string[]
  acrossRowCost: TimingCost
  downRows: string[]
  upRows: string[]
  backToStart: string[]
  upToToolbar: TimingStep
  snap: { immediate: number; settled: number }
  pageTop: number
  pageLeft: number
}

/**
 * The cost of one press, measured on a page as heavy as the busiest screen the app draws.
 *
 * Two kinds of number come out of this. The wall-clock ones - how long `moveFocus` took, and how
 * long the frame after it took - are this machine's, and are printed rather than asserted: they are
 * the measurement of record for a change, not a promise about a television. The DOM work the engine
 * did is counted by the probe and is the same on any machine, so that is what the checks hold: a
 * press finds the page's controls once, measures what it needs, and does not ask the engine for a
 * computed style per control on the page.
 *
 * The same walk is measured on a small page and a large one, because a press whose cost grows with
 * the number of controls on the screen is a press that gets slower as a library grows.
 */
const navTimingProbe = pathToFileURL(resolve("tools/navTimingProbe.html")).href
console.log("\nWhat one press costs the page, with the remote walking it\n")

const TIMING_PAGES = [24, 60]

for (const cards of TIMING_PAGES) {
  for (const { panel, report } of await measurePage<TimingReport>(browser, navTimingProbe, PANELS, `?cards=${cards}`)) {
    const { find, row, held } = report
    console.log(`${panel.name} - ${cards} posters (${report.columns} a row, ${report.elements} elements, ${find.controls} controls)`)
    console.log(
      `     finding the controls: ${find.ms}ms (${find.queries} query, ${find.nodes} nodes, ${find.rects} rects, ${find.styles} computed styles)\n` +
        `     a press along a row: ${row.cost.msAvg}ms average, ${row.cost.msMax}ms worst of ${row.cost.presses} ` +
        `(${row.cost.queries} queries, ${row.cost.nodes} nodes, ${row.cost.rects} rects, ${row.cost.styles} computed styles); ` +
        `frame after it ${row.cost.frameMsMax}ms\n` +
        `     a press in the grid: ${report.acrossRowCost.msAvg}ms average, ${report.acrossRowCost.msMax}ms worst ` +
        `(${report.acrossRowCost.queries} queries, ${report.acrossRowCost.nodes} nodes, ${report.acrossRowCost.rects} rects, ${report.acrossRowCost.styles} styles)\n` +
        `     a held key: ${held.presses} presses in ${held.ms}ms, landing on ${held.landed}\n` +
        `     the row: ${row.scrollLeft} of ${row.scrollWidth - row.clientWidth} scrolled, focused card inside ${row.insideRow}, ` +
        `snap ${row.snapType}; a programmatic scroll of 420 settled at ${report.snap.settled} (was ${report.snap.immediate})`,
    )
    check(
      `${panel.name} (${cards} posters): finding the page's controls is one query, not one per control`,
      find.queries === 1 && find.nodes === find.controls,
      `${find.queries} queries over ${find.nodes} nodes for ${find.controls} controls`,
    )
    check(
      `${panel.name} (${cards} posters): a sideways press measures the row it is answered from, not the page`,
      row.cost.styles === report.stripCards && report.acrossRowCost.styles === report.gridCards,
      `a row press measured ${row.cost.styles} controls against the row's ${report.stripCards}, ` +
        `a grid press ${report.acrossRowCost.styles} against the grid's ${report.gridCards}, of ${find.controls} on the page`,
    )
    check(
      `${panel.name} (${cards} posters): and the work it does does not grow with the page`,
      report.acrossRowCost.queries <= 2 && report.acrossRowCost.nodes <= find.controls * 2,
      `${report.acrossRowCost.queries} queries over ${report.acrossRowCost.nodes} nodes against ${find.controls} controls`,
    )
    check(
      `${panel.name} (${cards} posters): Down from the toolbar selects the first poster at the left`,
      report.fromToolbar.landed === "grid-1",
      report.fromToolbar.landed,
    )
    // Two presses right, two rows down, two rows up and two back: the third column of the grid,
    // which is where the walk is standing when it turns round.
    const column = 3
    check(
      `${panel.name} (${cards} posters): Right walks the row and Down and Up walk the grid's rows`,
      report.acrossRow.join(",") === "grid-2,grid-3" &&
        report.downRows.join(",") === `grid-${report.columns + column},grid-${report.columns * 2 + column}` &&
        report.upRows.join(",") === `grid-${report.columns + column},grid-${column}`,
      `${report.acrossRow.join(",")} / ${report.downRows.join(",")} / ${report.upRows.join(",")} of ${report.columns} columns`,
    )
    check(
      `${panel.name} (${cards} posters): Left walks back, and Up returns to the toolbar it came from`,
      report.backToStart.join(",") === "grid-2,grid-1" && report.upToToolbar.landed.startsWith("tool-"),
      `${report.backToStart.join(",")} then ${report.upToToolbar.landed}`,
    )
    check(
      `${panel.name} (${cards} posters): a sideways walk scrolls the row and keeps the focused card inside it`,
      row.landed === "strip-11" && row.scrollLeft > 0 && row.insideRow,
      `${row.landed}, scrolled ${row.scrollLeft} of ${row.scrollWidth - row.clientWidth}, inside ${row.insideRow}`,
    )
    check(
      `${panel.name} (${cards} posters): a held key is neither dropped nor applied twice`,
      held.landed === "strip-13" && held.scrollLeft > 0,
      `${held.presses} presses landed on ${held.landed}, scrolled ${held.scrollLeft}`,
    )
    check(
      `${panel.name} (${cards} posters): and a row the engine scrolls does not move again after the press`,
      report.snap.settled === report.snap.immediate,
      `asked for 420, settled at ${report.snap.settled} (was ${report.snap.immediate})`,
    )
    console.log("")
  }
}

/**
 * The season page walked with the remote, measured the same way.
 *
 * The viewer's complaint was that a press of Down on this page skipped the episode row and landed
 * on the cast, and that Up from the cast did not come back to the row. Both are measured here at
 * every panel size, from a real layout and the app's own navigation engine: Down from the banner's
 * own controls enters the row, the row is walked sideways and scrolls, Down from the row reaches
 * the actions under it and then the cast, Up from the cast returns through the actions to the row,
 * Up from the row returns to the banner, and no press of any of it falls back to the navigation
 * rail.
 *
 * The season's own page and the series page's shape are both walked. A series page carries the
 * season selector above its banner, and the press from there is walked too: the row is the page's
 * next step in that direction, never the cast. Both pages carry their title's actions and the
 * focused episode's watched toggle in the band under the row.
 */
const WALK_SHAPES: { shape: "season" | "series" }[] = [{ shape: "season" }, { shape: "series" }]

const seasonWalkProbe = pathToFileURL(resolve("tools/seasonWalkProbe.html")).href
console.log("\nThe season page walked with the remote: Down into the row, and Up out of it\n")

for (const { shape } of WALK_SHAPES) {
  for (const { panel, report } of await measurePage<SeasonWalkReport>(browser, seasonWalkProbe, PANELS, `?shape=${shape}`)) {
    const landed = (walk: WalkStep[]) => walk.map((step) => step.group).join(" -> ")
    console.log(`${panel.name} (${shape}) - ${panel.width}x${panel.height}`)
    console.log(
      `     head down: ${landed(report.fromHero)}   row across: ${landed(report.across)}\\n` +
        `     row down:  ${landed(report.rowDown)}   cast up: ${landed(report.castUp)}   row up: ${landed(report.rowUp)}\\n` +
        `     from the seasons: ${landed(report.fromSeasons)}   from the rail: ${landed(report.fromRail)}   ` +
        `from the rail below: ${landed(report.railAgain)}\\n` +
        `     still ${report.rowArt.width}x${report.rowArt.height} design units, card ${report.cardWidth}, ` +
        `edges ${report.edges.copy}/${report.edges.title}/${report.edges.season}/${report.edges.row}/${report.edges.actions}/${report.edges.castHeading}/${report.edges.castCard}`,
    )
    console.log("")
  }
}

for (const { shape } of WALK_SHAPES) {
  for (const { panel, report } of await measurePage<SeasonWalkReport>(browser, seasonWalkProbe, PANELS, `?shape=${shape}`)) {
    const landed = (walk: WalkStep[]) => walk.map((step) => step.group).join(" -> ")
    const edges = report.edges
    // On a season's page the boundary is the season poster in the banner: the copy stands to its
    // right, as a title's page draws its copy beside its poster, and the episode the banner describes
    // is in that copy. On a show's page the banner carries no poster, so its copy is the boundary.
    const boundary = shape === "series" ? edges.copy : edges.poster
    const beside = shape === "series" ? [] : ["copy", "title", "spot"]
    const strays = Object.entries(edges).filter(
      ([name, value]) => !beside.includes(name) && value >= 0 && Math.abs(value - boundary) > 1,
    )
    check(
      `${panel.name} (${shape}): the season's poster, the selector, the row, the band under it and the cast share one left edge`,
      strays.length === 0 && (shape === "series" || edges.copy > edges.poster),
      `boundary ${boundary}, copy at ${edges.copy}, ${strays.map(([name, value]) => `${name} at ${value}`).join(", ")}`,
    )
    check(
      `${panel.name} (${shape}): and the episode the banner describes begins in the copy, to the right of the poster`,
      shape === "series" || (edges.spot > edges.poster && Math.abs(edges.spot - edges.copy) <= 1),
      `poster ${edges.poster}, copy ${edges.copy}, episode ${edges.spot}`,
    )
    check(
      `${panel.name} (${shape}): the episode still is the size the row is designed at`,
      shape === "series" || (report.rowArt.width === 360 && report.rowArt.height === 202.5 && report.cardWidth === 360),
      `${report.rowArt.width}x${report.rowArt.height} still, card ${report.cardWidth}`,
    )
    check(
      `${panel.name} (${shape}): and it keeps the 16:9 shape of the artwork rather than stretching it`,
      shape === "series" || Math.abs(report.rowArt.width / report.rowArt.height - 16 / 9) < 0.01,
      `${report.rowArt.width}x${report.rowArt.height}`,
    )
    // Down from the banner's own controls: on a season's page the season selector is the next step -
    // it is the row the page draws under the episode it describes - and the episode row follows it;
    // on a show's page the show's own actions come first (they are part of its head) and the seasons
    // row is the row under them.
    check(
      `${panel.name} (${shape}): Down from the banner's own controls reaches the page's next row`,
      shape === "series"
        ? report.fromHero[0]?.group === "actions" && report.fromHero[1]?.group === "seasons"
        : report.fromHero[0]?.group === "seasons" && report.fromHero[1]?.group === "episodes",
      landed(report.fromHero),
    )
    check(
      `${panel.name} (${shape}): Right and Left walk the row, and the row follows`,
      shape === "series" ||
        (report.across.length > 0 &&
          report.across.every((step) => step.group === "episodes" && step.inRow) &&
          report.rowScrollAfterAcross > 0),
      `${landed(report.across)}, scrolled ${report.rowScrollAfterAcross} by the end of the walk across`,
    )
    check(
      `${panel.name} (${shape}): Down from the episode row reaches the band that settles it, and then the cast`,
      shape === "series" || (report.rowDown[0]?.group === "actions" && report.rowDown[1]?.group === "cast"),
      landed(report.rowDown),
    )
    /* The band under the episode's details is walked sideways: the episode's own watched state comes
       first, and the title's own actions - the season's Play and its watched toggle among them -
       follow it on the same row. This is what says the two watched controls are one row rather than
       two bands, and that the episode's action is the one the episode is settled with. */
    check(
      `${panel.name} (${shape}): Right walks the band from the episode's own watched state to the title's actions`,
      shape === "series" ||
        (report.bandAcross.length === 2 &&
          report.bandAcross.every((step) => step.group === "actions") &&
          report.bandAcross[0]?.name !== report.bandAcross[1]?.name),
      `${report.bandAcross.map((step) => `${step.name} (${step.group})`).join(" -> ")}`,
    )
    // Up from the cast: on a season's page it has to find the row above it, through the one band
    // under the episode's details - never the rail - and on a show's page the seasons it was
    // browsing from.
    check(
      `${panel.name} (${shape}): Up from the cast returns to the page's own content above it`,
      shape === "series" ? report.castUp[0]?.group === "seasons" : report.castUp.some((step) => step.group === "episodes" && step.inRow),
      landed(report.castUp),
    )
    check(
      `${panel.name} (${shape}): Up from the episode row returns to the season selector above it, not to the rail`,
      shape === "series" || report.rowUp[0]?.group === "seasons",
      landed(report.rowUp),
    )
    // The show's page exists to open a season from, so its season posters have to be on the screen
    // the page opens on rather than half of them below the fold - the defect that had the row
    // removed from this page in the first place, measured rather than argued about.
    if (shape === "series" && report.seasonRow) {
      const row = report.seasonRow
      console.log(
        `     seasons row ${row.top}..${row.bottom}, first poster ${row.cardTop}..${row.cardBottom} ` +
          `(art to ${row.artBottom}) of the ${row.fold}-unit canvas`,
      )
      check(
        `${panel.name} (series): the seasons row and its first poster are on screen without a scroll`,
        row.top < row.fold && row.artBottom <= row.fold,
        `row at ${row.top}, poster art ends at ${row.artBottom}, of ${row.fold}`,
      )
    }
    // The season selector on the season's page is the page's own first step, and Down from it is a
    // request for the episodes: the row is the next step under it, because the selector stands
    // between the episode the page describes and the row it browses. The cast is never what either
    // press reaches, so the row is not skipped on the way down the page. On the show's page the
    // seasons row is the page's last browse surface, and Down from it reaches the cast.
    check(
      shape === "series"
        ? `${panel.name} (series): Down from the seasons row reaches the cast, the page's next step`
        : `${panel.name} (season): Down from the season selector reaches the episode row, the page's next step`,
      shape === "series"
        ? report.fromSeasons[0]?.group === "cast"
        : report.fromTabs[0]?.group === "episodes",
      shape === "series" ? landed(report.fromSeasons) : landed(report.fromTabs),
    )
    const walked = [
      ...report.fromHero,
      ...report.across,
      ...report.rowDown,
      ...report.castUp,
      ...report.rowUp,
      ...report.fromTabs,
      ...report.fromSeasons,
    ]
    check(
      `${panel.name} (${shape}): no press of the walk fell back to the navigation rail`,
      !walked.some((step) => step.group === "rail"),
      landed(walked),
    )
    // Down from the rail enters the page's own content - the band the viewer was in, or the first
    // one on screen - and never a band below the row they came from.
    check(
      `${panel.name} (${shape}): Down from the rail enters the page's own content`,
      report.fromRail[0] !== undefined && report.fromRail[0].group !== "rail" && report.railAgain[0]?.group !== "rail",
      `${landed(report.fromRail)} / ${landed(report.railAgain)}`,
    )
    console.log("")
  }
}

/* The show's page draws its seasons as posters at a size of its own, deliberately: the page's own
   composition is the hierarchy between the show's poster (up to 300 wide) and its seasons (two
   thirds of that), so the shelf is not drawn at the viewer's Poster size. That setting decides how
   big a card is in a strip or a grid of titles; a season is a part of the show already on screen,
   and it is drawn smaller than the show on purpose.

   What has to hold is therefore the opposite of what this check used to state: all three Poster
   sizes have to draw the shelf at the same, page-owned width, inside the page's own 150-200 range
   and in the app's 2:3 poster shape - and the whole of the first poster has to be on the screen the
   page opens on at every one of them, because the seasons are this page's browse surface.
   `tools/seasonCheck.ts` states the same size as one clamp in the stylesheet, so a change to the
   shelf's geometry has to be made in one place. */
const SEASON_SIZES: { size: "small" | "medium" | "large" }[] = [
  { size: "small" },
  { size: "medium" },
  { size: "large" },
]
console.log("\nThe show's seasons at each of the app's poster sizes\n")
/** The shelf's own width on every panel, so the three runs can be compared to each other. */
const shelfWidths = new Map<string, number>()
for (const { size } of SEASON_SIZES) {
  for (const { panel, report } of await measurePage<SeasonWalkReport>(browser, seasonWalkProbe, PANELS, `?shape=series&size=${size}`)) {
    const row = report.seasonRow
    console.log(
      `     ${panel.name} (${size}): poster ${row ? `${row.cardWidth} wide, art ${row.art.width}x${row.art.height}` : "none"}, ` +
        `art ends at ${row ? row.artBottom : -1} of ${row ? row.fold : -1}`,
    )
    check(
      `${panel.name} (${size} posters): the season shelf is drawn at the page's own width, from 150 to 200 units`,
      row !== null && row.cardWidth >= 149 && row.cardWidth <= 201,
      `card ${row ? row.cardWidth : "no row"} against 150-200`,
    )
    check(
      `${panel.name} (${size} posters): and the artwork keeps the app's 2:3 poster shape rather than stretching`,
      row !== null && Math.abs(row.art.width / row.art.height - 2 / 3) < 0.01,
      row ? `art ${row.art.width}x${row.art.height}` : "no row",
    )
    check(
      `${panel.name} (${size} posters): and the row of seasons begins on the screen the page opens on`,
      row !== null && row.top < row.fold && row.cardTop < row.fold,
      row ? `row at ${row.top}, poster starts at ${row.cardTop}, of ${row.fold}` : "no row",
    )
    check(
      `${panel.name} (${size} posters): and the whole of the first poster is on it, without a scroll`,
      row !== null && row.artBottom <= row.fold,
      row ? `poster art ends at ${row.artBottom}, of ${row.fold}` : "no row",
    )
    if (row !== null) shelfWidths.set(`${panel.name} ${size}`, row.cardWidth)
    console.log("")
  }
}
/* The setting the shelf ignores, stated as one check: the three runs draw the same card at the same
   panel. A shelf that grew with the setting is the coupling the page removed. */
for (const { panel } of PANELS.map((panel) => ({ panel }))) {
  const widths = SEASON_SIZES.map(({ size }) => shelfWidths.get(`${panel.name} ${size}`))
  check(
    `${panel.name}: the shelf is the page's own size, so all three Poster sizes draw it at one width`,
    widths.every((width) => width !== undefined) && new Set(widths).size === 1,
    widths.map((width, index) => `${SEASON_SIZES[index].size} ${width}`).join(", "),
  )
}

/* The show's own page reads the show's description where it stands, at whatever length the server
   sent it: the banner is a floor that grows with the text rather than a fixed hero with an ellipsis
   and a panel behind it, so the tallest description a server sends is what says the banner, the
   show's actions and the seasons row under them still stand in that order without overlapping. */
console.log("\nThe show's own page with a long description in the banner\n")
for (const { panel, report } of await measurePage<SeasonWalkReport>(browser, seasonWalkProbe, PANELS, "?shape=series&synopsis=long")) {
  const head = report.showHead
  console.log(
    `     ${panel.name}: banner ${head ? `${head.banner.top}..${head.banner.bottom} (${head.banner.height} tall)` : "none"}, ` +
      `description ${head ? `${head.synopsis.lines} lines ${head.synopsis.top}..${head.synopsis.bottom} ` +
        `(clamped ${head.synopsis.clamped}, clipped ${head.synopsis.clipped}, reveal ${head.synopsis.reveal})` : "none"}\n` +
      `     copy ${head ? `${head.copy.top}..${head.copy.bottom}` : "none"}, ` +
      `actions ${head ? `${head.actions.top}..${head.actions.bottom}` : "none"}, ` +
      `seasons row begins ${head ? head.seasonRow.top : -1} of ${head ? head.fold : -1}`,
  )
  check(
    `${panel.name} (show, long description): the show's description is drawn in full in the banner, with no line clamped off it`,
    head !== null && head.synopsis.clipped === false && head.synopsis.clamped === "none",
    head ? `${head.synopsis.lines} lines, clamped ${head.synopsis.clamped}, clipped ${head.synopsis.clipped}` : "no banner",
  )
  check(
    `${panel.name} (show, long description): and the banner carries no control to open a rest that is already on screen`,
    head !== null && head.synopsis.reveal === 0,
    head ? `${head.synopsis.reveal} synopsis control(s)` : "no banner",
  )
  check(
    `${panel.name} (show, long description): and the copy the banner carries fits inside the banner rather than being clipped by it`,
    head !== null && head.copy.top >= head.banner.top - 0.5 && head.copy.bottom <= head.banner.bottom + 0.5,
    head ? `copy ${head.copy.top}..${head.copy.bottom} in banner ${head.banner.top}..${head.banner.bottom}` : "no banner",
  )
  check(
    `${panel.name} (show, long description): and the show's actions and the row of seasons follow the banner rather than overlapping it`,
    head !== null && head.actions.top >= head.banner.bottom - 1 && head.seasonRow.top >= head.actions.bottom - 1,
    head
      ? `banner ends ${head.banner.bottom}, actions ${head.actions.top}..${head.actions.bottom}, seasons row begins ${head.seasonRow.top}`
      : "no banner",
  )
  console.log("")
}

console.log(failures === 0 ? "The layout checks hold at every panel size." : `${failures} check(s) failed.`)
if (failures > 0) throw new Error(`${failures} check(s) failed`)
