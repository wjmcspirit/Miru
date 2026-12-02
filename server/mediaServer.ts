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
import { COLLECTIONS_LIBRARY_ID, createCollections, type CollectionIndex } from "./collections"
import { createWorth, selectWorth, WORTH_LIMIT, WORTH_MIN_ROW, type WorthFilm } from "./worth"
import { selectSimilar, SIMILAR_LIMIT } from "./similar"
import { createScanJob, type ScanState } from "./scanJob"
import { hashPassword, isLoopbackHost, serverAddresses, type MiruConfig } from "./config"
import { discoverServers } from "./discover"

/**
 * Miru's own media server: the library on this machine, answered in the shapes the client
 * already speaks. There is no Jellyfin behind this and no database to install - the video files
 * are the library, ffmpeg is the transcoder, and one JSON file remembers where a viewer stopped.
 */

const VERSION = "10.10.7"
/**
 * How many of one show's episodes a search page may hold.
 *
 * A query like "the" matches a series name and therefore every episode of it; without a cap the
 * page becomes that one show's episode list and the films and shows the viewer asked to search
 * never appear.
 */
const SEARCH_EPISODES_PER_SHOW = 4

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
  /** The address the socket actually bound, which is not always the one it was asked for. */
  host: string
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
   * The film collections the library already holds the makings of.
   *
   * A matched film's provider answer is on disk beside its match, and that answer names the
   * collection the film belongs to; the films are grouped by it, and a collection is shown only
   * once two of its films are in the library. Nothing is fetched for this: the answer is the copy
   * the metadata manager wrote, and the collections are built again when those answers change
   * (see `collectionIndex`). The art a collection is drawn with is a member's, borrowed.
   */
  const collections = createCollections({
    cacheDir,
    entries: () => library.entries,
    illustrated: (entry) => {
      const shown = libraryMeta.apply(entry.item)
      return { poster: Boolean(shown.ImageTags?.Primary), backdrop: Boolean(shown.BackdropImageTags?.length) }
    },
  })

  /**
   * The collections as they stand. Rebuilt when the matches or the library changed, and never in
   * the middle of the metadata job, which rewrites the answers this reads: a job that is working
   * is remembered here, and the first question after it finishes rebuilds once rather than
   * rebuilding under every page it refreshes.
   */
  /**
   * The films a shelf can be drawn from: the provider's score and genres for every matched film the
   * library holds, read from the answers already on disk (see `worth.ts`). Built in the background
   * after a scan, so Home's first shelf does not pay for reading a thousand cached answers, and
   * rebuilt when a match or a refresh changes what those answers say.
   */
  const worth = createWorth({ cacheDir, entries: () => library.entries })

  /** The shelf index as it stands, rebuilt when the metadata job has finished rewriting answers. */
  let worthJobRan = false
  async function worthFilms(): Promise<WorthFilm[]> {
    try {
      const job = libraryMeta.job()
      const working = Boolean(job) && (job?.status === "running" || job?.status === "paused")
      if (working) worthJobRan = true
      else if (worthJobRan) {
        worthJobRan = false
        worth.invalidate()
      }
    } catch {
      // A manager that has not finished loading is not a reason to lose what was built.
    }
    return worth.index()
  }

  let collectionJobRan = false
  async function collectionIndex(): Promise<CollectionIndex> {
    try {
      const job = libraryMeta.job()
      const working = Boolean(job) && (job?.status === "running" || job?.status === "paused")
      if (working) collectionJobRan = true
      else if (collectionJobRan) {
        collectionJobRan = false
        collections.invalidate()
      }
    } catch {
      // A manager that has not finished loading is not a reason to lose what was built.
    }
    const index = await collections.index()
    warmCollections(index)
    return index
  }

  /**
   * The prose about a collection, asked for in the background.
   *
   * A film's answer names the collection it belongs to and says nothing about it: TMDb keeps the
   * synopsis on the collection's own record, which this server had never asked for. When the
   * collections are read - the Collections library, a search, or a collection being opened - each
   * one is put to the client here, one at a time through the provider's own gate. The client
   * answers from the record on disk while it is fresh and asks the provider only when it is
   * missing or a month old, so a library that already holds the records costs a read each.
   *
   * Nothing waits on this. A page is drawn from the records that exist, so a collection whose
   * record has not arrived yet is drawn without prose and reads with it next time; a library whose
   * films were matched before any of this existed therefore fills in as it is browsed, without a
   * re-scan. Once an answer that changes the page does arrive the index is forgotten, so the next
   * build sees it. Nothing is asked for when the provider is not configured.
   */
  let collectionRecordsWorking = false
  function warmCollections(index: CollectionIndex) {
    const ask = metadata.collection
    if (!ask || collectionRecordsWorking || !metadata.configured()) return
    const wanted = index.collections
    if (wanted.length === 0) return
    collectionRecordsWorking = true
    void (async () => {
      let arrived = false
      try {
        for (const entry of wanted) {
          const record = await ask(entry.tmdbId).catch(() => null)
          // A fresh record answers exactly what the index already drew, so only a record that says
          // something else - one that has just arrived, one the provider has since rewritten, one
          // whose record was gone from disk - is worth building the collections again for.
          if (record && record.overview !== entry.overview) arrived = true
        }
      } finally {
        collectionRecordsWorking = false
        // A record that arrived changes what the next build draws: prose, or nothing at all.
        if (arrived) collections.invalidate()
      }
    })()
  }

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
    // A show or a season is watched when the episodes it holds are: Jellyfin keeps the watched
    // state on the episode, one record each, so a folder has no record of its own until it is
    // toggled by hand. Reading it from the episodes is what keeps a page that counts `5 of 5
    // watched` from also offering `Mark show watched`, and what lets the library's Watched and
    // Unwatched filters answer for a show at all. Nothing is stored: the answer follows the
    // episodes, which are the only thing the viewer actually watched.
    const episodes = episodesUnder(entry)
    if (episodes) data.Played = episodes.filter((episode) => store.get(userId, episode.item.Id).Played === true).length === episodes.length
    return data
  }

  // Every item the server hands out carries the viewer's own edits and chosen artwork: the details
  // page, the rows and the metadata manager all read one answer, and no refresh can undo either.
  //
  // An episode is also named by the show's own provider metadata. A row of episodes is drawn from
  // what is already stored, and asks about the shows it does not have yet in the background - a
  // list must not wait on a lookup per show. A page about one episode, which is what the player
  // opens, waits for the answer instead.
  const view = (entry: LibraryEntry): MediaItem => {
    if (entry.item.Type === "Episode" && entry.item.SeriesId) libraryMeta.warmSeries(entry.item.SeriesId)
    // A show's own page and a season's are where the season posters are read, so opening either one
    // is where the seasons still missing a picture are fetched - for the next time the row is drawn.
    if (entry.item.Type === "Series") libraryMeta.warmSeasons(entry.item.Id)
    else if (entry.item.Type === "Season" && entry.item.SeriesId) libraryMeta.warmSeasons(entry.item.SeriesId)
    return { ...libraryMeta.apply(entry.item), UserData: userDataOf(entry) }
  }

  const playableEntries = () => [...library.entries.values()].filter((entry) => entry.item.Type !== "CollectionFolder")

  /**
   * The episodes a folder holds, for the watched state `userDataOf` reads off them.
   *
   * Only a show and a season are folders of episodes: everything else answers null at once, which
   * is what keeps a library-wide query from walking the episodes once per film in it. An episode
   * is filed under its own `SeriesId` and `SeasonId`, so a show and one of its seasons each count
   * exactly their own episodes - never another season's, and never one the server placed elsewhere.
   * A folder with no episodes answers null too: it has no episodes to be watched or unwatched, and
   * whatever was stored for it stands.
   */
  function episodesUnder(entry: LibraryEntry): LibraryEntry[] | null {
    const kind = entry.item.Type
    if (kind !== "Series" && kind !== "Season") return null
    const episodes = playableEntries().filter((candidate) =>
      candidate.item.Type === "Episode" &&
      (kind === "Series" ? candidate.item.SeriesId === entry.item.Id : candidate.item.SeasonId === entry.item.Id),
    )
    return episodes.length > 0 ? episodes : null
  }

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
      // The provider's stored answers become the overlay every page reads: a scan is where the
      // library is rebuilt, so it is where the overlay is rebuilt with it.
      void libraryMeta.warmFacts()
      // A film added or removed changes the collections: the next page builds them again.
      collections.invalidate()
      // And it changes what a shelf could be drawn from. The index is read again on the next
      // question, and warmed now so a Home screen opened straight after a scan does not wait for
      // a thousand cached answers to be parsed.
      worth.invalidate()
      worth.warm()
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
      case "premieredate": {
        // A release date is a day when the server has one and the year is all there is otherwise.
        // Both are put on one scale, so a library of years sorts as a library and a title with no
        // date at all is not mistaken for the beginning of time.
        const dated = Date.parse(item.PremiereDate || "")
        if (Number.isFinite(dated)) return dated
        return item.ProductionYear ? Date.UTC(item.ProductionYear, 0, 1) : 0
      }
      case "productionyear":
        return item.ProductionYear || 0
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
      // When the viewer last played this item, in milliseconds - the `LastPlayedDate` the player's
      // own progress reports write, so nothing is invented to answer it. A row asked for by
      // `DatePlayed` is therefore in the order the viewer watched, which is what Home's Next up
      // row means by recent activity; a title with no record at all has no date and answers 0.
      case "dateplayed": {
        const played = Date.parse(store.get(userId, item.Id).LastPlayedDate || "")
        return Number.isFinite(played) ? played : 0
      }
      default:
        return item.Name.toLowerCase()
    }
  }

  /**
   * One page of search results, shared between the kinds of thing the library holds.
   *
   * Each kind may take a third of the page, and one show may contribute a handful of its episodes,
   * so a series with two hundred episodes cannot answer for all of television. Whatever a kind
   * leaves unused goes to the others in the order the server already sorted them, so a query with
   * no films still fills the page with shows and episodes.
   */
  function searchPage(pool: LibraryEntry[], limit: number) {
    const share = Math.max(1, Math.ceil(limit / 3))
    const perKind = new Map<string, number>()
    const perShow = new Map<string, number>()
    const chosen: LibraryEntry[] = []
    const spare: LibraryEntry[] = []
    for (const entry of pool) {
      const kind = entry.item.Type || ""
      if ((perKind.get(kind) || 0) >= share) {
        spare.push(entry)
        continue
      }
      if (kind === "Episode") {
        const show = entry.item.SeriesId || entry.item.SeriesName || ""
        const used = perShow.get(show) || 0
        if (used >= SEARCH_EPISODES_PER_SHOW) {
          spare.push(entry)
          continue
        }
        perShow.set(show, used + 1)
      }
      perKind.set(kind, (perKind.get(kind) || 0) + 1)
      chosen.push(entry)
    }
    if (chosen.length >= limit) return chosen.slice(0, limit)
    return [...chosen, ...spare.slice(0, limit - chosen.length)]
  }

  async function queryItems(url: URL) {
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

    // The collections are only read when the question is about them: a film library's rows ask
    // for their own folder or for nothing of this at all, and must not pay for the index. A
    // parent the scan does not know is a collection being opened, so that asks for it too.
    const index =
      parentId === COLLECTIONS_LIBRARY_ID || types.has("BoxSet") || (Boolean(search) && !parentId) || (parentId !== "" && !library.entries.has(parentId))
        ? await collectionIndex()
        : null
    const collection = index && parentId ? index.byId.get(parentId) || null : null
    if (collection) {
      // A collection's order is the collection's own: the films it holds, oldest first, which is
      // the order a franchise is watched in. The client asks with its own sort fields; they are
      // not this list's order, so they are not applied to it.
      const start = Math.max(0, Number(q("StartIndex")) || 0)
      const limit = Number(q("Limit")) > 0 ? Number(q("Limit")) : 0
      const page = collection.members.slice(start, limit ? start + limit : undefined)
      return { Items: page.map(view), TotalRecordCount: collection.members.length }
    }

    let pool = playableEntries()
    if (parentId === COLLECTIONS_LIBRARY_ID && index) {
      // The Collections library holds the collections and nothing else: a film is in the library
      // that scanned it, never drawn as a child of this folder.
      pool = index.collections.map((entry) => entry.entry)
    } else if (parentId) {
      pool = pool.filter((entry) =>
        recursive ? entry.ancestors.includes(parentId) : entry.item.ParentId === parentId,
      )
    }
    // A search of everything, and the categories that ask for collections by type, are the only
    // other places a collection is offered: a library grid asks for its own kind and never for
    // these, so no film list grows one of them.
    if (index && parentId !== COLLECTIONS_LIBRARY_ID && (types.has("BoxSet") || (Boolean(search) && !parentId))) {
      pool = [...pool, ...index.collections.map((entry) => entry.entry)]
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
    // What a viewer searches for is the name they were shown, so every match is made against the
    // item as the app draws it: the provider's episode title rather than the release file name the
    // row no longer says, and a show's official title rather than the folder it was read from.
    if (search) {
      pool = pool.filter((entry) => {
        const shown = libraryMeta.apply(entry.item)
        return shown.Name.toLowerCase().includes(search) || (shown.SeriesName || "").toLowerCase().includes(search)
      })
    }
    if (startsWith) {
      pool = pool.filter((entry) => {
        const shown = libraryMeta.apply(entry.item)
        return shown.Name.toLowerCase().startsWith(startsWith) || (shown.SeriesName || "").toLowerCase().startsWith(startsWith)
      })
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
      // A list sorted by name is read by the names on screen, so it is sorted under those names: a
      // show the provider titled, or an episode it named, must not sit wherever its folder or file
      // name used to be - that is how a retitled series came to sit between two neighbours it does
      // not belong between. A search is the same question asked of every kind at once. No other
      // sort is reshaped: a date or a year is the library's own either way.
      const byName = search || sortFields.some((field) => field === "sortname" || field === "name")
      const rows = pool.map((entry) => ({ entry, item: byName ? libraryMeta.apply(entry.item) : entry.item }))
      // A year, a release date or a watched date the server did not give is not a value, so a
      // title without one stands after everything dated - in either direction - instead of leading
      // the oldest list as if it were from year zero, or the most recently watched list as if it
      // had just been played. Nothing is invented to fill the gap.
      const dated = sortFields.some(
        (field) => field === "productionyear" || field === "premieredate" || field === "dateplayed",
      )
      rows.sort((a, b) => {
        for (const field of sortFields) {
          const left = sortValue(a.item, field)
          const right = sortValue(b.item, field)
          let result = 0
          if (typeof left === "number" && typeof right === "number") {
            // A title with no year and no date has nothing to compare, so it stands after
            // everything that has one whichever way the list runs. The direction is not applied
            // to that pair: "oldest first" is not a claim about a title with no year at all.
            if (dated && !left !== !right) return left ? -1 : 1
            result = left - right
          } else result = String(left).localeCompare(String(right), undefined, { sensitivity: "base" })
          if (result !== 0) return descending ? -result : result
        }
        return 0
      })
      pool = rows.map((row) => row.entry)
    }

    const total = pool.length
    const start = Math.max(0, Number(q("StartIndex")) || 0)
    const limit = Number(q("Limit")) > 0 ? Number(q("Limit")) : 0
    // A search is one query across films, shows and episodes at once, and this library holds
    // thousands of episodes: one alphabetical cut spends the whole page on whichever kind sorts
    // first, which is how a search for a common word came back with no shows at all. A search's
    // first page is shared out instead; every other listing is cut exactly where it was asked to.
    const page = search && limit > 0 && start === 0 ? searchPage(pool, limit) : pool.slice(start, limit ? start + limit : undefined)
    const items = page.map(view)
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
    // A title's logo is its wordmark, and it only ever comes from the provider: a frame of the film
    // is not a logo, so there is nothing here to fall back to.
    if (type.toLowerCase() === "logo") {
      const logo = libraryMeta.chosenFile(entry.item.Id, "logo")
      if (!logo) {
        notFound(res)
        return
      }
      await serveFile(req, res, logo, IMAGE_MIME[path.extname(logo).toLowerCase()] || "image/png")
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
  let boundHost = ""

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
  async function serveWeb(res: ServerResponse, pathname: string, accept = "") {
    let relative = ""
    try {
      relative = decodeURIComponent(pathname).replace(/^\/+/, "")
    } catch {
      return false
    }
    if (relative.includes("..")) return false
    if (relative && (await sendWebFile(res, path.join(webDir, relative)))) return true
    if (APP_ROUTES.some((route) => route.test(pathname))) return sendWebFile(res, path.join(webDir, "index.html"))
    /* A document that no route names is still a page: the client router draws the app's own
       not-found screen. Without this, a stale link left the browser showing the API's raw
       `{"Message":"Unauthorized."}` body on a white page, with nothing to get back to. */
    if (accept.includes("text/html")) return sendWebFile(res, path.join(webDir, "index.html"))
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
        host: () => boundHost || options.host || "127.0.0.1",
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

    if ((method === "GET" || method === "HEAD") && (await serveWeb(res, url.pathname, req.headers.accept || ""))) return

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
    /*
     * A person's page: what the provider knows about them, and what of their work this library
     * actually holds.
     *
     * The two halves are answered together but never blended. `person` is the career the provider
     * files - a biography, the dates, the portrait and every credit it lists - and `library` is
     * only the entries whose remembered match is one of those credits, by the provider's own id
     * and kind. A title that merely shares a name is never offered as something the viewer owns,
     * and nothing here decides what is playable beyond the library's own items.
     */
    if (parts[0] === "miru" && parts[1] === "person" && parts[2] && method === "GET") {
      const personId = parts[2]
      const profile =
        metadata.capabilities.people && metadata.person ? await metadata.person(personId).catch(() => null) : null
      if (!profile) {
        sendJson(res, 200, { configured: metadata.configured(), person: null, library: [] })
        return
      }
      const credits = new Map(profile.credits.map((credit) => [`${credit.kind}:${credit.tmdbId}`, credit]))
      const local: { item: MediaItem; role: string; kind: MetaKind; tmdbId: string }[] = []
      for (const entry of library.entries.values()) {
        const kind: MetaKind | null = entry.item.Type === "Movie" ? "movie" : entry.item.Type === "Series" ? "tv" : null
        if (!kind) continue
        const match = await metadata
          .knownMatch({
            Id: entry.item.Id,
            Name: entry.item.Name,
            Type: entry.item.Type,
            ProductionYear: entry.item.ProductionYear,
            PremiereDate: entry.item.PremiereDate,
          })
          .catch(() => null)
        if (!match) continue
        const credit = credits.get(`${match.kind}:${match.tmdbId}`)
        if (!credit) continue
        local.push({ item: view(entry), role: credit.role || "", kind: credit.kind, tmdbId: credit.tmdbId })
      }
      // Newest first, and a title the provider gave no year for sits at the end of the row.
      local.sort((a, b) => (b.item.ProductionYear || 0) - (a.item.ProductionYear || 0))
      sendJson(res, 200, { configured: true, person: profile, library: local })
      return
    }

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

      if (parts[3] === "trailers" && method === "GET") {
        try {
          sendJson(res, 200, (await metadata.trailers?.(metaItem)) || [])
        } catch (error) {
          log(`Trailer lookup failed for ${metaItem.Name || metaItem.Id}: ${error instanceof Error ? error.message : String(error)}`)
          sendJson(res, 200, [])
        }
        return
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
        // Episodes named by the previous match are forgotten, so a correction cannot leave another
        // show's titles under this one.
        await libraryMeta.forgetEpisodes(metaItem.Id).catch(() => {})
        // A new match can put a film in another collection, or take it out of one - and it changes
        // the score and genres a shelf is drawn from.
        collections.invalidate()
        worth.invalidate()
        sendJson(res, 200, await metadata.forItem(metaItem))
        return
      }

      if (parts[3] === "unmatch" && method === "POST") {
        await metadata.clearMatch(metaItem)
        await libraryMeta.forgetEpisodes(metaItem.Id).catch(() => {})
        collections.invalidate()
        worth.invalidate()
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
            // The refreshed answer is the one a collection and a shelf are read from: a new score
            // or a new genre replaces what the last build held.
            collections.invalidate()
            worth.invalidate()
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
      // Collections is a library only while there are collections to list: a library with none
      // offers the two it has, exactly as it did before collections were derived.
      const index = await collectionIndex()
      const libraries = index.library ? [...library.libraries, index.library] : library.libraries
      sendJson(res, 200, { Items: libraries.map(view), TotalRecordCount: libraries.length })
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
      /**
       * The worth watching shelf: the well-rated films and shows this library holds that the screen
       * is not already showing (see `worth.ts`). Only titles the provider scored at 7.5 or better
       * are eligible; an unrated title is never offered.
       *
       * `ExcludeIds` is what the caller already has on screen - Home sends the hero's deck and every
       * row above the shelf - and the films the viewer is part way through are removed here, because
       * a resume belongs to Continue watching rather than to a recommendation. `Seed` makes a check
       * repeatable; without it every Home load gets a fresh shuffle.
       *
       * Only the copies handed back carry the provider's score and genres: the library, its grids
       * and every other query are untouched by this.
       */
      if (parts[3] === "Worth") {
        const asked = Number(q("Limit"))
        const limit = Number.isFinite(asked) && asked > 0 ? Math.min(Math.floor(asked), WORTH_LIMIT) : WORTH_LIMIT
        const exclude = new Set(
          q("ExcludeIds")
            .split(",")
            .map((value) => value.trim())
            .filter(Boolean),
        )
        for (const entry of playableEntries()) {
          if (entry.item.Type !== "Movie") continue
          const data = userDataOf(entry)
          if (data.PlaybackPositionTicks && !data.Played) exclude.add(entry.item.Id)
        }
        const seed = q("Seed") || `${Date.now().toString(36)}:${Math.random().toString(36).slice(2)}`
        const shelf = selectWorth(await worthFilms(), { seed, limit, exclude })
        const items = shelf.picks.map((pick) => ({
          ...view(pick.entry),
          CommunityRating: pick.rating,
          Genres: pick.genres,
        }))
        sendJson(res, 200, {
          Items: items,
          TotalRecordCount: items.length,
          Threshold: shelf.threshold,
          Seed: seed,
        })
        return
      }
      const itemId = parts[3]
      if (!itemId) {
        sendJson(res, 200, await queryItems(url))
        return
      }
      // A collection and the folder that lists them answer to ids the scan never made.
      const entry = library.entries.get(itemId) || (await collectionIndex()).entries.get(itemId)
      if (!entry) {
        notFound(res)
        return
      }
      if (parts[4] === "SpecialFeatures" || parts[4] === "Intros" || parts[4] === "LocalTrailers") {
        sendJson(res, 200, { Items: [], TotalRecordCount: 0 })
        return
      }
      // The page the player opens asks for one episode by id, so its title is ready for the first
      // frame rather than becoming right on a later visit.
      if (entry.item.Type === "Episode" && entry.item.SeriesId) {
        await libraryMeta.enrichSeries(entry.item.SeriesId).catch(() => null)
      }
      sendJson(res, 200, view(entry))
      return
    }

    if (parts[0] === "Users" && (parts[2] === "PlayedItems" || parts[2] === "FavoriteItems")) {
      const itemId = parts[3]
      // A collection can be favourited like the shelf it is: it has a record of its own, and no
      // descendants for a folder's state to be written to.
      const entry = itemId ? library.entries.get(itemId) || (await collectionIndex()).entries.get(itemId) : undefined
      if (!entry) {
        notFound(res)
        return
      }
      // A favorite is a mark on the one thing the viewer pressed, and it is never the folder's
      // state: a show can be hearted while every episode of it stays unhearted, and an episode can
      // be hearted on its own under a show nobody hearted - so the write lands on that item and on
      // nothing beneath it. Watched is the opposite: a folder is watched as a whole, so that write
      // still settles every episode it holds.
      const targets =
        parts[2] === "PlayedItems"
          ? [entry, ...playableEntries().filter((candidate) => candidate.ancestors.includes(entry.item.Id))]
          : [entry]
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
      // A show's next episode is still the one after the last it played, in the show's own order:
      // what is ranked here is the shows. One watched or resumed a minute ago answers before one
      // left a month ago, and a show never started has no date to rank by, so it keeps the
      // library's order behind them. The date is the `LastPlayedDate` the player's own reports
      // write, read off the show's episodes; the ranking is worked out per request and nothing is
      // stored for it.
      const next: { item: MediaItem; active: number; order: number }[] = []
      for (const series of pool) {
        const episodes = episodesOf(series.item.Id)
        if (episodes.length === 0) continue
        const data = episodes.map((episode) => userDataOf(episode))
        let lastPlayed = -1
        let active = 0
        data.forEach((entry, index) => {
          if (entry.Played) lastPlayed = index
          const at = Date.parse(entry.LastPlayedDate || "")
          if (Number.isFinite(at) && at > active) active = at
        })
        const following = episodes[lastPlayed + 1]
        if (!following || data[lastPlayed + 1]?.Played) continue
        next.push({ item: view(following), active, order: next.length })
      }
      next.sort((left, right) => right.active - left.active || left.order - right.order)
      const limit = Number(q("Limit")) || 20
      sendJson(res, 200, { Items: next.slice(0, limit).map((entry) => entry.item), TotalRecordCount: next.length })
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
      // One show's episodes, so the answer can wait for that show's titles: a season page draws
      // them as its rows, and a row that says `S01E03.mkv` is a row that has not been described.
      await libraryMeta.enrichSeries(parts[1]).catch(() => null)
      const seasonId = q("seasonId") || q("SeasonId")
      const episodes = episodesOf(parts[1]).filter((entry) => !seasonId || entry.item.SeasonId === seasonId)
      sendJson(res, 200, { Items: episodes.map(view), TotalRecordCount: episodes.length })
      return
    }

    if (parts[0] === "Items" && parts[1]) {
      const entry = library.entries.get(parts[1]) || (await collectionIndex()).entries.get(parts[1])
      if (!entry) {
        notFound(res)
        return
      }
      /**
       * What else is like this: the titles the provider filed under the same genres, drawn from
       * the answers already on disk (see `worth.ts` and `similar.ts`). The shelf index is asked for
       * rather than the library, so a film is never answered with the alphabetical head of a shelf
       * it happened to be sitting beside - only with titles that share what it is.
       *
       * A title the cache never described, one with no genres, or one of a kind this does not
       * recommend (a collection, a season, an episode) answers with an empty list: a page simply
       * draws no row, where the old answer drew an unrelated one. A title the viewer is part way
       * through is not offered back to them; films they finished or favourited still may be, since
       * those are exactly what "more like this" is made of.
       *
       * The response carries the ordinary item views and nothing else: the score and genres this
       * ranking used stay on the server, as they do for every other query but the shelf.
       */
      if (parts[2] === "Similar") {
        const pool = await worthFilms()
        const source = pool.find((film) => film.id === entry.item.Id)
        const asked = Number(q("Limit"))
        const limit = Number.isFinite(asked) && asked > 0 ? Math.floor(asked) : SIMILAR_LIMIT
        const exclude = new Set<string>()
        for (const film of pool) {
          const data = store.get(userId, film.id)
          if (data.PlaybackPositionTicks && data.Played !== true) exclude.add(film.id)
        }
        const picks = source ? selectSimilar(pool, source, { limit, exclude }) : []
        sendJson(res, 200, { Items: picks.map((pick) => view(pick.entry)), TotalRecordCount: picks.length })
        return
      }
      // The collections this title was found in, read off the index the collection pages are drawn
      // from. A film in none, or one the library never matched, answers with an empty list: the
      // question was asked and answered, so the client has nothing to derive.
      if (parts[2] === "Collections") {
        const index = await collectionIndex()
        const items = (index.byMember.get(entry.item.Id) || []).flatMap((id) => {
          const collection = index.byId.get(id)
          return collection ? [view(collection.entry)] : []
        })
        sendJson(res, 200, { Items: items, TotalRecordCount: items.length })
        return
      }
      if (parts[2] === "ThemeSongs") {
        sendJson(res, 200, { Items: [], TotalRecordCount: 0 })
        return
      }
      if (parts[2] === "Images" && parts[3]) {
        // A collection borrows a member's artwork: no provider image is downloaded for it, and the
        // request is served by the film whose picture the collection is drawn with.
        const art = entry.item.Type === "BoxSet" ? (await collectionIndex()).byId.get(entry.item.Id)?.art || null : null
        await sendImage(req, res, art || entry, url, parts[3])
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
      if (entry.item.Type === "Episode" && entry.item.SeriesId) {
        await libraryMeta.enrichSeries(entry.item.SeriesId).catch(() => null)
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
          log(`Playback transcode failed for ${entry.item.Name || entry.item.Id}: ${error.message}`)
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
  boundHost = address.address

  // A broadcast that advertises a loopback address is a broadcast no television can use, so the
  // discovery responder only runs when the socket really is reachable, and it names the address the
  // socket bound rather than the one the settings asked for: a host configured as 0.0.0.0 that a
  // hosting shell moved to 127.0.0.1 must not be broadcast to the network.
  const discovery =
    options.discovery && !isLoopbackHost(address.address)
      ? startDiscovery(serverId, serverName, address.port, address.address)
      : null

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
    host: address.address,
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
function startDiscovery(serverId: string, serverName: string, port: number, host: string) {
  // The reply is named the same way as the dashboard and the startup log: a wildcard bind answers
  // with the machine's network address, a bind to one interface answers with that one, and a
  // loopback bind has nothing to advertise, which is why the caller never starts this for one.
  const url = serverAddresses(host, port).network[0]
  if (!url) return null
  try {
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true })
    socket.on("message", (message, from) => {
      if (!message.toString("utf8").includes("Who is JellyfinServer")) return
      const reply = Buffer.from(
        JSON.stringify({
          Address: url,
          Id: serverId,
          Name: serverName,
          // Says that a reply on the discovery port is Miru's, not another product's that is
          // running on the same computer.
          ProductName: "Miru Server",
          EndpointAddress: url,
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

  // The address shown is the one the socket bound, so a server limited to loopback by its
  // environment does not print a network address a television cannot reach.
  const { localUrl, network } = serverAddresses(started.host, started.port)
  const info = await fetch(`http://127.0.0.1:${started.port}/System/Info/Public`)
    .then((response) => response.json() as Promise<{ ServerName?: string }>)
    .catch(() => ({ ServerName: undefined }))
  console.log(`${info.ServerName || "Miru Server"} is serving at ${network[0] || localUrl}`)
  console.log(`Library: ${roots.join(", ")}   (rescan: POST /Library/Refresh)`)
  if (network.length === 0) console.log("For a television on the network, start with MIRU_HOST=0.0.0.0")

  const stop = () => {
    void started.close().then(() => process.exit(0))
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
}

