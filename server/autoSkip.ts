import { promises as fs } from "node:fs"
import path from "node:path"
import { spawn } from "node:child_process"
import os from "node:os"
import { TICKS, type MediaSegment } from "./segments"

/**
 * Intro and credits found by looking at the files themselves.
 *
 * Intros: the first minutes of every episode in a season are turned into a small fingerprint of the
 * sound, and the stretch of music that two episodes share is the title sequence. Credits: the long
 * dark stretch that runs to the end of the picture. Neither is perfect, so a file that does not give
 * a clear answer gets none, and anything a person or the file itself says always wins.
 */

const RATE = 5512
const FRAME = 2048
const HOP = 256
const BANDS = 17
/** How much of the start of each episode is listened to. */
export const LISTEN_SECONDS = 480
const MIN_INTRO_SECONDS = 15
const MAX_INTRO_SECONDS = 200
/** Bits that may differ in a 16 bit frame hash and still count as the same sound. */
const MAX_BIT_DIFF = 4
/** Frames that may fail in a row without ending a match. */
const MAX_GAP = 5

export interface Fingerprint {
  hashes: Uint16Array
  valid: Uint8Array
}

const hann = new Float32Array(FRAME).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1)))

/** In-place radix-2 FFT. */
function fft(re: Float32Array, im: Float32Array) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr
      const ti = im[i]; im[i] = im[j]; im[j] = ti
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len
    const wr = Math.cos(angle)
    const wi = Math.sin(angle)
    for (let i = 0; i < n; i += len) {
      let cr = 1
      let ci = 0
      for (let k = 0; k < len / 2; k++) {
        const a = i + k
        const b = a + len / 2
        const xr = re[b] * cr - im[b] * ci
        const xi = re[b] * ci + im[b] * cr
        re[b] = re[a] - xr
        im[b] = im[a] - xi
        re[a] += xr
        im[a] += xi
        const next = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = next
      }
    }
  }
}

/** Band edges in FFT bins, log spaced between about 300 Hz and 2.4 kHz. */
const EDGES = (() => {
  const low = 300
  const high = 2400
  const edges: number[] = []
  for (let i = 0; i <= BANDS; i++) {
    const hz = low * Math.pow(high / low, i / BANDS)
    edges.push(Math.max(1, Math.round((hz / RATE) * FRAME)))
  }
  for (let i = 1; i < edges.length; i++) if (edges[i] <= edges[i - 1]) edges[i] = edges[i - 1] + 1
  return edges
})()

/** A fingerprint of 16 bit hashes, one per half-overlapping frame of mono 5.5 kHz audio. */
export function fingerprint(samples: Int16Array): Fingerprint {
  const frames = Math.max(0, Math.floor((samples.length - FRAME) / HOP) + 1)
  const hashes = new Uint16Array(frames)
  const valid = new Uint8Array(frames)
  const re = new Float32Array(FRAME)
  const im = new Float32Array(FRAME)
  let previous: Float32Array | null = null
  for (let f = 0; f < frames; f++) {
    const offset = f * HOP
    let loud = 0
    for (let i = 0; i < FRAME; i++) {
      const value = samples[offset + i] / 32768
      loud += value * value
      re[i] = value * hann[i]
      im[i] = 0
    }
    fft(re, im)
    const energy = new Float32Array(BANDS)
    for (let b = 0; b < BANDS; b++) {
      let sum = 0
      for (let k = EDGES[b]; k < EDGES[b + 1]; k++) sum += re[k] * re[k] + im[k] * im[k]
      energy[b] = sum
    }
    if (previous && Math.sqrt(loud / FRAME) > 0.003) {
      let hash = 0
      for (let b = 0; b < BANDS - 1; b++) {
        const now = energy[b] - energy[b + 1]
        const before = previous[b] - previous[b + 1]
        if (now - before > 0) hash |= 1 << b
      }
      hashes[f] = hash
      valid[f] = 1
    }
    previous = energy
  }
  return { hashes, valid }
}

const POP = (() => {
  const table = new Uint8Array(1 << 16)
  for (let i = 1; i < table.length; i++) table[i] = table[i >> 1] + (i & 1)
  return table
})()

/** The longest stretch of one fingerprint that another one also holds, in frames. */
export function sharedRun(a: Fingerprint, b: Fingerprint): { start: number; length: number } | null {
  const na = a.hashes.length
  const nb = b.hashes.length
  let best: { start: number; length: number } | null = null
  for (let shift = -(nb - 1); shift < na; shift++) {
    // Frame i of `a` is compared with frame i - shift of `b`.
    const from = Math.max(0, shift)
    const to = Math.min(na, nb + shift)
    if (to - from < 20) continue
    let runStart = -1
    let lastGood = -1
    let good = 0
    for (let i = from; i < to; i++) {
      const j = i - shift
      const match = a.valid[i] && b.valid[j] && POP[a.hashes[i] ^ b.hashes[j]] <= MAX_BIT_DIFF
      if (match) {
        if (runStart < 0) { runStart = i; good = 0 }
        lastGood = i
        good++
      } else if (runStart >= 0 && i - lastGood > MAX_GAP) {
        const length = lastGood - runStart + 1
        if (good >= length * 0.7 && (!best || length > best.length)) best = { start: runStart, length }
        runStart = -1
      }
    }
    if (runStart >= 0) {
      const length = lastGood - runStart + 1
      if (good >= length * 0.7 && (!best || length > best.length)) best = { start: runStart, length }
    }
  }
  return best
}

