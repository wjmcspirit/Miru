import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { openTrailerInYouTube } from "../lib/links"
import { isBackKey, noteBackKeydown, ownBack } from "../lib/remote"
import { youtubeEmbed, youtubeId } from "../lib/trailer"
import { PlayIcon, TrailerIcon } from "./Icons"

interface CaptionPlayer {
  unloadModule: (module: string) => void
  setOption: (module: string, option: string, value: unknown) => void
  playVideo?: () => void
  seekTo?: (seconds: number, allowSeekAhead: boolean) => void
}

interface PlayerEvent {
  target: CaptionPlayer
  data?: number
}

interface YouTubeApi {
  Player: new (
    element: HTMLElement,
    options: {
      events?: {
        onReady?: (event: PlayerEvent) => void
        onStateChange?: (event: PlayerEvent) => void
        onError?: (event: PlayerEvent) => void
      }
    },
  ) => CaptionPlayer
}

declare global {
  interface Window {
    YT?: YouTubeApi
    onYouTubeIframeAPIReady?: () => void
  }
}

let youtubeApi: Promise<void> | null = null

/**
 * How long the embed may stay blank before the sheet stops waiting on it.
 *
 * A television WebView gives no other signal: the iframe paints black whether it is still
 * loading, was refused by the network, or was answered by a player that cannot start. The
 * spinner covers that wait; this is the point where waiting is no longer believable and the
 * sheet offers the other way in - the YouTube app.
 */
const LOAD_TIMEOUT_MS = 12_000

type Phase = "loading" | "ready" | "error"

/** What YouTube's player errors mean, in words the viewer can act on. */
function trailerProblem(code: number | undefined) {
  switch (code) {
    case 2:
      return "That trailer's address isn't valid."
    case 5:
      return "This television's web view couldn't play the trailer."
    case 100:
      return "That trailer is no longer on YouTube."
    case 101:
    case 150:
      return "The studio doesn't allow this trailer to play outside YouTube."
    default:
      return "The trailer couldn't play here."
  }
}

function loadYouTube() {
  if (window.YT?.Player) return Promise.resolve()
  if (!youtubeApi) {
    youtubeApi = new Promise((resolve, reject) => {
      const previous = window.onYouTubeIframeAPIReady
      window.onYouTubeIframeAPIReady = () => {
        previous?.()
        resolve()
      }
      const script = document.createElement("script")
      script.src = "https://www.youtube.com/iframe_api"
      script.onerror = () => {
        youtubeApi = null
        reject(new Error("YouTube did not load"))
      }
      document.head.appendChild(script)
    })
  }
  return youtubeApi
}

function silenceCaptions(player: CaptionPlayer) {
  try {
    player.setOption("captions", "track", {})
  } catch {
    // The captions module may already be gone.
  }
  try {
    player.unloadModule("captions")
  } catch {
    // The player can reject the module before it is ready.
  }
}

