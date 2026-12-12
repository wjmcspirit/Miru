import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import * as api from "./lib/api"
import { brandServerName } from "./lib/brand"
import { isJellyfin } from "./lib/discover"
import { librariesFor, loadLibraries } from "./lib/libraryLoad"
import { guardSession } from "./lib/sessionGuard"
import { restoreSession } from "./lib/sessionRestore"
import { forgetSession, keepSession, savedSession } from "./lib/startup"
import {
  clearAuth,
  clearServer,
  getDeviceId,
  getServer,
  getServerName,
  getServerVersion,
  getToken,
  getUserId,
  getUserName,
  loadPrefs,
  normalizeServer,
  saveAuth,
  saveDeviceId,
  saveServer,
  saveServerMeta,
  updatePrefs,
  watchPrefs,
  type PrefsPatch,
} from "./lib/storage"
import type { AuthResult, Item, Preferences, PublicInfo } from "./lib/types"

interface SessionState {
  serverUrl: string
  serverName: string
  serverVersion: string
  accessToken: string
  userId: string
  userName: string
  libraries: Item[]
}

interface SessionValue extends SessionState {
  connect: (url: string) => Promise<PublicInfo>
  login: (username: string, password: string) => Promise<void>
  accept: (result: AuthResult) => void
  logout: () => void
  disconnect: () => void
  refreshLibraries: (libraries?: Item[]) => Promise<void>
}

const SessionContext = createContext<SessionValue | null>(null)
const PrefsContext = createContext<{
  prefs: Preferences
  setPrefs: (patch: PrefsPatch) => void
} | null>(null)

