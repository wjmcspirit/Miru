import "./legacyEnv"
import { BUILTIN_FANART_KEY, BUILTIN_TMDB_KEY } from "./builtinKeys"
import { ID_SEEDS, LEGACY_PREFIX } from "../shared/legacyNames"
import { createHash, randomBytes } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import { createReadStream, promises as fs, readdirSync, statSync } from "node:fs"
import http from "node:http"
import type { IncomingMessage, ServerResponse } from "node:http"
import net from "node:net"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import dgram from "node:dgram"
import { Readable } from "node:stream"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import {
  SHOW_LIBRARY_ID,
  TICKS,
  scanLibrary,
  subtitleOrdinal,
  preferredAudioIndex,
  type LibraryEntry,
  type MediaItem,
  type MediaLibrary,
  type UserItemData,
} from "./mediaLibrary"
import { handleAdmin, type AdminBridge, type AdminStats } from "./admin"
import { AutoSkipStore, autoSig, createAutoSkip, type AutoJobEpisode } from "./autoSkip"
import { SkipStore, segmentsFor, type MediaSegment, type SegmentType, type SkipRange } from "./segments"
import { IntroDb } from "./introdb"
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
import { TUVO_PRODUCT_VERSION } from "../shared/productVersion"
import { fetchUpdateManifest, isNewerProductVersion, type UpdateArtifact } from "../shared/updateManifest"
import { createFanartLogos } from "./fanart"
import { downloadSubtitle, movieHash, searchSubtitles, SubtitleError, sidecarName } from "./subtitles"
import { COLLECTIONS_LIBRARY_ID, createCollections, type CollectionIndex } from "./collections"
import { createWorth, selectWorth, WORTH_LIMIT, WORTH_MIN_ROW, type WorthFilm } from "./worth"
import { selectSimilar, SIMILAR_LIMIT } from "./similar"
import { writeNfoUserRating } from "./nfoRatings"
import { createScanJob, type ScanState } from "./scanJob"
import { hashPassword, isLoopbackHost, serverAddresses, type TuvoConfig } from "./config"
import { discoverServers } from "./discover"
import { tunarrChannel, tunarrChannels, tunarrConfigured, tunarrLibrary, tunarrPrograms, type TunarrChannel } from "./tunarr"
import { enrichGuidePrograms } from "./guideMeta"
import {
  allUsers,
  ownerId,
  canViewLibrary,
  canViewRating,
  detectEncoders,
  canWatchLiveTv,
  featureConfig,
  findUser,
  handleFeatures,
  handleInvite,
  liveChannel,
  liveChannels,
  livePrograms,
  liveTvConfigured,
  permissionsFor,
  publicLiveChannel,
  startDvr,
  type DvrRecording,
  verifyUser,
  type FeatureLibrary,
} from "./features"

/**
 * The tray can start Tuvo before a user's updated PATH is visible to background processes.
 * Resolve the common Windows package-manager installs as well as ordinary PATH entries so live
 * transcodes do not silently fail with `spawn ffmpeg ENOENT`.
 */
function resolveFfmpeg(preferred?: string) {
  const explicit = (preferred || process.env.TUVO_FFMPEG || "").trim()
  const candidates: string[] = []
  if (explicit) candidates.push(explicit)
  const executable = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"
  for (const folder of (process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
    candidates.push(path.join(folder, executable))
  }
  const local = process.env.LOCALAPPDATA
  if (process.platform === "win32" && local) {
    const packages = path.join(local, "Microsoft", "WinGet", "Packages")
    try {
      for (const packageName of readdirSync(packages)) {
        if (!/ffmpeg/i.test(packageName)) continue
        const packageDir = path.join(packages, packageName)
        for (const version of readdirSync(packageDir)) {
          candidates.push(path.join(packageDir, version, "bin", executable))
        }
      }
    } catch {
      // FFmpeg is optional until a feature needs to transcode.
    }
  }
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate
    } catch {
      // Try the next known location.
    }
  }
  return explicit || executable
}

/**
 * Tuvo's own media server: the library on this machine, answered in the shapes the client
 * already speaks. There is no Jellyfin behind this and no database to install - the video files
 * are the library, ffmpeg is the transcoder, and one JSON file remembers where a viewer stopped.
 */

const VERSION = "10.10.7"

function publicTunarrChannel(channel: TunarrChannel) {
  const { TunarrLogo, TunarrGuideId: _guideId, TunarrStreamUrl: _streamUrl, ...item } = channel
  return { ...item, ImageTags: TunarrLogo ? { Primary: "tunarr" } : undefined }
}

/** A finished DVR recording, in the shape the item and player pages already read. */
function publicRecording(recording: DvrRecording) {
  return {
    Id: recording.id,
    Name: recording.title,
    Type: "Recording",
    ChannelName: recording.channelName,
    StartDate: recording.start,
    EndDate: recording.end,
    Status: recording.status,
    Path: recording.file,
    UserData: {},
    MediaSources: recording.file
      ? [
          {
            Id: recording.id,
            Path: recording.file,
            Container: "ts",
            SupportsDirectPlay: true,
            SupportsDirectStream: true,
            SupportsTranscoding: true,
            DirectStreamUrl: `/LiveTv/Recordings/${encodeURIComponent(recording.id)}/stream`,
            MediaStreams: [],
          },
        ]
      : [],
  }
}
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

async function readBytes(req: IncomingMessage, limit: number) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new Error("That picture is too large.")
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

