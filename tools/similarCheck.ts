/**
 * A focused check of the "more like this" row: what it reads from the cache, how it ranks, and what
 * it refuses to do.
 *
 * The index is exercised against a temporary copy of the shape MIRU writes - `matches.json` naming
 * each title's TMDb id, and one cached answer beside it - so the reading is real files and the
 * decisions are pure. Nothing here talks to a provider, writes to the user's cache, or touches the
 * library, watch history or favourites.
 *
 * Run it with `npm run similarcheck`.
 */
import { promises as fs } from "node:fs"
import { readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import type { LibraryEntry } from "../server/mediaLibrary"
import { createWorth, type WorthFilm } from "../server/worth"
import {
  selectSimilar,
  SIMILAR_GENRE_CAP,
  SIMILAR_LIMIT,
  SIMILAR_MAX_LIMIT,
  SIMILAR_MIN_RATING,
} from "../server/similar"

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
function title(
  id: string,
  rating: number | null,
  genres: string[],
  kind: "Movie" | "Series" = "Movie",
): WorthFilm {
  return { id, kind, entry: entry(id, `Title ${id}`, kind), rating, genres }
}

const workspace = path.join(os.tmpdir(), `miru-similarcheck-${process.pid}`)

async function seedCache() {
  const metaDir = path.join(workspace, "meta")
  await fs.rm(workspace, { recursive: true, force: true })
  await fs.mkdir(metaDir, { recursive: true })
  const movies: Record<string, { tmdbId: string; value: Record<string, unknown> }> = {
    a: { tmdbId: "601", value: { vote_average: 8.1, genres: [{ name: "Action" }, { name: "Thriller" }] } },
    // Genres but no score: a title that says what it is, but not that it is worth offering.
    b: { tmdbId: "602", value: { genres: [{ name: "Action" }] } },
  }
  const matches: Record<string, unknown> = {}
  for (const [id, cached] of Object.entries(movies)) {
    matches[`movie:${id}`] = { kind: "movie", tmdbId: cached.tmdbId, title: id, source: "auto" }
    await fs.writeFile(path.join(metaDir, `movie-${cached.tmdbId}.json`), JSON.stringify({ at: Date.now(), value: cached.value }))
  }
  // A matched film whose answer was never fetched, and one that was never matched.
  matches["movie:c"] = { kind: "movie", tmdbId: "603", title: "c", source: "auto" }
  // A show, described the way the provider describes shows.
  matches["tv:s"] = { kind: "tv", tmdbId: "701", title: "s", source: "auto" }
  await fs.writeFile(
    path.join(metaDir, "tv-701.json"),
    JSON.stringify({ at: Date.now(), value: { name: "Show S", vote_average: 8.4, genres: [{ name: "Drama" }, { name: "Crime" }] } }),
  )
  await fs.writeFile(path.join(metaDir, "matches.json"), JSON.stringify(matches))
  const library = new Map<string, LibraryEntry>()
  library.set("a", entry("a", "Film A"))
  library.set("b", entry("b", "Film B"))
  library.set("c", entry("c", "Film C"))
  library.set("s", entry("s", "Show S", "Series"))
  return library
}

const many = (count: number, rating: number, genres: string[], kind: "Movie" | "Series" = "Movie", prefix = "x") =>
  Array.from({ length: count }, (_, index) => title(`${prefix}-${index}`, rating, genres, kind))

async function main() {
  const library = await seedCache()
  const worth = createWorth({ cacheDir: workspace, entries: () => library })
  const built = await worth.index()
  const byId = new Map(built.map((one) => [one.id, one]))

  // ------------------------------------------------------------------ what the index describes

  same("the index describes films and shows", built.map((one) => `${one.id}:${one.kind}`), ["a:Movie", "b:Movie", "s:Series"])
  same("a film's score and genres come from its cached answer", [byId.get("a")?.rating, byId.get("a")?.genres], [8.1, ["Action", "Thriller"]])
  same("a show's score and genres come from its cached answer", [byId.get("s")?.rating, byId.get("s")?.genres], [8.4, ["Drama", "Crime"]])
  same("a title with genres and no score is still described", [byId.get("b")?.rating, byId.get("b")?.genres], [null, ["Action"]])
  check("a matched title with no cached answer is not described", !byId.has("c"))

  // ------------------------------------------------------------------ what is similar

  const source = title("src", 8.0, ["Action", "Thriller"])
  const pool = [
    source,
    title("both", 7.0, ["Action", "Thriller"]),
    title("one", 9.5, ["Thriller"]),
    title("none", 9.9, ["Comedy"]),
  ]
  same(
    "only titles filed under a shared genre are offered, nearest first",
    selectSimilar(pool, source).map((pick) => pick.id),
    ["both", "one"],
  )
  same("the score says why: three a shared genre, two for a shared primary", selectSimilar(pool, source).map((pick) => pick.score), [8, 3])
  check("a title with no shared genre is never offered", !selectSimilar(pool, source).some((pick) => pick.id === "none"))

  const primary = [
    source,
    title("swapped", 7.0, ["Thriller", "Action"]),
    title("primary", 7.0, ["Action", "Drama"]),
  ]
  same(
    "a shared primary genre breaks an equal overlap",
    selectSimilar(primary, source).map((pick) => pick.id),
    ["swapped", "primary"],
  )
  same("and only the shared primary carries the bonus", selectSimilar(primary, source).map((pick) => pick.score), [6, 5])

  const rated = [source, title("low", 7.1, ["Thriller"]), title("high", 8.9, ["Thriller"])]
  same("among equal scores the better rated comes first", selectSimilar(rated, source).map((pick) => pick.id), ["high", "low"])
  const ids = [source, title("b", 8.0, ["Thriller"]), title("a", 8.0, ["Thriller"])]
  same("and equal rating falls back to the item id", selectSimilar(ids, source).map((pick) => pick.id), ["a", "b"])

  check("a title is never recommended to itself", !selectSimilar([source, ...pool], source).some((pick) => pick.id === "src"))

  const mixed = [source, title("film", 8.0, ["Action", "Thriller"]), title("show", 8.0, ["Action", "Thriller"], "Series")]
  same("a film is answered with films only", selectSimilar(mixed, source).map((pick) => pick.entry.item.Type), ["Movie"])
  const showSource = title("show-src", 8.0, ["Drama"], "Series")
  same(
    "and a show is answered with shows only",
    selectSimilar([showSource, title("film", 8.0, ["Drama"]), title("other", 8.0, ["Drama"], "Series")], showSource).map(
      (pick) => pick.entry.item.Type,
    ),
    ["Series"],
  )

  const genreless = [source, title("plain", 9.0, []), title("known", 7.0, ["Action"])]
  same("a title with no cached genres is never offered", selectSimilar(genreless, source).map((pick) => pick.id), ["known"])

  const floor = [source, title("below", 5.9, ["Action"]), title("at", 6.0, ["Action"])]
  same("5.9 is below the floor and 6.0 at it", selectSimilar(floor, source).map((pick) => pick.id), ["at"])
  check("the floor is the one the row states", SIMILAR_MIN_RATING === 6.0)

  // ------------------------------------------------------------------ how many, and how varied

  const crowd = [source, ...many(20, 8.0, ["Action"], "Movie", "c")]
  same("sixteen is the default", selectSimilar(crowd, source).length, SIMILAR_LIMIT)
  same("a limit is honoured", selectSimilar(crowd, source, { limit: 5 }).length, 5)
  same("a limit of zero still asks for one", selectSimilar(crowd, source, { limit: 0 }).length, 1)
  same("and no more than fifty are ever drawn", selectSimilar([source, ...many(60, 8.0, ["Action"], "Movie", "c")], source, { limit: 500 }).length, SIMILAR_MAX_LIMIT)

  // Two kinds of candidate, both sharing a genre with the reference but filed under a different
  // primary one: the cap applies to the primary genre, so both kinds may appear.
  const varied = [
    source,
    ...many(8, 8.0, ["Action", "Thriller"], "Movie", "action"),
    ...many(2, 7.0, ["Thriller", "Action"], "Movie", "thriller"),
  ]
  const capped = selectSimilar(varied, source, { limit: 6 })
  same(
    "four of one primary genre is enough while another kind is left",
    [capped.filter((pick) => pick.id.startsWith("action")).length, capped.filter((pick) => pick.id.startsWith("thriller")).length],
    [SIMILAR_GENRE_CAP, 2],
  )
  const relaxed = selectSimilar([source, ...many(10, 8.0, ["Action"], "Movie", "action")], source, { limit: 6 })
  same("the cap is relaxed rather than leaving the row short", relaxed.length, 6)

  const excluded = [source, title("skip", 9.0, ["Action"]), title("keep", 7.0, ["Action"])]
  same("an excluded id is never offered", selectSimilar(excluded, source, { exclude: ["skip"] }).map((pick) => pick.id), ["keep"])

  const single = title("one-genre", 7.0, ["Comedy"])
  same(
    "a one-genre reference still fills its row",
    selectSimilar([single, ...many(8, 7.0, ["Comedy"], "Movie", "c")], single, { limit: 5 }).length,
    5,
  )
  same("a reference with no genres has no list", selectSimilar([title("plain", 9.0, []), ...crowd], title("plain", 9.0, [])), [])

  const once = selectSimilar(crowd, source).map((pick) => pick.id)
  const twice = selectSimilar(crowd, source).map((pick) => pick.id)
  same("the same question always draws the same list, in the same order", twice, once)

  // ------------------------------------------------------------------ what it will not do

  const sourceText = readFileSync("server/similar.ts", "utf8")
  check("the row reads no network", !/\bfetch\s*\(|node:https?|node:net/.test(sourceText))
  check("it writes no file", !/node:fs|writeFile|mkdir/.test(sourceText))
  check("it starts no timer", !/setTimeout|setInterval/.test(sourceText))
  check("and keeps no persisted state of its own", !/JSON\.stringify\(/.test(sourceText))

  await fs.rm(workspace, { recursive: true, force: true })
  console.log(failures === 0 ? "\nAll similar checks passed." : `\n${failures} check(s) failed.`)
  if (failures > 0) throw new Error(`${failures} check(s) failed`)
}

await main()