function readSession(): SessionState {
  const serverUrl = getServer()
  if (serverUrl) saveServer(serverUrl)
  return {
    serverUrl,
    serverName: brandServerName(getServerName()),
    serverVersion: getServerVersion(),
    accessToken: getToken(),
    userId: getUserId(),
    userName: getUserName(),
    libraries: [],
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const [session, setSession] = useState<SessionState>(readSession)
  const [prefs, setPrefsState] = useState<Preferences>(loadPrefs)
  const [restored, setRestored] = useState(false)
  const checking = useRef(false)
  // Which lookup a shell answer belongs to. A viewer action takes a new generation, so nothing a
  // lookup is still holding can land on the session afterwards.
  const generation = useRef(0)
  const mounted = useRef(true)
  const stopRestore = useRef<(() => void) | null>(null)
  const claimSession = () => {
    generation.current += 1
  }
  useEffect(
    () => () => {
      mounted.current = false
    },
    [],
  )

  // Two windows of the app are a normal way to watch - the tray opens a tab for each click - and
  // they share one store. A choice made here is written straight away, and a choice made in the
  // other window is taken up here as it happens rather than waiting for the next launch: without
  // this, this window would keep showing, and writing back, the preferences it opened on.
  useEffect(() => watchPrefs(() => setPrefsState(loadPrefs())), [])

  // The saved server and sign-in live in the WebView's own store, and that store is not
  // permanent: Tuvo clears it to repair a launch that died before the app came up, and a
  // store damaged by an abrupt kill can stop keeping anything at all. The shell keeps a copy,
  // so a launch that starts without a session takes that one back instead of asking the
  // viewer to sign in again. See `lib/sessionRestore` for what a late answer may and may not do.
  useEffect(() => {
    if (restored) return
    const mine = (generation.current += 1)
    stopRestore.current = restoreSession({
      readStored: () => {
        const current = readSession()
        return { serverUrl: current.serverUrl, accessToken: current.accessToken }
      },
      readShell: savedSession,
      // Written back so the WebView's own store holds it again, but the session for this run is
      // taken from the shell either way: a store that cannot be written to still leaves the
      // viewer signed in.
      writeBack: (kept) => {
        try {
          const current = readSession()
          if (kept.server && !current.serverUrl) saveServer(kept.server)
          const keptName = kept.serverName ? brandServerName(kept.serverName) : ""
          if (keptName || kept.serverVersion) saveServerMeta(keptName, kept.serverVersion)
          if (kept.device) saveDeviceId(kept.device)
          if (kept.token) saveAuth(kept.token, kept.userId, kept.userName)
        } catch {
          // The shell's copy is still good for this run.
        }
      },
      apply: (kept) =>
        setSession((current) => ({
          serverUrl: kept.server || current.serverUrl,
          serverName: kept.serverName ? brandServerName(kept.serverName) : current.serverName,
          serverVersion: kept.serverVersion || current.serverVersion,
          accessToken: kept.token || current.accessToken,
          userId: kept.userId || current.userId,
          userName: kept.userName || current.userName,
          libraries: [],
        })),
      proceed: () => setRestored(true),
      after: (ms, fn) => {
        const timer = window.setTimeout(fn, ms)
        return () => window.clearTimeout(timer)
      },
      stillWanted: () => mounted.current && generation.current === mine,
    })
    // No cleanup here on purpose. This effect re-runs the moment `restored` flips, which is the
    // timer firing - and stopping the lookup then is exactly what used to throw away a shell
    // that answered a moment too late. A real unmount stops it, below.
  }, [restored])

  useEffect(
    () => () => {
      stopRestore.current?.()
    },
    [],
  )

  // The shell's copy follows the session, so a later launch can take it back. Only the fields
  // that make up the session are watched: the library list changes on every refresh and is not
  // worth writing to the shell for.
  const { serverUrl, serverName, serverVersion, accessToken, userId, userName } = session
  useEffect(() => {
    if (!restored) return
    if (!serverUrl && !accessToken) {
      void forgetSession()
      return
    }
    void keepSession({
      server: serverUrl,
      serverName,
      serverVersion,
      token: accessToken,
      userId,
      userName,
      device: getDeviceId(),
    })
  }, [restored, serverUrl, serverName, serverVersion, accessToken, userId, userName])

  useEffect(() => {
    api.setUnauthorizedHandler((failedToken) => {
      // One rejected request is not proof that the sign-in is gone: a request that went
      // astray, an endpoint with a reason of its own, or a server that was restarting used to
      // sign the viewer out on the spot. Ask the server about the token that request carried -
      // twice, so one bad answer cannot end a session - and clear the sign-in only while it is
      // still that token. A check that answers after the viewer has signed in again must never
      // take the new session with it.
      if (checking.current) return
      checking.current = true
      void (async () => {
        try {
          await guardSession({
            failedToken,
            currentToken: getToken,
            verify: api.verifyToken,
            after: (ms) => new Promise<void>((done) => window.setTimeout(done, ms)),
            signOut: (token) => {
              // The store has to still hold the token that was rejected: a sign-in that landed
              // while the server was being asked has already replaced it with a working one.
              if (getToken() !== token) return
              claimSession()
              clearAuth()
              setSession((current) => ({ ...current, accessToken: "", userId: "", userName: "", libraries: [] }))
              navigate("/login", { replace: true })
            },
          })
        } finally {
          checking.current = false
        }
      })()
    })
  }, [navigate])

  useEffect(() => {
    if (!session.userId || !session.accessToken) return
    const userId = session.userId
    // One failed request must not cost the viewer the rail. A television can start this app
    // before its network is up, and this list is what Movies, TV Shows and Collections are drawn
    // from: it is asked for again, on the waits in `libraryLoad`, until an answer arrives. The
    // list is applied only while it is still the same sign-in, so a late answer cannot land on
    // somebody else's session.
    return loadLibraries({
      fetchLibraries: async () => (await api.views(userId)).Items || [],
      apply: (libraries) =>
        setSession((current) => (current.userId === userId ? { ...current, libraries } : current)),
      after: (ms, fn) => {
        const timer = window.setTimeout(fn, ms)
        return () => window.clearTimeout(timer)
      },
      giveUp: () => setSession((current) => (current.userId === userId ? { ...current, libraries: [] } : current)),
    })
  }, [session.userId, session.accessToken])

  const sessionValue = useMemo<SessionValue>(() => {
    return {
      ...session,
      async connect(url: string) {
        claimSession()
        const normalized = normalizeServer(url)
        const previous = getServer()
        saveServer(normalized)
        api.invalidateReads()
        try {
          const info = await api.publicInfo()
          // Jellyfin answers this request too. Taking its address would show its sign-in page,
          // which refuses the Tuvo password, so it is turned away here instead.
          if (isJellyfin(info)) {
            throw new Error("That address is a Jellyfin server, not TUVO. TUVO runs on its own port beside it.")
          }
          clearAuth()
          saveServerMeta(brandServerName(info.ServerName), info.Version || "")
          setSession({
            serverUrl: normalized,
            serverName: brandServerName(info.ServerName),
            serverVersion: info.Version || "",
            accessToken: "",
            userId: "",
            userName: "",
            libraries: [],
          })
          return info
        } catch (error) {
          if (previous) saveServer(previous)
          else clearServer()
          throw error
        }
      },
      async login(username: string, password: string) {
        claimSession()
        const result = await api.authenticate(username, password)
        saveAuth(result.AccessToken, result.User.Id, result.User.Name)
        api.invalidateReads()
        setSession((current) => ({
          ...current,
          accessToken: result.AccessToken,
          userId: result.User.Id,
          userName: result.User.Name,
        }))
      },
      accept(result: AuthResult) {
        claimSession()
        saveAuth(result.AccessToken, result.User.Id, result.User.Name)
        api.invalidateReads()
        setSession((current) => ({
          ...current,
          accessToken: result.AccessToken,
          userId: result.User.Id,
          userName: result.User.Name,
        }))
      },
      logout() {
        claimSession()
        clearAuth()
        api.invalidateReads()
        setSession((current) => ({ ...current, accessToken: "", userId: "", userName: "", libraries: [] }))
        navigate("/login")
      },
      disconnect() {
        claimSession()
        clearAuth()
        clearServer()
        api.invalidateReads()
        setSession({
          serverUrl: "",
          serverName: "",
          serverVersion: "",
          accessToken: "",
          userId: "",
          userName: "",
          libraries: [],
        })
        navigate("/connect")
      },
      async refreshLibraries(libraries?: Item[]) {
        // A page that has just loaded this list hands it over rather than making the session ask
        // for the same thing twice. Either way it is taken only while it is still the same
        // sign-in, so a list that arrives after a sign-out cannot land on the next one.
        if (libraries) {
          setSession((current) => ({ ...current, libraries: librariesFor(current.userId, current, libraries) }))
          return
        }
        const userId = getUserId()
        if (!userId) return
        const result = await api.views(userId)
        setSession((current) => ({ ...current, libraries: librariesFor(userId, current, result.Items || []) }))
      },
    }
  }, [navigate, session])

  const prefsValue = useMemo(
    () => ({
      prefs,
      setPrefs(patch: PrefsPatch) {
        // The document is re-read and the patch merged under it in storage, so this window's
        // change never writes back the copy it opened on.
        setPrefsState(updatePrefs(patch))
      },
    }),
    [prefs],
  )

  // Nothing is drawn until the session is settled, so a launch that takes the shell's copy
  // back does not flash the sign-in screen first. The splash is still up at this point.
  if (!restored) return null

  return (
    <SessionContext.Provider value={sessionValue}>
      <PrefsContext.Provider value={prefsValue}>{children}</PrefsContext.Provider>
    </SessionContext.Provider>
  )
}

export function useSession() {
  const value = useContext(SessionContext)
  if (!value) throw new Error("Session is unavailable.")
  return value
}

export function usePrefs() {
  const value = useContext(PrefsContext)
  if (!value) throw new Error("Preferences are unavailable.")
  return value
}
