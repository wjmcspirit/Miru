import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto"
import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"

/**
 * The settings file of a Miru server, kept beside the app's own data rather than in the folder
 * the code lives in, so a server installed once keeps its folders, accounts and history.
 */

export interface MiruConfig {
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
}

export const DEFAULT_PORT = 8096
export const DEFAULT_HOST = "0.0.0.0"

/** Where a server that cannot have 8096 listens instead - Jellyfin's install often holds it. */
export const SPARE_PORTS = [8097, 8098, 8099, 8100]

export function homeDir() {
  return process.env.MIRU_HOME || path.join(process.env.APPDATA || path.join(os.homedir(), ".miru"), "Miru")
}

/**
 * A server that was installed before the rename keeps its settings in a folder named after the old
 * name. Moving that folder once means the folders, account, password and watch history carry over
 * rather than starting from nothing.
 */
export async function adoptLegacyHome(): Promise<void> {
  if (process.env.MIRU_HOME) return
  const base = process.env.APPDATA || path.join(os.homedir(), ".miru")
  const current = path.join(base, "Miru")
  const legacy = path.join(base, "Mirufin")
  // The new folder may already exist because the executable unpacks its web files there. Only a
  // settings file in it means this server has already started under the new name.
  try {
    await fs.access(path.join(current, "config.json"))
    return
  } catch {
    // No settings under the new name yet.
  }
  try {
    await fs.access(legacy)
  } catch {
    return
  }
  // A folder held open by a server that is still running cannot be moved, so it is merged instead:
  // the settings travel to the new folder and the unpacked web app already there stays.
  const moved = await fs.rename(legacy, current).then(() => true, () => false)
  if (!moved) await fs.cp(legacy, current, { recursive: true, force: false }).catch(() => {})
  const file = path.join(current, "config.json")
  const raw = await fs.readFile(file, "utf8").catch(() => "")
  if (raw.includes("Mirufin")) await fs.writeFile(file, raw.replace(/Mirufin/g, "Miru"), "utf8").catch(() => {})
}

export function configPath() {
  return path.join(homeDir(), "config.json")
}

export function dataDir() {
  return path.join(homeDir(), "data")
}

export function freshConfig(): MiruConfig {
  const name = (os.hostname() || "Miru").replace(/\.local$/i, "")
  return {
    version: 1,
    setupComplete: false,
    serverName: name ? `${name} Miru` : "Miru Server",
    userName: "Miru",
    passwordSalt: "",
    passwordHash: "",
    folders: [],
    port: DEFAULT_PORT,
    host: DEFAULT_HOST,
    startAtLogin: false,
    createdAt: new Date().toISOString(),
  }
}

export async function loadConfig(): Promise<MiruConfig | null> {
  try {
    // A byte order mark at the front of the file is not JSON, and a settings file written that way
    // would otherwise read as missing and be replaced by a fresh one. It is dropped here so a
    // server whose settings file already has one keeps its folders, account and port.
    const text = (await fs.readFile(configPath(), "utf8")).replace(/^\uFEFF/, "")
    const raw = JSON.parse(text) as Partial<MiruConfig>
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

export async function saveConfig(config: MiruConfig): Promise<void> {
  await fs.mkdir(homeDir(), { recursive: true })
  const file = configPath()
  const temporary = `${file}.tmp`
  await fs.writeFile(temporary, JSON.stringify(config, null, 2), "utf8")
  await fs.rename(temporary, file)
}

export function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex")
  const hash = scryptSync(password, salt, 64).toString("hex")
  return { salt, hash }
}

export function passwordMatches(config: MiruConfig, password: string) {
  if (!config.passwordHash || !config.passwordSalt) return password === ""
  const given = scryptSync(password, config.passwordSalt, 64)
  const stored = Buffer.from(config.passwordHash, "hex")
  return given.length === stored.length && timingSafeEqual(given, stored)
}

export function hasPassword(config: MiruConfig) {
  return Boolean(config.passwordHash)
}

/** The ports to try, in order, before giving up: the chosen one then the spares. */
export function candidatePorts(config: MiruConfig) {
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
