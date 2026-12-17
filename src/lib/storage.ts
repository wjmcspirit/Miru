import { normalizeLibraryViews } from "./libraryView"
import type { AspectMode, HomeCardSize, HomeCardStyle, HomeRowSetting, NavItemSetting, Preferences, RatingsDisplay, RepeatMode, SegmentType, SkipMode, TranscodeCodec } from "./types"
import { LEGACY_PREFIX } from "../../shared/legacyNames"
import { generateUuid } from "./uuid"

/**
 * A device that signed in before the rename keeps its saved server, sign-in, device id and settings
 * under the old key prefix. They are copied across once, the first time this file loads, so an update
 * never signs anyone out or resets their preferences.
 */
function adoptLegacyKeys() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(LEGACY_PREFIX.storageKey)) continue
      const next = `tuvo.${key.slice(LEGACY_PREFIX.storageKey.length)}`
      if (localStorage.getItem(next) === null) localStorage.setItem(next, localStorage.getItem(key) ?? "")
      localStorage.removeItem(key)
    }
  } catch {
    // Storage may be unavailable; the app then starts clean, as it would on a new device.
  }
}
adoptLegacyKeys()

const SERVER = "tuvo.server"
const SERVER_NAME = "tuvo.serverName"
const SERVER_VERSION = "tuvo.serverVersion"
const TOKEN = "tuvo.token"
const USER_ID = "tuvo.userId"
const USER_NAME = "tuvo.userName"
const DEVICE = "tuvo.device"
const PREFS = "tuvo.prefs"
const SKIP_SCHEMA = "tuvo.skipSchema"
const SKIP_SCHEMA_VERSION = "3"

const SKIP_MODES: SkipMode[] = ["ask", "auto", "off"]

/** Factory values from before automatic skip. Only these are upgraded, and only once. */
const LEGACY_SKIP: Partial<Record<SegmentType, SkipMode>> = {
  Intro: "ask",
  Outro: "ask",
  Recap: "ask",
  Preview: "off",
  Commercial: "ask",
}

export const DEFAULT_PREFS: Preferences = {
  showTitles: true,
  preferLogos: true,
  ratings: "both",
  showClock: true,
  signInAutomatically: true,
  themeMusic: true,
  pauseWithOneClick: true,
  autoplayNext: true,
  repeat: "none",
  aspect: "auto",
  resumeRewind: 5,
  skipBack: 10,
  skipForward: 30,
  cinemaMode: true,
  screensaverMinutes: 5,
  screensaverSeconds: 8,
  maxBitrate: 80_000_000,
  transcodeCodec: "auto",
  remoteHevc: true,
  surroundPassthrough: false,
  subtitleSize: "medium",
  subtitleRaise: 8,
  showHero: true,
  homeStyle: "cinema",
  density: "comfortable",
  heroInterval: 15,
  homeRows: [],
  navItems: [],
  libraryStyle: "poster",
  continueStyle: "landscape",
  posterSize: "medium",
  manageView: "list",
  libraryViews: {},
  skip: {
    Intro: "auto",
    Outro: "auto",
    Recap: "auto",
    Preview: "auto",
    Commercial: "auto",
  },
}

export type PrefsPatch = Partial<Preferences> | ((current: Preferences) => Partial<Preferences>)

function skipMode(value: unknown, fallback: SkipMode): SkipMode {
  return SKIP_MODES.includes(value as SkipMode) ? (value as SkipMode) : fallback
}

function subtitleChoice(value: unknown): Preferences["subtitleSize"] {
  return value === "small" || value === "large" ? value : "medium"
}

export function normalizeServer(input: string) {
  let value = input.trim()
  if (!value) throw new Error("Enter the server address.")
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error("That address is not valid.")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Use an http or https address.")
  }
  url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/web(\/.*)?$/i, "")
  url.hash = ""
  return url.toString().replace(/\/$/, "")
}

export function setServerCookie(url: string) {
  const secure = window.location.protocol === "https:" ? "; Secure" : ""
  document.cookie = `tuvo_server=${encodeURIComponent(url)}; Path=/; Max-Age=31536000; SameSite=Strict${secure}`
}

export function clearServerCookie() {
  document.cookie = "tuvo_server=; Path=/; Max-Age=0; SameSite=Strict"
  document.cookie = `${LEGACY_PREFIX.serverCookie}=; Path=/; Max-Age=0; SameSite=Strict`
}

