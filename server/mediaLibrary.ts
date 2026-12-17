import { ID_SEEDS } from "../shared/legacyNames"
import { createHash } from "node:crypto"
import { promises as fs } from "node:fs"
import path from "node:path"
import { execFile } from "node:child_process"
import type { ChapterMark } from "./segments"
import { readNfoRatings } from "./nfoRatings"

/**
 * Tuvo's own library: folders of films and shows on this machine, read into the shapes the
 * client already asks a server for. There is no Jellyfin here and no database - the files are the
 * library, and what is on disk at the moment of a scan is what a viewer sees.
 */

export const TICKS = 10_000_000

/**
 * What a scan can find. `BoxSet` is never found on disk: it is the type of a collection this server
 * derives from metadata it already holds (see `collections.ts`), and it is a kind of item the
 * client already draws a page for.
 */
export type MediaKind = "Movie" | "Series" | "Season" | "Episode" | "BoxSet" | "CollectionFolder"

export interface MediaStreamInfo {
  Index: number
  Type: "Video" | "Audio" | "Subtitle"
  Codec?: string
  Language?: string
  DisplayTitle?: string
  Title?: string
  IsDefault?: boolean
  IsForced?: boolean
  IsExternal?: boolean
  BitDepth?: number
  BitRate?: number
  VideoRange?: string
  Profile?: string
  Level?: number
  AverageFrameRate?: number
  Width?: number
  Height?: number
  Channels?: number
  ChannelLayout?: string
  SampleRate?: number
  IsTextSubtitleStream?: boolean
}

export interface MediaSourceInfo {
  Id: string
  Path?: string
  Container?: string
  Size?: number
  SupportsDirectPlay?: boolean
  SupportsDirectStream?: boolean
  SupportsTranscoding?: boolean
  TranscodingUrl?: string | null
  DirectStreamUrl?: string | null
  Bitrate?: number
  DefaultAudioStreamIndex?: number
  DefaultSubtitleStreamIndex?: number
  MediaStreams?: MediaStreamInfo[]
  RunTimeTicks?: number
  TranscodingSubProtocol?: string
  TranscodingContainer?: string
}

export interface UserItemData {
  PlaybackPositionTicks?: number
  PlayedPercentage?: number
  Played?: boolean
  IsFavorite?: boolean
  PlayCount?: number
  LastPlayedDate?: string
  /** This account's own score, 0.5-10. Never merged into an external critic score. */
  Rating?: number
  /** A rating the owner deliberately cleared, so an NFO value does not seed it again. */
  RatingCleared?: boolean
}

export interface MediaItem {
  Id: string
  Name: string
  Type: MediaKind
  MediaType?: "Video"
  CollectionType?: string
  IsFolder?: boolean
  ParentId?: string
  SeriesId?: string
  SeasonId?: string
  SeriesName?: string
  SeasonName?: string
  IndexNumber?: number
  ParentIndexNumber?: number
  ChildCount?: number
  RecursiveItemCount?: number
  ProductionYear?: number
  /** Identifiers Sonarr/Radarr wrote into the NFO or the folder name, when they did. */
  ProviderIds?: Record<string, string>
  /** A person's own synopsis, when the metadata manager has one: the library itself has none. */
  Overview?: string
  /** A person's own release date, for the same reason. */
  PremiereDate?: string
  DateCreated?: string
  RunTimeTicks?: number
  ImageTags?: Record<string, string>
  BackdropImageTags?: string[]
  PrimaryImageAspectRatio?: number
  ParentBackdropItemId?: string
  ParentBackdropImageTags?: string[]
  Container?: string
  Size?: number
  MediaSources?: MediaSourceInfo[]
  MediaStreams?: MediaStreamInfo[]
  Genres?: string[]
  GenreItems?: { Id: string; Name: string }[]
  /** Who appears in this episode alone (guest stars), from the provider. */
  EpisodeCast?: { name: string; role?: string; photo?: string; personId?: string }[]
  People?: { Id?: string; Name?: string; Role?: string; Type?: string }[]
  Studios?: { Id?: string; Name?: string }[]
  Taglines?: string[]
  LocalTrailerCount?: number
  OfficialRating?: string
  /** The external audience score, kept for Jellyfin-compatible clients. */
  CommunityRating?: number
  /** The external critic score, on a ten-point scale. Never a personal rating. */
  CriticRating?: number
  /** The owner's score read from the sidecar, used only to seed the owner's own record. */
  NfoUserRating?: number
  /** Per-viewer convenience fields, filled when the item is sent. */
  UserRating?: number
  ServerAverageRating?: number
  ServerRatingCount?: number
  Status?: string
  UserData?: UserItemData
}

/** One indexed item and the file (or folder art) behind it. */
export interface LibraryEntry {
  item: MediaItem
  /** Every container above this item, nearest first, used for recursive queries. */
  ancestors: string[]
  file?: string
  art: { primary?: string; backdrop?: string; thumb?: string }
  subtitles: { file: string; language: string }[]
  streams: MediaStreamInfo[]
  durationTicks: number
  size: number
  /** The sidecar this title's personal rating is written to, when it has one. */
  nfo?: string
  /** The file's own chapter markers, when it has any, for intro and credits segments. */
  chapters?: ChapterMark[]
}

/** A video the scan found but did not put in the library, and why. */
export interface SkippedFile {
  file: string
  reason: string
}

export interface MediaLibrary {
  libraries: LibraryEntry[]
  entries: Map<string, LibraryEntry>
  /** Every playable entry, in scan order. */
  playable: LibraryEntry[]
  /** Videos the scan found and could not place. Reported, so none of them is lost silently. */
  skipped: SkippedFile[]
  /** Files the scan found but could not read at all. */
  errors: number
}

