import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto"
import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"
import { LEGACY_HOME_FOLDERS, LEGACY_SERVER_NAMES } from "../shared/legacyNames"

/**
 * The settings file of a TUVO server, kept beside the app's own data rather than in the folder
 * the code lives in, so a server installed once keeps its folders, accounts and history.
 */

export interface TuvoConfig {
  version: 1
  setupComplete: boolean
  serverName: string
  userName: string
  passwordSalt: string
  passwordHash: string
  folders: string[]
  port: number
  host: string
  startAtLogin: boolean
  createdAt: string
  /**
   * The Movie Database key, when one is kept in the settings file rather than the environment.
   * Optional, so a settings file written by an older build loads unchanged, and never sent out in
   * a response.
   */
  tmdbApiKey?: string
  /** A fanart.tv key for collection logos; same rules as the TMDb key. */
  fanartApiKey?: string
  /** The language audio starts in when a title has several tracks (ISO 639, default English). */
  audioLanguage?: string
  /** OpenSubtitles key for subtitle search, and the owner's own login for a bigger download allowance. */
  openSubtitlesApiKey?: string
  openSubtitlesUser?: string
  openSubtitlesPassword?: string
  /** Tunarr endpoints used by Tuvo Server's standalone Live TV library. */
  tunarrPlaylistUrl?: string
  tunarrXmltvUrl?: string
  /** Unified Live TV sources, mapped channels and scheduled recordings. */
  liveTv?: import("./features").LiveTvConfig
  /** Tailscale or direct HTTPS access to this server. */
  remoteAccess?: import("./features").RemoteAccessConfig
  /** Invitation mail and the single-use invitations that have been created. */
  sharing?: import("./features").SharingConfig
  /** Local friend and household accounts. The owner stays in the top-level fields. */
  users?: import("./features").LocalUser[]
}

export const DEFAULT_PORT = 8096
export const DEFAULT_HOST = "0.0.0.0"

/** Where a server that cannot have 8096 listens instead - Jellyfin's install often holds it. */
export const SPARE_PORTS = [8097, 8098, 8099, 8100]

export function homeDir() {
  return process.env.TUVO_HOME || path.join(process.env.APPDATA || path.join(os.homedir(), ".tuvo"), "Tuvo")
}

/**
 * A server that was installed before the rename keeps its settings in a folder named after the old
 * name. Moving that folder once means the folders, account, password and watch history carry over
 * rather than starting from nothing.
 */
export async function adoptLegacyHome(): Promise<void> {
  if (process.env.TUVO_HOME) return
  const base = process.env.APPDATA || path.join(os.homedir(), ".tuvo")
  const current = path.join(base, "Tuvo")
  for (const name of LEGACY_HOME_FOLDERS) {
    if (await adoptFolder(path.join(base, name), current)) return
  }
}

/** Moves one older settings folder into place. Returns true once the new folder holds settings. */
async function adoptFolder(legacy: string, current: string): Promise<boolean> {
  // The new folder may already exist because the executable unpacks its web files there. Only a
  // settings file in it means this server has already started under the new name.
  try {
    await fs.access(path.join(current, "config.json"))
    return true
  } catch {
    // No settings under the new name yet.
  }
  try {
    await fs.access(legacy)
  } catch {
    return false
  }
  // A folder held open by a server that is still running cannot be moved, so it is merged instead:
  // the settings travel to the new folder and the unpacked web app already there stays.
  const moved = await fs.rename(legacy, current).then(() => true, () => false)
  if (!moved) await fs.cp(legacy, current, { recursive: true, force: false }).catch(() => {})
  return true
}

export function configPath() {
  return path.join(homeDir(), "config.json")
}

export function dataDir() {
  return path.join(homeDir(), "data")
}

export function freshConfig(): TuvoConfig {
  const name = (os.hostname() || "TUVO").replace(/\.local$/i, "")
  return {
    version: 1,
    setupComplete: false,
    serverName: name ? `${name} TUVO` : "TUVO SERVER",
    userName: "TUVO",
    passwordSalt: "",
    passwordHash: "",
    folders: [],
    port: DEFAULT_PORT,
    host: DEFAULT_HOST,
    startAtLogin: false,
    createdAt: new Date().toISOString(),
  }
}

