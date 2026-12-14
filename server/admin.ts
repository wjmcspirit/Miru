import { promises as fs } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import os from "node:os"
import path from "node:path"
import { randomBytes } from "node:crypto"
import { spawn } from "node:child_process"
import { LEGACY_STARTUP_NAMES } from "../shared/legacyNames"
import { hasPassword, passwordMatches, serverAddresses, type TuvoConfig } from "./config"
import type { ScanState } from "./scanJob"
import { invalidateTunarr } from "./tunarr"
import type { SkipRange } from "./segments"
import { adminPage } from "./adminPage"
import type { UpdateArtifact } from "../shared/updateManifest"

/**
 * The server's own web pages: the first-run setup and the dashboard that replaces it afterwards.
 * They are what makes this a server rather than a script - folders, account and address are set
 * here, and the television app is pointed at whatever this page calls its address.
 */

export interface AdminStats {
  items: number
  movies: number
  shows: number
  scanning: boolean
  lastScan: string | null
  /** The scan lifecycle: idle, running, cancelling, and how the last one ended. */
  scan: ScanState
  folders: { path: string; videos: number; exists: boolean }[]
  /** Videos the last scan found but could not place, each with the reason. */
  skipped: { file: string; reason: string }[]
}

export interface AdminBridge {
  config: () => TuvoConfig
  persist: (config: TuvoConfig) => Promise<void>
  apply: (next: { serverName?: string; userName?: string; password?: string; folders?: string[] }) => Promise<void>
  /** Whether TMDb has a key, and whether an environment variable overrides a saved one. */
  tmdb: () => { configured: boolean; saved: boolean; fromEnvironment: boolean }
  fanart: () => { configured: boolean; saved: boolean; fromEnvironment: boolean }
  /** Whether OpenSubtitles has a key, and whether the owner's own login is saved too. */
  openSubtitles: () => { configured: boolean; saved: boolean; hasLogin: boolean; user: string }
  scan: () => ScanState
  /** Starts a scan unless one is running; the answer says which. */
  startScan: () => { started: boolean; state: ScanState }
  cancelScan: () => { cancelled: boolean; state: ScanState }
  stats: () => AdminStats
  port: () => number
  host: () => string
  launcher: () => string
  /** A web file's URL, marked so a replaced image is not served from a stale cache. */
  asset: (name: string) => string
  /** Every show in the library, with the intro and credits range set by hand when there is one. */
  skip: {
    series: () => { Id: string; Name: string; Skip: SkipRange | null }[]
    save: (seriesId: string, range: SkipRange) => Promise<void>
  }
  /** Films placed in collections by hand. */
  groups: {
    films: () => { Id: string; Name: string; Year?: number }[]
    names: () => Promise<string[]>
    overrides: () => Promise<Record<string, string>>
    set: (filmId: string, name: string | null) => Promise<void>
  }
  version: string
  log: (message: string) => void
  updateAvailable: () => Promise<UpdateArtifact | null>
  installUpdate: (update: UpdateArtifact) => Promise<void>
  requestShutdown: () => void
}

const SESSION_COOKIE = "tuvo_admin"
const sessions = new Map<string, number>()
const SESSION_MS = 12 * 60 * 60 * 1000

function cookies(req: IncomingMessage) {
  const header = req.headers.cookie || ""
  const found: Record<string, string> = {}
  for (const part of header.split(";")) {
    const index = part.indexOf("=")
    if (index === -1) continue
    found[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim())
  }
  return found
}

function isLoopback(req: IncomingMessage) {
  const address = req.socket.remoteAddress || ""
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1"
}

function signedIn(req: IncomingMessage) {
  const token = cookies(req)[SESSION_COOKIE]
  if (!token) return false
  const expires = sessions.get(token)
  if (!expires) return false
  if (expires < Date.now()) {
    sessions.delete(token)
    return false
  }
  return true
}

function json(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  })
  res.end(text)
}

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 1024 * 1024) throw new Error("That request is too large.")
    chunks.push(Buffer.from(chunk))
  }
  if (chunks.length === 0) return {} as Record<string, unknown>
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
  } catch {
    return {} as Record<string, unknown>
  }
}

function listOf(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((entry) => String(entry).trim()).filter(Boolean)
}

async function directoryExists(target: string) {
  try {
    return (await fs.stat(target)).isDirectory()
  } catch {
    return false
  }
}

let driveCache: { at: number; drives: { name: string; path: string }[] } | null = null

/**
 * The drives of this machine. Asking Windows once is quick; asking about every letter of the
 * alphabet is not, because a missing or disconnected drive can hold the answer for seconds.
 */
