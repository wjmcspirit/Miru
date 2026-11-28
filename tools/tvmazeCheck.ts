/**
 * A focused check of the TVmaze shadow provider.
 *
 * The pure decisions are checked against fixtures — HTML-to-text, cast and crew roles, season and
 * episode grouping, specials, and the refusal to guess between two shows with the same name. The
 * provider is then driven against a stubbed `fetch`, which is what checks the network behaviour
 * without depending on TVmaze being up: retries, Retry-After, invalid JSON, failure caching, and
 * de-duplication of concurrent identical requests.
 *
 * The isolation group is the point of the whole exercise: no TMDb host is ever contacted, a film is
 * answered without a single request, nothing is written outside `tvmaze/`, no image is ever stored,
 * and a comparison never asks the primary provider to match or fetch.
 *
 * Run it with `npm run tvmazeCheck`. Set `MIRU_TVMAZE_LIVE=1` to add live reads.
 */
import { promises as fs } from "node:fs"
import path from "node:path"
import {
  castOf,
  chooseShow,
  createTvmazeProvider,
  crewByRole,
  detailsFromShow,
  episodeFromTvmaze,
  episodesOfSeason,
  premiereYear,
  seasonsOf,
  stripHtml,
  TVMAZE_CAPABILITIES,
  type TvmazeCastEntry,
  type TvmazeCrewEntry,
  type TvmazeEpisode,
  type TvmazeSeason,
  type TvmazeShow,
} from "../server/metadata/tvmaze"
import { compareTvmazeShadow } from "../server/metadata/shadow"
import { hasCapability, type MetadataProvider, type MetaItem } from "../server/metadata/provider"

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

async function exists(file: string) {
  return fs.access(file).then(
    () => true,
    () => false,
  )
}

async function filesUnder(dir: string): Promise<string[]> {
  const found: string[] = []
  const walk = async (current: string) => {
    const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) await walk(full)
      else found.push(full)
    }
  }
  await walk(dir)
  return found
}

// ---------------------------------------------------------------- fixtures

const SHOW: TvmazeShow = {
  id: 169,
  url: "https://www.tvmaze.com/shows/169/breaking-bad",
  name: "Breaking Bad",
  type: "Scripted",
  language: "English",
  genres: ["Drama", "Crime", "Thriller"],
  status: "Ended",
  runtime: 60,
  averageRuntime: 47,
  premiered: "2008-01-20",
  ended: "2013-09-29",
  officialSite: "https://www.amc.com/shows/breaking-bad",
  rating: { average: 9.2 },
  network: { id: 20, name: "AMC", country: { name: "United States", code: "US" } },
  webChannel: null,
  image: { medium: "https://static.tvmaze.test/medium.jpg", original: "https://static.tvmaze.test/original.jpg" },
  summary: "<p>Breaking Bad is an American crime drama <b>television series</b>.</p><p>It follows Walter White.</p>",
  externals: { tvrage: 18164, thetvdb: 81189, imdb: "tt0903747" },
}

const CAST: TvmazeCastEntry[] = [
  { person: { id: 1, name: "Bryan Cranston" }, character: { id: 11, name: "Walter White" } },
  { person: { id: 2, name: "Aaron Paul" }, character: { id: 12, name: "Jesse Pinkman" } },
  { person: { id: 3, name: "Anna Gunn" }, character: { id: 13, name: "Skyler White" } },
]

const CREW: TvmazeCrewEntry[] = [
  { type: "Creator", person: { id: 9, name: "Vince Gilligan" } },
  { type: "Executive Producer", person: { id: 9, name: "Vince Gilligan" } },
  { type: "Director", person: { id: 10, name: "Rian Johnson" } },
  { type: "Writer", person: { id: 9, name: "Vince Gilligan" } },
  { type: "Composer", person: { id: 14, name: "Dave Porter" } },
]

const SEASONS: TvmazeSeason[] = [
  { id: 2, number: 2, name: "Season 2", episodeOrder: 13, premiereDate: "2009-03-08" },
  { id: 1, number: 1, name: "Season 1", episodeOrder: 7, premiereDate: "2008-01-20", summary: "<p>Seven episodes.</p>" },
  { id: 3, number: 0, name: "Specials", episodeOrder: null },
]

