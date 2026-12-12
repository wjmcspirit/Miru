import "./legacyEnv"
import { spawn } from "node:child_process"
import { promises as fs } from "node:fs"
import path from "node:path"
import { getAsset } from "node:sea"
import { DEFAULT_PORT, adoptLegacyHome, homeDir, loadConfig } from "./config"
import { startServer } from "./start"

/**
 * The single-file build: `Tuvo Server.exe` has the server and the built web app inside it, so
 * the machine it is installed on needs no Node.js and no source tree.
 *
 * The web files are unpacked once per build into the server's own folder and served from there,
 * which is the same shape the source tree has - a folder of pages the server hands out - and lets
 * the embedded files stay ordinary files rather than being read out of the executable per request.
 *
 * Double-clicking the executable starts the tray app, which then starts the executable again for
 * the server itself. That second start is the one that serves; the first only hands over and quits,
 * because a program Windows started from a shortcut lives as long as its console window, and a
 * server with no icon beside the clock is a server nobody can find again.
 */

interface WebManifest {
  /** The files inside the executable, as paths relative to the web folder. */
  files: string[]
  /** Identifies this build, so a new build unpacks beside the old one instead of into it. */
  stamp: string
}

const MANIFEST_ASSET = "app-manifest.json"

/** Set by the tray for the server it starts, so that server does not try to start a tray itself. */
const TRAY_SERVER = "TUVO_TRAY_SERVER"

async function unpackWebApp(): Promise<string> {
  const manifest = JSON.parse(new TextDecoder().decode(getAsset(MANIFEST_ASSET))) as WebManifest
  const parent = path.join(homeDir(), "app")
  const target = path.join(parent, manifest.stamp)
  const marker = path.join(target, ".unpacked")
  try {
    await fs.access(marker)
    return target
  } catch {
    // This build has not been unpacked yet.
  }

  await fs.rm(target, { recursive: true, force: true })
  for (const file of manifest.files) {
    const destination = path.join(target, file)
    await fs.mkdir(path.dirname(destination), { recursive: true })
    await fs.writeFile(destination, Buffer.from(getAsset(file) as ArrayBuffer))
  }
  await fs.writeFile(marker, new Date().toISOString())

  // Builds before this one are never served again. Removing them is best effort: a folder held
  // open by something else must not stop the server from starting.
  for (const entry of await fs.readdir(parent).catch(() => [] as string[])) {
    if (entry !== manifest.stamp) await fs.rm(path.join(parent, entry), { recursive: true, force: true }).catch(() => {})
  }
  return target
}

async function exists(file: string) {
  return fs.access(file).then(() => true, () => false)
}

/**
 * Starts the tray through the launcher beside this executable, which is the same file the Start
 * Menu shortcut runs. Going through wscript gives the tray a life of its own: a PowerShell process
 * started straight from here was gone moments after this one exited, while the launcher's own
 * wscript stays until the tray quits.
 */
function startTray(launcher: string, beside: string) {
  const child = spawn("wscript.exe", [launcher], { cwd: beside, stdio: "ignore", windowsHide: true })
  child.unref()
}

/** Whether a Tuvo server answers on this port. Another server on it does not count. */
async function answers(port: number) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) })
    if (!response.ok) return false
    const body = (await response.json()) as { status?: string }
    return body?.status === "ok"
  } catch {
    return false
  }
}

/**
 * Waits for the tray's server, so a hand-over that failed can still serve in this window. The port
 * is read again on every pass: a fresh install that finds 8096 taken moves itself to 8097.
 */
async function waitForServer(configured: number, milliseconds: number) {
  const deadline = Date.now() + milliseconds
  while (Date.now() < deadline) {
    const port = (await loadConfig().catch(() => null))?.port ?? configured
    if (await answers(port)) return true
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  return false
}

async function main() {
  const beside = path.dirname(process.execPath)
  const launcher = path.join(beside, "Tuvo Server.vbs")
  if (process.env[TRAY_SERVER] !== "1" && (await exists(launcher))) {
    console.log("Starting TUVO in the system tray. Look for the TUVO icon beside the clock.")
    startTray(launcher, beside)
    const configured = (await loadConfig().catch(() => null))?.port ?? DEFAULT_PORT
    const port = Number(process.env.TUVO_PORT) || configured
    if (await waitForServer(port, 25000)) return
    console.log(`The tray did not start a server on port ${port}, so this window will run it instead.`)
  }

  // Before the web files are unpacked: unpacking creates the settings folder, and a folder that
  // exists without a settings file is what the migration looks at.
  await adoptLegacyHome()
  const webDir = await unpackWebApp()
  await startServer({ webDir, launcher })
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "The server could not start.")
  process.exit(1)
})