function pictureType(bytes: Buffer): string | null {
  if (bytes.length > 12 && bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg"
  if (bytes.length > 12 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png"
  if (bytes.length > 12 && bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP") return "image/webp"
  return null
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

  /** Everything one account owns now belongs to another id: a rename keeps history and sign-ins. */
  moveUser(from: string, to: string) {
    if (from === to) return
    const items = this.data.get(from)
    if (items) {
      this.data.set(to, { ...(this.data.get(to) || {}), ...items })
      this.data.delete(from)
    }
    for (const [token, owner] of this.tokens) if (owner === from) this.tokens.set(token, to)
    this.touch()
  }

  addToken(token: string, userId: string) {
    this.tokens.set(token, userId)
    this.touch()
  }

  get(userId: string, itemId: string): UserItemData {
    return this.data.get(userId)?.[itemId] || {}
  }

  /**
   * The mean of every current account's own score for one title, with how many accounts gave one.
   * A removed account's state stays on disk for a while, so the caller names the roster that still
   * exists; otherwise a deleted profile would keep voting in every average.
   */
  ratingSummary(itemId: string, accounts?: ReadonlySet<string>): { average: number; count: number } | null {
    let total = 0
    let count = 0
    for (const [userId, items] of this.data) {
      if (accounts && !accounts.has(userId)) continue
      const rating = Number(items[itemId]?.Rating)
      if (!Number.isFinite(rating) || rating < 0.5 || rating > 10) continue
      total += rating
      count += 1
    }
    return count > 0 ? { average: Math.round((total / count) * 10) / 10, count } : null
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
  /** Graceful process handoff requested by the local Windows updater. */
  requestShutdown?: () => void
  /** The settings file of an installed server; its values are live, not fixed at start. */
  store?: {
    config: () => TuvoConfig
    save: (config: TuvoConfig) => Promise<void>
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

function isInstalledTrayServer() {
  return (
    process.platform === "win32" &&
    process.env.TUVO_TRAY_SERVER === "1" &&
    path.basename(process.execPath).toLowerCase() === "tuvo server.exe"
  )
}

export async function createMediaServer(options: MediaServerOptions = {}): Promise<MediaServer> {
  const cacheDir = options.cacheDir ?? path.join(process.cwd(), ".tuvo-server")
  let roots = options.roots ?? defaultLibraryPaths()
  const log = options.log ?? ((message: string) => console.log(message))
  const ffmpeg = resolveFfmpeg(options.ffmpeg)
  let userName = options.userName || process.env.TUVO_USER || "TUVO"
  let password = options.password ?? process.env.TUVO_PASSWORD ?? ""
  let serverName = options.serverName || process.env.TUVO_SERVER_NAME || "TUVO SERVER"
  const serverId = process.env.TUVO_SERVER_ID || md5(`${ID_SEEDS.server}${os.hostname()}`)
  let userId = md5(`${ID_SEEDS.user}${userName.toLowerCase()}`)
  const webDir = options.webDir ?? path.join(process.cwd(), "dist")

  // The TMDb key never leaves this process: the browser only ever asks for the answer. It is read
  // from the environment of an installed server, or from the settings file a fresh install writes.
  const fanartKeyFromEnvironment = () => (process.env.TUVO_FANART_KEY || "").trim()
  const tmdbKeyFromEnvironment = () => (process.env.TUVO_TMDB_KEY || process.env.TMDB_API_KEY || "").trim()
  // A newly matched title's missing artwork is downloaded once the match is saved. The artwork
  // store is built below, so this stays empty until it exists on the next line after it.
  let autoArtwork: ((id: string) => void) | null = null
  const metadata = createMetadataProvider({
    cacheDir,
    // Read on every lookup, so a key saved in the dashboard is used without a restart. An
    // environment key wins when it is set: that is how a development checkout supplies one.
    apiKey: () => tmdbKeyFromEnvironment() || (options.store?.config().tmdbApiKey || "").trim() || BUILTIN_TMDB_KEY,
    log,
    onAutoMatch: (item) => autoArtwork?.(item.Id),
  })

  // The shadow providers are keyless and keep their own caches under `wikidata/` and `wikipedia/`.
  // Neither is passed to the pages or the manager; only the diagnostic routes below read them.
  const wikidata = createWikidataProvider({ cacheDir, apiKey: () => "", log })
  const wikipedia = createWikipediaProvider({ cacheDir, apiKey: () => "", log })
  const tvmaze = createTvmazeProvider({ cacheDir, apiKey: () => "", log })

  // What people have changed by hand, and the artwork they chose: read from disk at start, kept in
  // memory beside the library, and never written into the library itself.
  const libraryMeta = createLibraryMeta({
    cacheDir,
    metadata,
    entries: () => library.entries,
    log,
    // A wordmark downloaded from the provider is drawn at the size the app shows it at once, in
    // the background, so the first page that draws it is answered from the copy - unless the file
    // is one the serving path hands over as it is.
    warmArt: (file) => void drawLogoCopy(file),
  })
  // A new automatic match asks the store for the poster, backdrop and wordmark the title is
  // missing. The download runs in the background, so the page that made the match is not waiting
  // on a picture.
  autoArtwork = (id) => void libraryMeta.fillArtwork(id)

  /**
   * The film collections the library already holds the makings of.
   *
   * A matched film's provider answer is on disk beside its match, and that answer names the
   * collection the film belongs to; the films are grouped by it, and a collection is shown only
   * once two of its films are in the library. Nothing is fetched for this: the answer is the copy
   * the metadata manager wrote, and the collections are built again when those answers change
   * (see `collectionIndex`). The art a collection is drawn with is a member's, borrowed.
   */
  const fanartLogos = createFanartLogos({
    cacheDir,
    apiKey: () => fanartKeyFromEnvironment() || (options.store?.config().fanartApiKey || "").trim() || BUILTIN_FANART_KEY,
    log,
  })
  const knownLogos = new Set<string>()
  const collections = createCollections({
    cacheDir,
    hasLogo: (tmdbId) => knownLogos.has(tmdbId),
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
  let logosWorking = false
  /** Collection logos from fanart.tv: remembered from disk first, then fetched in the background. */
  function warmCollectionLogos(index: CollectionIndex) {
    if (logosWorking) return
    logosWorking = true
    void (async () => {
      let arrived = false
      try {
        for (const entry of index.collections) {
          if (!entry.tmdbId) continue
          if (!knownLogos.has(entry.tmdbId) && (await fanartLogos.cached(entry.tmdbId))) {
            knownLogos.add(entry.tmdbId)
            arrived = true
            continue
          }
          if (!fanartLogos.configured() || knownLogos.has(entry.tmdbId)) continue
          if (await fanartLogos.fetchLogo(entry.tmdbId)) {
            knownLogos.add(entry.tmdbId)
            arrived = true
          }
        }
      } finally {
        logosWorking = false
        if (arrived) collections.invalidate()
      }
    })()
  }

  function warmCollections(index: CollectionIndex) {
    warmCollectionLogos(index)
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
  // The token a request arrived with names the account whose watch history, favorites and
  // progress it reads. AsyncLocalStorage keeps that identity with the request across every await
  // in the handler, so two viewers cannot write into each other's records.
  const viewer = new AsyncLocalStorage<string>()
  const viewerId = () => viewer.getStore() || userId

  await fs.mkdir(cacheDir, { recursive: true })
  // Transcodes from a previous run are never playing now, so the cache starts empty.
  await fs.rm(path.join(cacheDir, "hls"), { recursive: true, force: true }).catch(() => {})
  const store = new StateStore(path.join(cacheDir, "state.json"))
  await store.load()
  await libraryMeta.load()
  // The intro and credits points a household set by hand. Chapter answers are read from the files
  // on every scan and need no file of their own; this one holds only what a person typed.
  const skips = new SkipStore(path.join(cacheDir, "segments.json"))
  await skips.load()
  // Where intros and credits are for files that do not name them: asked once per episode, kept.
  const introDb = new IntroDb(path.join(cacheDir, "introdb.json"), { base: process.env.TUVO_INTRODB_URL, log })
  await introDb.load()
  // Intros and credits found by listening to and watching the files, for what nothing else names.
  // Profile pictures: one small file per account, named by the account's id. The tag is the file's
  // modified time, so a new picture is fetched again and an unchanged one comes from the cache.
  const avatarDir = path.join(cacheDir, "avatars")
  const avatarTags = new Map<string, string>()
  await fs.mkdir(avatarDir, { recursive: true })
  for (const name of await fs.readdir(avatarDir).catch(() => [] as string[])) {
    const stat = await fs.stat(path.join(avatarDir, name)).catch(() => null)
    if (stat) avatarTags.set(name.replace(/\.[^.]+$/, ""), String(Math.round(stat.mtimeMs)))
  }
  const avatarFile = async (id: string) => {
    const found = (await fs.readdir(avatarDir).catch(() => [] as string[])).find((name) => name.replace(/\.[^.]+$/, "") === id)
    return found ? path.join(avatarDir, found) : null
  }
  const autoStore = new AutoSkipStore(path.join(cacheDir, "segments-auto.json"))
  await autoStore.load()
  // The skip scan only works while nobody is using the server: any request counts as use, and
  // so does a live encode, so browsing and playback are never shared with it.
  let lastTouch = Date.now()
  const IDLE_MS = 2 * 60_000
  const serverBusy = () => {
    if (Date.now() - lastTouch < IDLE_MS) return true
    for (const encoding of encodings.values()) if (!encoding.exited && Date.now() - encoding.lastUsed < IDLE_MS) return true
    return false
  }
  const whenIdle = async () => {
    while (serverBusy()) await new Promise((resolve) => setTimeout(resolve, 10_000))
  }
  const autoSkip = createAutoSkip({ ffmpeg, store: autoStore, log, whenIdle })
  const looksForSkips = () => {
    if (process.env.TUVO_AUTOSKIP === "0") return
    const jobs: AutoJobEpisode[] = []
    for (const entry of library.entries.values()) {
      const item = entry.item
      if (item.Type !== "Episode" || !entry.file || !item.SeasonId || entry.durationTicks <= 0) continue
      const have = segmentsFor(item.Id, entry.durationTicks, entry.chapters || [], skips.forSeries(item.SeriesId))
      jobs.push({
        id: item.Id,
        file: entry.file,
        seasonId: item.SeasonId,
        durationTicks: entry.durationTicks,
        size: entry.size,
        index: item.IndexNumber ?? 0,
        has: { intro: have.some((x) => x.Type === "Intro"), outro: have.some((x) => x.Type === "Outro") },
      })
    }
    if (jobs.length > 0) void autoSkip.start(jobs)
  }

  let lastScan: string | null = null
  let library: MediaLibrary = { libraries: [], entries: new Map(), playable: [], skipped: [], errors: 0 }
  let folderStats: AdminStats["folders"] = []

  /**
   * The third answer, for the kinds a file does not already answer. TheIntroDB is asked only when
   * chapters and a hand-set range leave a gap, so a well-described file costs no request at all.
   */
  // A title the matcher cannot place is not searched for again this run: an unmatched show would
  // otherwise cost a provider search on every episode start.
  const matchAttempted = new Set<string>()
  const withAuto = (entry: LibraryEntry, current: MediaSegment[]): MediaSegment[] => {
    const auto = autoStore
      .segments(entry.item.Id, autoSig(entry.size, entry.durationTicks), entry.durationTicks)
      .filter((segment) => !current.some((other) => other.Type === segment.Type))
    return auto.length > 0 ? [...current, ...auto].sort((a, b) => a.StartTicks - b.StartTicks) : current
  }
  const withIntroDb = async (entry: LibraryEntry, current: MediaSegment[]): Promise<MediaSegment[]> => {
    if (process.env.TUVO_INTRODB === "0") return withAuto(entry, current)
    const kinds: SegmentType[] = ["Recap", "Preview", "Intro", "Outro"]
    const missing = kinds.filter((type) => !current.some((segment) => segment.Type === type))
    if (missing.length === 0) return current
    const item = entry.item
    const series = item.Type === "Episode" && item.SeriesId ? library.entries.get(item.SeriesId)?.item : undefined
    const subject = series || item
    const meta = { Id: subject.Id, Name: subject.Name, Type: subject.Type, ProductionYear: subject.ProductionYear }
    // A remembered match costs nothing; without one, let the matcher look the title up once.
    let match = await metadata.knownMatch(meta).catch(() => null)
    if (!match && !matchAttempted.has(meta.Id)) {
      matchAttempted.add(meta.Id)
      match = await metadata.match(meta).catch(() => null)
    }
    if (!match) return withAuto(entry, current)
    const found = await introDb.segments({
      tmdbId: match.tmdbId,
      kind: match.kind,
      season: item.Type === "Episode" ? item.ParentIndexNumber ?? null : null,
      episode: item.Type === "Episode" ? item.IndexNumber ?? null : null,
      durationTicks: entry.durationTicks,
      itemId: item.Id,
    })
    const extra = found.filter((segment) => missing.includes(segment.Type))
    const withFound = extra.length > 0 ? [...current, ...extra].sort((a, b) => a.StartTicks - b.StartTicks) : current
    // Last: what listening to the files found, for the kinds still unanswered.
    const auto = autoStore
      .segments(item.Id, autoSig(entry.size, entry.durationTicks), entry.durationTicks)
      .filter((segment) => !withFound.some((other) => other.Type === segment.Type))
    return auto.length > 0 ? [...withFound, ...auto].sort((a, b) => a.StartTicks - b.StartTicks) : withFound
  }

  const user = () => {
    const id = viewerId()
    const found = options.store ? findUser(options.store.config(), id) : null
    if (found) {
      return {
        Id: found.id,
        Name: found.name,
        IsOwner: found.id === userId,
        HasPassword: found.hasPassword,
        HasPin: found.hasPin,
        PrimaryImageTag: avatarTags.get(found.id),
      }
    }
    return {
      Id: userId,
      Name: userName,
      IsOwner: true,
      HasPassword: Boolean(options.store ? Boolean(options.store.config().passwordHash) : password),
      PrimaryImageTag: avatarTags.get(userId),
    }
  }

  const userDataOf = (entry: LibraryEntry) => {
    const data = { ...store.get(viewerId(), entry.item.Id) }
    const config = options.store?.config()
    // The owner's sidecar is the only account an NFO's personal score belongs to. A cleared
    // record stays cleared even though the old tag may still be in a file until the next write.
    if (
      data.Rating == null &&
      !data.RatingCleared &&
      entry.item.NfoUserRating != null &&
      config &&
      viewerId() === ownerId(config)
    ) {
      data.Rating = entry.item.NfoUserRating
    }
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
    if (episodes) data.Played = episodes.filter((episode) => store.get(viewerId(), episode.item.Id).Played === true).length === episodes.length
    return data
  }

  /** This viewer's own score, including the owner's sidecar score until it is changed here. */
  function personalRatingOf(entry: LibraryEntry): number | null {
    const data = store.get(viewerId(), entry.item.Id)
    if (typeof data.Rating === "number" && Number.isFinite(data.Rating)) return data.Rating
    const config = options.store?.config()
    if (
      config &&
      !data.RatingCleared &&
      viewerId() === ownerId(config) &&
      typeof entry.item.NfoUserRating === "number"
    ) {
      return entry.item.NfoUserRating
    }
    return null
  }

  /** The accounts that may still contribute a score: the owner and every profile on the server. */
  function ratingAccounts(): ReadonlySet<string> | undefined {
    const config = options.store?.config()
    if (!config) return undefined
    return new Set([ownerId(config), ...featureConfig(config).users.map((user) => user.id)])
  }

  /** The server mean, including an owner score that exists only in the title's NFO. */
  function ratingSummaryOf(entry: LibraryEntry) {
    let summary = store.ratingSummary(entry.item.Id, ratingAccounts())
    const config = options.store?.config()
    const owner = config ? ownerId(config) : ""
    const ownerData: { Rating?: number; RatingCleared?: boolean } = owner ? store.get(owner, entry.item.Id) : {}
    // A score the owner cleared stays cleared even while an older sidecar still names it.
    if (entry.item.NfoUserRating != null && ownerData.Rating == null && !ownerData.RatingCleared) {
      const count = (summary?.count || 0) + 1
      const total = (summary ? summary.average * summary.count : 0) + entry.item.NfoUserRating
      summary = { average: Math.round((total / count) * 10) / 10, count }
    }
    return summary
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
    const userData = userDataOf(entry)
    // The sidecar's personal score belongs to the owner, so it must never appear in another
    // account's item. It seeds the owner's record and then leaves the public shape.
    const { NfoUserRating: _sidecarRating, ...shown } = libraryMeta.apply(entry.item)
    const summary = ratingSummaryOf(entry)
    return {
      ...shown,
      UserData: userData,
      UserRating: userData.Rating,
      ...(summary ? { ServerAverageRating: summary.average, ServerRatingCount: summary.count } : {}),
    }
  }

  const playableEntries = () => [...library.entries.values()].filter((entry) => entry.item.Type !== "CollectionFolder")

  /** Whether this request's account may open the library the entry belongs to. */
  const canSeeEntry = (entry: LibraryEntry) => {
    if (!options.store) return true
    const config = options.store.config()
    const libraryId = entry.ancestors[entry.ancestors.length - 1] || entry.item.Id
    const subject =
      entry.item.Type === "Episode" && entry.item.SeriesId
        ? library.entries.get(entry.item.SeriesId)?.item || entry.item
        : entry.item
    const rating = libraryMeta.apply(subject).OfficialRating || entry.item.OfficialRating
    return canViewLibrary(config, viewerId(), libraryId) && canViewRating(config, viewerId(), rating)
  }

  /** The entries this request's account may see. The owner sees every one. */
  const visibleEntries = () => playableEntries().filter(canSeeEntry)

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

  // The wordmarks are filled in and drawn once the server is up. Both passes read constants this
  // function declares further down, so a scan that starts before the function has finished - the
  // first scan of a server told not to defer it - must not start them: `warmingReady` is turned on
  // after the server is listening, and every scan after that warms them as it commits.
  let warmingReady = false
  let logoCopiesRun = false
  /** The copy pass as it stands, so a server that stops can wait for its encoder to finish. */
  let logoCopiesDone: Promise<void> | null = null
  /** Set when the server stops, so a background pass does not start another picture. */
  let closed = false

  const scanJob = createScanJob({
    scan: ({ signal, onProgress }) =>
      // The folders are copied so a change made while this scan runs is read by the next one.
      scanLibrary({ roots: [...roots], cacheFile: path.join(cacheDir, "probe-cache.json"), log, signal, onProgress }),
    current: () => library,
    commit: async (next) => {
      library = next
      // The provider's stored answers become the overlay every page reads: a scan is where the
      // library is rebuilt, so it is where the overlay is rebuilt with it. The answers read for the
      // library that has just been replaced are dropped first - a film the scan has added has none
      // yet, and without this it would carry no score until the server restarted.
      libraryMeta.forgetFacts()
      void libraryMeta.warmFacts()
      // A title the library holds and the provider can name is drawn with its wordmark where one
      // exists, even if the artwork job never visited it: a scan is when the library is known, so
      // it is where the wordmarks it is missing are fetched. Both passes only start once the
      // server is listening (`warmingReady`): the first scan of a server told not to defer it runs
      // before the drawing code has its constants in place, and a download would reach into them.
      if (warmingReady) {
        void libraryMeta.warmLogos()
        void libraryMeta.load().then(() => libraryMeta.matchNew()).catch(() => null)
        warmLogoCopies()
        looksForSkips()
      }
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
      const previousId = userId
      updated.userName = next.userName
      userName = next.userName
      userId = md5(`${ID_SEEDS.user}${next.userName.toLowerCase()}`)
      // The owner's id comes from their name, so a rename must carry their history and devices over.
      store.moveUser(previousId, userId)
      const picture = await avatarFile(previousId)
      if (picture && previousId !== userId) {
        await fs.rename(picture, path.join(avatarDir, `${userId}${path.extname(picture)}`)).catch(() => {})
        avatarTags.set(userId, avatarTags.get(previousId) || String(Date.now()))
        avatarTags.delete(previousId)
      }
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

  /** A genre's id: its name, lower-cased and encoded, so the same genre has the same id on every run. */
  function genreIdOf(name: string) {
    return `genre-${encodeURIComponent(name.trim().toLowerCase())}`
  }

  function sortValue(entry: LibraryEntry, item: MediaItem, field: string): string | number {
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
      case "criticrating": {
        // The sort called "Critic Score" reads the external ten-point score. A legacy Rotten
        // Tomatoes percentage in `CriticRating` is not a ten-point score and is skipped.
        const critic = item.CriticRating
        if (typeof critic === "number" && critic > 0 && critic <= 10) return critic
        return item.CommunityRating || 0
      }
      case "userrating":
        return personalRatingOf(entry) ?? 0
      case "serverrating":
        return ratingSummaryOf(entry)?.average || 0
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
        const played = Date.parse(store.get(viewerId(), item.Id).LastPlayedDate || "")
        return Number.isFinite(played) ? played : 0
      }
      case "playcount":
        return store.get(viewerId(), item.Id).PlayCount || 0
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
      const members = collection.members.filter(canSeeEntry)
      const page = members.slice(start, limit ? start + limit : undefined)
      return { Items: page.map(view), TotalRecordCount: members.length }
    }

    let pool = visibleEntries()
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
    if (genreIds) {
      // A genre is the provider's own word for a title, read from the answers already on disk (the
      // same ones the Worth shelf is drawn from), so only a title the server has matched has one.
      const wanted = new Set(genreIds.split(",").map((value) => value.trim()).filter(Boolean))
      const have = new Set<string>()
      for (const film of await worthFilms()) {
        if (film.genres.some((name) => wanted.has(genreIdOf(name)))) have.add(film.id)
      }
      pool = pool.filter((entry) => have.has(entry.item.Id))
    }
    if (studioIds || personIds) pool = []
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
    // The provider overlay is applied more than once to the same row - the search filters read it,
    // the sort reads it, and the page draws it - so it is worked out once for this request.
    const shownItems = new Map<string, MediaItem>()
    const shownItem = (entry: { item: MediaItem }) => {
      const known = shownItems.get(entry.item.Id)
      if (known) return known
      const next = libraryMeta.apply(entry.item)
      shownItems.set(entry.item.Id, next)
      return next
    }
    // What a viewer searches for is the name they were shown, so every match is made against the
    // item as the app draws it: the provider's episode title rather than the release file name the
    // row no longer says, and a show's official title rather than the folder it was read from.
    if (search) {
      pool = pool.filter((entry) => {
        const shown = shownItem(entry)
        return shown.Name.toLowerCase().includes(search) || (shown.SeriesName || "").toLowerCase().includes(search)
      })
    }
    if (startsWith) {
      pool = pool.filter((entry) => {
        const shown = shownItem(entry)
        return shown.Name.toLowerCase().startsWith(startsWith) || (shown.SeriesName || "").toLowerCase().startsWith(startsWith)
      })
    }

    const sortFields = (q("SortBy") || "SortName")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean)
    // A rating or a release date is the provider's answer, and the overlay that carries it is read
    // once per run: straight after a restart - before any page has needed a title - it is empty,
    // and the first Rating sort would compare zeros and hand the list back in the order it arrived
    // in, with Rating ticked. Reading it here is a walk over stored answers, not the network, and
    // the walk already in flight is the one waited for.
    if (sortFields.some((field) => field === "communityrating" || field === "criticrating" || field === "premieredate")) {
      await libraryMeta.warmFacts()
    }
    if (sortFields.includes("random")) {
      pool = [...pool]
      for (let index = pool.length - 1; index > 0; index -= 1) {
        const swap = Math.floor(Math.random() * (index + 1))
        ;[pool[index], pool[swap]] = [pool[swap], pool[index]]
      }
    } else {
      const descending = q("SortOrder").toLowerCase() === "descending"
      // Every sort is read off the item as the app draws it, never off the bare file record: a
      // rating or a release date the file does not carry is filled from the provider, so sorting on
      // the file's empty field put the whole library in one heap and handed it back in the order it
      // arrived in - a library asked for by Rating came back alphabetical, and the viewer's sort
      // looked like it had not been applied at all. The name is the same question: a show the
      // provider titled, or an episode it named, must sit between the neighbours it is shown
      // between, not wherever its folder or file name used to be. A search is every kind asked at
      // once, under the same names.
      const rows = pool.map((entry) => ({ entry, item: shownItem(entry) }))
      // A year, a release date or a watched date the server did not give is not a value, so a
      // title without one stands after everything dated - in either direction - instead of leading
      // the oldest list as if it were from year zero, or the most recently watched list as if it
      // had just been played. Nothing is invented to fill the gap.
      const dated = sortFields.some(
        (field) => field === "productionyear" || field === "premieredate" || field === "dateplayed",
      )
      rows.sort((a, b) => {
        for (const field of sortFields) {
          const left = sortValue(a.entry, a.item, field)
          const right = sortValue(b.entry, b.item, field)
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

  /**
   * How long a browser may keep a picture, and the tag that lets it ask for the one it holds.
   *
   * Minutes rather than a day, and `immutable` is never claimed: the scan's tag names the file,
   * not what is in it, so a poster replaced under the same name (`folder.jpg` swapped in the
   * dashboard) keeps the URL. Ten minutes keeps a browsing session off the network and still lets
   * a new picture arrive while the viewer is in the room; after that the conditional request
   * answers 304 and costs a header rather than the picture.
   */
  const ART_CACHE = "public, max-age=600"
  /** The width a title's wordmark is drawn at: the width the app asks for (`logoSrc`), which is
   *  wide enough for the 92-pixel box a hero draws at the density of a television. */
  const LOGO_WIDTH = 800
  /** A wordmark no heavier than this is served as it is. Starting an encoder to reproduce a small
   *  picture at the size it already is costs about two seconds on Windows and buys nothing. */
  const LOGO_AS_IS = 256 * 1024
  /** A wordmark's URL carries the tag of the picture it names, so a browser may keep it for good:
   *  a new choice is a new URL, and a picture that cannot have changed is never asked for again. */
  const LOGO_CACHE = "public, max-age=31536000, immutable"

  /**
   * Answer with a file, by byte ranges where the client asked for one.
   *
   * `options` is how a picture says it may be kept: `cache` names a freshness, and a browser that
   * already holds the picture is answered 304 from the `if-none-match` it sent rather than the
   * bytes again. The media passes nothing and is answered `no-store`, as it always was, with its
   * ranges read from the file as it is now.
   */
  async function serveFile(
    req: IncomingMessage,
    res: ServerResponse,
    file: string,
    contentType: string,
    options?: { cache: string; etag?: string },
  ) {
    let stat
    try {
      stat = await fs.stat(file)
    } catch {
      notFound(res)
      return
    }
    const cache = options?.cache || "no-store"
    // A picture is tagged by the file's own size and time (or by the key the copy was drawn under),
    // so a browser can ask whether the one it holds is still the one on disk.
    const tag = options ? options.etag || `"${md5(`${file}|${stat.size}|${stat.mtimeMs}`)}"` : undefined
    if (tag) {
      const given = req.headers["if-none-match"]
      if (typeof given === "string" && given.split(",").some((value) => value.trim() === tag)) {
        res.writeHead(304, { ...CORS, etag: tag, "cache-control": cache })
        res.end()
        return
      }
    }
    const range = typeof req.headers.range === "string" ? req.headers.range : ""
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
      if (match) {
        const hasStart = match[1] !== ""
        const start = hasStart ? Number(match[1]) : Math.max(0, stat.size - Number(match[2]))
        const end = hasStart && match[2] !== "" ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1
        if (start <= end) {
          const headers: Record<string, string | number> = {
            ...CORS,
            "content-type": contentType,
            "content-length": end - start + 1,
            "content-range": `bytes ${start}-${end}/${stat.size}`,
            "accept-ranges": "bytes",
            "cache-control": cache,
          }
          if (tag) headers.etag = tag
          res.writeHead(206, headers)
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
    const headers: Record<string, string | number> = {
      ...CORS,
      "content-type": contentType,
      "content-length": stat.size,
      "accept-ranges": "bytes",
      "cache-control": cache,
    }
    if (tag) headers.etag = tag
    res.writeHead(200, headers)
    if (req.method === "HEAD") {
      res.end()
      return
    }
    const stream = createReadStream(file)
    stream.on("error", () => res.destroy())
    res.on("close", () => stream.destroy())
    stream.pipe(res)
  }

  /**
   * Run a binary, and answer with its exit status and what it said.
   *
   * `stdout` is only collected when asked for: ffmpeg writes a picture to a file and its words are
   * only interesting when it fails, while ffprobe's answer is the line it prints. Both are kept to
   * the end of their stream, where the error and the answer are, rather than the progress spam in
   * between.
   */
  function run(binary: string, args: string[], wanted?: "stdout") {
    return new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(binary, args, {
        windowsHide: true,
        stdio: ["ignore", wanted ? "pipe" : "ignore", "pipe"],
      })
      let stdout = ""
      let stderr = ""
      child.stdout?.on("data", (chunk: Buffer) => {
        stdout = (stdout + chunk.toString()).slice(0, 4096)
      })
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-2000)
      })
      child.on("error", (error) => resolve({ ok: false, stdout: "", stderr: error.message }))
      child.on("close", (code) => resolve({ ok: code === 0, stdout: stdout.trim(), stderr }))
    })
  }

  /**
   * The ffprobe that sits beside the ffmpeg this server transcodes with.
   *
   * The two are built and installed together, and `resolveFfmpeg` already knows how to find one of
   * them past a tray that started before the viewer's PATH was updated. Asking the folder it
   * resolved keeps the picture probe working where an `ffprobe` on PATH does not.
   */
  const ffprobe = (() => {
    const beside = path.join(path.dirname(ffmpeg), process.platform === "win32" ? "ffprobe.exe" : "ffprobe")
    try {
      if (statSync(beside).isFile()) return beside
    } catch {
      // Not beside it: an ordinary PATH entry is the next place to look.
    }
    return process.env.TUVO_FFPROBE || (process.platform === "win32" ? "ffprobe.exe" : "ffprobe")
  })()

  /** Pictures being written, by the file they are written to, so two asks of one picture are one run. */
  const drawing = new Map<string, Promise<string | null>>()
  /** How many shelf pictures may be drawn at once. A first visit asks for a hundred posters and
   *  ffmpeg is a process per picture: four at a time keeps the shelf arriving without the CPU
   *  disappearing. */
  const ART_SLOTS = 4
  /** The JPEG quality a shelf picture is drawn at. A card is a few hundred pixels wide and the
   *  picture is never shown larger than the ask, so a middle setting keeps every edge a television
   *  can see and the file in the tens of kilobytes; the near-lossless end cost two to three times
   *  the bytes for detail that the card throws away. */
  const ART_QUALITY = 5
  /** The same picture when it carries transparency, where the scale runs the other way: a WebP
   *  quality of 80 keeps the cut-out edge of a wordmark and still weighs a tenth of the PNG. */
  const ART_WEBP_QUALITY = 80
  /** The widest copy this server draws. A 4K panel is 3840 across and a backdrop is asked for at
   *  the screen's own width, so this is the size a 4K television is answered with - no picture is
   *  ever drawn wider than the panel it will fill. */
  const ART_MAX_WIDTH = 3840
  /** From this width a picture is full-screen art rather than a card's, and it is the one size
   *  where the file that was found may already be the copy the screen needs (see `serveArt`). */
  const FULL_ART_FROM = 1600
  /** How many full-screen pictures may be drawn at once. A hero asks for one at a time, and its
   *  draw is not counted against the shelf's four so it never waits behind sixty posters; but a
   *  search page or a screensaver warms several backdrops in a burst, and twenty 3,840-wide lanczos
   *  encodes beside a live transcode is a television that stutters. Two keeps the picture that fills
   *  the screen ahead of the shelf without the burst becoming a stampede. */
  const SCREEN_SLOTS = 2
  /** Bytes per pixel above which a JPEG is a provider's near-lossless copy rather than a picture
   *  compressed for a screen. A frame compressed for a television runs around a tenth to a fifth of
   *  a byte a pixel; the backdrops this library holds run 0.4 to 0.6, so a 1920-wide one can weigh a
   *  megabyte where a copy drawn for a 1080p panel weighs a quarter of that. */
  const ART_HEAVY = 0.3
  const drawWaiting: (() => void)[] = []
  let drawRunning = 0

  /**
   * A picture written once into the cache folder, answered with the file it was written to.
   *
   * The two pictures this server draws are the same job: a frame cut from the film and a poster
   * scaled to the width of a card are each named by the file they will be written to, and if that
   * file is not there - or a run is already writing it - the drawing is done once and every asker
   * is answered from the one result. What is drawn is the caller's: the frame path seeks into the
   * film and crops to a shape, the artwork path scales a picture that already has one.
   *
   * `slots` is how many drawings may run at once, and only the shelf passes it. A frame is drawn
   * for one screen at a time and is not counted, so a shelf arriving never holds a frame back and
   * a frame never spends the shelf's budget.
   */
  async function drawTo(target: string, draw: () => Promise<boolean>, slots?: number) {
    // A drawing that is running is waited for before the file is looked for: the encoder creates
    // the file when it starts, so an ask that looked first would be answered with a copy that is
    // still being written - an empty or half-finished picture.
    const running = drawing.get(target)
    if (running) return running
    // The promise is registered before anything is awaited, and the file is looked for inside it:
    // two asks that arrive together would otherwise both find no drawing and both start one, and
    // the second would write the file the first is still writing.
    const promise = (async () => {
      try {
        await fs.access(target)
        return target
      } catch {
        // Drawn on the first ask, then served from disk.
      }
      if (slots) {
        if (drawRunning >= slots) await new Promise<void>((resolve) => drawWaiting.push(resolve))
        drawRunning += 1
      }
      try {
        await fs.mkdir(path.dirname(target), { recursive: true })
        const made = await draw()
        // A drawing that failed can still have left part of a file behind, and the next ask would
        // be answered with it: what was not drawn is taken away so the picture is drawn again.
        if (!made) await fs.rm(target, { force: true })
        return made ? target : null
      } finally {
        if (slots) {
          drawRunning -= 1
          drawWaiting.shift()?.()
        }
      }
    })()
    drawing.set(target, promise)
    try {
      return await promise
    } finally {
      drawing.delete(target)
    }
  }

  /** A JPEG frame from the film, cropped to the shape the client asked for. */
  async function frameFor(entry: LibraryEntry, file: string, portrait: boolean, width: number) {
    const key = md5(`${file}|${portrait ? "portrait" : "wide"}|${width}`)
    const target = path.join(cacheDir, "images", `${key}.jpg`)
    return drawTo(target, () => drawFrame(entry, file, target, portrait, width))
  }

  /** The drawing half of `frameFor`: seek into the film and cut one frame to the shape asked for. */
  async function drawFrame(entry: LibraryEntry, file: string, target: string, portrait: boolean, width: number) {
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
        if (written) return true
      } else {
        failure = result.stderr
      }
    }
    log(`Could not draw artwork from ${path.basename(file)}${failure ? `: ${failure}` : ""}`)
    return false
  }

  /** A file to draw artwork from: a season and a series have none, so the first episode is used. */
  function descendantFile(entry: LibraryEntry) {
    if (entry.file) return entry.file
    return playableEntries().find((candidate) => candidate.file && candidate.ancestors.includes(entry.item.Id))?.file
  }

  /** Whether a file the scan named is still there to be served. */
  const onDisk = (file: string) => fs.access(file).then(
    () => true,
    () => false,
  )

  /**
   * A tag is the scan's word that artwork exists, and that word outlives the file it names: a
   * `folder.jpg` tidied away, or a film's whole folder deleted, leaves an entry promising a picture
   * that is no longer there. When there is nothing left to serve, the claim goes with it, so the app
   * draws its placeholder instead of asking for the same 404 on every visit. The wordmark is a file
   * of its own and is left alone; a rescan puts the tags back if the artwork returns.
   */
  function forgetArtwork(entry: LibraryEntry) {
    const logo = entry.item.ImageTags?.Logo
    if (!entry.item.ImageTags?.Primary && !entry.item.BackdropImageTags?.length) return
    entry.item.ImageTags = logo ? { Logo: logo } : {}
    entry.item.BackdropImageTags = []
  }

  /**
   * A copy of a picture at the width it is drawn at, drawn once and kept on disk.
   *
   * The width is the only thing asked of it and the picture's own shape is kept (`-2`); a picture
   * narrower than the ask is left at its own width, so a card asking for 400 is never answered with
   * a 320-wide poster blown up to it. `ART_QUALITY` is the encoder setting that decides what the
   * picture weighs.
   *
   * A JPEG is drawn as a JPEG. Anything that can carry transparency - a wordmark cut out of its
   * background, artwork a provider keeps as a PNG - is drawn as a WebP instead: it keeps the alpha
   * that a JPEG would flatten onto black, and a provider's logo, which can be eight thousand pixels
   * of PNG, comes out in the tens of kilobytes rather than the hundreds a scaled PNG still weighs.
   *
   * A full-screen picture is drawn as wide as the screen asks - up to a 4K panel's 3840 - where a
   * card is never drawn past 480. It keeps the same encoder setting as a card: at 3100 across, a
   * copy drawn at this setting and one drawn a step gentler were indistinguishable at 1:1, and the
   * gentler copy cost a quarter more bytes for the difference.
   *
   * The cache key carries the file's size and mtime, so a poster replaced on disk is drawn again
   * rather than served from the copy of the one before it, and the encoder's settings, so changing
   * how hard it works redraws rather than serving copies made the old way.
   */
  async function scaledArt(
    file: string,
    width: number,
  ): Promise<{ file: string; etag: string; mime: string } | null> {
    let stat
    try {
      stat = await fs.stat(file)
    } catch {
      return null
    }
    const even = artAsk(width)
    const jpeg = /\.jpe?g$/i.test(file)
    const kind = jpeg ? "jpg" : "webp"
    // One setting for every picture, and the one name carries into both the cache key and the
    // encoder below: a key that said one quality while the bytes were drawn at another would serve
    // the old copy for ever.
    const quality = jpeg ? ART_QUALITY : ART_WEBP_QUALITY
    const key = md5(`${file}|${stat.size}|${stat.mtimeMs}|${even}|q${quality}|${kind}`)
    const target = path.join(cacheDir, "images", `art-${key}.${kind}`)
    const done = { file: target, etag: `"art-${key}"`, mime: jpeg ? "image/jpeg" : "image/webp" }
    const drawn = await drawTo(
      target,
      async () => {
        const result = await run(ffmpeg, [
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          file,
          "-frames:v",
          "1",
          "-vf",
          // The JPEG encoder wants full-range 8-bit YUV, where a picture with alpha must keep it.
          `scale='min(${even},iw)':-2:flags=lanczos${jpeg ? ",format=yuvj420p" : ""}`,
          ...(jpeg
            ? ["-q:v", String(quality)]
            : ["-c:v", "libwebp", "-quality", String(quality), "-compression_level", "6"]),
          "-y",
          target,
        ])
        if (!result.ok) return false
        return fs.access(target).then(
          () => true,
          () => false,
        )
      },
      // A backdrop is drawn for one screen at a time, like a frame, and is not counted against the
      // shelf's budget: sixty posters arriving at once must not hold the picture that fills the
      // screen behind them. On a cold cache that wait was measured at 1.4 seconds - the one picture
      // the viewer is looking at, arriving last.
      even < FULL_ART_FROM ? ART_SLOTS : SCREEN_SLOTS,
    )
    return drawn ? done : null
  }

  /**
   * A picture's own size, read from its header instead of from an encoder.
   *
   * The three formats a wordmark comes in answer in their first few dozen bytes: PNG in its IHDR
   * chunk, JPEG by walking its markers to the frame header, WebP in the chunk that starts the
   * picture. ffprobe would give the same answer, but it costs about a second to start on Windows -
   * the same second this whole path exists to avoid - so the bytes are read here.
   */
  function headerSize(buffer: Buffer): { width: number; height: number } | null {
    if (buffer.length < 24) return null
    // PNG: an eight-byte signature, then the IHDR chunk, whose width and height lead it.
    if (buffer.readUInt32BE(0) === 0x89504e47 && buffer.readUInt32BE(4) === 0x0d0a1a0a) {
      return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
    }
    // WebP: "RIFF" ... "WEBP", then a chunk that starts with VP8 (lossy), VP8L (lossless) or VP8X
    // (extended), each stating the canvas in its own way.
    if (buffer.length >= 30 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
      const chunk = buffer.toString("ascii", 12, 16)
      if (chunk === "VP8X") return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) }
      if (chunk === "VP8L") {
        const bits = buffer.readUInt32LE(21)
        return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) }
      }
      if (chunk === "VP8 ") return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff }
      return null
    }
    // JPEG: segments start with FF and a marker; the frame header is where the size is.
    if (buffer[0] === 0xff && buffer[1] === 0xd8) {
      let at = 2
      while (at + 9 < buffer.length) {
        if (buffer[at] !== 0xff) {
          at += 1
          continue
        }
        const marker = buffer[at + 1]
        // Markers that carry no length, and a run of FF padding, are stepped over.
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xff) {
          at += marker === 0xff ? 1 : 2
          continue
        }
        const length = buffer.readUInt16BE(at + 2)
        const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
        if (frame) return { width: buffer.readUInt16BE(at + 7), height: buffer.readUInt16BE(at + 5) }
        if (length < 2) return null
        at += 2 + length
      }
    }
    return null
  }

  /** A picture file's own size, or null when its format is not one this reads. */
  async function pictureSize(file: string): Promise<{ width: number; height: number } | null> {
    const handle = await fs.open(file, "r").catch(() => null)
    if (!handle) return null
    try {
      const head = Buffer.alloc(64 * 1024)
      const { bytesRead } = await handle.read(head, 0, head.length, 0)
      return headerSize(head.subarray(0, bytesRead))
    } catch {
      return null
    } finally {
      await handle.close().catch(() => {})
    }
  }

  /**
   * Draw the copy of a wordmark the app draws, when the file needs one.
   *
   * A light picture is served as it is only while it is no wider than the box: a 130 KB PNG can be
   * seven thousand pixels across, and a television decoding that for a caption-high box is worse
   * than waiting once for a copy. Everything else - heavy, wide, or a format whose size cannot be
   * read - is drawn here, once, and the copy is kept.
   */
  async function drawLogoCopy(file: string) {
    const bytes = await fs.stat(file).then((info) => info.size, () => 0)
    if (bytes > 0 && bytes <= LOGO_AS_IS) {
      const size = await pictureSize(file)
      if (size && size.width <= artAsk(LOGO_WIDTH)) return
    }
    await scaledArt(file, LOGO_WIDTH).catch(() => null)
  }

  /**
   * Draw a copy of every wordmark the library holds, so the first page that shows one is not
   * waiting on an encoder.
   *
   * Two at a time, in the background, and only once per run: the copies are kept on disk beside
   * every other drawn picture, so after the first pass this walks a list of names and finds the
   * work already done - about two seconds for a thousand wordmarks. The newest are drawn first,
   * because the newest titles are the ones a hero features and a viewer opens.
   */
  function warmLogoCopies() {
    if (logoCopiesRun) return
    logoCopiesRun = true
    logoCopiesDone = (async () => {
      const files = await libraryMeta.logoFiles()
      let index = 0
      const draw = async () => {
        while (index < files.length) {
          if (closed) return
          // A picture the viewer is watching is not held up for a wordmark: while the server is
          // encoding, the pass waits. It resumes the moment the encoder stops.
          while (!closed && [...encodings.values()].some((encoding) => encoding.child && !encoding.exited)) {
            await new Promise((resolve) => setTimeout(resolve, 5000))
          }
          const file = files[index]
          index += 1
          // A wordmark light enough to be served as it is needs no copy, and one that is light but
          // wide does: `drawLogoCopy` owns that rule for both this pass and the download hook.
          await drawLogoCopy(file)
        }
      }
      await Promise.all([draw(), draw()])
    })().catch(() => {})
  }

  /** The width a picture is drawn at: even, because both encoders prefer it, never below a
   *  thumbnail and never above a 4K panel - a backdrop is asked for at the screen's own width, and
   *  a screen wider than 3840 is answered with the 3840 copy the panel can show. */
  function artAsk(width: number) {
    return Math.max(160, Math.min(ART_MAX_WIDTH, Math.round(width / 2) * 2))
  }

  /** Pictures already measured, by the file's own size and time - the same word `scaledArt` draws
   *  its cache key from. */
  const artSizes = new Map<string, { width: number; height: number; bytes: number } | null>()

  /**
   * How wide a picture on disk is, asked once per file.
   *
   * A full-screen picture is the one thing this server may serve as it was found, and that decision
   * needs the picture's own width: the same 3.7 MB backdrop is exactly right for a 4K panel and six
   * times what a 1080p one needs. ffprobe reads the header in a few milliseconds, so the answer is
   * kept by the file's size and time until a different file replaces it.
   */
  async function artSize(file: string) {
    let stat
    try {
      stat = await fs.stat(file)
    } catch {
      return null
    }
    const key = `${file}|${stat.size}|${stat.mtimeMs}`
    if (artSizes.has(key)) return artSizes.get(key) ?? null
    const out = await run(
      ffprobe,
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file],
      "stdout",
    )
    const match = out.ok ? /^(\d+),(\d+)/.exec(out.stdout) : null
    const size = match ? { width: Number(match[1]), height: Number(match[2]), bytes: stat.size } : null
    // A scan of a hundred titles asks about a hundred backdrops; the map is a cache of a handful of
    // answers, not a second library.
    if (artSizes.size > 800) artSizes.clear()
    artSizes.set(key, size)
    return size
  }

  /**
   * Serve a picture at the width the app draws it at.
   *
   * A scan finds artwork at whatever size the provider or the folder kept - a two-thousand-pixel
   * poster for a card 168 pixels wide, a nine-thousand-pixel wordmark for a logo box - and this
   * server used to hand that file over whole: a shelf of a hundred posters was tens of megabytes
   * for the television to download and decode. A picture is now drawn once at the width asked for
   * and served from that copy, so a shelf is small enough to arrive quickly and to keep in the
   * browser for the next visit.
   *
   * Full-screen art was the exception, and it was the expensive one: a backdrop is asked for at the
   * screen's own width - 1920 on a 1080p panel, up to 3840 on a 4K one - and the file that was found
   * was handed over at whatever size the provider kept, so a 1920-wide screen could download a 3.7
   * MB 4K backdrop, and a 4 MB 1920 PNG, for a picture it would draw at 1920. It is now drawn at
   * the width asked for, like every card, which is where the saving is; the copy is only left alone
   * when there is nothing to save - a JPEG already no wider than the screen asks for, and already
   * compressed to fit it, which is the same picture at the same size. PNG and WebP artwork is
   * always drawn, because a lossless file that size is many times the bytes of the frame it holds.
   */
  async function serveArt(
    req: IncomingMessage,
    res: ServerResponse,
    file: string,
    width: number,
    // How long a browser may keep the answer. A title's wordmark names its own version in the URL
    // (`tag`), so it is kept for good; every other picture keeps the ten-minute freshness the rest
    // of the art path uses.
    cache: string = ART_CACHE,
  ) {
    const found = IMAGE_MIME[path.extname(file).toLowerCase()] || "image/jpeg"
    if (width >= FULL_ART_FROM) {
      const size = await artSize(file)
      const asked = artAsk(width)
      // A JPEG no wider than the screen asks for is usually the copy that screen needs, and is
      // served as it is. Two things make it not: a picture wider than the screen (drawn down to it
      // above), and one heavy for its pixels - a provider's near-lossless copy is the same picture
      // the panel will draw, at three or four times the bytes. The heavy test is held back at the
      // 4K ask, where the file is already the panel's own size: drawing it again cannot make it
      // smaller without softening the one screen that can see the difference.
      if (size && /^\.jpe?g$/i.test(path.extname(file)) && size.width <= asked) {
        const heavy = asked < ART_MAX_WIDTH && size.bytes / (size.width * size.height) > ART_HEAVY
        if (!heavy) {
          await serveFile(req, res, file, found, { cache })
          return
        }
      }
    }
    const scaled = await scaledArt(file, width)
    if (scaled) {
      await serveFile(req, res, scaled.file, scaled.mime, { cache, etag: scaled.etag })
      return
    }
    // A picture ffmpeg cannot draw is still the picture the app asked for: serve the found file.
    await serveFile(req, res, file, found, { cache })
  }

  async function sendImage(req: IncomingMessage, res: ServerResponse, entry: LibraryEntry, imageUrl: URL, type: string) {
    // A title's logo is its wordmark, and it only ever comes from the provider: a frame of the film
    // is not a logo, so there is nothing here to fall back to. It is drawn like any other picture
    // - to the width asked for, as a WebP because a wordmark is cut out of its background and must
    // keep that edge - since a provider's logo can be many megabytes of PNG for a slot the height
    // of a caption.
    if (type.toLowerCase() === "logo") {
      const logo = libraryMeta.chosenFile(entry.item.Id, "logo")
      if (!logo) {
        notFound(res)
        return
      }
      // A record can outlive its file: the wordmark is withdrawn rather than advertised, so the app
      // draws the name and the next fill downloads it again (see `forgetLogo`).
      if (!(await onDisk(logo))) {
        await libraryMeta.forgetLogo(entry.item.Id)
        notFound(res)
        return
      }
      const asked = Number(imageUrl.searchParams.get("maxWidth")) || LOGO_WIDTH
      // The URL names the version of the picture it asks for, so the answer may be kept for good.
      const cache = imageUrl.searchParams.get("tag") ? LOGO_CACHE : ART_CACHE
      // A wordmark small enough to hand over as it is: no encoder is started for it, so the title
      // arrives in milliseconds rather than after the two seconds an ffmpeg start costs. Only a
      // heavy original is drawn down to the box, and that copy is kept (see `warmLogoCopies`).
      const bytes = await fs.stat(logo).then((info) => info.size, () => 0)
      if (bytes > 0 && bytes <= LOGO_AS_IS) {
        // Light is not enough: a 130 KB PNG can be seven thousand pixels across, and the file is
        // only handed over as it is when it is no wider than the box it is drawn in. A wider one is
        // drawn down instead, once, and the copy is kept.
        const size = await pictureSize(logo)
        if (size && size.width <= artAsk(asked)) {
          const found = IMAGE_MIME[path.extname(logo).toLowerCase()] || "image/png"
          await serveFile(req, res, logo, found, { cache })
          return
        }
      }
      await serveArt(req, res, logo, asked, cache)
      return
    }
    // The width the picture will be drawn at. The app asks for it on every card and every page
    // (`maxWidth`), and what it is answered with is scaled to it below rather than handed over at
    // whatever size the provider or the folder kept.
    const portrait = type.toLowerCase() === "primary" && (entry.item.Type === "Movie" || entry.item.Type === "Series")
    const requested = Number(imageUrl.searchParams.get("maxWidth")) || 0
    const width = requested > 0 ? requested : portrait ? 400 : 1280
    // A poster or backdrop chosen from the provider is served from its downloaded copy, so the app
    // asks this server for it exactly as it asks for the library's own artwork.
    // A file named by the scan or by the provider can be gone since it was named, so it is checked
    // before it is served: the next source that still exists draws the picture instead of a 404.
    const chosen = libraryMeta.chosenFile(entry.item.Id, type.toLowerCase() === "backdrop" ? "backdrop" : "poster")
    if (chosen && (await onDisk(chosen))) {
      await serveArt(req, res, chosen, width)
      return
    }
    const sidecar =
      type.toLowerCase() === "backdrop"
        ? entry.art.backdrop
        : type.toLowerCase() === "thumb"
          ? entry.art.thumb || entry.art.primary
          : entry.art.primary
    if (sidecar && (await onDisk(sidecar))) {
      await serveArt(req, res, sidecar, width)
      return
    }
    const file = descendantFile(entry)
    if (!file) {
      forgetArtwork(entry)
      notFound(res)
      return
    }
    const frame = await frameFor(entry, file, portrait, width)
    if (!frame) {
      // Only a film that is no longer there withdraws the claim: a frame that could not be drawn
      // from a file still on disk is not a reason to stop advertising art the next ask may draw.
      if (!(await onDisk(file))) forgetArtwork(entry)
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
      // Ten minutes: a paused or buffered-ahead player can go quiet for a while and must find its pieces.
      if (Date.now() - encoding.lastUsed < 10 * 60_000) continue
      encoding.child?.kill()
      discard(encoding.dir)
      encodings.delete(key)
    }
  }, 30_000)
  idle.unref()

  function filterPath(value: string) {
    return value.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'")
  }

  /** An HDR picture's transfer curve, or null for SDR. */
  function hdrTransfer(entry: LibraryEntry) {
    const range = entry.streams.find((stream) => stream.Type === "Video")?.VideoRange
    return range === "HDR10" ? "smpte2084" : range === "HLG" ? "arib-std-b67" : null
  }

  let zscale: Promise<boolean> | null = null
  /** Tone mapping needs the zscale filter, which not every ffmpeg build carries. */
  function canToneMap() {
    zscale ??= new Promise((resolve) => {
      execFile(ffmpeg, ["-hide_banner", "-filters"], { maxBuffer: 1 << 22 }, (error, stdout) => resolve(!error && /\szscale\s/.test(stdout)))
    })
    return zscale
  }

  function startEncoding(entry: LibraryEntry, url: URL) {
    const startTicks = Math.max(0, Number(url.searchParams.get("StartTimeTicks")) || 0)
    const audioParam = url.searchParams.get("AudioStreamIndex")
    const subtitleParam = url.searchParams.get("SubtitleStreamIndex")
    const rawMaxBitrate = Number(url.searchParams.get("MaxBitrate"))
    const maxBitrate = Number.isFinite(rawMaxBitrate) && rawMaxBitrate > 0 ? Math.floor(rawMaxBitrate) : 0
    // The codec is part of the key: asking for H.265 after an H.264 stream must build a new
    // encoder rather than reuse a playlist in the other container.
    const requested = (url.searchParams.get("VideoCodec") || "").toLowerCase()
    const codec: "hevc" | "h264" = requested === "hevc" || requested === "h265" ? "hevc" : "h264"
    const key = md5(`${entry.item.Id}|${startTicks}|${audioParam || ""}|${subtitleParam || ""}|${maxBitrate}|${codec}${hdrTransfer(entry) ? "|sdr" : ""}`)
    const dir = path.join(cacheDir, "hls", key)
    const playlist = path.join(dir, "out.m3u8")
    return { key, dir, playlist, startTicks, audioParam, subtitleParam, maxBitrate, codec }
  }

  /**
   * The ffmpeg video arguments for the codec and encoder this server should use.
   *
   * H.264 keeps the encoder that was chosen in Remote Access. H.265 tries the selected
   * hardware first, then the other hardware it can see, and reaches libx265 only when no
   * hardware encoder can run. A server with no H.265 encoder at all falls back to H.264 so the
   * stream still plays; the caller packages that answer as MPEG-TS.
   */
  async function encoderArgs(requested: "hevc" | "h264", sharper = 0): Promise<{ args: string[]; codec: "hevc" | "h264" }> {
    const found = await pickEncoder(requested)
    if (sharper <= 0) return found
    // Films and shows are not live: a lower quality number (more detail) costs a little CPU but
    // is what keeps a transcode from looking soft next to the original file. Live channels keep
    // the lighter setting because they have to encode in real time.
    const args = [...found.args]
    for (let i = 0; i < args.length - 1; i++) {
      if (["-crf", "-cq", "-global_quality"].includes(args[i])) args[i + 1] = String(Math.max(14, Number(args[i + 1]) - sharper))
    }
    return { ...found, args }
  }

  async function pickEncoder(requested: "hevc" | "h264"): Promise<{ args: string[]; codec: "hevc" | "h264" }> {
    const selected = options.store ? featureConfig(options.store.config()).remoteAccess.transcodeProfile : "auto"
    const available = await detectEncoders(ffmpeg, selected)
    if (requested === "hevc") {
      const order: ("nvidia" | "intel" | "amd")[] =
        selected === "cpu"
          ? []
          : selected === "auto"
            ? ["nvidia", "intel", "amd"]
            : [selected, ...(["nvidia", "intel", "amd"] as const).filter((engine) => engine !== selected)]
      for (const engine of order) {
        if (engine === "nvidia" && available.hevcNvidia) {
          return { codec: "hevc", args: ["-c:v", "hevc_nvenc", "-preset", "p4", "-cq", "24", "-b:v", "0"] }
        }
        if (engine === "amd" && available.hevcAmd) {
          return {
            codec: "hevc",
            args: ["-c:v", "hevc_amf", "-quality", "speed", "-rc", "cqp", "-qp_i", "24", "-qp_p", "24"],
          }
        }
        if (engine === "intel" && available.hevcIntel) {
          return { codec: "hevc", args: ["-c:v", "hevc_qsv", "-preset", "veryfast", "-global_quality", "24"] }
        }
      }
      if (available.hevcCpu) {
        return {
          codec: "hevc",
          args: ["-c:v", "libx265", "-preset", "veryfast", "-crf", "24", "-x265-params", "log-level=error"],
        }
      }
    }
    const profile =
      selected === "auto"
        ? available.nvidia
          ? "nvidia"
          : available.intel
            ? "intel"
            : available.amd
              ? "amd"
              : "cpu"
        : selected
    if (profile === "nvidia") {
      return { codec: "h264", args: ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "22", "-b:v", "0"] }
    }
    if (profile === "amd") {
      return {
        codec: "h264",
        args: ["-c:v", "h264_amf", "-quality", "speed", "-rc", "cqp", "-qp_i", "22", "-qp_p", "22"],
      }
    }
    if (profile === "intel") {
      return { codec: "h264", args: ["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", "22"] }
    }
    return { codec: "h264", args: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "22"] }
  }

  async function ensureEncoding(entry: LibraryEntry, url: URL) {
    const { key, dir, playlist, startTicks, audioParam, subtitleParam, maxBitrate, codec } = startEncoding(entry, url)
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
      const wantedAudio = audioParam != null ? Number(audioParam) : preferredAudioIndex(entry.streams, options.store?.config().audioLanguage || "eng")
      const audioOrdinal = Math.max(0, audioStreams.findIndex((stream) => stream.Index === wantedAudio))
      const burn = subtitleParam != null && Number(subtitleParam) >= 0
        ? subtitleStreams.findIndex((stream) => stream.Index === Number(subtitleParam))
        : -1

      const args = ["-hide_banner", "-loglevel", "error", "-nostdin"]
      if (startTicks > TICKS / 2) args.push("-ss", (startTicks / TICKS).toFixed(3))
      args.push("-i", file, "-map", "0:v:0")
      if (audioStreams.length > 0) args.push("-map", `0:a:${audioOrdinal}`)
      // The transcode is 8-bit SDR. An HDR picture has to be tone mapped on the way, or its
      // colours arrive flat and grey. Mobius keeps the midtones brighter than hable, which came out dark in a test. Subtitles are drawn afterwards, on the SDR picture.
      const filters: string[] = []
      const transfer = hdrTransfer(entry)
      if (transfer && (await canToneMap())) {
        filters.push(
          `zscale=tin=${transfer}:min=bt2020nc:pin=bt2020:t=linear:npl=100`,
          "format=gbrpf32le",
          "zscale=p=bt709",
          "tonemap=mobius:param=0.5:desat=0",
          "zscale=t=bt709:m=bt709:r=tv",
          "format=yuv420p",
        )
      }
      if (burn >= 0) filters.push(`subtitles='${filterPath(file)}':si=${burn}`)
      if (filters.length > 0) args.push("-vf", filters.join(","))
      const video = await encoderArgs(codec, 4)
      const outputCodec = video.codec
      args.push(...video.args)
      // MaxStreamingBitrate includes audio. Keep CRF quality while constraining the encoder's
      // peak video bitrate for an explicitly selected transcode ceiling.
      if (maxBitrate > 0) {
        const videoMaxKbps = Math.max(256, Math.floor((maxBitrate - 192_000) / 1000))
        args.push("-maxrate:v", `${videoMaxKbps}k`, "-bufsize:v", `${videoMaxKbps * 2}k`)
      }
      args.push("-pix_fmt", "yuv420p")
      if (outputCodec === "hevc") {
        // The hvc1 tag is what Safari and Media3 look for in a fragmented MP4. Two-second
        // keyframes make the first segment - and therefore the first picture - arrive quickly.
        args.push(
          "-profile:v",
          "main",
          "-tag:v",
          "hvc1",
          "-force_key_frames",
          "expr:gte(t,n_forced*2)",
          "-sc_threshold",
          "0",
        )
      } else {
        args.push("-profile:v", "high", "-level", "4.1", "-force_key_frames", "expr:gte(t,n_forced*4)")
      }
      if (audioStreams.length > 0) {
        const audioCodec = (audioStreams[audioOrdinal]?.Codec || "").toLowerCase()
        // AAC already fits both containers. Copy it so the first sound is not waiting on a
        // second encoder; everything else becomes stereo AAC.
        // A copied track cannot start between its own packets: after a seek it begins at the
        // keyframe before the requested time and plays seconds ahead of the picture. So a copy is
        // only used from the start; after a seek or resume the sound is encoded to land on time.
        const seeking = startTicks > TICKS / 2
        if (audioCodec === "aac" && !seeking) args.push("-c:a", "copy")
        else if (audioCodec === "aac") args.push("-c:a", "aac", "-b:a", "384k")
        else args.push("-c:a", "aac", "-b:a", "192k", "-ac", "2")
      }
      args.push("-f", "hls", "-hls_time", outputCodec === "hevc" ? "2" : "4")
      args.push("-hls_playlist_type", "event", "-hls_flags", "independent_segments")
      if (outputCodec === "hevc") {
        args.push(
          "-hls_segment_type",
          "fmp4",
          "-hls_fmp4_init_filename",
          "init.mp4",
          "-hls_list_size",
          "0",
          "-hls_segment_filename",
          path.join(dir, "seg%05d.m4s"),
          playlist,
        )
      } else {
        args.push("-hls_segment_filename", path.join(dir, "seg%05d.ts"), playlist)
      }

      // One encode per film at a time: a seek asks for a different position, and the encode it
      // leaves behind would otherwise run to the end of the film in the background.
      for (const [otherKey, other] of encodings) {
        if (otherKey === key || other.itemId !== entry.item.Id || other.exited) continue
        other.child?.kill()
        encodings.delete(otherKey)
        discard(other.dir)
      }

      // ffmpeg resolves the fMP4 init filename against its working directory, not the playlist
      // folder. Run it in the stream's own folder so `init.mp4` lands beside the segments and the
      // rewritten playlist can address it as a plain name.
      const child = spawn(ffmpeg, args, { cwd: dir, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] })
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

  async function ensureTunarrEncoding(channel: TunarrChannel) {
    const key = md5("tunarr|" + channel.Id)
    const dir = path.join(cacheDir, "hls", key)
    const playlist = path.join(dir, "out.m3u8")
    const running = encodings.get(key)
    if (running && !running.exited) {
      const idle = Date.now() - running.lastUsed
      running.lastUsed = Date.now()
      tunarrTrace(`ffmpeg reuse channel=${channel.Id} idle=${idle}ms`)
      return running
    }

    await fs.rm(dir, { recursive: true, force: true })
    await fs.mkdir(dir, { recursive: true })
    const input = channel.TunarrStreamUrl
    if (!input) throw new Error("Tunarr did not provide a stream URL for this channel.")
    const args = [
      "-hide_banner", "-loglevel", "error", "-nostdin", "-rw_timeout", "20000000",
      "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "3",
      "-fflags", "+genpts+discardcorrupt", "-i", input, "-map", "0:v:0?", "-map", "0:a:0?",
      ...(await encoderArgs("h264")).args, "-pix_fmt", "yuv420p",
      "-profile:v", "high", "-level", "4.1", "-force_key_frames", "expr:gte(t,n_forced*4)",
      "-c:a", "aac", "-b:a", "192k", "-ac", "2", "-af", "aresample=async=1000",
      "-f", "hls", "-hls_time", "4", "-hls_list_size", "12",
      "-hls_flags", "delete_segments+append_list+omit_endlist",
      "-hls_segment_filename", path.join(dir, "seg%05d.ts"), playlist,
    ]

    for (const [otherKey, other] of encodings) {
      if (otherKey === key || other.itemId !== channel.Id || other.exited) continue
      other.child?.kill()
      encodings.delete(otherKey)
      discard(other.dir)
    }

    tunarrTrace(`ffmpeg start channel=${channel.Id} input=${redacted(input)}`)
    const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] })
    const encoding: Encoding = { key, itemId: channel.Id, dir, playlist, child, stderr: "", exited: false, lastUsed: Date.now() }
    child.stderr?.on("data", (chunk: Buffer) => {
      encoding.stderr = (encoding.stderr + chunk.toString()).slice(-4000)
    })
    child.on("error", (error) => {
      encoding.stderr = error.message
      encoding.exited = true
    })
    child.on("close", () => {
      encoding.exited = true
      if (process.env.TUVO_TUNARR_DEBUG) {
        const last = encoding.stderr.split(/\r?\n/).filter(Boolean).slice(-2).join(" | ")
        tunarrTrace(`ffmpeg exited channel=${channel.Id}${last ? ": " + last : ""}`)
      }
    })
    encodings.set(key, encoding)

    // A player is waiting on this request, and its HTTP read timeout is shorter than a cold
    // Tunarr channel takes to produce its first segment. So the wait is capped: whatever has been
    // written by then is answered, and an empty playlist is served as a live one that has not
    // filled yet. The player reloads it, exactly as it would any live playlist.
    const started = Date.now()
    const deadline = started + 1_500
    while (Date.now() < deadline) {
      const text = await fs.readFile(playlist, "utf8").catch(() => "")
      if (text.includes("#EXTINF")) {
        tunarrTrace(`ffmpeg first segment channel=${channel.Id} after ${Date.now() - started}ms`)
        return encoding
      }
      if (encoding.exited) throw new Error(encoding.stderr || "ffmpeg stopped before the first Tunarr segment was written.")
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    if (encoding.exited) throw new Error(encoding.stderr || "ffmpeg stopped before the first Tunarr segment was written.")
    tunarrTrace(`ffmpeg still warming up channel=${channel.Id} after ${Date.now() - started}ms`)
    return encoding
  }

  function rewriteTunarrPlaylist(text: string, channelId: string, key: string, apiKey: string) {
    const prefix = "/Tunarr/Transcode/" + encodeURIComponent(channelId) + "/hls/" + key + "/"
    const suffix = apiKey ? "?api_key=" + encodeURIComponent(apiKey) : ""
    return text.split("\n").map((line) => {
      const trimmed = line.trim()
      if (!trimmed) return line
      if (trimmed.startsWith("#")) return line
      return prefix + trimmed + suffix
    }).join("\n")
  }

  /** Segment URIs are written relative to this playlist, so the client resolves them where it found it. */
  function rewritePlaylist(text: string, key: string, apiKey: string) {
    const suffix = apiKey ? `?api_key=${encodeURIComponent(apiKey)}` : ""
    return text
      .split("\n")
      .map((line) => {
        const trimmed = line.trim()
        if (!trimmed) return line
        // A fragmented MP4 playlist names its initialization segment in a tag, not on a line of
        // its own. A player resolves an unrewritten URI against the playlist's address and asks
        // the server for a path it does not serve.
        if (trimmed.startsWith("#EXT-X-MAP:")) {
          return line.replace(/URI="([^"]+)"/, (_match, value: string) => `URI="hls/${key}/${value}${suffix}"`)
        }
        if (trimmed.startsWith("#")) return line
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
          "cache-control": ["index.html", "tuvo-update.json", "tuvo.apk"].includes(path.basename(file))
            ? "no-store"
            : "public, max-age=600",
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

  /**
   * Where a Live TV request stopped, for when a player on the television refuses a channel and the
   * ordinary log says nothing. Written only with TUVO_TUNARR_DEBUG=1, so a normal server run never
   * mentions it, and the player's key is blanked from every address before it is logged.
   */
  const tunarrTrace = (message: string) => {
    if (process.env.TUVO_TUNARR_DEBUG) log("[tunarr] " + message)
  }
  const redacted = (value: string) => value.replace(/([?&]api_key=)[^&]*/g, "$1…")

  async function handle(req: IncomingMessage, res: ServerResponse) {
    viewer.enterWith("")
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`)
    // The web app can be reached through a /jf prefix as well, which is what the desktop dev
    // server uses; the same routes answer either way.
    if (url.pathname.startsWith("/jf/")) url.pathname = url.pathname.slice(3)
    // An app built before the rename still asks for the old route prefix; the same routes answer either way.
    if (url.pathname.startsWith(LEGACY_PREFIX.route)) url.pathname = `/tuvo/${url.pathname.slice(LEGACY_PREFIX.route.length)}`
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
        version: TUVO_PRODUCT_VERSION,
        config: () => options.store!.config(),
        persist: (next) => options.store!.save(next),
        apply,
        // Booleans only: the key itself never leaves the server.
        tmdb: () => {
          const environment = Boolean(tmdbKeyFromEnvironment())
          const saved = Boolean((options.store?.config().tmdbApiKey || "").trim())
          return { configured: environment || saved || Boolean(BUILTIN_TMDB_KEY), saved, fromEnvironment: environment }
        },
        groups: {
          films: () =>
            [...library.entries.values()]
              .filter((entry) => entry.item.Type === "Movie")
              .map((entry) => ({ Id: entry.item.Id, Name: entry.item.Name, Year: entry.item.ProductionYear }))
              .sort((a, b) => a.Name.localeCompare(b.Name)),
          names: async () => (await collectionIndex()).collections.map((entry) => entry.name),
          overrides: () => collections.overrides(),
          set: (filmId: string, name: string | null) => collections.setOverride(filmId, name),
        },
        fanart: () => {
          const environment = Boolean(fanartKeyFromEnvironment())
          const saved = Boolean((options.store?.config().fanartApiKey || "").trim())
          return { configured: environment || saved || Boolean(BUILTIN_FANART_KEY), saved, fromEnvironment: environment }
        },
        openSubtitles: () => {
          const config = options.store?.config()
          const saved = Boolean((config?.openSubtitlesApiKey || "").trim())
          return {
            configured: saved,
            saved,
            hasLogin: Boolean(config?.openSubtitlesUser && config?.openSubtitlesPassword),
            user: config?.openSubtitlesUser || "",
          }
        },
        scan: () => scanJob.state(),
        skip: {
          series: () =>
            [...library.entries.values()]
              .filter((entry) => entry.item.Type === "Series")
              .map((entry) => ({ Id: entry.item.Id, Name: entry.item.Name, Skip: skips.forSeries(entry.item.Id) }))
              .sort((a, b) => a.Name.localeCompare(b.Name)),
          save: async (seriesId: string, range: SkipRange) => {
            await skips.setSeries(seriesId, range)
          },
        },
        startScan,
        cancelScan: () => scanJob.cancel(),
        stats,
        port: () => boundPort || Number(options.port) || 8096,
        host: () => boundHost || options.host || "127.0.0.1",
        launcher: () => options.launcher ?? path.join(process.cwd(), "Tuvo Server.vbs"),
        asset: assetUrl,
        log,
        updateAvailable: async () => {
          if (!isInstalledTrayServer()) return null
          const launcher = options.launcher ?? path.join(process.cwd(), "Tuvo Server.vbs")
          const updater = path.join(path.dirname(launcher), "tray", "tuvo-update.ps1")
          try {
            await fs.access(updater)
          } catch {
            return null
          }
          const manifest = await fetchUpdateManifest()
          const update = manifest?.server
          return update && isNewerProductVersion(update.version, TUVO_PRODUCT_VERSION) ? update : null
        },
        installUpdate: async (update: UpdateArtifact) => {
          if (!isInstalledTrayServer()) throw new Error("Windows updates are available from the TUVO SERVER tray build.")
          const launcher = options.launcher ?? path.join(process.cwd(), "Tuvo Server.vbs")
          const updater = path.join(path.dirname(launcher), "tray", "tuvo-update.ps1")
          const child = spawn(
            "powershell.exe",
            [
              "-NoProfile",
              "-ExecutionPolicy",
              "Bypass",
              "-File",
              updater,
              "-Url",
              update.downloadUrl,
              "-Version",
              update.version,
              "-Sha256",
              update.sha256,
              "-Size",
              String(update.size),
            ],
            { detached: true, windowsHide: true, stdio: "ignore" },
          )
          await new Promise<void>((resolve, reject) => {
            child.once("spawn", resolve)
            child.once("error", reject)
          })
          child.unref()
        },
        requestShutdown: options.requestShutdown ?? (() => {}),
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
        ProductName: "TUVO SERVER",
      })
      return
    }

    if (url.pathname === "/System/Ping") {
      sendText(res, 200, "Pong")
      return
    }

    const featureBaseUrl = () => {
      const publicUrl = options.store?.config().remoteAccess?.publicUrl?.trim()
      if (publicUrl) return publicUrl.replace(/\/+$/, "")
      const addresses = serverAddresses(boundHost, boundPort)
      return (addresses.network[0] || addresses.localUrl).replace(/\/+$/, "")
    }
    const featureLibraries = (): FeatureLibrary[] =>
      library.libraries.map((entry) => ({
        Id: entry.item.Id,
        Name: entry.item.Name,
        CollectionType: entry.item.CollectionType,
      }))

    // The invitation page is public: the signed single-use token in the address is the credential.
    if (url.pathname.startsWith("/invite/") && options.store) {
      await handleInvite(req, res, url, method, {
        store: options.store,
        ffmpeg,
        baseUrl: featureBaseUrl,
        libraries: featureLibraries,
        log,
      })
      return
    }

    if (url.pathname === "/Users/Public") {
      const config = options.store?.config()
      if (!config) {
        sendJson(res, 200, [user()])
        return
      }
      sendJson(
        res,
        200,
        allUsers(config).map((entry) => ({
          Id: entry.id,
          Name: entry.name,
          HasPassword: entry.hasPassword,
          HasPin: entry.hasPin,
          PrimaryImageTag: avatarTags.get(entry.id),
        })),
      )
      return
    }

    // A profile picture is shown on the sign-in screen, before anyone has signed in.
    {
      const picture = /^\/Users\/([0-9a-f]{32}|[0-9a-f]{24})\/Images\/Primary$/i.exec(url.pathname)
      if (picture && method === "GET") {
        const file = await avatarFile(picture[1].toLowerCase())
        if (!file) {
          notFound(res)
          return
        }
        const bytes = await fs.readFile(file)
        res.writeHead(200, {
          "Content-Type": pictureType(bytes) || "image/jpeg",
          "Content-Length": bytes.length,
          "Cache-Control": url.searchParams.has("tag") ? "public, max-age=86400" : "no-cache",
        })
        res.end(bytes)
        return
      }
    }

    if (url.pathname === "/Users/AuthenticateByName" && method === "POST") {
      const body = await readJson(req)
      const name = String(body.Username || body.username || "").trim()
      const given = String(body.Pw || body.Password || body.password || "")
      const found = options.store
        ? verifyUser(options.store.config(), name, given)
        : name.toLowerCase() === userName.toLowerCase() && verifyGiven(given)
          ? { id: userId, name: userName }
          : null
      if (!found) {
        sendJson(res, 401, { Message: "That username or password is not correct." })
        return
      }
      viewer.enterWith(found.id)
      const token = randomBytes(16).toString("hex")
      store.addToken(token, found.id)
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
    viewer.enterWith(tokenUser)

    {
      const upload = /^\/Users\/([0-9a-f]{24,32})\/Images\/Primary$/i.exec(url.pathname)
      if (upload && (method === "POST" || method === "DELETE")) {
        const target = upload[1].toLowerCase()
        // Anyone changes their own picture; the owner changes anyone's.
        if (target !== tokenUser && tokenUser !== userId) {
          sendJson(res, 403, { Message: "You can only change your own picture." })
          return
        }
        const existing = await avatarFile(target)
        if (method === "DELETE") {
          if (existing) await fs.rm(existing, { force: true })
          avatarTags.delete(target)
          sendJson(res, 200, { ok: true })
          return
        }
        let bytes: Buffer
        try {
          bytes = await readBytes(req, 3 * 1024 * 1024)
        } catch (error) {
          sendJson(res, 413, { Message: error instanceof Error ? error.message : "That picture is too large." })
          return
        }
        const kind = pictureType(bytes)
        if (!kind) {
          sendJson(res, 400, { Message: "Choose a JPEG, PNG or WebP picture." })
          return
        }
        if (existing) await fs.rm(existing, { force: true })
        const extension = kind === "image/png" ? "png" : kind === "image/webp" ? "webp" : "jpg"
        await fs.writeFile(path.join(avatarDir, `${target}.${extension}`), bytes)
        avatarTags.set(target, String(Date.now()))
        sendJson(res, 200, { ok: true, tag: avatarTags.get(target) })
        return
      }
    }

    if (url.pathname.startsWith("/tuvo/features") && options.store) {
      if (tokenUser !== userId) {
        sendJson(res, 403, { Message: "Only the server owner can change these settings." })
        return
      }
      await handleFeatures(req, res, url, method, {
        store: options.store,
        ffmpeg,
        baseUrl: featureBaseUrl,
        libraries: featureLibraries,
        renameOwner: (name) => apply({ userName: name }),
        log,
      })
      return
    }

    if (parts[0] === "Live" && parts[1] === "Stream" && parts[2] && options.store) {
      const channel = liveChannel(options.store.config(), decodeURIComponent(parts[2]))
      if (!channel) {
        notFound(res)
        return
      }
      if (!canWatchLiveTv(options.store.config(), viewerId())) {
        sendJson(res, 403, { Message: "Live TV is not enabled for this profile." })
        return
      }
      const requested = q("resource")
      let target: URL
      try {
        target = new URL(requested || channel.streamUrl)
        const allowed = new URL(channel.streamUrl)
        if (!["http:", "https:"].includes(target.protocol) || target.origin !== allowed.origin) {
          throw new Error("Invalid live stream resource.")
        }
      } catch {
        sendJson(res, 400, { Message: "Invalid live stream resource." })
        return
      }
      const controller = new AbortController()
      res.once("close", () => controller.abort())
      try {
        const headers: Record<string, string> = {}
        if (typeof req.headers.range === "string") headers.range = req.headers.range
        const upstream = await fetch(target, { headers, signal: controller.signal })
        const contentType = upstream.headers.get("content-type") || ""
        const isPlaylist = target.pathname.toLowerCase().endsWith(".m3u8") || contentType.toLowerCase().includes("mpegurl")
        if (isPlaylist) {
          const text = await upstream.text()
          const key = q("api_key")
          const suffix = key ? "&api_key=" + encodeURIComponent(key) : ""
          const rewritten = text.split(/\r?\n/).map((line) => {
            const trim = line.trim()
            const wrap = (value: string) => {
              try {
                const child = new URL(value, target)
                if (child.origin !== target.origin) return value
                return `/Live/Stream/${encodeURIComponent(channel.id)}?resource=${encodeURIComponent(child.toString())}${suffix}`
              } catch {
                return value
              }
            }
            if (!trim) return line
            if (!trim.startsWith("#")) return wrap(trim)
            return line.replace(/URI="([^"]+)"/g, (_match, value: string) => 'URI="' + wrap(value) + '"')
          }).join("\n")
          res.writeHead(upstream.status, {
            "content-type": contentType || "application/vnd.apple.mpegurl",
            "cache-control": "no-store",
          })
          res.end(rewritten)
          return
        }
        res.writeHead(upstream.status, {
          "content-type": contentType || "video/mp2t",
          "cache-control": "no-store",
          ...(upstream.headers.get("content-length") ? { "content-length": upstream.headers.get("content-length") as string } : {}),
        })
        if (upstream.body) {
          Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res)
        } else {
          res.end()
        }
      } catch (error) {
        if (!res.headersSent) {
          sendJson(res, 502, { Message: error instanceof Error ? error.message : "The live stream could not be read." })
        } else {
          res.end()
        }
      }
      return
    }

    if (parts[0] === "Tunarr" && parts[1] === "Stream" && parts[2] && options.store) {
      const config = options.store.config()
      if (!canWatchLiveTv(config, viewerId())) {
        sendJson(res, 403, { Message: "Live TV is not enabled for this profile." })
        return
      }
      const channel = await tunarrChannel(config, decodeURIComponent(parts[2])).catch(() => null)
      const upstreamUrl = channel?.TunarrStreamUrl
      if (!channel || !upstreamUrl) {
        tunarrTrace(`stream channel=${parts[2]} not found: no channel or no stream address`)
        notFound(res)
        return
      }
      const requested = q("resource")
      tunarrTrace(
        `stream channel=${channel.Id} request=${redacted(url.pathname + url.search)} resource=${requested ? redacted(requested) : "the channel's own address"}`,
      )
      let target: URL
      try {
          target = new URL(requested || upstreamUrl)
        const allowed = new URL(upstreamUrl)
        if (!["http:", "https:"].includes(target.protocol) || target.origin !== allowed.origin) throw new Error("Invalid Tunarr stream resource.")
      } catch {
        sendJson(res, 400, { Message: "Invalid Tunarr stream resource." })
        return
      }
      const controller = new AbortController()
      res.once("close", () => controller.abort())
      try {
        const headers: Record<string, string> = {}
        if (typeof req.headers.range === "string") headers.range = req.headers.range
        const upstream = await fetch(target, { headers, signal: controller.signal })
        const contentType = upstream.headers.get("content-type") || ""
        const isPlaylist = target.pathname.toLowerCase().endsWith(".m3u8") || contentType.toLowerCase().includes("mpegurl")
        tunarrTrace(`stream channel=${channel.Id} upstream status=${upstream.status} type=${contentType || "none"} playlist=${isPlaylist}`)
        if (isPlaylist) {
          const text = await upstream.text()
          // The player's key travels on the rewritten addresses too: a player that authenticates by
          // query rather than by header would otherwise be refused the variant and its segments.
          const key = q("api_key")
          const suffix = key ? "&api_key=" + encodeURIComponent(key) : ""
          const rewritten = text.split(/\r?\n/).map((line) => {
            const trim = line.trim()
            const wrap = (value: string) => {
              try {
                const child = new URL(value, target)
                if (child.origin !== target.origin) return value
                // The child keeps its own file name so a player that sniffs the container from the
                // extension (ffmpeg and VLC do) still recognises a segment or a playlist.
                const name = path.posix.basename(child.pathname) || "stream"
                return (
                  "/Tunarr/Stream/" +
                  encodeURIComponent(channel.Id) +
                  "/" +
                  encodeURIComponent(name) +
                  "?resource=" +
                  encodeURIComponent(child.toString()) +
                  suffix
                )
              } catch {
                return value
              }
            }
            if (!trim) return line
            if (!trim.startsWith("#")) return wrap(trim)
            return line.replace(/URI="([^"]+)"/g, (_match, value: string) => 'URI="' + wrap(value) + '"')
          }).join("\n")
          tunarrTrace(`stream channel=${channel.Id} playlist answered: ${rewritten.length} bytes`)
          res.writeHead(upstream.status, { "content-type": contentType || "application/vnd.apple.mpegurl", "cache-control": "no-store" })
          res.end(rewritten)
          return
        }
        const outgoing: Record<string, string> = {}
        for (const name of ["content-type", "content-length", "content-range", "accept-ranges", "cache-control"]) {
          const value = upstream.headers.get(name)
          if (value) outgoing[name] = value
        }
        tunarrTrace(
          `stream channel=${channel.Id} body answered: status=${upstream.status} length=${outgoing["content-length"] || "unknown"}`,
        )
        res.writeHead(upstream.status, outgoing)
        if (upstream.body) {
          // A player that stops a segment mid-flight aborts the upstream request, and the body it
          // was reading then fails. Without this the whole server dies with the viewer's choice.
          const body = Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream)
          body.on("error", () => res.destroy())
          res.on("close", () => body.destroy())
          body.pipe(res)
        } else res.end()
      } catch (error) {
        tunarrTrace(`stream channel=${channel.Id} failed: ${error instanceof Error ? error.message : String(error)}`)
        if (!res.headersSent) sendJson(res, 502, { Message: error instanceof Error ? error.message : "Tunarr stream could not be reached." })
        else res.end()
      }
      return
    }

    if (parts[0] === "Tunarr" && parts[1] === "Transcode" && parts[2] && options.store) {
      const channel = await tunarrChannel(options.store.config(), decodeURIComponent(parts[2])).catch(() => null)
      if (!channel) {
        notFound(res)
        return
      }
      if (parts[3] === "master.m3u8") {
        tunarrTrace(`transcode master channel=${channel.Id} request=${redacted(url.pathname + url.search)}`)
        const encoding = await ensureTunarrEncoding(channel).catch((error: Error) => {
          log("Tunarr playback transcode failed for " + channel.Name + ": " + error.message)
          tunarrTrace(`transcode master channel=${channel.Id} failed: ${error.message}`)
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
          tunarrTrace(
            `transcode master channel=${channel.Id} answered with no segments yet (ffmpeg running=${!encoding.exited})`,
          )
          // The channel is still warming up: a live playlist with nothing in it yet is a valid
          // answer, and the player reloads it instead of reporting a failed playback.
          sendText(
            res,
            200,
            "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n",
            "application/vnd.apple.mpegurl",
          )
          return
        }
        tunarrTrace(
          `transcode master channel=${channel.Id} answered with segments=${(text.match(/#EXTINF/g) || []).length} running=${!encoding.exited}`,
        )
        sendText(res, 200, rewriteTunarrPlaylist(text, channel.Id, encoding.key, q("api_key")), "application/vnd.apple.mpegurl")
        return
      }
      if (parts[3] === "hls" && parts[4] && parts[5] && /^seg\d+\.ts$/.test(parts[5])) {
        const encoding = encodings.get(parts[4])
        if (!encoding || encoding.itemId !== channel.Id) {
          tunarrTrace(`transcode segment channel=${channel.Id} ${parts[5]} refused: no encoding ${parts[4]}`)
          notFound(res)
          return
        }
        encoding.lastUsed = Date.now()
        await serveFile(req, res, path.join(encoding.dir, parts[5]), "video/mp2t")
        tunarrTrace(`transcode segment channel=${channel.Id} ${parts[5]} status=${res.statusCode}`)
        return
      }
      notFound(res)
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
    if (parts[0] === "tuvo" && parts[1] === "person" && parts[2] && method === "GET") {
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

    if (parts[0] === "tuvo" && parts[1] === "meta") {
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

      if ((parts[3] === "match" || parts[3] === "unmatch") && method === "POST" && tokenUser !== userId) {
        sendJson(res, 403, { Message: "Only the server owner can change matches." })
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
        // A match is what makes a wordmark possible for a title: the titles that still have none
        // are asked for one now, so the page the viewer opens after identifying a show is drawn
        // with the show's logo rather than its name.
        void libraryMeta.warmLogos()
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
     * Subtitle search for one title, and saving a chosen one beside its video. A saved file is picked
     * up by the library's folder watch like any other sidecar subtitle.
     */
    if (parts[0] === "tuvo" && parts[1] === "subtitles" && parts[2]) {
      const entry = library.entries.get(parts[2])
      if (!entry || !canSeeEntry(entry) || !entry.file) {
        notFound(res)
        return
      }
      const config = options.store?.config()
      const apiKey = (config?.openSubtitlesApiKey || "").trim()
      if (!apiKey) {
        sendJson(res, 200, { configured: false, results: [] })
        return
      }
      const creds = { apiKey, username: config?.openSubtitlesUser, password: config?.openSubtitlesPassword }
      try {
        if (method === "GET") {
          const item = entry.item
          const isEpisode = item.Type === "Episode"
          const ids = item.ProviderIds || {}
          const results = await searchSubtitles(creds, {
            title: (isEpisode ? item.SeriesName : item.Name) || item.Name || "",
            year: isEpisode ? undefined : item.ProductionYear,
            tmdbId: isEpisode ? undefined : ids.Tmdb || ids.tmdb,
            imdbId: ids.Imdb || ids.imdb,
            season: isEpisode ? item.ParentIndexNumber ?? 1 : undefined,
            episode: isEpisode ? item.IndexNumber : undefined,
            language: q("language") || "en",
            movieHash: (await movieHash(entry.file)) || undefined,
          })
          // Made for this exact file first; then closest to its name, camera recordings last.
          const words = (text: string) => new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1))
          const mine = words(path.basename(entry.file, path.extname(entry.file)))
          const score = (name: string) =>
            [...words(name)].filter((word) => mine.has(word)).length - (/\b(cam|hdcam|ts|telesync|hdts)\b/i.test(name) ? 20 : 0)
          results.sort(
            (a, b) =>
              Number(b.exactMatch) - Number(a.exactMatch) ||
              Number(a.aiTranslated) - Number(b.aiTranslated) ||
              score(b.release || b.name) - score(a.release || a.name) ||
              b.downloads - a.downloads,
          )
          // Say when the file already carries subtitles in the language asked for.
          const wanted = (q("language") || "en").slice(0, 2).toLowerCase()
          const names: Record<string, string[]> = { en: ["eng", "en"], es: ["spa", "es"], fr: ["fre", "fra", "fr"], de: ["ger", "deu", "de"], it: ["ita", "it"], pt: ["por", "pt"], ja: ["jpn", "ja"], ko: ["kor", "ko"], zh: ["chi", "zho", "zh"] }
          const codes = names[wanted] || [wanted]
          const have = entry.streams.some((stream) => stream.Type === "Subtitle" && codes.includes((stream.Language || "").toLowerCase())) ||
            entry.subtitles.some((subtitle) => codes.includes(subtitle.language.toLowerCase()))
          sendJson(res, 200, { configured: true, results, alreadyHas: have })
          return
        }
        if (method === "POST") {
          const body = await readJson(req)
          const language = String(body.language || "en")
          const { text, remaining } = await downloadSubtitle(creds, Number(body.fileId))
          const target = path.join(path.dirname(entry.file), sidecarName(path.basename(entry.file, path.extname(entry.file)), language))
          await fs.writeFile(target, text, "utf8")
          log(`Saved subtitle ${path.basename(target)}`)
          sendJson(res, 200, { ok: true, file: path.basename(target), remaining })
          return
        }
      } catch (error) {
        const status = error instanceof SubtitleError ? error.status : 500
        sendJson(res, status, { message: error instanceof Error ? error.message : "Subtitle search failed." })
        return
      }
    }

    /**
     * Metadata and artwork management: the library-wide overview, one page of titles, and the
     * corrections and choices made against a single title. Every answer here reads the library and
     * the two stores beside it; nothing in this block writes to a media file or to watch history.
     */
    if (parts[0] === "tuvo" && parts[1] === "manage") {
      if (tokenUser !== userId) {
        sendJson(res, 403, { Message: "Only the server owner can change metadata and artwork." })
        return
      }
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
      const config = options.store?.config()
      const items = libraries
        .filter((entry) => !config || canViewLibrary(config, viewerId(), entry.item.Id))
        .map(view)
      if (config && liveTvConfigured(config) && canWatchLiveTv(config, viewerId())) {
        items.push(tunarrLibrary() as MediaItem)
      }
      sendJson(res, 200, { Items: items, TotalRecordCount: items.length })
      return
    }

    if (parts[0] === "Users" && parts[2] === "Items") {
      if (parts[3] === "Resume") {
        const pool = visibleEntries().filter((entry) => {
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
        const pool = visibleEntries()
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
        const all = q("All") === "1"
        const asked = Number(q("Limit"))
        const limit = all
          ? Number.MAX_SAFE_INTEGER
          : Number.isFinite(asked) && asked > 0
            ? Math.min(Math.floor(asked), WORTH_LIMIT)
            : WORTH_LIMIT
        const exclude = new Set(
          q("ExcludeIds")
            .split(",")
            .map((value) => value.trim())
            .filter(Boolean),
        )
        if (!all) {
          for (const entry of visibleEntries()) {
            if (entry.item.Type !== "Movie") continue
            const data = userDataOf(entry)
            if (data.PlaybackPositionTicks && !data.Played) exclude.add(entry.item.Id)
          }
        }
        const seed = q("Seed") || `${Date.now().toString(36)}:${Math.random().toString(36).slice(2)}`
        const personalRatings = new Map<string, number>()
        for (const entry of visibleEntries()) {
          const rating = personalRatingOf(entry)
          if (rating != null) personalRatings.set(entry.item.Id, rating)
        }
        const shelf = selectWorth(await worthFilms(), { seed, limit, exclude, all, personalRatings })
        const items = shelf.picks
          .filter((pick) => canSeeEntry(pick.entry))
          .map((pick) => ({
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
      if (parts[4] === "Rating" && parts[3]) {
        const entry = library.entries.get(parts[3]) || (await collectionIndex()).entries.get(parts[3])
        if (!entry || !canSeeEntry(entry)) {
          notFound(res)
          return
        }
        const body = method === "POST" ? await readJson(req) : {}
        const raw = method === "DELETE" ? null : q("rating") || body.rating
        if (method !== "DELETE" && (raw === null || raw === undefined || raw === "")) {
          sendJson(res, 400, { Message: "Choose a rating from 1 to 10." })
          return
        }
        let value: number | null = null
        if (method !== "DELETE") {
          const asked = Number(raw)
          if (!Number.isFinite(asked) || asked < 1 || asked > 10) {
            sendJson(res, 400, { Message: "Choose a rating from 1 to 10." })
            return
          }
          value = Math.round(asked * 2) / 2
        }
        const data = { ...store.get(viewerId(), entry.item.Id) }
        if (value === null) {
          delete data.Rating
          data.RatingCleared = true
        } else {
          data.Rating = value
          data.RatingCleared = false
        }
        store.set(viewerId(), entry.item.Id, data)
        const config = options.store?.config()
        if (config && value !== null && viewerId() === ownerId(config) && featureConfig(config).sharing.syncRatingsToNfo) {
          await writeNfoUserRating(entry, value).catch(() => false)
        }
        if (config && value === null && viewerId() === ownerId(config) && featureConfig(config).sharing.syncRatingsToNfo) {
          await writeNfoUserRating(entry, null).catch(() => false)
        }
        const summary = ratingSummaryOf(entry)
        sendJson(res, 200, {
          ok: true,
          UserRating: value,
          ServerAverageRating: summary?.average,
          ServerRatingCount: summary?.count || 0,
        })
        return
      }
      const itemId = parts[3]
      if (!itemId) {
        sendJson(res, 200, await queryItems(url))
        return
      }
      const recorded = options.store
        ? featureConfig(options.store.config()).liveTv.recordings.find((recording) => recording.id === itemId)
        : null
      if (recorded) {
        if (parts[4] === "PlaybackInfo" && method === "POST") {
          const source = publicRecording(recorded).MediaSources[0]
          if (!source) {
            notFound(res)
            return
          }
          sendJson(res, 200, { PlaySessionId: randomBytes(16).toString("hex"), MediaSources: [source] })
          return
        }
        sendJson(res, 200, publicRecording(recorded))
        return
      }
      if (options.store && tunarrConfigured(options.store.config())) {
        const channel = await tunarrChannel(options.store.config(), decodeURIComponent(itemId)).catch(() => null)
        if (channel) {
          sendJson(res, 200, { ...publicTunarrChannel(channel), UserData: {} })
          return
        }
      }
      // A collection and the folder that lists them answer to ids the scan never made.
      const entry = library.entries.get(itemId) || (await collectionIndex()).entries.get(itemId)
      if (!entry || !canSeeEntry(entry)) {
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
      if (!entry || !canSeeEntry(entry)) {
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
        const data = { ...store.get(viewerId(), target.item.Id) }
        if (parts[2] === "PlayedItems") {
          data.Played = method === "POST"
          data.PlaybackPositionTicks = 0
          if (method === "POST") data.PlayCount = (data.PlayCount || 0) + 1
        } else {
          data.IsFavorite = method === "POST"
        }
        store.set(viewerId(), target.item.Id, data)
      }
      sendEmpty(res, 204)
      return
    }

    if (parts[0] === "Shows" && parts[1] === "NextUp") {
      const seriesId = q("seriesId") || q("SeriesId")
      const pool = visibleEntries().filter(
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
      const series = library.entries.get(parts[1])
      if (!series || !canSeeEntry(series)) {
        notFound(res)
        return
      }
      const seasons = playableEntries()
        .filter((entry) => entry.item.Type === "Season" && entry.item.SeriesId === parts[1])
        .sort((a, b) => (a.item.IndexNumber || 0) - (b.item.IndexNumber || 0))
      sendJson(res, 200, { Items: seasons.map(view), TotalRecordCount: seasons.length })
      return
    }

    if (parts[0] === "Shows" && parts[1] && parts[2] === "Episodes") {
      const series = library.entries.get(parts[1])
      if (!series || !canSeeEntry(series)) {
        notFound(res)
        return
      }
      // One show's episodes, so the answer can wait for that show's titles: a season page draws
      // them as its rows, and a row that says `S01E03.mkv` is a row that has not been described.
      await libraryMeta.enrichSeries(parts[1]).catch(() => null)
      const seasonId = q("seasonId") || q("SeasonId")
      const episodes = episodesOf(parts[1]).filter((entry) => !seasonId || entry.item.SeasonId === seasonId)
      sendJson(res, 200, { Items: episodes.map(view), TotalRecordCount: episodes.length })
      return
    }

    if (parts[0] === "Items" && parts[1]) {
      const recorded = options.store
        ? featureConfig(options.store.config()).liveTv.recordings.find((recording) => recording.id === decodeURIComponent(parts[1]))
        : null
      if (recorded) {
        if (parts[2] === "PlaybackInfo" && method === "POST") {
          const source = publicRecording(recorded).MediaSources[0]
          if (!source) {
            notFound(res)
            return
          }
          sendJson(res, 200, { PlaySessionId: randomBytes(16).toString("hex"), MediaSources: [source] })
          return
        }
        sendJson(res, 200, publicRecording(recorded))
        return
      }
      if (options.store && tunarrConfigured(options.store.config())) {
        const channel = await tunarrChannel(options.store.config(), decodeURIComponent(parts[1])).catch(() => null)
        if (channel && parts[2] === "PlaybackInfo" && method === "POST") {
          const playSessionId = randomBytes(16).toString("hex")
          const source = channel.MediaSources[0]
          tunarrTrace(
            `playback info channel=${channel.Id} direct=${source.DirectStreamUrl} transcode=/Tunarr/Transcode/${encodeURIComponent(channel.Id)}/master.m3u8 session=${playSessionId}`,
          )
          sendJson(res, 200, {
            PlaySessionId: playSessionId,
            MediaSources: [{
              ...source,
              TranscodingUrl: "/Tunarr/Transcode/" + encodeURIComponent(channel.Id) + "/master.m3u8?PlaySessionId=" + encodeURIComponent(playSessionId),
              TranscodingSubProtocol: "HLS",
            }],
          })
          return
        }
        if (channel && parts[2] === "Images" && parts[3] === "Primary" && channel.TunarrLogo) {
          try {
            const image = await fetch(channel.TunarrLogo, { signal: AbortSignal.timeout(8_000) })
            if (!image.ok) throw new Error("Tunarr logo unavailable")
            const bytes = Buffer.from(await image.arrayBuffer())
            res.writeHead(200, {
              "content-type": image.headers.get("content-type") || "image/jpeg",
              "content-length": bytes.length,
              "cache-control": "public, max-age=3600",
            })
            res.end(bytes)
          } catch {
            notFound(res)
          }
          return
        }
        if (channel && !parts[2]) {
          sendJson(res, 200, { ...publicTunarrChannel(channel), UserData: {} })
          return
        }
      }
      const entry = library.entries.get(parts[1]) || (await collectionIndex()).entries.get(parts[1])
      if (!entry || !canSeeEntry(entry)) {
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
          const data = store.get(viewerId(), film.id)
          if (data.PlaybackPositionTicks && data.Played !== true) exclude.add(film.id)
        }
        const personalRatings = new Map<string, number>()
        for (const film of pool) {
          const rating = personalRatingOf(film.entry)
          if (rating != null) personalRatings.set(film.id, rating)
        }
        const picks = source
          ? selectSimilar(pool, source, { limit, exclude, personalRatings }).filter((pick) => canSeeEntry(pick.entry))
          : []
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
          return collection && canSeeEntry(collection.entry) ? [view(collection.entry)] : []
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
        const boxSet = entry.item.Type === "BoxSet" ? (await collectionIndex()).byId.get(entry.item.Id) || null : null
        if (boxSet && parts[3].toLowerCase() === "logo") {
          const logo = boxSet.tmdbId ? await fanartLogos.cached(boxSet.tmdbId) : null
          if (!logo) {
            notFound(res)
            return
          }
          await serveFile(req, res, logo, "image/png", { cache: url.searchParams.get("tag") ? LOGO_CACHE : ART_CACHE })
          return
        }
        const art = boxSet?.art || null
        await sendImage(req, res, art || entry, url, parts[3])
        return
      }
      if (parts[2] === "Download" && method === "GET") {
        const config = options.store?.config()
        if (config && !permissionsFor(config, viewerId()).downloads) {
          sendJson(res, 403, { Message: "Downloads are not enabled for this profile." })
          return
        }
        if (!entry.file) {
          notFound(res)
          return
        }
        res.setHeader("content-disposition", `attachment; filename="${path.basename(entry.file).replace(/"/g, "")}"`)
        await serveFile(req, res, entry.file, CONTAINER_MIME[entry.item.Container || ""] || "application/octet-stream")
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
        const preferredAudio = preferredAudioIndex(entry.streams, options.store?.config().audioLanguage || "eng")
        // The client advertises HEVC only after checking that this device can decode it. A
        // server with no usable HEVC encoder still falls back to H.264 inside the transcoder.
        const hevc = body.SupportsHevc === true
        const params = new URLSearchParams({
          MediaSourceId: source.Id,
          PlaySessionId: playSessionId,
          StartTimeTicks: String(startTicks),
          DeviceId: String(body.DeviceId || ""),
          VideoCodec: hevc ? "hevc" : "h264",
          AudioCodec: "aac",
          SegmentContainer: hevc ? "mp4" : "ts",
        })
        const maxBitrate = Number(body.MaxStreamingBitrate)
        if (Number.isFinite(maxBitrate) && maxBitrate > 0) {
          params.set("MaxBitrate", String(Math.floor(maxBitrate)))
        }
        const audioIndex = body.AudioStreamIndex == null ? NaN : Number(body.AudioStreamIndex)
        if (Number.isFinite(audioIndex) && audioIndex >= 0) params.set("AudioStreamIndex", String(audioIndex))
        else if (preferredAudio != null) params.set("AudioStreamIndex", String(preferredAudio))
        const subtitleIndex = Number(body.SubtitleStreamIndex)
        if (Number.isFinite(subtitleIndex) && subtitleIndex >= 0) {
          params.set("SubtitleStreamIndex", String(subtitleIndex))
          params.set("SubtitleMethod", "Encode")
        }
        const transcodingUrl = `/Videos/${entry.item.Id}/master.m3u8?${params.toString()}`
        sendJson(res, 200, {
          PlaySessionId: playSessionId,
          MediaSources: [{ ...source, DefaultAudioStreamIndex: preferredAudio ?? source.DefaultAudioStreamIndex, TranscodingUrl: transcodingUrl }],
        })
        return
      }
      if (entry.item.Type === "Episode" && entry.item.SeriesId) {
        await libraryMeta.enrichSeries(entry.item.SeriesId).catch(() => null)
      }
      sendJson(res, 200, view(entry))
      return
    }

    if (parts[0] === "LiveTv") {
      const config = options.store?.config()
      if (!config) {
        sendJson(res, 200, { Items: [], TotalRecordCount: 0 })
        return
      }
      // Recordings survive their source being removed, so this surface must work even when no
      // tuner or playlist is configured.
      if (parts[1] === "Recordings") {
        if (!canWatchLiveTv(config, viewerId())) {
          sendJson(res, 403, { Message: "Live TV is not enabled for this profile." })
          return
        }
        if (parts[2] && parts[3] === "stream") {
          const recording = featureConfig(config).liveTv.recordings.find((entry) => entry.id === decodeURIComponent(parts[2]))
          if (!recording?.file) {
            notFound(res)
            return
          }
          await serveFile(req, res, recording.file, "video/mp2t")
          return
        }
        const items = featureConfig(config).liveTv.recordings.map(publicRecording)
        sendJson(res, 200, { Items: items, TotalRecordCount: items.length })
        return
      }
      if (!liveTvConfigured(config)) {
        sendJson(res, 200, { Items: [], TotalRecordCount: 0 })
        return
      }
      if (!canWatchLiveTv(config, viewerId())) {
        sendJson(res, 403, { Message: "Live TV is not enabled for this profile." })
        return
      }
      try {
        const managed = liveChannels(config)
        const tunarr = managed.length > 0 ? [] : await tunarrChannels(config)
        if (parts[1] === "Channels") {
          const items = managed.length > 0 ? managed.map(publicLiveChannel) : tunarr.map(publicTunarrChannel)
          sendJson(res, 200, { Items: items, TotalRecordCount: items.length })
          return
        }
        if (parts[1] === "Programs" || parts[1] === "Guide") {
          const start = Date.parse(q("MinEndDate")) || 0
          const end = Date.parse(q("MaxStartDate")) || Number.MAX_SAFE_INTEGER
          const ids = new Set(q("channelIds").split(",").filter(Boolean))
          const managedPrograms = managed.length > 0 ? await livePrograms(config) : []
          const programs = managedPrograms.length > 0
            ? enrichGuidePrograms(
                managedPrograms,
                library.entries,
                (item) => libraryMeta.apply(item),
                (seriesId) => libraryMeta.warmSeries(seriesId),
              )
            : enrichGuidePrograms(
                await tunarrPrograms(config, tunarr),
                library.entries,
                (item) => libraryMeta.apply(item),
                (seriesId) => libraryMeta.warmSeries(seriesId),
              )
          if (parts[1] === "Guide") {
            const starts = programs.map((program) => Date.parse(program.StartDate)).filter((at) => Number.isFinite(at))
            const ends = programs.map((program) => Date.parse(program.EndDate)).filter((at) => Number.isFinite(at))
            sendJson(res, 200, {
              Start: starts.length ? new Date(Math.min(...starts)).toISOString() : "",
              End: ends.length ? new Date(Math.max(...ends)).toISOString() : "",
            })
            return
          }
          const items = programs.filter((program) => {
            const begins = Date.parse(program.StartDate)
            const finishes = Date.parse(program.EndDate)
            return finishes >= start && begins <= end && (ids.size === 0 || ids.has(program.ChannelId))
          })
          sendJson(res, 200, { Items: items, TotalRecordCount: items.length })
          return
        }
        sendJson(res, 200, { Items: [], TotalRecordCount: 0 })
      } catch (error) {
        sendJson(res, 502, { Message: error instanceof Error ? error.message : "TUVO could not read the Live TV sources." })
      }
      return
    }

    if (parts[0] === "Genres") {
      // The genres of the titles this viewer can see in a library, with the provider's names. A
      // title the server has not matched has none, so a library that was never matched has no
      // genres to list and the app offers none.
      const parent = q("ParentId") || q("parentId")
      const counts = new Map<string, { name: string; count: number }>()
      for (const film of await worthFilms()) {
        if (!canSeeEntry(film.entry)) continue
        if (parent && !film.entry.ancestors.includes(parent) && film.entry.item.ParentId !== parent) continue
        for (const name of film.genres) {
          const id = genreIdOf(name)
          const seen = counts.get(id)
          if (seen) seen.count += 1
          else counts.set(id, { name, count: 1 })
        }
      }
      const items = [...counts.entries()]
        .map(([id, genre]) => ({ Id: id, Name: genre.name, Type: "Genre", ChildCount: genre.count }))
        .sort((a, b) => a.Name.localeCompare(b.Name))
      sendJson(res, 200, { Items: items, TotalRecordCount: items.length })
      return
    }

    // People are not items in this library: there is no favorite flag on a person, and this server
    // has nothing to answer for one. An empty success is not that answer - a viewer's shelf would
    // read it as "this server knows about people, and you have none", and offer a People category
    // that can never hold anything. A server that cannot answer for people says so, which is what
    // the app reads to offer the category to the servers that can (Jellyfin 10.9 and later) and not
    // to this one.
    if (parts[0] === "Persons") {
      sendJson(res, 404, { Message: "This server does not answer for people." })
      return
    }

    if (parts[0] === "MediaSegments") {
      // Jellyfin's shape: a typed interval per segment, in ticks. The file's own chapters answer,
      // a range set by hand wins for the type it covers, and TheIntroDB fills what is left.
      const entry = library.entries.get(decodeURIComponent(parts[1] || ""))
      if (entry && !canSeeEntry(entry)) {
        notFound(res)
        return
      }
      const range = entry ? skips.forSeries(entry.item.SeriesId) : null
      const fromFile = entry ? segmentsFor(entry.item.Id, entry.durationTicks, entry.chapters || [], range) : []
      const items = entry ? await withIntroDb(entry, fromFile) : fromFile
      sendJson(res, 200, { Items: items, TotalRecordCount: items.length })
      return
    }

    if (parts[0] === "Sessions" && parts[1] === "Playing") {
      const body = await readJson(req)
      const itemId = String(body.ItemId || "")
      const entry = library.entries.get(itemId)
      if (entry) {
        const position = Math.max(0, Number(body.PositionTicks) || 0)
        const runtime = entry.durationTicks
        const data = { ...store.get(viewerId(), itemId) }
        // A player that froze or went black reports the start of the film. Replacing a place the
        // viewer reached a moment ago with that would make Resume start the film over, so a report
        // of "the first three seconds" does not overwrite a place past thirty seconds that was
        // saved in the last two minutes. A real restart advances past three seconds within one
        // progress report and is saved from then on.
        const before = data.PlaybackPositionTicks || 0
        const recent = Date.now() - Date.parse(data.LastPlayedDate || "") < 120_000
        const lostPlace = position < 30_000_000 && before > 300_000_000 && recent
        if (!lostPlace) data.PlaybackPositionTicks = position
        data.LastPlayedDate = new Date().toISOString()
        if (!lostPlace && runtime > 0 && position >= runtime * 0.9) {
          if (!data.Played) data.PlayCount = (data.PlayCount || 0) + 1
          data.Played = true
          data.PlaybackPositionTicks = 0
        }
        store.set(viewerId(), itemId, data)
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
      if (!entry || !canSeeEntry(entry)) {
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
        if (!/^(seg\d+\.ts|seg\d+\.m4s|init\.mp4)$/.test(parts[4])) {
          notFound(res)
          return
        }
        const encoding = encodings.get(parts[3])
        if (encoding) encoding.lastUsed = Date.now()
        const type = parts[4].endsWith(".ts")
          ? "video/mp2t"
          : parts[4] === "init.mp4"
            ? "video/mp4"
            : "video/iso.segment"
        await serveFile(req, res, path.join(cacheDir, "hls", parts[3], parts[4]), type)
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
    lastTouch = Date.now()
    // A failed video request is the one thing the viewer sees as "Playback failed", so keep a trace.
    res.on("finish", () => {
      if (res.statusCode >= 400 && /\/(stream|hls|video|transcode)/i.test(req.url ?? "")) {
        log(`TUVO SERVER: ${res.statusCode} ${req.method} ${(req.url ?? "").split("?")[0]}`)
      }
    })
    handle(req, res).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "The server could not answer."
      log(`TUVO SERVER: ${message}`)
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
  // Listening, and every constant the drawing path reads is in place: the wordmarks the library is
  // missing are fetched and the copies of the ones it has are drawn, in the background. A title
  // opened in the first seconds is then answered from a copy rather than after an encoder.
  warmingReady = true
  void libraryMeta.warmLogos()
  void libraryMeta.load().then(() => libraryMeta.matchNew()).catch(() => null)
  warmLogoCopies()
  // Held back a few minutes after start so the first pages load without the scan beside them.
  setTimeout(looksForSkips, 4 * 60_000).unref()

  // A broadcast that advertises a loopback address is a broadcast no television can use, so the
  // discovery responder only runs when the socket really is reachable, and it names the address the
  // socket bound rather than the one the settings asked for: a host configured as 0.0.0.0 that a
  // hosting shell moved to 127.0.0.1 must not be broadcast to the network.
  const discovery =
    options.discovery && !isLoopbackHost(address.address)
      ? startDiscovery(serverId, serverName, address.port, address.address)
      : null

  const dvr = options.store
    ? startDvr({
        config: () => options.store!.config(),
        save: (next) => options.store!.save(next),
        ffmpeg,
        log,
      })
    : null

  const close = async () => {
    closed = true
    dvr?.()
    // A pass that is drawing a wordmark holds a file an exited server would leave half-written:
    // it is waited for, which is one encoder's worth of time rather than the rest of the list.
    await logoCopiesDone?.catch(() => {})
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
          // Says that a reply on the discovery port is Tuvo's, not another product's that is
          // running on the same computer.
          ProductName: "TUVO SERVER",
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
  const raw = (process.env.TUVO_LIBRARY || "").split(/[;,]/).map((value) => value.trim()).filter(Boolean)
  return raw.length > 0 ? raw : [path.join(process.cwd(), "media")]
}

export async function startFromEnvironment() {
  const port = Number(process.env.TUVO_PORT) || 8096
  const host = process.env.TUVO_HOST || "127.0.0.1"
  const roots = defaultLibraryPaths()
  console.log(`TUVO SERVER: reading ${roots.join(", ")}`)
  const started = await createMediaServer({
    roots,
    host,
    port,
    discovery: process.env.TUVO_DISCOVERY !== "0",
    log: (message) => console.log(message),
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
      console.error(
        `Port ${port} is already in use. Stop whatever is on it, or start with TUVO_PORT=8099 and enter that address in the app.`,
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
  console.log(`${info.ServerName || "TUVO SERVER"} is serving at ${network[0] || localUrl}`)
  console.log(`Library: ${roots.join(", ")}   (rescan: POST /Library/Refresh)`)
  if (network.length === 0) console.log("For a television on the network, start with TUVO_HOST=0.0.0.0")

  const stop = () => {
    void started.close().then(() => process.exit(0))
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
}
