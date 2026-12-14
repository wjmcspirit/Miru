import { ID_SEEDS } from "../shared/legacyNames"
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto"
import { promises as fs } from "node:fs"
import path from "node:path"
import dgram from "node:dgram"
import net from "node:net"
import tls from "node:tls"
import { gunzipSync } from "node:zlib"
import { spawn } from "node:child_process"
import type { IncomingMessage, ServerResponse } from "node:http"
import { dataDir, hashPassword, passwordMatches, type TuvoConfig } from "./config"
import type { TunarrProgram } from "./tunarr"

/**
 * The three server capabilities that make Tuvo a household media server rather than one screen's
 * player: Live TV sources and recordings, remote access, and local accounts with invitations.
 *
 * Everything here is self-hosted. Sources are read from the owner's own network or playlist URLs,
 * remote access is the owner's own Tailscale network or reverse proxy, and invitations are stored
 * in the same settings file as the library. No Tuvo service is contacted.
 */

export type LiveSourceKind = "m3u" | "hdhomerun"
export type RemoteMode = "off" | "mesh" | "direct"
export type TlsMode = "auto" | "reverse-proxy" | "off"
export type TranscodeProfile = "auto" | "amd" | "nvidia" | "intel" | "cpu"

export interface LiveSource {
  id: string
  kind: LiveSourceKind
  name: string
  /** Playlist URL or local .m3u file for an M3U source. */
  url?: string
  /** XMLTV URL or local .xml / .xml.gz file. */
  guideUrl?: string
  /** Base address of an HDHomeRun, for example http://192.168.1.40. */
  deviceUrl?: string
  enabled: boolean
  createdAt: string
}

export interface LiveChannel {
  id: string
  sourceId: string
  sourceName: string
  name: string
  number: string
  tvgId?: string
  logo?: string
  group?: string
  streamUrl: string
  guideId?: string
  hidden: boolean
  order: number
}

export interface DvrRecording {
  id: string
  channelId: string
  channelName: string
  title: string
  start: string
  end: string
  status: "scheduled" | "recording" | "completed" | "failed" | "cancelled"
  file?: string
  error?: string
  createdAt: string
}

export interface LiveTvConfig {
  sources: LiveSource[]
  channels: LiveChannel[]
  recordings: DvrRecording[]
  recordingDir?: string
  comskip?: boolean
  comskipPath?: string
  lastRefresh?: string
}

export interface RemoteAccessConfig {
  mode: RemoteMode
  publicUrl: string
  tls: TlsMode
  transcodeProfile: TranscodeProfile
  tailscaleHostname?: string
}

export interface SmtpConfig {
  host: string
  port: number
  secure: boolean
  user: string
  pass: string
  from: string
}

export interface UserPermissions {
  /** Library ids the account may open. An empty list means none (the owner is not limited). */
  libraries: string[]
  liveTv: boolean
  downloads: boolean
  /** Highest age rating the account may open, for example "PG-13" or "TV-14". */
  maxRating: string
}

export interface LocalUser {
  id: string
  name: string
  passwordSalt: string
  passwordHash: string
  pinSalt?: string
  pinHash?: string
  permissions: UserPermissions
  role: "friend" | "local"
  createdAt: string
}

export interface Invite {
  token: string
  email: string
  permissions: UserPermissions
  createdAt: string
  expiresAt: string
  acceptedAt?: string
}

export interface SharingConfig {
  smtp?: SmtpConfig
  invites: Invite[]
  /** Write the owner's own rating to the sidecar after each owner rating. */
  syncRatingsToNfo?: boolean
}

export interface FeatureConfig {
  liveTv: LiveTvConfig
  remoteAccess: RemoteAccessConfig
  sharing: SharingConfig
  users: LocalUser[]
}

export interface FeatureLibrary {
  Id: string
  Name: string
  CollectionType?: string
}

export interface FeatureStore {
  config: () => TuvoConfig
  save: (config: TuvoConfig) => Promise<void>
}

export interface FeatureOptions {
  /** Renames the server owner on the running server too (moves their history to the new name). */
  renameOwner?: (name: string) => Promise<void>
  store: FeatureStore
  ffmpeg: string
  baseUrl: () => string
  libraries: () => FeatureLibrary[]
  log: (message: string) => void
}

const OWNER_PERMISSIONS: UserPermissions = {
  libraries: [],
  liveTv: true,
  downloads: true,
  maxRating: "",
}

const INVITE_DAYS = 7

export function featureConfig(config: TuvoConfig): FeatureConfig {
  const live = config.liveTv || ({} as Partial<LiveTvConfig>)
  const remote = config.remoteAccess || ({} as Partial<RemoteAccessConfig>)
  const sharing = config.sharing || ({} as Partial<SharingConfig>)
  return {
    liveTv: {
      sources: Array.isArray(live.sources) ? live.sources : [],
      channels: Array.isArray(live.channels) ? live.channels : [],
      recordings: Array.isArray(live.recordings) ? live.recordings : [],
      recordingDir: live.recordingDir || path.join(dataDir(), "recordings"),
      comskip: Boolean(live.comskip),
      comskipPath: live.comskipPath || "",
      lastRefresh: live.lastRefresh,
    },
    remoteAccess: {
      mode: remote.mode === "mesh" || remote.mode === "direct" ? remote.mode : "off",
      publicUrl: remote.publicUrl || "",
      tls: remote.tls === "reverse-proxy" || remote.tls === "off" ? remote.tls : "auto",
      transcodeProfile:
        remote.transcodeProfile === "amd" ||
        remote.transcodeProfile === "nvidia" ||
        remote.transcodeProfile === "intel" ||
        remote.transcodeProfile === "cpu"
          ? remote.transcodeProfile
          : "auto",
      tailscaleHostname: remote.tailscaleHostname || "",
    },
    sharing: {
      smtp: sharing.smtp,
      invites: Array.isArray(sharing.invites) ? sharing.invites : [],
      syncRatingsToNfo: Boolean(sharing.syncRatingsToNfo),
    },
    users: Array.isArray(config.users) ? config.users : [],
  }
}

function withFeatures(config: TuvoConfig, features: FeatureConfig): TuvoConfig {
  return {
    ...config,
    liveTv: features.liveTv,
    remoteAccess: features.remoteAccess,
    sharing: features.sharing,
    users: features.users,
  }
}

export function ownerId(config: TuvoConfig) {
  return createHash("md5").update(`${ID_SEEDS.user}${config.userName.toLowerCase()}`).digest("hex")
}

export function ownerUser(config: TuvoConfig) {
  return {
    id: ownerId(config),
    name: config.userName,
    role: "owner" as const,
    permissions: OWNER_PERMISSIONS,
    hasPassword: Boolean(config.passwordHash),
    hasPin: false,
    createdAt: config.createdAt,
  }
}

export function allUsers(config: TuvoConfig) {
  return [ownerUser(config), ...featureConfig(config).users.map((user) => publicUser(user))]
}

function publicUser(user: LocalUser) {
  return {
    id: user.id,
    name: user.name,
    role: user.role,
    permissions: user.permissions,
    hasPassword: Boolean(user.passwordHash),
    hasPin: Boolean(user.pinHash),
    createdAt: user.createdAt,
  }
}

