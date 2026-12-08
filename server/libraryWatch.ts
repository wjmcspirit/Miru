import { watch as watchDirectory, type FSWatcher } from "node:fs"
import path from "node:path"

export interface LibraryWatch {
  setRoots: (roots: string[]) => void
  close: () => void
}

/** Debounced folder notifications keep a running server's library in step with media copied in. */
export function createLibraryWatch(
  onChange: () => Promise<void>,
  log: (message: string) => void,
  delayMs = 1800,
): LibraryWatch {
  let roots: string[] = []
  let watchers: FSWatcher[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let dirty = false
  let closed = false

  function stopWatching() {
    for (const watcher of watchers) watcher.close()
    watchers = []
  }

  function schedule() {
    if (closed) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (running) {
        dirty = true
        return
      }
      running = true
      void onChange()
        .catch((error: unknown) => {
          log(`Automatic library scan failed: ${error instanceof Error ? error.message : String(error)}`)
        })
        .finally(() => {
          running = false
          if (dirty) {
            dirty = false
            schedule()
          }
        })
    }, delayMs)
    timer.unref?.()
  }

  function setRoots(next: string[]) {
    roots = [...new Set(next.map((root) => path.resolve(root)))].filter((candidate, index, all) => {
      const key = process.platform === "win32" ? candidate.toLowerCase() : candidate
      return !all.some((other, otherIndex) => {
        if (index === otherIndex) return false
        const base = process.platform === "win32" ? other.toLowerCase() : other
        return key.startsWith(base.endsWith(path.sep) ? base : `${base}${path.sep}`)
      })
    })
    stopWatching()
    for (const root of roots) {
      try {
        const watcher = watchDirectory(root, { recursive: true }, () => schedule())
        watcher.on("error", (error) => log(`Library folder watch failed for ${root}: ${error.message}`))
        watcher.unref()
        watchers.push(watcher)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== "ENOENT" && code !== "ENOTDIR") {
          log(`Library folder watch failed for ${root}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
  }

  return {
    setRoots,
    close() {
      closed = true
      if (timer) clearTimeout(timer)
      timer = null
      stopWatching()
    },
  }
}
