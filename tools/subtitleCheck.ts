import assert from "node:assert/strict"
import { downloadSubtitle, movieHash, searchSubtitles, sidecarName } from "../server/subtitles"
import { writeFileSync } from "node:fs"

const creds = { apiKey: "test-key", username: "u", password: "p" }
const calls: string[] = []
const fake = (async (url: string, init?: RequestInit) => {
  calls.push(`${init?.method || "GET"} ${url}`)
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
  if (url.includes("/subtitles?")) {
    return json({ data: [{ attributes: { language: "en", release: "Rel", download_count: 9, files: [{ file_id: 42, file_name: "a.srt" }] } }, { attributes: {} }] })
  }
  if (url.endsWith("/login")) return json({ token: "tok" })
  if (url.endsWith("/download")) {
    assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer tok")
    return json({ link: "https://dl.example.com/x.srt", remaining: 7 })
  }
  return new Response("1\n00:00:01,000 --> 00:00:02,000\nHi\n", { status: 200 })
}) as unknown as typeof fetch

const found = await searchSubtitles(creds, { title: "Film", year: 2001, tmdbId: "12", language: "en" }, fake)
assert.equal(found.length, 1)
assert.equal(found[0].fileId, 42)
assert.ok(calls[0].includes("tmdb_id=12") && calls[0].includes("languages=en"))
const episode = await searchSubtitles(creds, { title: "Show", season: 2, episode: 3, language: "fr" }, fake)
assert.equal(episode.length, 1)
assert.ok(calls[1].includes("season_number=2") && calls[1].includes("episode_number=3") && calls[1].includes("type=episode"))
const file = await downloadSubtitle(creds, 42, fake)
assert.ok(file.text.includes("Hi"))
assert.equal(file.remaining, 7)
await assert.rejects(downloadSubtitle(creds, 0, fake))
assert.equal(sidecarName("Film (2001)", "EN"), "Film (2001).en.srt")
writeFileSync("/tmp/hashtest.bin", Buffer.alloc(200000, 1))
const hash = await movieHash("/tmp/hashtest.bin")
assert.equal(hash?.length, 16)
assert.equal(await movieHash("/tmp/does-not-exist.bin"), null)
console.log("Subtitle search checks passed")
