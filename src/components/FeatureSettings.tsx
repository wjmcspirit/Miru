import { useEffect, useRef, useState } from "react"
import { Choice, SettingsRow, Switch } from "./SettingsControls"
import * as features from "../lib/features"
import { MediaImage } from "./Cards"
import { userImageUrl } from "../lib/images"

type Kind = "live" | "remote" | "sharing"

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "The server did not answer."
}

function useFeatureState() {
  const [state, setState] = useState<features.FeatureState | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const reload = async () => {
    setBusy(true)
    setError("")
    try {
      setState(await features.featureState())
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void reload()
  }, [])
  return { state, setState, error, setError, busy, setBusy, reload }
}

function Loading({ error }: { error: string }) {
  return <p className={error ? "hint settings-error" : "hint"}>{error || "Reading this server's settings…"}</p>
}

export function FeatureSettings({ kind }: { kind: Kind }) {
  if (kind === "live") return <LiveTvSettings />
  if (kind === "remote") return <RemoteAccessSettings />
  return <SharingSettings />
}

function LiveTvSettings() {
  const { state, setState, error, setError, busy, setBusy, reload } = useFeatureState()
  const [kind, setKind] = useState<"m3u" | "hdhomerun">("m3u")
  const [name, setName] = useState("")
  const [url, setUrl] = useState("")
  const [guideUrl, setGuideUrl] = useState("")
  const [deviceUrl, setDeviceUrl] = useState("")
  const [devices, setDevices] = useState<{ deviceUrl: string; name: string; model: string; tuners: number }[]>([])
  const [message, setMessage] = useState("")
  const [recordingDir, setRecordingDir] = useState("")
  const [comskip, setComskip] = useState(false)
  const [comskipPath, setComskipPath] = useState("")
  const [channelId, setChannelId] = useState("")
  const [title, setTitle] = useState("")
  const [start, setStart] = useState("")
  const [end, setEnd] = useState("")

  useEffect(() => {
    if (!state) return
    setRecordingDir(state.liveTv.recordingDir)
    setComskip(state.liveTv.comskip)
    setComskipPath(state.liveTv.comskipPath)
    if (!channelId && state.liveTv.channels.length > 0) setChannelId(state.liveTv.channels[0].id)
    if (!start) {
      const from = new Date(Date.now() + 5 * 60_000)
      const to = new Date(from.getTime() + 60 * 60_000)
      setStart(localInput(from))
      setEnd(localInput(to))
    }
  }, [state, channelId, start])

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true)
    setError("")
    setMessage("")
    try {
      await action()
      setMessage(done)
      await reload()
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setBusy(false)
    }
  }

  async function addSource() {
    await run(
      () =>
        features.addLiveSource({
          kind,
          name: name || (kind === "hdhomerun" ? "HDHomeRun" : "IPTV playlist"),
          url: kind === "m3u" ? url : deviceUrl,
          guideUrl,
          deviceUrl: kind === "hdhomerun" ? deviceUrl : undefined,
        }),
      "Source added and channels refreshed.",
    )
    setName("")
    setUrl("")
    setGuideUrl("")
    setDeviceUrl("")
  }

  async function discover() {
    setBusy(true)
    setError("")
    try {
      const result = await features.discoverHdHomeRun()
      setDevices(result.devices)
      setMessage(result.devices.length ? `Found ${result.devices.length} HDHomeRun device${result.devices.length === 1 ? "" : "s"}.` : "No HDHomeRun answered on this network.")
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setBusy(false)
    }
  }

  async function saveChannels(next: features.LiveChannel[]) {
    if (!state) return
    setState({ ...state, liveTv: { ...state.liveTv, channels: next } })
    try {
      await features.saveLiveChannels(next.map(({ id, hidden, order, name, number }) => ({ id, hidden, order, name, number })))
    } catch (caught) {
      setError(errorText(caught))
    }
  }

  function move(channel: features.LiveChannel, direction: -1 | 1) {
    if (!state) return
    const channels = [...state.liveTv.channels].sort((a, b) => a.order - b.order)
    const index = channels.findIndex((entry) => entry.id === channel.id)
    const target = index + direction
    if (index < 0 || target < 0 || target >= channels.length) return
    ;[channels[index], channels[target]] = [channels[target], channels[index]]
    void saveChannels(channels.map((entry, order) => ({ ...entry, order })))
  }

  if (!state) return <Loading error={error} />

  const channels = [...state.liveTv.channels].sort((a, b) => a.order - b.order)
  return (
    <>
      <section className="settings-section" aria-labelledby="live-sources-heading">
        <header className="settings-section-head">
          <h2 id="live-sources-heading">Tuners and playlists</h2>
          <p className="hint">
            HDHomeRun tuners are found on your own network. IPTV, Threadfin and Tunarr playlists are read from their
            M3U URL or a local file, with an XMLTV guide beside them. Nothing is sent to a TUVO service.
          </p>
        </header>
        <div className="settings-block">
          <h3>Add a source</h3>
          <div className="feature-form">
            <label>
              Source type
              <Choice
                label="Source type"
                value={kind}
                options={[
                  { value: "m3u", label: "M3U / IPTV" },
                  { value: "hdhomerun", label: "HDHomeRun" },
                ]}
                onChange={(value) => setKind(value)}
              />
            </label>
            <label>
              Name
              <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Living room tuner" />
            </label>
            {kind === "m3u" ? (
              <>
                <label>
                  Playlist URL or local file
                  <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="http://threadfin:34400/playlist.m3u" />
                </label>
                <label>
                  XMLTV guide URL or local file
                  <input value={guideUrl} onChange={(event) => setGuideUrl(event.target.value)} placeholder="http://threadfin:34400/xmltv.xml" />
                </label>
              </>
            ) : (
              <label>
                Device address
                <input value={deviceUrl} onChange={(event) => setDeviceUrl(event.target.value)} placeholder="192.168.1.40" />
              </label>
            )}
            <div className="actions">
              <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void addSource()}>
                Add source
              </button>
              {kind === "hdhomerun" && (
                <button className="btn" type="button" disabled={busy} onClick={() => void discover()}>
                  Discover on network
                </button>
              )}
            </div>
          </div>
          {devices.length > 0 && (
            <div className="feature-list">
              {devices.map((device) => (
                <div className="feature-row" key={device.deviceUrl}>
                  <span>
                    <strong>{device.name}</strong>
                    <span className="hint">
                      {device.model} · {device.tuners} tuners · {device.deviceUrl}
                    </span>
                  </span>
                  <button
                    className="btn tiny"
                    type="button"
                    onClick={() => {
                      setKind("hdhomerun")
                      setName(device.name)
                      setDeviceUrl(device.deviceUrl)
                    }}
                  >
                    Use
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="feature-list">
            {state.liveTv.sources.length === 0 ? (
              <p className="hint">No sources yet. Add one above, or discover an HDHomeRun.</p>
            ) : (
              state.liveTv.sources.map((source) => (
                <div className="feature-row" key={source.id}>
                  <span>
                    <strong>{source.name}</strong>
                    <span className="hint">
                      {source.kind === "hdhomerun" ? "HDHomeRun" : "M3U / IPTV"} · {source.url || source.deviceUrl}
                      {source.guideUrl ? ` · guide ${source.guideUrl}` : ""}
                    </span>
                  </span>
                  <button
                    className="btn tiny"
                    type="button"
                    disabled={busy}
                    onClick={() => void run(() => features.removeLiveSource(source.id), "Source removed.")}
                  >
                    Remove
                  </button>
                </div>
              ))
            )}
          </div>
          <div className="actions">
            <button className="btn" type="button" disabled={busy} onClick={() => void run(features.refreshLiveTv, "Channels refreshed.")}>
              Refresh channels and guide
            </button>
            {state.liveTv.lastRefresh && <span className="hint">Last refresh {new Date(state.liveTv.lastRefresh).toLocaleString()}</span>}
          </div>
          {message && <p className="hint">{message}</p>}
          {error && <p className="hint settings-error">{error}</p>}
        </div>
      </section>

      <section className="settings-section" aria-labelledby="live-channels-heading">
        <header className="settings-section-head">
          <h2 id="live-channels-heading">Channel mapper</h2>
          <p className="hint">Guide data is matched by tvg-id first, then by channel number. Hide a channel or move it in the lineup.</p>
        </header>
        <div className="settings-block">
          {channels.length === 0 ? (
            <p className="hint">No channels have been read yet. Add a source and refresh.</p>
          ) : (
            <div className="feature-list">
              {channels.map((channel, index) => (
                <div className="feature-row" key={channel.id}>
                  <span className="feature-channel">
                    <strong>{channel.number} · {channel.name}</strong>
                    <span className="hint">
                      {channel.sourceName}
                      {channel.tvgId ? ` · ${channel.tvgId}` : ""}
                      {channel.group ? ` · ${channel.group}` : ""}
                    </span>
                  </span>
                  <span className="feature-actions">
                    <button className="btn tiny" type="button" aria-label={`Move ${channel.name} up`} disabled={index === 0} onClick={() => move(channel, -1)}>
                      ↑
                    </button>
                    <button className="btn tiny" type="button" aria-label={`Move ${channel.name} down`} disabled={index === channels.length - 1} onClick={() => move(channel, 1)}>
                      ↓
                    </button>
                    <Switch
                      label={`Show ${channel.name}`}
                      checked={!channel.hidden}
                      onChange={(shown) => void saveChannels(channels.map((entry) => (entry.id === channel.id ? { ...entry, hidden: !shown } : entry)))}
                    />
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="settings-section" aria-labelledby="dvr-heading">
        <header className="settings-section-head">
          <h2 id="dvr-heading">DVR and recordings</h2>
          <p className="hint">Recordings are written to this server's disk. Comskip is optional and runs after a recording finishes.</p>
        </header>
        <div className="settings-block">
          <div className="feature-form">
            <label>
              Recording folder
              <input value={recordingDir} onChange={(event) => setRecordingDir(event.target.value)} />
            </label>
            <SettingsRow title="Comskip" hint="Run Comskip after each recording to mark commercials.">
              <Switch label="Comskip" checked={comskip} onChange={setComskip} />
            </SettingsRow>
            {comskip && (
              <label>
                Comskip executable
                <input value={comskipPath} onChange={(event) => setComskipPath(event.target.value)} placeholder="C:\\Tools\\comskip.exe" />
              </label>
            )}
            <div className="actions">
              <button
                className="btn"
                type="button"
                disabled={busy}
                onClick={() => void run(() => features.saveLiveSettings({ recordingDir, comskip, comskipPath }), "DVR settings saved.")}
              >
                Save DVR settings
              </button>
            </div>
          </div>
          <h3>Schedule a recording</h3>
          <div className="feature-form">
            <label>
              Channel
              <select value={channelId} onChange={(event) => setChannelId(event.target.value)}>
                {channels.filter((channel) => !channel.hidden).map((channel) => (
                  <option key={channel.id} value={channel.id}>
                    {channel.number} · {channel.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Title
              <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Optional name" />
            </label>
            <label>
              Starts
              <input type="datetime-local" value={start} onChange={(event) => setStart(event.target.value)} />
            </label>
            <label>
              Ends
              <input type="datetime-local" value={end} onChange={(event) => setEnd(event.target.value)} />
            </label>
            <div className="actions">
              <button
                className="btn btn-primary"
                type="button"
                disabled={busy || !channelId || !start || !end}
                onClick={() => {
                  const from = new Date(start)
                  const to = new Date(end)
                  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) {
                    setError("Choose a start and end time.")
                    return
                  }
                  void run(
                    () =>
                      features.scheduleRecording({
                        channelId,
                        title: title || channels.find((channel) => channel.id === channelId)?.name || "Recording",
                        start: from.toISOString(),
                        end: to.toISOString(),
                      }),
                    "Recording scheduled.",
                  )
                }}
              >
                Schedule
              </button>
            </div>
          </div>
          <div className="feature-list">
            {state.liveTv.recordings.length === 0 ? (
              <p className="hint">No recordings scheduled.</p>
            ) : (
              [...state.liveTv.recordings].reverse().map((recording) => (
                <div className="feature-row" key={recording.id}>
                  <span>
                    <strong>{recording.title}</strong>
                    <span className="hint">
                      {recording.channelName} · {new Date(recording.start).toLocaleString()} · {recording.status}
                      {recording.error ? ` · ${recording.error}` : ""}
                    </span>
                  </span>
                  {recording.status === "scheduled" && (
                    <button className="btn tiny" type="button" onClick={() => void run(() => features.cancelRecording(recording.id), "Recording cancelled.")}>
                      Cancel
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </section>
    </>
  )
}

function localInput(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function RemoteAccessSettings() {
  const { state, setState, error, setError, busy, setBusy, reload } = useFeatureState()
  const [mode, setMode] = useState<"off" | "mesh" | "direct">("off")
  const [publicUrl, setPublicUrl] = useState("")
  const [tls, setTls] = useState<"auto" | "reverse-proxy" | "off">("auto")
  const [profile, setProfile] = useState<"auto" | "amd" | "nvidia" | "intel" | "cpu">("auto")
  const [hostname, setHostname] = useState("")
  const [message, setMessage] = useState("")
  const [loginUrl, setLoginUrl] = useState("")

  useEffect(() => {
    if (!state) return
    setMode(state.remoteAccess.mode)
    setPublicUrl(state.remoteAccess.publicUrl)
    setTls(state.remoteAccess.tls)
    setProfile(state.remoteAccess.transcodeProfile)
    setHostname(state.remoteAccess.tailscaleHostname || "")
  }, [state])

  async function save() {
    setBusy(true)
    setError("")
    setMessage("")
    try {
      await features.saveRemoteAccess({ mode, publicUrl, tls, transcodeProfile: profile, tailscaleHostname: hostname })
      setMessage("Remote access settings saved.")
      await reload()
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setBusy(false)
    }
  }

  async function tailscale(action: "status" | "connect") {
    setBusy(true)
    setError("")
    setMessage("")
    try {
      const result = await features.tailscaleAction(action, hostname)
      setMessage(result.message)
      setLoginUrl(result.loginUrl || "")
      if (state) setState({ ...state, remoteAccess: { ...state.remoteAccess, tailscale: result } })
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setBusy(false)
    }
  }

  if (!state) return <Loading error={error} />
  const encoders = state.remoteAccess.encoders
  return (
    <>
      <section className="settings-section" aria-labelledby="remote-mode-heading">
        <header className="settings-section-head">
          <h2 id="remote-mode-heading">How TUVO is reached</h2>
          <p className="hint">
            Both modes keep the server and its library on your own hardware. Mesh mode uses your Tailscale network;
            direct mode uses a domain and a reverse proxy you control.
          </p>
        </header>
        <div className="settings-block">
          <Choice
            label="Remote access mode"
            value={mode}
            options={[
              { value: "off", label: "Off" },
              { value: "mesh", label: "Tailscale mesh" },
              { value: "direct", label: "Direct HTTPS" },
            ]}
            onChange={setMode}
          />
          {mode === "mesh" && (
            <div className="feature-form">
              <p className="hint">
                Install Tailscale on this server and on each remote device. TUVO joins your tailnet; clients reach it
                by its Tailscale name with no port forwarding.
              </p>
              <label>
                Tailscale hostname
                <input value={hostname} onChange={(event) => setHostname(event.target.value)} placeholder="tuvo-server" />
              </label>
              <div className="feature-row">
                <span>
                  <strong>{state.remoteAccess.tailscale.connected ? "Connected" : "Not connected"}</strong>
                  <span className="hint">{state.remoteAccess.tailscale.message}</span>
                  {state.remoteAccess.tailscale.hostname && <span className="hint mono">{state.remoteAccess.tailscale.hostname}</span>}
                </span>
                <span className="feature-actions">
                  <button className="btn tiny" type="button" disabled={busy} onClick={() => void tailscale("status")}>
                    Check
                  </button>
                  <button className="btn tiny btn-primary" type="button" disabled={busy} onClick={() => void tailscale("connect")}>
                    Connect
                  </button>
                </span>
              </div>
              {loginUrl && (
                <p className="hint">
                  Approve this server in Tailscale: <a href={loginUrl} target="_blank" rel="noreferrer">{loginUrl}</a>
                </p>
              )}
            </div>
          )}
          {mode === "direct" && (
            <div className="feature-form">
              <label>
                Public server URL
                <input value={publicUrl} onChange={(event) => setPublicUrl(event.target.value)} placeholder="https://media.example.com" />
              </label>
              <label>
                TLS
                <Choice
                  label="TLS"
                  value={tls}
                  options={[
                    { value: "auto", label: "Automatic" },
                    { value: "reverse-proxy", label: "Reverse proxy" },
                    { value: "off", label: "Off" },
                  ]}
                  onChange={setTls}
                />
              </label>
              <p className="hint">
                Automatic TLS is provided by Tailscale certificates or by the reverse proxy in front of TUVO. Point the
                proxy at this server's HTTP port and keep the public URL here so invitations use it.
              </p>
            </div>
          )}
          <div className="actions">
            <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void save()}>
              Save remote access
            </button>
          </div>
          {message && <p className="hint">{message}</p>}
          {error && <p className="hint settings-error">{error}</p>}
        </div>
      </section>

      <section className="settings-section" aria-labelledby="transcode-heading">
        <header className="settings-section-head">
          <h2 id="transcode-heading">Adaptive transcoding</h2>
          <p className="hint">Remote playback can use the encoder this machine has. Auto picks the best available.</p>
        </header>
        <div className="settings-block">
          <SettingsRow title="Hardware encoder" hint="AMD AMF, NVIDIA NVENC, Intel Quick Sync, or the CPU.">
            <Choice
              label="Hardware encoder"
              value={profile}
              options={[
                { value: "auto", label: "Auto" },
                { value: "amd", label: "AMD AMF" },
                { value: "nvidia", label: "NVIDIA NVENC" },
                { value: "intel", label: "Intel Quick Sync" },
                { value: "cpu", label: "CPU" },
              ]}
              onChange={setProfile}
            />
          </SettingsRow>
          <div className="feature-badges">
            <span className={encoders.amd ? "feature-badge on" : "feature-badge"}>AMD AMF</span>
            <span className={encoders.nvidia ? "feature-badge on" : "feature-badge"}>NVIDIA NVENC</span>
            <span className={encoders.intel ? "feature-badge on" : "feature-badge"}>Intel Quick Sync</span>
            <span className={encoders.cpu ? "feature-badge on" : "feature-badge"}>CPU</span>
          </div>
          <p className="hint">Detected by asking this server's ffmpeg which encoders it has. A missing encoder is not offered.</p>
        </div>
      </section>
    </>
  )
}

function SharingSettings() {
  const { state, error, setError, busy, setBusy, reload } = useFeatureState()
  const [smtpHost, setSmtpHost] = useState("")
  const [smtpPort, setSmtpPort] = useState(587)
  const [smtpSecure, setSmtpSecure] = useState(false)
  const [smtpUser, setSmtpUser] = useState("")
  const [smtpPass, setSmtpPass] = useState("")
  const [smtpFrom, setSmtpFrom] = useState("")
  const [syncRatings, setSyncRatings] = useState(false)
  const [email, setEmail] = useState("")
  const [libraries, setLibraries] = useState<string[]>([])
  const [liveTv, setLiveTv] = useState(true)
  const [downloads, setDownloads] = useState(false)
  const [maxRating, setMaxRating] = useState("")
  const [inviteLink, setInviteLink] = useState("")
  const [inviteMessage, setInviteMessage] = useState("")
  const [pinFor, setPinFor] = useState("")
  const [pin, setPin] = useState("")
  const [pictureVersion, setPictureVersion] = useState(() => String(Date.now()))
  const [accessFor, setAccessFor] = useState("")
  const [access, setAccess] = useState<{ libraries: string[]; liveTv: boolean; downloads: boolean; maxRating: string }>({
    libraries: [],
    liveTv: false,
    downloads: false,
    maxRating: "",
  })
  const [renameFor, setRenameFor] = useState("")
  const [renameTo, setRenameTo] = useState("")
  const [localName, setLocalName] = useState("")
  const [localPassword, setLocalPassword] = useState("")
  const [localPin, setLocalPin] = useState("")
  const librariesChosen = useRef(false)

  useEffect(() => {
    if (!state) return
    setSmtpHost(state.sharing.smtp.host)
    setSmtpPort(state.sharing.smtp.port)
    setSmtpSecure(state.sharing.smtp.secure)
    setSmtpUser(state.sharing.smtp.user)
    setSmtpFrom(state.sharing.smtp.from)
    setSyncRatings(state.sharing.syncRatingsToNfo)
    if (!librariesChosen.current) {
      librariesChosen.current = true
      setLibraries(state.sharing.libraries.map((library) => library.Id))
    }
  }, [state])

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true)
    setError("")
    setInviteMessage("")
    try {
      await action()
      setInviteMessage(done)
      await reload()
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setBusy(false)
    }
  }

  async function saveSmtp() {
    await run(
      () => features.saveSmtp({ host: smtpHost, port: smtpPort, secure: smtpSecure, user: smtpUser, pass: smtpPass, from: smtpFrom }),
      "Mail settings saved.",
    )
    setSmtpPass("")
  }

  async function invite() {
    setBusy(true)
    setError("")
    setInviteMessage("")
    setInviteLink("")
    try {
      const result = await features.createInvite(email, { libraries, liveTv, downloads, maxRating })
      setInviteLink(result.invite.link)
      setInviteMessage(result.sent ? "Invitation emailed." : result.mailError || "Invitation created. Copy the link below.")
      setEmail("")
      await reload()
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setBusy(false)
    }
  }

  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link)
      setInviteMessage("Invite link copied.")
    } catch {
      setInviteMessage(link)
    }
  }

  if (!state) return <Loading error={error} />
  const librariesById = new Map(state.sharing.libraries.map((library) => [library.Id, library.Name]))
  return (
    <>
      <section className="settings-section" aria-labelledby="users-heading">
        <header className="settings-section-head">
          <h2 id="users-heading">People on this server</h2>
          <p className="hint">Each account has its own Continue Watching, watched state, progress and favorites.</p>
        </header>
        <div className="settings-block">
          <div className="feature-list">
            {state.sharing.users.map((user) => (
              <div className="feature-row feature-user" key={user.id}>
                <MediaImage
                  src={userImageUrl(user.id, pictureVersion)}
                  alt=""
                  className="avatar"
                  label={(user.name || "?").slice(0, 1).toUpperCase()}
                />
                <span>
                  <strong>{user.name}</strong>
                  <span className="hint">
                    {user.role === "owner" ? "Owner" : user.role === "friend" ? "Friend" : "Local profile"}
                    {user.role !== "owner"
                      ? ` · ${user.permissions.libraries.length === 0 ? "No libraries" : user.permissions.libraries.map((id) => librariesById.get(id) || id).join(", ")}`
                      : ""}
                    {user.permissions.liveTv ? " · Live TV" : ""}
                    {user.hasPin ? " · PIN set" : ""}
                  </span>
                </span>
                <span className="feature-actions">
                  <label className="btn tiny" style={{ cursor: "pointer" }}>
                    Change picture
                    <input
                      type="file"
                      accept="image/*"
                      hidden
                      onChange={(event) => {
                        const file = event.target.files?.[0]
                        event.target.value = ""
                        if (!file) return
                        void run(async () => {
                          await features.setUserPicture(user.id, await features.shrinkPicture(file))
                          setPictureVersion(String(Date.now()))
                        }, "Picture saved.")
                      }}
                    />
                  </label>
                </span>
                {renameFor === user.id ? (
                  <span className="feature-actions">
                    <input className="feature-pin" style={{ width: 160 }} value={renameTo} maxLength={40} onChange={(event) => setRenameTo(event.target.value)} />
                    <button
                      className="btn tiny"
                      type="button"
                      disabled={busy || !renameTo.trim()}
                      onClick={() =>
                        void run(async () => {
                          await features.updateUser(user.id, { rename: renameTo.trim() })
                          setRenameFor("")
                        }, "Name changed.")
                      }
                    >
                      Save name
                    </button>
                    <button className="btn tiny" type="button" onClick={() => setRenameFor("")}>Cancel</button>
                  </span>
                ) : (
                  <button className="btn tiny" type="button" onClick={() => { setRenameFor(user.id); setRenameTo(user.name) }}>
                    Rename
                  </button>
                )}
                {user.role !== "owner" && renameFor !== user.id && (
                  <span className="feature-actions">
                    {pinFor === user.id ? (
                      <>
                        <input
                          className="feature-pin"
                          inputMode="numeric"
                          maxLength={4}
                          placeholder="4 digits"
                          value={pin}
                          onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 4))}
                        />
                        <button
                          className="btn tiny"
                          type="button"
                          disabled={busy || pin.length !== 4}
                          onClick={() =>
                            void run(async () => {
                              await features.updateUser(user.id, { pin })
                              setPinFor("")
                              setPin("")
                            }, "PIN saved.")
                          }
                        >
                          Save PIN
                        </button>
                      </>
                    ) : (
                      <button className="btn tiny" type="button" onClick={() => { setPinFor(user.id); setPin("") }}>
                        {user.hasPin ? "Change PIN" : "Set PIN"}
                      </button>
                    )}
                    <button
                      className="btn tiny"
                      type="button"
                      onClick={() => {
                        setAccessFor(accessFor === user.id ? "" : user.id)
                        setAccess({ ...user.permissions })
                      }}
                    >
                      Access
                    </button>
                    <button
                      className="btn tiny"
                      type="button"
                      disabled={busy}
                      onClick={() => void run(() => features.updateUser(user.id, { remove: true }), "Account removed.")}
                    >
                      Remove
                    </button>
                  </span>
                )}
                {accessFor === user.id && user.role !== "owner" && (
                  <div className="feature-permissions" style={{ gridColumn: "1 / -1" }}>
                    <strong>What {user.name} can open</strong>
                    <span className="hint">With no library ticked, the account sees none.</span>
                    {state.sharing.libraries.map((library) => (
                      <label className="feature-check" key={library.Id}>
                        <input
                          type="checkbox"
                          checked={access.libraries.includes(library.Id)}
                          onChange={(event) =>
                            setAccess((current) => ({
                              ...current,
                              libraries: event.target.checked
                                ? [...current.libraries, library.Id]
                                : current.libraries.filter((id) => id !== library.Id),
                            }))
                          }
                        />
                        {library.Name}
                      </label>
                    ))}
                    <label className="feature-check">
                      <input type="checkbox" checked={access.liveTv} onChange={(event) => setAccess((current) => ({ ...current, liveTv: event.target.checked }))} />
                      Live TV
                    </label>
                    <label className="feature-check">
                      <input type="checkbox" checked={access.downloads} onChange={(event) => setAccess((current) => ({ ...current, downloads: event.target.checked }))} />
                      Allow downloads
                    </label>
                    <label>
                      Content rating cap
                      <select value={access.maxRating} onChange={(event) => setAccess((current) => ({ ...current, maxRating: event.target.value }))}>
                        <option value="">No cap</option>
                        <option value="G">G / TV-Y</option>
                        <option value="PG">PG / TV-PG</option>
                        <option value="PG-13">PG-13 / TV-14</option>
                        <option value="R">R / TV-MA</option>
                      </select>
                    </label>
                    <span className="feature-actions">
                      <button
                        className="btn tiny"
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await features.updateUser(user.id, { permissions: access })
                            setAccessFor("")
                          }, "Access saved.")
                        }
                      >
                        Save access
                      </button>
                      <button className="btn tiny" type="button" onClick={() => setAccessFor("")}>Cancel</button>
                    </span>
                  </div>
                )}
              </div>
            ))}
          </div>
          <h3>Add a local profile</h3>
          <p className="hint">A profile for this household that needs no email address. It can have its own PIN for this device.</p>
          <div className="feature-form feature-grid">
            <label>
              Name
              <input value={localName} onChange={(event) => setLocalName(event.target.value)} placeholder="Living room" />
            </label>
            <label>
              Password
              <input type="password" value={localPassword} onChange={(event) => setLocalPassword(event.target.value)} />
            </label>
            <label>
              Optional 4-digit PIN
              <input inputMode="numeric" maxLength={4} value={localPin} onChange={(event) => setLocalPin(event.target.value.replace(/\D/g, "").slice(0, 4))} />
            </label>
            <div className="actions">
              <button
                className="btn"
                type="button"
                disabled={busy || !localName || localPassword.length < 4}
                onClick={() =>
                  void run(async () => {
                    await features.createLocalUser({
                      name: localName,
                      password: localPassword,
                      pin: localPin || undefined,
                      permissions: { libraries, liveTv, downloads, maxRating },
                    })
                    setLocalName("")
                    setLocalPassword("")
                    setLocalPin("")
                  }, "Local profile created.")
                }
              >
                Create local profile
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-section" aria-labelledby="invite-heading">
        <header className="settings-section-head">
          <h2 id="invite-heading">Invite a friend</h2>
          <p className="hint">
            The account is created on this server when the single-use link is accepted. Watch history, progress and
            favorites are kept per account.
          </p>
        </header>
        <div className="settings-block">
          <div className="feature-form">
            <label>
              Email address
              <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="friend@example.com" />
            </label>
            <div className="feature-permissions">
              <strong>Libraries</strong>
              {state.sharing.libraries.map((library) => (
                <label className="feature-check" key={library.Id}>
                  <input
                    type="checkbox"
                    checked={libraries.includes(library.Id)}
                    onChange={(event) =>
                      setLibraries((current) =>
                        event.target.checked ? [...current, library.Id] : current.filter((id) => id !== library.Id),
                      )
                    }
                  />
                  {library.Name}
                </label>
              ))}
              <label className="feature-check">
                <input type="checkbox" checked={liveTv} onChange={(event) => setLiveTv(event.target.checked)} />
                Live TV
              </label>
              <label className="feature-check">
                <input type="checkbox" checked={downloads} onChange={(event) => setDownloads(event.target.checked)} />
                Allow downloads
              </label>
            </div>
            <label>
              Content rating cap
              <select value={maxRating} onChange={(event) => setMaxRating(event.target.value)}>
                <option value="">No cap</option>
                <option value="G">G / TV-Y</option>
                <option value="PG">PG / TV-PG</option>
                <option value="PG-13">PG-13 / TV-14</option>
                <option value="R">R / TV-MA</option>
              </select>
            </label>
            <div className="actions">
              <button className="btn btn-primary" type="button" disabled={busy || !email} onClick={() => void invite()}>
                Create invitation
              </button>
            </div>
          </div>
          {inviteLink && (
            <div className="feature-invite-link">
              <input readOnly value={inviteLink} onFocus={(event) => event.target.select()} />
              <button className="btn tiny" type="button" onClick={() => void copy(inviteLink)}>
                Copy invite link
              </button>
            </div>
          )}
          {inviteMessage && <p className="hint">{inviteMessage}</p>}
          {error && <p className="hint settings-error">{error}</p>}
        </div>
      </section>

      <section className="settings-section" aria-labelledby="smtp-heading">
        <header className="settings-section-head">
          <h2 id="smtp-heading">Invitation email</h2>
          <p className="hint">Optional. Without SMTP, every invitation still has a copyable link.</p>
        </header>
        <div className="settings-block">
          <div className="feature-form feature-grid">
            <label>
              SMTP host
              <input value={smtpHost} onChange={(event) => setSmtpHost(event.target.value)} placeholder="smtp.example.com" />
            </label>
            <label>
              Port
              <input type="number" value={smtpPort} onChange={(event) => setSmtpPort(Number(event.target.value) || 587)} />
            </label>
            <label>
              Username
              <input value={smtpUser} onChange={(event) => setSmtpUser(event.target.value)} />
            </label>
            <label>
              Password
              <input type="password" value={smtpPass} onChange={(event) => setSmtpPass(event.target.value)} placeholder={state.sharing.smtp.configured ? "Leave blank to keep" : ""} />
            </label>
            <label>
              From address
              <input value={smtpFrom} onChange={(event) => setSmtpFrom(event.target.value)} placeholder="tuvo@example.com" />
            </label>
            <SettingsRow title="TLS" hint="Use implicit TLS on port 465, or STARTTLS on 587.">
              <Switch label="SMTP TLS" checked={smtpSecure} onChange={setSmtpSecure} />
            </SettingsRow>
          </div>
          <div className="actions">
            <button className="btn" type="button" disabled={busy} onClick={() => void saveSmtp()}>
              Save mail settings
            </button>
            {state.sharing.smtp.configured && <span className="hint">Mail is configured for {state.sharing.smtp.host}.</span>}
          </div>
        </div>
      </section>

      <section className="settings-section" aria-labelledby="ratings-nfo-heading">
        <header className="settings-section-head">
          <h2 id="ratings-nfo-heading">Personal ratings</h2>
          <p className="hint">
            Critic scores stay separate from personal scores. The server average is the mean of every account that has
            rated a title.
          </p>
        </header>
        <div className="settings-block">
          <SettingsRow
            title="Write the owner's rating to .nfo"
            hint="Optional. TUVO updates only <userrating>; the critic <rating> is never changed."
          >
            <Switch
              label="Write owner ratings to NFO"
              checked={syncRatings}
              onChange={(next) => {
                setSyncRatings(next)
                void run(() => features.saveRatingSync(next), next ? "Owner ratings will be written to .nfo files." : "NFO rating sync is off.")
              }}
            />
          </SettingsRow>
        </div>
      </section>

      <section className="settings-section" aria-labelledby="invites-heading">
        <header className="settings-section-head">
          <h2 id="invites-heading">Invitations</h2>
        </header>
        <div className="settings-block">
          {state.sharing.invites.length === 0 ? (
            <p className="hint">No invitations have been created.</p>
          ) : (
            <div className="feature-list">
              {[...state.sharing.invites].reverse().map((invite) => (
                <div className="feature-row" key={invite.token}>
                  <span>
                    <strong>{invite.email}</strong>
                    <span className="hint">
                      {invite.acceptedAt ? "Accepted" : Date.parse(invite.expiresAt) < Date.now() ? "Expired" : `Expires ${new Date(invite.expiresAt).toLocaleDateString()}`}
                    </span>
                  </span>
                  <span className="feature-actions">
                    {!invite.acceptedAt && (
                      <button className="btn tiny" type="button" onClick={() => void copy(invite.link)}>
                        Copy link
                      </button>
                    )}
                    <button
                      className="btn tiny"
                      type="button"
                      disabled={busy}
                      onClick={() => void run(() => features.revokeInvite(invite.token), "Invitation revoked.")}
                    >
                      Revoke
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </>
  )
}
