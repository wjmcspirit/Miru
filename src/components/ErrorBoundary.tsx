import { Component, type ErrorInfo, type ReactNode } from "react"
import { reportStartupProblem } from "../lib/startup"

/**
 * A page that was open when the app was rebuilt still points at files of the old build, which are
 * gone: the next screen it asks for fails to load. A reload fetches the new build and clears it.
 * It is done once a minute at most, so a server that is really down cannot make it loop.
 */
const STALE_BUILD = /dynamically imported module|importing a module script failed|ChunkLoadError|Loading chunk/i

export function reloadForNewBuild(message: string) {
  if (!STALE_BUILD.test(message)) return false
  try {
    const last = Number(window.sessionStorage.getItem("tuvo-stale-reload") || 0)
    if (Date.now() - last < 60_000) return false
    window.sessionStorage.setItem("tuvo-stale-reload", String(Date.now()))
  } catch {
    return false
  }
  window.location.reload()
  return true
}

if (typeof window !== "undefined") {
  // Vite raises this when a preloaded chunk cannot be fetched.
  window.addEventListener("vite:preloadError", (event) => {
    if (reloadForNewBuild("Failed to fetch dynamically imported module")) event.preventDefault()
  })
}

interface Props {
  children: ReactNode
}

interface State {
  message: string
}

/**
 * A screen that throws used to take the whole app with it, leaving a blank page and
 * nothing to go on. Keep the shell on screen with what went wrong instead, and hand the
 * reason to the Android shell so it outlives the session.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { message: "" }

  static getDerivedStateFromError(error: unknown): State {
    return { message: error instanceof Error ? error.message : String(error) }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    const detail = error instanceof Error ? error.message : String(error)
    if (reloadForNewBuild(detail)) return
    const where = info.componentStack?.split("\n").find((line) => line.trim().length > 0)
    void reportStartupProblem(`Render error: ${detail}${where ? ` (${where.trim()})` : ""}`)
  }

  render() {
    if (!this.state.message) return this.props.children
    return (
      <div className="problem">
        <p>TUVO hit a problem on this screen.</p>
        <p className="hint">{this.state.message}</p>
        <button className="btn" type="button" onClick={() => this.setState({ message: "" })}>
          Try again
        </button>
      </div>
    )
  }
}