const frameSeconds = (frames: number) => (frames * HOP) / RATE

/**
 * The intro of each fingerprinted episode, in seconds, or null where nothing clear was shared.
 * Each episode is compared with its neighbours; the answer needs one neighbour to agree for a pair
 * of episodes and two for a longer season, so one odd episode cannot invent an intro.
 */
export function findIntros(prints: Fingerprint[]): ({ start: number; end: number } | null)[] {
  const need = prints.length >= 4 ? 2 : 1
  return prints.map((print, index) => {
    const found: { start: number; end: number }[] = []
    const others = prints.map((_, i) => i).filter((i) => i !== index).sort((x, y) => Math.abs(x - index) - Math.abs(y - index)).slice(0, 4)
    for (const other of others) {
      const run = sharedRun(print, prints[other])
      if (!run) continue
      const start = frameSeconds(run.start)
      const end = frameSeconds(run.start + run.length) + (FRAME - HOP) / RATE
      const length = end - start
      if (length >= MIN_INTRO_SECONDS && length <= MAX_INTRO_SECONDS) found.push({ start, end })
    }
    if (found.length < need) return null
    // The agreeing answers are the ones that start within a few seconds of the first.
    const middle = [...found].sort((x, y) => x.start - y.start)[Math.floor(found.length / 2)]
    const agree = found.filter((f) => Math.abs(f.start - middle.start) <= 6)
    if (agree.length < need) return null
    const start = Math.min(...agree.map((f) => f.start))
    const end = Math.max(...agree.map((f) => f.end))
    return { start: Math.max(0, start), end }
  })
}

/** Credits begin where the picture goes dark and mostly stays dark to the end. */
export function creditsStart(black: { start: number; end: number }[], duration: number): number | null {
  if (duration <= 0) return null
  const sorted = [...black].sort((a, b) => a.start - b.start)
  for (const candidate of sorted) {
    const remaining = duration - candidate.start
    if (remaining < 15 || remaining > 480) continue
    let dark = 0
    for (const interval of sorted) {
      const from = Math.max(interval.start, candidate.start)
      const to = Math.min(interval.end, duration)
      if (to > from) dark += to - from
    }
    if (dark / remaining >= 0.6) return candidate.start
  }
  return null
}

function collect(binary: string, args: string[], wanted: "stdout" | "stderr"): Promise<Buffer | null> {
  return new Promise((resolve) => {
    // One thread at the lowest priority: this is background work and must never slow the viewer's
    // own browsing or playback on a small PC.
    const child = spawn(binary, ["-threads", "1", ...args], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
    try {
      if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW)
    } catch {
      // A platform that refuses the change just runs it at normal priority.
    }
    const chunks: Buffer[] = []
    const stream = wanted === "stdout" ? child.stdout : child.stderr
    stream?.on("data", (chunk: Buffer) => chunks.push(chunk))
    ;(wanted === "stdout" ? child.stderr : child.stdout)?.resume()
    child.on("error", () => resolve(null))
    child.on("close", (code) => resolve(code === 0 ? Buffer.concat(chunks) : null))
  })
}

export async function listen(ffmpeg: string, file: string): Promise<Fingerprint | null> {
  const raw = await collect(
    ffmpeg,
    ["-nostdin", "-v", "error", "-t", String(LISTEN_SECONDS), "-i", file, "-vn", "-sn", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"],
    "stdout",
  )
  if (!raw || raw.length < RATE * 60 * 2) return null
  const samples = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length - (raw.length % 2)))
  return fingerprint(samples)
}

export async function watchTail(ffmpeg: string, file: string, durationSeconds: number): Promise<number | null> {
  const from = Math.max(0, durationSeconds - 600)
  const out = await collect(
    ffmpeg,
    [
      "-nostdin", "-hide_banner", "-skip_frame", "nokey", "-ss", String(from), "-i", file, "-an", "-sn",
      "-vf", "scale=160:-2,blackdetect=d=0.5:pic_th=0.92:pix_th=0.12", "-f", "null", "-",
    ],
    "stderr",
  )
  if (!out) return null
  const black: { start: number; end: number }[] = []
  for (const line of out.toString().split(/\r?\n/)) {
    const m = /black_start:([\d.]+)\s+black_end:([\d.]+)/.exec(line)
    if (m) black.push({ start: from + Number(m[1]), end: from + Number(m[2]) })
  }
  return creditsStart(black, durationSeconds)
}