export function findUser(config: TuvoConfig, id: string) {
  if (id === ownerId(config)) return ownerUser(config)
  const user = featureConfig(config).users.find((entry) => entry.id === id)
  return user ? publicUser(user) : null
}

export function permissionsFor(config: TuvoConfig, id: string): UserPermissions {
  if (id === ownerId(config)) return OWNER_PERMISSIONS
  return featureConfig(config).users.find((entry) => entry.id === id)?.permissions || {
    libraries: [],
    liveTv: false,
    downloads: false,
    maxRating: "",
  }
}

export function canViewLibrary(config: TuvoConfig, id: string, libraryId: string) {
  if (id === ownerId(config)) return true
  // An empty list means no libraries, not every library. The invitation UI starts with every
  // library checked, so an owner who unchecks them all is deliberately granting nothing.
  return permissionsFor(config, id).libraries.includes(libraryId)
}

export function canWatchLiveTv(config: TuvoConfig, id: string) {
  return id === ownerId(config) || permissionsFor(config, id).liveTv
}

const RATING_RANK: Record<string, number> = {
  "TV-Y": 0,
  "TV-Y7": 0,
  G: 0,
  "TV-G": 0,
  "TV-PG": 1,
  PG: 1,
  "PG-13": 2,
  "TV-14": 2,
  R: 3,
  "TV-MA": 3,
  "NC-17": 4,
}

/** Whether an account's rating cap allows a title. A title with no rating is not hidden. */
export function canViewRating(config: TuvoConfig, id: string, rating?: string) {
  if (id === ownerId(config)) return true
  const cap = permissionsFor(config, id).maxRating.trim().toUpperCase()
  if (!cap || !rating) return true
  const allowed = RATING_RANK[cap]
  const value = RATING_RANK[rating.trim().toUpperCase()]
  if (allowed === undefined || value === undefined) return true
  return value <= allowed
}

export function verifyUser(config: TuvoConfig, name: string, password: string) {
  if (name.toLowerCase() === config.userName.toLowerCase()) {
    return passwordMatches(config, password) ? ownerUser(config) : null
  }
  const user = featureConfig(config).users.find((entry) => entry.name.toLowerCase() === name.toLowerCase())
  if (!user) return null
  const matches = (salt: string, hash: string) => {
    if (!salt || !hash) return false
    const given = scryptSync(password, salt, 64)
    const stored = Buffer.from(hash, "hex")
    return given.length === stored.length && timingSafeEqual(given, stored)
  }
  if (matches(user.passwordSalt, user.passwordHash)) return publicUser(user)
  // A household profile may have a PIN instead of a password. The sign-in field accepts either,
  // so a four-digit PIN works on the same screen as a password.
  if (user.pinSalt && user.pinHash && matches(user.pinSalt, user.pinHash)) return publicUser(user)
  return null
}

export function createInvite(
  config: TuvoConfig,
  email: string,
  permissions: UserPermissions,
): { invite: Invite; link: string } {
  const token = randomBytes(24).toString("hex")
  const now = new Date()
  const invite: Invite = {
    token,
    email,
    permissions,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + INVITE_DAYS * 24 * 60 * 60_000).toISOString(),
  }
  return { invite, link: `/invite/${token}` }
}

export function acceptInvite(
  config: TuvoConfig,
  token: string,
  name: string,
  password: string,
  pin?: string,
): { config: TuvoConfig; user: LocalUser } | { error: string } {
  const features = featureConfig(config)
  const invite = features.sharing.invites.find((entry) => entry.token === token)
  if (!invite) return { error: "This invitation is not valid." }
  if (invite.acceptedAt) return { error: "This invitation has already been used." }
  if (Date.parse(invite.expiresAt) < Date.now()) return { error: "This invitation has expired." }
  const clean = name.trim()
  if (!clean) return { error: "Choose a name." }
  if (clean.length > 40) return { error: "That name is too long." }
  if (password.length < 4) return { error: "Use at least four characters." }
  if (features.users.some((entry) => entry.name.toLowerCase() === clean.toLowerCase())) {
    return { error: "That name is already in use on this server." }
  }
  if (clean.toLowerCase() === config.userName.toLowerCase()) {
    return { error: "That name belongs to the server owner." }
  }
  const hashed = hashPassword(password)
  const pinHash = pin && /^\d{4}$/.test(pin) ? hashPassword(pin) : null
  const user: LocalUser = {
    id: randomBytes(12).toString("hex"),
    name: clean,
    passwordSalt: hashed.salt,
    passwordHash: hashed.hash,
    pinSalt: pinHash?.salt,
    pinHash: pinHash?.hash,
    permissions: invite.permissions,
    role: "friend",
    createdAt: new Date().toISOString(),
  }
  const nextInvites = features.sharing.invites.map((entry) =>
    entry.token === token ? { ...entry, acceptedAt: new Date().toISOString() } : entry,
  )
  return {
    config: withFeatures(config, {
      ...features,
      sharing: { ...features.sharing, invites: nextInvites },
      users: [...features.users, user],
    }),
    user,
  }
}

export function updateUser(
  config: TuvoConfig,
  id: string,
  patch: { permissions?: Partial<UserPermissions>; pin?: string; remove?: boolean },
): TuvoConfig {
  const features = featureConfig(config)
  if (patch.remove) {
    return withFeatures(config, { ...features, users: features.users.filter((entry) => entry.id !== id) })
  }
  const users = features.users.map((entry) => {
    if (entry.id !== id) return entry
    const permissions = { ...entry.permissions, ...(patch.permissions || {}) }
    if (patch.pin !== undefined) {
      if (patch.pin === "") return { ...entry, permissions, pinSalt: undefined, pinHash: undefined }
      if (/^\d{4}$/.test(patch.pin)) {
        const hashed = hashPassword(patch.pin)
        return { ...entry, permissions, pinSalt: hashed.salt, pinHash: hashed.hash }
      }
    }
    return { ...entry, permissions }
  })
  return withFeatures(config, { ...features, users })
}

/* ------------------------------------------------------------------------------------------------
 * Live TV: M3U / XMLTV parsing, HDHomeRun discovery, channel mapping and DVR.
 * ---------------------------------------------------------------------------------------------- */

interface ParsedChannel {
  name: string
  number: string
  tvgId?: string
  logo?: string
  group?: string
  streamUrl: string
}

interface ParsedProgram {
  channelKey: string
  title: string
  subTitle?: string
  description?: string
  start: string
  end: string
  icon?: string
  episode?: string
}

function md5(value: string) {
  return createHash("md5").update(value).digest("hex")
}

function attr(line: string, name: string) {
  const match = new RegExp(`${name}="([^"]*)"`, "i").exec(line)
  return match ? match[1].trim() : ""
}

function cleanNumber(value: string, fallback: number) {
  const number = value.replace(/[^\d.]/g, "")
  return number || String(fallback)
}

