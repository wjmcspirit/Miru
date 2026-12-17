import { Capacitor } from "@capacitor/core"
import Hls from "hls.js"
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react"
import { useNavigate, useParams, useSearchParams } from "react-router-dom"
import { Loading } from "../components/Status"
import { AudioIcon, CaptionsIcon, ChaptersIcon, ChevronIcon, ForwardIcon, FullscreenIcon, NextEpisodeIcon, PauseIcon, PlayIcon, PreviousEpisodeIcon, RewindIcon, SettingsIcon, VolumeIcon } from "../components/Icons"
import * as api from "../lib/api"
import type { PlaybackPlan } from "../lib/api"
import { creditsHandoff, endChoice, episodeTransitionLabel, leavesSeries, nextEpisode, previousEpisode } from "../lib/autoplay"
import { episodeCode, formatClock, secondsToTicks, ticksToSeconds } from "../lib/format"
import { isBackKey, noteBackKeydown, ownBack, remoteKey } from "../lib/remote"
import { audioOptions, focusedMenuOption, menuOptions, menuReturnTarget, menuStart, menuStep, revealMenuOption, subtitleOptions } from "../lib/playerMenu"
import { AUTO_BITRATE, QUALITY_CHOICES, qualityName } from "../lib/quality"
import { backdropSrc, primarySrc, trickplayUrl } from "../lib/images"
import { nativeEngine, nativePlayer } from "../lib/nativePlayer"
import { warmMedia } from "../lib/preload"
import { isTrailerItem } from "../lib/trailer"
import { pickTrickplay, segmentAt, segmentEnd, segmentKey, segmentLabel } from "../lib/segments"
import { SubtitleFinder } from "../components/SubtitleFinder"
import { isLiveTvChannel } from "../lib/liveTv"
import { playbackStep, skipAction, skipMode, startTicks, type PlaybackMark } from "../lib/playback"
import { itemCardHref } from "../lib/seasons"
import type { AspectMode, Chapter, Item, MediaSegment, RepeatMode, SegmentType, TrickplayInfo } from "../lib/types"
import { usePrefs, useSession } from "../session"

function ignoreNativeFailure(promise: Promise<unknown>) {
  void promise.catch(() => undefined)
}

/** A codec tag from an HLS master playlist, named the way a viewer reads it. */
function codecLabel(codec?: string): string {
  if (!codec) return ""
  const value = codec.toLowerCase()
  if (value.startsWith("avc1") || value === "h264") return "H.264"
  if (value.startsWith("hvc1") || value.startsWith("hev1") || value === "hevc") return "HEVC"
  if (value.startsWith("av01") || value === "av1") return "AV1"
  if (value === "aac" || value.startsWith("mp4a")) return "AAC"
  if (value.startsWith("ac-3")) return "AC-3"
  if (value.startsWith("ec-3")) return "E-AC-3"
  if (value.startsWith("opus")) return "Opus"
  if (value.startsWith("flac")) return "FLAC"
  return codec.toUpperCase()
}

/**
 * The token each native player is started with.
 *
 * Every attempt releases the player and builds another one, but a report the old player queued
 * just before it went can still arrive after the new one is playing - and an error from the player
 * that was replaced then lands over a picture that is running fine. The screen marks its attempts
 * with these, and a report carrying someone else's mark is not about what is on screen.
 */
let nativeSessions = 0

type MenuName = "audio" | "subs" | "chapters" | "playback" | "aspect" | "speed" | "quality" | "repeat" | "info"
const SUBMENUS = new Set<MenuName>(["aspect", "speed", "quality", "repeat", "info"])
const REPEAT_CHOICES: { value: RepeatMode; label: string }[] = [
  { value: "none", label: "None" },
  { value: "one", label: "Repeat one" },
  { value: "all", label: "Repeat all" },
]
const ASPECT_CHOICES: { value: AspectMode; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "fit", label: "Fit" },
  { value: "fill", label: "Fill" },
  { value: "original", label: "Original" },
  { value: "16:9", label: "16:9" },
]

interface PlayRequest {
  startTicks: number
  audioStreamIndex?: number
  subtitleStreamIndex?: number | null
  burnSubtitle: boolean
  forceTranscode: boolean
  liveAltStream?: boolean
  maxBitrate?: number
  nonce: number
}

interface StreamInfo {
  width?: number
  height?: number
  videoCodec?: string
  audioCodec?: string
  bitrate?: number
}