/**
 * What a scan is doing while it runs. Every number is counted from the work itself: a total is
 * given only once discovery has found the files, so the dashboard never shows an invented
 * percentage.
 */
export interface ScanProgress {
  phase: "discovering" | "probing" | "indexing"
  /** Video files found so far. Grows while the folders are walked. */
  filesFound: number
  /** Files the scan has finished reading. */
  filesProcessed: number
  /** How many files will be read. Null while discovery has not finished counting them. */
  filesTotal: number | null
  /** The file being read at this moment, if one is. */
  currentFile: string | null
  movies: number
  shows: number
  episodes: number
  skipped: number
  errors: number
}

/** The totals one scan produced, compared with the library it replaced. */
export interface ScanCounts {
  movies: number
  shows: number
  episodes: number
  /** Items that were not in the library before. */
  added: number
  /** Items that were already there and whose record changed. */
  updated: number
  skipped: number
  errors: number
}

export interface ScanSummary extends ScanCounts {
  durationMs: number
}

/** Thrown when a scan was asked to stop at a safe boundary. */
export class ScanCancelledError extends Error {
  constructor() {
    super("The scan was cancelled.")
    this.name = "ScanCancelledError"
  }
}

const VIDEO_EXT = new Set([
  ".mp4",
  ".m4v",
  ".mkv",
  ".webm",
  ".mov",
  ".avi",
  ".ts",
  ".m2ts",
  ".mpg",
  ".mpeg",
  ".wmv",
  ".ogv",
  ".3gp",
  ".flv",
])

const SUBTITLE_EXT = new Set([".srt", ".vtt", ".ass", ".ssa"])
const TEXT_SUBTITLE = new Set(["subrip", "srt", "ass", "ssa", "webvtt", "mov_text", "text", "subviewer", "microdvd"])

export const MOVIE_LIBRARY_ID = id(ID_SEEDS.movieLibrary)
export const SHOW_LIBRARY_ID = id(ID_SEEDS.showLibrary)

function id(value: string) {
  return createHash("md5").update(value).digest("hex")
}

function stripExtension(name: string) {
  const extension = path.extname(name)
  return extension ? name.slice(0, -extension.length) : name
}

function clean(value: string) {
  return value
    .replace(/[._]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[-\s]+|[-\s]+$/g, "")
    .replace(/[[({]+\s*$/, "")
    .trim()
}

const EPISODE = /^(.*?)[\s._-]*[sS](\d{1,2})[\s._-]*[eE](\d{1,3})(?:[\s._-]*(.*))?$/
const EPISODE_ALT = /^(.*?)[\s._-]*(\d{1,2})[xX](\d{1,3})(?:[\s._-]*(.*))?$/
const JUNK_TITLE = /^(\d{3,4}p|web|webrip|web-dl|bluray|brrip|hdtv|dvdrip|x264|x265|h264|h265|hevc|av1|aac|ac3|dts|remux)/i

function parseEpisode(fileName: string) {
  const name = clean(stripExtension(fileName))
  const match = EPISODE.exec(name) || EPISODE_ALT.exec(name)
  if (!match) return null
  const title = clean(match[4] || "")
  return {
    show: clean(match[1] || ""),
    season: Number(match[2]),
    episode: Number(match[3]),
    title: title && !JUNK_TITLE.test(title) ? title : "",
  }
}

/** Release-name leftovers that are never part of a film's title: quality, source, codec, group tags. */
const RELEASE_JUNK =
  /(?:^|\s)(?:480p|576p|720p|1080p|1440p|2160p|4k|uhd|blu-?ray|bdrip|brrip|bdremux|webrip|web-?dl|web|hdtv|hdrip|dvdrip|dvdscr|remux|x264|x265|h\.?264|h\.?265|hevc|xvid|divx|hdr10?|dolby|dts|aac|ac3|eac3|atmos|proper|repack|extended|unrated|imax|multi|dual)(?=\s|$)/i

/** A film's title and year, from a file or folder name. */
function parseTitle(value: string) {
  let name = clean(stripExtension(value).replace(/\{(?:tmdb|tvdb|imdb)-[^}]+\}/gi, " "))
  // Tags in brackets, such as [YTS.MX] or [1080p], are not the title; a year in brackets is kept.
  name = clean(name.replace(/\[(?!\s*(?:19|20)\d{2}\s*\])[^\]]*\]/g, " "))
  // Everything from the first quality or codec word on is release text, not the title.
  const junk = RELEASE_JUNK.exec(name)
  if (junk && junk.index > 0) name = clean(name.slice(0, junk.index))
  const years = [...name.matchAll(/\b(19|20)\d{2}\b/g)]
  const last = years[years.length - 1]
  if (last && last.index !== undefined && last.index > 0) {
    const title = clean(name.slice(0, last.index))
    if (title) return { title, year: Number(last[0]) }
  }
  return { title: name, year: undefined as number | undefined }
}

const PROVIDER_TAG = /\{(tmdb|tvdb|imdb)-([^}]+)\}/gi

/** The provider ids a Sonarr/Radarr folder or file name carries, e.g. `{tmdb-12345}`. */
function providerIdsFromName(value: string) {
  const ids: Record<string, string> = {}
  for (const match of value.matchAll(PROVIDER_TAG)) {
    const id = match[2].trim()
    if (id) ids[match[1].toLowerCase()] = id
  }
  return ids
}

/** The provider ids an NFO carries: `<tmdbid>`, `<tvdbid>` and `<imdbid>`. */
function providerIdsFromNfo(text: string) {
  const ids: Record<string, string> = {}
  for (const [tag, key] of [["tmdbid", "tmdb"], ["tvdbid", "tvdb"], ["imdbid", "imdb"]] as const) {
    const found = new RegExp(`<${tag}>\\s*([^<\\s]+)\\s*</${tag}>`, "i").exec(text)
    if (found) ids[key] = found[1].trim()
  }
  return ids
}

