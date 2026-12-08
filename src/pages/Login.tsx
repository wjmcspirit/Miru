import { useEffect, useRef, useState, type FormEvent } from "react"
import { Link, useNavigate } from "react-router-dom"
import * as api from "../lib/api"
import { LOGO_SRC } from "../lib/assets"
import type { PublicUser } from "../lib/types"
import { userImageUrl } from "../lib/images"
import { MediaImage } from "../components/Cards"
import { useSession } from "../session"

export function LoginPage() {
  // The brand line is Miru only. The server's own self-reported name (which
  // can be anything, including another product's name) is never painted here.
  const { serverUrl, userId, userName, accessToken, login, accept } = useSession()
  const navigate = useNavigate()
  const [users, setUsers] = useState<PublicUser[]>([])
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [pending, setPending] = useState(false)
  const [offline, setOffline] = useState("")
  const [code, setCode] = useState("")
  const [quickError, setQuickError] = useState("")
  const passwordField = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!serverUrl) {
      navigate("/connect", { replace: true })
      return
    }
    let cancel = false
    api
      .publicInfo()
      .then(() => {
        if (!cancel) setOffline("")
      })
      .catch((caught: unknown) => {
        if (!cancel) setOffline(caught instanceof Error ? caught.message : "The server is not responding.")
      })
    api
      .publicUsers()
      .then((list) => {
        if (!cancel) setUsers(list || [])
      })
      .catch(() => {
        if (!cancel) setUsers([])
      })
    return () => {
      cancel = true
    }
  }, [navigate, serverUrl])

  async function submit(name: string, pw: string) {
    setPending(true)
    setError("")
    try {
      await login(name, pw)
      navigate("/")
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Sign-in failed."
      setError(message.toLowerCase().includes("auth") || message.includes("401") ? "That username or password was not accepted." : message)
    } finally {
      setPending(false)
    }
  }

  const [quick, setQuick] = useState(false)

  useEffect(() => {
    if (!quick) return
    let cancel = false
    let secret = ""
    api
      .quickConnectStart()
      .then((started) => {
        if (cancel) return
        secret = started.Secret
        setCode(started.Code)
      })
      .catch((caught: unknown) => {
        if (cancel) return
        setQuick(false)
        setQuickError(caught instanceof Error ? caught.message : "Quick Connect is unavailable.")
      })
    const timer = window.setInterval(() => {
      if (!secret || cancel) return
      api
        .quickConnectFinish(secret)
        .then((result) => {
          if (cancel || !result?.AccessToken) return
          accept(result)
          navigate("/")
        })
        .catch((caught: unknown) => {
          if (caught instanceof api.ApiError && (caught.status === 401 || caught.status === 404)) return
          if (!cancel) setQuickError(caught instanceof Error ? caught.message : "Quick Connect stopped.")
        })
    }, 2000)
    return () => {
      cancel = true
      window.clearInterval(timer)
    }
  }, [accept, navigate, quick])

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    void submit(username.trim(), password)
  }

  /**
   * Choosing a profile from the row is the whole sign-in for the profiles it can finish.
   *
   * The profile already signed in on this server is the viewer picking themselves: it keeps
   * the token it holds instead of asking again for credentials they have already given. A
   * profile with a password is only chosen here - the password field is where the remote
   * lands next, and on a television focusing it is also what opens the on-screen keyboard.
   * A profile without one signs in on the press itself.
   */
  function chooseUser(user: PublicUser) {
    setError("")
    setUsername(user.Name)
    setPassword("")
    if (accessToken && user.Id === userId) {
      navigate("/", { replace: true })
      return
    }
    if (user.HasPassword) {
      passwordField.current?.focus()
      return
    }
    void submit(user.Name, "")
  }

  return (
    <main className="gate gate-login">
      <form className="panel login-panel" onSubmit={onSubmit}>
        <div className="gate-brand">
          <img className="gate-logo" src={LOGO_SRC} alt="Miru" />
          <h1>Sign in</h1>
        </div>
        {offline && <p className="error">{offline}</p>}
        {users.length > 0 && (
          <div className="user-row">
            {users.map((user) => (
              <button
                key={user.Id}
                type="button"
                className={username === user.Name ? "user-chip selected" : "user-chip"}
                onClick={() => chooseUser(user)}
              >
                <MediaImage src={user.PrimaryImageTag ? userImageUrl(user.Id, user.PrimaryImageTag) : null} alt="" className="avatar" />
                <span>{user.Name}</span>
              </button>
            ))}
          </div>
        )}
        <label className="field">
          <span className="field-label">Username</span>
          <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required />
        </label>
        <label className="field">
          <span className="field-label">Password</span>
          <input
            ref={passwordField}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            type="password"
            autoComplete="current-password"
          />
        </label>
        {error && <p className="error">{error}</p>}
        <div className="gate-actions">
          <button className="btn btn-primary" type="submit" disabled={pending}>
            {pending ? "Signing in…" : "Sign in"}
          </button>
          {!code && (
            <button className="btn btn-quiet" type="button" onClick={() => { setQuickError(""); setQuick(true) }}>
              Quick Connect
            </button>
          )}
        </div>
        {code && (
          <div className="quick-connect">
            <p className="hint">On your phone, open Jellyfin and approve this code.</p>
            <p className="quick-code">{code}</p>
          </div>
        )}
        {quickError && <p className="error">{quickError}</p>}
        <div className="gate-alt">
          {accessToken && userName && (
            <Link className="text-link" to="/">
              Continue as {userName}
            </Link>
          )}
          <Link className="text-link text-link-small" to="/connect">
            Change server
          </Link>
          {serverUrl && <p className="hint gate-server">{serverUrl}</p>}
        </div>
      </form>
    </main>
  )
}
