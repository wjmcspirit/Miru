import { getServer } from "./storage"
import type { Preferences } from "./types"

/**
 * Whether this device can decode an H.265 stream in a fragmented MP4 HLS container.
 *
 * The browser answers for itself through MediaSource, and the Android player asks its own codec
 * list: a build can carry an HEVC decoder for a television and no usable one on a phone. The
 * answer is kept because it cannot change while the app is open.
 */
let capability: Promise<boolean> | null = null

export function webHevcSupported() {
  if (typeof window === "undefined" || typeof document === "undefined") return false
  const probes = ['video/mp4; codecs="hvc1.1.6.L123.B0"', 'video/mp4; codecs="hev1.1.6.L123.B0"']
  const source = window.MediaSource
  const mediaSource = probes.some((type) => {
    try {
      return Boolean(source?.isTypeSupported(type))
    } catch {
      return false
    }
  })
  const probe = document.createElement("video")
  const element = probes.some((type) => {
    try {
      return probe.canPlayType(type) !== ""
    } catch {
      return false
    }
  })
  let nativeHls = false
  try {
    nativeHls = probe.canPlayType("application/vnd.apple.mpegurl") !== ""
  } catch {
    nativeHls = false
  }
  // The player uses MediaSource where it can. A browser without HEVC in MSE can still play a
  // fragmented HLS stream only through its own native HLS engine, which Safari has.
  return mediaSource || (element && nativeHls)
}

export function hevcSupported() {
  if (capability) return capability
  capability = (async () => {
    const { Capacitor } = await import("@capacitor/core")
    if (Capacitor.isNativePlatform()) {
      try {
        const { nativePlayer } = await import("./nativePlayer")
        const result = await nativePlayer.hevcSupported()
        return Boolean(result.supported)
      } catch {
        // A player that cannot answer is not evidence that the device can decode HEVC.
        return false
      }
    }
    return webHevcSupported()
  })()
  return capability
}

/** A server on this machine or the local network is not remote playback. */
export function isRemoteServer(server = getServer()) {
  let host = ""
  try {
    host = new URL(/^https?:\/\//i.test(server) ? server : `http://${server}`).hostname.toLowerCase()
  } catch {
    host = ""
  }
  if (!host && typeof window !== "undefined") host = window.location.hostname.toLowerCase()
  host = host.replace(/^\[|\]$/g, "")
  if (!host) return false
  if (host === "localhost" || host === "::1" || host === "0.0.0.0") return false
  if (host.endsWith(".local") || host.endsWith(".lan") || host.endsWith(".home") || host.endsWith(".internal")) return false
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return false
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) return false
  return true
}

/**
 * Auto keeps H.265 for a local transcode and asks the remote switch before spending it on a
 * remote connection. The explicit H.265 choice is the viewer's own and wins on every network.
 */
export function usesHevcForTranscode(prefs: Preferences, supported: boolean, remote: boolean) {
  if (!supported || prefs.transcodeCodec === "h264") return false
  if (prefs.transcodeCodec === "hevc") return true
  return !remote || prefs.remoteHevc
}

export async function shouldUseHevc(prefs: Preferences) {
  return usesHevcForTranscode(prefs, await hevcSupported(), isRemoteServer())
}