export function parseM3u(text: string, base?: string): ParsedChannel[] {
  const lines = text.split(/\r?\n/)
  const channels: ParsedChannel[] = []
  let pending: { name: string; attrs: string } | null = null
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (/^#EXTINF:/i.test(line)) {
      const comma = line.indexOf(",")
      const attrs = comma >= 0 ? line.slice(0, comma) : line
      const name = comma >= 0 ? line.slice(comma + 1).trim() : ""
      pending = { name, attrs }
      continue
    }
    if (line.startsWith("#")) continue
    if (!pending) continue
    let streamUrl = line
    try {
      if (base && /^https?:/i.test(base)) streamUrl = new URL(line, base).toString()
      else if (base && !/^[a-z]+:/i.test(line)) streamUrl = path.resolve(path.dirname(base), line)
    } catch {
      // Keep the address as written when it cannot be resolved.
    }
    const number = cleanNumber(attr(pending.attrs, "tvg-chno") || attr(pending.attrs, "channel-number"), channels.length + 1)
    channels.push({
      name: pending.name || `Channel ${number}`,
      number,
      tvgId: attr(pending.attrs, "tvg-id") || undefined,
      logo: attr(pending.attrs, "tvg-logo") || undefined,
      group: attr(pending.attrs, "group-title") || undefined,
      streamUrl,
    })
    pending = null
  }
  return channels
}

function xmltvDate(value: string) {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{4})?/.exec(value.trim())
  if (!match) return ""
  const [, year, month, day, hour, minute, second = "00", zone = "+0000"] = match
  const offset = `${zone.slice(0, 3)}:${zone.slice(3)}`
  const parsed = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}${offset}`)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : ""
}

function xmlValue(block: string, tag: string) {
  const match = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(block)
  if (!match) return ""
  return match[1]
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim()
}

export function parseXmltv(text: string): ParsedProgram[] {
  const programs: ParsedProgram[] = []
  const blocks = text.match(/<programme\b[\s\S]*?<\/programme>/gi) || []
  for (const block of blocks) {
    const open = /<programme\b([^>]*)>/i.exec(block)
    if (!open) continue
    const attrs = open[1]
    const channelKey = attr(attrs, "channel")
    const start = xmltvDate(attr(attrs, "start"))
    const end = xmltvDate(attr(attrs, "stop"))
    if (!channelKey || !start || !end) continue
    const title = xmlValue(block, "title")
    if (!title) continue
    const icon = /<icon\b[^>]*src="([^"]+)"/i.exec(block)
    programs.push({
      channelKey,
      title,
      subTitle: xmlValue(block, "sub-title") || undefined,
      description: xmlValue(block, "desc") || undefined,
      start,
      end,
      icon: icon ? icon[1] : undefined,
      episode: xmlValue(block, "episode-num") || undefined,
    })
  }
  return programs
}

async function readText(source: string): Promise<string> {
  if (/^https?:/i.test(source)) {
    const response = await fetch(source, { signal: AbortSignal.timeout(20_000) })
    if (!response.ok) throw new Error(`The source answered ${response.status}.`)
    const buffer = Buffer.from(await response.arrayBuffer())
    return buffer[0] === 0x1f && buffer[1] === 0x8b ? gunzipSync(buffer).toString("utf8") : buffer.toString("utf8")
  }
  const buffer = await fs.readFile(source)
  return buffer[0] === 0x1f && buffer[1] === 0x8b ? gunzipSync(buffer).toString("utf8") : buffer.toString("utf8")
}

function normalizeDeviceUrl(value: string) {
  const trimmed = value.trim().replace(/\/+$/, "")
  if (!trimmed) return ""
  return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
}

interface HdHomeRunDevice {
  deviceUrl: string
  name: string
  model: string
  tuners: number
}

export async function discoverHdHomeRun(timeout = 1800): Promise<HdHomeRunDevice[]> {
  const found = new Map<string, HdHomeRunDevice>()
  const add = (device: HdHomeRunDevice) => {
    if (device.deviceUrl) found.set(device.deviceUrl, device)
  }
  const probe = async (address: string) => {
    const base = normalizeDeviceUrl(address)
    if (!base) return
    try {
      const response = await fetch(`${base}/discover.json`, { signal: AbortSignal.timeout(1200) })
      if (!response.ok) return
      const info = (await response.json()) as Record<string, unknown>
      add({
        deviceUrl: base,
        name: String(info.FriendlyName || info.ModelName || "HDHomeRun"),
        model: String(info.ModelName || info.ModelNumber || "HDHomeRun"),
        tuners: Number(info.TunerCount) || 0,
      })
    } catch {
      // Not an HDHomeRun, or it is not answering.
    }
  }
  await new Promise<void>((resolve) => {
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true })
    let done = false
    const finish = () => {
      if (done) return
      done = true
      try {
        socket.close()
      } catch {
        // Already closed.
      }
      resolve()
    }
    socket.on("message", (message, from) => {
      const text = message.toString("utf8")
      try {
        const payload = JSON.parse(text) as Record<string, unknown>
        if (payload.Discovery || payload.Name || payload.FriendlyName) {
          const address = String(payload.BaseURL || payload.Address || `http://${from.address}`)
          void probe(address)
        }
      } catch {
        // A plain address is also a valid answer from some firmware.
        if (/^https?:\/\//i.test(text.trim())) void probe(text.trim())
      }
    })
    socket.on("error", finish)
    socket.bind(() => {
      try {
        socket.setBroadcast(true)
        const request = Buffer.from(JSON.stringify({ Name: "HDHomeRun", Discovery: 1 }))
        socket.send(request, 65001, "255.255.255.255")
      } catch {
        // A network that forbids broadcast simply finds nothing.
      }
      setTimeout(finish, timeout)
    })
  })
  return [...found.values()]
}

async function hdHomeRunChannels(source: LiveSource): Promise<ParsedChannel[]> {
  const base = normalizeDeviceUrl(source.deviceUrl || source.url || "")
  if (!base) return []
  const response = await fetch(`${base}/lineup.json`, { signal: AbortSignal.timeout(10_000) })
  if (!response.ok) throw new Error(`The HDHomeRun lineup answered ${response.status}.`)
  const lineup = (await response.json()) as Record<string, unknown>[]
  return lineup
    .map((entry, index): ParsedChannel | null => {
      const url = String(entry.URL || "")
      if (!url) return null
      return {
        name: String(entry.GuideName || entry.Name || `Channel ${index + 1}`),
        number: cleanNumber(String(entry.GuideNumber || entry.ChannelNumber || index + 1), index + 1),
        tvgId: String(entry.GuideNumber || entry.ChannelNumber || "") || undefined,
        streamUrl: url,
      }
    })
    .filter((entry): entry is ParsedChannel => entry !== null)
}

function channelId(sourceId: string, channel: ParsedChannel) {
  return md5(`${ID_SEEDS.liveChannel}${sourceId}:${channel.tvgId || channel.number}:${channel.name}`)
}