function listDrives(): Promise<{ name: string; path: string }[]> {
  if (driveCache && Date.now() - driveCache.at < 60_000) return Promise.resolve(driveCache.drives)
  if (process.platform !== "win32") {
    driveCache = { at: Date.now(), drives: [{ name: "/", path: "/" }] }
    return Promise.resolve(driveCache.drives)
  }
  return new Promise((resolve) => {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", "Get-PSDrive -PSProvider FileSystem | ForEach-Object { $_.Name }"],
      { windowsHide: true },
    )
    let output = ""
    const finish = () => {
      const drives = output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => /^[A-Za-z]$/.test(line))
        .map((letter) => ({ name: `${letter.toUpperCase()}:\\`, path: `${letter.toUpperCase()}:\\` }))
      driveCache = { at: Date.now(), drives }
      resolve(drives)
    }
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on("error", () => resolve([]))
    child.on("exit", finish)
    setTimeout(() => {
      try {
        child.kill()
      } catch {
        // It has already exited.
      }
      finish()
    }, 4000)
  })
}

async function browse(target: string) {
  const requested = target && target.trim() ? path.resolve(target.trim()) : ""
  const dirs: { name: string; path: string }[] = []
  const drives = await listDrives()

  let current = requested
  if (!current || !(await directoryExists(current))) {
    current = os.homedir()
    if (!(await directoryExists(current))) current = drives[0]?.path || ""
  }

  try {
    const entries = await fs.readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue
      if (entry.name === "System Volume Information" || entry.name === "$RECYCLE.BIN") continue
      dirs.push({ name: entry.name, path: path.join(current, entry.name) })
    }
  } catch {
    // An unreadable folder is shown empty rather than as an error.
  }

  const parent = path.dirname(current)
  return {
    path: current,
    parent: parent && parent !== current && current !== path.parse(current).root ? parent : "",
    dirs: dirs.sort((a, b) => a.name.localeCompare(b.name)),
    drives,
    home: os.homedir(),
    videos: await countVideos(current),
  }
}

async function countVideos(target: string) {
  let count = 0
  const walk = async (dir: string, depth: number) => {
    if (count > 5000) return
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null)
    if (!entries) return
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name.startsWith("$")) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 3) await walk(full, depth + 1)
        continue
      }
      if (/\.(mp4|m4v|mkv|webm|mov|avi|ts|m2ts|mpg|mpeg|wmv|ogv|3gp|flv)$/i.test(entry.name)) count += 1
    }
  }
  await walk(target, 0)
  return count
}

/**
 * Handles every request under /admin and /setup. Returns false when the address is not the
 * dashboard's, so the media routes can answer it.
 */
