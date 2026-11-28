import { ScanCancelledError, summarizeLibrary, type MediaLibrary, type ScanProgress, type ScanSummary } from "./mediaLibrary"

/**
 * One library scan at a time, with a state the dashboard can read.
 *
 * The scan itself is `scanLibrary`; this keeps the lifecycle around it: the lock that stops two
 * scans running at once, the progress it reports while running, the request to stop, and the
 * result or failure left behind afterwards. The lock is the promise of the running scan, not a
 * flag somebody has to remember to clear.
 */

export type ScanStatus = "idle" | "running" | "cancelling" | "completed" | "failed" | "cancelled"

export interface ScanState {
  status: ScanStatus
  startedAt: string | null
  finishedAt: string | null
  phase: ScanProgress["phase"] | null
  /** The last progress the scan reported. Kept after it stops, so a cancelled scan can say how far it got. */
  progress: ScanProgress | null
  summary: ScanSummary | null
  error: string | null
}

export interface ScanControl {
  signal: AbortSignal
  onProgress: (progress: ScanProgress) => void
}

export interface ScanJob {
  state: () => ScanState
  busy: () => boolean
  /**
   * Starts a scan. A second request while one is running is refused, with the active scan's state
   * so the caller can say what it is waiting for.
   */
  start: () => { started: boolean; state: ScanState; done: Promise<void> }
  /** Asks the running scan to stop. Cooperative: it finishes the work already in flight. */
  cancel: () => { cancelled: boolean; state: ScanState }
  /** A folder changed while a scan was running: scan again as soon as this one stops. */
  requestFollowUp: () => void
  /** Starts a scan, or waits for the one already running, and resolves when it has stopped. */
  rescan: () => Promise<void>
}

export interface ScanJobOptions {
  /** Reads the library. Its progress and cancellation are the job's. */
  scan: (control: ScanControl) => Promise<MediaLibrary>
  /** The library in use now, so the summary can say what this scan changed. */
  current: () => MediaLibrary
  /** Puts the new library into service and updates whatever is derived from it. */
  commit: (next: MediaLibrary, summary: ScanSummary) => Promise<void> | void
  log?: (message: string) => void
}

const idle = (): ScanState => ({
  status: "idle",
  startedAt: null,
  finishedAt: null,
  phase: null,
  progress: null,
  summary: null,
  error: null,
})

export function createScanJob(options: ScanJobOptions): ScanJob {
  let state: ScanState = idle()
  // Present only while a scan runs. Clearing it is what releases the lock, and it is cleared in a
  // `finally`, so neither a failure nor a cancellation can leave scanning permanently busy.
  let active: { controller: AbortController; done: Promise<void> } | null = null
  let followUp = false

  const snapshot = (): ScanState => ({ ...state })

  const run = async (controller: AbortController) => {
    const startedMs = Date.now()
    state = {
      status: "running",
      startedAt: new Date(startedMs).toISOString(),
      finishedAt: null,
      phase: "discovering",
      progress: null,
      summary: null,
      error: null,
    }
    try {
      const next = await options.scan({
        signal: controller.signal,
        onProgress: (progress) => {
          // Late reports from a scan that has already stopped are not this state's to change.
          if (state.status !== "running" && state.status !== "cancelling") return
          state.phase = progress.phase
          state.progress = progress
        },
      })
      // A cancellation that arrived after the last file was read still wins: nothing is swapped in.
      if (controller.signal.aborted) throw new ScanCancelledError()
      const summary: ScanSummary = { ...summarizeLibrary(options.current(), next), durationMs: Date.now() - startedMs }
      await options.commit(next, summary)
      state = { ...state, status: "completed", finishedAt: new Date().toISOString(), phase: null, summary }
    } catch (error) {
      const cancelled = error instanceof ScanCancelledError || controller.signal.aborted
      if (cancelled) {
        state = { ...state, status: "cancelled", finishedAt: new Date().toISOString(), phase: null, error: null }
        options.log?.("The scan was cancelled.")
      } else {
        const message = error instanceof Error ? error.message : String(error)
        state = { ...state, status: "failed", finishedAt: new Date().toISOString(), phase: null, error: message }
        options.log?.(`The scan failed: ${message}`)
      }
    } finally {
      if (active?.controller === controller) active = null
      if (followUp) {
        followUp = false
        const next = start()
        void next.done
      }
    }
  }

  const start = () => {
    if (active) return { started: false, state: snapshot(), done: active.done }
    const controller = new AbortController()
    // `run` sets the running state before its first await, and the lock is taken here in the same
    // turn, so two requests in one tick cannot both get a scan.
    const done = run(controller)
    active = { controller, done }
    return { started: true, state: snapshot(), done }
  }

  const cancel = () => {
    if (!active || (state.status !== "running" && state.status !== "cancelling")) {
      return { cancelled: false, state: snapshot() }
    }
    state = { ...state, status: "cancelling" }
    active.controller.abort()
    return { cancelled: true, state: snapshot() }
  }

  const requestFollowUp = () => {
    if (active) followUp = true
    else void start().done
  }

  return {
    state: snapshot,
    busy: () => Boolean(active),
    start,
    cancel,
    requestFollowUp,
    rescan: async () => {
      await start().done
    },
  }
}