function mapGuide(channels: LiveChannel[], programs: ParsedProgram[]): TunarrProgram[] {
  const byTvg = new Map<string, LiveChannel>()
  const byNumber = new Map<string, LiveChannel>()
  for (const channel of channels) {
    if (channel.tvgId) byTvg.set(channel.tvgId.toLowerCase(), channel)
    byNumber.set(channel.number.toLowerCase(), channel)
  }
  return programs
    .map((program) => {
      const key = program.channelKey.toLowerCase()
      const channel = byTvg.get(key) || byNumber.get(key)
      if (!channel) return null
      return {
        Id: md5(`${ID_SEEDS.liveProgram}${channel.id}:${program.start}:${program.title}`),
        Name: program.title,
        Type: "Program" as const,
        ChannelId: channel.id,
        ChannelName: channel.name,
        StartDate: program.start,
        EndDate: program.end,
        Overview: program.description || "",
        EpisodeTitle: program.subTitle || "",
      }
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
}

export interface LiveRefreshResult {
  channels: LiveChannel[]
  programs: ReturnType<typeof mapGuide>
  errors: string[]
}

export async function refreshLiveTv(config: TuvoConfig): Promise<LiveRefreshResult> {
  const features = featureConfig(config)
  const previous = new Map(features.liveTv.channels.map((channel) => [channel.id, channel]))
  const channels: LiveChannel[] = []
  const programs: ParsedProgram[] = []
  const errors: string[] = []

  const sources = [...features.liveTv.sources]
  // The older Tunarr fields are a source too, so an installation that already had Live TV keeps
  // its channels when the unified manager is opened for the first time.
  if (config.tunarrPlaylistUrl && !sources.some((source) => source.id === "tunarr")) {
    sources.push({
      id: "tunarr",
      kind: "m3u",
      name: "Tunarr",
      url: config.tunarrPlaylistUrl,
      guideUrl: config.tunarrXmltvUrl,
      enabled: true,
      createdAt: config.createdAt,
    })
  }

  for (const source of sources.filter((entry) => entry.enabled)) {
    try {
      const parsed =
        source.kind === "hdhomerun"
          ? await hdHomeRunChannels(source)
          : parseM3u(await readText(source.url || ""), source.url)
      for (const channel of parsed) {
        const id = channelId(source.id, channel)
        const old = previous.get(id)
        channels.push({
          id,
          sourceId: source.id,
          sourceName: source.name,
          name: old?.name || channel.name,
          number: old?.number || channel.number,
          tvgId: channel.tvgId,
          logo: channel.logo,
          group: channel.group,
          streamUrl: channel.streamUrl,
          guideId: channel.tvgId || channel.number,
          hidden: old?.hidden || false,
          order: old?.order ?? channels.length,
        })
      }
      if (source.guideUrl) {
        programs.push(...parseXmltv(await readText(source.guideUrl)))
      }
    } catch (error) {
      errors.push(`${source.name}: ${error instanceof Error ? error.message : "could not be read"}`)
    }
  }

  channels.sort((left, right) => left.order - right.order || left.number.localeCompare(right.number, undefined, { numeric: true }))
  return { channels, programs: mapGuide(channels, programs), errors }
}

export function publicLiveChannel(channel: LiveChannel) {
  return {
    Id: channel.id,
    Name: channel.name,
    Type: "TvChannel",
    ChannelNumber: channel.number,
    ChannelName: channel.name,
    ImageTags: channel.logo ? { Primary: "live" } : undefined,
    UserData: {},
    MediaSources: [
      {
        Id: channel.id,
        Path: channel.streamUrl,
        Container: /\.m3u8(\?|$)/i.test(channel.streamUrl) ? "m3u8" : "ts",
        SupportsDirectPlay: true,
        SupportsDirectStream: true,
        SupportsTranscoding: true,
        DirectStreamUrl: `/Live/Stream/${encodeURIComponent(channel.id)}`,
        MediaStreams: [],
      },
    ],
  }
}

export function liveTvConfigured(config: TuvoConfig) {
  const features = featureConfig(config)
  return features.liveTv.sources.some((source) => source.enabled) || Boolean(config.tunarrPlaylistUrl)
}

export function liveChannel(config: TuvoConfig, id: string) {
  return featureConfig(config).liveTv.channels.find((channel) => channel.id === id) || null
}

export function liveChannels(config: TuvoConfig) {
  return featureConfig(config).liveTv.channels.filter((channel) => !channel.hidden)
}

export async function livePrograms(config: TuvoConfig) {
  const features = featureConfig(config)
  const result = await refreshLiveTv(config).catch(() => null)
  if (result) return result.programs
  return mapGuide(features.liveTv.channels, [])
}

/* ------------------------------------------------------------------------------------------------
 * DVR: a small scheduler that records a channel's stream to disk and optionally runs Comskip.
 * ---------------------------------------------------------------------------------------------- */

function safeName(value: string) {
  return value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Recording"
}

export function startDvr(options: {
  config: () => TuvoConfig
  save: (config: TuvoConfig) => Promise<void>
  ffmpeg: string
  log: (message: string) => void
}) {
  let stopped = false
  let running = false
  const tick = async () => {
    if (stopped || running) return
    running = true
    try {
      const config = options.config()
      const features = featureConfig(config)
      const now = Date.now()
      let changed = false
      const recordings = [...features.liveTv.recordings]
      for (const recording of recordings) {
        if (recording.status !== "scheduled") continue
        const start = Date.parse(recording.start)
        const end = Date.parse(recording.end)
        if (!Number.isFinite(start) || !Number.isFinite(end) || now < start || now >= end) continue
        const channel = features.liveTv.channels.find((entry) => entry.id === recording.channelId)
        if (!channel) {
          recording.status = "failed"
          recording.error = "The channel is no longer in the lineup."
          changed = true
          continue
        }
        recording.status = "recording"
        changed = true
        const dir = features.liveTv.recordingDir || path.join(dataDir(), "recordings")
        await fs.mkdir(dir, { recursive: true }).catch(() => {})
        const stamp = new Date(start).toISOString().replace(/[:.]/g, "-").slice(0, 19)
        const file = path.join(dir, `${safeName(recording.title)} ${stamp}.ts`)
        const seconds = Math.max(1, Math.round((end - now) / 1000))
        const child = spawn(options.ffmpeg, [
          "-hide_banner", "-loglevel", "error", "-nostdin",
          "-rw_timeout", "20000000", "-reconnect", "1", "-reconnect_streamed", "1",
          "-i", channel.streamUrl, "-t", String(seconds), "-c", "copy", "-y", file,
        ], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] })
        let stderr = ""
        child.stderr?.on("data", (chunk: Buffer) => {
          stderr = (stderr + chunk.toString()).slice(-2000)
        })
        child.on("exit", (code) => {
          void (async () => {
            const latest = featureConfig(options.config())
            const target = latest.liveTv.recordings.find((entry) => entry.id === recording.id)
            if (target) {
              target.status = code === 0 ? "completed" : "failed"
              target.file = file
              if (code !== 0) target.error = stderr.split(/\r?\n/).filter(Boolean).slice(-1)[0] || "ffmpeg stopped."
              await options.save(withFeatures(options.config(), { ...latest, liveTv: { ...latest.liveTv, recordings: latest.liveTv.recordings } }))
            }
            if (code === 0 && latest.liveTv.comskip && latest.liveTv.comskipPath) {
              const comskip = spawn(latest.liveTv.comskipPath, [file], { windowsHide: true, stdio: "ignore" })
              comskip.on("error", () => options.log("Comskip could not be started."))
            }
          })().catch(() => {})
        })
      }
      if (changed) {
        await options.save(withFeatures(config, { ...features, liveTv: { ...features.liveTv, recordings } }))
      }
    } catch (error) {
      options.log(`DVR: ${error instanceof Error ? error.message : "scheduler failed"}`)
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => void tick(), 15_000)
  void tick()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}

/* ------------------------------------------------------------------------------------------------
 * Remote access: Tailscale status and the encoders this machine can offer.
 * ---------------------------------------------------------------------------------------------- */

function run(command: string, args: string[], timeout = 12_000) {
  return new Promise<{ code: number; output: string }>((resolve) => {
    const child = spawn(command, args, { windowsHide: true })
    let output = ""
    const finish = (code: number) => {
      try {
        child.kill()
      } catch {
        // It has already exited.
      }
      resolve({ code, output })
    }
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on("error", (error) => {
      output += error.message
      finish(1)
    })
    child.on("exit", (code) => finish(code ?? 1))
    setTimeout(() => finish(1), timeout)
  })
}

export interface TailscaleState {
  installed: boolean
  connected: boolean
  hostname: string
  addresses: string[]
  message: string
}

export async function tailscaleStatus(): Promise<TailscaleState> {
  const result = await run("tailscale", ["status", "--json"], 8000)
  if (result.code !== 0) {
    return {
      installed: !/not found|ENOENT/i.test(result.output),
      connected: false,
      hostname: "",
      addresses: [],
      message: result.output.trim() || "Tailscale is not installed or is not running.",
    }
  }
  try {
    const payload = JSON.parse(result.output) as {
      BackendState?: string
      Self?: { DNSName?: string; TailscaleIPs?: string[] }
    }
    const addresses = payload.Self?.TailscaleIPs || []
    return {
      installed: true,
      connected: payload.BackendState === "Running",
      hostname: (payload.Self?.DNSName || "").replace(/\.$/, ""),
      addresses,
      message: payload.BackendState === "Running" ? "Connected to your tailnet." : `Tailscale is ${payload.BackendState || "not connected"}.`,
    }
  } catch {
    return { installed: true, connected: false, hostname: "", addresses: [], message: "Tailscale answered in an unexpected form." }
  }
}

export async function connectTailscale(hostname: string) {
  const args = ["up", "--accept-routes"]
  if (hostname.trim()) args.push("--hostname", hostname.trim())
  const result = await run("tailscale", args, 25_000)
  const login = /(https:\/\/login\.tailscale\.com\/[^\s]+)/.exec(result.output)
  return {
    ok: result.code === 0,
    loginUrl: login ? login[1] : "",
    message: result.output.trim() || (result.code === 0 ? "Tailscale is connected." : "Tailscale did not connect."),
  }
}

export interface EncoderState {
  amd: boolean
  nvidia: boolean
  intel: boolean
  cpu: boolean
  /** The same hardware, asked for H.265 rather than H.264. */
  hevcAmd: boolean
  hevcNvidia: boolean
  hevcIntel: boolean
  hevcCpu: boolean
  selected: TranscodeProfile
}

let encoderCache: { at: number; value: EncoderState } | null = null

async function encoderWorks(ffmpeg: string, encoder: string) {
  const result = await run(
    ffmpeg,
    [
      "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=black:s=640x360:d=0.1",
      "-c:v", encoder, "-f", "null", "-",
    ],
    5000,
  )
  return result.code === 0
}

export async function detectEncoders(ffmpeg: string, selected: TranscodeProfile): Promise<EncoderState> {
  if (encoderCache && Date.now() - encoderCache.at < 60_000) return { ...encoderCache.value, selected }
  const result = await run(ffmpeg, ["-hide_banner", "-encoders"], 10_000)
  const text = result.output
  const listed = {
    amd: /h264_amf/i.test(text),
    nvidia: /h264_nvenc/i.test(text),
    intel: /h264_qsv/i.test(text),
    cpu: /libx264/i.test(text),
    hevcAmd: /hevc_amf/i.test(text),
    hevcNvidia: /hevc_nvenc/i.test(text),
    hevcIntel: /hevc_qsv/i.test(text),
    hevcCpu: /libx265/i.test(text),
  }
  // A build can list an encoder without the hardware or driver it needs. A tenth of a second of
  // black is enough to tell the difference, and the answer is kept for a minute. HEVC is probed
  // apart from H.264 because a driver can offer one and refuse the other.
  const wanted = (profile: TranscodeProfile) => selected === "auto" || selected === profile
  const [amd, nvidia, intel, hevcAmd, hevcNvidia, hevcIntel] = await Promise.all([
    listed.amd && wanted("amd") ? encoderWorks(ffmpeg, "h264_amf") : Promise.resolve(false),
    listed.nvidia && wanted("nvidia") ? encoderWorks(ffmpeg, "h264_nvenc") : Promise.resolve(false),
    listed.intel && wanted("intel") ? encoderWorks(ffmpeg, "h264_qsv") : Promise.resolve(false),
    // H.265 may fall back to any working hardware encoder before the CPU, so every listed
    // hardware encoder is probed even when the owner picked a different one first.
    listed.hevcAmd && selected !== "cpu" ? encoderWorks(ffmpeg, "hevc_amf") : Promise.resolve(false),
    listed.hevcNvidia && selected !== "cpu" ? encoderWorks(ffmpeg, "hevc_nvenc") : Promise.resolve(false),
    listed.hevcIntel && selected !== "cpu" ? encoderWorks(ffmpeg, "hevc_qsv") : Promise.resolve(false),
  ])
  const value: EncoderState = {
    amd,
    nvidia,
    intel,
    cpu: listed.cpu,
    hevcAmd,
    hevcNvidia,
    hevcIntel,
    hevcCpu: listed.hevcCpu,
    selected,
  }
  encoderCache = { at: Date.now(), value }
  return value
}

/* ------------------------------------------------------------------------------------------------
 * SMTP: a small, dependency-free sender for invitation mail.
 * ---------------------------------------------------------------------------------------------- */

function smtpRead(socket: net.Socket | tls.TLSSocket, buffer: { text: string }) {
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The mail server did not answer.")), 12_000)
    const onData = (chunk: Buffer) => {
      buffer.text += chunk.toString("utf8")
      const lines = buffer.text.split(/\r?\n/)
      // A reply is complete when its last line starts with three digits and a space.
      const last = lines.filter(Boolean).slice(-1)[0] || ""
      if (!/^\d{3} /.test(last)) return
      clearTimeout(timer)
      socket.off("data", onData)
      const reply = buffer.text
      buffer.text = ""
      resolve(reply)
    }
    socket.on("data", onData)
    socket.once("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

async function smtpCommand(socket: net.Socket | tls.TLSSocket, buffer: { text: string }, command: string) {
  socket.write(`${command}\r\n`)
  const reply = await smtpRead(socket, buffer)
  if (!/^[23]/.test(reply.trim())) throw new Error(reply.trim() || "The mail server refused the message.")
  return reply
}

export async function sendInviteMail(smtp: SmtpConfig, to: string, link: string, serverName: string) {
  let socket: net.Socket | tls.TLSSocket = smtp.secure
    ? tls.connect({ host: smtp.host, port: smtp.port, servername: smtp.host })
    : net.connect({ host: smtp.host, port: smtp.port })
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve())
    socket.once("error", reject)
    socket.setTimeout(12_000, () => reject(new Error("The mail server did not answer.")))
  })
  const buffer = { text: "" }
  try {
    await smtpRead(socket, buffer)
    await smtpCommand(socket, buffer, `EHLO ${serverName.replace(/[^\w.-]/g, "") || "tuvo.local"}`)
    if (!smtp.secure && smtp.port === 587) {
      await smtpCommand(socket, buffer, "STARTTLS")
      const secured = tls.connect({ socket, servername: smtp.host })
      await new Promise<void>((resolve, reject) => {
        secured.once("secureConnect", () => resolve())
        secured.once("error", reject)
      })
      socket = secured as unknown as net.Socket
      await smtpCommand(socket, buffer, `EHLO ${serverName.replace(/[^\w.-]/g, "") || "tuvo.local"}`)
    }
    if (smtp.user) {
      await smtpCommand(socket, buffer, "AUTH LOGIN")
      await smtpCommand(socket, buffer, Buffer.from(smtp.user).toString("base64"))
      await smtpCommand(socket, buffer, Buffer.from(smtp.pass).toString("base64"))
    }
    await smtpCommand(socket, buffer, `MAIL FROM:<${smtp.from}>`)
    await smtpCommand(socket, buffer, `RCPT TO:<${to}>`)
    await smtpCommand(socket, buffer, "DATA")
    const body = [
      `From: ${serverName} <${smtp.from}>`,
      `To: ${to}`,
      `Subject: You are invited to ${serverName} on TUVO`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "",
      `You have been invited to ${serverName} on TUVO.`,
      "",
      "Open this single-use link to choose your name and password:",
      link,
      "",
      "If you were not expecting this invitation, you can ignore it.",
      "",
      ".",
    ].join("\r\n")
    socket.write(body + "\r\n")
    await smtpRead(socket, buffer)
    await smtpCommand(socket, buffer, "QUIT")
  } finally {
    socket.end()
  }
}

