import { Capacitor } from "@capacitor/core"
import { useEffect, useState } from "react"
import { useLocation } from "react-router-dom"
import { isBackKey, noteBackKeydown, ownBack } from "../lib/remote"
import { APP_VERSION, installedUpdateResult, installRelease, latestRelease, type AppUpdate } from "../lib/version"

export function UpdatePrompt() {
  const location = useLocation()
  const [available, setAvailable] = useState<AppUpdate | null>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState("")
  const [hidden, setHidden] = useState(false)
  const [installed, setInstalled] = useState("")

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    let cancel = false
    void installedUpdateResult()
      .then((update) => {
        if (!cancel && update) setInstalled(update)
      })
      .catch(() => {})
    void latestRelease()
      .then((update) => {
        if (!cancel) setAvailable(update)
      })
      .catch((caught: unknown) => {
        if (!cancel) setError(caught instanceof Error ? caught.message : "Could not check for updates.")
      })
    return () => {
      cancel = true
    }
  }, [])

  const open = Boolean((available || installed || error) && !hidden && progress == null)
  // The remote's Back key closes the popup, so it can never trap the viewer.
  useEffect(() => {
    if (!open) return
    // A Google TV remote's Back reaches the app as a native event rather than a keydown, so the
    // popup also registers as the owner of that press.
    const release = ownBack(() => {
      setHidden(true)
      return true
    })
    const onKey = (event: KeyboardEvent) => {
      if (!isBackKey(event)) return
      event.preventDefault()
      noteBackKeydown()
      setHidden(true)
    }
    window.addEventListener("keydown", onKey)
    return () => {
      release()
      window.removeEventListener("keydown", onKey)
    }
  }, [open])
  // The "updated" notice is only news: it leaves by itself.
  useEffect(() => {
    if (!installed || hidden) return
    const timer = window.setTimeout(() => setHidden(true), 10_000)
    return () => window.clearTimeout(timer)
  }, [installed, hidden])

  if ((!available && !installed && !error) || hidden || location.pathname.startsWith("/play/")) return null

  async function install() {
    if (!available) return
    setError("")
    setProgress(0)
    try {
      await installRelease(available, (event) => setProgress(event.percent))
      setProgress(null)
    } catch (caught: unknown) {
      setProgress(null)
      setError(caught instanceof Error ? caught.message : "The update could not be installed.")
    }
  }

  return (
    <section className="update-pop" role="dialog" aria-label="TUVO update">
      <p className="eyebrow">Update</p>
      {installed ? (
        <>
          <h2>TUVO updated to {installed}</h2>
          <p className="hint">Your settings and server connections were kept.</p>
        </>
      ) : available ? (
        <>
          <h2>Version {available.version} is ready</h2>
          <p className="hint">
            You are on {APP_VERSION}. Released {new Date(available.releaseDate).toLocaleDateString()}.
            {" "}{(available.size / (1024 * 1024)).toFixed(1)} MB · checksum verified before installation.
          </p>
          {available.releaseNotes && <p className="update-notes">{available.releaseNotes}</p>}
        </>
      ) : (
        <h2>Update check failed</h2>
      )}
      {progress != null && <p className="hint">{progress > 0 ? `Downloading ${progress}%` : "Downloading…"}</p>}
      {error && <p className="error">{error}</p>}
      {!installed && (
        <div className="actions">
          {available && (
            <button className="btn btn-primary" type="button" onClick={() => void install()} disabled={progress != null} autoFocus>
              {progress != null ? "Downloading…" : "Download and update"}
            </button>
          )}
          <button className="btn" type="button" onClick={() => setHidden(true)} disabled={progress != null}>
            {available ? "Not now" : "Dismiss"}
          </button>
        </div>
      )}
      {installed && <button className="btn" type="button" onClick={() => setHidden(true)} autoFocus>Close</button>}
    </section>
  )
}