export async function handleAdmin(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  method: string,
  bridge: AdminBridge,
): Promise<boolean> {
  const pathname = url.pathname
  const isPage = pathname === "/admin" || pathname === "/admin/" || pathname === "/setup" || pathname === "/setup/"
  const isApi = pathname.startsWith("/admin/api/")
  if (!isPage && !isApi) return false

  if (isPage && method === "GET") {
    const html = adminPage(bridge.version, bridge.asset("tuvo-icon.png"))
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-length": Buffer.byteLength(html),
      "cache-control": "no-store",
    })
    res.end(html)
    return true
  }

  if (!isApi) return false

  const route = pathname.slice("/admin/api".length)
  // The downloaded updater can ask only the local server process to close gracefully. This
  // endpoint deliberately accepts loopback requests only; dashboard controls remain passworded.
  if (route === "/update-stop" && method === "POST") {
    if (!isLoopback(req) || req.headers.origin) {
      json(res, 403, { error: "Updates can only stop this server from this computer." })
      return true
    }
    json(res, 200, { ok: true })
    setTimeout(() => bridge.requestShutdown(), 250)
    return true
  }

  const config = bridge.config()
  const authorized = hasPassword(config) ? signedIn(req) : isLoopback(req)

  if (route === "/login" && method === "POST") {
    const given = String((await body(req)).password ?? "")
    if (!passwordMatches(config, given)) {
      json(res, 401, { error: "That password is not correct." })
      return true
    }
    const token = randomBytes(24).toString("hex")
    sessions.set(token, Date.now() + SESSION_MS)
    res.setHeader("set-cookie", `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}`)
    json(res, 200, { ok: true })
    return true
  }

  if (route === "/logout" && method === "POST") {
    const token = cookies(req)[SESSION_COOKIE]
    if (token) sessions.delete(token)
    res.setHeader("set-cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`)
    json(res, 200, { ok: true })
    return true
  }

  if (!authorized) {
    json(res, 401, { error: "Sign in to manage this server." })
    return true
  }

  const urls = () => {
    // Taken from the socket the server actually bound: a listener that ended up on 127.0.0.1 shows
    // no network address at all, and one pinned to a single interface shows only that address.
    const { localUrl, urls: addresses } = serverAddresses(bridge.host(), bridge.port())
    return { localUrl, urls: addresses }
  }

  const stateOf = async () => {
    const stats = bridge.stats()
    const current = bridge.config()
    return {
      setupComplete: current.setupComplete,
      setupAllowed: !current.setupComplete || isLoopback(req) || signedIn(req),
      serverName: current.serverName,
      userName: current.userName,
      hasPassword: hasPassword(current),
      // Only whether a key exists is ever sent: the key itself stays on the server.
      tmdb: bridge.tmdb(),
      fanart: bridge.fanart(),
      openSubtitles: bridge.openSubtitles(),
      tunarrPlaylistUrl: current.tunarrPlaylistUrl || "",
      tunarrXmltvUrl: current.tunarrXmltvUrl || "",
      folders: stats.folders,
      skips: bridge.skip.series().filter((entry) => entry.Skip).length,
      collectionOverrides: Object.keys(await bridge.groups.overrides()).length,
      startAtLogin: current.startAtLogin,
      port: bridge.port(),
      host: bridge.host(),
      version: bridge.version,
      items: stats.items,
      status: stats,
      hostname: os.hostname(),
      ...urls(),
    }
  }

  if (route === "/state" && method === "GET") {
    json(res, 200, await stateOf())
    return true
  }

  if (route === "/update" && method === "GET") {
    try {
      json(res, 200, { update: await bridge.updateAvailable() })
    } catch (error) {
      json(res, 502, { error: error instanceof Error ? error.message : "Could not check for updates." })
    }
    return true
  }

  if (route === "/update" && method === "POST") {
    try {
      const update = await bridge.updateAvailable()
      if (!update) {
        json(res, 409, { error: "No newer TUVO SERVER update is available." })
        return true
      }
      await bridge.installUpdate(update)
      json(res, 202, { ok: true, version: update.version })
    } catch (error) {
      json(res, 500, { error: error instanceof Error ? error.message : "The update could not be started." })
    }
    return true
  }

  if (route === "/groups" && method === "GET") {
    json(res, 200, { films: bridge.groups.films(), names: await bridge.groups.names(), overrides: await bridge.groups.overrides() })
    return true
  }

  if (route === "/groups" && method === "POST") {
    const payload = await body(req)
    const filmId = typeof payload.filmId === "string" ? payload.filmId : ""
    if (!bridge.groups.films().some((film) => film.Id === filmId)) {
      json(res, 404, { error: "That film is not in the library." })
      return true
    }
    const name = payload.remove === true ? null : typeof payload.name === "string" ? payload.name.trim() : ""
    if (name !== null && !name) {
      json(res, 400, { error: "Type the collection's name first." })
      return true
    }
    await bridge.groups.set(filmId, name)
    json(res, 200, { ok: true })
    return true
  }

  if (route === "/skip" && method === "GET") {
    json(res, 200, { series: bridge.skip.series() })
    return true
  }

  if (route === "/skip" && method === "POST") {
    const payload = await body(req)
    const seriesId = String(payload.seriesId || "").trim()
    if (!seriesId) {
      json(res, 400, { error: "Choose a show first." })
      return true
    }
    if (!bridge.skip.series().some((entry) => entry.Id === seriesId)) {
      json(res, 400, { error: "That show is not in this library." })
      return true
    }
    const value = (input: unknown) => {
      if (input === null || input === undefined || input === "") return null
      const number = Number(input)
      return Number.isFinite(number) && number >= 0 ? number : null
    }
    await bridge.skip.save(seriesId, {
      introStart: value(payload.introStart),
      introEnd: value(payload.introEnd),
      creditsOffset: value(payload.creditsOffset),
    })
    json(res, 200, { ok: true })
    return true
  }

  if (route === "/browse" && method === "GET") {
    json(res, 200, await browse(url.searchParams.get("path") || ""))
    return true
  }

  if (route === "/setup" && method === "POST") {
    const payload = await body(req)
    const step = String(payload.step || "")
    if (bridge.config().setupComplete && step !== "folders") {
      json(res, 403, { error: "This server is already set up." })
      return true
    }
    if (!isLoopback(req) && !signedIn(req)) {
      json(res, 403, { error: "Finish setting up the server on the computer it runs on." })
      return true
    }
    if (step === "identity") {
      const serverName = String(payload.serverName ?? "").trim()
      const userName = String(payload.userName ?? "").trim()
      if (!serverName) { json(res, 400, { error: "Give the server a name." }); return true }
      if (!userName) { json(res, 400, { error: "Give the account a name." }); return true }
      await bridge.apply({
        serverName,
        userName,
        password: String(payload.password ?? ""),
        folders: listOf(payload.folders),
      })
      json(res, 200, { ok: true })
      return true
    }
    if (step === "folders") {
      const folders = listOf(payload.folders)
      for (const folder of folders) {
        if (!(await directoryExists(folder))) {
          json(res, 400, { error: `That folder cannot be read: ${folder}` })
          return true
        }
      }
      await bridge.apply({ folders })
      json(res, 200, { ok: true })
      return true
    }
    if (step === "complete") {
      const folders = listOf(payload.folders)
      for (const folder of folders) {
        if (!(await directoryExists(folder))) {
          json(res, 400, { error: `That folder cannot be read: ${folder}` })
          return true
        }
      }
      const next = { ...bridge.config(), setupComplete: true, folders }
      await bridge.persist(next)
      await bridge.apply({ folders })
      json(res, 200, { ok: true })
      return true
    }
    json(res, 400, { error: "Unknown setup step." })
    return true
  }

  if (route === "/config" && method === "POST") {
    const payload = await body(req)
    const patch: { folders?: string[]; serverName?: string; userName?: string } = {}
    if (payload.folders !== undefined) {
      const folders = listOf(payload.folders)
      for (const folder of folders) {
        if (!(await directoryExists(folder))) {
          json(res, 400, { error: `That folder cannot be read: ${folder}` })
          return true
        }
      }
      patch.folders = folders
    }
    if (payload.serverName !== undefined) {
      const name = String(payload.serverName).trim()
      if (!name) { json(res, 400, { error: "Give the server a name." }); return true }
      patch.serverName = name
    }
    if (payload.userName !== undefined) {
      const name = String(payload.userName).trim()
      if (!name) { json(res, 400, { error: "Give the account a name." }); return true }
      if (name.length > 40) { json(res, 400, { error: "That name is too long." }); return true }
      const others = (bridge.config().users || []).some((entry) => entry.name.toLowerCase() === name.toLowerCase())
      if (others) { json(res, 409, { error: "That name is already used by another profile." }); return true }
      patch.userName = name
    }
    const restartRequired = payload.port !== undefined && Number(payload.port) !== bridge.config().port
    await bridge.apply(patch)
    json(res, 200, { ok: true, restartRequired })
    return true
  }

  if (route === "/password" && method === "POST") {
    const password = String((await body(req)).password ?? "")
    await bridge.apply({ password })
    // Setting a password used to lock the browser out of the page it was typed on: the next poll
    // answered 401 and the dashboard became a sign-in form. Signing the browser in here keeps the
    // owner where they were.
    if (password) {
      const token = randomBytes(24).toString("hex")
      sessions.set(token, Date.now() + SESSION_MS)
      res.setHeader("set-cookie", `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}`)
    }
    json(res, 200, { ok: true, hasPassword: Boolean(password) })
    return true
  }

  if (route === "/tmdb" && method === "POST") {
    const payload = await body(req)
    const current = bridge.config()
    if (payload.remove === true) {
      const next = { ...current }
      delete next.tmdbApiKey
      await bridge.persist(next)
      json(res, 200, { ok: true, ...bridge.tmdb() })
      return true
    }
    const key = typeof payload.key === "string" ? payload.key.trim() : ""
    if (!key) {
      json(res, 400, { error: "Enter a TMDb API key first. Saving an empty box leaves the saved key as it is." })
      return true
    }
    if (key.length > 400 || /\s/.test(key)) {
      json(res, 400, { error: "That does not look like a TMDb API key." })
      return true
    }
    await bridge.persist({ ...current, tmdbApiKey: key })
    json(res, 200, { ok: true, ...bridge.tmdb() })
    return true
  }

  if (route === "/fanart" && method === "POST") {
    const payload = await body(req)
    const current = bridge.config()
    if (payload.remove === true) {
      const next = { ...current }
      delete next.fanartApiKey
      await bridge.persist(next)
      json(res, 200, { ok: true, ...bridge.fanart() })
      return true
    }
    const key = typeof payload.key === "string" ? payload.key.trim() : ""
    if (!key) {
      json(res, 400, { error: "Enter a fanart.tv key first. Saving an empty box leaves the saved key as it is." })
      return true
    }
    if (key.length > 400 || /\s/.test(key)) {
      json(res, 400, { error: "That does not look like a fanart.tv API key." })
      return true
    }
    await bridge.persist({ ...current, fanartApiKey: key })
    json(res, 200, { ok: true, ...bridge.fanart() })
    return true
  }

  if (route === "/opensubtitles" && method === "POST") {
    const payload = await body(req)
    const current = bridge.config()
    if (payload.remove === true) {
      const next = { ...current }
      delete next.openSubtitlesApiKey
      delete next.openSubtitlesUser
      delete next.openSubtitlesPassword
      await bridge.persist(next)
      json(res, 200, { ok: true, ...bridge.openSubtitles() })
      return true
    }
    const key = typeof payload.key === "string" ? payload.key.trim() : ""
    const user = typeof payload.user === "string" ? payload.user.trim() : ""
    const password = typeof payload.password === "string" ? payload.password : ""
    if (!key && !current.openSubtitlesApiKey) {
      json(res, 400, { error: "Enter your OpenSubtitles API key first." })
      return true
    }
    if (key && (key.length > 400 || /\s/.test(key))) {
      json(res, 400, { error: "That does not look like an OpenSubtitles API key." })
      return true
    }
    if (user.length > 200 || password.length > 400) {
      json(res, 400, { error: "That login is too long." })
      return true
    }
    const next = { ...current }
    if (key) next.openSubtitlesApiKey = key
    // An empty login box leaves a saved login as it is; a new name and password replace it.
    if (user && password) {
      next.openSubtitlesUser = user
      next.openSubtitlesPassword = password
    }
    await bridge.persist(next)
    json(res, 200, { ok: true, ...bridge.openSubtitles() })
    return true
  }

  if (route === "/tunarr" && method === "POST") {
    const payload = await body(req)
    const playlistUrl = String(payload.playlistUrl || "").trim()
    const xmltvUrl = String(payload.xmltvUrl || "").trim()
    for (const value of [playlistUrl, xmltvUrl].filter(Boolean)) {
      try {
        const parsed = new URL(value)
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error()
      } catch {
        json(res, 400, { error: "Use a valid HTTP or HTTPS Tunarr URL." })
        return true
      }
    }
    const current = bridge.config()
    await bridge.persist({ ...current, tunarrPlaylistUrl: playlistUrl, tunarrXmltvUrl: xmltvUrl })
    invalidateTunarr()
    json(res, 200, { ok: true })
    return true
  }

  if (route === "/scan" && method === "POST") {
    const result = bridge.startScan()
    if (!result.started) {
      json(res, 409, { error: "A scan is already running. Wait for it to finish, or cancel it.", state: result.state })
      return true
    }
    json(res, 200, { ok: true, state: result.state })
    return true
  }

  if (route === "/scan/cancel" && method === "POST") {
    const result = bridge.cancelScan()
    json(res, 200, { ok: true, cancelled: result.cancelled, state: result.state })
    return true
  }

  if (route === "/startup" && method === "POST") {
    const wanted = Boolean((await body(req)).startAtLogin)
    const next = { ...bridge.config(), startAtLogin: wanted }
    await bridge.persist(next)
    await setStartup(wanted, bridge.launcher())
    json(res, 200, { ok: true, startup: wanted })
    return true
  }

  json(res, 404, { error: "Not found." })
  return true
}

