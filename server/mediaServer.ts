import { createHash, randomBytes } from "node:crypto"
import { createReadStream, promises as fs, statSync } from "node:fs"
import http from "node:http"
import type { IncomingMessage, ServerResponse } from "node:http"
import net from "node:net"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import dgram from "node:dgram"
import { spawn, type ChildProcess } from "node:child_process"
import {
  SHOW_LIBRARY_ID,
  TICKS,
  scanLibrary,
  subtitleOrdinal,
  type LibraryEntry,
  type MediaItem,
  type MediaLibrary,
  type UserItemData,
} from "./mediaLibrary"
import { handleAdmin, type AdminBridge, type AdminStats } from "./admin"
import {
  compareShadow,
  compareTvmazeShadow,
  compareWikipediaShadow,
  createMetadataProvider,
  createTvmazeProvider,
  createWikidataProvider,
  createWikipediaProvider,
  type MetaKind,
} from "./metadata"
import { createLibraryMeta } from "./libraryMeta"
import { createScanJob, type ScanState } from "./scanJob"
import { hashPassword, type MiruConfig } from "./config"
import { discoverServers } from "./discover"

/**
 * Miru's own media server: the library on this machine, answered in the shapes the client
 * already speaks. There is no Jellyfin behind this and no database to install - the video files
 * are the library, ffmpeg is the transcoder, and one JSON file remembers where a viewer stopped.
 */

const VERSION = "10.10.7"

function md5(value: string) {
  return createHash("md5").update(value).digest("hex")
}

const CONTAINER_MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  webm: "video/webm",
  avi: "video/x-msvideo",
  ts: "video/mp2t",
  m2ts: "video/mp2t",
  mpg: "video/mpeg",
  mpeg: "video/mpeg",
  wmv: "video/x-ms-wmv",
  ogv: "video/ogg",
  "3gp": "video/3gpp",
  flv: "video/x-flv",
}

const IMAGE_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
}

const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "Authorization, Content-Type, X-Emby-Authorization, X-Emby-Token, X-MediaBrowser-Token, Range",
  "access-control-expose-headers": "Content-Length, Content-Range, Accept-Ranges",
  "access-control-max-age": "86400",
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    ...CORS,
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  })
  res.end(text)
}

function sendText(res: ServerResponse, status: number, body: string, contentType = "text/plain; charset=utf-8") {
  res.writeHead(status, {
    ...CORS,
    "content-type": contentType,
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  })
  res.end(body)
}

function sendEmpty(res: ServerResponse, status = 204) {
  res.writeHead(status, { ...CORS, "content-length": "0" })
  res.end()
}

function notFound(res: ServerResponse) {
  sendJson(res, 404, { Message: "Not found." })
}

async function readJson(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 4 * 1024 * 1024) throw new Error("That request is too large.")
    chunks.push(Buffer.from(chunk))
  }
  if (chunks.length === 0) return {} as Record<string, unknown>
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
  } catch {
    return {} as Record<string, unknown>
  }
}

interface StoredState {
  tokens: Record<string, string>
  userData: Record<string, Record<string, UserItemData>>
}

/** A state file's text as state, or null when it is not state at all. */
function parseStoredState(text: string): StoredState | null {
  try {
    const raw = JSON.parse(text) as Partial<StoredState> | null
    if (!raw || typeof raw !== "object") return null
    if (!raw.tokens || typeof raw.tokens !== "object") return null
    if (!raw.userData || typeof raw.userData !== "object") return null
    return raw as StoredState
  } catch {
    return null
  }
}

interface Encoding {
  key: string
  itemId: string
  dir: string
  playlist: string
  child?: ChildProcess
  stderr: string
  exited: boolean
  /** When a client last asked this encoding for its playlist or a segment. */
  lastUsed: number
}

/**
 * Tokens and watch state, in one small file beside the caches.
 *
 * This file is the only copy of what a viewer has watched, so it is never rewritten in place: the
 * new text is written to a temp file and renamed over it, which is atomic, and the copy being
 * replaced is kept as `state.json.bak`. A kill during a save therefore leaves the old file or the
 * new one, whole - and a file that is already damaged is never promoted over the last good copy.
 */
class StateStore {
  private tokens = new Map<string, string>()
  private data = new Map<string, Record<string, UserItemData>>()
  private timer: NodeJS.Timeout | null = null
  /** Saves run one behind the other, so two of them can never share a temp file. */
  private queued: Promise<void> = Promise.resolve()

  constructor(private file: string) {}

  private get backup() {
    return `${this.file}.bak`
  }

  async load() {
    const saved = await this.read(this.file)
    if (saved) {
      this.apply(saved)
      return
    }
    // No file is the normal first launch. A file that will not parse is a damaged save, which is
    // what the backup is for; no backup either means there is nothing to recover from.
    const recovered = await this.read(this.backup)
    if (!recovered) return
    this.apply(recovered)
    // Put the good copy back where the next launch expects it. A failure here costs nothing: the
    // backup is still on disk to be read again.
    await this.writeAtomic(recovered).catch(() => {})
  }

  private async read(file: string) {
    try {
      return parseStoredState(await fs.readFile(file, "utf8"))
    } catch {
      // Missing is the ordinary case; unreadable is answered by the backup.
      return null
    }
  }

  private apply(state: StoredState) {
    for (const [token, userId] of Object.entries(state.tokens)) this.tokens.set(token, userId)
    for (const [userId, items] of Object.entries(state.userData)) this.data.set(userId, items)
  }

  userIdFor(token: string) {
    return this.tokens.get(token) || ""
  }

  addToken(token: string, userId: string) {
    this.tokens.set(token, userId)
    this.touch()
  }

  get(userId: string, itemId: string): UserItemData {
    return this.data.get(userId)?.[itemId] || {}
  }

  set(userId: string, itemId: string, value: UserItemData) {
    const items = this.data.get(userId) || {}
    items[itemId] = value
    this.data.set(userId, items)
    this.touch()
  }

  private touch() {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.save()
    }, 400)
  }

  private save(): Promise<void> {
    // A progress report is debounced and a shutdown flushes, so two saves can arrive together:
    // queued one behind the other, the second one's rename cannot land a half-written file.
    const next = this.queued.then(() => this.writeCurrent()).catch(() => {
      // Losing a progress report is not worth failing a request over.
    })
    this.queued = next
    return next
  }

  private async writeCurrent() {
    const state: StoredState = { tokens: {}, userData: {} }
    for (const [token, userId] of this.tokens) state.tokens[token] = userId
    for (const [userId, items] of this.data) state.userData[userId] = items
    await this.writeAtomic(state)
  }

  /**
   * Replace the state file without ever leaving a partial one behind.
   *
   * The new text is written beside the real file and renamed onto it, so a reader sees the old
   * file or the new one and never half of either. The copy being replaced becomes the backup - but
   * only once it has been read back as valid state, so a file that is already truncated is never
   * promoted over the last good copy. The backup itself is written and renamed for the same reason.
   */
  private async writeAtomic(state: StoredState) {
    await fs.mkdir(path.dirname(this.file), { recursive: true })
    const temporary = `${this.file}.tmp`
    await fs.writeFile(temporary, JSON.stringify(state), "utf8")
    let previous = ""
    try {
      previous = await fs.readFile(this.file, "utf8")
    } catch {
      // The first save has nothing to keep.
    }
    if (previous && parseStoredState(previous)) {
      const copying = `${this.backup}.tmp`
      await fs.writeFile(copying, previous, "utf8")
      await fs.rename(copying, this.backup)
    }
    await fs.rename(temporary, this.file)
  }

  async flush() {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    await this.save()
  }
}

function tokenOf(req: IncomingMessage, url: URL) {
  const query =
    url.searchParams.get("api_key") ||
    url.searchParams.get("ApiKey") ||
    url.searchParams.get("X-Emby-Token") ||
    ""
  if (query) return query
  const header = String(
    req.headers.authorization || req.headers["x-emby-authorization"] || req.headers["x-mediaBrowser-token"] || "",
  )
  const match = /Token\s*=\s*"?([^",\s]+)"?/i.exec(header)
  return match ? match[1] : ""
}