export function TrailerPopup({ url, title, image, onClose }: { url: string; title: string; image?: string; onClose: () => void }) {
  const embed = youtubeEmbed(url)
  const videoId = youtubeId(url)
  const frame = useRef<HTMLIFrameElement>(null)
  const player = useRef<CaptionPlayer | null>(null)
  const fallback = useRef<HTMLButtonElement>(null)
  const [phase, setPhase] = useState<Phase>(embed ? "loading" : "error")
  const [problem, setProblem] = useState(embed ? "" : "This title has no trailer Miru can play here.")
  const [live, setLive] = useState(false)
  // Every retry is a fresh iframe: a failed embed holds on to whatever it managed to load,
  // so reusing it would reload the page's state along with the video.
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    // Back has to close the sheet on both paths. Android delivers the remote's Back as the
    // native `backButton` event rather than as a keydown, so an overlay that only listened
    // for Escape could not be left with the remote at all - the sheet is registered as the
    // owner of the press here, and the keydown path tells the shared layer it answered it so
    // the native echo of the same press does not also leave the page.
    const release = ownBack(() => {
      onClose()
      return true
    })
    function onKey(event: KeyboardEvent) {
      if (isBackKey(event)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        noteBackKeydown()
        onClose()
        return
      }
      if (!event.key.startsWith("Arrow")) return
      // The sheet owns the arrow keys while it is open - the page behind it must not move -
      // but they walk the sheet's own controls, so Play and the fallback are one press away
      // from Close instead of being unreachable with the remote.
      event.preventDefault()
      event.stopImmediatePropagation()
      const controls = [...document.querySelectorAll<HTMLButtonElement>(".trailer-screen .btn")].filter((node) => !node.disabled)
      if (controls.length === 0) return
      const current = controls.indexOf(document.activeElement as HTMLButtonElement)
      const forward = event.key === "ArrowRight" || event.key === "ArrowDown"
      const next = current < 0 ? (forward ? 0 : controls.length - 1) : (current + (forward ? 1 : -1) + controls.length) % controls.length
      controls[next]?.focus()
    }
    window.addEventListener("keydown", onKey, true)
    return () => {
      release()
      window.removeEventListener("keydown", onKey, true)
    }
  }, [onClose])

  useEffect(() => {
    if (!embed) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (cancelled) return
      setProblem("The trailer didn't load. This television may not be able to play it here.")
      setPhase("error")
    }, LOAD_TIMEOUT_MS)
    const fail = (message: string) => {
      if (cancelled) return
      window.clearTimeout(timer)
      setProblem(message)
      setPhase("error")
    }
    void loadYouTube()
      .then(() => {
        if (cancelled || !window.YT?.Player || !frame.current) return
        player.current = new window.YT.Player(frame.current, {
          events: {
            onReady: (event) => {
              if (cancelled) return
              // The player API being ready is not the picture being on screen: a television can
              // sit on a black frame for seconds after this event, and taking the spinner down
              // here is what leaves the sheet black with nothing but Close on it. The spinner
              // stays until a state arrives that means there is something to see, and the
              // timeout stays armed in case none ever does.
              silenceCaptions(event.target)
            },
            onStateChange: (event) => {
              if (cancelled) return
              silenceCaptions(event.target)
              if (event.data === 1 || event.data === 3) {
                window.clearTimeout(timer)
                setPhase("ready")
                setLive(true)
              }
              // Paused, cued or unstarted: the player is showing the video's poster and its own
              // controls, which is a picture. A blocked autoplay must not read as a failure.
              if (event.data === 2 || event.data === 5) {
                window.clearTimeout(timer)
                setPhase("ready")
              }
              if (event.data === 0) setLive(false)
            },
            onError: (event) => fail(trailerProblem(event.data)),
          },
        })
      })
      .catch(() => fail("YouTube couldn't be reached from this television."))
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      // The player is not destroyed here on purpose: destroy() removes the iframe React owns,
      // and React then has no node left to unmount. The iframe goes with the sheet instead.
      player.current = null
    }
  }, [embed, attempt])

  // A failure replaces the picture, so the remote moves to the action that answers it.
  useEffect(() => {
    if (phase !== "error") return
    fallback.current?.focus()
  }, [phase, problem])

  function retry() {
    setPhase("loading")
    setProblem("")
    setLive(false)
    setAttempt((value) => value + 1)
  }

  function play() {
    const instance = player.current
    if (!instance?.playVideo) {
      retry()
      return
    }
    try {
      instance.seekTo?.(0, true)
      instance.playVideo()
      setLive(true)
    } catch {
      retry()
    }
  }

  async function watchOnYouTube() {
    try {
      await openTrailerInYouTube(videoId || "")
    } catch {
      setProblem("YouTube couldn't be opened on this television.")
    }
  }

  return createPortal(
    <div className="trailer-pop trailer-screen" role="dialog" aria-modal="true" aria-label={`${title} trailer`}>
      <div className="trailer-backdrop" onClick={onClose} />
      <div className="trailer-sheet">
        <div className="trailer-bar">
          <p>{embed ? `${title} trailer` : "Trailer"}</p>
          <div className="trailer-actions">
            {embed && phase !== "error" ? (
              <button
                className="btn tiny"
                type="button"
                onClick={play}
                disabled={phase === "loading"}
                aria-busy={phase === "loading"}
              >
                {phase === "loading" ? "Loading…" : live ? "Replay" : "Play"}
              </button>
            ) : null}
            <button className="btn tiny" type="button" onClick={onClose} autoFocus={Boolean(embed)}>
              Close
            </button>
          </div>
        </div>
        {embed ? (
          <div className="trailer-view">
            <iframe
              key={attempt}
              ref={frame}
              className="trailer-frame"
              src={embed}
              title={`${title} trailer`}
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
              allowFullScreen
            />
            {phase === "loading" ? (
              <div className="trailer-loading" role="status">
                <span className="trailer-spinner" aria-hidden="true" />
                <p>Loading trailer…</p>
              </div>
            ) : null}
            {phase === "error" ? (
              <div className="trailer-problem" role="alert">
                <div className="trailer-problem-panel">
                  <span className="trailer-problem-icon">
                    <TrailerIcon size={26} />
                  </span>
                  <p className="trailer-problem-kicker">Trailer</p>
                  <h2>{title}</h2>
                  <p className="trailer-problem-copy">{problem}</p>
                  <div className="trailer-problem-actions">
                    <button ref={fallback} className="btn btn-primary" type="button" onClick={watchOnYouTube}>
                      <PlayIcon size={16} />
                      Open in YouTube
                    </button>
                    <button className="btn" type="button" onClick={retry}>
                      Try again
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="trailer-empty">
            {image ? (
              <div
                className="trailer-empty-art"
                style={{ backgroundImage: `url("${image.replace(/"/g, "%22")}")` }}
                aria-hidden="true"
              />
            ) : null}
            <div className="trailer-empty-scrim" aria-hidden="true" />
            <div className="trailer-empty-panel">
              <span className="trailer-empty-icon">
                <TrailerIcon size={24} />
              </span>
              <p className="trailer-empty-kicker">Trailer</p>
              <h2>{title}</h2>
              <p className="trailer-empty-copy">{problem}</p>
              <p className="trailer-empty-hint">Search YouTube for the official trailer.</p>
              <a className="btn trailer-empty-action" href={url} target="_blank" rel="noreferrer" autoFocus>
                Search YouTube
                <span aria-hidden="true">↗</span>
              </a>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
