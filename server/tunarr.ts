import type { MiruConfig } from "./config"

export interface TunarrChannel {
  Id: string
  Name: string
  Type: "TvChannel"
  Number?: string
  ChannelNumber?: string
  MediaType: "Video"
  MediaSources: { Id: string; Container: string; DirectStreamUrl: string; SupportsDirectPlay: true; SupportsDirectStream: true }[]
  TunarrLogo?: string
  TunarrGuideId?: string
  TunarrStreamUrl?: string
}

export interface TunarrProgram {
  Id: string
  Name: string
  Type: "Program"
  ChannelId: string
  ChannelName: string
  StartDate: string
  EndDate: string
  Overview?: string
  EpisodeTitle?: string
  SeasonNumber?: number
  EpisodeNumber?: number
}

let channelCache: { at: number; items: TunarrChannel[] } | null = null
let guideCache: { at: number; items: TunarrProgram[] } | null = null

function decode(value: string) {
  return value.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
}

function safeUrl(value: string, base: string) {
  try {
    const url = new URL(value, base)
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : ""
  } catch {
    return ""
  }
}

function attributes(line: string) {
  const result: Record<string, string> = {}
  const body = line.replace(/^#EXTINF:[^ ]*\s*/, "").replace(/,.*$/, "")
  for (const match of body.matchAll(/([\w-]+)="([^"]*)"/g)) result[match[1].toLowerCase()] = decode(match[2])
  return result
}

function extinfName(line: string) {
  const comma = line.indexOf(",")
  return comma < 0 ? "" : decode(line.slice(comma + 1).trim())
}

export function tunarrConfigured(config: MiruConfig) {
  return Boolean(config.tunarrPlaylistUrl?.trim())
}

export function tunarrLibrary() {
  return { Id: "tunarr-live-tv", Name: "Live TV", Type: "CollectionFolder", CollectionType: "livetv", IsFolder: true }
}

async function fetchText(endpointValue: string, label: string) {
  const endpoint = safeUrl(endpointValue, endpointValue)
  if (!endpoint) throw new Error("The Tunarr " + label + " address is not a valid HTTP URL.")
  const response = await fetch(endpoint, {
    headers: { accept: label === "playlist" ? "audio/x-mpegurl, application/vnd.apple.mpegurl, */*" : "application/xml, text/xml, */*" },
    signal: AbortSignal.timeout(12_000),
  })
  if (!response.ok) throw new Error("Tunarr returned HTTP " + response.status + " for its " + label + ".")
  return response.text()
}

export async function tunarrChannels(config: MiruConfig, force = false): Promise<TunarrChannel[]> {
  if (!tunarrConfigured(config)) return []
  if (!force && channelCache && Date.now() - channelCache.at < 20_000) return channelCache.items
  const playlistUrl = config.tunarrPlaylistUrl!.trim()
  const text = await fetchText(playlistUrl, "playlist")
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/)
  const channels: TunarrChannel[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (!line.startsWith("#EXTINF:")) continue
    const attrs = attributes(line)
    let stream = ""
    for (let next = i + 1; next < lines.length; next += 1) {
      const candidate = lines[next].trim()
      if (!candidate || candidate.startsWith("#")) continue
      stream = safeUrl(candidate, playlistUrl)
      i = next
      break
    }
    if (!stream) continue
    const comma = line.indexOf(",")
    const name = attrs["tvg-name"] || (comma >= 0 ? extinfName(line) : "") || "Channel " + (channels.length + 1)
    const guideId = attrs["tvg-id"] || attrs["channel-id"] || attrs["tvg-name"] || name
    const id = "tunarr-" + encodeURIComponent(guideId)
    const logo = attrs["tvg-logo"] ? safeUrl(attrs["tvg-logo"], playlistUrl) : ""
    channels.push({
      Id: id,
      Name: name,
      Type: "TvChannel",
      Number: attrs["tvg-chno"] || attrs["channel-number"],
      ChannelNumber: attrs["tvg-chno"] || attrs["channel-number"],
      MediaType: "Video",
      // The address ends in .m3u8 because players sniff the container from the URL: the proxy
      // answers with an HLS playlist, and without the suffix a native player treats it as a plain
      // file and refuses it.
      MediaSources: [{ Id: id, Container: "hls", DirectStreamUrl: "/Tunarr/Stream/" + encodeURIComponent(id) + "/master.m3u8", SupportsDirectPlay: true, SupportsDirectStream: true }],
      TunarrLogo: logo || undefined,
      TunarrGuideId: guideId,
      TunarrStreamUrl: stream,
    })
  }
  channelCache = { at: Date.now(), items: channels }
  return channels
}

const FILE_TAGS = /^(4k|uhd|hdr|hdr10|sdr|web|web-?dl|webrip|bluray|bdrip|brrip|dvdrip|dvd|hdtv|hdrip|remux|nf|amzn|dsnp|hmax|atvp|itunes|internal|proper|repack|multi|dual|subbed|dubbed|uncut|extended|ntsc|pal|mpeg-?\d*|x26[45]|h\.?26[45]|hevc|avc|av1|xvid|divx|aac\d*|ac3|eac3|ddp?\d*|dts|atmos|truehd|flac|mp3|opus)$/

