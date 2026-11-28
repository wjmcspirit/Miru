/**
 * A focused check of the Wikipedia shadow provider.
 *
 * The pure decisions are checked against fixtures: section splitting, citation removal, plot
 * selection, film-versus-television typing, year reading, tie refusal and attribution. The provider
 * is then driven against a stubbed `fetch`, which is what lets the network behaviour be checked
 * without touching Wikipedia: retries, Retry-After, timeouts, invalid JSON, failure caching and
 * duplicate suppression.
 *
 * The isolation checks are the point of the last group: no TMDb host is ever contacted, nothing is
 * written to `meta/`, and a comparison never asks the primary provider to match or fetch.
 *
 * Run it with `npm run wikipediaCheck`. Set `MIRU_WIKIPEDIA_LIVE=1` to add live reads.
 */
import { promises as fs } from "node:fs"
import path from "node:path"
import {
  attributionFor,
  chooseArticle,
  cleanProse,
  createWikipediaProvider,
  detailsFromArticle,
  inferKind,
  inferYear,
  isDisambiguation,
  LICENCE,
  LICENCE_URL,
  pickPlot,
  plainArticleTitle,
  sitelinkTitle,
  splitExtract,
  summaryOf,
  trimProse,
  type WikipediaCandidate,
} from "../server/metadata/wikipedia"
import { compareWikipediaShadow } from "../server/metadata/shadow"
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

// ---------------------------------------------------------------- fixtures

const MATRIX = `The Matrix is a 1999 science fiction action film written and directed by the Wachowskis.[1] It stars Keanu Reeves as Neo.[2] The film was released on March 31, 1999.

== Plot ==

Thomas Anderson is a computer programmer in the city of Mega City.[3] He learns that the world he lives in is a simulation.[citation needed] He is offered a choice between the truth and comfort.

== Cast ==

Keanu Reeves as Neo.

== Production ==

The film was shot in Sydney.

== See also ==

* The Matrix Reloaded

== References ==

{{reflist}}`

const BAD_LEAD = `Breaking Bad is an American neo-Western crime drama television series created and produced by Vince Gilligan.[4] It aired on AMC from 2008 to 2013.

== Premise ==

Walter White is a high school chemistry teacher diagnosed with lung cancer.

== Production ==

The series was shot in Albuquerque.`

// ---------------------------------------------------------------- text extraction

const document = splitExtract(MATRIX)
check("the lead is everything before the first heading", document.lead.startsWith("The Matrix is a 1999"), document.lead)
same(
  "sections are split by their headings",
  document.sections.map((section) => section.heading),
  ["Plot", "Cast", "Production", "See also", "References"],
)
same("heading levels are kept", document.sections[0].level, 2)
same("citation markers are removed from the lead", document.lead.includes("[1]") || document.lead.includes("[2]"), false)
check("citation markers are removed from a section", !document.sections[0].text.includes("[3]"))
check("an inline maintenance marker is removed", !document.sections[0].text.includes("citation needed"))

const plot = pickPlot(document)
same("the plot section is found", plot?.heading, "Plot")
check("the plot text is the plot, not the whole article", (plot?.text || "").includes("Mega City") && !(plot?.text || "").includes("Sydney"))
check("the cast section is not part of the plot", !(plot?.text || "").includes("Keanu Reeves as Neo"))
check("the references are not part of the plot", !(plot?.text || "").includes("reflist"))

const twoPlot = splitExtract(`Lead text.

== Synopsis ==

The short version.

== Plot ==

The long version.

== Plot ==

A duplicate heading.`)
same("a plot heading wins over a synopsis heading", pickPlot(twoPlot)?.heading, "Plot")
same("the first of two plot sections is read", pickPlot(twoPlot)?.text, "The long version.")

