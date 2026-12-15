import { Suspense, lazy, useEffect, useRef, useState } from "react"
import { Link, Navigate, Route, Routes, useNavigate } from "react-router-dom"
import { RemoteNav } from "./components/RemoteNav"
import { Shell } from "./components/Shell"
import { UpdatePrompt } from "./components/UpdatePrompt"
import * as api from "./lib/api"
import { discoverServers, isJellyfin, type FoundServer } from "./lib/discover"
import { markStartupReady } from "./lib/startup"
import { profileChosen } from "./lib/profiles"
import { normalizeServer } from "./lib/storage"
import { ConnectPage } from "./pages/Connect"
import { HomePage } from "./pages/Home"
import { LibraryPage } from "./pages/Library"
import { LoginPage } from "./pages/Login"
import { ProfilesPage } from "./pages/Profiles"
import { usePrefs, useSession } from "./session"

// Pages other than the first screens load when they are opened, so the app starts on a smaller script.
const FavoritesPage = lazy(() => import("./pages/Favorites").then((m) => ({ default: m.FavoritesPage })))
const ItemPage = lazy(() => import("./pages/Item").then((m) => ({ default: m.ItemPage })))
const GenresPage = lazy(() => import("./pages/Genres").then((m) => ({ default: m.GenresPage })))
const ManagePage = lazy(() => import("./pages/Manage").then((m) => ({ default: m.ManagePage })))
const PersonPage = lazy(() => import("./pages/Person").then((m) => ({ default: m.PersonPage })))
const PlayerPage = lazy(() => import("./pages/Player").then((m) => ({ default: m.PlayerPage })))
const SearchPage = lazy(() => import("./pages/Search").then((m) => ({ default: m.SearchPage })))
const SettingsPage = lazy(() => import("./pages/Settings").then((m) => ({ default: m.SettingsPage })))
const WorthWatchingPage = lazy(() => import("./pages/WorthWatching").then((m) => ({ default: m.WorthWatchingPage })))

function RequireAuth() {
  const { serverUrl, accessToken } = useSession()
  const { prefs } = usePrefs()
  // Wholphin's "Sign in automatically": with it off, a launch opens on the profile picker
  // rather than straight into the last profile. The answer is kept for the launch, so this
  // asks once and never turns into a loop.
  const ask = !prefs.signInAutomatically && !profileChosen()
  if (!serverUrl) return <Navigate to="/connect" replace />
  if (!accessToken) return <Navigate to={ask ? "/profiles" : "/login"} replace />
  if (ask) return <Navigate to="/profiles" replace />
  return <Shell />
}

