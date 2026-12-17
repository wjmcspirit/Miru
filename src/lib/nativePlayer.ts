import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core"

export interface NativePlaybackState {
  seconds: number
  duration: number
  paused: boolean
  buffering: boolean
  ended: boolean
  rendered?: boolean
  error?: string
  /** The token the player that sent this report was started with. */
  session?: string
  /** Which item of the player's playlist is on screen. A queued episode becomes 1. */
  index?: number
  /** How many items the playlist holds, including the one playing. */
  queueLength?: number
  /** The screen's own id for the item on screen. */
  mediaId?: string
}

interface NativePlayerPlugin {
  play(options: {
    url: string
    startSeconds: number
    headers: Record<string, string>
    subtitleUrl?: string
    mimeType?: string
    /** Echoed back on every report, so a report from a replaced player can be recognised. */
    session?: string
  }): Promise<void>
  pause(): Promise<void>
  resume(): Promise<void>
  seek(options: { seconds: number }): Promise<void>
  rate(options: { rate: number }): Promise<void>
  aspectRatio(options: { mode: string }): Promise<void>
  volume(options: { volume: number }): Promise<void>
  subtitle(options: { url: string }): Promise<void>
  subtitleStyle(options: { size: string; raise: number }): Promise<void>
  selectAudio(options: { ordinal: number }): Promise<{ selected: boolean }>
  selectText(options: { ordinal: number }): Promise<{ selected: boolean }>
  /**
   * Put the episode that follows into this player's playlist, prepared ahead of time.
   *
   * It is the same player, the same surface and a source that is already loaded when the handoff
   * comes, which is what makes the move between episodes seamless.
   */
  queueNext(options: {
    url: string
    itemId: string
    startSeconds: number
    headers: Record<string, string>
    mimeType?: string
    session?: string
  }): Promise<{ queued: boolean }>
  /** Remove the queued episode; the one playing is left alone. */
  clearQueue(): Promise<void>
  /** Move into the queued episode now. */
  next(): Promise<void>
  /** Whether the device's own decoder list has an HEVC decoder. */
  hevcSupported(): Promise<{ supported: boolean }>
  getPassthrough(): Promise<{ enabled: boolean }>
  setPassthrough(options: { enabled: boolean }): Promise<void>
  stop(): Promise<void>
  addListener(eventName: "state", listenerFunc: (event: NativePlaybackState) => void): Promise<PluginListenerHandle>
}

const NativePlayer = registerPlugin<NativePlayerPlugin>("NativePlayer")

export function nativeEngine() {
  return Capacitor.isNativePlatform()
}

export const nativePlayer = NativePlayer