const premiseOnly = splitExtract(`Lead.

=== Premise ===

A premise stands in for a plot when there is no plot section.`)
same("a premise is used when there is no plot", pickPlot(premiseOnly)?.heading, "Premise")
same(
  "a series overview can stand in for a plot",
  pickPlot(splitExtract("Lead.\n\n== Series overview ==\n\n=== Season 1 ===\n\nSeason one story."))?.heading,
  "Series overview",
)
same("an article with neither returns no plot", pickPlot(splitExtract("Just a lead paragraph."))?.text, undefined)
same("a production section is never a plot", pickPlot(splitExtract("Lead.\n\n== Production ==\n\nShot in Sydney.")), null)

const withSubsections = splitExtract(`Lead.

== Plot ==

=== Season 1 ===

The first season story.

=== Season 2 ===

The second season story.

== Cast ==

Someone entirely different.`)
same("a plot section owns its subsections", pickPlot(withSubsections)?.heading, "Plot")
check("a plot told in subsections is still read", (pickPlot(withSubsections)?.text || "").includes("first season story"))
check("a sibling section is not folded into the plot", !(pickPlot(withSubsections)?.text || "").includes("Someone entirely different"))

same("a short passage is not shortened", trimProse("One sentence.", 100), "One sentence.")
check("a long passage is cut at a sentence and marked", (trimProse(`${"Word. ".repeat(200)}`, 100) || "").endsWith("…"))
const summary = summaryOf(document)
check("the summary is the article's own lead", (summary || "").startsWith("The Matrix is a 1999 science fiction action film"))
check("the summary is bounded", (summary || "").length <= 1400)
same("a film article is a movie", inferKind("The Matrix", document.lead), "movie")
same("a show article is television", inferKind("Breaking Bad", splitExtract(BAD_LEAD).lead), "tv")
same("a year in the disambiguator is read", inferYear("The Matrix (1999 film)", "A film."), 1999)
same("a year in the opening sentence is read", inferYear("The Matrix", document.lead), 1999)
same("a premised show reads its first year", inferYear("Breaking Bad", splitExtract(BAD_LEAD).lead), 2008)
same("a title with no year states none", inferYear("Untitled", "A film with no date."), undefined)
same("a film disambiguator types the article", inferKind("Solaris (1972 film)", "A film."), "movie")
same("a series disambiguator types the article", inferKind("The Office (American TV series)", "A show."), "tv")
same(
  "an en dash inside the type phrase is still a film",
  inferKind("The Matrix", "The Matrix is a 1999 science fiction–action film written and directed by the Wachowskis."),
  "movie",
)
same(
  "an em dash inside the type phrase is still a film",
  inferKind("Solaris", "Solaris is a 1972 Soviet science fiction—drama film directed by Andrei Tarkovsky."),
  "movie",
)
same("a director's biography is not a film", inferKind("Christopher Nolan", "Christopher Nolan is a British-American film director."), null)
same("a studio is not a film", inferKind("Warner Bros.", "Warner Bros. is an American film studio."), null)
same("no type is invented when the lead is silent", inferKind("Something", "Something happened in a place."), null)
same("a disambiguation page is recognised", isDisambiguation("Mercury may refer to:\n\n* Mercury (planet)"), true)
same("a normal lead is not a disambiguation page", isDisambiguation(document.lead), false)
same("a disambiguated title is scored without its bracket", plainArticleTitle("The Matrix (film)"), "The Matrix")
same("a year and type bracket is removed", plainArticleTitle("1917 (2019 film)"), "1917")
same("a plain title is unchanged", plainArticleTitle("Breaking Bad"), "Breaking Bad")
same("a country and type bracket is removed", plainArticleTitle("The Office (American TV series)"), "The Office")
same("wikitext emphasis is removed", cleanProse("''The Matrix'' is a '''film'''."), "The Matrix is a film.")
same("a piped wikitext link keeps its text", cleanProse("See [[The Matrix|the film]]."), "See the film.")

// ---------------------------------------------------------------- attribution