export function PlayerPage() {
  const { id = "" } = useParams()
  const [params] = useSearchParams()
  const resume = params.get("resume") !== "0"
  const liveRoute = params.get("live") === "1"
  const { userId } = useSession()
  const { prefs, setPrefs } = usePrefs()
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const navigate = useNavigate()
  const videoRef = useRef<HTMLVideoElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const chromeRef = useRef<HTMLDivElement>(null)
  // A control asked for while its bar was still inert, waiting for the commit that can focus it.
  const pendingFocus = useRef<HTMLElement | null>(null)
  const [item, setItem] = useState<Item | null>(null)
  const [findingSubtitles, setFindingSubtitles] = useState(false)
  // The item the current player was built for. A native chain moves the picture on to another
  // episode inside that same player, so this stays on the episode that was opened while `item`
  // follows what is on screen now.
  const [startedItem, setStartedItem] = useState<Item | null>(null)
  const [request, setRequest] = useState<PlayRequest | null>(null)
  const [plan, setPlan] = useState<PlaybackPlan | null>(null)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)
  const [paused, setPaused] = useState(true)
  const pausedRef = useRef(true)
  pausedRef.current = paused
  const skipWatch = useRef(0)
  /** Where Forward and Back have walked to, until the one seek they add up to is sent. */
  const pendingSeek = useRef<number | null>(null)
  const seekTimer = useRef(0)
  /** The last position the picture really reached, and whether the viewer asked for the start. */
  const goodPosition = useRef({ id: "", seconds: 0 })
  const seekedToStart = useRef(false)
  /** The title's whole length, and how much of the current native stream the player can see. */
  const runtimeSeconds = useRef(0)
  const nativeStreamSeconds = useRef(0)
  useEffect(
    () => () => {
      window.clearTimeout(skipWatch.current)
      window.clearTimeout(seekTimer.current)
    },
    [],
  )
  const [buffering, setBuffering] = useState(true)
  const [ready, setReady] = useState(false)
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(1)
  const [muted, setMuted] = useState(false)
  const [chrome, setChrome] = useState(true)
  const [pointer, setPointer] = useState(0)
  const [menuStack, setMenuStack] = useState<MenuName[]>([])
  const menu = menuStack.length ? menuStack[menuStack.length - 1] : null
  const [ended, setEnded] = useState(false)
  const [run, setRun] = useState<Item[]>([])
  // The one-line corner note that says which episode a handoff has started. It is not a card:
  // nothing waits on it, and it clears itself after three seconds.
  const [episodeToast, setEpisodeToast] = useState("")
  const [fullscreen, setFullscreen] = useState(false)
  const [scrub, setScrub] = useState<number | null>(null)
  const [seekPreview, setSeekPreview] = useState<{ seconds: number; ratio: number; remote: boolean } | null>(null)
  const previewTimer = useRef(0)
  const [prelude, setPrelude] = useState<Item | null>(null)
  const [segments, setSegments] = useState<MediaSegment[]>([])
  const [promptId, setPromptId] = useState<string | null>(null)
  const [rate, setRate] = useState(1)
  // The audio track the viewer chose in this playback. The server's default is the fallback, so
  // the menu names the track actually playing even on the native path, where a switch does not
  // build a new stream. A new title clears it with the rest of the playback state.
  const [selectedAudio, setSelectedAudio] = useState<number | null>(null)
  const [subtitleIndex, setSubtitleIndex] = useState<number | null>(null)
  const [streamInfo, setStreamInfo] = useState<StreamInfo | null>(null)
  const [playerNotice, setPlayerNotice] = useState("")
  const [seekFocused, setSeekFocused] = useState(false)
  const [volumeOpen, setVolumeOpen] = useState(false)
  const [seekFlash, setSeekFlash] = useState<{ direction: "back" | "forward"; seconds: number } | null>(null)
  const flashTimer = useRef(0)
  const menuButton = useRef<HTMLElement | null>(null)
  /** A popup has closed: the remote is to go back to the control that opened it. */
  const restoreMenu = useRef(false)
  /** The popup on screen, read by the Back handler even before its effect has re-registered. */
  const menuOpen = useRef(menu)
  menuOpen.current = menu
  const fallback = useRef(false)
  const positionRef = useRef(0)
  const dismissed = useRef(new Set<string>())
  const autoSkipped = useRef(new Set<string>())
  /* Whether the engine that is actually playing can take a seek yet. The native player is built by
     the `play` call and reports for the first time a fraction of a second later; the browser's
     `<video>` takes a seek before its source loads and remembers it as where to start. So this is
     what tells an automatic skip whether it is talking to something. */
  const [playerLive, setPlayerLive] = useState(false)
  // A native STATE_ENDED report can be published more than once for the same player. Keep one
  // completion/handoff per title route so a late report cannot start another episode after the
  // viewer has already left or advanced.
  const handoffStarted = useRef(false)
  // Read by the return-to-season timer: a restart or Back between the end and the timer must win.
  const endedRef = useRef(ended)
  endedRef.current = ended
  // The item on screen, read by the player effect's reports before its next render reaches it.
  const itemRef = useRef<Item | null>(null)
  itemRef.current = item
  // The episode whose address is sitting in the native player's playlist, with the plan it was
  // queued with. Both clear when the queue does.
  const queuedEpisode = useRef<Item | null>(null)
  const queuedPlan = useRef<PlaybackPlan | null>(null)
  // Where the queued episode starts when it becomes the picture: its own resume point, or zero.
  const queuedStart = useRef(0)
  // The seconds between the current item's own timeline and the title's. A queued episode starts
  // at its own zero; a transcoded title starts where its encode started.
  const baseRef = useRef(0)
  // The mode of the item a chain has adopted, once it is not the plan the screen opened with.
  const chainMode = useRef<PlaybackPlan["mode"] | null>(null)
  // A handoff asked of the native player that has not reported the new item yet.
  const chainTimer = useRef(0)

  useEffect(() => {
    let cancel = false
    handoffStarted.current = false
    window.clearTimeout(chainTimer.current)
    queuedEpisode.current = null
    queuedPlan.current = null
    queuedStart.current = 0
    chainMode.current = null
    baseRef.current = 0
    setStartedItem(null)
    setItem(null)
    setRequest(null)
    setPlan(null)
    setError("")
    setEnded(false)
    setSelectedAudio(null)
    setSubtitleIndex(null)
    setPrelude(null)
    setSegments([])
    setPromptId(null)
    dismissed.current = new Set()
    autoSkipped.current = new Set()
    fallback.current = false
    setPlayerLive(false)
    api
      .item(userId, id)
      .then(async (loaded) => {
        if (cancel) return
        const ticks = isLiveTvChannel(loaded) ? 0 : startTicks(loaded, resume, prefsRef.current.resumeRewind)
        let intro: Item | null = null
        if (!isLiveTvChannel(loaded) && prefsRef.current.cinemaMode && ticks === 0 && loaded.MediaType !== "Audio") {
          const preroll = await api.intros(userId, loaded.Id)
          intro = preroll.Items?.find((entry) => entry.Id && entry.Id !== loaded.Id) || null
        }
        const found = await api.mediaSegments(loaded.Id)
        if (cancel) return
        setItem(loaded)
        setStartedItem(loaded)
        setPrelude(intro)
        setSegments(found.Items || [])
        setDuration(ticksToSeconds(loaded.RunTimeTicks || 0))
        setRequest({
          startTicks: ticks,
          burnSubtitle: false,
          forceTranscode: prefsRef.current.maxBitrate !== AUTO_BITRATE,
          nonce: 0,
        })
      })
      .catch((caught: unknown) => {
        if (!cancel) {
          setError(caught instanceof Error ? caught.message : "Could not open this title.")
          setLoading(false)
        }
      })
    return () => {
      cancel = true
    }
  }, [id, resume, userId])

  /*
   * The run this episode belongs to, read while the title opens. Autoplay needs the following
   * episode, the previous and next buttons need their neighbours, and Repeat All needs the first
   * episode, so the run is read whenever an episode opens rather than only while autoplay is on.
   * A series that cannot answer leaves the player working with those controls disabled rather than
   * failing a picture that is already playing.
   */
  useEffect(() => {
    setRun([])
    if (!item || item.Type !== "Episode" || !item.SeriesId) return
    let cancel = false
    void api
      .seriesRun(userId, item.SeriesId)
      .then((list) => {
        if (!cancel) setRun(list.Items || [])
      })
      .catch(() => {
        if (!cancel) setRun([])
      })
    return () => {
      cancel = true
    }
  }, [item, userId])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const place = () => {
      const line = 100 - prefs.subtitleRaise
      for (const track of video.textTracks) {
        const cues = track.cues
        if (!cues) continue
        for (const cue of cues) {
          if (!(cue instanceof VTTCue)) continue
          cue.snapToLines = false
          cue.line = line
        }
      }
    }
    place()
    video.textTracks.addEventListener("addtrack", place)
    const tracks = [...video.textTracks]
    for (const track of tracks) track.addEventListener("cuechange", place)
    return () => {
      video.textTracks.removeEventListener("addtrack", place)
      for (const track of tracks) track.removeEventListener("cuechange", place)
    }
  }, [plan, prefs.subtitleRaise, subtitleIndex])

  useEffect(() => {
    if (!nativeEngine()) return
    ignoreNativeFailure(nativePlayer.subtitleStyle({ size: prefs.subtitleSize, raise: prefs.subtitleRaise }))
  }, [prefs.subtitleRaise, prefs.subtitleSize])

  // The engine was built for `startedItem`; the picture can move past it without a new engine.
  const source = prelude ?? startedItem ?? item
  const trailerPlayback = Boolean(prelude) || isTrailerItem(source)
  const liveTv = liveRoute || isLiveTvChannel(item)

  /*
   * What the run says comes next. The values are read here, above the effects, because the
   * handoff at the credits and the warm-up of the next file both need them before the transport
   * is drawn. Repeat One is a request to repeat this episode, not to move on, and `endChoice`
   * already answers that.
   */
  const previous = previousEpisode(run, item)
  const following = nextEpisode(run, item)
  const choice = endChoice(run, item, ended && !prelude, prefs.autoplayNext, prefs.repeat)
  const repeating = choice.kind === "repeat"

  useEffect(() => {
    if (!episodeToast) return
    const timer = window.setTimeout(() => setEpisodeToast(""), 3000)
    return () => window.clearTimeout(timer)
  }, [episodeToast])

  /*
   * Warm the episode that follows as soon as this one is really playing.
   *
   * The next episode goes into the native player's own playlist, ready to become the picture the
   * moment this one ends: one player and one surface, so no black frame and no spinner stand
   * between them. Its segment markers are read ahead too, so the intro skip of the new episode has
   * its markers at once. Only a direct or remuxed file is queued: see `api.nextPlaybackPlan`. A
   * transcode is a server job that is not started for an episode nobody has reached yet. Nothing
   * here is required for playback, so every failure is ignored.
   */
  useEffect(() => {
    const wantsNext =
      Boolean(following) &&
      prefs.autoplayNext &&
      prefs.repeat !== "one" &&
      // A saved quality cap opens the next episode as a transcode, which cannot be queued.
      prefs.maxBitrate === AUTO_BITRATE &&
      ready &&
      item?.Type === "Episode" &&
      !liveTv &&
      !prelude
    // Autoplay was switched off after an episode was queued: the queue must not carry the credits
    // into an episode the viewer has refused.
    if (!wantsNext) {
      if (queuedEpisode.current) {
        queuedEpisode.current = null
        queuedPlan.current = null
        queuedStart.current = 0
        if (nativeEngine()) ignoreNativeFailure(nativePlayer.clearQueue())
      }
      return
    }
    if (!following) return
    let cancelled = false
    let warm: { stop: () => void } | null = null
    // A partly watched episode carries on where it stopped, exactly as opening it on its own
    // would; an unseen one starts at its head.
    const startAt = ticksToSeconds(startTicks(following, true, prefsRef.current.resumeRewind))
    // A short pause keeps the warm-up from competing with the first seconds of the picture.
    const timer = window.setTimeout(() => {
      void api
        .nextPlaybackPlan({
          itemId: following.Id,
          userId,
          native: nativeEngine(),
          maxBitrate: prefs.maxBitrate,
        })
        .then((plan) => {
          if (cancelled || !plan) return
          // The new episode's markers are read while this one plays, so an intro at its head is
          // skipped the moment the picture moves.
          void api.mediaSegments(following.Id).catch(() => undefined)
          // The fetch fills the WebView's cache, which is the engine the browser path uses. The
          // native player has its own data source and its own next-item preload, so it is not
          // helped by a second read of the same bytes.
          if (!nativeEngine()) warm = warmMedia(plan.url, plan.mode)
          if (!nativeEngine()) return
          const authorization = api.authHeader()
          void nativePlayer
            .queueNext({
              url: plan.url,
              itemId: following.Id,
              startSeconds: startAt,
              mimeType: plan.mimeType,
              headers: { Authorization: authorization, "X-Emby-Authorization": authorization },
            })
            .then((result) => {
              if (!result.queued) return
              // Autoplay was switched off while the address was being queued: the item must not
              // stay behind in the playlist where the credits could still reach it.
              if (cancelled) {
                ignoreNativeFailure(nativePlayer.clearQueue())
                return
              }
              queuedEpisode.current = following
              queuedPlan.current = plan
              queuedStart.current = startAt
            })
            .catch(() => undefined)
        })
        .catch(() => undefined)
    }, 1200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      warm?.stop()
      // A queued episode the screen no longer wants must not stay in the player. Removing only the
      // items after the current one leaves a handoff that already happened untouched.
      if (nativeEngine() && queuedEpisode.current?.Id === following.Id) {
        queuedEpisode.current = null
        queuedPlan.current = null
        queuedStart.current = 0
        ignoreNativeFailure(nativePlayer.clearQueue())
      }
    }
  }, [following, item, liveTv, prefs.autoplayNext, prefs.maxBitrate, prefs.repeat, prelude, ready, userId])


  useEffect(() => {
    if (!trailerPlayback) return
    const video = videoRef.current
    if (!video) return
    const mute = () => {
      for (const track of video.textTracks) track.mode = "disabled"
    }
    mute()
    video.textTracks.addEventListener("addtrack", mute)
    return () => video.textTracks.removeEventListener("addtrack", mute)
  }, [plan, trailerPlayback])

  useEffect(() => {
    if (!source || !request) return
    // A new request builds a new native player below. Until it reports, a seek or a track switch
    // belongs to the player being replaced, so the player is not treated as live yet.
    setPlayerLive(false)
    const video = videoRef.current
    if (!video) return
    let cancel = false
    const session = `attempt-${++nativeSessions}`
    let hls: Hls | null = null
    // The seconds the element's own clock is behind the title's. A transcode starts where its
    // encode started; a queued episode starts at its own zero.
    let timelineBase = 0
    // A queued episode that resumes part-way is held at its resume point until the player's own
    // clock reaches it; a seek that never lands is given up on after three seconds.
    let adoptedFrom = 0
    let adoptedFromUntil = 0
    // Which item of the player's playlist the reports are about. A queued episode moving to the
    // front is the seamless handoff, and its first report is where the screen follows it.
    let playlistIndex = 0
    const fromTicks = prelude ? 0 : request.startTicks
    const playback = {
      playSessionId: undefined as string | undefined,
      mediaSourceId: undefined as string | undefined,
      liveStreamId: undefined as string | undefined,
      mode: "direct" as PlaybackPlan["mode"],
      liveStream: undefined as PlaybackPlan["liveStream"],
      offsetTicks: fromTicks,
      started: false,
    }
    // Where the picture stopped when a failure was reported. A player that fails freezes where it
    // failed - the native engine stops advancing its position, and an element that could not load
    // its source does not play - so a position that has moved on since then is the one proof that
    // the stream is back. Recorded per attempt: the next attempt opens its own clean screen.
    let failedAt: number | null = null
    // An hls.js instance that gave up on the stream. Buffered frames playing out is not the stream
    // coming back, so its clock alone does not clear the failure.
    let hlsFailed = false
    let receivedPicture = false
    let planApplied = false
    let endedHandled = false

    setLoading(true)
    setBuffering(true)
    setReady(false)
    setError("")
    setEnded(false)
    setStreamInfo(null)

    const currentSeconds = () => {
      if (nativeEngine()) return positionRef.current
      return timelineBase + (video.currentTime || 0)
    }
    /**
     * Clear the failure overlay once frames are really rolling again.
     *
     * A failure is only current while the picture is not moving, so the overlay goes when the
     * player has advanced past where it stopped - the same engine catching up, a stream that came
     * back. Anything shorter is the frozen frame the failure left behind, and the message stays
     * on it: a stale "failed" over live video is no better than a failure hidden under it.
     */
    const clearWhenRolling = (seconds: number) => {
      if (failedAt == null || seconds < failedAt + 1) return
      // A browser element that holds an error, or an hls.js instance that gave up, is not moving
      // however far its clock has run.
      if (!nativeEngine() && (video.error || hlsFailed)) return
      failedAt = null
      setError("")
    }
    const liveChannel = liveRoute || isLiveTvChannel(source)
    const report = (kind: "start" | "progress" | "stop", isPaused = video.paused) => {
      positionRef.current = currentSeconds()
      // The place saved for resuming is where the picture really got to. A frozen or black player
      // reports zero, and saving that would make Resume start the film over: a position near the
      // start is only believed when the viewer asked for the start or the film really began there.
      const itemId = (itemRef.current ?? source).Id
      if (goodPosition.current.id !== itemId) goodPosition.current = { id: itemId, seconds: 0 }
      if (positionRef.current >= 5) goodPosition.current.seconds = positionRef.current
      const saved =
        !liveChannel && positionRef.current < 3 && goodPosition.current.seconds > 30 && !seekedToStart.current
          ? goodPosition.current.seconds
          : positionRef.current
      // Reporting the start is what marks this item as playing. The progress timer and the stop
      // that saves the position on the way out both key off it, so it is set here rather than at
      // each of the places that can report a start.
      if (kind === "start") playback.started = true
      // A chained episode is reported under its own id, not the one this player was built for.
      const playing = itemRef.current ?? source
      void api.reportPlayback(kind, {
        itemId: playing.Id,
        playSessionId: playback.playSessionId,
        mediaSourceId: playback.mediaSourceId,
        positionTicks: secondsToTicks(saved),
        paused: isPaused,
        mode: playback.mode,
        live: liveChannel,
      })
    }

    const onTime = () => {
      const seconds = currentSeconds()
      positionRef.current = seconds
      setPosition(seconds)
      clearWhenRolling(seconds)
    }
    const onPlay = () => {
      setPaused(false)
      setBuffering(false)
      setReady(true)
      if (!playback.started) report("start", false)
      else report("progress", false)
    }
    const onPause = () => {
      setPaused(true)
      if (playback.started) report("progress", true)
    }
    const onWaiting = () => setBuffering(true)
    const onPlaying = () => {
      // A direct file's playing event is the picture. An HLS stream waits for a buffered
      // fragment below: the old stream can still emit a playing event while the new playlist
      // has no data, and that must not clear the start watchdog.
      if (planApplied && playback.mode !== "hls") receivedPicture = true
      setBuffering(false)
    }
    const onEnded = () => {
      // ExoPlayer reports STATE_ENDED on its state listener and on the regular state tick. Treat
      // natural completion as one event, and ignore anything queued after this attempt is cleaned
      // up (including a completion arriving while Back is leaving the player).
      if (cancel || endedHandled) return
      endedHandled = true
      if (prelude) {
        setPrelude(null)
        return
      }
      // The stream is over. Tell the server once, at the final position, and stop the progress
      // reports: a stream that has run out must not keep announcing itself as playing. A later
      // start - the viewer pressing Play on the finished title - is a new start report.
      if (playback.started) {
        report("stop", true)
        playback.started = false
      }
      mark = { started: false, paused: true }
      setPaused(true)
      setBuffering(false)
      setLoading(false)
      setEnded(true)
    }
    const onError = (detail?: string | Event) => {
      if (cancel) return
      if (isLiveTvChannel(source) && !request.liveAltStream && !fallback.current) {
        fallback.current = true
        setRequest((current) =>
          current ? { ...current, liveAltStream: true, nonce: current.nonce + 1 } : current,
        )
        return
      }
      if (playback.mode !== "hls" && !fallback.current) {
        fallback.current = true
        // A failure on a chained episode must retry the episode on screen, not the one this
        // player was opened with.
        requestTarget()
        setRequest((current) =>
          current ? { ...current, forceTranscode: true, startTicks: secondsToTicks(currentSeconds()), nonce: current.nonce + 1 } : current,
        )
        return
      }
      const message = typeof detail === "string" ? detail : ""
      // A channel whose only stream is the server's transcode says plainly when that fails. The
      // tuner's own stream is never offered instead: some tuners send it as 10-bit H.264, which
      // this player cannot decode, so it would only trade one failure for a less understandable one.
      const liveNote =
        playback.liveStream === "transcode"
          ? "The server's live transcode did not start — check Live TV and ffmpeg on the server. The tuner's own stream is not used instead: some channels send 10-bit video this player cannot decode."
          : ""
      const failureHint = !liveChannel
        ? "Playback failed. The server could not play this file."
        : liveNote
          ? `Playback failed. ${liveNote}`
          : "Playback failed. The server could not open this channel — check Live TV and ffmpeg on the server."
      const mediaError = video.error
      const mediaReason = mediaError
        ? ({
            1: "Playback was interrupted.",
            2: "The stream could not be loaded from the server.",
            3: "The browser could not decode this video or audio track.",
            4: "The stream format is not supported by this player.",
          } as Record<number, string>)[mediaError.code]
        : ""
      // The player's own error code stays in front - it is what tells a decoder failure from a
      // network one - and the live note follows it as its own sentence rather than replacing it.
      const reasonText = message.trim().replace(/[.\s]+$/, "")
      failedAt = nativeEngine() ? positionRef.current : currentSeconds()
      setError(
        reasonText
          ? `Playback failed: ${reasonText}${liveChannel && liveNote ? ". " + liveNote : ""}`
          : [failureHint, mediaReason].filter(Boolean).join(" "),
      )
      setLoading(false)
    }

    let mark: PlaybackMark = { started: false, paused: true }
    let nativeListening: { remove: () => Promise<void> } | null = null
    if (!nativeEngine()) {
      video.addEventListener("timeupdate", onTime)
      video.addEventListener("play", onPlay)
      video.addEventListener("pause", onPause)
      video.addEventListener("waiting", onWaiting)
      video.addEventListener("playing", onPlaying)
      video.addEventListener("ended", onEnded)
      video.addEventListener("error", onError)
    }

    // Where this attempt starts, so the live fallback timer can tell a slow start from a
    // stream that is already running. The plan can move it (a live start is not always 0).
    let plannedOffset = ticksToSeconds(fromTicks)

    const run = async () => {
      const nextPlan = await api.openPlayback({
        itemId: source.Id,
        userId,
        startTicks: fromTicks,
        audioStreamIndex: request.audioStreamIndex,
        subtitleStreamIndex: trailerPlayback ? -1 : request.burnSubtitle ? request.subtitleStreamIndex : null,
        burnSubtitle: request.burnSubtitle,
        forceTranscode: request.forceTranscode,
        native: nativeEngine(),
        itemType: source.Type,
        maxBitrate: request.maxBitrate,
        alternateLiveStream: request.liveAltStream,
        forceLive: liveRoute || isLiveTvChannel(source),
      })
      if (cancel) {
        if (nextPlan.mode === "hls" && nextPlan.playSessionId) void api.stopEncoding(nextPlan.playSessionId)
        return
      }
      playback.playSessionId = nextPlan.playSessionId
      playback.mediaSourceId = nextPlan.mediaSourceId
      playback.liveStreamId = nextPlan.liveStreamId
      playback.mode = nextPlan.mode
      planApplied = true
      playback.liveStream = nextPlan.liveStream
      playback.offsetTicks = nextPlan.offsetTicks
      setPlan(nextPlan)
      if (nextPlan.runTimeTicks) {
        setDuration(ticksToSeconds(nextPlan.runTimeTicks))
        runtimeSeconds.current = ticksToSeconds(nextPlan.runTimeTicks)
      }
      nativeStreamSeconds.current = 0
      const offset = ticksToSeconds(nextPlan.offsetTicks)
      timelineBase = nextPlan.mode === "hls" ? offset : 0
      baseRef.current = timelineBase
      chainMode.current = null
      plannedOffset = offset
      setPosition(offset)
      positionRef.current = offset

      if (liveChannel) {
        // Jellyfin often waits for a Playing session before it feeds a live transcoder or tuner.
        await api.reportPlayback("start", {
          itemId: source.Id,
          playSessionId: nextPlan.playSessionId,
          mediaSourceId: nextPlan.mediaSourceId,
          positionTicks: 0,
          paused: false,
          mode: nextPlan.mode,
          live: true,
        })
        playback.started = true
        mark = { started: true, paused: false }
      }

      if (nativeEngine()) {
        document.documentElement.classList.add("native-playing")
        const authorization = api.authHeader()
        const listening = await nativePlayer.addListener("state", (event) => {
          if (cancel) return
          // A report from a player this attempt has already replaced says nothing about the picture
          // on screen now, however urgent it reads.
          if (event.session !== session) return
          if (event.error) {
            onError(event.error)
            return
          }
          // The player moved into the episode that was queued while the last one played. This is
          // the seamless handoff: one player, one surface and an item that was prepared before the
          // credits ended. The screen follows it rather than opening a second player.
          const index = event.index ?? 0
          if (index !== playlistIndex) {
            const previousItem = itemRef.current
            const adopted = index > 0 ? queuedEpisode.current : null
            const adoptedPlan = queuedPlan.current
            playlistIndex = index
            if (adopted) {
              window.clearTimeout(chainTimer.current)
              queuedEpisode.current = null
              queuedPlan.current = null
              // The stop belongs to the episode that has just finished, at its final position.
              if (playback.started) report("stop", true)
              playback.started = false
              // A transcode the chain leaves behind is a server job that must be closed, not
              // merely replaced by the new episode's session.
              if (playback.mode === "hls" && playback.playSessionId) {
                void api.stopEncoding(playback.playSessionId)
              }
              itemRef.current = adopted
              setItem(adopted)
              if (adoptedPlan) {
                playback.playSessionId = adoptedPlan.playSessionId
                playback.mediaSourceId = adoptedPlan.mediaSourceId
                playback.mode = adoptedPlan.mode
                playback.offsetTicks = 0
                setPlan(adoptedPlan)
              }
              timelineBase = 0
              baseRef.current = 0
              chainMode.current = adoptedPlan?.mode ?? "direct"
              const startAt = queuedStart.current
              queuedStart.current = 0
              positionRef.current = startAt > 1 ? startAt : 0
              setPosition(positionRef.current)
              // A resumed episode is placed where it stopped. The player reports its own zero
              // before that seek lands, so the position is held at the resume point until the
              // player's own report reaches it (or the seek is given up on).
              adoptedFrom = startAt > 1 ? startAt : 0
              adoptedFromUntil = Date.now() + 3000
              // A resumed episode is placed where it stopped; the queue itself cannot carry a
              // start position, so the move is made on the first report of the new item.
              if (startAt > 1) ignoreNativeFailure(nativePlayer.seek({ seconds: startAt }))
              runtimeSeconds.current = ticksToSeconds(adopted.RunTimeTicks || 0)
              nativeStreamSeconds.current = 0
              setDuration(event.duration > 0 ? event.duration : ticksToSeconds(adopted.RunTimeTicks || 0))
              setEnded(false)
              setLoading(false)
              setReady(true)
              setPaused(event.paused)
              setBuffering(event.buffering)
              setError("")
              // An automatic handoff never brings the controls back, not even for a moment.
              setChrome(false)
              setPromptId(null)
              dismissed.current = new Set()
              autoSkipped.current = new Set()
              setSegments([])
              // The tracks were the last episode's choice; the queued item starts with its own
              // defaults, so the menus must not name a track this picture does not have.
              setSelectedAudio(null)
              setSubtitleIndex(null)
              setEpisodeToast(episodeTransitionLabel(adopted))
              if (previousItem && previousItem.Id !== adopted.Id) {
                void api.setPlayed(userId, previousItem.Id, true).catch(() => undefined)
              }
              // The address follows the picture without telling the router to open the title
              // again: a route change would unmount this player and defeat the handoff.
              if (adopted.Id !== id) {
                window.history.replaceState(window.history.state, "", `/play/${adopted.Id}`)
              }
              void api
                .mediaSegments(adopted.Id)
                .then((found) => {
                  if (!cancel && itemRef.current?.Id === adopted.Id) setSegments(found.Items || [])
                })
                .catch(() => undefined)
              // The run's entry carries fewer fields than the title's own, so the rest is read once
              // the new episode is already playing.
              void api
                .item(userId, adopted.Id)
                .then((fresh) => {
                  if (cancel || itemRef.current?.Id !== fresh.Id) return
                  itemRef.current = fresh
                  setItem(fresh)
                  if (fresh.RunTimeTicks) setDuration(ticksToSeconds(fresh.RunTimeTicks))
                })
                .catch(() => undefined)
              report("start", false)
              mark = { started: true, paused: false }
            }
          }
          if (adoptedFrom > 0 && (Date.now() > adoptedFromUntil || event.seconds >= adoptedFrom - 0.5)) {
            adoptedFrom = 0
          }
          const seconds = Math.max(timelineBase + event.seconds, adoptedFrom)
          setPlayerLive(true)
          if (planApplied && (event.rendered || !event.buffering)) receivedPicture = true
          positionRef.current = seconds
          setPosition(seconds)
          clearWhenRolling(seconds)
          if (event.duration > 0) {
            nativeStreamSeconds.current = event.duration
            // A growing transcode playlist reports only what is encoded so far. The title's own
            // length is the real end, so the bar and the skip clamp do not shrink to the edge.
            const whole = runtimeSeconds.current
            setDuration(playback.mode === "hls" && whole > 0 ? whole : timelineBase + event.duration)
          }
          if (liveChannel) {
            setBuffering(!event.rendered && event.buffering && !event.ended)
          } else {
            setBuffering(event.buffering && !event.ended)
          }
          const step = playbackStep(mark, event)
          mark = step.mark
          if (event.ended) {
            onEnded()
            return
          }
          if (event.paused) {
            setPaused(true)
          } else {
            setPaused(false)
            if (event.rendered || !event.buffering) {
              setLoading(false)
              setReady(true)
            }
          }
          if (step.report) report(step.report.kind, step.report.paused)
        })
        // A player that is left before its listener arrives must still give the listener back:
        // the effect's own cleanup has already run by now, so it would never see this handle.
        if (cancel) {
          ignoreNativeFailure(listening.remove())
          return
        }
        nativeListening = listening
        await nativePlayer.play({
          url: nextPlan.url,
          startSeconds: nextPlan.mode === "hls" ? 0 : offset,
          mimeType: nextPlan.mimeType,
          headers: { Authorization: authorization, "X-Emby-Authorization": authorization },
          session,
          passthrough: prefsRef.current.surroundPassthrough,
        })
        if (trailerPlayback) ignoreNativeFailure(nativePlayer.selectText({ ordinal: -1 }))
        // The state listener above clears loading once frames are actually rolling; clearing it
        // here would flash the play button during the initial buffer.
        return
      }

      const authorization = api.authHeader()
      const hlsSource = nextPlan.mode === "hls" || nextPlan.url.includes(".m3u8")
      // Prefer MSE via hls.js in browsers such as desktop Chrome. Some report a
      // non-empty canPlayType result for HLS even though their native <video>
      // decoder cannot play the playlist reliably.
      if (hlsSource && Hls.isSupported()) {
        hls = new Hls({
          enableWorker: !Capacitor.isNativePlatform(),
          backBufferLength: 30,
          // A live stream is held a little further back from its edge so a slow segment is
          // absorbed by the buffer instead of freezing the picture.
          ...(liveChannel ? { liveSyncDurationCount: 5, liveMaxLatencyDurationCount: 12, maxBufferLength: 40 } : {}),
          xhrSetup: (xhr) => {
            xhr.setRequestHeader("Authorization", authorization)
            xhr.setRequestHeader("X-Emby-Authorization", authorization)
          },
        })
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal || cancel) return
          if (liveChannel && !request.liveAltStream) {
            fallback.current = true
            setRequest((current) =>
              current ? { ...current, liveAltStream: true, nonce: current.nonce + 1 } : current,
            )
            return
          }
          hlsFailed = true
          const responseCode = data.response?.code || 0
          const serverMessage = responseCode >= 400 ? data.response?.text?.trim() : ""
          const reason = serverMessage || data.details
          setError(reason ? `The transcoded stream failed: ${reason}` : "The transcoded stream stopped. Try playback again.")
          setLoading(false)
        })
        hls.on(Hls.Events.FRAG_BUFFERED, () => {
          if (cancel) return
          if (planApplied) receivedPicture = true
          setLoading(false)
          setBuffering(false)
          setReady(true)
        })
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (cancel) return
          const level = hls?.levels?.[0]
          if (!level) return
          setStreamInfo({
            width: level.width || undefined,
            height: level.height || undefined,
            videoCodec: level.videoCodec || undefined,
            audioCodec: level.audioCodec || undefined,
            bitrate: level.bitrate || undefined,
          })
        })
        hls.loadSource(nextPlan.url)
        hls.attachMedia(video)
      } else if (hlsSource && video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = nextPlan.url
      } else if (hlsSource) {
        throw new Error("This browser cannot play the transcoded stream.")
      } else {
        video.src = nextPlan.url
        const seek = () => {
          if (offset > 1 && Number.isFinite(video.duration)) {
            video.currentTime = Math.min(offset, Math.max(0, video.duration - 1))
          }
        }
        video.addEventListener("loadedmetadata", seek, { once: true })
      }
      try {
        // Hold the "Starting playback" spinner until frames actually roll so the
        // center play button never flashes over a black screen first.
        await video.play()
        setLoading(false)
        setReady(true)
      } catch {
        setPaused(true)
        setBuffering(false)
        setLoading(false)
      }
    }

    run().catch((caught: unknown) => {
      if (cancel) return
      setError(caught instanceof Error ? caught.message : "Playback could not start.")
      setLoading(false)
    })

    const progressTimer = window.setInterval(() => {
      const isPaused = nativeEngine() ? mark.paused : video.paused
      if (!isPaused && playback.started) report("progress", false)
    }, 10000)

    const liveStall =
      liveChannel && !request.liveAltStream
        ? window.setTimeout(() => {
            if (cancel) return
            // A live transcode can spend several seconds warming up, so this timer is a
            // last resort, not a fixed hand-off. A stream that has already moved past its
            // starting position is playing: replacing it would switch to the tuner's own
            // encode, which this television cannot decode when it is 10-bit H.264.
            if (positionRef.current > plannedOffset + 0.5) return
            fallback.current = true
            setRequest((current) =>
              current ? { ...current, liveAltStream: true, nonce: current.nonce + 1 } : current,
            )
          }, 12000)
        : undefined

    // A VOD transcode at a far seek is a fresh server encode. It can be slow, but a spinner that
    // never ends gives the viewer no way out. This bound turns a stream that never starts into the
    // ordinary failure panel, whose Try again opens the same title at the interrupted point.
    const startStall =
      !liveChannel
        ? window.setTimeout(() => {
            if (cancel || receivedPicture) return
            if (!nativeEngine() && video.readyState >= 2) return
            failedAt = positionRef.current
            setBuffering(false)
            setError("The server did not start this stream in time. Try again.")
            setLoading(false)
          }, 30000)
        : undefined

    return () => {
      cancel = true
      window.clearInterval(progressTimer)
      if (liveStall != null) window.clearTimeout(liveStall)
      if (startStall != null) window.clearTimeout(startStall)
      window.clearTimeout(chainTimer.current)
      queuedEpisode.current = null
      queuedPlan.current = null
      queuedStart.current = 0
      document.documentElement.classList.remove("native-playing")
      if (nativeListening) ignoreNativeFailure(nativeListening.remove())
      if (nativeEngine()) ignoreNativeFailure(nativePlayer.stop())
      video.removeEventListener("timeupdate", onTime)
      video.removeEventListener("play", onPlay)
      video.removeEventListener("pause", onPause)
      video.removeEventListener("waiting", onWaiting)
      video.removeEventListener("playing", onPlaying)
      video.removeEventListener("ended", onEnded)
      video.removeEventListener("error", onError)
      if (playback.started) report("stop", true)
      hls?.destroy()
      video.removeAttribute("src")
      video.load()
      if (playback.mode === "hls" && playback.playSessionId) void api.stopEncoding(playback.playSessionId)
      if (playback.liveStreamId) void api.closeLiveStream(playback.liveStreamId)
    }
  }, [prelude, request, source, trailerPlayback, userId])

  useEffect(() => {
    // The player owns the remote the moment it opens. A ring left in the bar would promise a
    // control that does not have the focus, so none is drawn until a press asks for one.
    rootRef.current?.focus()
    rootRef.current?.querySelectorAll(".dpad-focus").forEach((el) => el.classList.remove("dpad-focus"))
  }, [id])

  // Back must work no matter where focus sits (it can drift to <body> when a
  // focused control unmounts), so handle it at the window level. An open popup owns the press:
  // it is registered with the shared overlay layer as well, because Android delivers Back as the
  // native `backButton` event rather than as this keydown. The keydown path also tells the shared
  // layer it has answered the press, so the native echo of the same press cannot leave playback
  // behind a menu that has just closed.
  useEffect(() => {
    const release = menu
      ? ownBack(() => {
          closeMenu()
          return true
        })
      : undefined
    function onBack(event: KeyboardEvent) {
      if (!isBackKey(event)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      noteBackKeydown()
      if (menuOpen.current) {
        closeMenu()
        return
      }
      // Fullscreen is a layer of its own: Back leaves it before it leaves the title. The browser's
      // own Escape would otherwise fight the app for the press, and a viewer in fullscreen would
      // be thrown back to the page behind the player.
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined)
        return
      }
      leave()
    }
    window.addEventListener("keydown", onBack, true)
    return () => {
      release?.()
      window.removeEventListener("keydown", onBack, true)
    }
    // closeMenu is a declaration of this render; the menu is what changes the answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item, menu])

  useEffect(() => {
    if (nativeEngine()) {
      ignoreNativeFailure(nativePlayer.volume({ volume: muted ? 0 : volume }))
      return
    }
    const video = videoRef.current
    if (!video) return
    video.volume = volume
  }, [muted, volume])

  useEffect(() => {
    if (paused || ended || menu) {
      setChrome(true)
      return
    }
    const timer = window.setTimeout(() => {
      // The viewer may be holding a control in the bar. It is about to become inert, so the
      // player itself takes the focus first, and every ring in the bar is cleared: the bar can
      // fade without the next press landing on nothing, and a bar that comes back never shows a
      // ring on a control that does not own the focus.
      if (chromeRef.current?.contains(document.activeElement)) rootRef.current?.focus()
      chromeRef.current?.querySelectorAll(".dpad-focus").forEach((el) => el.classList.remove("dpad-focus"))
      pendingFocus.current = null
      setChrome(false)
    }, 4000)
    return () => window.clearTimeout(timer)
  }, [ended, menu, paused, pointer])

  // A control asked for while the bar that holds it was still inert could not take the focus then.
  // It waits here until a commit leaves it focusable; a later request replaces it, so the newest
  // key wins no matter how long the bar takes to paint.
  useEffect(() => {
    const node = pendingFocus.current
    if (!node || !node.isConnected || node.closest("[inert]")) return
    pendingFocus.current = null
    applyFocus(node)
  })

  /**
   * Put the remote on the popup's current row the moment it opens.
   *
   * The old rule took the first `aria-pressed` control in the document, which in the Subtitles
   * popup is the subtitle-size button - a viewing preference, not the track the viewer opened the
   * menu to change. A single OK then changed the size of the subtitles instead of choosing one.
   * The menu's own current row is marked as such, and Off is the current row whenever no track is
   * selected, so the viewer always lands on the choice they are in the menu to make.
   */
  useEffect(() => {
    if (!menu) return
    const frame = window.requestAnimationFrame(() => {
      const start = menuStart(menuOptions(rootRef.current))
      if (start) focusControl(start)
    })
    return () => cancelAnimationFrame(frame)
    // focusControl is this render's; the menu is what changes where the focus starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu])

  // The popup has left the tree: give the remote back to the chip that opened it. Waiting for the
  // menu to be null is what keeps this from focusing a control underneath a popup that is still
  // on screen, and the target falls back to the transport when the chip itself has gone.
  useEffect(() => {
    if (menu || !restoreMenu.current) return
    restoreMenu.current = false
    focusControl(menuReturnTarget(menuButton.current, rootRef.current))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu])

  useEffect(() => {
    if (nativeEngine()) {
      ignoreNativeFailure(nativePlayer.rate({ rate }))
      return
    }
    const video = videoRef.current
    if (video) video.playbackRate = rate
  }, [plan, rate])

  useEffect(() => {
    if (!nativeEngine()) return
    ignoreNativeFailure(
      nativePlayer.aspectRatio({ mode: prefs.aspect === "original" ? "auto" : prefs.aspect }),
    )
  }, [plan, prefs.aspect])

  /*
   * On the native player the audio menu has no new stream to build: the track is selected in the
   * player that is already open. The effect waits for the player's first report, so a choice made
   * while a replacement stream is still starting is applied to that stream and not dropped by the
   * player that the request has just replaced.
   */
  useEffect(() => {
    if (!nativeEngine() || !playerLive || !plan) return
    const index = selectedAudio ?? plan.defaultAudioIndex ?? plan.audio[0]?.index
    if (index == null) return
    const ordinal = plan.audio.findIndex((track) => track.index === index)
    if (ordinal < 0) return
    void nativePlayer
      .selectAudio({ ordinal })
      .then((result) => {
        // A refused choice leaves the menu on the server's default rather than naming a track the
        // picture is not playing. The default is tried once; a failure there just stays unnamed.
        if (!result.selected && selectedAudio != null) setSelectedAudio(null)
      })
      .catch(() => undefined)
  }, [plan, playerLive, selectedAudio])

  useEffect(() => {
    const update = () => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener("fullscreenchange", update)
    update()
    return () => document.removeEventListener("fullscreenchange", update)
  }, [])

  useEffect(() => {
    if (!playerNotice) return
    const timer = window.setTimeout(() => setPlayerNotice(""), 4000)
    return () => window.clearTimeout(timer)
  }, [playerNotice])

  const activeSegment = prelude ? null : segmentAt(segments, position)
  const activeMode = activeSegment?.Type ? skipMode(prefs.skip, activeSegment.Type as SegmentType) : "off"

  /* What the playhead is inside, and what to do about it. The player reports its position several
     times a second, so the answer has to settle: a segment is skipped once, and only when the skip
     can actually be carried out.
     That last part is the whole of this effect. An intro that begins at the head of an episode -
     which is where intro detection puts it - is already under the playhead when the segments
     arrive, and there is nothing to seek yet: the native player is built by the `play` call that
     follows, so a seek sent now is dropped by the plugin and the intro plays on. The answer is
     "wait" until the player reports for the first time, nothing is recorded, and the same segment
     is asked about again the moment there is something to move. A segment the playhead reaches
     later - the credits, an intro after a cold open - is already skippable when it is entered. */
  useEffect(() => {
    if (prelude || !activeSegment) {
      setPromptId(null)
      return
    }
    const key = segmentKey(activeSegment)
    // Autoplay with automatic credits turns the credit segment into the next episode's opening.
    // This is the moment the specification calls the handoff: the credits are not seeked past on
    // this title, because there is no reason to stay on it. With Ask to skip or Play through the
    // credits stay, and the end-of-stream effect above moves on when the file really ends.
    if (
      activeSegment.Type === "Outro" &&
      following &&
      !ended &&
      creditsHandoff(prefs.autoplayNext, activeMode, true, prefs.repeat)
    ) {
      autoSkipped.current.add(key)
      setPromptId(null)
      // The credits were not watched, so the stop the old player sends is at the credit marker.
      // The episode is nonetheless finished: settle its watched flag now, or the season would
      // offer a partly watched episode behind the one already playing.
      if (item) void api.setPlayed(userId, item.Id, true).catch(() => undefined)
      // The episode was queued in the player while this one played, so the handoff can be a move
      // inside the player that is already running. A transcode, a slow probe or another engine has
      // no queue behind it and opens the episode the ordinary way.
      if (chainTo(following)) return
      goToEpisode(following, true)
      return
    }
    const action = skipAction(activeMode, key, autoSkipped.current, dismissed.current, canSeek())
    if (action === "skip") {
      // A skip that never reached a player is not a skip: the segment stays unseen, so the next
      // position the player reports asks the question again rather than the intro playing on.
      if (seekTo(segmentEnd(activeSegment) + 0.2, true)) {
        autoSkipped.current.add(key)
        watchSkip(segmentEnd(activeSegment) + 0.2)
      }
      setPromptId(null)
      return
    }
    setPromptId(action === "prompt" ? key : null)
    // seekTo and canSeek are recreated each render; the skipped-id set keeps this from looping.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeMode, activeSegment, ended, following, playerLive, prefs.autoplayNext, prefs.repeat, prelude])

  useEffect(() => {
    if (!promptId) return
    const timer = window.setTimeout(() => {
      dismissed.current.add(promptId)
      setPromptId(null)
    }, 10000)
    return () => window.clearTimeout(timer)
  }, [promptId])

  useEffect(() => {
    if (!repeating || !ended || menu) return
    const timer = window.setTimeout(() => restart(), 600)
    return () => window.clearTimeout(timer)
    // restart is this render's declaration; the ended state and the open menu change the answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ended, menu, repeating])

  /*
   * The end of an episode is a handoff, not a choice.
   *
   * When autoplay or Repeat All asks for the next entry, it starts at once: there is no countdown
   * card to read, cancel or press. A viewer who turned autoplay off is taken back to the episode's
   * season page instead, which is where they would have gone with Back. A film with autoplay off
   * keeps its ended panel. The `handoffStarted` guard is what makes one completion one move, and
   * what lets Back pressed at the same moment win.
   */
  useEffect(() => {
    if (!ended || prelude) return
    if (choice.kind === "next") {
      goToEpisode(choice.episode, true)
      return
    }
    if (leavesSeries(ended, item?.Type === "Episode", prefs.autoplayNext, prefs.repeat)) {
      const timer = window.setTimeout(() => {
        if (handoffStarted.current || !endedRef.current) return
        handoffStarted.current = true
        navigate(item ? itemCardHref(item) : "/", { replace: true })
      }, 600)
      return () => window.clearTimeout(timer)
    }
    // goToEpisode, itemCardHref and navigate are this render's declarations; the episode's end and
    // the run's next entry are what change the answer. `choice` itself is rebuilt each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ended, choice.kind === "next" ? choice.episode.Id : "", item, navigate, prefs.autoplayNext, prefs.repeat, prelude])

  function wake() {
    setPointer((value) => value + 1)
    setChrome(true)
  }

  function showSeekPreview(seconds: number) {
    const ratio = duration > 0 ? Math.min(1, Math.max(0, seconds / duration)) : 0
    setSeekPreview({ seconds, ratio, remote: true })
    window.clearTimeout(previewTimer.current)
    previewTimer.current = window.setTimeout(() => setSeekPreview(null), 1400)
  }

  /**
   * Start the current title again from its head.
   *
   * A new request is the reliable way to do it: a transcode has its own timeline, so seeking the
   * loaded stream to zero would begin at the point the transcode started, not at the title's
   * beginning. The same engine and the same choices are kept; only the start position is reset.
   */
  function restart() {
    if (!request) return
    requestTarget()
    closeMenus()
    setError("")
    setEnded(false)
    setLoading(true)
    setBuffering(true)
    setPosition(0)
    positionRef.current = 0
    setRequest({ ...request, startTicks: 0, nonce: request.nonce + 1 })
  }

  /** Ask for the same title again from where it stopped, after a failure. */
  function retryPlayback() {
    if (!request) return
    requestTarget()
    setError("")
    setLoading(true)
    setRequest({
      ...request,
      startTicks: secondsToTicks(positionRef.current),
      nonce: request.nonce + 1,
    })
  }

  /**
   * Make the episode on screen the one the next request opens.
   *
   * A native chain moves the picture into another episode without a route change, so the request
   * still names the episode the player was built for. Anything that has to build a new stream -
   * Try again, a restart, a quality or burned-subtitle choice - must open the episode that is on
   * screen now, not the one the run started with.
   */
  function requestTarget() {
    const now = itemRef.current
    if (!now || !startedItem || now.Id === startedItem.Id) return
    chainMode.current = null
    baseRef.current = 0
    setStartedItem(now)
  }

  /**
   * Hand the picture to the queued episode inside the player that is already running.
   *
   * The episode was put in the player's playlist while this one played, so the move is inside one
   * player: no route change, no new stream request and no black frame between the two. False means
   * nothing is queued - a transcode, a slow probe, another engine - and the caller opens the
   * episode the ordinary way.
   */
  function chainTo(episode: Item): boolean {
    if (!nativeEngine() || queuedEpisode.current?.Id !== episode.Id) return false
    // The queue identity stays until the player reports the new item: that report is what the
    // listener adopts, and clearing it here made every credit handoff fall back to a new player.
    closeMenus()
    setChrome(false)
    setEnded(false)
    window.clearTimeout(chainTimer.current)
    // A player that does not report the new item must not leave the credits on screen with no way
    // forward: the ordinary handoff takes over if the queue did not move.
    chainTimer.current = window.setTimeout(() => {
      if (itemRef.current?.Id === episode.Id) return
      // The queue did not move: forget it, and open the episode the ordinary way.
      queuedEpisode.current = null
      queuedPlan.current = null
      queuedStart.current = 0
      goToEpisode(episode, true)
    }, 3000)
    ignoreNativeFailure(nativePlayer.next())
    return true
  }

  /**
   * Move to an episode the run lists, with the title's own resume point.
   *
   * `automatic` is a handoff the viewer did not press: the corner toast names the episode, and the
   * player stays idle through the open. Both paths keep the HUD hidden and reset the ended state,
   * so the next picture opens without a card or a transport bar over it. The address replaces this
   * one rather than stacking it, so Back returns to the title the viewer started from.
   */
  function goToEpisode(episode: Item | null, automatic = false) {
    if (!episode || handoffStarted.current) return
    handoffStarted.current = true
    window.clearTimeout(chainTimer.current)
    closeMenus()
    setEnded(false)
    setPaused(false)
    setChrome(false)
    if (automatic) setEpisodeToast(episodeTransitionLabel(episode))
    navigate(`/play/${episode.Id}`, { replace: true })
  }

  /**
   * Change the quality ceiling and open the same title again at the current position.
   *
   * The server reads this value for the transcode it builds. Selecting the value already in force
   * only closes the menu: a new request would stop a picture that is already at that quality.
   */
  function chooseQuality(bits: number) {
    if (!request) return
    const current = request.maxBitrate ?? prefs.maxBitrate
    closeMenus()
    setPrefs({ maxBitrate: bits })
    if (bits === current) return
    requestTarget()
    setRequest({
      ...request,
      maxBitrate: bits,
      forceTranscode: bits !== AUTO_BITRATE,
      startTicks: secondsToTicks(positionRef.current),
      nonce: request.nonce + 1,
    })
  }

  function chooseAspect(mode: AspectMode) {
    setPrefs({ aspect: mode })
    closeMenus()
  }

  function chooseRepeat(mode: RepeatMode) {
    setPrefs({ repeat: mode })
    closeMenus()
  }

  function toggle() {
    if (ended) {
      restart()
      return
    }
    if (nativeEngine()) {
      if (paused) ignoreNativeFailure(nativePlayer.resume())
      else ignoreNativeFailure(nativePlayer.pause())
      return
    }
    const video = videoRef.current
    if (!video) return
    if (video.paused) void video.play()
    else video.pause()
  }

  function leave() {
    // A queued native completion must not turn a manual exit into an automatic episode change.
    handoffStarted.current = true
    window.clearTimeout(chainTimer.current)
    // Pop back to the page the user came from so returning cannot re-enter
    // playback. When the player was deep-linked (no in-app history), swap it
    // for the details page instead of stacking another entry.
    const idx = window.history.state?.idx
    if (typeof idx === "number" && idx > 0) {
      navigate(-1)
      return
    }
    if (item) navigate(itemCardHref(item), { replace: true })
    else navigate("/", { replace: true })
  }

  /**
   * Whether the engine playing this item can take a seek.
   *
   * The browser's `<video>` takes one before its source has loaded - the element keeps it as where
   * to start - so only the native engine has to wait, and only until it reports for the first time.
   * That first report is proof the player exists: the plugin's `seek` and its `play` are both
   * handed to the same player, and the plugin answers a call made before it is built by resolving
   * without doing anything at all.
   */
  function canSeek() {
    return !nativeEngine() || playerLive
  }

  /**
   * Move the playhead, and say whether the seek reached a player.
   *
   * The answer is what the callers that must not lose a seek key off - an automatic skip of the
   * segment the viewer is already inside, and the viewer's own press of the offer to skip. A seek
   * the native plugin drops because no player exists yet is not a seek: the caller leaves its
   * record of the segment alone and asks again.
   */
  function seekTo(seconds: number, quiet = false): boolean {
    const video = videoRef.current
    if (!request) return false
    // A viewer's seek brings the bar up to show where it landed. A skip the player makes by
    // itself does not: the picture is meant to keep the whole screen after a handoff.
    if (!quiet) wake()
    setEnded(false)
    const next = Math.max(0, seconds)
    seekedToStart.current = next < 3
    // A transcoded stream is opened at the point playback resumes from, so the element's own
    // timeline begins there rather than at zero: a position in the title's seconds has to be read
    // against that offset before it is handed to the player. Without it, a seek in a resumed
    // stream landed the offset too far along, and the position reported afterwards was wrong for
    // the same reason - a title picked up at 40:00 moved almost 40 minutes further per press of
    // Forward. The native plugin's seek is told the same thing, which it was already. A chained
    // episode has its own zero instead of the stream's offset.
    const base = baseRef.current
    const mode = chainMode.current ?? plan?.mode
    if (nativeEngine()) {
      if (!canSeek()) return false
      // A native transcode has the same shape as the browser one: the playlist only holds what
      // the server has encoded since the point it was opened. A target before that point or past
      // the encoded edge is clamped by the player to somewhere else (or to its own end), so the
      // picture sits frozen. A fresh request from the target is the reliable answer.
      if (mode === "hls" && !liveTv && !chainMode.current) {
        const encodedEnd = base + nativeStreamSeconds.current
        const beforeStart = next < base - 2
        const pastEncoded = nativeStreamSeconds.current > 0 && next > encodedEnd - 2
        if (beforeStart || pastEncoded) {
          setLoading(true)
          setBuffering(true)
          positionRef.current = next
          setPosition(next)
          requestTarget()
          setRequest({ ...request, startTicks: secondsToTicks(next), forceTranscode: true, nonce: request.nonce + 1 })
          return true
        }
      }
      positionRef.current = next
      setPosition(next)
      ignoreNativeFailure(nativePlayer.seek({ seconds: Math.max(0, next - base) }))
      return true
    }
    if (!video) return false
    // A transcode is encoded forward from the point it was opened. Its growing playlist can be
    // played and sought inside, but a target before that point or past what the server has
    // encoded yet is not on the element's timeline at all: the element would clamp the seek to its
    // current end and the picture would sit there. Asking the server for the title from the target
    // is the reliable answer, and it is the same request the restart uses. It costs a short
    // re-buffer; the alternative is a seek that silently lands somewhere else.
    if (mode === "hls" && !liveTv) {
      const reachable = Number.isFinite(video.duration) && video.duration > 0 ? base + video.duration : Number.POSITIVE_INFINITY
      const beforeStart = next < base - 2
      const pastEncoded = next > reachable - 2
      if (beforeStart || pastEncoded) {
        setLoading(true)
        setBuffering(true)
        positionRef.current = next
        setPosition(next)
        requestTarget()
        setRequest({ ...request, startTicks: secondsToTicks(next), forceTranscode: true, nonce: request.nonce + 1 })
        return true
      }
    }
    if (Number.isFinite(video.duration) && video.duration > 0) {
      const local = Math.max(0, Math.min(next - base, video.duration))
      video.currentTime = local
      setPosition(base + local)
      return true
    }
    const ticks = secondsToTicks(next)
    if (mode === "hls") {
      requestTarget()
      setRequest({ ...request, startTicks: ticks, forceTranscode: true, nonce: request.nonce + 1 })
      return true
    }
    video.currentTime = next
    setPosition(next)
    return true
  }

  /**
   * An automatic skip that leaves the picture frozen is put right.
   *
   * A seek into a part of a transcode the server has not written yet, or onto a point the decoder
   * cannot start from, can leave the player waiting for data that never comes while the playhead
   * sits where the skip put it. A few seconds after the skip the playhead is checked: if it has not
   * moved, the player is nudged and told to play; if it still has not moved, the title is opened
   * again at the skip's own target, which is the same request a long seek makes.
   */
  function watchSkip(target: number) {
    window.clearTimeout(skipWatch.current)
    let attempt = 0
    // A seek lands on the keyframe nearest the target, which can be several seconds short of it, so
    // a picture that is running is not always past the target yet. It is read twice and counts as
    // running if the playhead advanced between the two reads.
    let from = 0
    const sample = () => {
      from = positionRef.current
      skipWatch.current = window.setTimeout(check, 2000)
    }
    const check = () => {
      // The viewer paused, or the picture is running: nothing to mend.
      if (pausedRef.current || positionRef.current - target > 0.8 || positionRef.current - from > 0.8) return
      attempt += 1
      if (attempt === 1) {
        const video = videoRef.current
        if (nativeEngine()) {
          ignoreNativeFailure(nativePlayer.seek({ seconds: Math.max(0, target - baseRef.current) + 0.1 }))
          ignoreNativeFailure(nativePlayer.resume())
        } else if (video) {
          try {
            video.currentTime = video.currentTime + 0.1
          } catch {
            // A element that cannot be moved is reopened below.
          }
          void video.play().catch(() => undefined)
        }
      } else {
        requestTarget()
        setRequest((current) =>
          current
            ? { ...current, startTicks: secondsToTicks(target), forceTranscode: true, nonce: current.nonce + 1 }
            : current,
        )
        return
      }
      skipWatch.current = window.setTimeout(sample, 3000)
    }
    skipWatch.current = window.setTimeout(sample, 3000)
  }

  function chooseSubtitle(index: number | null, burn: boolean) {
    const video = videoRef.current
    setSubtitleIndex(index)
    closeMenus()
    if (nativeEngine()) {
      if (index == null) {
        // Nothing on the picture is a track to switch off. A subtitle burned into the stream has
        // to be asked for again without it, the way the browser path does; a track that is merely
        // selected is deselected, which needs no new media item and so no stutter in the picture.
        if (request?.burnSubtitle) {
          requestTarget()
          setRequest({
            ...request,
            subtitleStreamIndex: null,
            burnSubtitle: false,
            forceTranscode: false,
            startTicks: secondsToTicks(positionRef.current),
            nonce: request.nonce + 1,
          })
          return
        }
        ignoreNativeFailure(nativePlayer.selectText({ ordinal: -1 }))
        return
      }
      const choice = plan?.subtitles.find((subtitle) => subtitle.index === index)
      const ordinal = plan?.subtitles.findIndex((subtitle) => subtitle.index === index) ?? -1
      if (!burn && choice?.src) {
        // A subtitle rebuild replaces the media item, and the queued episode with it.
        queuedEpisode.current = null
        queuedPlan.current = null
        queuedStart.current = 0
        ignoreNativeFailure(nativePlayer.subtitle({ url: choice.src }))
        return
      }
      void nativePlayer.selectText({ ordinal }).then((result) => {
        if (result.selected || !burn || !request) return
        setRequest({
          ...request,
          subtitleStreamIndex: index,
          burnSubtitle: true,
          forceTranscode: true,
          startTicks: secondsToTicks(positionRef.current),
          nonce: request.nonce + 1,
        })
      }).catch(() => undefined)
      return
    }
    if (!burn && video) {
      for (let track = 0; track < video.textTracks.length; track += 1) {
        video.textTracks[track].mode = index != null && plan?.subtitles.filter((subtitle) => subtitle.src)[track]?.index === index ? "showing" : "disabled"
      }
      if (request?.burnSubtitle) {
        setRequest({
          ...request,
          subtitleStreamIndex: null,
          burnSubtitle: false,
          forceTranscode: false,
          startTicks: secondsToTicks(positionRef.current),
          nonce: request.nonce + 1,
        })
      }
      return
    }
    if (!request) return
    requestTarget()
    setRequest({
      ...request,
      subtitleStreamIndex: index,
      burnSubtitle: burn && index != null,
      forceTranscode: burn && index != null,
      startTicks: secondsToTicks(positionRef.current),
      nonce: request.nonce + 1,
    })
  }

  function chooseAudio(index: number) {
    if (!request) return
    setSelectedAudio(index)
    closeMenus()
    if (nativeEngine()) return
    requestTarget()
    setRequest({
      ...request,
      audioStreamIndex: index,
      startTicks: secondsToTicks(positionRef.current),
      nonce: request.nonce + 1,
    })
  }

  function focusControl(node: HTMLElement | null) {
    if (!node) return
    // A bar that is fading back in is inert for the commit the key that woke it belongs to, and
    // the browser refuses focus inside it: the ring would land on a control that does not have
    // the focus. Hold it; the effect above takes it once the bar can accept it.
    if (node.closest("[inert]")) {
      pendingFocus.current = node
      return
    }
    pendingFocus.current = null
    applyFocus(node)
  }

  function applyFocus(node: HTMLElement) {
    if (!node.isConnected) return
    rootRef.current?.querySelectorAll(".dpad-focus").forEach((el) => el.classList.remove("dpad-focus"))
    node.classList.add("dpad-focus")
    // `preventScroll` keeps the page behind the player still; the popup is scrolled by hand
    // because it is the one thing that is allowed to move, and focus must stay visible in it.
    node.focus({ preventScroll: true })
    revealMenuOption(node)
  }

  function controlRows() {
    const pick = (selector: string) =>
      [...(rootRef.current?.querySelectorAll<HTMLElement>(selector) || [])].filter(
        (el) => el.getClientRects().length > 0 && !(el instanceof HTMLButtonElement && el.disabled),
      )
    // The bottom bar is one line, but it is walked as rows: the error retry, the timeline, the
    // transport buttons, the audio/subtitle/autoplay/chapter/playback chips and the skip offer.
    // Down reaches the chips from any transport button, and moveAcross carries on from the end of
    // one row into the next, so the whole bar is one walk whichever way the viewer goes.
    return [
      pick(".error-panel button"),
      pick(".seek-row input"),
      pick(".transport-primary button"),
      pick(".transport-secondary button"),
      pick(".skip-prompt"),
    ].filter((row) => row.length > 0)
  }

  function moveRow(from: HTMLElement, delta: number) {
    const rows = controlRows()
    const rowIndex = rows.findIndex((row) => row.includes(from))
    if (rowIndex < 0) {
      focusControl((delta > 0 ? rows[0] : rows[rows.length - 1])?.[0] || null)
      return
    }
    const nextRow = rows[rowIndex + delta]
    if (!nextRow) return
    const index = rows[rowIndex].indexOf(from)
    focusControl(nextRow[Math.min(index, nextRow.length - 1)] || null)
  }

  function moveAcross(from: HTMLElement, delta: number) {
    const rows = controlRows()
    const rowIndex = rows.findIndex((entry) => entry.includes(from))
    if (rowIndex < 0) return
    const row = rows[rowIndex]
    const next = row[row.indexOf(from) + delta]
    if (next) {
      focusControl(next)
      return
    }
    // The end of a row is not the end of the bar: Right carries on into the first control of
    // the next row and Left back into the last control of the previous one.
    const beyond = rows[rowIndex + (delta > 0 ? 1 : -1)]
    if (beyond) focusControl(beyond[delta > 0 ? 0 : beyond.length - 1] || null)
  }

  function changeVolume(delta: number) {
    const base = muted ? 0 : volume
    const value = Math.min(1, Math.max(0, Math.round((base + delta) * 20) / 20))
    setVolume(value)
    setMuted(value === 0)
  }

  function nudge(direction: "back" | "forward") {
    const seconds = direction === "back" ? prefs.skipBack : prefs.skipForward
    const delta = direction === "back" ? -seconds : seconds
    // Presses that come close together add up to one seek: each press used to start its own, and a
    // transcode asked to restart several times in a second is what froze or blacked the picture.
    // The target is also kept short of the end, where there is nothing left to play.
    const from = pendingSeek.current ?? positionRef.current
    const next = Math.max(0, duration > 0 ? Math.min(from + delta, duration - 3) : from + delta)
    pendingSeek.current = next
    setSeekFlash({ direction, seconds })
    window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => setSeekFlash(null), 900)
    showSeekPreview(next)
    window.clearTimeout(seekTimer.current)
    seekTimer.current = window.setTimeout(() => {
      const target = pendingSeek.current
      pendingSeek.current = null
      if (target == null) return
      if (seekTo(target)) watchSkip(target)
    }, 350)
  }

  function openMenu(name: MenuName, opener?: HTMLElement | null) {
    // A submenu belongs to the Playback menu. Back returns to that menu before it closes the
    // whole popup, so a viewer who opened Quality is not dropped behind the player by one press.
    if (SUBMENUS.has(name)) {
      setMenuStack((stack) => {
        const base = stack[stack.length - 1] === "playback" ? stack : ["playback" as MenuName]
        return base.includes(name) ? base : [...base, name]
      })
      wake()
      return
    }
    // The control that opened the popup is the one Back and selection return to. The caller
    // passes its own button, which is the chip even when a pointer click did not focus it.
    const node = opener || (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    if (node) menuButton.current = node
    if (menu === name) {
      closeMenu()
      wake()
      return
    }
    setMenuStack([name])
    wake()
  }

  /**
   * Close the current popup: a submenu goes back to Playback, and the last one closes the popup.
   *
   * The focus move waits for the menu to leave the tree: moving it here would land on a control
   * the popup is still covering, and a selection that changes the playback plan can unmount the
   * chip itself, in which case the transport is the safer place to leave the remote.
   */
  function closeMenu() {
    if (menuStack.length > 1) {
      restoreMenu.current = false
      setMenuStack((stack) => stack.slice(0, -1))
      return
    }
    restoreMenu.current = true
    setMenuStack([])
  }

  /** Close every popup, as a selection or an action that changes the picture does. */
  function closeMenus() {
    restoreMenu.current = true
    setMenuStack([])
  }

  function onKey(event: ReactKeyboardEvent) {
    const key = remoteKey(event)
    const target = event.target as HTMLElement
    if (menu) {
      // The popup owns every press while it is open. Up and Down walk its rows and stop at the
      // ends rather than moving into the player behind it; Left and Right and Tab are spent in
      // the popup, so the focus cannot slip behind it; OK reaches the focused row's own click.
      const options = menuOptions(rootRef.current)
      if (key === "ArrowUp" || key === "ArrowDown") {
        event.preventDefault()
        event.stopPropagation()
        const next = menuStep(options, focusedMenuOption(options), key)
        if (next) focusControl(next)
        wake()
        return
      }
      if (key === "ArrowLeft" || key === "ArrowRight" || key === "Tab") {
        event.preventDefault()
        event.stopPropagation()
        wake()
        return
      }
      if (key === "Enter") {
        // OK activates the row itself. The browser usually turns Enter into a click on a focused
        // button, but some television WebViews deliver the remote's OK only as a key: clicking the
        // row here makes the press work on both, and preventDefault keeps it from firing twice.
        event.preventDefault()
        event.stopPropagation()
        const current = focusedMenuOption(options)
        if (current) current.click()
        else {
          const start = menuStart(options)
          if (start) focusControl(start)
        }
        wake()
        return
      }
      wake()
      return
    }
    const overlay = target.closest(".skip-prompt, .error-panel")
    if ((key === "ArrowLeft" || key === "ArrowRight") && overlay) {
      event.preventDefault()
      const current = target.closest("button")
      if (current instanceof HTMLElement) moveAcross(current, key === "ArrowRight" ? 1 : -1)
      return
    }
    if (!showChrome) {
      if (key === "ArrowUp") {
        event.preventDefault()
        wake()
        focusControl(rootRef.current?.querySelector<HTMLElement>(".seek-row input") || null)
        return
      }
      if (key === "Enter") {
        event.preventDefault()
        // Wholphin's "Pause with one click": one press stops the picture instead of only
        // opening the bar. The bar is drawn either way, because a paused player always shows
        // its controls, and the play button takes focus so the next press starts again.
        if (prefs.pauseWithOneClick) toggle()
        else wake()
        focusControl(rootRef.current?.querySelector<HTMLElement>(".transport-primary .transport-play") || null)
        return
      }
      if (key === "ArrowLeft" || key === "ArrowRight") {
        event.preventDefault()
        nudge(key === "ArrowLeft" ? "back" : "forward")
        return
      }
      if (key === " " || key === "k") {
        event.preventDefault()
        toggle()
        return
      }
    }
    // The same fallback for every control outside a menu: a remote's OK is a press on the focused
    // button. Inputs keep their own Enter (the timeline toggles playback below).
    if (key === "Enter" && !target.closest("input, textarea, select")) {
      const button = target.closest("button")
      if (button instanceof HTMLElement) {
        event.preventDefault()
        button.click()
        wake()
        return
      }
    }
    const onTimeline = Boolean(target.closest(".seek-row"))
    const onVolume = Boolean(target.closest(".volume-pop"))
    const onVolumeButton = Boolean(target.closest(".volume-pop button"))
    const onTransport = Boolean(target.closest(".transport, .seek-row"))
    // The volume control sits in the middle of the bar, so it cannot keep Left and Right to
    // itself: doing that is what made the subtitle, audio, speed and chapter chips at the end
    // of the bar unreachable. The button steps the level with Up and Down instead (its popup
    // is drawn above it), and Left and Right walk on along the bar to the chips. The slider
    // itself still answers Left and Right, which is what its shape promises.
    if (onVolumeButton && (key === "ArrowUp" || key === "ArrowDown")) {
      event.preventDefault()
      changeVolume(key === "ArrowUp" ? 0.05 : -0.05)
      wake()
      return
    }
    if ((key === "ArrowLeft" || key === "ArrowRight") && onVolume && !onVolumeButton) {
      event.preventDefault()
      changeVolume(key === "ArrowRight" ? 0.05 : -0.05)
      wake()
      return
    }
    if ((key === "ArrowLeft" || key === "ArrowRight") && onTimeline) {
      event.preventDefault()
      nudge(key === "ArrowLeft" ? "back" : "forward")
      return
    }
    if ((key === "ArrowLeft" || key === "ArrowRight") && onTransport) {
      event.preventDefault()
      const current = target.closest("button")
      if (current instanceof HTMLElement) moveAcross(current, key === "ArrowRight" ? 1 : -1)
      wake()
      return
    }
    if ((key === "ArrowLeft" || key === "ArrowRight") && !overlay) {
      event.preventDefault()
      nudge(key === "ArrowLeft" ? "back" : "forward")
      return
    }
    if (key === "ArrowUp" || key === "ArrowDown") {
      event.preventDefault()
      wake()
      const current = target.closest(".volume-pop")?.querySelector("button") || target.closest("button, input")
      if (current instanceof HTMLElement && (onTransport || overlay)) moveRow(current, key === "ArrowDown" ? 1 : -1)
      else if (key === "ArrowUp") focusControl(rootRef.current?.querySelector<HTMLElement>(".seek-row input") || null)
      else focusControl(rootRef.current?.querySelector<HTMLElement>(".transport-primary .transport-play") || null)
      return
    }
    if ((key === " " || key === "k") && !target.closest("button")) {
      event.preventDefault()
      toggle()
      return
    }
    if (key === "Enter" && onTimeline) {
      event.preventDefault()
      toggle()
      return
    }
    if (key === "f") {
      event.preventDefault()
      void toggleFullscreen()
    } else if (event.key === "m") {
      setMuted((value) => !value)
    }
  }

  function toggleFullscreen() {
    const node = rootRef.current
    if (!node) return
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => setPlayerNotice("Fullscreen could not be closed."))
      return
    }
    if (!node.requestFullscreen) {
      setPlayerNotice("This browser does not support fullscreen.")
      return
    }
    void node.requestFullscreen().catch(() => setPlayerNotice("Fullscreen is not available in this browser."))
  }

  function skipSegment(segment: MediaSegment) {
    const key = segmentKey(segment)
    // A press that lands before the player can take it is not a skip either: the offer stays up and
    // the viewer's next press takes it, which is the same rule the automatic skip waits on.
    if (!seekTo(segmentEnd(segment) + 0.15)) return
    dismissed.current.add(key)
    autoSkipped.current.add(key)
    setPromptId(null)
  }

  const shown = scrub ?? seekPreview?.seconds ?? position
  const pct = duration > 0 ? Math.min(100, (shown / duration) * 100) : 0
  const prompt = segments.find((segment) => segmentKey(segment) === promptId) || null
  const trick = item ? pickTrickplay(item, plan?.mediaSourceId) : null
  const showChrome = chrome || paused || ended || Boolean(error)
  const artwork = item ? backdropSrc(item) || primarySrc(item, 1200) : null
  // An episode's own still, not the series backdrop, so the chrome's picture changes with the
  // episode. It is offered only when the chrome is up; the picture itself remains on the video.
  const chromeArt = item?.Type === "Episode" ? primarySrc(item, 480) || backdropSrc(item) : null
  const audioOnly = item?.Type === "Audio"
  const modeLabel = plan?.mode === "hls" ? "Transcoding" : plan?.mode === "remux" ? "Direct stream" : plan ? "Direct play" : ""
  const showFullscreen = !Capacitor.isNativePlatform() && document.fullscreenEnabled
  const audioIndex = selectedAudio ?? request?.audioStreamIndex ?? plan?.defaultAudioIndex ?? plan?.audio[0]?.index
  const showBufferSpinner = loading || (!liveTv && buffering && !paused && !error)
  const volumeLevel = muted ? 0 : volume
  // What the chrome names while it is up: the kind of thing playing in small caps, then its name,
  // then the one line that says which one it is - the episode's code and title, or a film's year
  // and certificate. Every part of it is the item's own data, so nothing is stated that the server
  // did not say.
  const kindLabel = prelude
    ? "Trailer"
    : item?.Type === "Episode"
      ? episodeCode(item) || "Episode"
      : item?.Type === "Audio"
        ? "Music"
        : liveTv
          ? "Live TV"
          : "Movie"
  const heading = prelude
    ? item?.Name || "Trailer"
    : item?.Type === "Episode"
      ? item.SeriesName || item.Name || ""
      : item?.Name || ""
  const subline =
    prelude || !item
      ? ""
      : item.Type === "Episode"
        ? item.Name || ""
        : [item.ProductionYear ? String(item.ProductionYear) : "", item.OfficialRating || ""]
            .filter(Boolean)
            .join("  ·  ")
  const quality = request?.maxBitrate ?? prefs.maxBitrate
  const qualityLabel = plan?.supportsTranscoding === false ? "Source" : qualityName(quality)
  const qualityAvailable = !liveTv && plan?.supportsTranscoding !== false
  const qualityChoices =
    plan?.supportsTranscoding === false ? QUALITY_CHOICES.filter((choice) => choice.value === AUTO_BITRATE) : QUALITY_CHOICES
  const repeatLabel = REPEAT_CHOICES.find((choice) => choice.value === prefs.repeat)?.label || "None"
  // Original pixels are a browser picture: the native surface has no intrinsic pixel size to sit
  // at. A television that somehow saved that choice falls back to Auto rather than lying in its menu.
  const aspect = nativeEngine() && prefs.aspect === "original" ? "auto" : prefs.aspect
  const aspectLabel = ASPECT_CHOICES.find((choice) => choice.value === aspect)?.label || "Auto"
  const aspectClass = aspect === "16:9" ? "aspect-wide" : `aspect-${aspect}`
  const aspectChoices = nativeEngine() ? ASPECT_CHOICES.filter((choice) => choice.value !== "original") : ASPECT_CHOICES
  const sourceInfo = plan?.media
  const sourceResolution = sourceInfo?.width && sourceInfo.height ? `${sourceInfo.width} × ${sourceInfo.height}` : "Unknown"
  const sourceVideoCodec = sourceInfo?.videoCodec
    ? [sourceInfo.videoCodec.toUpperCase(), sourceInfo.videoRange].filter(Boolean).join("  ·  ")
    : "Unknown"
  const sourceAudioCodec = sourceInfo?.audioCodec
    ? [sourceInfo.audioCodec.toUpperCase(), sourceInfo.audioChannels ? `${sourceInfo.audioChannels} channels` : "", sourceInfo.audioLanguage]
        .filter(Boolean)
        .join("  ·  ")
    : "Unknown"
  const sourceBitrate = formatBitrate(sourceInfo?.bitrate)
  // The server's master playlist is a growing media playlist, so it carries no variant tags. Its
  // request names the output codecs, however, and that is what the server is actually sending.
  // An HLS master that does carry variants (streamInfo) is more precise still.
  const transcodeParams = plan?.mode === "hls" ? new URL(plan.url, window.location.href).searchParams : null
  const transcodeVideo = transcodeParams?.get("VideoCodec") || (plan?.mode === "hls" ? "h264" : "")
  const transcodeAudio = transcodeParams?.get("AudioCodec") || (plan?.mode === "hls" ? "aac" : "")
  const maxWidth = Number(transcodeParams?.get("MaxWidth") || 0)
  const maxHeight = Number(transcodeParams?.get("MaxHeight") || 0)
  const transcodeResolution =
    maxWidth && maxHeight && sourceInfo?.width && sourceInfo.height && (sourceInfo.width > maxWidth || sourceInfo.height > maxHeight)
      ? `${maxWidth} × ${maxHeight}`
      : sourceResolution
  const streamResolution = streamInfo?.width && streamInfo.height ? `${streamInfo.width} × ${streamInfo.height}` : transcodeResolution
  const streamVideoCodec = streamInfo?.videoCodec ? codecLabel(streamInfo.videoCodec) : transcodeVideo ? codecLabel(transcodeVideo) : sourceVideoCodec
  const streamAudioCodec = streamInfo?.audioCodec ? codecLabel(streamInfo.audioCodec) : transcodeAudio ? codecLabel(transcodeAudio) : sourceAudioCodec
  const streamBitrate = formatBitrate(
    streamInfo?.bitrate || (plan?.mode === "hls" ? undefined : sourceInfo?.bitrate),
  )
  const bufferState = loading ? "Starting" : buffering ? "Filling the buffer" : ready ? "Ready" : "Waiting"
  return (
    <div
      // `idle` is the picture with nothing over it: the pointer goes with the controls, so a
      // television with a mouse attached does not keep an arrow parked in the corner of a film.
      className={`player cue-${prefs.subtitleSize} ${aspectClass}${showChrome ? "" : " idle"}`}
      ref={rootRef}
      tabIndex={0}
      onKeyDownCapture={onKey}
      onMouseMove={wake}
      onClick={(event) => {
        if (event.target === videoRef.current) toggle()
      }}
    >
      <video key={id} ref={videoRef} playsInline preload="auto" muted={muted}>
        {!trailerPlayback &&
          plan?.subtitles
            .filter((subtitle) => subtitle.src)
            .map((subtitle) => (
              <track key={`${id}-${subtitle.index}`} kind="subtitles" label={subtitle.label} srcLang={subtitle.label} src={subtitle.src} />
            ))}
      </video>
      {audioOnly && artwork && <img className="player-art" src={artwork} alt="" />}
      {(showBufferSpinner) && (
        <div className="player-center">
          <Loading label={loading ? "Starting playback" : "Buffering"} />
        </div>
      )}
      {ready && paused && !loading && !ended && !error && (
        <button className="center-play" type="button" onClick={toggle} aria-label="Play">
          <PlayIcon size={28} />
        </button>
      )}
      {playerNotice && (
        <p className="player-notice" role="status">{playerNotice}</p>
      )}
      {episodeToast && (
        <p className="episode-toast" role="status">{episodeToast}</p>
      )}
      {error && (
        <div className="player-center">
          <div className="panel narrow error-panel">
            <p>{error}</p>
            <button className="btn btn-primary" type="button" onClick={retryPlayback}>
              Try again
            </button>
          </div>
        </div>
      )}
      {prelude && (
        <button className="btn btn-primary skip-prompt" type="button" onClick={() => setPrelude(null)}>
          Skip trailer
        </button>
      )}
      {prompt && !prelude && !ended && (
        <button className="btn btn-primary skip-prompt" type="button" onClick={() => skipSegment(prompt)}>
          {segmentLabel(prompt.Type)}
        </button>
      )}
      {seekFlash && (
        <div className="seek-flash" aria-hidden="true">
          {seekFlash.direction === "back" ? <RewindIcon size={32} /> : <ForwardIcon size={32} />}
          <span>{seekFlash.seconds} seconds</span>
        </div>
      )}
      <div
        className={showChrome ? "chrome" : "chrome hidden"}
        ref={chromeRef}
        // The chrome fades out rather than unmounting, so without this its transport buttons and
        // its seek bar stay in the remote's reach while nothing is drawn: a press would move the
        // focus ring onto a control the viewer cannot see. `inert` is what the navigation engine
        // already skips, and the browser blurs anything inside it.
        inert={!showChrome}
      >
        <div className="chrome-top">
          {/* Leaving is a control, not a hidden gesture: the remote's Back still works from
              anywhere, and this is the same exit for a pointer. */}
          <button
            className="player-back"
            type="button"
            onClick={leave}
            aria-label="Back"
          >
            <ChevronIcon size={22} direction="left" />
          </button>
          {chromeArt && <img className="chrome-art" src={chromeArt} alt="" />}
          <div className="chrome-title">
            <p className="player-eyebrow">{kindLabel}</p>
            <h1>{heading}</h1>
            {subline && <p className="player-subtitle">{subline}</p>}
          </div>
          {modeLabel && <span className="mode-pill">{modeLabel}</span>}
        </div>
        <div className="chrome-bottom">
          <div className="seek-row">
            <span className="seek-time">{formatClock(shown)}</span>
            <div className={seekFocused ? "seek-wrap is-focused" : "seek-wrap"}>
              {trick && item && seekPreview && (
                <div className={seekPreview.remote ? "trickplay remote" : "trickplay"} style={seekPreview.remote ? undefined : { left: `${seekPreview.ratio * 100}%` }}>
                  <TrickFrame itemId={item.Id} mediaSourceId={trick.sourceId} info={trick.info} sheetWidth={trick.width} seconds={seekPreview.seconds} frame={seekPreview.remote ? 420 : 220} />
                  {seekPreview.remote && <p className="trickplay-time">{formatClock(seekPreview.seconds)}{chapterName(item.Chapters, seekPreview.seconds) ? `  ·  ${chapterName(item.Chapters, seekPreview.seconds)}` : ""}</p>}
                </div>
              )}
              <input
                type="range"
                min={0}
                max={duration || 0}
                step={1}
                value={Math.min(shown, duration || 0)}
                aria-label="Seek"
                aria-valuetext={duration ? `${formatClock(shown)} of ${formatClock(duration)}` : undefined}
                disabled={!duration}
                style={{
                  background: `linear-gradient(to right, var(--accent) 0%, var(--accent) ${pct}%, rgba(246,242,233,0.22) ${pct}%)`,
                }}
                onChange={(event) => setScrub(Number(event.target.value))}
                onPointerMove={(event) => {
                  if (!duration) return
                  const rect = event.currentTarget.getBoundingClientRect()
                  const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
                  setSeekPreview({ seconds: ratio * duration, ratio, remote: false })
                }}
                onPointerLeave={() => setSeekPreview(null)}
                onPointerUp={(event) => {
                  const value = Number((event.target as HTMLInputElement).value)
                  setScrub(null)
                  setSeekPreview(null)
                  seekTo(value)
                }}
                onFocus={(event) => {
                  setSeekFocused(true)
                  event.currentTarget.classList.add("dpad-focus")
                }}
                onBlur={(event) => {
                  setSeekFocused(false)
                  setScrub(null)
                  setSeekPreview(null)
                  event.currentTarget.classList.remove("dpad-focus")
                }}
              />
            </div>
            <span className="seek-time end" title={duration ? `Total ${formatClock(duration)}` : undefined}>
              {liveTv ? "Live" : duration ? `-${formatClock(Math.max(0, duration - shown))}` : "--:--"}
            </span>
          </div>
          <div className="transport">
            <div className="transport-primary">
              {item?.Type === "Episode" && (
                <button className="transport-btn" type="button" disabled={!previous} onClick={() => goToEpisode(previous)} aria-label="Previous episode" onFocus={(event) => event.currentTarget.classList.add("dpad-focus")} onBlur={(event) => event.currentTarget.classList.remove("dpad-focus")}>
                  <PreviousEpisodeIcon />
                </button>
              )}
              <button className="transport-btn" type="button" onClick={() => nudge("back")} aria-label={`Rewind ${prefs.skipBack} seconds`} onFocus={(event) => event.currentTarget.classList.add("dpad-focus")} onBlur={(event) => event.currentTarget.classList.remove("dpad-focus")}>
                <RewindIcon />
                <span className="transport-step">{prefs.skipBack}</span>
              </button>
              <button className="transport-btn transport-play" type="button" onClick={toggle} aria-label={paused ? "Play" : "Pause"} onFocus={(event) => event.currentTarget.classList.add("dpad-focus")} onBlur={(event) => event.currentTarget.classList.remove("dpad-focus")}>
                {paused ? <PlayIcon size={30} /> : <PauseIcon size={30} />}
              </button>
              <button className="transport-btn" type="button" onClick={() => nudge("forward")} aria-label={`Forward ${prefs.skipForward} seconds`} onFocus={(event) => event.currentTarget.classList.add("dpad-focus")} onBlur={(event) => event.currentTarget.classList.remove("dpad-focus")}>
                <ForwardIcon />
                <span className="transport-step">{prefs.skipForward}</span>
              </button>
              {item?.Type === "Episode" && (
                <button className="transport-btn" type="button" disabled={!following} onClick={() => goToEpisode(following)} aria-label="Next episode" onFocus={(event) => event.currentTarget.classList.add("dpad-focus")} onBlur={(event) => event.currentTarget.classList.remove("dpad-focus")}>
                  <NextEpisodeIcon />
                </button>
              )}
              <div className={volumeOpen ? "volume-pop open" : "volume-pop"}>
                <button
                  className="transport-btn"
                  type="button"
                  aria-label={muted || volume === 0 ? "Unmute" : "Volume"}
                  onClick={() => setMuted((value) => !value)}
                  onFocus={(event) => {
                    setVolumeOpen(true)
                    event.currentTarget.classList.add("dpad-focus")
                  }}
                  onBlur={(event) => {
                    event.currentTarget.classList.remove("dpad-focus")
                    const next = event.relatedTarget
                    if (!(next instanceof Node) || !event.currentTarget.parentElement?.contains(next)) setVolumeOpen(false)
                  }}
                >
                  <VolumeIcon muted={muted || volume === 0} size={26} />
                </button>
                <div className="volume-slider">
                  <span>{Math.round(volumeLevel * 100)}</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={volumeLevel}
                    aria-label="Volume"
                    onChange={(event) => {
                      const value = Number(event.target.value)
                      setVolume(value)
                      setMuted(value === 0)
                    }}
                    onBlur={() => setVolumeOpen(false)}
                  />
                </div>
              </div>
            </div>
            <div className="transport-secondary">
              {activeSegment && activeMode !== "off" && (
                <button className="transport-chip" type="button" onClick={() => skipSegment(activeSegment)} onFocus={(event) => event.currentTarget.classList.add("dpad-focus")} onBlur={(event) => event.currentTarget.classList.remove("dpad-focus")}>
                  {segmentLabel(activeSegment.Type)}
                </button>
              )}
              {plan && plan.audio.length > 1 && (
                <button className="transport-chip" type="button" onClick={(event) => openMenu("audio", event.currentTarget)} onFocus={(event) => event.currentTarget.classList.add("dpad-focus")} onBlur={(event) => event.currentTarget.classList.remove("dpad-focus")}>
                  <AudioIcon />
                  Audio
                </button>
              )}
              {!trailerPlayback && plan && plan.subtitles.length > 0 && (
                <button className={subtitleIndex == null ? "transport-chip" : "transport-chip is-on"} type="button" onClick={(event) => openMenu("subs", event.currentTarget)} onFocus={(event) => event.currentTarget.classList.add("dpad-focus")} onBlur={(event) => event.currentTarget.classList.remove("dpad-focus")}>
                  <CaptionsIcon />
                  Subtitles
                </button>
              )}
              {item?.Type === "Episode" && item.SeriesId && (
                <button
                  className={prefs.autoplayNext ? "transport-chip is-on" : "transport-chip"}
                  type="button"
                  aria-pressed={prefs.autoplayNext}
                  onClick={() => setPrefs({ autoplayNext: !prefs.autoplayNext })}
                  onFocus={(event) => event.currentTarget.classList.add("dpad-focus")}
                  onBlur={(event) => event.currentTarget.classList.remove("dpad-focus")}
                >
                  Autoplay
                </button>
              )}
              <button className="transport-chip" type="button" onClick={(event) => openMenu("playback", event.currentTarget)} onFocus={(event) => event.currentTarget.classList.add("dpad-focus")} onBlur={(event) => event.currentTarget.classList.remove("dpad-focus")}>
                <SettingsIcon />
                Playback
              </button>
              {item?.Chapters && item.Chapters.length > 0 && (
                <button className="transport-chip" type="button" onClick={(event) => openMenu("chapters", event.currentTarget)} onFocus={(event) => event.currentTarget.classList.add("dpad-focus")} onBlur={(event) => event.currentTarget.classList.remove("dpad-focus")}>
                  <ChaptersIcon />
                  Chapters
                </button>
              )}
              {showFullscreen && (
                <button className="transport-btn transport-icon" type="button" onClick={() => void toggleFullscreen()} aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"} onFocus={(event) => event.currentTarget.classList.add("dpad-focus")} onBlur={(event) => event.currentTarget.classList.remove("dpad-focus")}>
                  <FullscreenIcon />
                </button>
              )}
            </div>
          </div>
          {menu === "playback" && (
            <Menu title="Playback settings">
              <button className="menu-row" type="button" onClick={(event) => openMenu("aspect", event.currentTarget)}>
                <span>Aspect ratio</span><span className="menu-value">{aspectLabel}</span>
              </button>
              <button className="menu-row" type="button" onClick={(event) => openMenu("speed", event.currentTarget)}>
                <span>Playback speed</span><span className="menu-value">{rate}×</span>
              </button>
              {qualityAvailable && (
                <button className="menu-row" type="button" onClick={(event) => openMenu("quality", event.currentTarget)}>
                  <span>Quality</span><span className="menu-value">{qualityLabel}</span>
                </button>
              )}
              <button className="menu-row" type="button" onClick={(event) => openMenu("repeat", event.currentTarget)}>
                <span>Repeat</span><span className="menu-value">{repeatLabel}</span>
              </button>
              <button type="button" onClick={() => openMenu("info")}>Playback info</button>
              {!liveTv && !prelude && item && (
                <button className="menu-action" type="button" onClick={restart}>Restart from beginning</button>
              )}
            </Menu>
          )}
          {menu === "aspect" && (
            <Menu title="Aspect ratio">
              {aspectChoices.map((choice) => (
                <button key={choice.value} type="button" aria-pressed={aspect === choice.value} data-menu-current={aspect === choice.value ? "true" : undefined} onClick={() => chooseAspect(choice.value)}>
                  {choice.label}
                </button>
              ))}
            </Menu>
          )}
          {menu === "speed" && (
            <Menu title="Playback speed">
              {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((value) => (
                <button key={value} type="button" aria-pressed={value === rate} data-menu-current={value === rate ? "true" : undefined} onClick={() => { setRate(value); closeMenus() }}>
                  {value}×
                </button>
              ))}
            </Menu>
          )}
          {menu === "quality" && qualityAvailable && (
            <Menu title="Quality">
              <p className="menu-note">
                Source: {sourceResolution} · {sourceVideoCodec}{sourceBitrate ? ` · ${sourceBitrate}` : ""}. Auto sends it directly when this player can; another value caps the conversion.
              </p>
              {qualityChoices.map((choice) => (
                <button key={choice.value} type="button" aria-pressed={quality === choice.value} data-menu-current={quality === choice.value ? "true" : undefined} onClick={() => chooseQuality(choice.value)}>
                  {choice.label}
                </button>
              ))}
            </Menu>
          )}
          {menu === "repeat" && (
            <Menu title="Repeat">
              {REPEAT_CHOICES.map((choice) => (
                <button key={choice.value} type="button" aria-pressed={prefs.repeat === choice.value} data-menu-current={prefs.repeat === choice.value ? "true" : undefined} onClick={() => chooseRepeat(choice.value)}>
                  {choice.label}
                </button>
              ))}
            </Menu>
          )}
          {menu === "info" && (
            <Menu title="Playback info">
              <dl className="info-grid">
                <div><dt>Resolution</dt><dd>{streamResolution}</dd></div>
                <div><dt>Video codec</dt><dd>{streamVideoCodec}</dd></div>
                <div><dt>Audio codec</dt><dd>{streamAudioCodec}</dd></div>
                <div><dt>Bitrate</dt><dd>{streamBitrate}</dd></div>
                {plan?.mode === "hls" && sourceBitrate !== "Unknown" && (
                  <div><dt>Source bitrate</dt><dd>{sourceBitrate}</dd></div>
                )}
                <div><dt>Playback</dt><dd>{modeLabel || "Unknown"}</dd></div>
                <div><dt>Speed</dt><dd>{rate}×</dd></div>
                <div><dt>Buffer</dt><dd>{bufferState}</dd></div>
                {sourceInfo?.container && <div><dt>Source container</dt><dd>{sourceInfo.container.toUpperCase()}</dd></div>}
              </dl>
              <p className="menu-note">
                {plan?.mode === "hls" ? `This is the server's transcode. Source: ${sourceResolution} · ${sourceVideoCodec}${sourceBitrate ? ` · ${sourceBitrate}` : ""}.` : "These are the source file's own details."}
              </p>
              <button type="button" onClick={closeMenus}>Close</button>
            </Menu>
          )}
          {menu === "subs" && plan && !trailerPlayback && (
            <Menu title="Subtitles">
              <div className="cue-row">
                {(["small", "medium", "large"] as const).map((size) => (
                  <button key={size} type="button" aria-pressed={prefs.subtitleSize === size} onClick={() => setPrefs({ subtitleSize: size })}>
                    {size === "small" ? "Small" : size === "large" ? "Large" : "Medium"}
                  </button>
                ))}
              </div>
              <div className="cue-row">
                <button type="button" onClick={() => setPrefs({ subtitleRaise: Math.min(32, prefs.subtitleRaise + 4) })}>
                  Higher
                </button>
                <button type="button" onClick={() => setPrefs({ subtitleRaise: Math.max(0, prefs.subtitleRaise - 4) })}>
                  Lower
                </button>
              </div>
              {subtitleOptions(plan.subtitles, subtitleIndex).map((option) => (
                <button
                  key={option.key}
                  type="button"
                  aria-pressed={option.current}
                  data-menu-current={option.current ? "true" : undefined}
                  data-menu-default={option.index == null ? "true" : undefined}
                  onClick={() => chooseSubtitle(option.index, option.burn)}
                >
                  {option.label}
                  {option.external ? " · external" : ""}
                  {option.burn ? " · burn in" : ""}
                </button>
              ))}
              {item && (item.Type === "Movie" || item.Type === "Episode") && (
                <button type="button" onClick={() => setFindingSubtitles(true)}>
                  Find more subtitles…
                </button>
              )}
            </Menu>
          )}
          {menu === "audio" && plan && (
            <Menu title="Audio">
              {audioOptions(plan.audio, audioIndex).map((option) => (
                <button
                  key={option.key}
                  type="button"
                  aria-pressed={option.current}
                  data-menu-current={option.current ? "true" : undefined}
                  onClick={() => chooseAudio(option.index)}
                >
                  {option.label}
                </button>
              ))}
            </Menu>
          )}
          {menu === "chapters" && item?.Chapters && (
            <Menu title="Chapters">
              {item.Chapters.map((chapter, index) => (
                <button key={`${chapter.Name}-${index}`} type="button" onClick={() => { closeMenu(); seekTo(ticksToSeconds(chapter.StartPositionTicks || 0)) }}>
                  {chapterLabel(chapter, index)}
                </button>
              ))}
            </Menu>
          )}
        </div>
      </div>
      {findingSubtitles && item && <SubtitleFinder item={item} inline onClose={() => setFindingSubtitles(false)} />}
      </div>
  )
}

function chapterName(chapters: Chapter[] | undefined, seconds: number) {
  let name = ""
  for (const chapter of chapters || []) {
    if (ticksToSeconds(chapter.StartPositionTicks || 0) <= seconds + 0.4) name = chapter.Name || ""
  }
  return name
}

function TrickFrame({
  itemId,
  mediaSourceId,
  info,
  sheetWidth,
  seconds,
  frame = 220,
}: {
  itemId: string
  mediaSourceId: string
  info: TrickplayInfo
  sheetWidth: number
  seconds: number
  frame?: number
}) {
  const index = Math.min(Math.max(0, info.ThumbnailCount - 1), Math.floor((seconds * 1000) / Math.max(1, info.Interval)))
  const perSheet = Math.max(1, info.TileWidth * info.TileHeight)
  const sheet = Math.floor(index / perSheet)
  const offset = index % perSheet
  const col = offset % info.TileWidth
  const row = Math.floor(offset / info.TileWidth)
  const width = frame
  const height = Math.max(80, Math.round((width * info.Height) / Math.max(1, info.Width)))
  return (
    <div
      className="trickplay-frame"
      style={{
        width,
        height,
        backgroundImage: `url("${trickplayUrl(itemId, sheetWidth, sheet, mediaSourceId)}")`,
        backgroundSize: `${info.TileWidth * width}px ${info.TileHeight * height}px`,
        backgroundPosition: `${-col * width}px ${-row * height}px`,
      }}
    />
  )
}

function formatBitrate(bits?: number) {
  if (!bits || bits <= 0) return "Unknown"
  const mbps = bits / 1_000_000
  return `${mbps.toFixed(mbps >= 10 ? 0 : 1).replace(".0", "")} Mbps`
}

function chapterLabel(chapter: Chapter, index: number) {
  const name = chapter.Name || `Chapter ${index + 1}`
  return `${formatClock(ticksToSeconds(chapter.StartPositionTicks || 0))}  ${name}`
}

function Menu({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="pop-menu" role="menu" aria-label={title}>
      <p className="pop-title">{title}</p>
      {children}
    </div>
  )
}

