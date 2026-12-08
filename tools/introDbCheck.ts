/**
 * A focused check of TheIntroDB lookup: what it asks, how milliseconds become ticks, which answers
 * are kept and how long, and that a failure is never more than "no answer".
 *
 * The network is replaced by a stub, so this runs offline and asserts the exact request the server
 * makes. Nothing here touches a library or a running server.
 *
 * Run it with `npm run introdbcheck`.
 */
import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"
import { IntroDb, type IntroDbQuery } from "../server/introdb"
import { TICKS } from "../server/segments"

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

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "miru-introdb-"))
const file = path.join(dir, "introdb.json")

interface Call {
  url: string
}

function stub(respond: (url: string, count: number) => { status: number; body?: unknown }) {
  const calls: Call[] = []
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input)
    calls.push({ url })
    const answer = respond(url, calls.length)
    return new Response(answer.body === undefined ? "" : JSON.stringify(answer.body), {
      status: answer.status,
      headers: { "content-type": "application/json" },
    })
  }) as typeof fetch
  return { calls, fetchImpl }
}

const episode: IntroDbQuery = {
  tmdbId: "71663",
  kind: "tv",
  season: 1,
  episode: 2,
  durationTicks: 6500 * TICKS,
  itemId: "ep1",
}

// A full answer: a title sequence that opens the file, a recap, a preview and credits that run to
// the end. The nulls are what the API uses for "from the start" and "to the end".
const full = stub(() => ({
  status: 200,
  body: {
    intro: [{ start_ms: null, end_ms: 23000 }],
    recap: [{ start_ms: 25000, end_ms: 134000 }],
    preview: [{ start_ms: 1680000, end_ms: 1740000 }],
    credits: [{ start_ms: 5801777, end_ms: null }],
  },
}))

const db = new IntroDb(file, { fetch: full.fetchImpl })
await db.load()
const segments = await db.segments(episode)

same("all four groups become segments", segments.map((segment) => segment.Type), ["Intro", "Recap", "Preview", "Outro"])
same("a null start means the file's own start", segments[0].StartTicks, 0)
same("intro end is the database's milliseconds", segments[0].EndTicks, 23 * TICKS)
same("credits start is kept", segments[3].StartTicks, Math.round(5801.777 * TICKS))
same("a null credits end means the end of the file", segments[3].EndTicks, 6500 * TICKS)
same("the segment is tied to the item that was asked about", segments[0].ItemId, "ep1")
same("the request names TMDb, the episode and the duration", full.calls[0].url, "https://api.theintrodb.org/v4/media?tmdb_id=71663&type=tv&season=1&episode=2&duration_ms=6500000")

same("the second ask is answered from the file", (await db.segments(episode)).length, 4)
same("and the database was asked once", full.calls.length, 1)

// The answer survives a restart: the next server start reads it instead of asking again.
const reopenedCalls = stub(() => ({ status: 200, body: {} }))
const reopened = new IntroDb(file, { fetch: reopenedCalls.fetchImpl })
await reopened.load()
same("a kept answer is read back after a restart", reopened.size(), 1)
same("and used without a request", (await reopened.segments(episode)).length, 4)
same("no request was made after the restart", reopenedCalls.calls.length, 0)

// Nothing submitted yet is ordinary, and is remembered briefly so every playback does not ask.
const missing = stub(() => ({ status: 404, body: { error: "no submissions for this media", code: "no_submissions" } }))
const missingDb = new IntroDb(path.join(dir, "missing.json"), { fetch: missing.fetchImpl })
await missingDb.load()
same("a title nobody has timed answers with nothing", (await missingDb.segments({ ...episode, episode: 3 })).length, 0)
same("and that is remembered", (await missingDb.segments({ ...episode, episode: 3 })).length, 0)
same("so it is not asked again", missing.calls.length, 1)

// A broken answer is not remembered: the next playback tries again.
const broken = stub(() => ({ status: 500 }))
const brokenDb = new IntroDb(path.join(dir, "broken.json"), { fetch: broken.fetchImpl })
await brokenDb.load()
same("a failing database gives no segments", (await brokenDb.segments({ ...episode, episode: 4 })).length, 0)
await brokenDb.segments({ ...episode, episode: 4 })
same("and a failure is not kept", broken.calls.length, 2)

// A network error is the same kind of nothing.
let threw = 0
const offline = (async () => {
  threw += 1
  throw new Error("offline")
}) as typeof fetch
same("an unreachable database gives no segments", (await new IntroDb(path.join(dir, "offline.json"), { fetch: offline }).segments(episode)).length, 0)
check("and the failure was seen", threw === 1)

// Limits keep a nonsense interval from becoming a button.
const silly = stub(() => ({
  status: 200,
      body: { intro: [{ start_ms: 0, end_ms: 660000 }], credits: [{ start_ms: 1000, end_ms: 2000 }] },
}))
const sillySegments = await new IntroDb(path.join(dir, "silly.json"), { fetch: silly.fetchImpl }).segments(episode)
same("a ten-minute 'intro' is not a title sequence", sillySegments.length, 0)

// Movies are addressed without a season or an episode.
const movieStub = stub(() => ({ status: 200, body: { intro: [{ start_ms: 30000, end_ms: 90000 }] } }))
await new IntroDb(path.join(dir, "movie.json"), { fetch: movieStub.fetchImpl }).segments({
  tmdbId: "169",
  kind: "movie",
  durationTicks: 7200 * TICKS,
  itemId: "film",
})
check("a movie is asked without episode numbers", movieStub.calls[0].url.startsWith("https://api.theintrodb.org/v4/media?tmdb_id=169&type=movie&duration_ms=7200000"), movieStub.calls[0].url)

// An item with no identity at all is never sent anywhere.
const noId = stub(() => ({ status: 200, body: {} }))
same("a title with no identifier asks nothing", (await new IntroDb(path.join(dir, "noid.json"), { fetch: noId.fetchImpl }).segments({ ...episode, tmdbId: null })).length, 0)
same("no request was made", noId.calls.length, 0)

await fs.rm(dir, { recursive: true, force: true })

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`)
  process.exit(1)
}
console.log("\nAll TheIntroDB checks passed.")