const attribution = attributionFor("The Matrix", "Q83495", 987654)
same("the source is named", attribution.source, "Wikipedia")
same("the article title is kept", attribution.title, "The Matrix")
same("the article URL is the reader's", attribution.url, "https://en.wikipedia.org/wiki/The_Matrix")
same("the licence is CC BY-SA 4.0", [attribution.licence, attribution.licenceUrl], [LICENCE, LICENCE_URL])
same("ShareAlike is declared", attribution.shareAlike, true)
same("the revision is recorded", [attribution.revisionId, attribution.revisionUrl], [987654, "https://en.wikipedia.org/w/index.php?title=The_Matrix&oldid=987654"])
check("the notice does not claim public domain", /not public domain/.test(attribution.notice))
check("the notice names attribution and ShareAlike", /attribution/i.test(attribution.notice) && /shared under the same licence/i.test(attribution.notice))
check("a title with a space is escaped in its URL", attributionFor("Face/Off").url === "https://en.wikipedia.org/wiki/Face%2FOff")

const bare = detailsFromArticle({ title: "The Matrix", extract: MATRIX }, "movie")
same("a reading separates synopsis from the primary overview", bare.overview, undefined)
check("a reading carries a synopsis", Boolean(bare.synopsis))
check("a reading carries a plot", Boolean(bare.plot))
same("a reading names its section", bare.article?.plotHeading, "Plot")
same("a reading without a revision has no revision url", bare.article?.attribution.revisionUrl, undefined)
const noPlot = detailsFromArticle({ title: "Lead Only", extract: "Lead Only is a 2001 film with no sections." }, "movie")
same("a missing plot section stays missing", noPlot.plot, undefined)
same("a missing plot section is not invented from the lead", Boolean(noPlot.synopsis), true)

// ---------------------------------------------------------------- matching decisions

function candidate(article: string, year: number | undefined, confidence: number): WikipediaCandidate {
  return { tmdbId: article, kind: "movie", title: plainArticleTitle(article), year, article, articleUrl: "", confidence }
}

same("a unique best article is chosen", chooseArticle([candidate("The Matrix", 1999, 11), candidate("The Matrix Reloaded", 2003, 5)])?.article, "The Matrix")
same("a tie is refused", chooseArticle([candidate("Crash (1996 film)", 1996, 8), candidate("Crash (2004 film)", 2004, 8)]), null)
same("a weak score is refused", chooseArticle([candidate("The Thing (2011 film)", 2011, 3)]), null)
same("no candidates means no match", chooseArticle([]), null)

const sitelinks = { entities: { Q83495: { sitelinks: { enwiki: { title: "The Matrix" } } } } }
same("a sitelink names the article", sitelinkTitle(sitelinks, "Q83495"), "The Matrix")
same("a missing sitelink names nothing", sitelinkTitle({ entities: {} }, "Q999"), null)
same("a missing entity names nothing", sitelinkTitle({}, "Q999"), null)

// ---------------------------------------------------------------- provider against a stubbed network

const originalFetch = globalThis.fetch
const base = path.join("node_modules", ".miru", "wikipedia-check")

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })
}

let calls: string[] = []

function stub(routes: (url: URL) => Response | Promise<Response>) {
  calls = []
  globalThis.fetch = (async (input: unknown, _init?: unknown) => {
    const value = typeof input === "string" ? input : String((input as { url?: string }).url || input)
    const url = new URL(value)
    calls.push(url.toString())
    return routes(url)
  }) as typeof fetch
}

function provider(name: string) {
  return createWikipediaProvider({ cacheDir: path.join(base, name), apiKey: () => "", log: () => {} })
}

const matrixItem: MetaItem = {
  Id: "movie-1",
  Name: "The Matrix",
  Type: "Movie",
  ProductionYear: 1999,
  ProviderIds: { wikidata: "Q83495" },
}

await fs.rm(base, { recursive: true, force: true })

// A confirmed Wikidata item leads to its article, which is read in full.
stub((url) => {
  if (url.hostname === "www.wikidata.org") {
    return json({ entities: { Q83495: { sitelinks: { enwiki: { title: "The Matrix" } } } } })
  }
  const title = url.searchParams.get("titles")
  if (title === "The Matrix") {
    return json({
      query: {
        pages: [
          {
            pageid: 1337,
            title: "The Matrix",
            extract: MATRIX,
            pageprops: { wikibase_item: "Q83495" },
            revisions: [{ revid: 987654, timestamp: "2024-01-01T00:00:00Z" }],
          },
        ],
      },
    })
  }
  return json({ query: { pages: [{ title: title || "", missing: true }] } })
})

