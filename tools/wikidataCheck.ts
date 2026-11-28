/**
 * A focused check of the Wikidata shadow provider.
 *
 * No network is used. The fixtures are the shapes the public API returns, and the checks cover the
 * decisions that must be conservative: dates at their stated precision, duration units, sourced
 * scores, external identifiers, and refusing a tie instead of guessing a remake.
 *
 * Run it with `npm run wikidatacheck`.
 */
import { compareShadow } from "../server/metadata/shadow"
import { createWikidataProvider, WIKIDATA_CAPABILITIES } from "../server/metadata/wikidata"
import { candidateFromEntity, chooseMatch, detailsFromEntity, kindOfEntity, parseReviewScore, parseWikidataTime, runtimeMinutes, type WikidataEntity } from "../server/metadata/wikidata"
import { hasCapability, type MetadataProvider, type MetaMatch } from "../server/metadata/provider"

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

function entityClaim(value: unknown) {
  return { mainsnak: { snaktype: "value", datavalue: { value, type: "wikibase-entityid" } } }
}

function stringClaim(value: string) {
  return { mainsnak: { snaktype: "value", datavalue: { value, type: "string" } } }
}

function textClaim(text: string) {
  return { mainsnak: { snaktype: "value", datavalue: { value: { text, language: "en" }, type: "monolingualtext" } } }
}

function timeClaim(time: string, precision: number) {
  return { mainsnak: { snaktype: "value", datavalue: { value: { time, precision }, type: "time" } } }
}

function quantityClaim(amount: string, unit: string) {
  return { mainsnak: { snaktype: "value", datavalue: { value: { amount, unit }, type: "quantity" } } }
}

function castClaim(person: string, character?: string) {
  return {
    mainsnak: { snaktype: "value", datavalue: { value: { id: person }, type: "wikibase-entityid" } },
    qualifiers: character ? { P453: [{ snaktype: "value", datavalue: { value: { id: character }, type: "wikibase-entityid" } }] } : undefined,
  }
}

function reviewClaim(score: string, source: string) {
  return {
    mainsnak: { snaktype: "value", datavalue: { value: score, type: "string" } },
    qualifiers: { P447: [{ snaktype: "value", datavalue: { value: { id: source }, type: "wikibase-entityid" } }] },
  }
}

const matrix: WikidataEntity = {
  id: "Q83495",
  labels: { en: { value: "The Matrix" } },
  aliases: { en: [{ value: "Matrix" }, { value: "The Matrix" }] },
  claims: {
    P31: [entityClaim({ id: "Q11424" })],
    P1476: [textClaim("The Matrix")],
    P577: [timeClaim("+1999-03-31T00:00:00Z", 11)],
    P2047: [quantityClaim("136", "http://www.wikidata.org/entity/Q7727")],
    P136: [entityClaim({ id: "Q471839" })],
    P495: [entityClaim({ id: "Q30" })],
    P364: [entityClaim({ id: "Q1860" })],
    P272: [entityClaim({ id: "Q9945" })],
    P57: [entityClaim({ id: "Q188886" })],
    P58: [entityClaim({ id: "Q188887" })],
    P162: [entityClaim({ id: "Q188888" })],
    P161: [castClaim("Q188889", "Q188890")],
    P345: [stringClaim("tt0133093")],
    P4947: [stringClaim("603")],
    P1657: [entityClaim({ id: "Q18665344" })],
    P444: [reviewClaim("8.7/10", "Q188891")],
    P18: [stringClaim("The.Matrix.glmatrix.1.png")],
  },
}

const labels = new Map([
  ["Q471839", "Science fiction"],
  ["Q30", "United States"],
  ["Q1860", "English"],
  ["Q9945", "Warner Bros."],
  ["Q188886", "Lana Wachowski"],
  ["Q188887", "Lilly Wachowski"],
  ["Q188888", "Joel Silver"],
  ["Q188889", "Keanu Reeves"],
  ["Q188890", "Neo"],
  ["Q18665344", "R"],
  ["Q188891", "IMDb"],
])

same("a full date is read at day precision", parseWikidataTime("+1999-03-31T00:00:00Z", 11), { year: 1999, date: "1999-03-31" })
same("a year-precision date states only its year", parseWikidataTime("+1999-00-00T00:00:00Z", 9), { year: 1999 })
same("a zero month is not turned into a date", parseWikidataTime("+1999-00-00T00:00:00Z"), { year: 1999 })
same("a date outside film history is refused", parseWikidataTime("+1500-01-01T00:00:00Z", 11), {})

same("minutes stay minutes", runtimeMinutes("136", "http://www.wikidata.org/entity/Q7727"), 136)
same("hours become minutes", runtimeMinutes("2.5", "http://www.wikidata.org/entity/Q25235"), 150)
same("seconds become minutes", runtimeMinutes("8160", "http://www.wikidata.org/entity/Q11574"), 136)
same("an unknown unit is not guessed", runtimeMinutes("136", "http://www.wikidata.org/entity/Q999999"), undefined)

same("a ten-point score is kept at its scale", parseReviewScore("8.7/10"), { score: 8.7, max: 10 })
same("a percentage is kept at one hundred", parseReviewScore("83%"), { score: 83, max: 100 })
same("a five-point score is kept at five", parseReviewScore("3.7/5"), { score: 3.7, max: 5 })
same("a bare number has no scale and is refused", parseReviewScore("7.8"), undefined)