const EPISODES: TvmazeEpisode[] = [
  {
    id: 101,
    url: "https://www.tvmaze.com/episodes/101",
    name: "Pilot",
    season: 1,
    number: 1,
    type: "regular",
    airdate: "2008-01-20",
    airtime: "22:00",
    runtime: 58,
    rating: { average: 8.7 },
    image: { medium: "https://static.tvmaze.test/101.jpg" },
    summary: "<p>Walter White begins <i>his</i> descent.</p>",
  },
  { id: 102, name: "Cat's in the Bag...", season: 1, number: 2, type: "regular", airdate: "2008-01-27", runtime: 48 },
  { id: 201, name: "Seven Thirty-Seven", season: 2, number: 1, type: "regular", airdate: "2009-03-08", runtime: 47 },
  {
    id: 301,
    name: "Behind the Scenes",
    season: 0,
    number: null,
    type: "significant_special",
    airdate: null,
    runtime: null,
    summary: null,
  },
]

// ---------------------------------------------------------------- text helpers

same("a paragraph's tags are removed", stripHtml("<p>Walter White begins.</p>"), "Walter White begins.")
same("an inline tag leaves no gap", stripHtml("<p>Breaking <b>Bad</b>.</p>"), "Breaking Bad.")
same("two paragraphs stay apart", stripHtml("<p>One.</p><p>Two.</p>"), "One.\n\nTwo.")
same("entities are decoded", stripHtml("<p>Tom &amp; Jerry&#39;s &quot;show&quot;</p>"), "Tom & Jerry's \"show\"")
same("a numeric hex entity is decoded", stripHtml("A&#x2014;B"), "A—B")
same("no summary is no string", stripHtml(null), undefined)
same("an empty summary is no string", stripHtml("<p></p>"), undefined)

// ---------------------------------------------------------------- pure helpers

same("the premiere year is read", premiereYear(SHOW), 2008)
same("a show with no premiere has no year", premiereYear({ premiered: null }), undefined)
same("an impossible year is refused", premiereYear({ premiered: "1500-01-01" }), undefined)

const credits = castOf(CAST)
same(
  "cast keeps its order, its characters and its identifiers",
  credits?.[0],
  { name: "Bryan Cranston", role: "Walter White", personId: "1", characterId: "11" },
)
same("cast keeps every billed actor", credits?.length, 3)
same("a character with no name gives no role", castOf([{ person: { id: 4, name: "Someone" } }])?.[0], { name: "Someone", personId: "4" })
same("an entry with no person is skipped", castOf([{ character: { id: 1, name: "Nobody" } }]), undefined)
same("a repeated credit is listed once", castOf([CAST[0], CAST[0]])?.length, 1)

const roles = crewByRole(CREW)
same("a director is a director", roles.directors, ["Rian Johnson"])
same("a writer is a writer", roles.writers, ["Vince Gilligan"])
same("an executive producer is a producer", roles.producers, ["Vince Gilligan"])
same("another category keeps its own role", roles.other, [
  { role: "Creator", name: "Vince Gilligan" },
  { role: "Composer", name: "Dave Porter" },
])
check("one person in two roles appears under both, never merged", roles.writers[0] === roles.producers[0])

const details = detailsFromShow(SHOW, CAST, CREW)
check("the summary becomes the overview without markup", (details.overview || "").startsWith("Breaking Bad is an American crime drama television series."))
same("the premiere date is kept", details.releaseDate, "2008-01-20")
same("the end date is kept", details.endDate, "2013-09-29")
same("the status is kept", details.status, "Ended")
same("the scheduled runtime is preferred", details.runtime, 60)
same("the genres are kept", details.genres, ["Drama", "Crime", "Thriller"])
same("the network is a network", details.networks, ["AMC"])
same("the network's country is kept", details.countries, ["United States"])
same("the language is kept", details.languages, ["English"])
same("the rating keeps its source", [details.rating, details.ratingSource], [9.2, "TVmaze"])
same("the rating is kept at its scale", details.reviewScores, [{ source: "TVmaze", score: 9.2, max: 10 }])
same("the identifiers include TVmaze, IMDb, TheTVDB and TVRage", details.externalIds, {
  tvmaze: "169",
  imdb: "tt0903747",
  thetvdb: "81189",
  tvrage: "18164",
})
same("the show's own site is kept", details.homepage, "https://www.amc.com/shows/breaking-bad")
same("the image URLs are reported, original first", details.sourceImages, [
  "https://static.tvmaze.test/original.jpg",
  "https://static.tvmaze.test/medium.jpg",
])
same("no production company is invented from the network", details.companies, undefined)
same("the show type is not claimed as a genre", details.genres?.includes("Scripted"), false)

