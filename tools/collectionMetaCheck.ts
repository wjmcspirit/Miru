/**
 * A focused check of where a collection's synopsis comes from.
 *
 * A film's provider answer names its collection but says nothing about it; the prose lives on the
 * collection's own record, which is a separate request and is kept beside the films' answers. Two
 * things are checked here, and the second matters more than the first: that a record the provider
 * gave is fetched once, cached and read by the collection page, and that a collection with no
 * record - or one the provider left blank - is drawn with no synopsis at all, rather than with one
 * of its films' synopses or an invented one.
 *
 * The provider's fetch layer is run for real against a stubbed `fetch`, so the request itself, the
 * file it is kept in and the second read that costs no request are all part of what is checked.
 *
 * Run it with `npm run collectionmetacheck`. Like the other harnesses here it is a check rather than
 * a suite: delete it when the project grows a real test runner.
 */
import { promises as fs } from "node:fs"
import path from "node:path"
import { createCollections } from "../server/collections"
import type { LibraryEntry } from "../server/mediaLibrary"
import { createTmdbProvider } from "../server/metadata/tmdb"
import { createMetadata } from "../server/tmdb"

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

const workspace = path.join(process.cwd(), "node_modules", ".miru", "collectionMetaCheck")
const cacheDir = path.join(workspace, "cache")
const metaDir = path.join(cacheDir, "meta")

/** Every request the client made, in order, as `path?query`. */
const asked: string[] = []
/** What the stubbed provider answers, by path. Anything unlisted is a 404, as TMDb answers unknown ids. */
const answers: Record<string, { status: number; body: unknown }> = {}

function installFetch() {
  ;(globalThis as unknown as { fetch: typeof fetch }).fetch = (async (input: unknown) => {
    const url = new URL(String(input))
    // The client's base already ends in TMDb's version segment, so the answers are keyed by the
    // API's own path without it: `/collection/777`, not `/3/collection/777`.
    const route = url.pathname.replace(/^\/3(?=\/)/, "")
    asked.push(`${route}${url.search}`)
    const found = answers[route]
    return new Response(JSON.stringify(found?.body ?? { Message: "Not found." }), {
      status: found?.status ?? 404,
      headers: { "Content-Type": "application/json" },
    })
  }) as typeof fetch
}

function film(id: string, name: string, year: number): LibraryEntry {
  return {
    item: { Id: id, Name: name, Type: "Movie", ProductionYear: year },
    ancestors: [],
    art: {},
    subtitles: [],
    streams: [],
    durationTicks: 0,
    size: 0,
  }
}

async function writeAnswer(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify({ at: Date.now(), value }), "utf8")
}