export function getDeviceId() {
  let id = localStorage.getItem(DEVICE)
  if (!id) {
    id = generateUuid()
    localStorage.setItem(DEVICE, id)
  }
  return id
}

/** Keeps the device identity the server already knows, so a restored session keeps it. */
export function saveDeviceId(id: string) {
  if (id) localStorage.setItem(DEVICE, id)
}

export function getServer() {
  return localStorage.getItem(SERVER) || ""
}

export function getToken() {
  return localStorage.getItem(TOKEN) || ""
}

export function getUserId() {
  return localStorage.getItem(USER_ID) || ""
}

export function getUserName() {
  return localStorage.getItem(USER_NAME) || ""
}

export function getServerName() {
  return localStorage.getItem(SERVER_NAME) || ""
}

export function getServerVersion() {
  return localStorage.getItem(SERVER_VERSION) || ""
}

export function saveServer(url: string) {
  localStorage.setItem(SERVER, url)
  setServerCookie(url)
}

export function saveServerMeta(name: string, version: string) {
  localStorage.setItem(SERVER_NAME, name)
  localStorage.setItem(SERVER_VERSION, version)
}

export function saveAuth(token: string, userId: string, userName: string) {
  localStorage.setItem(TOKEN, token)
  localStorage.setItem(USER_ID, userId)
  localStorage.setItem(USER_NAME, userName)
}

export function clearAuth() {
  localStorage.removeItem(TOKEN)
  localStorage.removeItem(USER_ID)
  localStorage.removeItem(USER_NAME)
}

export function clearServer() {
  localStorage.removeItem(SERVER)
  localStorage.removeItem(SERVER_NAME)
  localStorage.removeItem(SERVER_VERSION)
  clearServerCookie()
}

type ReadPrefs = { prefs: Preferences; upgradeSkip: boolean; fresh: boolean }

/**
 * Reads and normalizes the preferences document, without writing anything. The skip upgrade
 * is already applied to the returned table; `upgradeSkip` says whether it still has to reach
 * the store.
 */