const sparse = detailsFromShow({ id: 5, name: "Sparse" }, [], [])
same("a show with nothing else has nothing else", [sparse.overview, sparse.status, sparse.genres, sparse.cast, sparse.sourceImages], [
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
])
same("a show with no rating has no source", [sparse.rating, sparse.ratingSource], [undefined, undefined])
const averaged = detailsFromShow({ id: 6, name: "Average", runtime: null, averageRuntime: 42 }, [], [])
same("the average runtime stands in for the slot length", averaged.runtime, 42)

same(
  "an episode keeps its own numbers, date, time and summary",
  episodeFromTvmaze(EPISODES[0]),
  {
    name: "Pilot",
    overview: "Walter White begins his descent.",
    airDate: "2008-01-20",
    airTime: "22:00",
    runtime: 58,
    rating: 8.7,
    id: "101",
    season: 1,
    episode: 1,
    type: "regular",
    url: "https://www.tvmaze.com/episodes/101",
    image: "https://static.tvmaze.test/101.jpg",
  },
)
same("an episode without the optional fields has none of them", episodeFromTvmaze({ id: 7, name: "Bare", season: 1 }), {
  name: "Bare",
  overview: undefined,
  airDate: undefined,
  airTime: undefined,
  runtime: undefined,
  rating: undefined,
  id: "7",
  season: 1,
  episode: undefined,
  type: undefined,
  url: undefined,
  image: undefined,
})

const seasonOne = episodesOfSeason(EPISODES, 1)
same("one season is keyed by its own numbers", Object.keys(seasonOne), ["1:1", "1:2"])
same("the season's episodes are its own", Object.values(seasonOne).map((episode) => episode.name), ["Pilot", "Cat's in the Bag..."])
const specials = episodesOfSeason(EPISODES, 0)
same("a special with no number is kept, not dropped", Object.keys(specials), ["0:special-1"])
same("the special keeps its type", specials["0:special-1"].type, "significant_special")
same("another season holds nothing of this one", Object.keys(episodesOfSeason(EPISODES, 2)), ["2:1"])

const duplicateNumbers = episodesOfSeason(
  [
    { id: 1, name: "First", season: 1, number: 1 },
    { id: 2, name: "Second", season: 1, number: 1 },
  ],
  1,
)
same("an episode that repeats a number does not overwrite the first", Object.keys(duplicateNumbers), ["1:1", "1:1#2"])
same("the original keeps its slot", duplicateNumbers["1:1"].name, "First")
same("nothing is renumbered by position", episodesOfSeason([
  { id: 3, name: "Ten", season: 1, number: 10 },
  { id: 4, name: "Eleven", season: 1, number: 11 },
], 1)["1:10"].name, "Ten")

const seasonRows = seasonsOf(SEASONS, EPISODES)
same("seasons are sorted by their own numbers, specials included", seasonRows.map((season) => season.number), [0, 1, 2])
same("a season keeps its identifier and name", [seasonRows[1].id, seasonRows[1].name], ["1", "Season 1"])
same("a stated episode count is used", seasonRows[1].episodeCount, 7)
same("a missing episode count falls back to the episodes", seasonRows[0].episodeCount, 1)
same("a season summary is plain text", seasonRows[1].summary, "Seven episodes.")
const episodesOnly = seasonsOf([], EPISODES)
same("with no season records the episodes still describe the seasons", episodesOnly.map((season) => [season.number, season.episodeCount]), [
  [0, 1],
  [1, 2],
  [2, 1],
])