export function App() {
  // Once the first screen is up, the pages most likely to be opened next are fetched quietly, so
  // opening a title or pressing Play does not wait for its script.
  useEffect(() => {
    const warm = window.setTimeout(() => {
      void import("./pages/Item")
      void import("./pages/Player")
      void import("./pages/Search")
    }, 2500)
    return () => window.clearTimeout(warm)
  }, [])

  useEffect(() => {
    // Fade the boot splash out instead of cutting it, over the same navy the app starts on, so the
    // two splashes read as one.
    const boot = document.getElementById("boot")
    if (boot) {
      boot.style.transition = "opacity 0.35s ease-out"
      boot.style.pointerEvents = "none"
      window.requestAnimationFrame(() => {
        boot.style.opacity = "0"
      })
      window.setTimeout(() => boot.remove(), 450)
    }
    // Report only once a frame is actually on screen: a launch that paints nothing has to
    // look like a launch that failed, not one that finished.
    let inner = 0
    const outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => void markStartupReady())
    })
    return () => {
      window.cancelAnimationFrame(outer)
      window.cancelAnimationFrame(inner)
    }
  }, [])

  return (
    <>
      <RemoteNav />
      <UpdatePrompt />
      <ServerDiscovery />
      <Suspense fallback={null}>
      <Routes>
      <Route path="/connect" element={<ConnectPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/profiles" element={<ProfilesPage />} />
      <Route element={<RequireAuth />}>
        <Route path="/" element={<HomePage />} />
        <Route path="/library/:id" element={<LibraryPage />} />
        <Route path="/library/:id/genres" element={<GenresPage />} />
        <Route path="/item/:id" element={<ItemPage />} />
        {/* A person's page is their own screen rather than a library item: it is made of the
            provider's facts and the library's own copies of their work. */}
        <Route path="/person/:id" element={<PersonPage />} />
        <Route path="/search" element={<SearchPage />} />
        {/* One screen with an address per category: `/favorites` is the whole shelf and
            `/favorites/movies` is one of them, so Back from a category is the history step that
            returns to the shelf - the browser's Back button, a remote's Back key and Android's all
            end a screen the same way. */}
        <Route path="/favorites/:category?" element={<FavoritesPage />} />
        <Route path="/worth-watching" element={<WorthWatchingPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/settings/:section" element={<SettingsPage />} />
        <Route path="/manage" element={<ManagePage />} />
        <Route
          path="*"
          element={
            /* A link that no page answers was answered with one grey line in the corner. It is a
               page of its own now: what happened, why it might have, and the way home. */
            <div className="empty-page">
              <p className="eyebrow">Not here</p>
              <h1>That page isn't in TUVO</h1>
              <p>
                The link may belong to an older version of the app, or to a title that has since left
                your library. Everything in your server is still there.
              </p>
              <Link className="btn btn-primary" to="/">
                Back to Home
              </Link>
            </div>
          }
        />
      </Route>
      <Route path="/play/:id" element={<PlayGate />} />
      </Routes>
      </Suspense>
    </>
  )
}

/** Bound the reachability check so a dead saved server never delays startup. */
const SERVER_CHECK_MS = 3500

function ServerDiscovery() {
  const { serverUrl, connect } = useSession()
  const navigate = useNavigate()
  const [suggestion, setSuggestion] = useState<FoundServer | null>(null)
  const [switching, setSwitching] = useState(false)
  const [error, setError] = useState("")
  const tried = useRef("")
  const connectRef = useRef(connect)
  connectRef.current = connect

  useEffect(() => {
    if (!serverUrl || tried.current === serverUrl) return
    tried.current = serverUrl
    let cancel = false
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), SERVER_CHECK_MS)
    // A saved server that does not answer is never replaced on our own. We only
    // look for a nearby server and offer it, leaving the saved server and any
    // stored credentials exactly as they were until the viewer confirms.
    const offerAnother = async () => {
      const found = await discoverServers()
      if (cancel) return
      const others = found.filter((server) => {
        try {
          return normalizeServer(server.address) !== serverUrl
        } catch {
          return false
        }
      })
      if (others.length > 0) setSuggestion(others[0])
    }
    api
      .publicInfo(controller.signal)
      .then((info) => {
        if (cancel) return
        // An address that answers as Jellyfin is someone else's server: its sign-in refuses the
        // Tuvo password, so a Tuvo server found nearby is offered instead.
        if (isJellyfin(info)) return offerAnother()
      })
      .catch(offerAnother)
    return () => {
      cancel = true
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [serverUrl])

  if (!suggestion) return null

  async function switchServer() {
    if (!suggestion) return
    setSwitching(true)
    setError("")
    try {
      await connectRef.current(suggestion.address)
      setSuggestion(null)
      navigate("/login")
    } catch (caught) {
      setSwitching(false)
      setError(caught instanceof Error ? caught.message : "Could not reach that TUVO server.")
    }
  }

  return (
    <section className="server-suggestion" role="dialog" aria-label="Another TUVO server was found">
      <p className="eyebrow">Server found</p>
      <h2>{suggestion.name || "TUVO SERVER"}</h2>
      <p className="hint">{suggestion.address}</p>
      <p className="hint">TUVO found this server on your network. Switch to it?</p>
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button className="btn btn-primary" type="button" onClick={() => void switchServer()} disabled={switching}>
          {switching ? "Switching…" : "Switch server"}
        </button>
        <button className="btn" type="button" onClick={() => setSuggestion(null)} disabled={switching}>
          Not now
        </button>
      </div>
    </section>
  )
}

function PlayGate() {
  const { serverUrl, accessToken } = useSession()
  if (!serverUrl) return <Navigate to="/connect" replace />
  if (!accessToken) return <Navigate to="/login" replace />
  return <PlayerPage />
}