function isFileTag(token: string) {
  const value = token.toLowerCase()
  if (/^\d{3,4}p$/.test(value) || /^\d\.\d$/.test(value) || /^\d{4}$/.test(value)) return true
  if (FILE_TAGS.test(value)) return true
  // Scene release groups ride along on the codec name, e.g. x265-iVy or H264-JFF.
  return /^[a-z0-9]*\d[a-z0-9]*-[a-z0-9]+$/.test(value)
}

function looksLikeFileName(value: string) {
  if (/(^|[.\s_])s\d{1,2}(?:e\d{1,2})+([.\s_]|$)/i.test(value)) return true
  if (/(^|[.\s_])\d{1,2}x\d{2}([.\s_]|$)/i.test(value)) return true
  return /(^|[.\s_])(1080p|720p|480p|4k|web-?dl|webrip|bluray|dvdrip|hdtv|x26[45]|h\.?26[45]|hevc|avc|ddp|ac3|eac3)([.\s_]|$)/i.test(value)
}

/**
 * Tunarr copies the file name into <sub-title> when it cannot match an episode to metadata
 * ("Wonder.Woman.S02E08.I.Do.I.Do.1080p.BD"). Keep the episode title from that string and drop the
 * release tags; when only tags remain, answer nothing so the guide shows the show name instead.
 */
export function tidyEpisodeTitle(value: string) {
  const raw = value.trim()
  if (!raw) return ""
  if (!looksLikeFileName(raw)) return raw
  const marker = /(?:^|[.\s_])s\d{1,2}(?:e\d{1,2})+(?=[.\s_]|$)/i.exec(raw)
  if (!marker) return ""
  const rest = raw.slice(marker.index + marker[0].length)
  const words: string[] = []
  for (const token of rest.split(/[.\s_]+/)) {
    if (!token) continue
    if (isFileTag(token)) break
    words.push(token)
  }
  const title = words.join(" ").trim()
  return /[a-z]/i.test(title) ? title : ""
}

function episodeNumbers(block: string) {
  const onscreen = /<episode-num[^>]*system="onscreen"[^>]*>([^<]*)<\/episode-num>/i.exec(block)?.[1]
  const direct = /^s(\d{1,2})e(\d{1,2})$/i.exec(decode(onscreen || "").trim())
  if (direct) return { season: Number(direct[1]), episode: Number(direct[2]) }
  const ns = /<episode-num[^>]*system="xmltv_ns"[^>]*>([^<]*)<\/episode-num>/i.exec(block)?.[1]
  const parts = /^(\d+)\.(\d+)\./.exec(decode(ns || "").trim())
  if (parts) return { season: Number(parts[1]) + 1, episode: Number(parts[2]) + 1 }
  return { season: undefined, episode: undefined }
}

function xmlText(block: string, tag: string) {
  const match = new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">", "i").exec(block)
  return match ? decode(match[1].replace(/<[^>]+>/g, "").trim()) : ""
}

function xmltvDate(value: string) {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\s*([+-]\d{4}))?/.exec(value.trim())
  if (!match) return ""
  const [, y, mo, d, h, mi, s = "00", zone = "+0000"] = match
  const sign = zone[0] === "-" ? -1 : 1
  const offset = (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3, 5))) * sign
  return new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi - offset, +s)).toISOString()
}

export async function tunarrPrograms(config: MiruConfig, channels: TunarrChannel[], force = false): Promise<TunarrProgram[]> {
  const xmltvUrl = config.tunarrXmltvUrl?.trim()
  if (!xmltvUrl || !channels.length) return []
  if (!force && guideCache && Date.now() - guideCache.at < 60_000) return guideCache.items
  const text = await fetchText(xmltvUrl, "guide")
  const channelByGuideId = new Map(channels.map((channel) => [channel.TunarrGuideId || channel.Name, channel]))
  const output: TunarrProgram[] = []
  for (const match of text.matchAll(/<programme\b([^>]*)>([\s\S]*?)<\/programme>/gi)) {
    const guideId = /\bchannel="([^"]*)"/i.exec(match[1])?.[1] || ""
    const channel = channelByGuideId.get(decode(guideId))
    const start = xmltvDate(/\bstart="([^"]*)"/i.exec(match[1])?.[1] || "")
    const end = xmltvDate(/\bstop="([^"]*)"/i.exec(match[1])?.[1] || "")
    if (!channel || !start || !end) continue
    const title = xmlText(match[2], "title") || "Untitled program"
    const { season, episode } = episodeNumbers(match[2])
    output.push({
      Id: channel.Id + "-" + Date.parse(start),
      Name: title,
      Type: "Program",
      ChannelId: channel.Id,
      ChannelName: channel.Name,
      StartDate: start,
      EndDate: end,
      Overview: xmlText(match[2], "desc") || undefined,
      EpisodeTitle: tidyEpisodeTitle(xmlText(match[2], "sub-title")) || undefined,
      SeasonNumber: season,
      EpisodeNumber: episode,
    })
  }
  guideCache = { at: Date.now(), items: output }
  return output
}

export async function tunarrChannel(config: MiruConfig, id: string) {
  return (await tunarrChannels(config)).find((channel) => channel.Id === id) || null
}

export function invalidateTunarr() {
  channelCache = null
  guideCache = null
}
