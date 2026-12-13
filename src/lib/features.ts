import { authHeader } from "./api"
import { jellyfinFetchUrl } from "./media"
import { getToken } from "./storage"

export interface LiveSource {
  id: string
  kind: "m3u" | "hdhomerun"
  name: string
  url?: string
  guideUrl?: string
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

export interface TailscaleState {
  installed: boolean
  connected: boolean
  hostname: string
  addresses: string[]
  message: string
}

export interface EncoderState {
  amd: boolean
  nvidia: boolean
  intel: boolean
  cpu: boolean
  hevcAmd: boolean
  hevcNvidia: boolean
  hevcIntel: boolean
  hevcCpu: boolean
  selected: "auto" | "amd" | "nvidia" | "intel" | "cpu"
}

export interface UserPermissions {
  libraries: string[]
  liveTv: boolean
  downloads: boolean
  maxRating: string
}

export interface FeatureUser {
  id: string
  name: string
  role: "owner" | "friend" | "local"
  permissions: UserPermissions
  hasPassword: boolean
  hasPin: boolean
  createdAt: string
}

export interface Invite {
  token: string
  email: string
  permissions: UserPermissions
  createdAt: string
  expiresAt: string
  acceptedAt?: string
  link: string
}

export interface FeatureLibrary {
  Id: string
  Name: string
  CollectionType?: string
}

export interface FeatureState {
  liveTv: {
    sources: LiveSource[]
    channels: LiveChannel[]
    recordings: DvrRecording[]
    recordingDir: string
    comskip: boolean
    comskipPath: string
    lastRefresh?: string
  }
  remoteAccess: {
    mode: "off" | "mesh" | "direct"
    publicUrl: string
    tls: "auto" | "reverse-proxy" | "off"
    transcodeProfile: "auto" | "amd" | "nvidia" | "intel" | "cpu"
    tailscaleHostname?: string
    tailscale: TailscaleState
    encoders: EncoderState
    serverUrl: string
  }
  sharing: {
    users: FeatureUser[]
    invites: Invite[]
    smtp: {
      host: string
      port: number
      secure: boolean
      user: string
      from: string
      configured: boolean
    }
    syncRatingsToNfo: boolean
    libraries: FeatureLibrary[]
  }
}

async function featureRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  const authorization = authHeader(getToken())
  headers.set("Authorization", authorization)
  headers.set("X-Emby-Authorization", authorization)
  headers.set("Accept", "application/json")
  if (init?.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json")
  const response = await fetch(jellyfinFetchUrl(`/tuvo/features${path}`), {
    ...init,
    headers,
    cache: "no-store",
    signal: init?.signal ?? AbortSignal.timeout(30_000),
  })
  const text = await response.text()
  let body: unknown = undefined
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      body = text
    }
  }
  if (!response.ok) {
    const message =
      body && typeof body === "object" && ("error" in body || "Message" in body)
        ? String((body as { error?: string; Message?: string }).error || (body as { Message?: string }).Message)
        : `Request failed (${response.status})`
    throw new Error(message)
  }
  return body as T
}

export function featureState() {
  return featureRequest<FeatureState>("")
}

export function addLiveSource(source: Partial<LiveSource>) {
  return featureRequest<{ ok: boolean; errors: string[] }>("/live/sources", {
    method: "POST",
    body: JSON.stringify({ source }),
  })
}

export function removeLiveSource(id: string) {
  return featureRequest<{ ok: boolean }>("/live/sources/remove", {
    method: "POST",
    body: JSON.stringify({ id }),
  })
}

export function discoverHdHomeRun() {
  return featureRequest<{ devices: { deviceUrl: string; name: string; model: string; tuners: number }[] }>(
    "/live/discover",
    { method: "POST" },
  )
}

export function refreshLiveTv() {
  return featureRequest<{ ok: boolean; channels: number; errors: string[] }>("/live/refresh", { method: "POST" })
}

export function saveLiveChannels(channels: Pick<LiveChannel, "id" | "hidden" | "order" | "name" | "number">[]) {
  return featureRequest<{ ok: boolean }>("/live/channels", {
    method: "POST",
    body: JSON.stringify({ channels }),
  })
}