const showCandidate = (id: number, name: string, premiered: string) => ({ tmdbId: String(id), kind: "tv" as const, title: name, year: Number(premiered.slice(0, 4)) })
same(
  "a unique title and year is chosen",
  chooseShow([showCandidate(1, "Battlestar Galactica", "2004-10-18"), showCandidate(2, "Battlestar Galactica", "1978-09-17")], {
    title: "Battlestar Galactica",
    year: 2004,
  })?.tmdbId,
  "1",
)
same("a remake is not chosen for the original", chooseShow([showCandidate(1, "Battlestar Galactica", "2004-10-18")], { title: "Battlestar Galactica", year: 1978 }), null)
same(
  "an exact title whose premiere is a year away is accepted",
  chooseShow([showCandidate(166, "Battlestar Galactica", "2003-12-08"), showCandidate(1059, "Battlestar Galactica", "1978-09-17")], {
    title: "Battlestar Galactica",
    year: 2004,
  })?.tmdbId,
  "166",
)
same(
  "two shows a year away on either side are still a guess",
  chooseShow([showCandidate(1, "The Office", "2004-01-01"), showCandidate(2, "The Office", "2006-01-01")], { title: "The Office", year: 2005 }),
  null,
)
same(
  "a title alone is not enough when no year is known",
  chooseShow([{ tmdbId: "1", kind: "tv", title: "Breaking Bad" }], { title: "Breaking Bad", year: 2008 }),
  null,
)
same(
  "a tie is refused",
  chooseShow([showCandidate(1, "The Office", "2005-03-24"), showCandidate(2, "The Office", "2001-07-09")], { title: "The Office" }),
  null,
)
same("a weak score is refused", chooseShow([showCandidate(1, "Something Else Entirely", "2005-01-01")], { title: "The Office", year: 2005 }), null)
same("no candidates means no show", chooseShow([], { title: "Anything" }), null)

// ---------------------------------------------------------------- provider against a stubbed network

const originalFetch = globalThis.fetch
const base = path.join("node_modules", ".miru", "tvmaze-check")

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })
}

let calls: string[] = []
let lastInit: RequestInit | undefined

function stub(routes: (url: URL) => Response | Promise<Response>) {
  calls = []
  globalThis.fetch = (async (input: unknown, init?: unknown) => {
    lastInit = init as RequestInit
    const value = typeof input === "string" ? input : String((input as { url?: string }).url || input)
    const url = new URL(value)
    calls.push(url.toString())
    return routes(url)
  }) as typeof fetch
}

function provider(name: string) {
  return createTvmazeProvider({ cacheDir: path.join(base, name), apiKey: () => "", log: () => {} })
}

function routes(overrides: { show?: unknown; search?: unknown[] } = {}) {
  return (url: URL) => {
    const pathname = url.pathname
    if (pathname === "/shows/169/cast") return json(CAST)
    if (pathname === "/shows/169/crew") return json(CREW)
    if (pathname === "/shows/169/seasons") return json(SEASONS)
    if (pathname === "/shows/169/episodes") return json(EPISODES)
    if (pathname === "/shows/169") return json(overrides.show ?? SHOW)
    if (pathname === "/lookup/shows") {
      return url.searchParams.get("imdb") === "tt0903747" ? json(SHOW) : json({ name: "Not Found", message: "not found" }, 404)
    }
    if (pathname === "/search/shows") {
      return json(overrides.search ?? [{ score: 0.9, show: SHOW }])
    }
    return json({ name: "Not Found" }, 404)
  }
}

const seriesItem: MetaItem = { Id: "show-1", Name: "Breaking Bad", Type: "Series", ProductionYear: 2008, ProviderIds: { imdb: "tt0903747" } }

await fs.rm(base, { recursive: true, force: true })

stub(routes())
const tvmaze = provider("identity")
same("the provider identifies itself", [tvmaze.id, tvmaze.name], ["tvmaze", "TVmaze"])
same("it is keyless and always configured", tvmaze.configured(), true)
check("its attribution says image rights are unknown", /not licensed for reuse/i.test(tvmaze.attribution.notice))
check("its attribution does not claim CC0", /CC0|public domain/.test(tvmaze.attribution.notice) === true && /not licensed/i.test(tvmaze.attribution.notice))

