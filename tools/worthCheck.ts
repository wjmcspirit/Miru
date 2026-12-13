/**
 * A focused check of the worth watching shelf: what it reads from the cache, how it chooses, and
 * what it will not do.
 *
 * The cache is a temporary copy of the shape TUVO writes - `matches.json` naming each title's TMDb
 * id, and one `movie-<id>.json` or `tv-<id>.json` beside it holding the provider's answer - so the
 * reading is exercised against real files. The choices are pure decisions over that data and are
 * asked directly. Nothing here touches the user's library, watch history or favourites, and nothing
 * talks to a provider: the shelf is only ever the answers already on disk.
 *
 * Run it with `npm run worthcheck`. Like the other harnesses here it is a check rather than a
 * suite: delete it when the project grows a real test runner.
 */
import { promises as fs } from "node:fs"
import { readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import type { LibraryEntry } from "../server/mediaLibrary"
import { createWorth, selectWorth, WORTH_LIMIT, type WorthFilm } from "../server/worth"
import { worthDetail } from "../src/lib/format"
import type { Item } from "../src/lib/types"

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

function entry(id: string, name: string, type: "Movie" | "Series" = "Movie"): LibraryEntry {
  return {
    item: { Id: id, Name: name, Type: type },
    ancestors: [],
    art: {},
    subtitles: [],
    streams: [],
    durationTicks: 0,
    size: 0,
  }
}

/** One title as the selection sees it, for the decisions that need no cache. */
function film(
  id: string,
  rating: number | null,
  genre = "Action",
  extra: string[] = [],
  kind: "Movie" | "Series" = "Movie",
): WorthFilm {
  return { id, kind, entry: entry(id, `Title ${id}`, kind), rating, genres: [genre, ...extra] }
}

const workspace = path.join(os.tmpdir(), `tuvo-worthcheck-${process.pid}`)

async function seedCache() {
  const metaDir = path.join(workspace, "meta")
  await fs.rm(workspace, { recursive: true, force: true })
  await fs.mkdir(metaDir, { recursive: true })
  // Every film the cache describes: an id, the provider's answer beside it. One film is matched but
  // never described, one is not matched at all, one has no usable score, and one has a score that
  // is not a number - none of them may reach the shelf.
  const catalogue: Record<string, { tmdbId: string; value: Record<string, unknown> }> = {
    a: { tmdbId: "101", value: { vote_average: 8.2, genres: [{ id: 28, name: "Action" }, { id: 53, name: "Thriller" }] } },
    b: { tmdbId: "102", value: { vote_average: 7.6, genres: [{ id: 18, name: "Drama" }] } },
    c: { tmdbId: "103", value: { vote_average: 0, genres: [{ id: 35, name: "Comedy" }] } },
    d: { tmdbId: "104", value: { genres: [{ id: 35, name: "Comedy" }] } },
    e: { tmdbId: "105", value: { vote_average: "9.1", genres: [{ name: "Animation" }] } },
    f: { tmdbId: "107", value: { vote_average: 7.9, genres: "not a list" } },
  }
  const matches: Record<string, unknown> = {}
  for (const [id, cached] of Object.entries(catalogue)) {
    matches[`movie:${id}`] = { kind: "movie", tmdbId: cached.tmdbId, title: id, source: "auto" }
  }
  // Every catalogued film has an answer except `g`: matched, but nothing on disk yet.
  matches["movie:g"] = { kind: "movie", tmdbId: "106", title: "g", source: "auto" }
  // `h` is not matched at all.
  for (const [id, cached] of Object.entries(catalogue)) {
    await fs.writeFile(path.join(metaDir, `movie-${cached.tmdbId}.json`), JSON.stringify({ at: Date.now(), value: cached.value }))
  }
  // A show, described the way the provider describes shows: the shelf may offer it too, and the
  // "more like this" row reads it as well.
  matches["tv:s"] = { kind: "tv", tmdbId: "801", title: "s", source: "auto" }
  await fs.writeFile(
    path.join(metaDir, "tv-801.json"),
    JSON.stringify({ at: Date.now(), value: { vote_average: 8.4, genres: [{ name: "Drama" }, { name: "Crime" }] } }),
  )
  await fs.writeFile(path.join(metaDir, "matches.json"), JSON.stringify(matches))
  const library = new Map<string, LibraryEntry>()
  for (const id of ["a", "b", "c", "d", "e", "f", "g", "h"]) library.set(id, entry(id, `Film ${id.toUpperCase()}`))
  library.set("s", entry("s", "Show S", "Series"))
  return { metaDir, library }
}

async function main() {
  const { metaDir, library } = await seedCache()
  const worth = createWorth({ cacheDir: workspace, entries: () => library })

  // ------------------------------------------------------------------ what the cache describes

  const built = await worth.index()
  const byId = new Map(built.map((one) => [one.id, one]))
  const ids = built.map((one) => one.id)
  same("the index reads every matched title the cache describes", ids, ["a", "b", "c", "d", "e", "f", "s"])
  same("a film's score comes from the cached answer", byId.get("a")?.rating, 8.2)
  same("and its genres, in the provider's order", byId.get("a")?.genres, ["Action", "Thriller"])
  same("a score sent as a number-like string is still a score", byId.get("e")?.rating, 9.1)
  same("genres that are not a list are no genres", byId.get("f")?.genres, [])
  same(
    "a title with genres and no usable score is still described",
    [byId.get("c")?.rating, byId.get("c")?.genres, byId.get("d")?.rating],
    [null, ["Comedy"], null],
  )
  same(
    "a show's score and genres are read from its cached answer",
    [byId.get("s")?.kind, byId.get("s")?.rating, byId.get("s")?.genres],
    ["Series", 8.4, ["Drama", "Crime"]],
  )
  check("an unmatched film is not described", !ids.includes("h"))
  check("a matched film with no cached answer is not described", !ids.includes("g"))

  // The shelf draws from the same index, but only from titles the provider scored: an unscored
  // title is a reference for "more like this", never an offer, and shows are eligible alongside
  // films.
  const fromIndex = selectWorth([...built, ...["p", "q", "r", "t", "u", "v"].map((id) => film(id, 8, "Action"))], { seed: "day" })
  const shelfIds = fromIndex.picks.map((pick) => pick.entry.item.Id)
  check("the shelf is drawn at all once rated titles are present", fromIndex.threshold === 7.5 && shelfIds.length >= 5)
  check("a title the provider scored zero is not on the shelf", !shelfIds.includes("c"), shelfIds.join(","))
  check("nor a title with no score at all", !shelfIds.includes("d"))
  check("a well-rated show is eligible", shelfIds.includes("s"), shelfIds.join(","))
  check(
    "and every card it offers is a film or a show",
    fromIndex.picks.every((pick) => pick.entry.item.Type === "Movie" || pick.entry.item.Type === "Series"),
  )

  // A match made later is seen without a restart: `matches.json` is the file the dashboard writes.
  const matchesFile = path.join(metaDir, "matches.json")
  const matches = JSON.parse(await fs.readFile(matchesFile, "utf8")) as Record<string, unknown>
  matches["movie:c"] = { kind: "movie", tmdbId: "103", title: "c", source: "user" }
  await fs.writeFile(path.join(metaDir, "movie-103.json"), JSON.stringify({ at: Date.now(), value: { vote_average: 7.7, genres: [{ name: "Comedy" }] } }))
  await new Promise((resolve) => setTimeout(resolve, 15))
  await fs.writeFile(matchesFile, JSON.stringify(matches))
  const afterMatch = (await worth.index()).map((one) => one.id)
  check("a match written to the cache invalidates what was built", afterMatch.includes("c"), afterMatch.join(","))

  // A refreshed answer is rewritten in place, which the stamp alone cannot see: the server
  // invalidates the index when it refreshes one, and that is what is asked here.
  await fs.writeFile(path.join(metaDir, "movie-101.json"), JSON.stringify({ at: Date.now(), value: { vote_average: 6.4, genres: [{ name: "Action" }] } }))
  worth.invalidate()
  same("a refreshed answer replaces the score the shelf was drawn from", (await worth.index()).find((one) => one.id === "a")?.rating, 6.4)

  // ------------------------------------------------------------------ how the shelf is chosen

  const many = (count: number, rating: number, genre: string) =>
    Array.from({ length: count }, (_, index) => film(`${genre}-${index}`, rating, genre))

  same(
    "7.5 is the score threshold, and a pool that fills a row is drawn from it",
    selectWorth(many(6, 7.5, "Action"), { seed: "day" }).threshold,
    7.5,
  )
  const belowThreshold = selectWorth([...many(4, 7.6, "Action"), ...many(2, 7.0, "Drama")], { seed: "day" })
  same(
    "a pool that cannot fill at 7.5 draws no lower shelf",
    [belowThreshold.threshold, belowThreshold.picks.length],
    [null, 0],
  )
  same("exactly 7.5 is eligible", selectWorth(many(6, 7.5, "Action"), { seed: "day" }).picks.length, 6)
  same("7.49 is not eligible", selectWorth(many(6, 7.49, "Action"), { seed: "day" }).picks.length, 0)
  const belowFloor = selectWorth(many(8, 6.4, "Action"), { seed: "day" })
  same("nothing below 7.5 is ever a shelf", [belowFloor.threshold, belowFloor.picks.length], [null, 0])
  same("fewer than five titles is no shelf", selectWorth(many(4, 9, "Action"), { seed: "day" }).picks.length, 0)
  same(
    "excluding titles can leave too few to draw a shelf",
    selectWorth(many(6, 8, "Action"), { seed: "day", exclude: ["Action-0", "Action-1"] }).picks.length,
    0,
  )
  same(
    "and one exclusion from a row of six still draws five",
    selectWorth(many(6, 8, "Action"), { seed: "day", exclude: ["Action-0"] }).picks.length,
    5,
  )

  const spread = [...many(10, 8, "Action"), ...many(10, 8, "Drama")]
  const capped = selectWorth(spread, { seed: "day", limit: 6 })
  const genres = capped.picks.map((pick) => pick.genre)
  same("at most three films of a primary genre, while the pool can fill the row", [genres.filter((g) => g === "Action").length, genres.filter((g) => g === "Drama").length], [3, 3])
  const relaxed = selectWorth(many(10, 8, "Action"), { seed: "day", limit: 10 })
  same("the genre cap is relaxed rather than leaving the row short", relaxed.picks.length, 10)
  same("and never more than twenty cards", selectWorth(many(40, 8, "Action"), { seed: "day", limit: 100 }).picks.length, WORTH_LIMIT)
  same("a row is never longer than the pool", selectWorth(many(7, 8, "Action"), { seed: "day" }).picks.length, 7)

  // A personal score steers the shelf without touching the critic score. Four or lower removes
  // the title; eight or more puts it first and brings its genres forward with it.
  const personalPool = [...many(5, 8, "Action"), ...many(5, 8, "Drama")]
  const dismissed = selectWorth(personalPool, { seed: "day", personalRatings: new Map([["Action-0", 3]]) })
  check("a title rated four or lower is not recommended", !dismissed.picks.some((pick) => pick.entry.item.Id === "Action-0"), dismissed.picks.map((pick) => pick.entry.item.Id).join(","))
  const loved = selectWorth(personalPool, { seed: "day", personalRatings: new Map([["Action-0", 9]]) })
  same("a highly rated title leads its shelf", loved.picks[0]?.entry.item.Id, "Action-0")
  check("and its genre neighbours follow it", loved.picks.slice(0, 3).every((pick) => pick.genre === "Action"), loved.picks.map((pick) => `${pick.entry.item.Id}:${pick.genre}`).join(","))

  const seedPool = [...many(15, 8, "Action"), ...many(15, 7.9, "Drama")]
  const morning = selectWorth(seedPool, { seed: "2026-11-29:user" }).picks.map((pick) => pick.entry.item.Id)
  const again = selectWorth(seedPool, { seed: "2026-11-29:user" }).picks.map((pick) => pick.entry.item.Id)
  const tomorrow = selectWorth(seedPool, { seed: "2026-11-30:user" }).picks.map((pick) => pick.entry.item.Id)
  same("the same seed draws the same shelf, in the same order", again, morning)
  check("a different seed draws a different shelf", JSON.stringify(tomorrow) !== JSON.stringify(morning))

  // ------------------------------------------------------------------ what a card says

  const card: Item = { Id: "a", Name: "Film A", Type: "Movie", CommunityRating: 8.2, Genres: ["Action", "Thriller"] }
  same("a card states the score it was chosen for and its genre", worthDetail(card), "8.2 ★  ·  Action")
  same("a show card states the same facts", worthDetail({ ...card, Type: "Series" }), "8.2 ★  ·  Action")
  same("a title with no genre states only its score", worthDetail({ ...card, Genres: [] }), "8.2 ★")
  same("a title with no score states only its genre", worthDetail({ ...card, CommunityRating: undefined }), "Action")
  same("a viewer who has asked for no ratings sees the genre", worthDetail(card, "none"), "Action")
  same("and a card with neither says nothing", worthDetail({ Id: "x", Name: "X", Type: "Movie" }), "")

  // ------------------------------------------------------------------ what it will not do

  const source = readFileSync("server/worth.ts", "utf8")
  check("the shelf reads no network", !/\bfetch\s*\(|node:https?|from "node:net"/.test(source))
  check("it writes no file", !/\bfs\.write|writeFile|mkdir/.test(source))
  check("and keeps no persisted state of its own", !/JSON\.stringify\(/.test(source))

  await fs.rm(workspace, { recursive: true, force: true })
  console.log(failures === 0 ? "\nAll worth checks passed." : `\n${failures} check(s) failed.`)
  if (failures > 0) throw new Error(`${failures} check(s) failed`)
}

await main()