/* ------------------------------------------------------------------------------------------------
 * HTTP API used by the app's Settings pages. The media server has already checked that the token
 * belongs to the owner before this is called.
 * ---------------------------------------------------------------------------------------------- */

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, HEAD, POST, DELETE, OPTIONS",
    "access-control-allow-headers":
      "Authorization, Content-Type, X-Emby-Authorization, X-Emby-Token, X-MediaBrowser-Token, Range",
  })
  res.end(text)
}

async function readJson(req: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  if (chunks.length === 0) return {} as Record<string, unknown>
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
  } catch {
    return {} as Record<string, unknown>
  }
}

function list(value: unknown) {
  return Array.isArray(value) ? value.map((entry) => String(entry)).filter(Boolean) : []
}

function permissions(value: unknown): UserPermissions {
  const input = (value || {}) as Record<string, unknown>
  return {
    libraries: list(input.libraries),
    liveTv: Boolean(input.liveTv),
    downloads: Boolean(input.downloads),
    maxRating: String(input.maxRating || ""),
  }
}

export async function featureState(options: FeatureOptions) {
  const config = options.store.config()
  const features = featureConfig(config)
  const [tailscale, encoders] = await Promise.all([
    tailscaleStatus(),
    detectEncoders(options.ffmpeg, features.remoteAccess.transcodeProfile),
  ])
  const base = options.baseUrl().replace(/\/+$/, "")
  return {
    liveTv: {
      sources: features.liveTv.sources,
      channels: features.liveTv.channels,
      recordings: features.liveTv.recordings,
      recordingDir: features.liveTv.recordingDir,
      comskip: features.liveTv.comskip,
      comskipPath: features.liveTv.comskipPath,
      lastRefresh: features.liveTv.lastRefresh,
    },
    remoteAccess: {
      ...features.remoteAccess,
      tailscale,
      encoders,
      serverUrl: base,
    },
    sharing: {
      users: allUsers(config),
      invites: features.sharing.invites.map((invite) => ({
        ...invite,
        link: `${base}/invite/${invite.token}`,
      })),
      smtp: features.sharing.smtp
        ? {
            host: features.sharing.smtp.host,
            port: features.sharing.smtp.port,
            secure: features.sharing.smtp.secure,
            user: features.sharing.smtp.user,
            from: features.sharing.smtp.from,
            configured: true,
          }
        : { host: "", port: 587, secure: false, user: "", from: "", configured: false },
      syncRatingsToNfo: features.sharing.syncRatingsToNfo,
      libraries: options.libraries(),
    },
  }
}