export async function loadConfig(): Promise<TuvoConfig | null> {
  try {
    // A byte order mark at the front of the file is not JSON, and a settings file written that way
    // would otherwise read as missing and be replaced by a fresh one. It is dropped here so a
    // server whose settings file already has one keeps its folders, account and port.
    const text = (await fs.readFile(configPath(), "utf8")).replace(/^\uFEFF/, "")
    const raw = JSON.parse(text) as Partial<TuvoConfig>
    // A server set up before the rename keeps its settings, but an untouched default name still
    // reads as the old brand. Only the exact default is moved; a name the viewer chose is theirs.
    const hostName = (os.hostname() || "TUVO").replace(/\.local$/i, "")
    if (raw.serverName && LEGACY_SERVER_NAMES.some((name) => raw.serverName === name || raw.serverName === `${hostName} ${name}`)) {
      raw.serverName = hostName ? `${hostName} TUVO` : "TUVO SERVER"
    }
    const base = freshConfig()
    return {
      ...base,
      ...raw,
      version: 1,
      port: Number(raw.port) || base.port,
      host: raw.host || base.host,
      folders: Array.isArray(raw.folders) ? raw.folders.filter((folder) => typeof folder === "string") : [],
      setupComplete: Boolean(raw.setupComplete),
      startAtLogin: Boolean(raw.startAtLogin),
    }
  } catch {
    return null
  }
}

export async function saveConfig(config: TuvoConfig): Promise<void> {
  await fs.mkdir(homeDir(), { recursive: true })
  const file = configPath()
  const temporary = `${file}.tmp`
  await fs.writeFile(temporary, JSON.stringify(config, null, 2), "utf8")
  // Windows can hold the old file briefly while a scanner or another reader has it open, and
  // the rename then fails with EPERM. Retry before giving up, and never leave a stale temporary
  // file behind for the next save.
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(temporary, file)
      return
    } catch (error) {
      if (attempt >= 4) {
        await fs.rm(temporary, { force: true }).catch(() => {})
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)))
    }
  }
}

export function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex")
  const hash = scryptSync(password, salt, 64).toString("hex")
  return { salt, hash }
}

export function passwordMatches(config: TuvoConfig, password: string) {
  if (!config.passwordHash || !config.passwordSalt) return password === ""
  const given = scryptSync(password, config.passwordSalt, 64)
  const stored = Buffer.from(config.passwordHash, "hex")
  return given.length === stored.length && timingSafeEqual(given, stored)
}

export function hasPassword(config: TuvoConfig) {
  return Boolean(config.passwordHash)
}

/** The ports to try, in order, before giving up: the chosen one then the spares. */
export function candidatePorts(config: TuvoConfig) {
  const wanted = Number(config.port) || DEFAULT_PORT
  return [wanted, ...SPARE_PORTS.filter((port) => port !== wanted)]
}

/** Every address a television on the network can reach this machine at. */
export function networkAddresses() {
  const found: string[] = []
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      const family = entry.family as string | number
      if ((family !== "IPv4" && family !== 4) || entry.internal) continue
      found.push(entry.address)
    }
  }
  return found
}

/** Hosts that mean "every interface" rather than one address. */
const ANY_ADDRESS = new Set(["", "0.0.0.0", "::"])

/** An address only this computer can reach. */
export function isLoopbackHost(host: string) {
  const value = host.toLowerCase()
  return value === "localhost" || value === "::1" || value === "0:0:0:0:0:0:0:1" || value.startsWith("127.")
}

function urlFor(address: string, port: number) {
  return address.includes(":") ? `http://[${address}]:${port}` : `http://${address}:${port}`
}

export interface ServerAddresses {
  /** The address to open on this computer. */
  localUrl: string
  /** That address first, then the ones a device on the network can use. */
  urls: string[]
  /** Only the addresses another device can reach; empty when the socket is loopback only. */
  network: string[]
}

/**
 * The addresses to advertise for a running server, read from the socket it actually bound rather
 * than from the host it was configured with. A server that asked for 0.0.0.0 but ended up on
 * 127.0.0.1 - a hosting shell's loopback hook, or an interface that could not be bound - must not
 * tell a television it is on the network. A server pinned to one interface advertises only that
 * address instead of every address of the machine.
 */
export function serverAddresses(boundHost: string, port: number): ServerAddresses {
  const host = (boundHost || "").trim().replace(/^\[|\]$/g, "")
  if (isLoopbackHost(host)) {
    const localUrl = urlFor("127.0.0.1", port)
    return { localUrl, urls: [localUrl], network: [] }
  }
  const addresses = ANY_ADDRESS.has(host) ? networkAddresses() : [host]
  const network = addresses.map((address) => urlFor(address, port))
  const localUrl = ANY_ADDRESS.has(host) ? urlFor("127.0.0.1", port) : network[0]
  return { localUrl, urls: [localUrl, ...network.filter((url) => url !== localUrl)], network }
}
