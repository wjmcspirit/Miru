import { Capacitor, registerPlugin } from "@capacitor/core"
import { MIRU_PRODUCT_VERSION } from "../../shared/productVersion"
import { fetchUpdateManifest, validVersion, type UpdateArtifact } from "../../shared/updateManifest"

export const APP_VERSION = MIRU_PRODUCT_VERSION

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
  releaseDate: string
  releaseNotes: string
  minimumSupportedVersion?: string
  downloadUrl: string
  size: number
  sha256: string
}

interface UpdateProgress {
  percent: number
  received: number
  total: number
}

interface UpdateResult {
  version: string
}

interface UpdaterPlugin {
  install(options: { url: string; sha256: string; size: number }): Promise<void>
  consumeInstallResult(): Promise<UpdateResult>
  addListener(event: "progress", listener: (event: UpdateProgress) => void): Promise<{ remove: () => Promise<void> }>
}

const Updater = registerPlugin<UpdaterPlugin>("Updater")

export async function installRelease(update: AppUpdate, onProgress?: (progress: UpdateProgress) => void) {
  if (!Capacitor.isNativePlatform()) throw new Error("Updates install from the TV app.")
  const listener = await Updater.addListener("progress", onProgress || (() => {}))
  try {
    await Updater.install({ url: update.downloadUrl, sha256: update.sha256, size: update.size })
  } finally {
    await listener.remove()
  }
}

export async function installedUpdateResult() {
  if (!Capacitor.isNativePlatform()) return ""
  return (await Updater.consumeInstallResult()).version || ""
}

export async function latestRelease(): Promise<AppUpdate | null> {
  const manifest = await fetchUpdateManifest()
  const android = manifest?.android
  if (!android || !validVersion(android.version) || !isNewerVersion(android.version)) return null
  if (android.minimumSupportedVersion && !isNewerVersion(APP_VERSION, android.minimumSupportedVersion) && APP_VERSION !== android.minimumSupportedVersion) {
    throw new Error(`Version ${android.version} requires Miru ${android.minimumSupportedVersion} or later. Reinstall Miru to continue.`)
  }
  return android as UpdateArtifact
}