for (const claimed of [
  "tvMetadata",
  "tvSearch",
  "cast",
  "castCharacters",
  "crew",
  "directors",
  "writers",
  "producers",
  "synopsis",
  "releaseDate",
  "status",
  "runtime",
  "genres",
  "countries",
  "languages",
  "networks",
  "ratings",
  "seasons",
  "episodes",
  "episodeSynopsis",
  "episodeRuntime",
  "episodeAirDates",
  "episodeOrdering",
] as const) {
  same(`it claims ${claimed}`, hasCapability(tvmaze, claimed), true)
}
for (const refused of [
  "movieMetadata",
  "movieSearch",
  "castPortraits",
  "tagline",
  "voteCounts",
  "certification",
  "posters",
  "backdrops",
  "artworkGalleries",
  "episodeArtwork",
  "similarTitles",
  "companies",
  "plot",
  "articleSearch",
] as const) {
  same(`it does not claim ${refused}`, hasCapability(tvmaze, refused), false)
}
check("its capability list is explicit", Object.keys(tvmaze.capabilities).length >= TVMAZE_CAPABILITIES.length)

const found = await tvmaze.forItem(seriesItem)
same("a verified IMDb identifier finds the show", [found.match?.tmdbId, found.match?.kind, found.match?.source], ["169", "tv", "auto"])
same("the show's details are read", found.details?.status, "Ended")
same("the cast is read in billing order", found.details?.cast?.[0], {
  name: "Bryan Cranston",
  role: "Walter White",
  personId: "1",
  characterId: "11",
})
same("the crew roles stay apart", [found.details?.directors, found.details?.writers, found.details?.producers], [
  ["Rian Johnson"],
  ["Vince Gilligan"],
  ["Vince Gilligan"],
])
check("a timeout is armed on the request", Boolean(lastInit?.signal))
same("the summary is never an HTML fragment", found.details?.overview?.includes("<"), false)

// Artwork: URLs may be reported, but nothing is ever adopted or stored.
same("artwork is empty, never a TVmaze image", await tvmaze.images(found.match!), { posters: [], backdrops: [] })
same("there is no artwork URL to resolve", tvmaze.originalArtworkUrl("/anything.jpg"), "")
check("an image URL is reported as source information only", (found.details?.sourceImages || []).length > 0)
const files = await filesUnder(path.join(base, "identity", "tvmaze"))
check("only JSON is cached, never an image", files.every((file) => file.endsWith(".json")), files.join(", "))

// Seasons and episodes.
const seasons = await tvmaze.seasons(found.match!)
same("every season TVmaze states is listed, specials included", seasons.map((season) => season.number), [0, 1, 2])
const firstSeason = await tvmaze.seasonEpisodes(found.match!, 1)
same("a season's episodes keep TVmaze's numbering", Object.keys(firstSeason), ["1:1", "1:2"])
same("an episode keeps its air date and runtime", [firstSeason["1:1"].airDate, firstSeason["1:1"].runtime], ["2008-01-20", 58])
same("a special is kept with its own type", (await tvmaze.seasonEpisodes(found.match!, 0))["0:special-1"].type, "significant_special")
same("an unknown season is empty rather than invented", await tvmaze.seasonEpisodes(found.match!, 99), {})

// A film is never looked up.
const beforeFilm = calls.length
const film = await tvmaze.forItem({ Id: "movie-1", Name: "Breaking Bad", Type: "Movie", ProductionYear: 2008 })
same("a film is answered with no match", [film.match, film.details, film.kind], [null, null, "movie"])
same("and no request is made for it", calls.length, beforeFilm)
same("a film is never searched", await tvmaze.search("Breaking Bad", "movie"), [])

// Matching.
stub(routes())
const bySearch = await provider("search").forItem({ Id: "s2", Name: "Breaking Bad", Type: "Series", ProductionYear: 2008 })
same("an exact title and premiere year is matched", bySearch.match?.tmdbId, "169")

stub(routes())
const byAlternate = await provider("alternate").forItem({
  Id: "s3",
  Name: "Breaking Bad - The Complete Series",
  Type: "Series",
  ProductionYear: 2008,
  ProviderIds: { imdb: "tt0903747" },
})
same("an alternate title still matches through a verified identifier", byAlternate.match?.tmdbId, "169")

stub(routes())
const unknownImdb = await provider("unknown-imdb").forItem({
  Id: "s4",
  Name: "Breaking Bad",
  Type: "Series",
  ProductionYear: 2008,
  ProviderIds: { imdb: "tt0000000" },
})
same("an identifier TVmaze does not know falls back to the search", unknownImdb.match?.tmdbId, "169")
check("both the lookup and the search were tried", calls.some((url) => url.includes("/lookup/shows")) && calls.some((url) => url.includes("/search/shows")))