const matrix = provider("qid")
const matrixResult = await matrix.forItem(matrixItem)
const matrixCalls = [...calls]
same("a confirmed QID identifies its article", matrixResult.match?.tmdbId, "The Matrix")
same("the identified article keeps its kind", matrixResult.match?.kind, "movie")
check("the article was matched automatically, not by a person", matrixResult.match?.source === "auto")
const matrixDetails = matrixResult.details
check("the lead is the synopsis", (matrixDetails?.synopsis || "").startsWith("The Matrix is a 1999 science fiction action film"))
check("the plot section is read", (matrixDetails?.plot || "").includes("Mega City"))
same("the plot heading is reported", matrixDetails?.article?.plotHeading, "Plot")
same("the article carries its Wikidata item", matrixDetails?.article?.wikidataId, "Q83495")
same("the article URL is reportable", matrixDetails?.article?.url, "https://en.wikipedia.org/wiki/The_Matrix")
same(
  "the licence travels with the text",
  [
    matrixDetails?.article?.attribution.licence,
    matrixDetails?.article?.attribution.licenceUrl,
    matrixDetails?.article?.attribution.shareAlike,
  ],
  [LICENCE, LICENCE_URL, true],
)
same(
  "the revision travels with the text",
  [matrixDetails?.article?.attribution.revisionId, matrixDetails?.article?.attribution.revisionUrl],
  [987654, "https://en.wikipedia.org/w/index.php?title=The_Matrix&oldid=987654"],
)
same("the stated year is a year", matrixDetails?.releaseDate, "1999")
same("the article and its item are the external identifiers", matrixDetails?.externalIds, {
  wikipedia: "The Matrix",
  wikidata: "Q83495",
})
check("the identification is actable", (matrixDetails?.matchConfidence || 0) >= 8)
same("the synopsis is never exposed as an overview", matrixDetails?.overview, undefined)

// Isolation: the reader only talks to Wikimedia, and only into its own folder.
same(
  "only Wikimedia hosts are contacted",
  [...new Set(matrixCalls.map((url) => new URL(url).hostname))].sort(),
  ["en.wikipedia.org", "www.wikidata.org"],
)
check("no TMDb request is made", matrixCalls.every((url) => !url.toLowerCase().includes("tmdb") && !url.toLowerCase().includes("themoviedb")))
same("no TMDb metadata store is created", await exists(path.join(base, "qid", "meta")), false)
same("the shadow cache is its own folder", await exists(path.join(base, "qid", "wikipedia")), true)
same("no library record is written", await exists(path.join(base, "qid", "library")), false)

const beforeCached = calls.length
await matrix.forItem(matrixItem)
same("a cached article is not fetched again", calls.length, beforeCached)

const seriesOnFilm = await matrix.forItem({ ...matrixItem, Id: "show-1", Type: "Series" })
same("a series is not given a film article", seriesOnFilm.match, null)

same("artwork is empty, never an article image", await matrix.images(matrixResult.match!), { posters: [], backdrops: [] })
same("episodes are not offered", await matrix.seasonEpisodes(matrixResult.match!, 1), {})
same("there is no artwork URL", matrix.originalArtworkUrl("/poster.jpg"), "")
same("the provider identifies itself", [matrix.id, matrix.name], ["wikipedia", "Wikipedia"])
same("it is keyless", matrix.configured(), true)
same("it declares the CC BY-SA licence", [matrix.attribution.licence, matrix.attribution.licenceUrl], [LICENCE, LICENCE_URL])

