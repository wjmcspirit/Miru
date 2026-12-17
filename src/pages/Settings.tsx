import { Capacitor } from "@capacitor/core"
import { useEffect, useRef, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { LayoutSettings } from "../components/HomeEditor"
import { FeatureSettings } from "../components/FeatureSettings"
import { ChevronIcon } from "../components/Icons"
import { Choice, Pick, SettingsRow, Stepper, Switch, type Option } from "../components/SettingsControls"
import { useRandomStageArt } from "../components/useRandomStageArt"
import * as api from "../lib/api"
import { brandServerName } from "../lib/brand"
import { isPhoneScreen } from "../lib/device"
import { CARD_SIZES, CARD_STYLES, isLiveTvLibrary, mergeHomeRows } from "../lib/homeLayout"
import { noteBackKeydown, ownBack, placeFocus } from "../lib/remote"
import { nativePlayer } from "../lib/nativePlayer"
import { QUALITY_CHOICES } from "../lib/quality"
import { clearStartupProblem, startupDiagnostics } from "../lib/startup"
import type { Preferences, SegmentType, SkipMode } from "../lib/types"
import { APP_VERSION, installRelease, latestRelease, type AppUpdate } from "../lib/version"
import { usePrefs, useSession } from "../session"

/**
 * Settings is a landing page of categories, each opening its own section.
 *
 * The remote's model is the same at every level: Up/Down moves between rows, Left/Right walks
 * the controls in a row, Right also changes a switch or picker in place, Left at the row's edge
 * opens the navigation, OK changes the focused control, and Back goes up one level - a section
 * returns to the category it was opened from, with focus back on it.
 */

const SEGMENTS: { id: SegmentType; label: string }[] = [
  { id: "Intro", label: "Intros" },
  { id: "Outro", label: "Credits" },
  { id: "Recap", label: "Recaps" },
  { id: "Preview", label: "Previews" },
  { id: "Commercial", label: "Commercials" },
]

const SKIP_OPTIONS: Option<SkipMode>[] = [
  { value: "ask", label: "Ask to skip" },
  { value: "auto", label: "Skip automatically" },
  { value: "off", label: "Play through" },
]

const SCREENSAVERS: Option<number>[] = [
  { value: 0, label: "Off" },
  { value: 2, label: "After 2 minutes" },
  { value: 5, label: "After 5 minutes" },
  { value: 10, label: "After 10 minutes" },
  { value: 20, label: "After 20 minutes" },
]

const TRANSCODE_CODECS: Option<Preferences["transcodeCodec"]>[] = [
  { value: "auto", label: "Auto" },
  { value: "hevc", label: "H.265 (HEVC)" },
  { value: "h264", label: "H.264 (AVC)" },
]

const RATINGS: Option<Preferences["ratings"]>[] = [
  { value: "both", label: "Community and critics" },
  { value: "community", label: "Community score" },
  { value: "critic", label: "Critic score" },
  { value: "none", label: "No scores" },
]

const SCREENSAVER_SPEEDS: Option<number>[] = [
  { value: 5, label: "Every 5 seconds" },
  { value: 8, label: "Every 8 seconds" },
  { value: 15, label: "Every 15 seconds" },
  { value: 30, label: "Every 30 seconds" },
  { value: 60, label: "Every minute" },
]

const SUBTITLE_SIZES: Option<Preferences["subtitleSize"]>[] = [
  { value: "small", label: "Small" },
  { value: "medium", label: "Medium" },
  { value: "large", label: "Large" },
]

const SUBTITLE_POSITIONS: Option<number>[] = [
  { value: 4, label: "Close to the picture" },
  { value: 8, label: "Normal" },
  { value: 16, label: "Higher" },
  { value: 24, label: "Clear of the controls" },
]

type SectionId = "customize" | "appearance" | "playback" | "server" | "metadata" | "live" | "remote" | "sharing" | "about"

/**
 * Four categories, not six. The pages are unchanged and every route still opens its own page;
 * what changed is the landing, which groups them by the question the viewer is asking - how Home
 * looks, how playback behaves, how the app looks and sounds, and what this installation is.
 */
type SectionGroup = "home" | "playback" | "appearance" | "system"

const GROUPS: { id: SectionGroup; name: string }[] = [
  { id: "home", name: "Home & Layout" },
  { id: "playback", name: "Playback" },
  { id: "appearance", name: "Screen & sound" },
  { id: "system", name: "System" },
]

const SECTIONS: { id: SectionId; name: string; hint: string; group: SectionGroup }[] = [
  { id: "customize", name: "Home & layout", hint: "Home's featured title and rows, the poster size every screen draws with, and the navigation menu.", group: "home" },
  { id: "playback", name: "Playback & transcoding", hint: "What plays next, how the remote skips, subtitles, picture quality and the codec a conversion uses.", group: "playback" },
  { id: "appearance", name: "Screen & sound", hint: "Titles under posters, logo artwork on heroes and title pages, scores, the clock, the screensaver and theme music.", group: "appearance" },
  { id: "server", name: "This device and your server", hint: "The server this device is connected to, and the profiles on it.", group: "system" },
  { id: "live", name: "Live TV & DVR", hint: "HDHomeRun tuners, M3U and XMLTV sources, the channel mapper and scheduled recordings.", group: "system" },
  { id: "remote", name: "Remote Access", hint: "Reach this server away from home over Tailscale, or through your own HTTPS domain.", group: "system" },
  { id: "sharing", name: "Users & Sharing", hint: "Invite friends by email, set library permissions and keep every watch history separate.", group: "system" },
  { id: "metadata", name: "Titles and artwork", hint: "Match a title to its real name, and choose its poster or backdrop.", group: "system" },
  { id: "about", name: "About", hint: "Version, updates and diagnostics.", group: "system" },
]

/** The phone has no screensaver page, so its card must not promise one. Every other device keeps
 *  the full description. */
function sectionHint(section: (typeof SECTIONS)[number]) {
  if (section.id === "appearance" && isPhoneScreen()) {
    return "Titles under posters, logo artwork on heroes and title pages, scores, the clock and theme music."
  }
  return section.hint
}

export function SettingsPage() {
  useRandomStageArt()
  const { section } = useParams<{ section?: string }>()
  const navigate = useNavigate()
  const { serverUrl, serverName, serverVersion, userName, libraries, logout, disconnect } = useSession()
  const { prefs, setPrefs } = usePrefs()
  const [message, setMessage] = useState("")
  const [available, setAvailable] = useState<AppUpdate | null>(null)
  const [updateStatus, setUpdateStatus] = useState("")
  const [checking, setChecking] = useState(false)
  const [updating, setUpdating] = useState("")
  // A press that has started an update check or an install, kept in a ref: the button is guarded
  // rather than disabled while it works, so the remote does not lose the focus it is holding.
  const updatePress = useRef(false)
  const [problem, setProblem] = useState("")
  const [webView, setWebView] = useState("")
  const [exit, setExit] = useState("")
  const active = SECTIONS.find((entry) => entry.id === section) || null
  // The update button's busy state: a check in flight, or an install under way. It is drawn with
  // `aria-disabled` so the button stays in the focus order while it is busy - a disabled control
  // drops the remote's focus to the page body - and the press itself is guarded.
  const updateBusy = Boolean(updating) || checking

  async function checkForUpdates() {
    if (updatePress.current) return
    updatePress.current = true
    setChecking(true)
    setUpdateStatus("Checking for updates…")
    setAvailable(null)
    try {
      const update = await latestRelease()
      if (!update) {
        setAvailable(null)
        setUpdateStatus("TUVO is up to date.")
      } else {
        setAvailable(update)
        setUpdateStatus(`Version ${update.version} is ready.`)
      }
    } catch (caught) {
      setUpdateStatus(caught instanceof Error ? caught.message : "Could not check for updates.")
    } finally {
      setChecking(false)
      updatePress.current = false
    }
  }

  useEffect(() => {
    if (Capacitor.isNativePlatform()) void checkForUpdates()
  }, [])

  useEffect(() => {
    let cancel = false
    // The installed WebView, and why the last launch failed if it did: both are what a
    // report needs, and neither can be read from the television's own settings.
    void startupDiagnostics().then((result) => {
      if (cancel) return
      setProblem(result.reason)
      setWebView(result.webView)
      setExit(result.exit)
    })
    return () => {
      cancel = true
    }
  }, [])

  // A section opens on its first control. Landing focus on a page puts it on the first
  // focusable thing, which here is the section's own Back chip; the remote should arrive
  // where the work is, with the chip one press up.
  useEffect(() => {
    if (!active) return
    const node = document.querySelector<HTMLElement>(
      ".settings-section button:not([disabled]), .settings-section input:not([disabled]), .settings-section select:not([disabled])",
    )
    if (!node) return
    const focused = document.activeElement
    const unclaimed = !(focused instanceof HTMLElement) || focused === document.body || Boolean(focused.closest(".settings-back"))
    if (unclaimed) placeFocus(node)
  }, [active])

  /**
   * A section's Back goes to the Settings list, not to whatever history happens to hold.
   *
   * `navigate(-1)` was right only when the viewer had just come from the list. A section opened
   * from a deep link, or after a reload, has no such entry, and Back left Settings entirely. The
   * press is registered in the shared overlay layer so the native Back path is claimed too.
   */
  function backToSettings() {
    navigate("/settings", { replace: true })
  }

  useEffect(() => {
    if (!active) return
    return ownBack(() => {
      // Told to the shared layer so the native echo of a keydown Back cannot act on the landing
      // page this press has just opened - one press must not leave Settings entirely.
      noteBackKeydown()
      backToSettings()
      return true
    })
    // backToSettings is a declaration of this render; the section is what changes the answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, navigate])

  async function testConnection() {
    setMessage("")
    try {
      const info = await api.publicInfo()
      setMessage(`Connected to ${brandServerName(info.ServerName)}${info.Version ? ` ${info.Version}` : ""}.`)
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "The server did not respond.")
    }
  }

  /** The one line under a category that tells the viewer what is set now. */
  function summarize(id: SectionId) {
    if (id === "customize") {
      const shape = CARD_STYLES.find((style) => style.id === prefs.libraryStyle)?.label || "Poster"
      const size = CARD_SIZES.find((entry) => entry.id === prefs.posterSize)?.label || "Medium"
      const rows = mergeHomeRows(
        prefs.homeRows,
        libraries.map((library) => library.Id),
        libraries.find(isLiveTvLibrary)?.Id,
      )
      const shown = rows.filter((row) => row.visible).length
      return `${prefs.homeStyle === "compact" ? "Compact" : "Cinema"} · ${shape} · ${size} · ${shown} of ${rows.length} rows`
    }
    if (id === "appearance") {
      // A phone has no screensaver rows to summarize; its card names only the settings it has.
      const screensaver = isPhoneScreen()
        ? ""
        : ` · ${prefs.screensaverMinutes === 0 ? "No screensaver" : `${prefs.screensaverMinutes} min screensaver`}`
      // Short enough to stay on one line beside the hint: the card is a summary, and the page it
      // opens spells each of these out.
      return `${prefs.showClock ? "Clock on" : "Clock off"} · ${prefs.themeMusic ? "Music on" : "Music off"}${screensaver}`
    }
    if (id === "playback") {
      return `${prefs.maxBitrate / 1_000_000} Mbps`
    }
    if (id === "server") {
      return `${userName ? `Signed in as ${userName}` : serverName || "TUVO SERVER"}${prefs.signInAutomatically ? "" : " · Asks at launch"}`
    }
    if (id === "metadata") {
      return "Matches, artwork and edits"
    }
    if (id === "live") {
      return "Tuners, playlists and DVR"
    }
    if (id === "remote") {
      return "Tailscale or direct HTTPS"
    }
    if (id === "sharing") {
      return "Invites and local accounts"
    }
    return `Version ${APP_VERSION}${available ? ` · ${available.version} ready` : ""}`
  }

  if (!active) {
    return (
      <div className="settings">
        <header className="settings-head">
          <h1>Settings</h1>
          <p className="hint">How TUVO looks and plays on this device.</p>
        </header>
        <nav className="settings-menu" aria-label="Settings categories">
          {GROUPS.map((group) => (
            <section className="settings-group" key={group.id} aria-labelledby={`group-${group.id}`}>
              <h2 className="settings-group-name" id={`group-${group.id}`}>
                {group.name}
              </h2>
              <div className="settings-cards">
                {SECTIONS.filter((entry) => entry.group === group.id).map((entry) => (
                  <Link
                    key={entry.id}
                    to={entry.id === "metadata" ? "/manage" : `/settings/${entry.id}`}
                    className="settings-card"
                  >
                    <span className="settings-card-copy">
                      <span className="settings-card-name">{entry.name}</span>
                      <span className="hint">{sectionHint(entry)}</span>
                    </span>
                    <span className="settings-card-value">{summarize(entry.id)}</span>
                    <ChevronIcon direction="right" size={20} />
                  </Link>
                ))}
              </div>
            </section>
          ))}
        </nav>
      </div>
    )
  }

  return (
    <div className="settings">
      <header className="settings-head">
        <button className="settings-back" type="button" onClick={backToSettings}>
          <ChevronIcon direction="left" size={18} />
          Settings
        </button>
        <h1>{active.name}</h1>
        <p className="hint">{sectionHint(active)}</p>
      </header>
      {active.id === "metadata" && (
        <section className="settings-section" aria-labelledby="metadata-heading">
          <header className="settings-section-head">
            <h2 id="metadata-heading">Metadata and artwork</h2>
          </header>
          <p className="hint">
            Which title each film and show is, what each one says about itself, and the posters and backdrops it is
            drawn with. Changes are kept through rescans and never replace your own choices.
          </p>
          <div className="actions">
            <button className="btn btn-primary" type="button" onClick={() => navigate("/manage")}>
              Open metadata management
            </button>
          </div>
        </section>
      )}
      {active.id === "customize" && <CustomizeSection />}
      {active.id === "appearance" && <AppearanceSection />}
      {active.id === "playback" && <PlaybackSection />}
      {active.id === "live" && <FeatureSettings kind="live" />}
      {active.id === "remote" && <FeatureSettings kind="remote" />}
      {active.id === "sharing" && <FeatureSettings kind="sharing" />}
      {active.id === "server" && (
        <section className="settings-section" aria-labelledby="server-heading">
          <header className="settings-section-head">
            <h2 id="server-heading">This device and your server</h2>
            <p className="hint">
              TUVO is two parts. The server reads the video files on your computer; this app, on the
              this app, shows them. Everything on this page belongs to this device. Nothing here deletes a file
              or changes the server's library.
            </p>
          </header>
          <div className="settings-block">
            <h3>Connected to</h3>
            <p className="settings-connection">
              <strong>{serverName || "TUVO SERVER"}</strong>
              {serverVersion ? <span className="hint"> {serverVersion}</span> : null}
              <br />
              <span className="mono">{serverUrl}</span>
            </p>
            <p className="hint">Signed in as {userName}. This is the profile whose watch history and favorites you are seeing.</p>
            <div className="actions">
              <button className="btn" type="button" onClick={() => void testConnection()}>
                Test connection
              </button>
            </div>
            {message && <p className="hint">{message}</p>}
          </div>
          <div className="settings-block">
            <h3>Profiles</h3>
            <p className="hint">Who is signed in on this device, and whether TUVO asks at launch.</p>
            <SettingsRow
              title="Sign in automatically"
              hint="Open the last profile without asking. Turn it off to see the profile picker each time TUVO starts."
            >
              <Switch
                label="Sign in automatically"
                checked={prefs.signInAutomatically}
                onChange={(signInAutomatically) => setPrefs({ signInAutomatically })}
              />
            </SettingsRow>
            <SettingsRow title="Switch profile" hint="Choose another profile on this same server.">
              <button className="btn" type="button" onClick={() => navigate("/profiles")}>
                Switch profile
              </button>
            </SettingsRow>
          </div>
          <div className="settings-block">
            <h3>Leaving this server</h3>
            <p className="hint">Both of these keep the server and its library exactly as they are.</p>
            <SettingsRow
              title="Sign out"
              hint="Return to the profile picker. The server's address is kept, so signing back in takes one press."
            >
              <button className="btn" type="button" onClick={logout}>
                Sign out
              </button>
            </SettingsRow>
            <SettingsRow
              title="Forget server"
              hint="Remove this server's address from this device. You will type it in again to reconnect; no file or setting on the server is touched."
            >
              <button className="btn" type="button" onClick={disconnect}>
                Forget server
              </button>
            </SettingsRow>
          </div>
        </section>
      )}
      {active.id === "about" && (
        <section className="settings-section" aria-label="About">
          <img className="about-lockup" src="/tuvo-lockup.png" alt="TUVO" />
          <p>Version {APP_VERSION}</p>
          <p className="eyebrow">Beta</p>
          <p className="about-lead">
            Your movies, shows and live TV, in one place. TUVO runs on your own computer and streams your library to your
            browser, phone and Google TV. Your files stay with you, with no subscription.
          </p>
          <ul className="about-points">
            <li>Browse by collection and genre, and keep favorites</li>
            <li>Live TV with a guide</li>
            <li>Skip intros and credits</li>
            <li>A profile for each person, with control over what they can watch</li>
            <li>Pick up where you left off on any device</li>
          </ul>
          <h3 className="about-subhead">Credits</h3>
          <div className="about-credit-cards">
            <div className="about-credit-card">
              <a href="https://www.themoviedb.org" target="_blank" rel="noopener noreferrer" aria-label="TMDB">
                <img className="about-credit-logo" src="/brand/credits/tmdb.svg" alt="TMDB" />
              </a>
              <p className="hint">
                This product uses the TMDB API but is not endorsed or certified by TMDB. Movie and show
                information and pictures come from{" "}
                <a href="https://www.themoviedb.org" target="_blank" rel="noopener noreferrer">themoviedb.org</a>.
              </p>
            </div>
            <div className="about-credit-card">
              <a href="https://fanart.tv" target="_blank" rel="noopener noreferrer" aria-label="fanart.tv">
                <img className="about-credit-logo" src="/brand/credits/fanart.png" alt="fanart.tv" />
              </a>
              <p className="hint">
                Some logos and artwork come from{" "}
                <a href="https://fanart.tv" target="_blank" rel="noopener noreferrer">fanart.tv</a>.
              </p>
            </div>
          </div>
          {Capacitor.isNativePlatform() && (
            <>
              <div className="actions">
                <button
                  className="btn btn-primary"
                  type="button"
                  aria-disabled={updateBusy}
                  onClick={() => {
                    if (updatePress.current || updateBusy) return
                    if (available) {
                      updatePress.current = true
                      setUpdating("Downloading…")
                      void installRelease(available, (progress) =>
                        setUpdating(progress.percent > 0 ? `Downloading ${progress.percent}%` : "Downloading…"),
                      )
                        .then(() => {
                          setUpdating("")
                          setUpdateStatus("Checksum verified. Android's installer will ask you to confirm.")
                        })
                        .catch((caught) => {
                          setUpdating("")
                          setUpdateStatus(caught instanceof Error ? caught.message : "The update could not be installed.")
                        })
                        .finally(() => {
                          updatePress.current = false
                        })
                    } else {
                      void checkForUpdates()
                    }
                  }}
                >
                  {updating || (available ? `Update to ${available.version}` : "Check for updates")}
                </button>
              </div>
              {available && (
                <div className="settings-block">
                  <p className="hint">
                    Released {new Date(available.releaseDate).toLocaleDateString()} · {(available.size / (1024 * 1024)).toFixed(1)} MB
                  </p>
                  {available.releaseNotes && <p className="hint">{available.releaseNotes}</p>}
                </div>
              )}
              {updateStatus && <p className="hint" role="status">{updateStatus}</p>}
            </>
          )}
          {webView && (
            <p className="hint">
              Web view: <span className="mono">{webView}</span>
            </p>
          )}
          {exit && (
            <div className="settings-block">
              <h3>Last run</h3>
              <p className="hint mono">{exit}</p>
            </div>
          )}
          {problem && (
            <div className="settings-block">
              <h3>Last launch</h3>
              <p className="hint">{problem}</p>
              <div className="actions">
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    void clearStartupProblem()
                    setProblem("")
                  }}
                >
                  Clear
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  )
}


/** A step value the viewer can read: the row's own unit, not just a number. */
function seconds(value: number) {
  return `${value} s`
}

/**
 * How Tuvo is arranged, in three sections on one page: what Home shows, the size and shape every
 * screen draws with, and what the top bar holds. The sections are tabs rather than one column, so
 * a viewer asks for one of them rather than scrolling past two others.
 */
function CustomizeSection() {
  return <LayoutSettings />
}

/** What is on screen and what is heard while browsing. */
function AppearanceSection() {
  const { prefs, setPrefs } = usePrefs()
  const phone = isPhoneScreen()
  return (
    <>
      <section className="settings-section" aria-labelledby="artwork-heading">
        <header className="settings-section-head">
          <h2 id="artwork-heading">Artwork</h2>
          <p className="hint">What artwork is drawn with a title.</p>
        </header>
        <SettingsRow
          title="Titles under posters"
          hint="Show each title's name and facts under its poster - in Home's rows, a library's grid, Favorites, seasons and Search."
        >
          <Switch label="Titles under posters" checked={prefs.showTitles} onChange={(showTitles) => setPrefs({ showTitles })} />
        </SettingsRow>
        <SettingsRow
          title="Logo artwork in heroes and title pages"
          hint="Where the server has a title's logo, draw the logo instead of its name in type - on a title's page, in the featured title, and on a season's banner. Poster rows always use the name in type."
        >
          <Switch label="Logo artwork in heroes and title pages" checked={prefs.preferLogos} onChange={(preferLogos) => setPrefs({ preferLogos })} />
        </SettingsRow>
        <SettingsRow title="Scores" hint="Which ratings are printed on a title: the community's, the critics', both, or none.">
          <Pick label="Scores" value={prefs.ratings} options={RATINGS} onChange={(ratings) => setPrefs({ ratings })} />
        </SettingsRow>
      </section>

      <section className="settings-section" aria-labelledby="screen-heading">
        <header className="settings-section-head">
          <h2 id="screen-heading">On screen</h2>
          <p className="hint">What TUVO shows while you browse.</p>
        </header>
        <SettingsRow title="Clock" hint="Show the time on the screensaver.">
          <Switch label="Clock" checked={prefs.showClock} onChange={(showClock) => setPrefs({ showClock })} />
        </SettingsRow>
        {!phone && (
          <>
            <SettingsRow title="Screensaver" hint="After this long without a remote press, artwork fills the screen until you press again.">
              <Pick
                label="Screensaver"
                value={prefs.screensaverMinutes}
                options={SCREENSAVERS}
                onChange={(screensaverMinutes) => setPrefs({ screensaverMinutes })}
              />
            </SettingsRow>
            <SettingsRow title="Screensaver speed" hint="How quickly the pictures change.">
              <Pick
                label="Screensaver speed"
                value={prefs.screensaverSeconds}
                options={SCREENSAVER_SPEEDS}
                onChange={(screensaverSeconds) => setPrefs({ screensaverSeconds })}
              />
            </SettingsRow>
            <SettingsRow title="Preview screensaver" hint="Start it now, to see how it looks.">
              <button className="btn" type="button" onClick={() => window.dispatchEvent(new Event("tuvo-screensaver"))}>
                Preview
              </button>
            </SettingsRow>
          </>
        )}
      </section>

      <section className="settings-section" aria-labelledby="sound-heading">
        <header className="settings-section-head">
          <h2 id="sound-heading">Sound</h2>
        </header>
        <SettingsRow title="Theme music" hint="Play a show's or film's theme while its page is open. Off means TUVO browses silently.">
          <Switch label="Theme music" checked={prefs.themeMusic} onChange={(themeMusic) => setPrefs({ themeMusic })} />
        </SettingsRow>
      </section>
    </>
  )
}


/** Player controls for skipping, subtitles and picture quality. */
function PlaybackSection() {
  const { prefs, setPrefs } = usePrefs()
  const [passthrough, setPassthrough] = useState<boolean | null>(null)
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    void nativePlayer.getPassthrough().then((result) => setPassthrough(result.enabled)).catch(() => setPassthrough(null))
  }, [])
  return (
    <>
      <section className="settings-section" aria-labelledby="playback-heading">
        <header className="settings-section-head">
          <h2 id="playback-heading">Playback & transcoding</h2>
        </header>
        <SettingsRow title="Cinema mode" hint="Play the title's trailer before the film or episode starts, when the server has one.">
          <Switch label="Cinema mode" checked={prefs.cinemaMode} onChange={(cinemaMode) => setPrefs({ cinemaMode })} />
        </SettingsRow>
        <SettingsRow
          title="Autoplay next episode"
          hint="Play the next episode automatically, with no prompt. With Credits set to Skip automatically, it starts at the first credit. With Ask to skip or Play through, it starts when the credits end."
        >
          <Switch
            label="Autoplay next episode"
            checked={prefs.autoplayNext}
            onChange={(autoplayNext) => setPrefs({ autoplayNext })}
          />
        </SettingsRow>
        {passthrough !== null && (
          <SettingsRow
            title="Dolby sound to soundbar"
            hint="On sends Dolby Digital straight to your soundbar or receiver. Off lets this device decode it as stereo, which avoids a freeze after skipping on some TVs. Applies from the next video."
          >
            <Switch
              label="Dolby sound to soundbar"
              checked={passthrough}
              onChange={(enabled) => {
                setPassthrough(enabled)
                void nativePlayer.setPassthrough({ enabled })
              }}
            />
          </SettingsRow>
        )}
      </section>

      <section className="settings-section" aria-labelledby="controls-heading">
        <header className="settings-section-head">
          <h2 id="controls-heading">Controls</h2>
          <p className="hint">How the remote behaves while something is playing.</p>
        </header>
        <SettingsRow title="Pause with one click" hint="One press of OK pauses straight away, instead of opening the controls first.">
          <Switch label="Pause with one click" checked={prefs.pauseWithOneClick} onChange={(pauseWithOneClick) => setPrefs({ pauseWithOneClick })} />
        </SettingsRow>
      </section>

      <section className="settings-section" aria-labelledby="skipping-heading">
        <header className="settings-section-head">
          <h2 id="skipping-heading">Skipping</h2>
          <p className="hint">Where the remote's skip buttons land, and which segments are skipped.</p>
        </header>
        <SettingsRow title="Resume rewind" hint="Replay this much of a title when you carry on from where you stopped.">
          <Stepper label="Resume rewind" value={prefs.resumeRewind} min={0} max={30} format={seconds} onChange={(resumeRewind) => setPrefs({ resumeRewind })} />
        </SettingsRow>
        <SettingsRow title="Skip back" hint="How far the rewind button jumps in the player.">
          <Stepper label="Skip back" value={prefs.skipBack} min={5} max={60} format={seconds} onChange={(skipBack) => setPrefs({ skipBack })} />
        </SettingsRow>
        <SettingsRow title="Skip forward" hint="How far the fast-forward button jumps in the player.">
          <Stepper label="Skip forward" value={prefs.skipForward} min={5} max={90} format={seconds} onChange={(skipForward) => setPrefs({ skipForward })} />
        </SettingsRow>
        <div className="settings-block">
          <h3>Skip intros and credits</h3>
          <p className="hint">TUVO's server answers from a file's own chapters, or from an intro and credits range you set for a show in the server settings. A Jellyfin server supplies its own.</p>
          <p className="hint">
            When a file has none of those, TUVO's server works it out by itself by comparing the episodes of a season and looking for the closing credits. That scan only runs while the server is idle, meaning nobody has used the app for a couple of minutes and nothing is streaming, and it stops the moment you do. Skip buttons for new shows can take a while to appear, and they will not slow down browsing, Live TV or playback.
          </p>
          {SEGMENTS.map((segment) => (
            <SettingsRow key={segment.id} title={segment.label}>
              <Pick
                label={segment.label}
                value={prefs.skip[segment.id]}
                options={SKIP_OPTIONS}
                onChange={(mode) => setPrefs({ skip: { ...prefs.skip, [segment.id]: mode } })}
              />
            </SettingsRow>
          ))}
        </div>
      </section>

      <section className="settings-section" aria-labelledby="subtitles-heading">
        <header className="settings-section-head">
          <h2 id="subtitles-heading">Subtitles</h2>
        </header>
        <SettingsRow title="Subtitle size" hint="The size subtitles are drawn at over the picture.">
          <Choice label="Subtitle size" value={prefs.subtitleSize} options={SUBTITLE_SIZES} onChange={(subtitleSize) => setPrefs({ subtitleSize })} />
        </SettingsRow>
        <SettingsRow title="Subtitle position" hint="How high the subtitles sit, so they clear the player's controls.">
          <Pick label="Subtitle position" value={prefs.subtitleRaise} options={SUBTITLE_POSITIONS} onChange={(subtitleRaise) => setPrefs({ subtitleRaise })} />
        </SettingsRow>
      </section>

      <section className="settings-section" aria-labelledby="quality-heading">
        <header className="settings-section-head">
          <h2 id="quality-heading">Quality & transcoding</h2>
        </header>
        <SettingsRow
          title="Transcode quality"
          hint="The ceiling used when the server has to convert a file to play it here. Auto sends a compatible file directly, at its own quality; a lower value caps the conversion."
        >
          <Pick label="Transcode quality" value={prefs.maxBitrate} options={QUALITY_CHOICES} onChange={(maxBitrate) => setPrefs({ maxBitrate })} />
        </SettingsRow>
        <SettingsRow
          title="Preferred Transcode Codec"
          hint="The video codec a conversion uses. Auto keeps direct play untouched and uses H.265 only when this device can decode it. H.264 is the most compatible choice."
        >
          <Pick
            label="Preferred Transcode Codec"
            value={prefs.transcodeCodec}
            options={TRANSCODE_CODECS}
            onChange={(transcodeCodec) => setPrefs({ transcodeCodec })}
          />
        </SettingsRow>
        <SettingsRow
          title="Use H.265 for Remote / Bandwidth Saving"
          hint="Let Auto send H.265 on a remote or cellular connection, where its smaller stream saves data. Direct play on the local network is never changed."
        >
          <Switch
            label="Use H.265 for Remote / Bandwidth Saving"
            checked={prefs.remoteHevc}
            onChange={(remoteHevc) => setPrefs({ remoteHevc })}
          />
        </SettingsRow>
      </section>
    </>
  )
}