stub(
  routes({
    search: [
      { score: 0.9, show: { id: 1, name: "The Office", premiered: "2005-03-24", rating: { average: 8 } } },
      { score: 0.8, show: { id: 2, name: "The Office", premiered: "2001-07-09", rating: { average: 8.2 } } },
    ],
  }),
)
same(
  "two shows with one name and no year are left unmatched",
  (await provider("tie").forItem({ Id: "s5", Name: "The Office", Type: "Series" })).match,
  null,
)
same(
  "the same two shows are told apart by the year",
  (await provider("office-uk").forItem({ Id: "s6", Name: "The Office", Type: "Series", ProductionYear: 2001 })).match?.tmdbId,
  "2",
)

stub(routes({ search: [{ score: 0.5, show: { id: 77, name: "Unrelated", premiered: "1999-01-01" } }] }))
same(
  "a differently named show is not forced onto the item",
  (await provider("unrelated").forItem({ Id: "s7", Name: "Breaking Bad", Type: "Series", ProductionYear: 2008 })).match,
  null,
)

stub(routes({ search: [{ score: 0.1, show: { name: "No Identifier" } }, { score: 0.1, show: null }] }))
same(
  "a result with no usable show is ignored",
  (await provider("malformed").forItem({ Id: "s8", Name: "Broken", Type: "Series" })).match,
  null,
)

// Malformed show data must not crash a reading.
stub(routes({ show: { id: 169, name: "Breaking Bad", summary: 12, genres: "Drama", cast: null } }))
const malformed = await provider("malformed-show").forItem(seriesItem)
same("malformed fields are ignored, not trusted", [malformed.details?.overview, malformed.details?.genres], [undefined, undefined])
check("a malformed summary does not throw", malformed.match?.tmdbId === "169")

// Cache and de-duplication.
stub(routes())
const cached = provider("cached")
const item = { Id: "s9", Name: "Breaking Bad", Type: "Series", ProductionYear: 2008 } as MetaItem
await cached.forItem(item)
const afterFirst = calls.length
await cached.forItem(item)
same("a cached show is not fetched again", calls.length, afterFirst)

stub(routes())
const deduped = provider("deduped")
await Promise.all([deduped.forItem(item), deduped.forItem(item)])
same("concurrent identical lookups share one request per resource", [calls.length, new Set(calls).size], [4, 4])

// ---------------------------------------------------------------- network behaviour

stub(() => new Response("", { status: 429, headers: { "retry-after": "1" } }))
const started = Date.now()
const limited = await provider("limited").forItem({ Id: "s10", Name: "Rate Limited", Type: "Series", ProductionYear: 2000 })
same("a rate-limited lookup yields no match", limited.match, null)
same("the retry is bounded to two", calls.length, 3)
check("Retry-After is honoured", Date.now() - started >= 3800, `${Date.now() - started}ms`)

let attempts = 0
stub(() => {
  attempts += 1
  throw new Error("ECONNREFUSED")
})
const offline = provider("offline")
same("a network failure yields no match", (await offline.forItem(item)).match, null)
const afterFailure = attempts
same("the failure is not retried on the next view", (await offline.forItem(item)).match, null)
same("the failure cache suppresses the second attempt", attempts, afterFailure)

stub(() => new Response("{{{ not json", { status: 200 }))
same("invalid JSON is an answer with no show", (await provider("invalid").forItem(item)).match, null)

stub(() => {
  const timeout = new Error("The operation was aborted due to timeout")
  timeout.name = "TimeoutError"
  throw timeout
})
same("a timeout is an error, not a hang", (await provider("timeout").forItem(item)).match, null)

// ---------------------------------------------------------------- shadow comparison

