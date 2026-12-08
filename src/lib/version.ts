import { Capacitor, registerPlugin } from "@capacitor/core"

export const APP_VERSION = "0.2.35"

function parts(value: string) {
  return value
    .replace(/^v/i, "")
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0)
}

export function isNewerVersion(latest: string, current = APP_VERSION) {
  const next = parts(latest)
  const now = parts(current)
  const length = Math.max(next.length, now.length)
  for (let index = 0; index < length; index += 1) {
    const newer = next[index] || 0
    const installed = now[index] || 0
    if (newer > installed) return true
    if (newer < installed) return false
  }
  return false
}

export interface AppUpdate {
  version: string
  url: string
}

interface UpdateProgress {
  percent: number
}

interface UpdaterPlugin {
  install(options: { url: string }): Promise<void>
  addListener(event: "progress", listener: (event: UpdateProgress) => void): Promise<{ remove: () => Promise<void> }>
}

const Updater = registerPlugin<UpdaterPlugin>("Updater")

export async function installRelease(url: string, onProgress?: (percent: number) => void) {
  if (!Capacitor.isNativePlatform()) throw new Error("Updates install from the TV app.")
  const listener = await Updater.addListener("progress", (event) => onProgress?.(event.percent))
  try {
    await Updater.install({ url })
  } finally {
    await listener.remove()
  }
}

export async function latestRelease(serverUrl: string): Promise<AppUpdate | null> {
  const base = serverUrl.trim().replace(/\/+$/, "")
  if (!base) return null
  const response = await fetch(`${base}/miru-update.json`, {
    headers: { Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
  })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`Miru server couldn't check for updates (${response.status}).`)
  const body = (await response.json()) as { version?: unknown }
  if (typeof body.version !== "string" || !/^\d+(?:\.\d+){1,3}$/.test(body.version)) return null
  return { version: body.version, url: new URL("miru.apk", `${base}/`).toString() }
}