/**
 * Windows starts the tray app itself at sign-in; the same registry value the tray menu writes, so
 * either switch works and neither fights the other.
 */
const STARTUP_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"

export async function setStartup(enabled: boolean, launcher: string) {
  if (process.platform !== "win32") return
  // An entry an older version wrote points at a launcher that no longer exists: drop it either way.
  for (const name of LEGACY_STARTUP_NAMES) await runReg(["delete", STARTUP_KEY, "/v", name, "/f"])
  await runReg(enabled ? ["add", STARTUP_KEY, "/v", "Tuvo Server", "/t", "REG_SZ", "/d", `wscript.exe "${launcher}"`, "/f"] : ["delete", STARTUP_KEY, "/v", "Tuvo Server", "/f"])
}

function runReg(args: string[]) {
  return new Promise<void>((resolve) => {
    const child = spawn("reg", args, { windowsHide: true, stdio: "ignore" })
    child.on("error", () => resolve())
    child.on("exit", () => resolve())
  })
}

export function startupEnabled() {
  if (process.platform !== "win32") return Promise.resolve(false)
  return new Promise<boolean>((resolve) => {
    const child = spawn("reg", ["query", STARTUP_KEY, "/v", "Tuvo Server"], { windowsHide: true })
    let output = ""
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on("error", () => resolve(false))
    child.on("exit", (code) => resolve(code === 0 && output.includes("Tuvo Server")))
  })
}