const primaryCalls = { known: 0, peek: 0, match: 0, details: 0 }
const primaryStub = {
  id: "tmdb",
  name: "TMDb",
  attribution: { name: "TMDb" },
  capabilities: tvmaze.capabilities,
  configured: () => true,
  knownMatch: async () => {
    primaryCalls.known += 1
    return { kind: "tv", tmdbId: "1396", title: "Breaking Bad", year: 2008, source: "auto", updatedAt: "" }
  },
  peek: async () => {
    primaryCalls.peek += 1
    return {
      overview: "A chemistry teacher turns to crime.",
      status: "Ended",
      genres: ["Drama", "Crime"],
      runtime: 60,
      rating: 8.9,
      releaseDate: "2008-01-20",
      cast: [
        { name: "Bryan Cranston", role: "Walter White" },
        { name: "Someone Else", role: "A Character" },
      ],
      // Only ever present when a page already asked this provider for that season.
      episodeMap: { "1:1": { name: "Pilot" }, "1:2": { name: "Cat's in the Bag..." } },
      externalIds: { tmdbTv: "1396", imdb: "tt0903747" },
    }
  },
  match: async () => {
    primaryCalls.match += 1
    throw new Error("the comparison must not match")
  },
  details: async () => {
    primaryCalls.details += 1
    throw new Error("the comparison must not fetch")
  },
} as unknown as MetadataProvider

stub(routes())
const comparison = await compareTvmazeShadow(item, primaryStub, provider("compare"))
same("the comparison never asks TMDb to match or fetch", [primaryCalls.match, primaryCalls.details], [0, 0])
check("the comparison reads only the stored match and cached details", primaryCalls.known === 1 && primaryCalls.peek === 1)
check("the comparison is made at all", comparison.tvmaze.match?.tmdbId === "169")
same("the series title and year are reported", [comparison.tvmaze.series.title, comparison.tvmaze.series.premiered], [
  "Breaking Bad",
  "2008-01-20",
])
same("status, runtime and networks are reported", [comparison.tvmaze.series.status, comparison.tvmaze.series.runtime, comparison.tvmaze.series.networks], [
  "Ended",
  60,
  ["AMC"],
])
same("the rating and its source are reported", [comparison.tvmaze.series.rating, comparison.tvmaze.series.ratingSource], [9.2, "TVmaze"])
same("the external identifiers are reported", comparison.tvmaze.series.externalIds.imdb, "tt0903747")
same("image URLs are reported for evaluation only", comparison.tvmaze.series.imageUrls.length, 2)
same("both providers' synopses are compared", comparison.comparison.series.overview.shadow !== comparison.comparison.series.overview.primary, true)
same("the series status is compared", comparison.comparison.series.status.same, true)
same("the runtime is compared", comparison.comparison.series.runtime.same, true)
same("a rating difference is visible", comparison.comparison.series.rating.same, false)
same("the TVmaze cast is counted", comparison.tvmaze.cast.count, 3)
same("character names are counted", comparison.tvmaze.cast.characters, 3)
same("the cast is compared with the cached TMDb cast", [comparison.comparison.cast.primary, comparison.comparison.cast.tvmaze, comparison.comparison.cast.shared], [2, 3, 1])
same("only-on-TMDb cast is named", comparison.comparison.cast.onlyPrimary, ["someone else"])
same("only-on-TVMaze cast is named", comparison.comparison.cast.onlyTvmaze, ["aaron paul", "anna gunn"])
same("the crew roles are reported separately", [comparison.tvmaze.crew.directors.length, comparison.tvmaze.crew.writers.length], [1, 1])
same("every season's episodes are counted", comparison.tvmaze.episodes.bySeason, [
  { season: 0, count: 1 },
  { season: 1, count: 2 },
  { season: 2, count: 1 },
])
same("episode totals and summary coverage are reported", [
  comparison.tvmaze.episodes.total,
  comparison.tvmaze.episodes.summarised,
  comparison.tvmaze.episodes.withRuntime,
  comparison.tvmaze.episodes.withAirDate,
  comparison.tvmaze.episodes.specials,
], [4, 1, 3, 3, 1])
same("the provider's own numbering is shown", comparison.tvmaze.episodes.numbering[0], {
  key: "0:special-1",
  title: "Behind the Scenes",
  airDate: null,
})
same("the cached TMDb episodes are counted", [comparison.comparison.episodes.primaryCached, comparison.comparison.episodes.primaryTotal], [true, 2])
same("episode counts are compared season by season", comparison.comparison.episodes.bySeason.map((row) => [row.season, row.primary, row.tvmaze]), [
  [0, 0, 1],
  [1, 2, 2],
  [2, 0, 1],
])
check("a numbering difference is explained, never called an error", /not evidence that either provider is wrong/.test(comparison.comparison.episodes.note))

