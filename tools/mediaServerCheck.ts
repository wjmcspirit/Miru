import { promises as fs } from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { createMediaServer } from "../server/mediaServer"
import { TICKS } from "../server/mediaLibrary"

/**
 * Starts Miru's own server against a library made on the spot - one film, one show, a poster
 * beside the film - and asks it the questions the app asks: who are you, sign me in, what is in the
 * library, give me a frame, stream me the file, transcode it, hand me the subtitles, remember where
 * I stopped. Nothing here talks to Jellyfin; ffmpeg makes the media and does the transcoding.
 */

const workspace = path.join(process.cwd(), "node_modules", ".miru", "mediaServerCheck")
const ffmpeg = process.env.MIRU_FFMPEG || "ffmpeg"

let failures = 0

function check(label: string, ok: boolean, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? ` - ${detail}` : ""}`)
  if (!ok) failures += 1
}

function ffmpegRun(args: string[]) {
  const result = spawnSync(ffmpeg, args, { encoding: "utf8", windowsHide: true })
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${(result.stderr || "").slice(-600)}`)
}

async function main() {
  await fs.rm(workspace, { recursive: true, force: true })
  const libraryDir = path.join(workspace, "library")
  const filmDir = path.join(libraryDir, "Sample Film (2020)")
  const showDir = path.join(libraryDir, "Sample Show", "Season 01")
  await fs.mkdir(filmDir, { recursive: true })
  await fs.mkdir(showDir, { recursive: true })

  const subtitle = path.join(workspace, "subs.srt")
  await fs.writeFile(subtitle, "1\n00:00:00,000 --> 00:00:04,000\nHello from the file.\n")
  const sample = path.join(workspace, "sample.mkv")
  ffmpegRun([
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x240:rate=24",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000",
    "-f",
    "srt",
    "-i",
    subtitle,
    "-t",
    "6",
    "-map",
    "0:v",
    "-map",
    "1:a",
    "-map",
    "2:s",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-c:s",
    "srt",
    "-shortest",
    sample,
  ])
  await fs.copyFile(sample, path.join(filmDir, "Sample Film (2020).mkv"))
  await fs.copyFile(sample, path.join(showDir, "Sample Show S01E01.mkv"))
  ffmpegRun([
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-ss",
    "1",
    "-i",
    sample,
    "-frames:v",
    "1",
    "-q:v",
    "5",
    path.join(filmDir, "poster.jpg"),
  ])
  await fs.writeFile(path.join(libraryDir, "notes.txt"), "Not a video.\n")

  const started = await createMediaServer({
    roots: [libraryDir],
    cacheDir: path.join(workspace, "cache"),
    port: 0,
    userName: "Tester",
    serverName: "Check Server",
    ffmpeg,
    log: (message) => console.log(`     ${message}`),
  })
  const base = `http://127.0.0.1:${started.port}`
  let token = ""

  const call = (pathname: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    headers.set("Accept", "application/json")
    if (token) {
      headers.set(
        "Authorization",
        `MediaBrowser Client="check", Device="check", DeviceId="check", Version="0", Token="${token}"`,
      )
    }
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json")
    return fetch(`${base}${pathname}`, { ...init, headers })
  }

  const json = async (pathname: string, init?: RequestInit) => {
    const response = await call(pathname, init)
    const text = await response.text()
    return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> }
  }

  try {
    const info = await json("/System/Info/Public")
    check("the server names itself", info.status === 200 && info.body.ServerName === "Check Server")
    check("it reports a version a client can compare", Boolean(info.body.Version))

    const users = await json("/Users/Public")
    const publicUsers = users.body as unknown as { Id: string; Name: string; HasPassword: boolean }[]
    check("one user is offered for sign-in", publicUsers.length === 1 && publicUsers[0].Name === "Tester")
    check("the user has no password, so one tap signs in", publicUsers[0].HasPassword === false)

    const anonymous = await call("/Users/Me")
    check("an unauthenticated read is refused", anonymous.status === 401)

    const wrong = await json("/Users/AuthenticateByName", {
      method: "POST",
      body: JSON.stringify({ Username: "Someone Else", Pw: "" }),
    })
    check("a name the server does not know is refused", wrong.status === 401)

    const auth = await json("/Users/AuthenticateByName", {
      method: "POST",
      body: JSON.stringify({ Username: "Tester", Pw: "" }),
    })
    const session = auth.body as unknown as { AccessToken: string; User: { Id: string } }
    token = session.AccessToken
    const userId = session.User.Id
    check("signing in returns a token", Boolean(token))

    const views = await json(`/Users/${userId}/Views?includeExternalContent=true`)
    const libraries = (views.body as unknown as { Items: { Id: string; Name: string; CollectionType: string }[] }).Items
    const moviesId = libraries.find((entry) => entry.CollectionType === "movies")?.Id || ""
    const showsId = libraries.find((entry) => entry.CollectionType === "tvshows")?.Id || ""
    check("both libraries are reported", libraries.length === 2)
    check("the film folder became a Movies library", Boolean(moviesId))
    check("the show folder became a TV Shows library", Boolean(showsId))

    const filmList = await json(
      `/Users/${userId}/Items?ParentId=${moviesId}&Recursive=true&IncludeItemTypes=Movie&Fields=MediaSources`,
    )
    const films = (filmList.body as unknown as { Items: { Id: string; Name: string; ProductionYear?: number }[] }).Items
    check("the film is in the library", films.length === 1, films[0]?.Name)
    check("its year came from the folder name", films[0]?.ProductionYear === 2020)
    const filmId = films[0]?.Id || ""

    const seriesList = await json(`/Users/${userId}/Items?ParentId=${showsId}&Recursive=true&IncludeItemTypes=Series`)
    const series = (seriesList.body as unknown as { Items: { Id: string; Name: string }[] }).Items
    check("the folder of episodes became a series", series.length === 1 && series[0].Name === "Sample Show")
    const seriesId = series[0]?.Id || ""

    const seasonList = await json(`/Shows/${seriesId}/Seasons?userId=${userId}`)
    const seasons = (seasonList.body as unknown as { Items: { Id: string; Name: string }[] }).Items
    check("the season folder became a season", seasons.length === 1 && seasons[0].Name === "Season 1")

    const seriesPoster = await call(`/Items/${seriesId}/Images/Primary?maxWidth=300`)
    const seriesPosterBytes = await seriesPoster.arrayBuffer()
    check(
      "a series with no file of its own gets art from its episode",
      seriesPoster.status === 200 && seriesPosterBytes.byteLength > 1000,
      `${seriesPoster.status} ${seriesPosterBytes.byteLength} bytes`,
    )

    const episodeList = await json(`/Shows/${seriesId}/Episodes?userId=${userId}`)
    const episodes = (episodeList.body as unknown as { Items: { Id: string; Name: string; SeriesName?: string }[] }).Items
    check("the episode is listed under its series", episodes.length === 1 && episodes[0].SeriesName === "Sample Show")

    const image = await call(`/Items/${filmId}/Images/Primary?maxWidth=200&quality=90`)
    const imageBytes = await image.arrayBuffer()
    check(
      "the poster beside the film is served",
      image.status === 200 && image.headers.get("content-type") === "image/jpeg" && imageBytes.byteLength > 1000,
      `${imageBytes.byteLength} bytes`,
    )

    const backdrop = await call(`/Items/${filmId}/Images/Backdrop?maxWidth=640`)
    const backdropBytes = await backdrop.arrayBuffer()
    check(
      "artwork is generated from the film when there is none beside it",
      backdrop.status === 200 && backdropBytes.byteLength > 1000,
      `${backdrop.status} ${backdrop.headers.get("content-type")} ${backdropBytes.byteLength} bytes`,
    )

    const ranged = await call(`/Videos/${filmId}/stream?Static=true&MediaSourceId=${filmId}`, {
      headers: { Range: "bytes=0-99" },
    })
    const rangedBytes = await ranged.arrayBuffer()
    check("the original file streams with range support", ranged.status === 206 && rangedBytes.byteLength === 100)

    const playback = await json(`/Items/${filmId}/PlaybackInfo?userId=${userId}`, {
      method: "POST",
      body: JSON.stringify({ UserId: userId, StartTimeTicks: 0, EnableDirectPlay: true, EnableTranscoding: true }),
    })
    const sources = (playback.body as unknown as { MediaSources: { TranscodingUrl?: string; MediaStreams: { Index: number; Type: string }[] }[] })
      .MediaSources
    const transcodingUrl = sources?.[0]?.TranscodingUrl || ""
    check("playback answers with an HLS url", transcodingUrl.includes("/master.m3u8"), transcodingUrl.slice(0, 60))
    check("the film's streams are described", (sources?.[0]?.MediaStreams || []).some((stream) => stream.Type === "Video"))

    const playlistResponse = await call(transcodingUrl)
    const playlist = await playlistResponse.text()
    check("the playlist is HLS", playlistResponse.status === 200 && playlist.includes("#EXTM3U"))
    check("segments are addressed relative to the playlist", /hls\/[0-9a-f]{32}\/seg00000\.ts/.test(playlist))
    check("ffmpeg produced real segments", playlist.includes("#EXTINF"))

    const segmentLine = playlist.split("\n").find((line) => line.trim() && !line.startsWith("#")) || ""
    const segmentUrl = new URL(segmentLine, `${base}${transcodingUrl}`)
    const segment = await call(segmentUrl.pathname + segmentUrl.search)
    const segmentBytes = await segment.arrayBuffer()
    check(
      "a transcoded segment is served",
      segment.status === 200 && segment.headers.get("content-type") === "video/mp2t" && segmentBytes.byteLength > 1000,
      `${segmentBytes.byteLength} bytes`,
    )

    const detail = await json(`/Users/${userId}/Items/${filmId}?Fields=MediaSources`)
    const detailSources = (detail.body as unknown as { MediaSources: { Id: string; MediaStreams: { Index: number; Type: string }[] }[] })
      .MediaSources
    const subtitleStream = detailSources[0]?.MediaStreams.find((stream) => stream.Type === "Subtitle")
    check("the embedded subtitle is described to the client", Boolean(subtitleStream))
    if (subtitleStream) {
      const vtt = await call(`/Videos/${filmId}/${detailSources[0].Id}/Subtitles/${subtitleStream.Index}/Stream.vtt`)
      const text = await vtt.text()
      check("subtitles convert to WebVTT", vtt.status === 200 && text.includes("WEBVTT"), text.slice(0, 20))
    }

    const progress = await json("/Sessions/Playing", {
      method: "POST",
      body: JSON.stringify({ UserId: userId, ItemId: filmId, PositionTicks: Math.round(6 * TICKS * 0.3) }),
    })
    check("a progress report is accepted", progress.status === 204)

    const resume = await json(`/Users/${userId}/Items/Resume?Limit=18&MediaTypes=Video`)
    const resumable = (resume.body as unknown as { Items: { Id: string; UserData?: { PlaybackPositionTicks?: number } }[] }).Items
    check(
      "the film now continues where it stopped",
      resumable.some((entry) => entry.Id === filmId && (entry.UserData?.PlaybackPositionTicks || 0) > 0),
    )

    const played = await call(`/Users/${userId}/PlayedItems/${filmId}`, { method: "POST" })
    const afterPlayed = await json(`/Users/${userId}/Items/${filmId}`)
    check("marking played is remembered", played.status === 204 && Boolean((afterPlayed.body as unknown as { UserData: { Played?: boolean } }).UserData?.Played))

    const search = await json(`/Users/${userId}/Items?SearchTerm=sample&IncludeItemTypes=Movie`)
    check("search finds the film", (search.body as unknown as { Items: unknown[] }).Items.length === 1)

    const preflight = await fetch(`${base}/Users/Me`, { method: "OPTIONS" })
    check(
      "the television app is allowed to call it cross-origin",
      preflight.status === 204 && preflight.headers.get("access-control-allow-origin") === "*",
    )

    const refresh = await call("/Library/Refresh", { method: "POST" })
    check("the library can be rescanned without a restart", refresh.status === 204)
  } finally {
    await started.close()
    await fs.rm(workspace, { recursive: true, force: true })
  }

  console.log(failures === 0 ? "\nEverything passed." : `\n${failures} failed.`)
  process.exit(failures === 0 ? 0 : 1)
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