interface AutoRecord {
  sig: string
  intro?: [number, number]
  outro?: number
}

/** What was found, kept beside the cache, keyed by item and checked against the file's size. */
export class AutoSkipStore {
  private data: Record<string, AutoRecord> = {}
  private queue: Promise<void> = Promise.resolve()

  constructor(private file: string) {}

  async load() {
    try {
      const raw = JSON.parse(await fs.readFile(this.file, "utf8"))
      if (raw && typeof raw === "object" && raw.items) this.data = raw.items
    } catch {
      // First launch or damaged file: start empty.
    }
  }

  get(itemId: string, sig: string): AutoRecord | null {
    const record = this.data[itemId]
    return record && record.sig === sig ? record : null
  }

  set(itemId: string, record: AutoRecord): Promise<void> {
    this.data[itemId] = record
    this.queue = this.queue.then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true })
      const temporary = `${this.file}.tmp`
      await fs.writeFile(temporary, JSON.stringify({ version: 1, items: this.data }), "utf8")
      await fs.rename(temporary, this.file)
    })
    return this.queue
  }

  segments(itemId: string, sig: string, durationTicks: number): MediaSegment[] {
    const record = this.get(itemId, sig)
    if (!record) return []
    const out: MediaSegment[] = []
    if (record.intro) {
      const start = record.intro[0] * TICKS
      const end = Math.min(record.intro[1] * TICKS, durationTicks)
      if (end - start >= 3 * TICKS) out.push({ Id: `auto-Intro-${Math.round(start)}`, ItemId: itemId, Type: "Intro", StartTicks: start, EndTicks: end })
    }
    if (record.outro != null && durationTicks > 0) {
      const start = record.outro * TICKS
      if (durationTicks - start >= 3 * TICKS) out.push({ Id: `auto-Outro-${Math.round(start)}`, ItemId: itemId, Type: "Outro", StartTicks: start, EndTicks: durationTicks })
    }
    return out
  }
}

export interface AutoJobEpisode {
  id: string
  file: string
  seasonId: string
  durationTicks: number
  size: number
  index: number
  /** Kinds something else already answers for this episode; they are not looked for. */
  has: { intro: boolean; outro: boolean }
}

export const autoSig = (size: number, durationTicks: number) => `${size}:${Math.round(durationTicks)}`

/**
 * Work through the episodes one at a time, a season together, so a big library never has more than
 * one ffmpeg listening at once. A run in progress is not started twice.
 */
export function createAutoSkip(options: {
  ffmpeg: string
  store: AutoSkipStore
  log?: (message: string) => void
  /** Resolves once the server is idle; the scan waits on it before every file it reads. */
  whenIdle?: () => Promise<void>
}) {
  const idle = () => options.whenIdle?.() ?? Promise.resolve()
  let running = false
  let again: AutoJobEpisode[] | null = null

  async function run(episodes: AutoJobEpisode[]) {
    const seasons = new Map<string, AutoJobEpisode[]>()
    for (const episode of episodes) {
      const list = seasons.get(episode.seasonId) || []
      list.push(episode)
      seasons.set(episode.seasonId, list)
    }
    for (const list of seasons.values()) {
      list.sort((a, b) => a.index - b.index)
      const todo = list.filter((e) => !options.store.get(e.id, autoSig(e.size, e.durationTicks)))
      if (todo.length === 0) continue
      const wantsIntro = list.filter((e) => !e.has.intro)
      const intros = new Map<string, [number, number] | null>()
      if (wantsIntro.length >= 2 && todo.some((e) => !e.has.intro)) {
        const prints: Fingerprint[] = []
        const used: AutoJobEpisode[] = []
        for (const episode of wantsIntro) {
          await idle()
          const print = await listen(options.ffmpeg, episode.file)
          if (print) { prints.push(print); used.push(episode) }
        }
        if (prints.length >= 2) {
          findIntros(prints).forEach((found, i) => intros.set(used[i].id, found ? [found.start, found.end] : null))
        }
      }
      for (const episode of todo) {
        const record: AutoRecord = { sig: autoSig(episode.size, episode.durationTicks) }
        const intro = intros.get(episode.id)
        if (intro) record.intro = intro
        if (!episode.has.outro && episode.durationTicks > 0) {
          await idle()
          const start = await watchTail(options.ffmpeg, episode.file, episode.durationTicks / TICKS)
          if (start != null) record.outro = start
        }
        await options.store.set(episode.id, record)
      }
      options.log?.(`auto skip: season ${list[0].seasonId} looked at (${todo.length} episodes)`)
    }
  }

  return {
    async start(episodes: AutoJobEpisode[]) {
      if (running) { again = episodes; return }
      running = true
      try {
        await run(episodes)
        while (again) { const next = again; again = null; await run(next) }
      } catch (error) {
        options.log?.(`auto skip stopped: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        running = false
      }
    },
  }
}