same("a synopsis is claimed", hasCapability(matrix, "synopsis"), true)
same("a plot is claimed", hasCapability(matrix, "plot"), true)
same("article search is claimed", hasCapability(matrix, "articleSearch"), true)
same("article identification is claimed", hasCapability(matrix, "articleIdentification"), true)
same("source attribution is claimed", hasCapability(matrix, "sourceAttribution"), true)
same("release verification is claimed", hasCapability(matrix, "releaseDateVerification"), true)
for (const unsupported of ["posters", "backdrops", "castPortraits", "artworkGalleries", "cast", "crew", "ratings", "voteCounts", "seasons", "episodes", "episodeRuntime", "episodeArtwork", "similarTitles"] as const) {
  same(`it does not claim ${unsupported}`, hasCapability(matrix, unsupported), false)
}

// A person's correction is stored under the shadow folder, not in the library's metadata.
const stored = await matrix.setMatch(matrixItem, "The Matrix", "movie", "The Matrix", 1999)
same("a shadow match keeps its article", stored.tmdbId, "The Matrix")
same("a shadow match is stored under wikipedia/", await exists(path.join(base, "qid", "wikipedia", "matches.json")), true)
same("no meta store appears for a correction", await exists(path.join(base, "qid", "meta")), false)
await matrix.clearMatch(matrixItem)
same("a cleared shadow match is gone", await exists(path.join(base, "qid", "wikipedia", "matches.json")), true)

// ---------------------------------------------------------------- title search

const searchRoutes = (pages: { title: string; extract: string; index: number }[]) => (url: URL) => {
  if (url.searchParams.get("generator") === "search") {
    return json({
      query: {
        pages: pages.map((page) => ({
          pageid: page.index,
          index: page.index,
          title: page.title,
          extract: page.extract,
        })),
      },
    })
  }
  const title = url.searchParams.get("titles") || ""
  const hit = pages.find((page) => page.title === title)
  return json({
    query: {
      pages: [
        {
          pageid: 1,
          title,
          extract: hit ? `${hit.extract}\n\n== Plot ==\n\nA plot for ${title}.` : `${title} is a film.`,
          revisions: [{ revid: 42 }],
        },
      ],
    },
  })
}

stub(
  searchRoutes([
    { index: 1, title: "The Matrix Reloaded", extract: "The Matrix Reloaded is a 2003 American science fiction action film." },
    { index: 2, title: "The Matrix", extract: "The Matrix is a 1999 science fiction action film." },
  ]),
)
const exact = await provider("exact").forItem({ Id: "m", Name: "The Matrix", Type: "Movie", ProductionYear: 1999 })
same("an exact title and year is matched", exact.match?.tmdbId, "The Matrix")

stub(
  searchRoutes([
    { index: 1, title: "The Thing (2011 film)", extract: "The Thing is a 2011 American science fiction horror film." },
    { index: 2, title: "The Thing (1982 film)", extract: "The Thing is a 1982 American science fiction horror film." },
  ]),
)
same(
  "a remake is told from its original by the year",
  (await provider("thing82").forItem({ Id: "m", Name: "The Thing", Type: "Movie", ProductionYear: 1982 })).match?.tmdbId,
  "The Thing (1982 film)",
)
same(
  "the remake is identified for its own year",
  (await provider("thing11").forItem({ Id: "m", Name: "The Thing", Type: "Movie", ProductionYear: 2011 })).match?.tmdbId,
  "The Thing (2011 film)",
)
same(
  "an unrelated year is left unmatched",
  (await provider("thing51").forItem({ Id: "m", Name: "The Thing", Type: "Movie", ProductionYear: 1951 })).match,
  null,
)

stub(
  searchRoutes([
    { index: 1, title: "Crash (1996 film)", extract: "Crash is a 1996 drama film." },
    { index: 2, title: "Crash (2004 film)", extract: "Crash is a 2004 drama film." },
  ]),
)
same(
  "an ambiguous search returns no automatic match",
  (await provider("ambiguous").forItem({ Id: "m", Name: "Crash", Type: "Movie" })).match,
  null,
)