function firstAddress() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      const family = entry.family as string | number
      if ((family === "IPv4" || family === 4) && !entry.internal) return entry.address
    }
  }
  return "127.0.0.1"
}

export interface MediaServerOptions {
  roots?: string[]
  cacheDir?: string
  host?: string
  port?: number
  serverName?: string
  userName?: string
  password?: string
  ffmpeg?: string
  discovery?: boolean
  /** The built web app the server hands to a browser or television. */
  webDir?: string
  /** The file Windows starts at sign-in, which the dashboard's startup switch points at. */
  launcher?: string
  /** Start answering at once and scan the folders in the background. */
  deferScan?: boolean
  /** The settings file of an installed server; its values are live, not fixed at start. */
  store?: {
    config: () => MiruConfig
    save: (config: MiruConfig) => Promise<void>
  }
  /** Checks the password the way the settings file stores it. */
  verifyPassword?: (password: string) => boolean
  log?: (message: string) => void
}

export interface MediaServer {
  server: http.Server
  port: number
  serverId: string
  apply: (next: { serverName?: string; userName?: string; password?: string; folders?: string[] }) => Promise<void>
  rescan: () => Promise<void>
  /** Starts a scan unless one is running, in which case it is refused. */
  startScan: () => { started: boolean; state: ScanState }
  /** Asks the running scan to stop at its next safe boundary. */
  cancelScan: () => { cancelled: boolean; state: ScanState }
  scanState: () => ScanState
  stats: () => AdminStats
  close: () => Promise<void>
}

