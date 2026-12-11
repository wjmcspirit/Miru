/**
 * Warming the next episode's file.
 *
 * The handoff at the credits is only seamless if the next file is already somewhere the player
 * can read quickly. A new player still has to open its own stream, but a warm start means the
 * server has found the file and its first bytes are in the machine's cache rather than a cold
 * disk seek and a first network round trip.
 *
 * This asks for a bounded range - never the whole episode - and stops itself. The range header
 * is only a hint: a server that ignores it answers with the whole file, so the reader stops
 * after the same byte count and cancels the body. Nothing here reports a failure: a warm-up that
 * cannot run is simply a next episode that starts the ordinary way.
 */

/** Four megabytes covers the first several seconds of a high-bitrate file and more of a low one. */
const PREFETCH_BYTES = 4 * 1024 * 1024
/** A remux is a server job; reading less of it keeps the current picture's server work first. */
const REMUX_PREFETCH_BYTES = 2 * 1024 * 1024
/** A slow or stalled server must not keep a request alive while the episode plays. */
const PREFETCH_MS = 15_000

export interface MediaWarmup {
  /** Forget the request. Called when the player leaves or the next episode changes. */
  stop: () => void
}

/**
 * Read the start of a media address into the cache, then stop.
 *
 * The address already carries the server's own token, as every media address the player uses
 * does, so no header has to be added and no preflight is needed. The body is cancelled rather
 * than left to download in the background: this is a head start, not a second playback.
 */
export function warmMedia(url: string, mode: "direct" | "remux" = "direct"): MediaWarmup {
  const bytes = mode === "remux" ? REMUX_PREFETCH_BYTES : PREFETCH_BYTES
  const stopped = { value: false }
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), PREFETCH_MS)
  const finish = () => {
    window.clearTimeout(timer)
    stopped.value = true
  }

  void (async () => {
    try {
      const response = await fetch(url, {
        headers: { Range: `bytes=0-${bytes - 1}` },
        signal: controller.signal,
      })
      if (!response.ok && response.status !== 206) return
      const reader = response.body?.getReader()
      if (!reader) return
      let seen = 0
      while (!stopped.value && seen < bytes) {
        const piece = await reader.read()
        if (piece.done) break
        seen += piece.value?.byteLength ?? 0
      }
      await reader.cancel()
    } catch {
      // The next episode still opens; this only warms its address.
    } finally {
      finish()
    }
  })()

  return {
    stop: () => {
      stopped.value = true
      window.clearTimeout(timer)
      controller.abort()
    },
  }
}
