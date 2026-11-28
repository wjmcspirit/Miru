/**
 * A focused check of the playlist rewriting in `server/proxy.ts`: everything a player fetches
 * from the playlist's own server is sent through the proxy, and everything else is left byte for
 * byte as it arrived.
 *
 * It runs the real middleware - `jellyfinProxy` on a real socket, pointed by the `miru_server`
 * cookie at a stand-in Jellyfin that serves playlists the way a server behind a reverse proxy
 * writes them: absolute URLs, an AES-128 key, an fMP4 init segment, an alternate audio track.
 * A URI the rewrite misses is followed by the player straight past the proxy, which is why an
 * absolute URL still in the body is a failure and not a detail.
 *
 * Run it with `npm run hlscheck`. It needs no Jellyfin server and no browser. Like the other
 * harnesses here it is a check rather than a suite: delete it when the project grows a real test
 * runner.
 */
import http from "node:http"
import { jellyfinProxy } from "../server/proxy"

let failures = 0

function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail ? ` - ${detail}` : ""}`)
}

function same(name: string, actual: unknown, expected: unknown) {
  const got = JSON.stringify(actual)
  const wanted = JSON.stringify(expected)
  check(name, got === wanted, `got ${got}, wanted ${wanted}`)
}

function listen(server: http.Server) {
  return new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      resolve(typeof address === "object" && address ? address.port : 0)
    })
  })
}

function stop(server: http.Server) {
  server.closeAllConnections()
  server.close()
}

/** The stand-in Jellyfin's own origin, once it is listening: its playlists are written with it. */
let origin = ""
/** A server that is not the playlist's own: its URLs must be left alone. */
const foreign = "https://cdn.example.test"
const segment = "not really a segment\n"

function body(res: http.ServerResponse, type: string, text: string) {
  res.writeHead(200, { "content-type": type, "content-length": Buffer.byteLength(text) })
  res.end(text)
}

function masterPlaylist() {
  return [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    "#EXT-X-INDEPENDENT-SEGMENTS",
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=YES,URI="${origin}/hls/ts/audio.m3u8"`,
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,CODECS="avc1.640020,mp4a.40.2",AUDIO="aud"',
    `${origin}/hls/ts/main.m3u8`,
    `#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=100000,URI="${origin}/hls/ts/iframes.m3u8"`,
    "",
  ].join("\n")
}

function encryptedPlaylist() {
  return [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    "#EXT-X-TARGETDURATION:2",
    "#EXT-X-MEDIA-SEQUENCE:0",
    "#EXT-X-PLAYLIST-TYPE:VOD",
    `#EXT-X-KEY:METHOD=AES-128,URI="${origin}/hls/ts/enc.key",IV=0x0123456789ABCDEF0123456789ABCDEF`,
    '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://key-id-7"',
    `#EXT-X-DATERANGE:ID="ad",START-DATE="2026-01-01T00:00:00Z",X-ASSET-URI="${origin}/ads/ad1.mp4"`,
    "#EXTINF:2.000000,",
    "seg0.ts",
    "#EXTINF:2.000000,",
    `${origin}/hls/ts/seg1.ts`,
    "#EXTINF:2.000000,",
    "/hls/ts/seg2.ts",
    "#EXTINF:2.000000,",
    `//${origin.replace(/^http:\/\//, "")}/hls/ts/seg3.ts`,
    "#EXTINF:2.000000,",
    `${foreign}/remote/seg4.ts`,
    "#EXT-X-ENDLIST",
    "",
  ].join("\n")
}

function fmp4Playlist() {
  return [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    "#EXT-X-TARGETDURATION:2",
    `#EXT-X-MAP:URI="${origin}/hls/fmp4/init.mp4"`,
    "#EXTINF:2.000000,",
    `${origin}/hls/fmp4/seg0.m4s`,
    "#EXT-X-ENDLIST",
    "",
  ].join("\n")
}

/** A live session: no `.m3u8` in the path, so the rewrite has to trust the content type. */
function livePlaylist() {
  return [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    "#EXT-X-TARGETDURATION:2",
    "#EXTINF:2.000000,",
    `${origin}/hls/live/seg0.ts`,
    "",
  ].join("\n")
}

/** What the stand-in Jellyfin was asked for, so the cookie and the path can be read back. */
const seen: { path: string; cookie: string | undefined }[] = []

const jellyfin = http.createServer((req, res) => {
  const path = (req.url || "/").replace(/^\/hls/, "")
  seen.push({ path, cookie: req.headers.cookie })
  if (path === "/master.m3u8") return body(res, "application/vnd.apple.mpegurl", masterPlaylist())
  if (path === "/ts/main.m3u8") return body(res, "application/vnd.apple.mpegurl", encryptedPlaylist())
  if (path === "/fmp4/index.m3u8") return body(res, "application/vnd.apple.mpegurl", fmp4Playlist())
  if (path === "/live/session") return body(res, "application/vnd.apple.mpegurl", livePlaylist())
  if (path === "/fmp4/init.mp4") return body(res, "video/mp4", "init")
  if (path === "/ts/enc.key") return body(res, "application/octet-stream", "key")
  if (path.endsWith(".ts") || path.endsWith(".m4s")) return body(res, "video/mp2t", segment)
  res.writeHead(404)
  res.end()
})