function readPrefs(): ReadPrefs {
  // A fresh store starts on the defaults. Each collection is a copy of its own: nothing this
  // returns may share an object with DEFAULT_PREFS, or a later edit would change what the next
  // launch starts on.
  const empty = { ...DEFAULT_PREFS, skip: { ...DEFAULT_PREFS.skip }, libraryViews: {} }
  try {
    const raw = localStorage.getItem(PREFS)
    if (!raw) return { prefs: empty, upgradeSkip: false, fresh: true }
    const parsed = JSON.parse(raw) as Partial<Preferences>
    // The old Next Up schedule was removed; discard its values rather than keeping hidden
    // settings in storage. The autoplay switch itself is still offered in the player, so its
    // saved choice is kept below.
    const stored = { ...parsed } as Partial<Preferences> & Record<string, unknown>
    delete stored.nextUp
    delete stored.nextUpDelay
    const skip = { ...DEFAULT_PREFS.skip }
    if (parsed.skip) {
      for (const key of Object.keys(skip) as SegmentType[]) skip[key] = skipMode(parsed.skip[key], skip[key])
    }
    const upgradeSkip = localStorage.getItem(SKIP_SCHEMA) !== SKIP_SCHEMA_VERSION
    if (upgradeSkip) {
      for (const key of Object.keys(LEGACY_SKIP) as SegmentType[]) {
        const stored = parsed.skip?.[key]
        if (stored == null || stored === LEGACY_SKIP[key]) skip[key] = DEFAULT_PREFS.skip[key]
      }
    }
    const prefs: Preferences = {
      ...DEFAULT_PREFS,
      ...stored,
      showTitles: parsed.showTitles !== false,
      ratings: RATINGS.includes(parsed.ratings as RatingsDisplay) ? (parsed.ratings as RatingsDisplay) : "both",
      preferLogos: parsed.preferLogos !== false,
      showClock: parsed.showClock !== false,
      signInAutomatically: parsed.signInAutomatically !== false,
      themeMusic: parsed.themeMusic !== false,
      pauseWithOneClick: parsed.pauseWithOneClick !== false,
      autoplayNext: parsed.autoplayNext !== false,
      repeat: repeatChoice(parsed.repeat),
      aspect: aspectChoice(parsed.aspect),
      cinemaMode: parsed.cinemaMode !== false,
      resumeRewind: clampNumber(parsed.resumeRewind, 0, 30, DEFAULT_PREFS.resumeRewind),
      skipBack: clampNumber(parsed.skipBack, 5, 60, DEFAULT_PREFS.skipBack),
      skipForward: clampNumber(parsed.skipForward, 5, 90, DEFAULT_PREFS.skipForward),
      screensaverMinutes: clampNumber(parsed.screensaverMinutes, 0, 60, DEFAULT_PREFS.screensaverMinutes),
      screensaverSeconds: clampNumber(parsed.screensaverSeconds, 3, 120, DEFAULT_PREFS.screensaverSeconds),
      maxBitrate: Number(parsed.maxBitrate) || DEFAULT_PREFS.maxBitrate,
      transcodeCodec: transcodeCodecChoice(parsed.transcodeCodec),
      remoteHevc: parsed.remoteHevc !== false,
      surroundPassthrough: parsed.surroundPassthrough === true,
      subtitleSize: subtitleChoice(parsed.subtitleSize),
      subtitleRaise: clampNumber(parsed.subtitleRaise, 0, 32, DEFAULT_PREFS.subtitleRaise),
      showHero: parsed.showHero !== false,
      homeRows: normalizeHomeRows(parsed.homeRows),
      navItems: normalizeNavItems(parsed.navItems),
      libraryStyle: HOME_STYLES.includes(parsed.libraryStyle as HomeCardStyle) ? (parsed.libraryStyle as HomeCardStyle) : "poster",
      // A store written before this setting existed opens on the wide title card, which is the
      // factory shape and the one a television reads from across the room.
      continueStyle: parsed.continueStyle === "poster" ? "poster" : "landscape",
      homeStyle: parsed.homeStyle === "compact" ? "compact" : "cinema",
      density: parsed.density === "compact" ? "compact" : "comfortable",
      heroInterval: clampNumber(parsed.heroInterval, 5, 120, DEFAULT_PREFS.heroInterval),
      posterSize: storedPosterSize(parsed),
      manageView: parsed.manageView === "grid" ? "grid" : "list",
      libraryViews: normalizeLibraryViews(parsed.libraryViews),
      skip,
    }
    return { prefs, upgradeSkip, fresh: false }
  } catch {
    // A store that cannot be read is not a reason to lose what it holds: the file is left
    // exactly as it is, so a value that only this launch could not parse is still there for
    // the next one, and nothing is written over it from here.
    return { prefs: empty, upgradeSkip: false, fresh: false }
  }
}

export function loadPrefs(): Preferences {
  const { prefs, upgradeSkip, fresh } = readPrefs()
  // A store with nothing in it has nothing to upgrade. Marking the schema here keeps the first
  // document written into it from being read as a pre-upgrade one later.
  if (fresh) {
    try {
      localStorage.setItem(SKIP_SCHEMA, SKIP_SCHEMA_VERSION)
    } catch {
      // The store is still readable; the next launch can mark it.
    }
  }
  if (upgradeSkip) {
    // Only the skip table is written: a concurrent change to another field, or another window's
    // library view, is left in place. The schema is marked only after the write succeeds, so a
    // failed upgrade is attempted again on the next launch.
    let upgraded: Preferences
    try {
      // The write-time read has the upgrade applied too: its skip table wins over the one read
      // here, so a skip change another window made in between is not put back.
      upgraded = updatePrefs((current) => ({ skip: current.skip }))
    } catch {
      // This launch still runs on the upgraded table read here; the next one retries the write.
      return prefs
    }
    try {
      localStorage.setItem(SKIP_SCHEMA, SKIP_SCHEMA_VERSION)
    } catch {
      // The document is upgraded; the next launch repeats the idempotent upgrade and marks it.
    }
    return upgraded
  }
  return prefs
}

const HOME_STYLES: HomeCardStyle[] = ["poster", "landscape"]
const HOME_SIZES: HomeCardSize[] = ["small", "medium", "large"]
const RATINGS: RatingsDisplay[] = ["both", "community", "critic", "none"]
const REPEAT_MODES: RepeatMode[] = ["none", "one", "all"]
const ASPECT_MODES: AspectMode[] = ["auto", "fit", "fill", "original", "16:9"]
const TRANSCODE_CODECS: TranscodeCodec[] = ["auto", "hevc", "h264"]