/**
 * The ids a library already carries: the tags in its folder or file name, then the NFO beside the
 * media. A missing or unreadable NFO is not an error - most libraries have none - and an id is
 * kept exactly as written; the matcher validates it.
 */
async function localProviderIds(dir: string, names: string[], nfos: string[]) {
  const ids: Record<string, string> = {}
  for (const name of names) Object.assign(ids, providerIdsFromName(name))
  for (const nfo of nfos) {
    try {
      Object.assign(ids, providerIdsFromNfo(await fs.readFile(path.join(dir, nfo), "utf8")))
    } catch {
      // No NFO, or one that cannot be read: the folder tags are still enough.
    }
  }
  return Object.keys(ids).length > 0 ? ids : undefined
}

function containerOf(file: string) {
  const extension = path.extname(file).toLowerCase().replace(".", "")
  if (extension === "m2ts") return "ts"
  if (extension === "ogv") return "ogg"
  return extension || "mkv"
}

function bitDepthOf(pixelFormat: string | undefined) {
  if (!pixelFormat) return 8
  const match = /(\d{2})(?:le|be)$/.exec(pixelFormat)
  if (match) return Number(match[1])
  if (pixelFormat.includes("12")) return 12
  if (pixelFormat.includes("10")) return 10
  return 8
}

function videoRangeOf(transfer: string | undefined) {
  if (transfer === "smpte2084") return "HDR10"
  if (transfer === "arib-std-b67") return "HLG"
  return "SDR"
}

interface ProbeStream {
  index: number
  codec_type?: string
  codec_name?: string
  width?: number
  height?: number
  channels?: number
  channel_layout?: string
  sample_rate?: string
  bit_rate?: string
  profile?: string
  level?: number
  pix_fmt?: string
  color_transfer?: string
  avg_frame_rate?: string
  disposition?: { default?: number; forced?: number; attached_pic?: number }
  tags?: Record<string, string>
}

interface ProbeJson {
  format?: { duration?: string; size?: string; bit_rate?: string }
  streams?: ProbeStream[]
  chapters?: { start_time?: string; end_time?: string; tags?: { title?: string } }[]
}

interface ProbeData {
  durationTicks: number
  bitrate: number
  size: number
  streams: MediaStreamInfo[]
  /** The file's own chapter markers, for the segment answer the server gives the app. */
  chapters: ChapterMark[]
}

interface ProbeCache {
  [key: string]: ProbeData
}

/** Bumped when what is cached becomes wrong, so an old cache is not trusted after an upgrade. */
const CACHE_VERSION = "3"

const textSubtitleOrdinals = new Map<string, Map<number, number>>()

export function subtitleOrdinal(file: string, index: number) {
  return textSubtitleOrdinals.get(file)?.get(index) ?? index
}

function mediaStreamsFrom(probe: ProbeJson): ProbeData {
  const streams: MediaStreamInfo[] = []
  const subtitleOrdinals = new Map<number, number>()
  let ordinal = 0
  for (const stream of probe.streams || []) {
    const language = stream.tags?.language || stream.tags?.LANGUAGE || ""
    const title = stream.tags?.title || ""
    const display = [language || title, (stream.codec_name || "").toUpperCase()]
      .filter(Boolean)
      .join(" - ")
    if (stream.codec_type === "video") {
      // Cover art muxed into the file is a picture, not a video track; counting it as one makes
      // the client think a film has two videos.
      if (stream.disposition?.attached_pic) continue
      const rate = stream.avg_frame_rate || ""
      const [num, den] = rate.split("/").map(Number)
      streams.push({
        Index: stream.index,
        Type: "Video",
        Codec: stream.codec_name,
        Width: stream.width,
        Height: stream.height,
        BitDepth: bitDepthOf(stream.pix_fmt),
        VideoRange: videoRangeOf(stream.color_transfer),
        Profile: stream.profile,
        Level: stream.level,
        BitRate: stream.bit_rate ? Number(stream.bit_rate) : undefined,
        AverageFrameRate: num && den ? num / den : undefined,
        DisplayTitle: `${stream.width || 0}x${stream.height || 0} ${(stream.codec_name || "").toUpperCase()}`,
        IsDefault: Boolean(stream.disposition?.default),
      })
    } else if (stream.codec_type === "audio") {
      streams.push({
        Index: stream.index,
        Type: "Audio",
        Codec: stream.codec_name,
        Channels: stream.channels,
        ChannelLayout: stream.channel_layout,
        SampleRate: stream.sample_rate ? Number(stream.sample_rate) : undefined,
        BitRate: stream.bit_rate ? Number(stream.bit_rate) : undefined,
        Language: language || undefined,
        DisplayTitle: display || undefined,
        IsDefault: Boolean(stream.disposition?.default),
      })
    } else if (stream.codec_type === "subtitle") {
      const codec = (stream.codec_name || "").toLowerCase()
      streams.push({
        Index: stream.index,
        Type: "Subtitle",
        Codec: stream.codec_name,
        Language: language || undefined,
        IsDefault: Boolean(stream.disposition?.default),
        IsForced: Boolean(stream.disposition?.forced),
        IsExternal: false,
        IsTextSubtitleStream: TEXT_SUBTITLE.has(codec),
        DisplayTitle: display || undefined,
      })
      subtitleOrdinals.set(stream.index, ordinal)
      ordinal += 1
    }
  }
  const format = probe.format || {}
  return {
    durationTicks: Math.round((Number(format.duration) || 0) * TICKS),
    bitrate: Number(format.bit_rate) || 0,
    size: Number(format.size) || 0,
    streams,
    chapters: (probe.chapters || []).map((chapter) => ({
      startTicks: Math.round((Number(chapter.start_time) || 0) * TICKS),
      endTicks: Math.round((Number(chapter.end_time) || 0) * TICKS),
      title: chapter.tags?.title || "",
    })),
  }
}