// The comparison refuses a film rather than looking one up.
const beforeFilmCompare = calls.length
const filmComparison = await compareTvmazeShadow({ Id: "m", Name: "Breaking Bad", Type: "Movie", ProductionYear: 2008 }, primaryStub, provider("film-compare"))
same("a film is not compared against a television provider", [filmComparison.tvmaze.match, filmComparison.tvmaze.episodes.total], [null, 0])
same("and no request is made for it", calls.length, beforeFilmCompare)

// ---------------------------------------------------------------- isolation

check("no TMDb host is ever contacted", calls.every((url) => !url.toLowerCase().includes("tmdb")), calls.join(", "))
same("no TMDb metadata store is created", await exists(path.join(base, "identity", "meta")), false)
same("no library record is written", await exists(path.join(base, "identity", "library")), false)
same("the shadow cache is its own folder", await exists(path.join(base, "identity", "tvmaze")), true)
same("no artwork folder exists", await exists(path.join(base, "identity", "meta", "art")), false)

// A shadow correction stays in the shadow store.
const correction = await tvmaze.setMatch(seriesItem, "169", "tv", "Breaking Bad", 2008)
same("a correction keeps the show", correction.tmdbId, "169")
same("a correction is stored under tvmaze/", await exists(path.join(base, "identity", "tvmaze", "matches.json")), true)
same("a correction writes nothing into meta/", await exists(path.join(base, "identity", "meta")), false)
same("a correction refuses a non-show identifier", await tvmaze.setMatch(seriesItem, "not-a-show", "tv").then(() => false, () => true), true)
await tvmaze.clearMatch(seriesItem)

// ---------------------------------------------------------------- live reads

if (process.env.MIRU_TVMAZE_LIVE === "1") {
  globalThis.fetch = originalFetch
  const live = createTvmazeProvider({ cacheDir: path.join(base, "live"), apiKey: () => "", log: () => {} })
  const shows: { name: string; year: number }[] = [
    { name: "The Twilight Zone", year: 1959 },
    { name: "Fawlty Towers", year: 1975 },
    { name: "Twin Peaks", year: 1990 },
    { name: "The Sopranos", year: 1999 },
    { name: "The Wire", year: 2002 },
    { name: "Battlestar Galactica", year: 2004 },
    { name: "Doctor Who", year: 2005 },
    { name: "The Office", year: 2005 },
    { name: "Breaking Bad", year: 2008 },
    { name: "Stranger Things", year: 2016 },
    { name: "Succession", year: 2018 },
    { name: "Chernobyl", year: 2019 },
  ]
  console.log("\n| Series | Matched | Year | Seasons | Episodes | Cast | Characters | Summaries | Rating | External IDs |")
  console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |")
  for (const entry of shows) {
    const result = await live.forItem({ Id: entry.name, Name: entry.name, Type: "Series", ProductionYear: entry.year })
    const info = result.details
    let total = 0
    let withSummary = 0
    let seasons = 0
    if (result.match) {
      const rows = await live.seasons(result.match).catch(() => [])
      seasons = rows.filter((season) => season.number !== 0).length
      for (const season of rows) {
        const map = await live.seasonEpisodes(result.match, season.number).catch(() => ({}))
        total += Object.keys(map).length
        withSummary += Object.values(map).filter((episode) => Boolean(episode.overview)).length
      }
    }
    console.log(
      `| ${entry.name} | ${result.details ? "yes" : "no"} | ${(info?.releaseDate || "—").slice(0, 4)} | ${seasons} | ${total} | ${
        info?.cast?.length ?? 0
      } | ${(info?.cast || []).filter((credit) => Boolean(credit.role)).length} | ${withSummary} | ${info?.rating ?? "—"} | ${
        info?.externalIds?.imdb || "—"
      } |`,
    )
  }
}

globalThis.fetch = originalFetch

console.log(failures === 0 ? "\nAll TVmaze checks passed." : `\n${failures} check(s) failed.`)
if (failures > 0) throw new Error(`${failures} check(s) failed`)