function repeatChoice(value: unknown): RepeatMode {
  return REPEAT_MODES.includes(value as RepeatMode) ? (value as RepeatMode) : "none"
}

function aspectChoice(value: unknown): AspectMode {
  return ASPECT_MODES.includes(value as AspectMode) ? (value as AspectMode) : "auto"
}

function transcodeCodecChoice(value: unknown): TranscodeCodec {
  return TRANSCODE_CODECS.includes(value as TranscodeCodec) ? (value as TranscodeCodec) : "auto"
}

/**
 * The poster size a launch opens with.
 *
 * `posterSize` is the one setting every screen draws with. A store written by a build before this
 * one holds the same choice under `librarySize`, which is where the value is read from rather than
 * dropped: a viewer who had chosen Small or Large keeps it, and nobody is reset to Medium for
 * having upgraded. A value that is missing, or that is not one of the three sizes this app offers,
 * falls back to Medium - and nothing is written back over the store here, so a value only this
 * launch could not use is still there for the next one.
 */
function storedPosterSize(parsed: Partial<Preferences> & { librarySize?: unknown }): HomeCardSize {
  if (HOME_SIZES.includes(parsed.posterSize as HomeCardSize)) return parsed.posterSize as HomeCardSize
  if (HOME_SIZES.includes(parsed.librarySize as HomeCardSize)) return parsed.librarySize as HomeCardSize
  return DEFAULT_PREFS.posterSize
}

/**
 * The saved rail. An entry without a usable library id is dropped, and a library the viewer
 * has never touched is added by mergeNavItems rather than here, because only the server can
 * say which libraries exist.
 */
function normalizeNavItems(value: unknown): NavItemSetting[] {
  if (!Array.isArray(value)) return []
  const items: NavItemSetting[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue
    const item = entry as Partial<NavItemSetting>
    if (!item.id || typeof item.id !== "string" || seen.has(item.id)) continue
    seen.add(item.id)
    items.push({ id: item.id, visible: item.visible !== false })
  }
  return items
}

function normalizeHomeRows(value: unknown): HomeRowSetting[] {
  if (!Array.isArray(value)) return []
  const rows: HomeRowSetting[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue
    const row = entry as Partial<HomeRowSetting>
    if (!row.id || typeof row.id !== "string") continue
    const builtIn = row.id === "continue"
    rows.push({
      id: row.id,
      visible: row.visible !== false,
      style: HOME_STYLES.includes(row.style as HomeCardStyle) ? (row.style as HomeCardStyle) : builtIn ? "landscape" : "poster",
      // A row the viewer sized for itself keeps that size; a row that never had one - including
      // every row saved before the one shared poster size - follows `posterSize` instead, which is
      // what every other screen draws with.
      ...(HOME_SIZES.includes(row.size as HomeCardSize) ? { size: row.size as HomeCardSize } : {}),
    })
  }
  return rows
}

function clampNumber(value: unknown, min: number, max: number, fallback: number) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

/**
 * The one write path for the preferences document.
 *
 * The document is re-read under the patch, so a window that opened before another window's
 * choice sends only the setting it changed, and that change is merged under the choice it did
 * not see. The patch is a partial preference object, or a function of the document as it is in
 * storage now.
 */
export function updatePrefs(patch: PrefsPatch): Preferences {
  const current = readPrefs().prefs
  const changes = typeof patch === "function" ? patch(current) : patch
  const next = { ...current, ...changes }
  localStorage.setItem(PREFS, JSON.stringify(next))
  return next
}

/**
 * Tells a window when another window has written the preferences.
 *
 * Two windows share one store, and each holds its own copy of it: without this a window keeps
 * showing - and writing back - the preferences it opened on, while the other window's choices are
 * only seen at the next launch.
 */
export function watchPrefs(onChange: () => void) {
  if (typeof window === "undefined") return () => undefined
  const listener = (event: StorageEvent) => {
    if (event.key === PREFS) onChange()
  }
  window.addEventListener("storage", listener)
  return () => window.removeEventListener("storage", listener)
}