same("the entity is a film", kindOfEntity(matrix), "movie")
const candidate = candidateFromEntity(matrix)
same("a candidate carries its QID, title, kind and year", candidate, { tmdbId: "Q83495", kind: "movie", title: "The Matrix", year: 1999 })

const details = detailsFromEntity(matrix, labels, "movie")
same("the original title is the monolingual title", details.originalTitle, "The Matrix")
same("aliases exclude the title and duplicates", details.aliases, ["Matrix"])
same("the release date is the publication date", details.releaseDate, "1999-03-31")
same("the runtime is in minutes", details.runtime, 136)
same("genres, countries and languages resolve", [details.genres, details.countries, details.languages], [["Science fiction"], ["United States"], ["English"]])
same("companies, directors, writers and producers resolve", [details.companies, details.directors, details.writers, details.producers], [["Warner Bros."], ["Lana Wachowski"], ["Lilly Wachowski"], ["Joel Silver"]])
same("cast keeps the character name", details.cast, [{ name: "Keanu Reeves", role: "Neo" }])
same("external identifiers include Wikidata, IMDb and TMDb", details.externalIds, { wikidata: "Q83495", imdb: "tt0133093", tmdbMovie: "603" })
same("a sourced ten-point score becomes the rating", [details.rating, details.ratingSource, details.reviewScores], [8.7, "IMDb", [{ source: "IMDb", score: 8.7, max: 10 }]])
same("the MPA label is the certification", details.certification, "R")
check("no synopsis or tagline is invented", details.overview === undefined && details.tagline === undefined)

const unique = chooseMatch([{ tmdbId: "Q83495", kind: "movie", title: "The Matrix", year: 1999 }, { tmdbId: "Q1", kind: "movie", title: "The Matrix", year: 2021 }], { title: "The Matrix", year: 1999 })
same("a unique exact title and year is chosen", unique?.tmdbId, "Q83495")
const tied = chooseMatch([{ tmdbId: "Q1", kind: "movie", title: "Crash", year: 1996 }, { tmdbId: "Q2", kind: "movie", title: "Crash", year: 1996 }], { title: "Crash", year: 1996 })
same("two equally plausible titles are not guessed", tied, null)
const wrongYear = chooseMatch([{ tmdbId: "Q1", kind: "movie", title: "The Thing", year: 2011 }], { title: "The Thing", year: 1982 })
same("a remake is not chosen for the original", wrongYear, null)

const provider = createWikidataProvider({ cacheDir: "node_modules/.miru/wikidata-check", apiKey: () => "", log: () => {} })
same("the provider identifies itself", [provider.id, provider.name], ["wikidata", "Wikidata"])
same("it is keyless and always configured", provider.configured(), true)
same("it declares CC0 attribution", provider.attribution.licence, "CC0 1.0")
same("it does not claim poster artwork", hasCapability(provider, "posters"), false)
same("it does not claim backdrops", hasCapability(provider, "backdrops"), false)
same("it does not claim a synopsis", hasCapability(provider, "synopsis"), false)
same("it claims cast character support", hasCapability(provider, "castCharacters"), true)
same("it claims sourced score support", hasCapability(provider, "ratings"), true)
check("its capability count is explicit", Object.keys(provider.capabilities).length >= WIKIDATA_CAPABILITIES.length)
same("it has no artwork URL to resolve", provider.originalArtworkUrl("/anything.jpg"), "")

const dummyMatch: MetaMatch = { kind: "movie", tmdbId: "Q83495", title: "The Matrix", source: "auto", updatedAt: "" }
same("artwork is empty, never an arbitrary P18 image", await provider.images(dummyMatch), { posters: [], backdrops: [] })
same("episode retrieval is neutral because it is not supported", await provider.seasonEpisodes(dummyMatch, 1), {})

const primaryCalls = { known: 0, peek: 0, match: 0, details: 0 }
const primaryStub = {
  id: "tmdb",
  name: "TMDb",
  attribution: { name: "TMDb" },
  capabilities: provider.capabilities,
  configured: () => true,
  knownMatch: async () => {
    primaryCalls.known += 1
    return null
  },
  peek: async () => {
    primaryCalls.peek += 1
    return null
  },
  match: async () => {
    primaryCalls.match += 1
    return null
  },
  details: async () => {
    primaryCalls.details += 1
    throw new Error("the shadow comparison must not fetch primary details")
  },
} as unknown as MetadataProvider
const shadowStub = {
  ...provider,
  forItem: async () => ({ configured: true, match: null, details: null, kind: "movie" as const }),
  search: async () => [{ tmdbId: "Q1", kind: "movie" as const, title: "Ambiguous", year: 1999 }],
} as unknown as MetadataProvider
const shadow = await compareShadow({ Id: "x", Name: "Ambiguous", Type: "Movie", ProductionYear: 1999 }, primaryStub, shadowStub)
same("the shadow comparison never asks the primary to match or fetch", [primaryCalls.match, primaryCalls.details], [0, 0])
same("an ambiguous shadow result exposes candidates", shadow.shadow.candidates.length, 1)

console.log(failures === 0 ? "\nAll Wikidata checks passed." : `\n${failures} check(s) failed.`)
if (failures > 0) throw new Error(`${failures} check(s) failed`)