stub(() => json({ query: { pages: [{ title: "Nonexistent", missing: true }] } }))
same(
  "a missing article is not invented",
  (await provider("missing").forItem({ Id: "m", Name: "Nonexistent", Type: "Movie", ProductionYear: 2020 })).match,
  null,
)

stub((url) => {
  if (url.hostname === "www.wikidata.org") return json({ entities: {} })
  if (url.searchParams.get("generator") === "search") {
    return json({
      query: {
        pages: [{ pageid: 1, index: 1, title: "The Matrix", extract: "The Matrix is a 1999 science fiction action film." }],
      },
    })
  }
  return json({ query: { pages: [{ pageid: 1, title: "The Matrix", extract: MATRIX, revisions: [{ revid: 7 }] }] } })
})
const unknownQid = await provider("unknown-qid").forItem({ ...matrixItem, ProviderIds: { wikidata: "Q999999" } })
same("a missing QID falls back to a title search", unknownQid.match?.tmdbId, "The Matrix")
check("the missing QID really was asked for", calls.some((url) => url.includes("wikidata.org")))

stub(
  searchRoutes([
    { index: 1, title: "The Matrix (franchise)", extract: "The Matrix is an American cyberpunk media franchise that began with the 1999 film." },
    { index: 2, title: "Neo (The Matrix)", extract: "Neo is a fictional character in the Matrix franchise." },
  ]),
)
same(
  "a franchise page is not a film candidate",
  (await provider("franchise").forItem({ Id: "m", Name: "The Matrix", Type: "Movie", ProductionYear: 1999 })).match,
  null,
)
same("the article search refuses an untyped page", (await provider("franchise").search("The Matrix", "movie")).length, 0)

stub(
  searchRoutes([{ index: 1, title: "Mercury", extract: "Mercury may refer to:\n\n* Mercury (planet)\n* Mercury (element)" }]),
)
same(
  "a disambiguation page is never a match",
  (await provider("disambiguation").forItem({ Id: "m", Name: "Mercury", Type: "Movie" })).match,
  null,
)

// ---------------------------------------------------------------- network behaviour

stub(() => new Response("", { status: 429, headers: { "retry-after": "1" } }))
const started = Date.now()
const limited = await provider("limited").forItem({ Id: "m", Name: "Rate Limited", Type: "Movie", ProductionYear: 2000 })
same("a rate-limited lookup yields no match", limited.match, null)
same("the retry is bounded to two", calls.length, 3)
check("Retry-After is honoured", Date.now() - started >= 3800, `${Date.now() - started}ms`)

let attempts = 0
stub(() => {
  attempts += 1
  throw new Error("ECONNREFUSED")
})
const offline = provider("offline")
same("a network failure yields no match", (await offline.forItem({ Id: "m", Name: "Offline", Type: "Movie" })).match, null)
const afterFirstFailure = attempts
same("a failed lookup is not retried on the next view", (await offline.forItem({ Id: "m", Name: "Offline", Type: "Movie" })).match, null)
same("the failure cache suppresses the second attempt", attempts, afterFirstFailure)

stub(() => new Response("{{{ not json", { status: 200 }))
same(
  "invalid JSON is an answer with no article",
  (await provider("invalid").forItem({ Id: "m", Name: "Broken Json", Type: "Movie" })).match,
  null,
)

// ---------------------------------------------------------------- shadow comparison