async function main() {
  await fs.rm(workspace, { recursive: true, force: true })
  await fs.mkdir(metaDir, { recursive: true })
  installFetch()

  /* ------------------------------------------------------------- the record it is asked for */

  answers["/collection/777"] = {
    status: 200,
    body: {
      id: 777,
      name: "Sample Saga",
      overview: "  A saga of five films, told out of order.  ",
      poster_path: "/saga.jpg",
      backdrop_path: "/saga-wide.jpg",
    },
  }
  const metadata = createMetadata({ cacheDir, apiKey: () => "test-key", log: () => {} })

  same("a collection's record is the provider's own, trimmed", await metadata.collection("777"), {
    id: "777",
    name: "Sample Saga",
    overview: "A saga of five films, told out of order.",
    poster: "https://image.tmdb.org/t/p/w342/saga.jpg",
    backdrop: "https://image.tmdb.org/t/p/w780/saga-wide.jpg",
  })
  check("it asks the collection endpoint once", asked.length === 1 && asked[0].startsWith("/collection/777?"), asked[0] || "no request")
  check(
    "and asks it the way every other answer is asked for",
    /api_key=test-key/.test(asked[0] || "") && /language=en-US/.test(asked[0] || ""),
    asked[0] || "",
  )

  const kept = JSON.parse(await fs.readFile(path.join(metaDir, "collection-777.json"), "utf8")) as {
    at?: number
    value?: { overview?: string; name?: string }
  }
  // The cache keeps the provider's answer as it came, the way a film's answer is kept; trimming is
  // what the mapping does on the way out, and that is checked above.
  check(
    "the answer is kept in the metadata cache beside the films' answers",
    typeof kept.at === "number" && kept.value?.overview?.trim() === "A saga of five films, told out of order." && kept.value?.name === "Sample Saga",
  )

  await metadata.collection("777")
  check("a second read costs no request at all", asked.length === 1, `${asked.length} requests`)

  /* ------------------------------------------------------------------- when there is no record */

  same("a collection the provider does not know answers null", await metadata.collection("404"), null)
  check("and is asked about once", asked.length === 2, `${asked.length} requests`)
  same("a read inside the failure window answers null again", await metadata.collection("404"), null)
  check("without asking a second time", asked.length === 2, `${asked.length} requests`)
  same("an empty id asks for nothing", await metadata.collection(""), null)
  check("and makes no request", asked.length === 2, `${asked.length} requests`)

  answers["/collection/888"] = { status: 200, body: { id: 888, name: "Blank Saga", overview: "   " } }
  same("a record with no prose has an empty overview, not a made-up one", (await metadata.collection("888"))?.overview, "")

  const provider = createTmdbProvider({ cacheDir, apiKey: () => "test-key", log: () => {} })
  check("TMDb declares that it can describe collections", provider.capabilities.collectionOverview === true)
  check("and answers about one", (await provider.collection?.("777"))?.name === "Sample Saga")

  /* ------------------------------------------------------------- what a collection page is drawn with */

  const entries = new Map<string, LibraryEntry>([
    ["f1", film("f1", "First Saga Film", 2019)],
    ["f2", film("f2", "Second Saga Film", 2021)],
  ])
  await fs.writeFile(
    path.join(metaDir, "matches.json"),
    JSON.stringify({
      "movie:f1": { kind: "movie", tmdbId: "9001", title: "First Saga Film", source: "auto" },
      "movie:f2": { kind: "movie", tmdbId: "9002", title: "Second Saga Film", source: "auto" },
    }),
  )
  // Both films' own answers carry a synopsis: a collection must never be given one of these.
  await writeAnswer(path.join(metaDir, "movie-9001.json"), {
    release_date: "2019-03-01",
    overview: "The first film's own synopsis.",
    belongs_to_collection: { id: 777, name: "Sample Saga" },
  })
  await writeAnswer(path.join(metaDir, "movie-9002.json"), {
    release_date: "2021-05-01",
    overview: "The second film's own synopsis.",
    belongs_to_collection: { id: 777, name: "Sample Saga" },
  })
  const collections = () =>
    createCollections({ cacheDir, entries: () => entries, illustrated: () => ({ poster: true, backdrop: true }) })

  await fs.rm(path.join(metaDir, "collection-777.json"), { force: true })
  const without = await collections().index()
  const bare = without.collections[0]
  check("the films still make a collection", without.collections.length === 1, `${without.collections.length} collections`)
  check("a collection with no record of its own has no overview", bare?.entry.item.Overview === undefined, String(bare?.entry.item.Overview))
  check("and its own field says so plainly", bare?.overview === "", JSON.stringify(bare?.overview))
  check("it is never given one of its films' synopses", bare?.entry.item.Overview !== "The first film's own synopsis.")
  check("the provider's id is kept for the next question", bare?.tmdbId === "777", String(bare?.tmdbId))

  await writeAnswer(path.join(metaDir, "collection-777.json"), { id: 777, name: "Sample Saga", overview: "A saga of five films." })
  const withRecord = await collections().index()
  check(
    "a collection with a record is drawn with the provider's prose",
    withRecord.collections[0]?.entry.item.Overview === "A saga of five films.",
    String(withRecord.collections[0]?.entry.item.Overview),
  )

  await writeAnswer(path.join(metaDir, "collection-777.json"), { id: 777, name: "Sample Saga", overview: "   " })
  const blankRecord = await collections().index()
  check("a record the provider left blank is drawn as no synopsis", blankRecord.collections[0]?.entry.item.Overview === undefined)

  console.log(failures === 0 ? "\nEverything passed" : `\n${failures} check(s) failed`)
  process.exitCode = failures === 0 ? 0 : 1
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
