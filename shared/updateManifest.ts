export const UPDATE_MANIFEST_URL =
  "https://raw.githubusercontent.com/wjmcspirit/miru/main/updates/manifest.json"

export interface UpdateArtifact {
  version: string
  releaseDate: string
  releaseNotes: string
  minimumSupportedVersion?: string
  downloadUrl: string
  size: number
  sha256: string
}

export interface MiruUpdateManifest {
  schemaVersion: 1
  server: UpdateArtifact | null
  android: UpdateArtifact | null
}

type ManifestFetcher = (
  input: string | URL,
  init?: {
    headers?: Record<string, string>
    cache?: "no-store"
    signal?: AbortSignal
  },
) => Promise<{ status: number; ok: boolean; json: () => Promise<unknown> }>

export function validVersion(value: unknown): value is string {
  return typeof value === "string" && /^\d+(?:\.\d+){1,3}$/.test(value)
}

export function isNewerProductVersion(latest: string, current: string) {
  const left = latest.split(".").map((part) => Number.parseInt(part, 10) || 0)
  const right = current.split(".").map((part) => Number.parseInt(part, 10) || 0)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index] || 0
    const b = right[index] || 0
    if (a !== b) return a > b
  }
  return false
}

function artifact(value: unknown, extension: ".msi" | ".apk"): UpdateArtifact | null {
  if (value === null) return null
  if (!value || typeof value !== "object") throw new Error("The update manifest contains an invalid artifact.")
  const record = value as Record<string, unknown>
  const url = typeof record.downloadUrl === "string" ? record.downloadUrl : ""
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error("The update manifest contains an invalid download URL.")
  }
  const expectedPath =
    extension === ".apk"
      ? "/wjmcspirit/miru/releases/latest/download/miru.apk"
      : "/wjmcspirit/miru/releases/latest/download/Miru-Server.msi"
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== "github.com" ||
    parsed.pathname !== expectedPath ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error("The update manifest contains an untrusted download URL.")
  }
  const size = Number(record.size)
  const sha256 = typeof record.sha256 === "string" ? record.sha256.toLowerCase() : ""
  if (
    !validVersion(record.version) ||
    typeof record.releaseDate !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(record.releaseDate) ||
    Number.isNaN(Date.parse(record.releaseDate)) ||
    typeof record.releaseNotes !== "string" ||
    record.releaseNotes.length > 10_000 ||
    typeof record.size !== "number" ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > 1_073_741_824 ||
    !/^[0-9a-f]{64}$/.test(sha256)
  ) {
    throw new Error("The update manifest is missing version, notes, size, or SHA-256 information.")
  }
  if (record.minimumSupportedVersion != null && !validVersion(record.minimumSupportedVersion)) {
    throw new Error("The update manifest contains an invalid minimum supported version.")
  }
  return {
    version: record.version,
    releaseDate: record.releaseDate,
    releaseNotes: record.releaseNotes,
    ...(typeof record.minimumSupportedVersion === "string"
      ? { minimumSupportedVersion: record.minimumSupportedVersion }
      : {}),
    downloadUrl: parsed.toString(),
    size,
    sha256,
  }
}

export function parseUpdateManifest(value: unknown): MiruUpdateManifest {
  if (!value || typeof value !== "object") throw new Error("Miru's update manifest is not valid JSON.")
  const record = value as Record<string, unknown>
  if (record.schemaVersion !== 1) throw new Error("This Miru update manifest version is not supported.")
  return {
    schemaVersion: 1,
    server: artifact(record.server, ".msi"),
    android: artifact(record.android, ".apk"),
  }
}

/** Load the single public manifest from Miru's default branch. */
export async function fetchUpdateManifest(fetcher: ManifestFetcher = fetch as ManifestFetcher): Promise<MiruUpdateManifest | null> {
  const response = await fetcher(UPDATE_MANIFEST_URL, {
    headers: { Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`Miru's update service answered ${response.status}.`)
  return parseUpdateManifest(await response.json())
}