export async function createMediaServer(options: MediaServerOptions = {}): Promise<MediaServer> {
  const cacheDir = options.cacheDir ?? path.join(process.cwd(), ".miru-server")
  let roots = options.roots ?? defaultLibraryPaths()
  const log = options.log ?? ((message: string) => console.log(message))
  const ffmpeg = options.ffmpeg || process.env.MIRU_FFMPEG || "ffmpeg"
  let userName = options.userName || process.env.MIRU_USER || "Miru"
  let password = options.password ?? process.env.MIRU_PASSWORD ?? ""
  let serverName = options.serverName || process.env.MIRU_SERVER_NAME || "Miru Server"
  const serverId = process.env.MIRU_SERVER_ID || md5(`miru-server:${os.hostname()}`)
  let userId = md5(`miru-user:${userName.toLowerCase()}`)
  const webDir = options.webDir ?? path.join(process.cwd(), "dist")

  // The TMDb key never leaves this process: the browser only ever asks for the answer. It is read
  // from the environment of an installed server, or from the settings file a fresh install writes.
  const tmdbKeyFromEnvironment = () => (process.env.MIRU_TMDB_KEY || process.env.TMDB_API_KEY || "").trim()
  const metadata = createMetadataProvider({
    cacheDir,
    // Read on every lookup, so a key saved in the dashboard is used without a restart. An
    // environment key wins when it is set: that is how a development checkout supplies one.
    apiKey: () => tmdbKeyFromEnvironment() || (options.store?.config().tmdbApiKey || "").trim(),
    log,
  })

  // The shadow providers are keyless and keep their own caches under `wikidata/` and `wikipedia/`.
  // Neither is passed to the pages or the manager; only the diagnostic routes below read them.
  const wikidata = createWikidataProvider({ cacheDir, apiKey: () => "", log })
  const wikipedia = createWikipediaProvider({ cacheDir, apiKey: () => "", log })
  const tvmaze = createTvmazeProvider({ cacheDir, apiKey: () => "", log })

  // What people have changed by hand, and the artwork they chose: read from disk at start, kept in
  // memory beside the library, and never written into the library itself.
  const libraryMeta = createLibraryMeta({ cacheDir, metadata, entries: () => library.entries, log })

  /**
   * A web file's URL carrying a marker taken from the file itself. The admin page is written by the
   * server rather than built with the web app, so it cannot borrow the app's build marker: without
   * this, artwork that a new build replaces would keep being answered from the ten-minute cache.
   */
  function assetUrl(name: string) {
    let marker = "0"
    try {
      marker = Math.round(statSync(path.join(webDir, name)).mtimeMs).toString(36)
    } catch {
      // A file that is not there is the browser's to report; the plain path is still the best URL.
    }
    return `/${name}?v=${marker}`
  }
  const verifyGiven = options.verifyPassword ?? ((given: string) => given === password)

  await fs.mkdir(cacheDir, { recursive: true })
  // Transcodes from a previous run are never playing now, so the cache starts empty.
  await fs.rm(path.join(cacheDir, "hls"), { recursive: true, force: true }).catch(() => {})
  const store = new StateStore(path.join(cacheDir, "state.json"))
  await store.load()
  await libraryMeta.load()

  let lastScan: string | null = null
  let library: MediaLibrary = { libraries: [], entries: new Map(), playable: [], skipped: [], errors: 0 }
  let folderStats: AdminStats["folders"] = []

  const user = () => ({ Id: userId, Name: userName, HasPassword: Boolean(options.store ? Boolean(options.store.config().passwordHash) : password), PrimaryImageTag: undefined })

  const userDataOf = (entry: LibraryEntry) => {
    const data = { ...store.get(userId, entry.item.Id) }
    if (data.PlaybackPositionTicks && entry.durationTicks > 0) {
      data.PlayedPercentage = Math.min(100, (data.PlaybackPositionTicks / entry.durationTicks) * 100)
    }
    return data
  }

  // Every item the server hands out carries the viewer's own edits and chosen artwork: the details
  // page, the rows and the metadata manager all read one answer, and no refresh can undo either.
  const view = (entry: LibraryEntry): MediaItem => ({ ...libraryMeta.apply(entry.item), UserData: userDataOf(entry) })

  const playableEntries = () => [...library.entries.values()].filter((entry) => entry.item.Type !== "CollectionFolder")

  const inside = (file: string, root: string) => {
    const target = path.resolve(file).toLowerCase()
    const base = path.resolve(root).toLowerCase()
    return target === base || target.startsWith(base.endsWith(path.sep) ? base : base + path.sep)
  }

  const scanJob = createScanJob({
    scan: ({ signal, onProgress }) =>
      // The folders are copied so a change made while this scan runs is read by the next one.
      scanLibrary({ roots: [...roots], cacheFile: path.join(cacheDir, "probe-cache.json"), log, signal, onProgress }),
    current: () => library,
    commit: async (next) => {
      library = next
      lastScan = new Date().toISOString()
      const playable = [...next.entries.values()].filter((entry) => entry.file)
      folderStats = await Promise.all(
        roots.map(async (root) => ({
          path: root,
          videos: playable.filter((entry) => inside(entry.file || "", root)).length,
          exists: await fs.stat(root).then((info) => info.isDirectory()).catch(() => false),
        })),
      )
    },
    log,
  })

  /** Starts a scan and lets it run; a request while one is active does not start a second. */
  const startScan = () => {
    const result = scanJob.start()
    if (result.started) void result.done
    return { started: result.started, state: result.state }
  }

  // A caller that defers the scan owns it: it runs one itself once the tray or the console is ready.
  // Scanning here as well would read every folder twice at once, which is what a doubled progress
  // log and a longer first start looked like.
  if (!options.deferScan) await scanJob.rescan()

  /** A change made in the dashboard is saved to the settings file and to the running server. */
  const apply = async (next: { serverName?: string; userName?: string; password?: string; folders?: string[] }) => {
    const settings = options.store
    if (!settings) return
    const updated = { ...settings.config() }
    if (next.serverName) {
      updated.serverName = next.serverName
      serverName = next.serverName
    }
    if (next.userName) {
      updated.userName = next.userName
      userName = next.userName
      userId = md5(`miru-user:${next.userName.toLowerCase()}`)
    }
    if (next.password !== undefined) {
      // An empty password means the server is open, not that its password is the empty string.
      const hashed = next.password ? hashPassword(next.password) : null
      updated.passwordSalt = hashed?.salt || ""
      updated.passwordHash = hashed?.hash || ""
      password = next.password
    }
    if (next.folders) {
      updated.folders = next.folders
      roots = next.folders
    }
    await settings.save(updated)
    // A first scan of a large library takes minutes; the dashboard follows it instead of the
    // request waiting for it. Changing folders while a scan runs does not run a second one: the
    // new folders are read by a scan started as soon as the active one stops.
    if (next.folders) {
      const scan = scanJob.start()
      if (scan.started) void scan.done
      else scanJob.requestFollowUp()
    }
  }

  const stats = (): AdminStats => {
    const scan = scanJob.state()
    return {
      items: playableEntries().length,
      movies: playableEntries().filter((entry) => entry.item.Type === "Movie").length,
      shows: playableEntries().filter((entry) => entry.item.Type === "Series").length,
      scanning: scan.status === "running" || scan.status === "cancelling",
      lastScan,
      scan,
      folders: folderStats.length > 0 ? folderStats : roots.map((root) => ({ path: root, videos: 0, exists: true })),
      skipped: library.skipped,
    }
  }
  const episodesOf = (seriesId: string) =>
    playableEntries()
      .filter((entry) => entry.item.Type === "Episode" && entry.item.SeriesId === seriesId)
      .sort((a, b) => (a.item.ParentIndexNumber || 0) - (b.item.ParentIndexNumber || 0) || (a.item.IndexNumber || 0) - (b.item.IndexNumber || 0))

  /** Whether one item satisfies the `IncludeItemTypes` a request asked for. */
  function typeMatches(item: MediaItem, types: Set<string>) {
    if (types.has(item.Type)) return true
    if (types.has("Video") && item.MediaType === "Video") return true
    if (types.has("Folder") && item.IsFolder) return true
    return false
  }

  function sortValue(item: MediaItem, field: string): string | number {
    switch (field) {
      case "sortname":
      case "name":
        return (item as MediaItem & { SortName?: string }).SortName || item.Name.toLowerCase()
      case "datecreated":
      case "datelastmediaadded":
      case "datelastcontentadded":
        return Date.parse(item.DateCreated || "") || 0
      case "premieredate":
        return Date.parse((item as { PremiereDate?: string }).PremiereDate || "") || item.ProductionYear || 0
      case "communityrating":
        return item.CommunityRating || 0
      case "criticrating":
        return item.CriticRating || 0
      case "runtime":
        return item.RunTimeTicks || 0
      case "seriesname":
        return (item.SeriesName || item.Name).toLowerCase()
      case "parentindexnumber":
        return item.ParentIndexNumber || 0
      case "indexnumber":
        return item.IndexNumber || 0
      case "officialrating":
        return item.OfficialRating || ""
      default:
        return item.Name.toLowerCase()
    }
  }

  function queryItems(url: URL) {
    const q = (name: string) => url.searchParams.get(name) || ""
    const parentId = q("ParentId")
    const recursive = q("Recursive").toLowerCase() === "true"
    const types = new Set(q("IncludeItemTypes").split(",").map((value) => value.trim()).filter(Boolean))
    const excluded = new Set(q("ExcludeItemTypes").split(",").map((value) => value.trim()).filter(Boolean))
    const filters = new Set(q("Filters").split(",").map((value) => value.trim()).filter(Boolean))
    const mediaTypes = new Set(q("MediaTypes").split(",").map((value) => value.trim()).filter(Boolean))
    const search = q("SearchTerm").trim().toLowerCase()
    const startsWith = q("NameStartsWith").toLowerCase()
    const ids = new Set(q("Ids").split(",").map((value) => value.trim()).filter(Boolean))
    const genreIds = q("GenreIds")
    const studioIds = q("StudioIds")
    const personIds = q("PersonIds")
    const minPremiere = q("MinPremiereDate")
    const maxPremiere = q("MaxPremiereDate")

    let pool = playableEntries()
    if (parentId) {
      pool = pool.filter((entry) =>
        recursive ? entry.ancestors.includes(parentId) : entry.item.ParentId === parentId,
      )
    }
    if (ids.size > 0) pool = pool.filter((entry) => ids.has(entry.item.Id))
    if (types.size > 0) pool = pool.filter((entry) => typeMatches(entry.item, types))
    if (excluded.size > 0) pool = pool.filter((entry) => !typeMatches(entry.item, excluded))
    if (mediaTypes.size > 0) pool = pool.filter((entry) => entry.item.MediaType === "Video")
    // This library has no genres, studios or people, so asking for one is answered with nothing
    // rather than with everything.
    if (genreIds || studioIds || personIds) pool = []
    if (minPremiere || maxPremiere) pool = []

    if (filters.size > 0) {
      pool = pool.filter((entry) => {
        const data = userDataOf(entry)
        for (const filter of filters) {
          if (filter === "IsPlayed" && !data.Played) return false
          if (filter === "IsUnplayed" && data.Played) return false
          if (filter === "IsFavorite" && !data.IsFavorite) return false
          if (filter === "IsResumable" && !data.PlaybackPositionTicks) return false
        }
        return true
      })
    }
    if (search) {
      pool = pool.filter(
        (entry) =>
          entry.item.Name.toLowerCase().includes(search) ||
          (entry.item.SeriesName || "").toLowerCase().includes(search),
      )
    }
    if (startsWith) {
      pool = pool.filter(
        (entry) =>
          entry.item.Name.toLowerCase().startsWith(startsWith) ||
          (entry.item.SeriesName || "").toLowerCase().startsWith(startsWith),
      )
    }

    const sortFields = (q("SortBy") || "SortName")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean)
    if (sortFields.includes("random")) {
      pool = [...pool]
      for (let index = pool.length - 1; index > 0; index -= 1) {
        const swap = Math.floor(Math.random() * (index + 1))
        ;[pool[index], pool[swap]] = [pool[swap], pool[index]]
      }
    } else {
      const descending = q("SortOrder").toLowerCase() === "descending"
      pool = [...pool].sort((a, b) => {
        for (const field of sortFields) {
          const left = sortValue(a.item, field)
          const right = sortValue(b.item, field)
          let result = 0
          if (typeof left === "number" && typeof right === "number") result = left - right
          else result = String(left).localeCompare(String(right), undefined, { sensitivity: "base" })
          if (result !== 0) return descending ? -result : result
        }
        return 0
      })
    }

    const total = pool.length
    const start = Math.max(0, Number(q("StartIndex")) || 0)
    const limit = Number(q("Limit")) > 0 ? Number(q("Limit")) : 0
    const items = (limit ? pool.slice(start, start + limit) : pool.slice(start)).map(view)
    return { Items: items, TotalRecordCount: total }
  }

  // ---------------------------------------------------------------- media streaming

  async function serveFile(req: IncomingMessage, res: ServerResponse, file: string, contentType: string) {
    let stat
    try {
      stat = await fs.stat(file)
    } catch {
      notFound(res)
      return
    }
    const range = typeof req.headers.range === "string" ? req.headers.range : ""
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
      if (match) {
        const hasStart = match[1] !== ""
        const start = hasStart ? Number(match[1]) : Math.max(0, stat.size - Number(match[2]))
        const end = hasStart && match[2] !== "" ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1
        if (start <= end) {
          res.writeHead(206, {
            ...CORS,
            "content-type": contentType,
            "content-length": end - start + 1,
            "content-range": `bytes ${start}-${end}/${stat.size}`,
            "accept-ranges": "bytes",
            "cache-control": "no-store",
          })
          if (req.method === "HEAD") {
            res.end()
            return
          }
          const stream = createReadStream(file, { start, end })
          stream.on("error", () => res.destroy())
          res.on("close", () => stream.destroy())
          stream.pipe(res)
          return
        }
      }
    }
    res.writeHead(200, {
      ...CORS,
      "content-type": contentType,
      "content-length": stat.size,
      "accept-ranges": "bytes",
      "cache-control": "no-store",
    })
    if (req.method === "HEAD") {
      res.end()
      return
    }
    const stream = createReadStream(file)
    stream.on("error", () => res.destroy())
    res.on("close", () => stream.destroy())
    stream.pipe(res)
  }

  function run(binary: string, args: string[]) {
    return new Promise<{ ok: boolean; stderr: string }>((resolve) => {
      const child = spawn(binary, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] })
      let stderr = ""
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-2000)
      })
      child.on("error", (error) => resolve({ ok: false, stderr: error.message }))
      child.on("close", (code) => resolve({ ok: code === 0, stderr }))
    })
  }

  const frames = new Map<string, Promise<string | null>>()

  /** A JPEG frame from the film, cropped to the shape the client asked for. */
  async function frameFor(entry: LibraryEntry, file: string, portrait: boolean, width: number) {
    const key = md5(`${file}|${portrait ? "portrait" : "wide"}|${width}`)
    const target = path.join(cacheDir, "images", `${key}.jpg`)
    try {
      await fs.access(target)
      return target
    } catch {
      // Generated on first ask, then served from disk.
    }
    const running = frames.get(target)
    if (running) return running
    const promise = (async () => {
      await fs.mkdir(path.dirname(target), { recursive: true })
      const even = Math.max(160, Math.min(1920, Math.round(width / 2) * 2))
      const height = portrait ? Math.round((even * 3) / 2 / 2) * 2 : Math.round((even * 9) / 16 / 2) * 2
      // The JPEG encoder wants full-range 8-bit YUV; a film is usually limited-range and often
      // 10-bit, so the frame is converted here rather than left to fail in the encoder.
      const filter = `scale=${even}:${height}:force_original_aspect_ratio=increase,crop=${even}:${height},format=yuvj420p`
      const duration = entry.durationTicks / TICKS
      const preferred = duration > 1 ? Math.min(Math.max(duration * 0.12, 0.5), duration - 0.5) : 0
      // A short clip has no frame ten percent in that is worth seeking to; and a seek past the end
      // is not an error to ffmpeg, it simply writes nothing, so the head of the film is tried too.
      const attempts = preferred > 0.25 ? [preferred, 0] : [0]
      let failure = ""
      for (const at of attempts) {
        const result = await run(ffmpeg, [
          "-hide_banner",
          "-loglevel",
          "error",
          ...(at > 0 ? ["-ss", at.toFixed(2)] : []),
          "-i",
          file,
          "-frames:v",
          "1",
          "-vf",
          filter,
          "-q:v",
          "3",
          "-y",
          target,
        ])
        if (result.ok) {
          const written = await fs.access(target).then(
            () => true,
            () => false,
          )
          if (written) return target
        } else {
          failure = result.stderr
        }
      }
      log(`Could not draw artwork from ${path.basename(file)}${failure ? `: ${failure}` : ""}`)
      return null
    })()
    frames.set(target, promise)
    try {
      return await promise
    } finally {
      frames.delete(target)
    }
  }

  /** A file to draw artwork from: a season and a series have none, so the first episode is used. */
  function descendantFile(entry: LibraryEntry) {
    if (entry.file) return entry.file
    return playableEntries().find((candidate) => candidate.file && candidate.ancestors.includes(entry.item.Id))?.file
  }

  async function sendImage(req: IncomingMessage, res: ServerResponse, entry: LibraryEntry, imageUrl: URL, type: string) {
    if (type.toLowerCase() === "logo") {
      notFound(res)
      return
    }
    // A poster or backdrop chosen from the provider is served from its downloaded copy, so the app
    // asks this server for it exactly as it asks for the library's own artwork.
    const chosen = libraryMeta.chosenFile(entry.item.Id, type.toLowerCase() === "backdrop" ? "backdrop" : "poster")
    if (chosen) {
      await serveFile(req, res, chosen, IMAGE_MIME[path.extname(chosen).toLowerCase()] || "image/jpeg")
      return
    }
    const sidecar =
      type.toLowerCase() === "backdrop"
        ? entry.art.backdrop
        : type.toLowerCase() === "thumb"
          ? entry.art.thumb || entry.art.primary
          : entry.art.primary
    if (sidecar) {
      await serveFile(req, res, sidecar, IMAGE_MIME[path.extname(sidecar).toLowerCase()] || "image/jpeg")
      return
    }
    const file = descendantFile(entry)
    if (!file) {
      notFound(res)
      return
    }
    const portrait = type.toLowerCase() === "primary" && (entry.item.Type === "Movie" || entry.item.Type === "Series")
    const requested = Number(imageUrl.searchParams.get("maxWidth")) || 0
    const width = requested > 0 ? requested : portrait ? 400 : 1280
    const frame = await frameFor(entry, file, portrait, width)
    if (!frame) {
      notFound(res)
      return
    }
    await serveFile(req, res, frame, "image/jpeg")
  }

  // ---------------------------------------------------------------- transcoding

  const encodings = new Map<string, Encoding>()
  const sessions = new Map<string, Set<string>>()

  /**
   * A transcode is temporary. ffmpeg keeps writing a segment every few seconds, so the folder is
   * thrown away when the viewer stops or seeks - otherwise a few films fill the drive.
   */
  const discard = (dir: string) => {
    setTimeout(() => {
      void fs.rm(dir, { recursive: true, force: true })
    }, 3000)
  }

  // A player that closes its tab, crashes or loses the network never says it stopped. An encoder
  // nobody has asked for a playlist or segment in a minute is stopped and its files thrown away.
  const idle = setInterval(() => {
    for (const [key, encoding] of encodings) {
      if (Date.now() - encoding.lastUsed < 60_000) continue
      encoding.child?.kill()
      discard(encoding.dir)
      encodings.delete(key)
    }
  }, 30_000)
  idle.unref()

  function filterPath(value: string) {
    return value.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'")
  }

  function startEncoding(entry: LibraryEntry, url: URL) {
    const startTicks = Math.max(0, Number(url.searchParams.get("StartTimeTicks")) || 0)
    const audioParam = url.searchParams.get("AudioStreamIndex")
    const subtitleParam = url.searchParams.get("SubtitleStreamIndex")
    const key = md5(`${entry.item.Id}|${startTicks}|${audioParam || ""}|${subtitleParam || ""}`)
    const dir = path.join(cacheDir, "hls", key)
    const playlist = path.join(dir, "out.m3u8")
    return { key, dir, playlist, startTicks, audioParam, subtitleParam }
  }

  async function ensureEncoding(entry: LibraryEntry, url: URL) {
    const { key, dir, playlist, startTicks, audioParam, subtitleParam } = startEncoding(entry, url)
    const running = encodings.get(key)
    if (running && !running.exited) return running

    const saved = await fs.readFile(playlist, "utf8").catch(() => "")
    if (saved.includes("#EXT-X-ENDLIST")) {
      const finished: Encoding = { key, itemId: entry.item.Id, dir, playlist, stderr: "", exited: true, lastUsed: Date.now() }
      encodings.set(key, finished)
      return finished
    }

    // An encoder that has exited left a partial playlist behind: the viewer stopped it, or it
    // failed. Serving that playlist is a stream that never grows, so it is started again.
    if (!running || running.exited) {
      await fs.rm(dir, { recursive: true, force: true })
      await fs.mkdir(dir, { recursive: true })
      const file = entry.file
      if (!file) throw new Error("This item has no file to play.")
      const audioStreams = entry.streams.filter((stream) => stream.Type === "Audio")
      const subtitleStreams = entry.streams.filter((stream) => stream.Type === "Subtitle" && !stream.IsExternal)
      const audioOrdinal = Math.max(
        0,
        audioParam != null ? audioStreams.findIndex((stream) => stream.Index === Number(audioParam)) : 0,
      )
      const burn = subtitleParam != null && Number(subtitleParam) >= 0
        ? subtitleStreams.findIndex((stream) => stream.Index === Number(subtitleParam))
        : -1

      const args = ["-hide_banner", "-loglevel", "error", "-nostdin"]
      if (startTicks > TICKS / 2) args.push("-ss", (startTicks / TICKS).toFixed(3))
      args.push("-i", file, "-map", "0:v:0")
      if (audioStreams.length > 0) args.push("-map", `0:a:${audioOrdinal}`)
      if (burn >= 0) args.push("-vf", `subtitles='${filterPath(file)}':si=${burn}`)
      args.push(
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "22",
        "-pix_fmt",
        "yuv420p",
        "-profile:v",
        "high",
        "-level",
        "4.1",
        "-force_key_frames",
        "expr:gte(t,n_forced*4)",
      )
      if (audioStreams.length > 0) args.push("-c:a", "aac", "-b:a", "192k", "-ac", "2")
      args.push(
        "-f",
        "hls",
        "-hls_time",
        "4",
        "-hls_playlist_type",
        "event",
        "-hls_flags",
        "independent_segments",
        "-hls_segment_filename",
        path.join(dir, "seg%05d.ts"),
        playlist,
      )

      // One encode per film at a time: a seek asks for a different position, and the encode it
      // leaves behind would otherwise run to the end of the film in the background.
      for (const [otherKey, other] of encodings) {
        if (otherKey === key || other.itemId !== entry.item.Id || other.exited) continue
        other.child?.kill()
        encodings.delete(otherKey)
        discard(other.dir)
      }

      const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] })
      const encoding: Encoding = { key, itemId: entry.item.Id, dir, playlist, child, stderr: "", exited: false, lastUsed: Date.now() }
      child.stderr?.on("data", (chunk: Buffer) => {
        encoding.stderr = (encoding.stderr + chunk.toString()).slice(-4000)
      })
      child.on("error", (error) => {
        encoding.stderr = error.message
        encoding.exited = true
      })
      child.on("close", () => {
        encoding.exited = true
      })
      encodings.set(key, encoding)
    }

    const encoding = encodings.get(key) as Encoding
    const deadline = Date.now() + 45_000
    while (Date.now() < deadline) {
      const text = await fs.readFile(playlist, "utf8").catch(() => "")
      if (text.includes("#EXTINF")) return encoding
      if (encoding.exited) throw new Error(encoding.stderr || "ffmpeg stopped before the first segment was written.")
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
    throw new Error("ffmpeg did not produce a segment in time.")
  }

  /** Segment URIs are written relative to this playlist, so the client resolves them where it found it. */
  function rewritePlaylist(text: string, key: string, apiKey: string) {
    const suffix = apiKey ? `?api_key=${encodeURIComponent(apiKey)}` : ""
    return text
      .split("\n")
      .map((line) => {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith("#")) return line
        return `hls/${key}/${trimmed}${suffix}`
      })
      .join("\n")
  }

  const subtitleJobs = new Map<string, Promise<string | null>>()

  async function subtitleFile(entry: LibraryEntry, index: number) {
    const external = index >= 1000 ? entry.subtitles[index - 1000] : undefined
    const source = external?.file || entry.file
    if (!source) return null
    const target = path.join(cacheDir, "subtitles", `${md5(`${source}|${index}`)}.vtt`)
    try {
      await fs.access(target)
      return target
    } catch {
      // Converted once, then reused.
    }
    const running = subtitleJobs.get(target)
    if (running) return running
    const job = (async () => {
      await fs.mkdir(path.dirname(target), { recursive: true })
      const args = external
        ? ["-hide_banner", "-loglevel", "error", "-i", source, "-f", "webvtt", "-y", target]
        : [
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            source,
            "-map",
            `0:s:${subtitleOrdinal(source, index)}`,
            "-f",
            "webvtt",
            "-y",
            target,
          ]
      const result = await run(ffmpeg, args)
      return result.ok ? target : null
    })()
    subtitleJobs.set(target, job)
    try {
      return await job
    } finally {
      subtitleJobs.delete(target)
    }
  }

  // ---------------------------------------------------------------- routing

  let boundPort = 0

  const WEB_MIME: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".txt": "text/plain; charset=utf-8",
    ".webmanifest": "application/manifest+json",
  }

  /** The app's own pages, which are answered with index.html so a refresh keeps working. */
  const APP_ROUTES = [
    /^\/$/, /^\/connect\/?$/, /^\/login\/?$/, /^\/profiles\/?$/, /^\/search/, /^\/favorites\/?$/,
    /^\/movies\/?$/, /^\/settings/, /^\/library\//, /^\/item\//, /^\/play\//, /^\/person\//, /^\/season\//, /^\/manage\/?$/,
  ]

  async function sendWebFile(res: ServerResponse, file: string) {
    try {
      const info = await fs.stat(file)
      if (!info.isFile()) return false
      const body = await fs.readFile(file)
      res.writeHead(200, {
        ...CORS,
        "content-type": WEB_MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
        "content-length": body.length,
        "cache-control": path.basename(file) === "index.html" ? "no-cache" : "public, max-age=600",
      })
      res.end(body)
      return true
    } catch {
      return false
    }
  }

  /** Serves the built app the server hosts, so a browser or television has one address to use. */
  async function serveWeb(res: ServerResponse, pathname: string) {
    let relative = ""
    try {
      relative = decodeURIComponent(pathname).replace(/^\/+/, "")
    } catch {
      return false
    }
    if (relative.includes("..")) return false
    if (relative && (await sendWebFile(res, path.join(webDir, relative)))) return true
    if (APP_ROUTES.some((route) => route.test(pathname))) return sendWebFile(res, path.join(webDir, "index.html"))
    return false
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`)
    // The web app can be reached through a /jf prefix as well, which is what the desktop dev
    // server uses; the same routes answer either way.
    if (url.pathname.startsWith("/jf/")) url.pathname = url.pathname.slice(3)
    const parts = url.pathname.split("/").filter(Boolean)
    const method = (req.method || "GET").toUpperCase()
    const q = (name: string) => url.searchParams.get(name) || ""

    if (method === "OPTIONS") {
      sendEmpty(res, 204)
      return
    }

    if (url.pathname === "/health") {
      // The pid lets a tray that found a server it did not start stop it, which is what a server
      // left running from a console window used to make impossible.
      sendJson(res, 200, { status: "ok", items: library.playable.length, serverName, pid: process.pid })
      return
    }

    if (options.store) {
      const bridge: AdminBridge = {
        version: VERSION,
        config: () => options.store!.config(),
        persist: (next) => options.store!.save(next),
        apply,
        // Booleans only: the key itself never leaves the server.
        tmdb: () => {
          const environment = Boolean(tmdbKeyFromEnvironment())
          const saved = Boolean((options.store?.config().tmdbApiKey || "").trim())
          return { configured: environment || saved, saved, fromEnvironment: environment }
        },
        scan: () => scanJob.state(),
        startScan,
        cancelScan: () => scanJob.cancel(),
        stats,
        port: () => boundPort || Number(options.port) || 8096,
        host: () => options.host || "127.0.0.1",
        launcher: () => options.launcher ?? path.join(process.cwd(), "Miru Server.vbs"),
        asset: assetUrl,
        log,
      }
      if (await handleAdmin(req, res, url, method, bridge)) return
    }

    if (url.pathname === "/discover") {
      sendJson(res, 200, { servers: await discoverServers(1200) })
      return
    }

    if ((method === "GET" || method === "HEAD") && (await serveWeb(res, url.pathname))) return

    if (url.pathname === "/System/Info/Public") {
      sendJson(res, 200, {
        ServerName: serverName,
        Version: VERSION,
        Id: serverId,
        StartupWizardCompleted: options.store ? options.store.config().setupComplete : true,
        OperatingSystem: process.platform,
        ProductName: "Miru Server",
      })
      return
    }

    if (url.pathname === "/System/Ping") {
      sendText(res, 200, "Pong")
      return
    }

    if (url.pathname === "/Users/Public") {
      sendJson(res, 200, [user()])
      return
    }

    if (url.pathname === "/Users/AuthenticateByName" && method === "POST") {
      const body = await readJson(req)
      const name = String(body.Username || body.username || "").trim()
      const given = String(body.Pw || body.Password || body.password || "")
      if (name.toLowerCase() !== userName.toLowerCase() || !verifyGiven(given)) {
        sendJson(res, 401, { Message: "That username or password is not correct." })
        return
      }
      const token = randomBytes(16).toString("hex")
      store.addToken(token, userId)
      sendJson(res, 200, { AccessToken: token, ServerId: serverId, User: user() })
      return
    }

    // Fast sign-in needs a second device to approve a code, which this server does not have.
    // Saying so plainly lets the sign-in page offer the username box instead of polling forever.
    if (url.pathname.startsWith("/QuickConnect/")) {
      sendJson(res, 404, { Message: "Quick Connect is not available on this server. Sign in with a username." })
      return
    }

    const token = tokenOf(req, url)
    const tokenUser = token ? store.userIdFor(token) : ""
    if (!tokenUser) {
      sendJson(res, 401, { Message: "Unauthorized." })
      return
    }

    if (url.pathname === "/System/Info") {
      sendJson(res, 200, { ServerName: serverName, Version: VERSION, Id: serverId, OperatingSystem: process.platform })
      return
    }

    // The same scan a manual request runs: it takes the lock, updates the counts and the scan
    // time every client reads, and reports a failure instead of answering as if it succeeded.
    if (url.pathname === "/Library/Refresh" && method === "POST") {
      const started = scanJob.start()
      if (!started.started) {
        sendJson(res, 409, { Message: "A library scan is already running. Wait for it to finish, or cancel it in the dashboard." })
        return
      }
      await started.done
      const result = scanJob.state()
      if (result.status === "failed") {
        sendJson(res, 500, { Message: result.error || "The library scan failed." })
        return
      }
      if (result.status === "cancelled") {
        sendJson(res, 409, { Message: "The library scan was cancelled." })
        return
      }
      sendEmpty(res, 204)
      return
    }

    if (url.pathname === "/Users/Me") {
      sendJson(res, 200, user())
      return
    }

    /**
     * Metadata for the Details pages. Kept apart from the library answers so a slow or missing
     * provider never delays a page: the title renders from local files first, and this arrives (or
     * does not) afterwards.
     */
    if (parts[0] === "miru" && parts[1] === "meta") {
      const itemId = parts[2] || ""
      if (itemId === "search" && method === "GET") {
        const kind = q("kind") === "tv" || q("kind") === "movie" ? (q("kind") as MetaKind) : undefined
        try {
          sendJson(res, 200, { configured: metadata.configured(), results: await metadata.search(q("q"), kind) })
        } catch (error) {
          // A search that cannot run is an answer with no candidates, not a failed page.
          sendJson(res, 200, {
            configured: metadata.configured(),
            results: [],
            message: error instanceof Error ? error.message : "The lookup failed.",
          })
        }
        return
      }

      // Backend-only shadow comparison for evaluating Wikidata against an already-known TMDb
      // match. It is not called by the web app and never asks TMDb to match or fetch anything.
      if (itemId === "shadow" && parts[3] === "wikidata" && parts[4] && method === "GET") {
        const entry = library.entries.get(parts[4])
        if (!entry) {
          notFound(res)
          return
        }
        const metaItem = {
          Id: entry.item.Id,
          Name: entry.item.Name,
          Type: entry.item.Type,
          ProductionYear: entry.item.ProductionYear,
          PremiereDate: entry.item.PremiereDate,
        }
        try {
          sendJson(res, 200, await compareShadow(metaItem, metadata, wikidata))
        } catch (error) {
          sendJson(res, 200, {
            provider: wikidata.id,
            configured: wikidata.configured(),
            error: error instanceof Error ? error.message : "The shadow lookup failed.",
          })
        }
        return
      }

      // Backend-only shadow comparison of Wikipedia's prose against the synopsis already shown. It
      // is not called by the web app, writes only under `wikipedia/`, and never asks TMDb to match
      // or fetch anything.
      if (itemId === "shadow" && parts[3] === "wikipedia" && parts[4] && method === "GET") {
        const entry = library.entries.get(parts[4])
        if (!entry) {
          notFound(res)
          return
        }
        const metaItem = {
          Id: entry.item.Id,
          Name: entry.item.Name,
          Type: entry.item.Type,
          ProductionYear: entry.item.ProductionYear,
          PremiereDate: entry.item.PremiereDate,
        }
        try {
          sendJson(res, 200, await compareWikipediaShadow(metaItem, metadata, wikipedia))
        } catch (error) {
          sendJson(res, 200, {
            provider: wikipedia.id,
            configured: wikipedia.configured(),
            error: error instanceof Error ? error.message : "The shadow lookup failed.",
          })
        }
        return
      }

      // Backend-only shadow comparison of TVmaze against the already-stored TMDb match and any
      // cached details. It is not called by the web app, writes only under `tvmaze/`, and never
      // asks TMDb to match or fetch anything.
      if (itemId === "shadow" && parts[3] === "tvmaze" && parts[4] && method === "GET") {
        const entry = library.entries.get(parts[4])
        if (!entry) {
          notFound(res)
          return
        }
        const metaItem = {
          Id: entry.item.Id,
          Name: entry.item.Name,
          Type: entry.item.Type,
          ProductionYear: entry.item.ProductionYear,
          PremiereDate: entry.item.PremiereDate,
        }
        try {
          sendJson(res, 200, await compareTvmazeShadow(metaItem, metadata, tvmaze))
        } catch (error) {
          sendJson(res, 200, {
            provider: tvmaze.id,
            configured: tvmaze.configured(),
            error: error instanceof Error ? error.message : "The shadow lookup failed.",
          })
        }
        return
      }

      const entry = itemId ? library.entries.get(itemId) : undefined
      if (!entry) {
        notFound(res)
        return
      }
      const metaItem = {
        Id: entry.item.Id,
        Name: entry.item.Name,
        Type: entry.item.Type,
        ProductionYear: entry.item.ProductionYear,
      }

      if (parts[3] === "match" && method === "POST") {
        const body = await readJson(req)
        const tmdbId = String(body.tmdbId || "").trim()
        const kind = body.kind === "tv" ? "tv" : "movie"
        if (!tmdbId) {
          sendJson(res, 400, { message: "Choose a title to match." })
          return
        }
        await metadata.setMatch(metaItem, tmdbId, kind, String(body.title || ""), Number(body.year) || undefined)
        sendJson(res, 200, await metadata.forItem(metaItem))
        return
      }

      if (parts[3] === "unmatch" && method === "POST") {
        await metadata.clearMatch(metaItem)
        sendJson(res, 200, await metadata.forItem(metaItem))
        return
      }

      if (parts[3] === "season" && parts[4] && method === "GET") {
        const season = Number(parts[4]) || 1
        const result = await metadata.forItem(metaItem).catch(() => null)
        if (!result?.match || result.match.kind !== "tv") {
          sendJson(res, 200, { episodes: {} })
          return
        }
        try {
          sendJson(res, 200, { episodes: await metadata.seasonEpisodes(result.match, season) })
        } catch {
          sendJson(res, 200, { episodes: {} })
        }
        return
      }

      if (!parts[3] && method === "GET") {
        sendJson(res, 200, await metadata.forItem(metaItem))
        return
      }
    }

    /**
     * Metadata and artwork management: the library-wide overview, one page of titles, and the
     * corrections and choices made against a single title. Every answer here reads the library and
     * the two stores beside it; nothing in this block writes to a media file or to watch history.
     */
    if (parts[0] === "miru" && parts[1] === "manage") {
      try {
        if (!parts[2] && method === "GET") {
          sendJson(res, 200, await libraryMeta.overview())
          return
        }
        if (parts[2] === "items" && method === "GET") {
          sendJson(
            res,
            200,
            await libraryMeta.list({
              filter: q("filter"),
              q: q("q"),
              skip: Number(q("skip")),
              limit: Number(q("limit")),
            }),
          )
          return
        }
        if (parts[2] === "job") {
          if (method === "GET") {
            sendJson(res, 200, { configured: metadata.configured(), job: libraryMeta.job() })
            return
          }
          if (method === "POST" && parts[3]) {
            sendJson(res, 200, { job: await libraryMeta.control(parts[3]) })
            return
          }
          if (method === "POST") {
            const body = await readJson(req)
            sendJson(res, 200, {
              job: await libraryMeta.startJob({
                mode: body.mode ? String(body.mode) : undefined,
                scope: body.scope ? String(body.scope) : undefined,
                ids: Array.isArray(body.ids) ? body.ids.map(String) : undefined,
              }),
            })
            return
          }
        }
        if (parts[2] === "item" && parts[3]) {
          const entry = library.entries.get(parts[3])
          if (!entry) {
            notFound(res)
            return
          }
          const action = parts[4] || ""
          if (!action && method === "GET") {
            sendJson(res, 200, await libraryMeta.statusOf(entry))
            return
          }
          if (action === "images" && method === "GET") {
            sendJson(res, 200, await libraryMeta.imagesFor(entry))
            return
          }
          if (action === "artwork" && method === "POST") {
            const body = await readJson(req)
            const kind = body.kind === "backdrop" ? "backdrop" : "poster"
            sendJson(res, 200, await libraryMeta.chooseArtwork(entry, kind, body.path ? String(body.path) : null))
            return
          }
          if (action === "edit" && method === "GET") {
            sendJson(res, 200, await libraryMeta.editView(entry))
            return
          }
          if (action === "edit" && method === "POST") {
            const body = await readJson(req)
            const fields = (body && typeof body.fields === "object" && body.fields ? body.fields : body) as
              | Record<string, unknown>
              | undefined
            sendJson(res, 200, await libraryMeta.saveEdit(entry, fields || {}))
            return
          }
          if (action === "reset" && method === "POST") {
            const body = await readJson(req)
            sendJson(res, 200, await libraryMeta.resetEdit(entry, body.field ? String(body.field) : undefined))
            return
          }
          if (action === "refresh" && method === "POST") {
            const result = await libraryMeta.refreshOne(entry)
            sendJson(res, 200, { ok: true, status: result.status })
            return
          }
        }
        sendJson(res, 404, { message: "Unknown metadata request." })
      } catch (error) {
        sendJson(res, 400, { message: error instanceof Error ? error.message : "The metadata request failed." })
      }
      return
    }

    if (parts[0] === "Users" && parts[2] === "Views") {
      sendJson(res, 200, { Items: library.libraries.map(view), TotalRecordCount: library.libraries.length })
      return
    }

    if (parts[0] === "Users" && parts[2] === "Items") {
      if (parts[3] === "Resume") {
        const pool = playableEntries().filter((entry) => {
          const data = userDataOf(entry)
          return Boolean(data.PlaybackPositionTicks) && !data.Played
        })
        pool.sort((a, b) => Date.parse(userDataOf(b).LastPlayedDate || "") - Date.parse(userDataOf(a).LastPlayedDate || ""))
        const limit = Number(q("Limit")) || 20
        sendJson(res, 200, { Items: pool.slice(0, limit).map(view), TotalRecordCount: pool.length })
        return
      }
      if (parts[3] === "Latest") {
        const parentId = q("ParentId")
        const shows = parentId === SHOW_LIBRARY_ID
        const pool = playableEntries()
          .filter((entry) => (shows ? entry.item.Type === "Episode" : entry.item.Type === "Movie"))
          .filter((entry) => (parentId ? entry.ancestors.includes(parentId) || entry.item.ParentId === parentId : true))
          .sort((a, b) => Date.parse(b.item.DateCreated || "") - Date.parse(a.item.DateCreated || ""))
        const limit = Number(q("Limit")) || 20
        sendJson(res, 200, pool.slice(0, limit).map(view))
        return
      }
      const itemId = parts[3]
      if (!itemId) {
        sendJson(res, 200, queryItems(url))
        return
      }
      const entry = library.entries.get(itemId)
      if (!entry) {
        notFound(res)
        return
      }
      if (parts[4] === "SpecialFeatures" || parts[4] === "Intros" || parts[4] === "LocalTrailers") {
        sendJson(res, 200, { Items: [], TotalRecordCount: 0 })
        return
      }
      sendJson(res, 200, view(entry))
      return
    }

    if (parts[0] === "Users" && (parts[2] === "PlayedItems" || parts[2] === "FavoriteItems")) {
      const itemId = parts[3]
      const entry = itemId ? library.entries.get(itemId) : undefined
      if (!entry) {
        notFound(res)
        return
      }
      const targets = [entry, ...playableEntries().filter((candidate) => candidate.ancestors.includes(entry.item.Id))]
      for (const target of targets) {
        const data = { ...store.get(userId, target.item.Id) }
        if (parts[2] === "PlayedItems") {
          data.Played = method === "POST"
          data.PlaybackPositionTicks = 0
          if (method === "POST") data.PlayCount = (data.PlayCount || 0) + 1
        } else {
          data.IsFavorite = method === "POST"
        }
        store.set(userId, target.item.Id, data)
      }
      sendEmpty(res, 204)
      return
    }

    if (parts[0] === "Shows" && parts[1] === "NextUp") {
      const seriesId = q("seriesId") || q("SeriesId")
      const pool = playableEntries().filter(
        (entry) => entry.item.Type === "Series" && (!seriesId || entry.item.Id === seriesId),
      )
      const next: MediaItem[] = []
      for (const series of pool) {
        const episodes = episodesOf(series.item.Id)
        if (episodes.length === 0) continue
        let lastPlayed = -1
        episodes.forEach((episode, index) => {
          if (userDataOf(episode).Played) lastPlayed = index
        })
        const following = episodes[lastPlayed + 1]
        if (!following || userDataOf(following).Played) continue
        next.push(view(following))
        if (next.length >= (Number(q("Limit")) || 20)) break
      }
      sendJson(res, 200, { Items: next, TotalRecordCount: next.length })
      return
    }

    if (parts[0] === "Shows" && parts[1] && parts[2] === "Seasons") {
      const seasons = playableEntries()
        .filter((entry) => entry.item.Type === "Season" && entry.item.SeriesId === parts[1])
        .sort((a, b) => (a.item.IndexNumber || 0) - (b.item.IndexNumber || 0))
      sendJson(res, 200, { Items: seasons.map(view), TotalRecordCount: seasons.length })
      return
    }

    if (parts[0] === "Shows" && parts[1] && parts[2] === "Episodes") {
      const seasonId = q("seasonId") || q("SeasonId")
      const episodes = episodesOf(parts[1]).filter((entry) => !seasonId || entry.item.SeasonId === seasonId)
      sendJson(res, 200, { Items: episodes.map(view), TotalRecordCount: episodes.length })
      return
    }

    if (parts[0] === "Items" && parts[1]) {
      const entry = library.entries.get(parts[1])
      if (!entry) {
        notFound(res)
        return
      }
      if (parts[2] === "Similar") {
        const pool = playableEntries().filter(
          (candidate) => candidate.item.Id !== entry.item.Id && candidate.item.Type === entry.item.Type,
        )
        const limit = Number(q("Limit")) || 16
        sendJson(res, 200, { Items: pool.slice(0, limit).map(view), TotalRecordCount: pool.length })
        return
      }
      // The reverse collection index is a newer server feature; this one answers that it cannot be
      // asked rather than inventing an empty answer.
      if (parts[2] === "Collections") {
        notFound(res)
        return
      }
      if (parts[2] === "ThemeSongs") {
        sendJson(res, 200, { Items: [], TotalRecordCount: 0 })
        return
      }
      if (parts[2] === "Images" && parts[3]) {
        await sendImage(req, res, entry, url, parts[3])
        return
      }
      if (parts[2] === "PlaybackInfo" && method === "POST") {
        const body = await readJson(req)
        const source = entry.item.MediaSources?.[0]
        if (!source) {
          sendJson(res, 404, { Message: "No media source for this item." })
          return
        }
        const playSessionId = randomBytes(16).toString("hex")
        const startTicks = Math.max(0, Number(body.StartTimeTicks) || 0)
        const params = new URLSearchParams({
          MediaSourceId: source.Id,
          PlaySessionId: playSessionId,
          StartTimeTicks: String(startTicks),
          DeviceId: String(body.DeviceId || ""),
          VideoCodec: "h264",
          AudioCodec: "aac",
          SegmentContainer: "ts",
        })
        const audioIndex = Number(body.AudioStreamIndex)
        if (Number.isFinite(audioIndex) && audioIndex >= 0) params.set("AudioStreamIndex", String(audioIndex))
        const subtitleIndex = Number(body.SubtitleStreamIndex)
        if (Number.isFinite(subtitleIndex) && subtitleIndex >= 0) {
          params.set("SubtitleStreamIndex", String(subtitleIndex))
          params.set("SubtitleMethod", "Encode")
        }
        const transcodingUrl = `/Videos/${entry.item.Id}/master.m3u8?${params.toString()}`
        sendJson(res, 200, {
          PlaySessionId: playSessionId,
          MediaSources: [{ ...source, TranscodingUrl: transcodingUrl }],
        })
        return
      }
      sendJson(res, 200, view(entry))
      return
    }

    if (parts[0] === "Genres" || parts[0] === "Persons" || parts[0] === "LiveTv") {
      sendJson(res, 200, { Items: [], TotalRecordCount: 0 })
      return
    }

    if (parts[0] === "MediaSegments") {
      sendJson(res, 200, { Items: [] })
      return
    }

    if (parts[0] === "Sessions" && parts[1] === "Playing") {
      const body = await readJson(req)
      const itemId = String(body.ItemId || "")
      const entry = library.entries.get(itemId)
      if (entry) {
        const position = Math.max(0, Number(body.PositionTicks) || 0)
        const runtime = entry.durationTicks
        const data = { ...store.get(userId, itemId) }
        data.PlaybackPositionTicks = position
        data.LastPlayedDate = new Date().toISOString()
        if (runtime > 0 && position >= runtime * 0.9) {
          if (!data.Played) data.PlayCount = (data.PlayCount || 0) + 1
          data.Played = true
          data.PlaybackPositionTicks = 0
        }
        store.set(userId, itemId, data)
      }
      sendEmpty(res, 204)
      return
    }

    if (url.pathname === "/Videos/ActiveEncodings" && method === "DELETE") {
      const playSessionId = q("playSessionId")
      for (const key of sessions.get(playSessionId) || []) {
        const encoding = encodings.get(key)
        if (!encoding) continue
        if (encoding.child && !encoding.exited) encoding.child.kill()
        discard(encoding.dir)
        encodings.delete(key)
      }
      sessions.delete(playSessionId)
      sendEmpty(res, 204)
      return
    }

    if (parts[0] === "LiveStreams" && parts[2] === "Close") {
      sendEmpty(res, 204)
      return
    }

    if ((parts[0] === "Videos" || parts[0] === "Audio") && parts[1]) {
      const entry = library.entries.get(parts[1])
      if (!entry) {
        notFound(res)
        return
      }
      if (parts[2] === "master.m3u8") {
        const encoding = await ensureEncoding(entry, url).catch((error: Error) => {
          sendText(res, 500, error.message)
          return null
        })
        if (!encoding) return
        const playSessionId = q("PlaySessionId")
        if (playSessionId) {
          const keys = sessions.get(playSessionId) || new Set<string>()
          keys.add(encoding.key)
          sessions.set(playSessionId, keys)
        }
        encoding.lastUsed = Date.now()
        const text = await fs.readFile(encoding.playlist, "utf8").catch(() => "")
        if (!text) {
          sendText(res, 500, encoding.stderr || "The stream did not start.")
          return
        }
        const body = rewritePlaylist(text, encoding.key, q("api_key"))
        sendText(res, 200, body, "application/vnd.apple.mpegurl")
        return
      }
      if (parts[2] === "hls" && parts[3] && parts[4]) {
        if (!/^seg\d+\.ts$/.test(parts[4])) {
          notFound(res)
          return
        }
        const encoding = encodings.get(parts[3])
        if (encoding) encoding.lastUsed = Date.now()
        await serveFile(req, res, path.join(cacheDir, "hls", parts[3], parts[4]), "video/mp2t")
        return
      }
      if (parts[2] === "Trickplay") {
        notFound(res)
        return
      }
      const file = entry.file
      if (!file) {
        notFound(res)
        return
      }
      if (parts[3] === "Subtitles") {
        const target = await subtitleFile(entry, Number(parts[4]))
        if (!target) {
          notFound(res)
          return
        }
        await serveFile(req, res, target, "text/vtt; charset=utf-8")
        return
      }
      if (parts[2].startsWith("stream")) {
        await serveFile(req, res, file, CONTAINER_MIME[entry.item.Container || ""] || "application/octet-stream")
        return
      }
    }

    notFound(res)
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "The server could not answer."
      log(`Miru server: ${message}`)
      if (!res.headersSent) sendText(res, 500, message)
      else res.end()
    })
  })

  // Windows lets a second process bind 127.0.0.1:8096 while another server holds 0.0.0.0:8096, and
  // the newcomer is then invisible to the network while shadowing the address locally. Asking for
  // the port exclusively turns that into an ordinary "port is taken" and the caller picks another.
  if (options.port) await portIsFree(Number(options.port), options.host ?? "127.0.0.1")
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen({ port: options.port ?? 0, host: options.host ?? "127.0.0.1", exclusive: true }, () => resolve())
  })
  const address = server.address() as AddressInfo
  boundPort = address.port

  // A broadcast that advertises a loopback address is a broadcast no television can use, so the
  // discovery responder only runs when the server was started for the network.
  const loopback = !options.host || options.host === "127.0.0.1" || options.host === "localhost" || options.host === "::1"
  const discovery =
    options.discovery && !loopback ? startDiscovery(serverId, serverName, address.port, options.host) : null

  const close = async () => {
    clearInterval(idle)
    for (const encoding of encodings.values()) {
      if (encoding.child && !encoding.exited) encoding.child.kill()
    }
    try {
      discovery?.close()
    } catch {
      // The discovery socket was never bound.
    }
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await store.flush()
  }

  return {
    server,
    port: address.port,
    serverId,
    apply,
    rescan: () => scanJob.rescan(),
    startScan,
    cancelScan: () => scanJob.cancel(),
    scanState: () => scanJob.state(),
    stats,
    close,
  }
}

/**
 * Answers the broadcast a Jellyfin client sends when it looks for a server on the network, so the
 * television app finds this machine without an address being typed in.
 */
function startDiscovery(serverId: string, serverName: string, port: number, host: string | undefined) {
  try {
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true })
    socket.on("message", (message, from) => {
      if (!message.toString("utf8").includes("Who is JellyfinServer")) return
      const address = !host || host === "0.0.0.0" || host === "::" ? firstAddress() : host
      const reply = Buffer.from(
        JSON.stringify({
          Address: `http://${address}:${port}`,
          Id: serverId,
          Name: serverName,
          // Says that a reply on the discovery port is Miru's, not another product's that is
          // running on the same computer.
          ProductName: "Miru Server",
          EndpointAddress: `http://${address}:${port}`,
        }),
      )
      socket.send(reply, from.port, from.address, () => {})
    })
    socket.on("error", () => {
      try {
        socket.close()
      } catch {
        // Nothing was bound to close.
      }
    })
    socket.bind(7359)
    return socket
  } catch {
    return null
  }
}