export function saveLiveSettings(settings: { recordingDir: string; comskip: boolean; comskipPath: string }) {
  return featureRequest<{ ok: boolean }>("/live/settings", {
    method: "POST",
    body: JSON.stringify(settings),
  })
}

export function scheduleRecording(recording: { channelId: string; title: string; start: string; end: string }) {
  return featureRequest<{ ok: boolean; recording: DvrRecording }>("/live/recordings", {
    method: "POST",
    body: JSON.stringify(recording),
  })
}

export function cancelRecording(id: string) {
  return featureRequest<{ ok: boolean }>("/live/recordings/cancel", {
    method: "POST",
    body: JSON.stringify({ id }),
  })
}

export function saveRemoteAccess(settings: {
  mode: "off" | "mesh" | "direct"
  publicUrl: string
  tls: "auto" | "reverse-proxy" | "off"
  transcodeProfile: "auto" | "amd" | "nvidia" | "intel" | "cpu"
  tailscaleHostname: string
}) {
  return featureRequest<{ ok: boolean }>("/remote", { method: "POST", body: JSON.stringify(settings) })
}

export function tailscaleAction(action: "status" | "connect", hostname = "") {
  return featureRequest<TailscaleState & { ok?: boolean; loginUrl?: string; message: string }>("/remote/tailscale", {
    method: "POST",
    body: JSON.stringify({ action, hostname }),
  })
}

export function saveSmtp(settings: {
  host: string
  port: number
  secure: boolean
  user: string
  pass: string
  from: string
}) {
  return featureRequest<{ ok: boolean }>("/sharing/smtp", { method: "POST", body: JSON.stringify(settings) })
}

export function saveRatingSync(syncRatingsToNfo: boolean) {
  return featureRequest<{ ok: boolean }>("/sharing/ratings", {
    method: "POST",
    body: JSON.stringify({ syncRatingsToNfo }),
  })
}

export function createInvite(email: string, permissions: UserPermissions) {
  return featureRequest<{ ok: boolean; invite: Invite; sent: boolean; mailError: string }>("/sharing/invites", {
    method: "POST",
    body: JSON.stringify({ email, permissions }),
  })
}

export function revokeInvite(token: string) {
  return featureRequest<{ ok: boolean }>("/sharing/invites/revoke", {
    method: "POST",
    body: JSON.stringify({ token }),
  })
}

export function createLocalUser(input: {
  name: string
  password: string
  pin?: string
  permissions: UserPermissions
}) {
  return featureRequest<{ ok: boolean; user: FeatureUser }>("/sharing/users/local", {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export function updateUser(id: string, patch: { permissions?: UserPermissions; pin?: string; remove?: boolean; rename?: string }) {
  return featureRequest<{ ok: boolean }>("/sharing/users", {
    method: "POST",
    body: JSON.stringify({ id, ...patch }),
  })
}

/** Square-crops a chosen picture to 256 pixels and keeps it small, so it uploads fast on any link. */
export async function shrinkPicture(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file)
  const side = Math.min(bitmap.width, bitmap.height)
  const canvas = document.createElement("canvas")
  canvas.width = 256
  canvas.height = 256
  const context = canvas.getContext("2d")
  if (!context) throw new Error("This device cannot prepare the picture.")
  context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9))
  if (!blob) throw new Error("This device cannot prepare the picture.")
  return blob
}

export async function setUserPicture(id: string, picture: Blob | null) {
  const authorization = authHeader(getToken())
  const response = await fetch(jellyfinFetchUrl(`/Users/${id}/Images/Primary`), {
    method: picture ? "POST" : "DELETE",
    headers: { Authorization: authorization, "X-Emby-Authorization": authorization, ...(picture ? { "Content-Type": "image/jpeg" } : {}) },
    body: picture ?? undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) {
    let message = `Could not save the picture (${response.status}).`
    try {
      const body = (await response.json()) as { Message?: string }
      if (body.Message) message = body.Message
    } catch {
      // The status says enough.
    }
    throw new Error(message)
  }
}