export async function handleFeatures(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  method: string,
  options: FeatureOptions,
): Promise<boolean> {
  if (!url.pathname.startsWith("/tuvo/features")) return false
  const route = url.pathname.slice("/tuvo/features".length) || "/"
  const config = options.store.config()
  const features = featureConfig(config)
  const save = async (next: FeatureConfig) => options.store.save(withFeatures(options.store.config(), next))

  if (route === "/" && method === "GET") {
    sendJson(res, 200, await featureState(options))
    return true
  }

  if (route === "/live/sources" && method === "POST") {
    const body = await readJson(req)
    const input = (body.source || {}) as Record<string, unknown>
    const kind = input.kind === "hdhomerun" ? "hdhomerun" : "m3u"
    const name = String(input.name || "").trim() || (kind === "hdhomerun" ? "HDHomeRun" : "IPTV playlist")
    const sourceUrl = String(input.url || "").trim()
    const deviceUrl = String(input.deviceUrl || "").trim()
    const guideUrl = String(input.guideUrl || "").trim()
    if (kind === "m3u" && !sourceUrl) {
      sendJson(res, 400, { error: "Enter a playlist URL or a local .m3u file." })
      return true
    }
    if (kind === "hdhomerun" && !deviceUrl && !sourceUrl) {
      sendJson(res, 400, { error: "Enter the HDHomeRun's address, for example 192.168.1.40." })
      return true
    }
    const id = String(input.id || "").trim() || randomBytes(8).toString("hex")
    const source: LiveSource = {
      id,
      kind,
      name,
      url: sourceUrl || undefined,
      guideUrl: guideUrl || undefined,
      deviceUrl: deviceUrl || undefined,
      enabled: input.enabled !== false,
      createdAt: features.liveTv.sources.find((entry) => entry.id === id)?.createdAt || new Date().toISOString(),
    }
    const sources = features.liveTv.sources.some((entry) => entry.id === id)
      ? features.liveTv.sources.map((entry) => (entry.id === id ? source : entry))
      : [...features.liveTv.sources, source]
    await save({ ...features, liveTv: { ...features.liveTv, sources } })
    const refreshed = await refreshLiveTv(options.store.config()).catch(() => null)
    if (refreshed) {
      await save({
        ...featureConfig(options.store.config()),
        liveTv: {
          ...featureConfig(options.store.config()).liveTv,
          channels: refreshed.channels,
          lastRefresh: new Date().toISOString(),
        },
      })
    }
    sendJson(res, 200, { ok: true, source, errors: refreshed?.errors || [] })
    return true
  }

  if (route === "/live/sources/remove" && method === "POST") {
    const body = await readJson(req)
    const id = String(body.id || "")
    const sources = features.liveTv.sources.filter((entry) => entry.id !== id)
    const channels = features.liveTv.channels.filter((entry) => entry.sourceId !== id)
    await save({ ...features, liveTv: { ...features.liveTv, sources, channels } })
    sendJson(res, 200, { ok: true })
    return true
  }

  if (route === "/live/discover" && method === "POST") {
    const devices = await discoverHdHomeRun()
    sendJson(res, 200, { devices })
    return true
  }

  if (route === "/live/refresh" && method === "POST") {
    const refreshed = await refreshLiveTv(config)
    await save({
      ...features,
      liveTv: {
        ...features.liveTv,
        channels: refreshed.channels,
        lastRefresh: new Date().toISOString(),
      },
    })
    sendJson(res, 200, { ok: true, channels: refreshed.channels.length, errors: refreshed.errors })
    return true
  }

  if (route === "/live/channels" && method === "POST") {
    const body = await readJson(req)
    const updates = Array.isArray(body.channels) ? (body.channels as Record<string, unknown>[]) : []
    const byId = new Map(updates.map((entry) => [String(entry.id || ""), entry]))
    const channels = features.liveTv.channels.map((channel) => {
      const update = byId.get(channel.id)
      if (!update) return channel
      return {
        ...channel,
        hidden: update.hidden === undefined ? channel.hidden : Boolean(update.hidden),
        order: Number.isFinite(Number(update.order)) ? Number(update.order) : channel.order,
        name: String(update.name || channel.name).trim() || channel.name,
        number: String(update.number || channel.number).trim() || channel.number,
      }
    })
    await save({ ...features, liveTv: { ...features.liveTv, channels } })
    sendJson(res, 200, { ok: true })
    return true
  }

  if (route === "/live/settings" && method === "POST") {
    const body = await readJson(req)
    const recordingDir = String(body.recordingDir || "").trim()
    const comskipPath = String(body.comskipPath || "").trim()
    await save({
      ...features,
      liveTv: {
        ...features.liveTv,
        recordingDir: recordingDir || features.liveTv.recordingDir,
        comskip: Boolean(body.comskip),
        comskipPath,
      },
    })
    sendJson(res, 200, { ok: true })
    return true
  }

  if (route === "/live/recordings" && method === "POST") {
    const body = await readJson(req)
    const channelId = String(body.channelId || "")
    const channel = features.liveTv.channels.find((entry) => entry.id === channelId)
    if (!channel) {
      sendJson(res, 400, { error: "Choose a channel first." })
      return true
    }
    const start = Date.parse(String(body.start || ""))
    const end = Date.parse(String(body.end || ""))
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      sendJson(res, 400, { error: "Choose a start and end time." })
      return true
    }
    const recording: DvrRecording = {
      id: randomBytes(8).toString("hex"),
      channelId,
      channelName: channel.name,
      title: String(body.title || channel.name).trim() || channel.name,
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      status: "scheduled",
      createdAt: new Date().toISOString(),
    }
    await save({ ...features, liveTv: { ...features.liveTv, recordings: [...features.liveTv.recordings, recording] } })
    sendJson(res, 200, { ok: true, recording })
    return true
  }

  if (route === "/live/recordings/cancel" && method === "POST") {
    const body = await readJson(req)
    const id = String(body.id || "")
    const recordings = features.liveTv.recordings.map((entry) =>
      entry.id === id && entry.status === "scheduled" ? { ...entry, status: "cancelled" as const } : entry,
    )
    await save({ ...features, liveTv: { ...features.liveTv, recordings } })
    sendJson(res, 200, { ok: true })
    return true
  }

  if (route === "/remote" && method === "POST") {
    const body = await readJson(req)
    const mode = body.mode === "mesh" || body.mode === "direct" ? body.mode : "off"
    const tlsMode = body.tls === "reverse-proxy" || body.tls === "off" ? body.tls : "auto"
    const profile = ["amd", "nvidia", "intel", "cpu"].includes(String(body.transcodeProfile))
      ? (body.transcodeProfile as TranscodeProfile)
      : "auto"
    const publicUrl = String(body.publicUrl || "").trim().replace(/\/+$/, "")
    if (publicUrl && !/^https?:\/\//i.test(publicUrl)) {
      sendJson(res, 400, { error: "Use a full URL, for example https://media.example.com." })
      return true
    }
    await save({
      ...features,
      remoteAccess: {
        ...features.remoteAccess,
        mode,
        publicUrl,
        tls: tlsMode,
        transcodeProfile: profile,
        tailscaleHostname: String(body.tailscaleHostname || features.remoteAccess.tailscaleHostname || "").trim(),
      },
    })
    sendJson(res, 200, { ok: true })
    return true
  }

  if (route === "/remote/tailscale" && method === "POST") {
    const body = await readJson(req)
    if (body.action === "connect") {
      const result = await connectTailscale(String(body.hostname || features.remoteAccess.tailscaleHostname || ""))
      sendJson(res, 200, result)
      return true
    }
    sendJson(res, 200, await tailscaleStatus())
    return true
  }

  if (route === "/sharing/smtp" && method === "POST") {
    const body = await readJson(req)
    const host = String(body.host || "").trim()
    const smtp: SmtpConfig | undefined = host
      ? {
          host,
          port: Number(body.port) || 587,
          secure: Boolean(body.secure),
          user: String(body.user || "").trim(),
          pass: String(body.pass || ""),
          from: String(body.from || body.user || "").trim(),
        }
      : undefined
    if (smtp && !smtp.from) {
      sendJson(res, 400, { error: "Enter the address invitations are sent from." })
      return true
    }
    await save({ ...features, sharing: { ...features.sharing, smtp } })
    sendJson(res, 200, { ok: true })
    return true
  }

  if (route === "/sharing/ratings" && method === "POST") {
    const body = await readJson(req)
    await save({
      ...features,
      sharing: { ...features.sharing, syncRatingsToNfo: Boolean(body.syncRatingsToNfo) },
    })
    sendJson(res, 200, { ok: true })
    return true
  }

  if (route === "/sharing/invites" && method === "POST") {
    const body = await readJson(req)
    const email = String(body.email || "").trim()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      sendJson(res, 400, { error: "Enter a valid email address." })
      return true
    }
    const { invite, link } = createInvite(config, email, permissions(body.permissions))
    const next = { ...features, sharing: { ...features.sharing, invites: [...features.sharing.invites, invite] } }
    await save(next)
    const fullLink = `${options.baseUrl().replace(/\/+$/, "")}${link}`
    let sent = false
    let mailError = ""
    if (next.sharing.smtp) {
      try {
        await sendInviteMail(next.sharing.smtp, email, fullLink, config.serverName)
        sent = true
      } catch (error) {
        mailError = error instanceof Error ? error.message : "The invitation could not be emailed."
      }
    }
    sendJson(res, 200, { ok: true, invite: { ...invite, link: fullLink }, sent, mailError })
    return true
  }

  if (route === "/sharing/invites/revoke" && method === "POST") {
    const body = await readJson(req)
    const token = String(body.token || "")
    const invites = features.sharing.invites.filter((entry) => entry.token !== token)
    await save({ ...features, sharing: { ...features.sharing, invites } })
    sendJson(res, 200, { ok: true })
    return true
  }

  if (route === "/sharing/users/local" && method === "POST") {
    const body = await readJson(req)
    const name = String(body.name || "").trim()
    const password = String(body.password || "")
    if (!name) {
      sendJson(res, 400, { error: "Choose a name for the profile." })
      return true
    }
    if (name.length > 40) {
      sendJson(res, 400, { error: "That name is too long." })
      return true
    }
    if (password.length < 4) {
      sendJson(res, 400, { error: "Use at least four characters." })
      return true
    }
    if (name.toLowerCase() === config.userName.toLowerCase() || features.users.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) {
      sendJson(res, 409, { error: "That name is already in use on this server." })
      return true
    }
    const hashed = hashPassword(password)
    const pinValue = String(body.pin || "")
    const pinHash = /^\d{4}$/.test(pinValue) ? hashPassword(pinValue) : null
    const user: LocalUser = {
      id: randomBytes(12).toString("hex"),
      name,
      passwordSalt: hashed.salt,
      passwordHash: hashed.hash,
      pinSalt: pinHash?.salt,
      pinHash: pinHash?.hash,
      permissions: permissions(body.permissions),
      role: "local",
      createdAt: new Date().toISOString(),
    }
    await save({ ...features, users: [...features.users, user] })
    sendJson(res, 200, { ok: true, user: publicUser(user) })
    return true
  }

  if (route === "/sharing/users" && method === "POST") {
    const body = await readJson(req)
    const id = String(body.id || "")
    if (body.rename !== undefined) {
      const name = String(body.rename || "").trim()
      if (!name) {
        sendJson(res, 400, { error: "Choose a name." })
        return true
      }
      if (name.length > 40) {
        sendJson(res, 400, { error: "That name is too long." })
        return true
      }
      const taken = (other: string) => other.toLowerCase() === name.toLowerCase()
      const isOwner = id === ownerId(config)
      if ((!isOwner && taken(config.userName)) || features.users.some((entry) => entry.id !== id && taken(entry.name))) {
        sendJson(res, 409, { error: "That name is already in use on this server." })
        return true
      }
      if (isOwner) {
        if (!options.renameOwner) {
          sendJson(res, 400, { error: "Rename the owner from the server dashboard." })
          return true
        }
        await options.renameOwner(name)
      } else if (features.users.some((entry) => entry.id === id)) {
        await save({ ...features, users: features.users.map((entry) => (entry.id === id ? { ...entry, name } : entry)) })
      } else {
        sendJson(res, 404, { error: "That account is not on this server." })
        return true
      }
      sendJson(res, 200, { ok: true })
      return true
    }
    if (!features.users.some((entry) => entry.id === id)) {
      sendJson(res, 404, { error: "That account is not on this server." })
      return true
    }
    const next = updateUser(config, id, {
      permissions: body.permissions ? permissions(body.permissions) : undefined,
      pin: body.pin === undefined ? undefined : String(body.pin),
      remove: Boolean(body.remove),
    })
    await options.store.save(next)
    sendJson(res, 200, { ok: true })
    return true
  }

  sendJson(res, 404, { error: "Not found." })
  return true
}