function portIsFree(port: number, host: string) {
  return new Promise<void>((resolve, reject) => {
    const probe = net.createServer()
    probe.once("error", reject)
    probe.listen({ port, host, exclusive: true }, () => probe.close(() => resolve()))
  })
}

export function defaultLibraryPaths() {
  const raw = (process.env.MIRU_LIBRARY || "").split(/[;,]/).map((value) => value.trim()).filter(Boolean)
  return raw.length > 0 ? raw : [path.join(process.cwd(), "media")]
}

export async function startFromEnvironment() {
  const port = Number(process.env.MIRU_PORT) || 8096
  const host = process.env.MIRU_HOST || "127.0.0.1"
  const roots = defaultLibraryPaths()
  console.log(`Miru server: reading ${roots.join(", ")}`)
  const started = await createMediaServer({
    roots,
    host,
    port,
    discovery: process.env.MIRU_DISCOVERY !== "0",
    log: (message) => console.log(message),
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
      console.error(
        `Port ${port} is already in use. Stop whatever is on it, or start with MIRU_PORT=8099 and enter that address in the app.`,
      )
    } else {
      console.error(error.message)
    }
    process.exit(1)
  })

  const shown = host === "0.0.0.0" || host === "::" ? firstAddress() : host
  const info = await fetch(`http://127.0.0.1:${started.port}/System/Info/Public`)
    .then((response) => response.json() as Promise<{ ServerName?: string }>)
    .catch(() => ({ ServerName: undefined }))
  console.log(`${info.ServerName || "Miru Server"} is serving at http://${shown}:${started.port}`)
  console.log(`Library: ${roots.join(", ")}   (rescan: POST /Library/Refresh)`)
  if (host !== "0.0.0.0" && host !== "::") {
    console.log("For a television on the network, start with MIRU_HOST=0.0.0.0")
  }

  const stop = () => {
    void started.close().then(() => process.exit(0))
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
}