const primaryCalls = { known: 0, peek: 0, match: 0, details: 0 }
const primaryStub = {
  id: "tmdb",
  name: "TMDb",
  attribution: { name: "TMDb" },
  capabilities: matrix.capabilities,
  configured: () => true,
  knownMatch: async () => {
    primaryCalls.known += 1
    return { kind: "movie", tmdbId: "603", title: "The Matrix", year: 1999, source: "auto", updatedAt: "" }
  },
  peek: async () => {
    primaryCalls.peek += 1
    return { overview: "A hacker learns the truth about his world.", releaseDate: "1999-03-31" }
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

stub((url) => {
  if (url.hostname === "www.wikidata.org") {
    return json({ entities: { Q83495: { sitelinks: { enwiki: { title: "The Matrix" } } } } })
  }
  if (url.searchParams.get("titles") === "The Matrix") {
    return json({
      query: {
        pages: [{ pageid: 1, title: "The Matrix", extract: MATRIX, pageprops: { wikibase_item: "Q83495" }, revisions: [{ revid: 5 }] }],
      },
    })
  }
  return json({ query: { pages: [{ title: url.searchParams.get("titles") || "", missing: true }] } })
})
const comparison = await compareWikipediaShadow(matrixItem, primaryStub, provider("compare"))
same("the comparison never asks TMDb to match or fetch", [primaryCalls.match, primaryCalls.details], [0, 0])
check("the comparison reads the stored match", primaryCalls.known === 1)
same("the primary synopsis is the cached TMDb one", comparison.primary.synopsis, "A hacker learns the truth about his world.")
check("the Wikipedia summary is reported beside it", (comparison.wikipedia.synopsis || "").startsWith("The Matrix is a 1999"))
check("the Wikipedia plot is reported", (comparison.wikipedia.plot || "").includes("Mega City"))
same("the article title is reported", comparison.wikipedia.articleTitle, "The Matrix")
same("the article URL is reported", comparison.wikipedia.articleUrl, "https://en.wikipedia.org/wiki/The_Matrix")
same("the Wikidata item is reported", comparison.wikipedia.wikidataId, "Q83495")
same("the year is verified against the library", comparison.wikipedia.yearVerified, true)
same("a summary and a plot are both reported present", [comparison.wikipedia.hasSummary, comparison.wikipedia.hasPlot], [true, true])
same("the plot section is named", comparison.wikipedia.plotHeading, "Plot")
check("the two synopses are not treated as the same text", comparison.comparison.synopsis.same === false)
same("the attribution is reported", comparison.wikipedia.attribution?.licence, LICENCE)

// ---------------------------------------------------------------- live reads

if (process.env.MIRU_WIKIPEDIA_LIVE === "1") {
  globalThis.fetch = originalFetch
  const live = createWikipediaProvider({ cacheDir: path.join(base, "live"), apiKey: () => "", log: () => {} })
  const titles: { name: string; type: "Movie" | "Series"; year: number }[] = [
    { name: "The Matrix", type: "Movie", year: 1999 },
    { name: "Casablanca", type: "Movie", year: 1942 },
    { name: "Parasite", type: "Movie", year: 2019 },
    { name: "Alien", type: "Movie", year: 1979 },
    { name: "Spirited Away", type: "Movie", year: 2001 },
    { name: "Breaking Bad", type: "Series", year: 2008 },
    { name: "The Office", type: "Series", year: 2005 },
    { name: "Doctor Who", type: "Series", year: 2005 },
    { name: "Twin Peaks", type: "Series", year: 1990 },
    { name: "The Wire", type: "Series", year: 2002 },
  ]
  console.log("\n| Title | Type | Article found | Summary | Plot | QID match | Year verified | Confidence |")
  console.log("| --- | --- | --- | --- | --- | --- | --- | --- |")
  for (const entry of titles) {
    const result = await live.forItem({ Id: entry.name, Name: entry.name, Type: entry.type, ProductionYear: entry.year })
    const details = result.details
    const articleYear = Number(details?.releaseDate || 0) || null
    const verified = articleYear ? Math.abs(articleYear - entry.year) <= 1 : null
    console.log(
      `| ${entry.name} | ${entry.type} | ${details?.article?.title || "—"} | ${details?.synopsis ? "yes" : "no"} | ${
        details?.plot ? "yes" : "no"
      } | ${details?.article?.wikidataId || "—"} | ${verified === null ? "unknown" : verified ? "yes" : "no"} | ${
        details?.matchConfidence ?? "—"
      } |`,
    )
  }
}

globalThis.fetch = originalFetch

console.log(failures === 0 ? "\nAll Wikipedia checks passed." : `\n${failures} check(s) failed.`)
if (failures > 0) throw new Error(`${failures} check(s) failed`)
