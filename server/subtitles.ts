/**
 * Subtitle search and download from OpenSubtitles (REST API v1).
 *
 * The API key and the person's own OpenSubtitles login live in the server's settings file, never in
 * the code. The key identifies this app; the login lets downloads count against the person's own
 * daily allowance instead of the small anonymous one.
 */

const API = "https://api.opensubtitles.com/api/v1"
const AGENT = "TUVO v1"

export interface SubtitleCredentials {
  apiKey: string
  username?: string
  password?: string
}

export interface SubtitleQuery {
  title: string
  year?: number
  tmdbId?: string
  imdbId?: string
  /** Set for an episode: the show's title goes in `title`. */
  season?: number
  episode?: number
  language: string
  /** OpenSubtitles' hash of the video file; a result made for this exact file is flagged. */
  movieHash?: string
}

export interface SubtitleResult {
  fileId: number
  name: string
  language: string
  release: string
  downloads: number
  hearingImpaired: boolean
  fromTrusted: boolean
  /** Made for this exact video file, so its timing fits. */
  exactMatch: boolean
  /** Machine translated: rougher wording and often loose timing. */
  aiTranslated: boolean
}

type Fetch = typeof fetch

export class SubtitleError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message)
  }
}

function headers(creds: SubtitleCredentials, token?: string) {
  return {
    "Api-Key": creds.apiKey,
    "User-Agent": AGENT,
    "Content-Type": "application/json",
    Accept: "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

async function failure(response: Response, doing: string): Promise<never> {
  if (response.status === 401 || response.status === 403) {
    throw new SubtitleError(`OpenSubtitles refused the key or login while ${doing}. Check them in the dashboard.`, 401)
  }
  if (response.status === 429) throw new SubtitleError("OpenSubtitles says too many requests. Try again in a moment.", 429)
  throw new SubtitleError(`OpenSubtitles could not finish ${doing} (${response.status}).`)
}

function cleanLanguage(input: string) {
  const language = input.trim().toLowerCase()
  return /^[a-z]{2,3}(-[a-z]{2,4})?$/.test(language) ? language : "en"
}

export async function searchSubtitles(
  creds: SubtitleCredentials,
  query: SubtitleQuery,
  fetcher: Fetch = fetch,
): Promise<SubtitleResult[]> {
  const params = new URLSearchParams()
  const language = cleanLanguage(query.language)
  params.set("languages", language)
  params.set("type", query.season != null ? "episode" : "movie")
  if (query.tmdbId && query.season == null) params.set("tmdb_id", query.tmdbId)
  else if (query.imdbId) params.set("imdb_id", query.imdbId.replace(/^tt/, ""))
  else params.set("query", query.title)
  if (query.season != null) params.set("season_number", String(query.season))
  if (query.episode != null) params.set("episode_number", String(query.episode))
  if (query.year && query.season == null) params.set("year", String(query.year))
  if (query.movieHash) params.set("moviehash", query.movieHash)
  params.set("order_by", "download_count")
  const response = await fetcher(`${API}/subtitles?${params}`, { headers: headers(creds) })
  if (!response.ok) await failure(response, "the search")
  const data = (await response.json()) as { data?: unknown[] }
  const results: SubtitleResult[] = []
  for (const raw of data.data || []) {
    const attributes = (raw as { attributes?: Record<string, unknown> }).attributes
    const file = (attributes?.files as { file_id?: number; file_name?: string }[] | undefined)?.[0]
    if (!attributes || !file?.file_id) continue
    results.push({
      fileId: file.file_id,
      name: String(file.file_name || attributes.release || "Subtitle"),
      language: String(attributes.language || language),
      release: String(attributes.release || ""),
      downloads: Number(attributes.download_count) || 0,
      hearingImpaired: Boolean(attributes.hearing_impaired),
      fromTrusted: Boolean(attributes.from_trusted),
      exactMatch: Boolean(attributes.moviehash_match),
      aiTranslated: Boolean(attributes.ai_translated || attributes.machine_translated),
    })
  }
  return results.slice(0, 20)
}

async function login(creds: SubtitleCredentials, fetcher: Fetch) {
  if (!creds.username || !creds.password) return null
  const response = await fetcher(`${API}/login`, {
    method: "POST",
    headers: headers(creds),
    body: JSON.stringify({ username: creds.username, password: creds.password }),
  })
  if (!response.ok) await failure(response, "signing in")
  const data = (await response.json()) as { token?: string }
  return data.token || null
}

/** Downloads one subtitle file and returns its text. */
export async function downloadSubtitle(
  creds: SubtitleCredentials,
  fileId: number,
  fetcher: Fetch = fetch,
): Promise<{ text: string; remaining?: number }> {
  if (!Number.isInteger(fileId) || fileId <= 0) throw new SubtitleError("Choose a subtitle to download.", 400)
  const token = await login(creds, fetcher)
  const response = await fetcher(`${API}/download`, {
    method: "POST",
    headers: headers(creds, token || undefined),
    body: JSON.stringify({ file_id: fileId, sub_format: "srt" }),
  })
  if (!response.ok) {
    if (response.status === 406) {
      throw new SubtitleError("The daily subtitle download limit has been reached. Try again tomorrow or add your own OpenSubtitles login.", 429)
    }
    await failure(response, "the download")
  }
  const data = (await response.json()) as { link?: string; remaining?: number }
  if (!data.link) throw new SubtitleError("OpenSubtitles did not return a file.")
  const link = new URL(data.link)
  if (link.protocol !== "https:") throw new SubtitleError("OpenSubtitles returned an unsafe link.")
  const file = await fetcher(link.toString(), { headers: { "User-Agent": AGENT } })
  if (!file.ok) await failure(file, "the download")
  const text = await file.text()
  if (!text.trim() || text.length > 5_000_000) throw new SubtitleError("The subtitle file was empty or too large.")
  return { text, remaining: data.remaining }
}

/** The name a downloaded subtitle is saved under, beside its video, so a scan finds it. */
export function sidecarName(videoBase: string, language: string) {
  return `${videoBase}.${cleanLanguage(language).slice(0, 2)}.srt`
}

/**
 * OpenSubtitles' file hash: the file's size plus every 64-bit word of its first and last 64 KB,
 * as 16 hex digits. A subtitle made for this exact file comes back flagged as a match.
 */
export async function movieHash(file: string): Promise<string | null> {
  const { open } = await import("node:fs/promises")
  const handle = await open(file, "r").catch(() => null)
  if (!handle) return null
  try {
    const { size } = await handle.stat()
    if (size < 131072) return null
    const mask = (1n << 64n) - 1n
    let hash = BigInt(size)
    const buffer = Buffer.alloc(65536)
    for (const position of [0, size - 65536]) {
      await handle.read(buffer, 0, 65536, position)
      for (let offset = 0; offset < 65536; offset += 8) hash = (hash + buffer.readBigUInt64LE(offset)) & mask
    }
    return hash.toString(16).padStart(16, "0")
  } finally {
    await handle.close()
  }
}