function probeFile(ffprobe: string, file: string): Promise<ProbeData | null> {
  return new Promise((resolve) => {
    execFile(
      ffprobe,
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-show_chapters", file],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, windowsHide: true, timeout: 30_000 },
      (error, stdout) => {
        if (error || !stdout) {
          resolve(null)
          return
        }
        try {
          resolve(mediaStreamsFrom(JSON.parse(stdout) as ProbeJson))
        } catch {
          resolve(null)
        }
      },
    )
  })
}

/**
 * Runs `work` over every item with at most `limit` in flight. A `stop` that turns true ends the
 * queue: no new item starts, and the work already running is allowed to finish before this
 * returns, so a cancelled scan leaves nothing running behind it.
 */
async function forEachLimited<T>(items: T[], limit: number, work: (item: T) => Promise<void>, stop?: () => boolean) {
  let next = 0
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      if (stop?.()) return
      const index = next
      next += 1
      if (index >= items.length) return
      await work(items[index])
    }
  })
  await Promise.all(workers)
}

async function readDir(dir: string) {
  try {
    return await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

const artCache = new Map<string, { primary?: string; backdrop?: string; thumb?: string }>()

/**
 * The artwork that sits beside the video: `poster.jpg` or `folder.jpg`, `fanart.jpg`, `thumb.jpg`,
 * or an image named after the file. This is the convention a local library already follows, and it
 * is better art than any frame extracted from the file.
 */
async function sidecarArt(dir: string, baseName: string) {
  const key = `${dir}|${baseName.toLowerCase()}`
  const cached = artCache.get(key)
  if (cached) return cached
  const images = new Map<string, string>()
  for (const entry of await readDir(dir)) {
    if (!entry.isFile()) continue
    const extension = path.extname(entry.name).toLowerCase()
    if (![".jpg", ".jpeg", ".png", ".webp"].includes(extension)) continue
    const stem = stripExtension(entry.name).toLowerCase()
    if (!images.has(stem)) images.set(stem, path.join(dir, entry.name))
  }
  const folder = path.basename(dir).toLowerCase()
  const pick = (...names: string[]) => {
    for (const name of names) {
      const hit = images.get(name)
      if (hit) return hit
    }
    return undefined
  }
  const base = baseName.toLowerCase()
  const art = {
    primary: pick(base, folder, "poster", "folder", "cover", "movie"),
    backdrop: pick("fanart", "backdrop", "background", `${base}-fanart`, `${base}-backdrop`),
    thumb: pick(`${base}-thumb`, "thumb", "landscape"),
  }
  artCache.set(key, art)
  return art
}

async function videoFiles(dir: string, depth = 0, stop?: () => boolean): Promise<string[]> {
  if (depth > 4 || stop?.()) return []
  const files: string[] = []
  for (const entry of await readDir(dir)) {
    if (stop?.()) return files
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      // `.trickplay`, `.actors` and friends hold images, not episodes.
      if (entry.name.startsWith(".")) continue
      files.push(...(await videoFiles(full, depth + 1, stop)))
      continue
    }
    if (entry.isFile() && VIDEO_EXT.has(path.extname(entry.name).toLowerCase())) files.push(full)
  }

  return files
}

async function subtitleFiles(dir: string, baseName: string) {
  const found: { file: string; language: string }[] = []
  for (const entry of await readDir(dir)) {
    if (!entry.isFile()) continue
    const extension = path.extname(entry.name).toLowerCase()
    if (!SUBTITLE_EXT.has(extension)) continue
    const stem = stripExtension(entry.name)
    if (stem !== baseName && !stem.startsWith(`${baseName}.`) && !stem.startsWith(`${baseName}-`)) continue
    const suffix = stem.slice(baseName.length).replace(/^[.-]/, "")
    found.push({ file: path.join(dir, entry.name), language: suffix.slice(0, 3) || "und" })
  }
  return found
}

function thumbnailTag(value: string | undefined) {
  if (!value) return undefined
  // The tag changes when the artwork does. It is hashed from the file itself, not its name: every
  // library folder holds a `folder.jpg`, so a name alone would give every film the same tag.
  return id(`${value}:${path.extname(value).toLowerCase()}`).slice(0, 12)
}

export interface ScanOptions {
  roots: string[]
  cacheFile?: string
  ffprobe?: string
  log?: (message: string) => void
  /** Asked to stop, the scan gives up at its next safe boundary and throws ScanCancelledError. */
  signal?: AbortSignal
  /** Called while the scan runs, so a dashboard can follow it. */
  onProgress?: (progress: ScanProgress) => void
}

/**
 * Reads every configured root into items. A file is a film unless its name says which episode it
 * is, in which case the folder holding it is a show and its siblings are that show's episodes. A
 * folder with one film in it is named after the folder, so `Heat (1995)/movie.mkv` is Heat.
 */
export async function scanLibrary(options: ScanOptions): Promise<MediaLibrary> {
  const ffprobe = options.ffprobe || process.env.TUVO_FFPROBE || "ffprobe"
  const log = options.log || (() => {})

  // What the scan has done so far, all of it counted from the work. `filesTotal` stays null until
  // discovery has actually found the files, so nothing downstream has to guess a percentage.
  let phase: ScanProgress["phase"] = "discovering"
  let filesFound = 0
  let filesProcessed = 0
  let filesTotal: number | null = null
  let currentFile: string | null = null
  let movies = 0
  let shows = 0
  let episodes = 0
  let errors = 0
  let lastReport = 0

  const stopped = () => Boolean(options.signal?.aborted)

  const report = (force = false) => {
    const listener = options.onProgress
    if (!listener) return
    // A large library probes eight files at a time; reporting every finished file would wake the
    // page far more often than it can show. A quarter of a second is enough to look live.
    const now = Date.now()
    if (!force && now - lastReport < 250) return
    lastReport = now
    listener({ phase, filesFound, filesProcessed, filesTotal, currentFile, movies, shows, episodes, skipped: skipped.length, errors })
  }

  /** A safe place to stop: no library has been touched and no file is half-recorded. */
  const checkpoint = () => {
    if (stopped()) throw new ScanCancelledError()
  }
  const cache = new Map<string, ProbeData>()
  if (options.cacheFile) {
    try {
      const raw = JSON.parse(await fs.readFile(options.cacheFile, "utf8")) as ProbeCache
      for (const [key, value] of Object.entries(raw)) cache.set(key, value)
    } catch {
      // A missing or damaged cache only costs a probe.
    }
  }

  const entries = new Map<string, LibraryEntry>()
  const playable: LibraryEntry[] = []
  const skipped: SkippedFile[] = []

  interface Probed {
    data: ProbeData
    size: number
    mtimeMs: number
  }

  const probed = new Map<string, Probed>()

  /** Size, timestamps and streams for one file, from the cache when it has not changed. */
  const readOne = async (file: string) => {
    currentFile = file
    let stat
    try {
      stat = await fs.stat(file)
    } catch {
      errors += 1
      log(`Could not open ${file} - skipped.`)
      return
    }
    const key = `${CACHE_VERSION}|${file}|${stat.size}|${Math.round(stat.mtimeMs)}`
    const hit = cache.get(key)
    if (hit) {
      probed.set(file, { data: hit, size: stat.size, mtimeMs: stat.mtimeMs })
      return
    }
    const data = await probeFile(ffprobe, file)
    if (!data) {
      errors += 1
      log(`Could not read ${file} - skipped.`)
      return
    }
    cache.set(key, data)
    probed.set(file, { data, size: stat.size, mtimeMs: stat.mtimeMs })
  }

  const probe = (file: string) => probed.get(file) || null

  const addEntry = (entry: LibraryEntry) => {
    entries.set(entry.item.Id, entry)
    if (entry.file) playable.push(entry)
  }

    const addMovie = async (file: string) => {
    const found = probe(file)
    if (!found) return
    const { data } = found
    const itemId = id(file)
    const dir = path.dirname(file)
    const providerIds = await localProviderIds(
      dir,
      [path.basename(dir), path.basename(file)],
      ["movie.nfo", `${stripExtension(path.basename(file))}.nfo`],
    )
    const nfo = await readNfoRatings(
      dir,
      ["movie.nfo", `${stripExtension(path.basename(file))}.nfo`],
      "movie.nfo",
    )
    const fileTitle = parseTitle(path.basename(file))
    const folderTitle = parseTitle(path.basename(dir))
    const generic = /^(movie|video|film|title|main|feature|index)$/i.test(clean(stripExtension(path.basename(file))))
    // The folder names the title where it carries a year - `21 & Over (2013)` - because that is how
    // the library is kept; the file name is the fallback for a loose file or a bare folder.
    const chosen =
      generic || folderTitle.year || fileTitle.title.toLowerCase() === folderTitle.title.toLowerCase()
        ? folderTitle
        : fileTitle
    const stat = { mtimeMs: found.mtimeMs, size: found.size }
    const video = data.streams.find((stream) => stream.Type === "Video")
    const audio = data.streams.filter((stream) => stream.Type === "Audio")
    const subtitles = await subtitleFiles(dir, stripExtension(path.basename(file)))
    const art = await sidecarArt(dir, stripExtension(path.basename(file)))
    const tag = thumbnailTag(art.primary || art.backdrop || file)
    const container = containerOf(file)
    const item: MediaItem = {
      Id: itemId,
      Name: chosen.title,
      Type: "Movie",
      MediaType: "Video",
      IsFolder: false,
      ParentId: MOVIE_LIBRARY_ID,
      ProductionYear: chosen.year,
      ...(providerIds ? { ProviderIds: providerIds } : {}),
      DateCreated: new Date(stat.mtimeMs).toISOString(),
      RunTimeTicks: data.durationTicks,
      Container: container,
      Size: stat.size,
      ImageTags: tag ? { Primary: tag, ...(art.thumb ? { Thumb: tag } : {}) } : {},
      BackdropImageTags: [tag || id(file).slice(0, 12)],
      PrimaryImageAspectRatio: 0.667,
      Genres: [],
      GenreItems: [],
      People: [],
      Studios: [],
      LocalTrailerCount: 0,
      MediaStreams: data.streams,
      MediaSources: [sourceFor(itemId, file, container, data, video, audio, subtitles)],
      ...(nfo.critic ? { CriticRating: nfo.critic, CommunityRating: nfo.critic } : {}),
      ...(nfo.user ? { NfoUserRating: nfo.user } : {}),
    }
    addEntry({
      item,
      ancestors: [MOVIE_LIBRARY_ID],
      file,
      nfo: nfo.file,
      art,
      subtitles,
      streams: data.streams,
      durationTicks: data.durationTicks,
      size: stat.size,
      chapters: data.chapters,
    })
    movies += 1
    report()
  }

  const addSeries = async (dir: string, files: string[]) => {
    const parsed = parseTitle(path.basename(dir))
    const providerIds = await localProviderIds(dir, [path.basename(dir)], ["tvshow.nfo"])
    const nfo = await readNfoRatings(dir, ["tvshow.nfo"], "tvshow.nfo")
    const seriesId = id(`${dir}#series`)
    const seriesArt = await sidecarArt(dir, path.basename(dir))
    const seasons = new Map<number, { id: string; name: string }>()

    const ordered: { file: string; episode: NonNullable<ReturnType<typeof parseEpisode>> }[] = []
    for (const file of files) {
      const episode = parseEpisode(path.basename(file))
      if (episode) {
        ordered.push({ file, episode })
        continue
      }
      // This folder is a show because another file in it names an episode, so a file that does
      // not would vanish without a word. It is reported instead, and the dashboard lists it.
      skipped.push({ file, reason: `The name does not say which episode it is, so it is not part of ${parsed.title}.` })
    }
    ordered.sort((a, b) => a.episode.season - b.episode.season || a.episode.episode - b.episode.episode)

    let newest = 0
    let firstFile = ""
    const seriesImageTag = thumbnailTag(seriesArt.primary) || id(seriesId).slice(0, 12)

    for (const { file, episode } of ordered) {
      const found = probe(file)
      if (!found) continue
      const { data } = found
      if (!firstFile) firstFile = file
      const stat = { mtimeMs: found.mtimeMs, size: found.size }
      newest = Math.max(newest, stat.mtimeMs)
      const seasonNumber = Number.isFinite(episode.season) ? episode.season : 1
      let season = seasons.get(seasonNumber)
      if (!season) {
        season = { id: id(`${dir}#season:${seasonNumber}`), name: `Season ${seasonNumber}` }
        seasons.set(seasonNumber, season)
      }
      const video = data.streams.find((stream) => stream.Type === "Video")
      const audio = data.streams.filter((stream) => stream.Type === "Audio")
      const subtitles = await subtitleFiles(path.dirname(file), stripExtension(path.basename(file)))
      const art = await sidecarArt(path.dirname(file), stripExtension(path.basename(file)))
      const episodeNfo = await readNfoRatings(
        path.dirname(file),
        [`${stripExtension(path.basename(file))}.nfo`],
        `${stripExtension(path.basename(file))}.nfo`,
      )
      const tag = thumbnailTag(art.primary || art.backdrop || seriesArt.primary || firstFile)
      const itemId = id(file)
      const item: MediaItem = {
        Id: itemId,
        Name: episode.title || `Episode ${episode.episode}`,
        Type: "Episode",
        MediaType: "Video",
        IsFolder: false,
        ParentId: season.id,
        SeriesId: seriesId,
        SeasonId: season.id,
        SeriesName: parsed.title,
        SeasonName: season.name,
        IndexNumber: episode.episode,
        ParentIndexNumber: seasonNumber,
        DateCreated: new Date(stat.mtimeMs).toISOString(),
        RunTimeTicks: data.durationTicks,
        Container: containerOf(file),
        Size: stat.size,
        ImageTags: tag ? { Primary: tag, Thumb: tag } : {},
        PrimaryImageAspectRatio: 1.778,
        ParentBackdropItemId: seriesId,
        ParentBackdropImageTags: [seriesImageTag],
        Genres: [],
        GenreItems: [],
        People: [],
        Studios: [],
        LocalTrailerCount: 0,
        MediaStreams: data.streams,
        MediaSources: [sourceFor(itemId, file, containerOf(file), data, video, audio, subtitles)],
        ...(episodeNfo.critic ? { CriticRating: episodeNfo.critic, CommunityRating: episodeNfo.critic } : {}),
        ...(episodeNfo.user ? { NfoUserRating: episodeNfo.user } : {}),
      }
      addEntry({
        item,
        ancestors: [season.id, seriesId, SHOW_LIBRARY_ID],
        file,
        nfo: episodeNfo.file,
        art,
        subtitles,
        streams: data.streams,
        durationTicks: data.durationTicks,
        size: stat.size,
        chapters: data.chapters,
      })
      episodes += 1
      report()
    }

    if (ordered.length === 0) return

    const seasonEntries: MediaItem[] = [...seasons.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([number, season]) => {
        const count = [...entries.values()].filter((entry) => entry.item.SeasonId === season.id).length
        const first = [...entries.values()].find((entry) => entry.item.SeasonId === season.id)
        // A season carries the artwork in its own folder, never the show's: stamping the show's
        // poster on every season is what made a row of seasons one picture ten times over. A season
        // with none of its own is drawn by the page's own fallback until the provider's season
        // poster is downloaded for it.
        const art = first?.art || {}
        const tag = thumbnailTag(art.primary) || undefined
        const imageTags: Record<string, string> = tag ? { Primary: tag } : {}
        return {
          Id: season.id,
          Name: season.name,
          Type: "Season",
          IsFolder: true,
          ParentId: seriesId,
          SeriesId: seriesId,
          SeriesName: parsed.title,
          IndexNumber: number,
          ChildCount: count,
          RecursiveItemCount: count,
          DateCreated: new Date(newest).toISOString(),
          ImageTags: imageTags,
          PrimaryImageAspectRatio: 0.667,
          Genres: [],
          GenreItems: [],
          People: [],
          Studios: [],
        }
      })

    for (const season of seasonEntries) {
      addEntry({
        item: season,
        ancestors: [seriesId, SHOW_LIBRARY_ID],
        art: seriesArt,
        subtitles: [],
        streams: [],
        durationTicks: 0,
        size: 0,
      })
    }

    const series: MediaItem = {
      Id: seriesId,
      Name: parsed.title,
      Type: "Series",
      IsFolder: true,
      ParentId: SHOW_LIBRARY_ID,
      ProductionYear: parsed.year,
      ...(providerIds ? { ProviderIds: providerIds } : {}),
      DateCreated: new Date(newest).toISOString(),
      ChildCount: seasonEntries.length,
      RecursiveItemCount: [...entries.values()].filter((entry) => entry.item.SeriesId === seriesId).length,
      ImageTags: { Primary: seriesImageTag },
      BackdropImageTags: [seriesImageTag],
      PrimaryImageAspectRatio: 0.667,
      Genres: [],
      GenreItems: [],
      People: [],
      Studios: [],
      Status: "Continuing",
      ...(nfo.critic ? { CriticRating: nfo.critic, CommunityRating: nfo.critic } : {}),
      ...(nfo.user ? { NfoUserRating: nfo.user } : {}),
    }
    addEntry({
      item: series,
      ancestors: [SHOW_LIBRARY_ID],
      nfo: nfo.file,
      art: seriesArt,
      subtitles: [],
      streams: [],
      durationTicks: 0,
      size: 0,
    })
    shows += 1
    report()
  }

  const movieFiles: string[] = []
  const seriesDirs: { dir: string; files: string[] }[] = []

  /** Everything read so far is valid, so a cancelled scan keeps the cache it filled. */
  const saveCache = async () => {
    if (!options.cacheFile) return
    try {
      await fs.mkdir(path.dirname(options.cacheFile), { recursive: true })
      const raw: ProbeCache = {}
      for (const [key, value] of cache) raw[key] = value
      await fs.writeFile(options.cacheFile, JSON.stringify(raw))
    } catch {
      // A cache that cannot be written only costs a probe next time.
    }
  }

  try {
    for (const root of options.roots) {
      checkpoint()
      const rootEntries = await readDir(root)
      if (rootEntries.length === 0) {
        log(`Nothing to read at ${root}`)
        continue
      }

      const rootFiles = rootEntries
        .filter((entry) => entry.isFile() && VIDEO_EXT.has(path.extname(entry.name).toLowerCase()))
        .map((entry) => path.join(root, entry.name))

      if (rootFiles.some((file) => parseEpisode(path.basename(file)))) {
        seriesDirs.push({ dir: root, files: rootFiles })
        filesFound += rootFiles.length
        report()
        continue
      }

      for (const entry of rootEntries) {
        checkpoint()
        const full = path.join(root, entry.name)
        if (entry.isFile()) {
          if (VIDEO_EXT.has(path.extname(entry.name).toLowerCase())) {
            movieFiles.push(full)
            filesFound += 1
            report()
          }
          continue
        }
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue
        const files = await videoFiles(full, 0, stopped)
        checkpoint()
        if (files.length === 0) continue
        if (files.some((file) => parseEpisode(path.basename(file)))) seriesDirs.push({ dir: full, files })
        else movieFiles.push(...files)
        filesFound += files.length
        report()
      }
    }

    // Probing is a process per file, so a large library is read in parallel rather than one file
    // at a time; everything after this point works from what was read.
    const wanted = [...new Set([...movieFiles, ...seriesDirs.flatMap((series) => series.files)])]
    if (wanted.length > 0) log(`Reading ${wanted.length} files...`)
    phase = "probing"
    filesFound = wanted.length
    filesTotal = wanted.length
    report(true)
    let read = 0
    await forEachLimited(
      wanted,
      8,
      async (file) => {
        await readOne(file)
        read += 1
        filesProcessed += 1
        if (read % 250 === 0) log(`Read ${read}/${wanted.length} files`)
        report()
      },
      stopped,
    )
    checkpoint()
    currentFile = null

    phase = "indexing"
    report(true)
    for (const file of movieFiles) {
      checkpoint()
      await addMovie(file)
    }
    for (const series of seriesDirs) {
      checkpoint()
      await addSeries(series.dir, series.files)
    }
  } catch (error) {
    // Cancelling keeps the probe results already read; the library itself is not touched.
    if (error instanceof ScanCancelledError) await saveCache()
    throw error
  }
  await saveCache()

  const libraries: LibraryEntry[] = []
  const hasMovies = [...entries.values()].some((entry) => entry.item.Type === "Movie")
  const hasShows = [...entries.values()].some((entry) => entry.item.Type === "Series")
  if (hasMovies) {
    libraries.push({
      item: {
        Id: MOVIE_LIBRARY_ID,
        Name: "Movies",
        Type: "CollectionFolder",
        CollectionType: "movies",
        IsFolder: true,
        ChildCount: [...entries.values()].filter((entry) => entry.item.Type === "Movie").length,
        RecursiveItemCount: [...entries.values()].filter((entry) => entry.item.Type === "Movie").length,
        ImageTags: {},
        BackdropImageTags: [],
        Genres: [],
        GenreItems: [],
        People: [],
        Studios: [],
      },
      ancestors: [],
      art: {},
      subtitles: [],
      streams: [],
      durationTicks: 0,
      size: 0,
    })
  }
  if (hasShows) {
    libraries.push({
      item: {
        Id: SHOW_LIBRARY_ID,
        Name: "TV Shows",
        Type: "CollectionFolder",
        CollectionType: "tvshows",
        IsFolder: true,
        ChildCount: [...entries.values()].filter((entry) => entry.item.Type === "Series").length,
        RecursiveItemCount: [...entries.values()].filter((entry) => entry.item.Type === "Series").length,
        ImageTags: {},
        BackdropImageTags: [],
        Genres: [],
        GenreItems: [],
        People: [],
        Studios: [],
      },
      ancestors: [],
      art: {},
      subtitles: [],
      streams: [],
      durationTicks: 0,
      size: 0,
    })
  }
  for (const library of libraries) entries.set(library.item.Id, library)

  if (skipped.length > 0) {
    const files = skipped.length === 1 ? "file" : "files"
    log(`${skipped.length} ${files} could not be placed in a show - the dashboard lists them.`)
  }

  report(true)
  return { libraries, entries, playable, skipped, errors }
}

/** What one scan changed, compared with the library it replaces. */
export function summarizeLibrary(previous: MediaLibrary, next: MediaLibrary): ScanCounts {
  const every = [...next.entries.values()]
  let added = 0
  let updated = 0
  for (const entry of every) {
    // Folders and seasons are structure, not titles somebody added.
    if (entry.item.Type !== "Movie" && entry.item.Type !== "Series" && entry.item.Type !== "Episode") continue
    const before = previous.entries.get(entry.item.Id)
    if (!before) added += 1
    else if (fingerprint(before.item) !== fingerprint(entry.item)) updated += 1
  }
  return {
    movies: every.filter((entry) => entry.item.Type === "Movie").length,
    shows: every.filter((entry) => entry.item.Type === "Series").length,
    episodes: every.filter((entry) => entry.item.Type === "Episode").length,
    added,
    updated,
    skipped: next.skipped.length,
    errors: next.errors,
  }
}

/** The parts of an item a rescan can change. Artwork and dates alone are not a new item. */
function fingerprint(item: MediaItem) {
  return [
    item.Name,
    item.Type,
    item.ParentId,
    item.SeriesId,
    item.SeasonId,
    item.IndexNumber,
    item.ParentIndexNumber,
    item.ProductionYear,
    item.DateCreated,
    item.RunTimeTicks,
    item.Size,
    item.ChildCount,
    item.RecursiveItemCount,
    item.ImageTags?.Primary,
  ].join("|")
}

function sourceFor(
  itemId: string,
  file: string,
  container: string,
  data: ProbeData,
  _video: MediaStreamInfo | undefined,
  audio: MediaStreamInfo[],
  subtitles: { file: string; language: string }[],
): MediaSourceInfo {
  const streams: MediaStreamInfo[] = [...data.streams]
  subtitles.forEach((subtitle, index) => {
    streams.push({
      Index: 1000 + index,
      Type: "Subtitle",
      Codec: path.extname(subtitle.file).slice(1).toLowerCase(),
      Language: subtitle.language,
      IsExternal: true,
      IsTextSubtitleStream: SUBTITLE_EXT.has(path.extname(subtitle.file).toLowerCase()),
      DisplayTitle: `${subtitle.language.toUpperCase()} - ${path.extname(subtitle.file).slice(1).toUpperCase()}`,
      IsDefault: false,
      IsForced: false,
    })
  })
  for (const stream of streams) {
    if (stream.Type !== "Subtitle" || stream.IsExternal) continue
    const ordinal = data.streams.filter((entry) => entry.Type === "Subtitle").findIndex((entry) => entry.Index === stream.Index)
    if (!textSubtitleOrdinals.has(file)) textSubtitleOrdinals.set(file, new Map())
    textSubtitleOrdinals.get(file)?.set(stream.Index, ordinal)
  }
  return {
    Id: itemId,
    Path: file,
    Container: container,
    Size: data.size,
    SupportsDirectPlay: true,
    // The client's remux path asks for `/stream.mp4`, which would hand an mkv's bytes to a video
    // element as mp4. Saying no here sends anything the browser cannot play straight to HLS.
    SupportsDirectStream: false,
    SupportsTranscoding: true,
    DirectStreamUrl: null,
    TranscodingUrl: null,
    Bitrate: data.bitrate,
    DefaultAudioStreamIndex: audio.find((stream) => stream.IsDefault)?.Index ?? audio[0]?.Index,
    DefaultSubtitleStreamIndex: undefined,
    MediaStreams: streams,
    RunTimeTicks: data.durationTicks,
    TranscodingSubProtocol: "hls",
    TranscodingContainer: "ts",
  }
}

const AUDIO_LANGUAGE_CODES: Record<string, string[]> = {
  en: ["eng", "en"], es: ["spa", "es"], fr: ["fre", "fra", "fr"], de: ["ger", "deu", "de"],
  it: ["ita", "it"], pt: ["por", "pt"], ja: ["jpn", "ja"], ko: ["kor", "ko"], zh: ["chi", "zho", "zh"],
  ru: ["rus", "ru"], nl: ["dut", "nld", "nl"], sv: ["swe", "sv"], pl: ["pol", "pl"], tr: ["tur", "tr"],
}

/**
 * The audio track a title should start on: the viewer's language first, so a film whose first track
 * is dubbed does not open in the wrong language. Commentary and audio-description tracks are never
 * the default. Falls back to the file's own default track, then the first one.
 */
export function preferredAudioIndex(streams: MediaStreamInfo[], language = "eng"): number | undefined {
  const audio = streams.filter((stream) => stream.Type === "Audio")
  if (audio.length === 0) return undefined
  const base = language.toLowerCase().slice(0, 2)
  const codes = AUDIO_LANGUAGE_CODES[base] || [language.toLowerCase()]
  const plain = (stream: MediaStreamInfo) => !/commentary|descriptive|description|audio desc/i.test(`${stream.Title || ""} ${stream.DisplayTitle || ""}`)
  const inLanguage = (stream: MediaStreamInfo) => codes.includes((stream.Language || "").toLowerCase())
  return (
    audio.find((stream) => inLanguage(stream) && plain(stream) && stream.IsDefault) ||
    audio.find((stream) => inLanguage(stream) && plain(stream)) ||
    audio.find((stream) => stream.IsDefault && plain(stream)) ||
    audio.find(plain) ||
    audio[0]
  ).Index
}