/* ------------------------------------------------------------------------------------------------
 * The invitation page is public: the signed single-use token is the credential.
 * ---------------------------------------------------------------------------------------------- */

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] || character)
}

function invitePage(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} · TUVO</title><style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0d14;color:#f5f7fa;font:16px/1.5 Outfit,"Segoe UI",sans-serif}
main{width:min(440px,calc(100% - 32px));border:1px solid rgba(245,247,250,.1);border-radius:18px;background:#0b0f19;padding:28px}
h1{font-size:26px;margin:0 0 6px}p{color:#9aa6b8;margin:0 0 18px}label{display:grid;gap:6px;margin:14px 0;font-size:14px}
input{width:100%;padding:11px 12px;border-radius:10px;border:1px solid rgba(245,247,250,.14);background:#121a26;color:#f5f7fa;font:inherit}
button{width:100%;padding:12px;border:0;border-radius:10px;background:#ff6b00;color:#fff;font:600 15px inherit;cursor:pointer}
.error{color:#ff8a7a}.ok{color:#4ecb8f}.hint{font-size:13px;color:#6b7788}
</style></head><body><main>${body}</main></body></html>`
}

export async function handleInvite(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  method: string,
  options: FeatureOptions,
): Promise<boolean> {
  const match = /^\/invite\/([a-f0-9]+)$/i.exec(url.pathname)
  if (!match) return false
  const token = match[1]
  const config = options.store.config()
  const invite = featureConfig(config).sharing.invites.find((entry) => entry.token === token)
  const send = (status: number, html: string) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
    res.end(html)
  }
  if (!invite) {
    send(404, invitePage("Invitation not found", "<h1>Invitation not found</h1><p>This link is not valid. Ask the server owner for a new invitation.</p>"))
    return true
  }
  if (invite.acceptedAt) {
    send(410, invitePage("Invitation used", "<h1>Invitation already used</h1><p>This single-use link has already created an account. Sign in to TUVO with that account.</p>"))
    return true
  }
  if (Date.parse(invite.expiresAt) < Date.now()) {
    send(410, invitePage("Invitation expired", "<h1>Invitation expired</h1><p>Ask the server owner for a new invitation.</p>"))
    return true
  }
  if (method === "GET") {
    send(
      200,
      invitePage(
        "Join " + config.serverName,
        `<h1>Join ${escapeHtml(config.serverName)}</h1>
<p>${escapeHtml(invite.email)} was invited to watch on this TUVO server. Choose the name and password you will use on this server.</p>
<form method="post" action="/invite/${token}">
<label>Your name<input name="name" autocomplete="username" required maxlength="40" autofocus></label>
<label>Password<input name="password" type="password" autocomplete="new-password" required minlength="4"></label>
<label>Optional 4-digit PIN<input name="pin" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="For a shared TV"></label>
<button type="submit">Create my account</button>
</form>
<p class="hint">The account and its watch history stay on this server. TUVO does not create a cloud account.</p>`,
      ),
    )
    return true
  }
  if (method === "POST") {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const raw = Buffer.concat(chunks).toString("utf8")
    const form = new URLSearchParams(raw)
    const result = acceptInvite(config, token, form.get("name") || "", form.get("password") || "", form.get("pin") || "")
    if ("error" in result) {
      send(
        400,
        invitePage(
          "Could not join",
          `<h1>Could not join</h1><p class="error">${escapeHtml(result.error)}</p>
<form method="post" action="/invite/${token}">
<label>Your name<input name="name" value="${escapeHtml(form.get("name") || "")}" required maxlength="40"></label>
<label>Password<input name="password" type="password" required minlength="4"></label>
<label>Optional 4-digit PIN<input name="pin" inputmode="numeric" pattern="[0-9]{4}" maxlength="4"></label>
<button type="submit">Try again</button></form>`,
        ),
      )
      return true
    }
    await options.store.save(result.config)
    send(
      200,
      invitePage(
        "Welcome to TUVO",
        `<h1 class="ok">Welcome, ${escapeHtml(result.user.name)}</h1>
<p>Your account is ready. Open TUVO, choose your profile, and sign in with the name and password you just set.</p>
<p class="hint">${escapeHtml(config.serverName)} · ${escapeHtml(options.baseUrl())}</p>`,
      ),
    )
    return true
  }
  return false
}