function get(port: number, path: string, cookie?: string) {
  return fetch(`http://127.0.0.1:${port}${path}`, { headers: cookie ? { cookie } : {} })
}

async function main() {
  origin = `http://127.0.0.1:${await listen(jellyfin)}`
  const proxy = http.createServer((req, res) => {
    jellyfinProxy(req, res, () => {
      res.statusCode = 404
      res.end("not a proxy path")
    })
  })
  const port = await listen(proxy)
  // The app's own cookie, plus one that belongs to Jellyfin and must survive the trip.
  const cookie = `miru_server=${encodeURIComponent(origin)}; other=1`

  // A master playlist: the variant, the audio track and the I-frame playlist are all on Jellyfin.
  const masterResponse = await get(port, "/jf/hls/master.m3u8", cookie)
  const master = await masterResponse.text()
  check("a variant playlist is fetched through the proxy", master.includes("\n/jf/hls/ts/main.m3u8\n"), master)
  check(
    "an alternate audio track is fetched through the proxy",
    master.includes(`URI="/jf/hls/ts/audio.m3u8"`),
    master,
  )
  check(
    "an I-frame playlist is fetched through the proxy",
    master.includes(`URI="/jf/hls/ts/iframes.m3u8"`),
    master,
  )
  same(
    "the rewritten body is as long as the proxy says it is",
    Number(masterResponse.headers.get("content-length")),
    Buffer.byteLength(master),
  )

  // An encrypted transport stream: the key, the segments and everything that is not ours.
  const ts = await (await get(port, "/jf/hls/ts/main.m3u8", cookie)).text()
  check("an AES-128 key is fetched through the proxy", ts.includes(`URI="/jf/hls/ts/enc.key"`), ts)
  check("the key's IV is left alone", ts.includes("IV=0x0123456789ABCDEF0123456789ABCDEF"), ts)
  check("a key that is not fetched over the network is left alone", ts.includes('URI="skd://key-id-7"'), ts)
  check("an absolute segment is fetched through the proxy", ts.includes("\n/jf/hls/ts/seg1.ts\n"), ts)
  check("a root-relative segment is fetched through the proxy", ts.includes("\n/jf/hls/ts/seg2.ts\n"), ts)
  check("a segment relative to the playlist is left alone", ts.includes("\nseg0.ts\n"), ts)
  check(
    "a protocol-relative segment is left alone, as it already resolves against the proxy",
    ts.includes("\n//127.0.0.1:") && ts.includes("/hls/ts/seg3.ts\n"),
    ts,
  )
  check("a segment on another server is left alone", ts.includes(`${foreign}/remote/seg4.ts`), ts)
  check("a DATERANGE's X-ASSET-URI is not mistaken for a URI attribute", ts.includes(`X-ASSET-URI="${origin}/ads/ad1.mp4"`), ts)
  same("nothing but that X-ASSET-URI still names Jellyfin's origin", ts.split(origin).length - 1, 1)

  // An fMP4 stream: the init segment must come through the proxy, or playback never starts.
  const fmp4Response = await get(port, "/jf/hls/fmp4/index.m3u8", cookie)
  const fmp4 = await fmp4Response.text()
  check("an fMP4 init segment is fetched through the proxy", fmp4.includes(`URI="/jf/hls/fmp4/init.mp4"`), fmp4)
  check("an absolute fMP4 segment is fetched through the proxy", fmp4.includes("\n/jf/hls/fmp4/seg0.m4s\n"), fmp4)
  same("no absolute URL survives in the fMP4 playlist", fmp4.split(origin).length - 1, 0)
  same(
    "the rewritten fMP4 playlist is as long as the proxy says it is",
    Number(fmp4Response.headers.get("content-length")),
    Buffer.byteLength(fmp4),
  )
  check(
    "the playlist is still served as a playlist",
    String(fmp4Response.headers.get("content-type")).includes("mpegurl"),
    String(fmp4Response.headers.get("content-type")),
  )

  // A live session has no `.m3u8` in its path, so only the content type identifies it.
  const live = await (await get(port, "/jf/hls/live/session", cookie)).text()
  check("a playlist found by its content type is rewritten too", live.includes("\n/jf/hls/live/seg0.ts\n"), live)

  // Everything that is not a playlist is passed through untouched.
  const init = await get(port, "/jf/hls/fmp4/init.mp4", cookie)
  same("an init segment is passed through byte for byte", await init.text(), "init")
  same("and keeps its own content type", init.headers.get("content-type"), "video/mp4")
  const key = await get(port, "/jf/hls/ts/enc.key", cookie)
  same("a key file is passed through byte for byte", await key.text(), "key")

  // The server address is the proxy's own business: Jellyfin must not be handed it back.
  same(
    "the app's server cookie is not forwarded to Jellyfin",
    seen.find((entry) => entry.path === "/fmp4/index.m3u8")?.cookie,
    "other=1",
  )

  // With no server chosen yet there is nothing to proxy to, and the player is told so plainly.
  const missing = await get(port, "/jf/hls/fmp4/index.m3u8")
  same("a request with no server chosen is refused", missing.status, 400)
  same("and the refusal says why", await missing.text(), "Miru does not have a Jellyfin server yet.")

  // Anything that is not the proxy's path belongs to the app.
  const other = await get(port, "/library")
  same("a path that is not the proxy's is left to the app", other.status, 404)

  stop(proxy)
  stop(jellyfin)
  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`)
  if (failures > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
