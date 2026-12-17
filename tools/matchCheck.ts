/**
 * A focused check of how Tuvo identifies a title: which ids the scan reads out of the library, and
 * how the matcher uses them.
 *
 * Sonarr and Radarr already know what a title is, and write the provider's id into the NFO or the
 * folder name. The scan reads those ids, and the matcher takes a TMDb id as given, resolves a TVDb
 * or IMDb id through TMDb's find endpoint, and falls back to a title search when the id turns out
 * to be for another kind of title. A title with no id is still matched on its name and year,
 * including the one case the score alone does not reach: the same normalized name, one year apart.
 *
 * The scanner is run for real against a library made on the spot, and the provider's fetch layer
 * is run for real against a stubbed `fetch`, so the requests the matcher makes are part of what is
 * checked. No TMDb host is contacted.
 *
 * Run it with `npm run matchcheck`. Like the other harnesses here it is a check rather than a
 * suite: delete it when the project grows a real test runner.
 */
import { promises as fs } from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { scanLibrary, type MediaItem } from "../server/mediaLibrary"
import { createLibraryMeta } from "../server/libraryMeta"
import { createTmdbProvider } from "../server/metadata/tmdb"
import { createMetadata, type MetaItem } from "../server/tmdb"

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

const workspace = path.join(process.cwd(), "node_modules", ".tuvo", "matchCheck")
const libraryDir = path.join(workspace, "library")
const cacheDir = path.join(workspace, "cache")
const ffmpeg = process.env.TUVO_FFMPEG || "ffmpeg"

/** Every request the matcher makes, in order, as `path?query`. */
const asked: string[] = []
/** What the stubbed provider answers, by path or `path?query=title`. Anything unlisted is a 404. */
const answers: Record<string, { status: number; body: unknown }> = {}

function answer(route: string, body: unknown) {
  answers[route] = { status: 200, body }
}

function installFetch() {
  ;(globalThis as unknown as { fetch: typeof fetch }).fetch = (async (input: unknown) => {
    const url = new URL(String(input))
    // The client's base already ends in TMDb's version segment, so the answers are keyed by the
    // API's own path without it: `/find/81189`, not `/3/find/81189`.
    const route = url.pathname.replace(/^\/3(?=\/)/, "")
    const query = url.searchParams.get("query")
    const key = query ? `${route}?query=${query}` : route
    asked.push(`${route}${url.search}`)
    const found = answers[key] || answers[route]
    const body = found?.body
    // An artwork answer is bytes from the image CDN, not JSON: the store writes what it is given.
    const bytes = body instanceof Uint8Array
    return new Response(bytes ? body : JSON.stringify(body ?? { status_message: "The resource you requested could not be found." }), {
      status: found?.status ?? 404,
      headers: { "Content-Type": bytes ? "image/png" : "application/json" },
    })
  }) as typeof fetch
}

/** The title searches made for exactly this query. */
function searchesFor(query: string) {
  return asked.filter((entry) => {
    const url = new URL(entry, "https://stub")
    return url.pathname.startsWith("/search/") && url.searchParams.get("query") === query
  })
}

/** An NFO as Sonarr and Radarr write it: one field per line, wrapped in the title's own element. */
function nfo(root: string, fields: string) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<${root}>\n${fields}\n</${root}>\n`
}

/**
 * A library that names its titles the way a downloader does: a folder tag, two `movie.nfo` files,
 * a sidecar `<file>.nfo` carrying a TMDb and a TVDb id, a tag in a file name that names an id TMDb
 * will not recognize, a film with no ids at all, and a show whose folder carries a TVDb tag while
 * its `tvshow.nfo` carries an IMDb id. The videos are real files, so the scan reads them with the
 * same ffprobe it uses in use.
 */
async function makeLibrary() {
  await fs.rm(workspace, { recursive: true, force: true })
  await fs.mkdir(libraryDir, { recursive: true })
  const sample = path.join(workspace, "sample.mkv")
  const made = spawnSync(
    ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=160x120:rate=10",
      "-t",
      "1",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      sample,
    ],
    { encoding: "utf8", windowsHide: true },
  )
  if (made.status !== 0) throw new Error(`ffmpeg could not make the sample: ${(made.stderr || "").slice(-400)}`)

  const film = async (folder: string, base = folder) => {
    await fs.mkdir(path.join(libraryDir, folder), { recursive: true })
    await fs.copyFile(sample, path.join(libraryDir, folder, `${base}.mkv`))
  }

  // Radarr's folder tag, and nothing in the file's name or an NFO.
  await film("Tagged Film (2017) {tmdb-335984}", "Tagged Film (2017)")
  // Radarr's movie.nfo.
  await film("Nfo Film (2019)")
  await fs.writeFile(
    path.join(libraryDir, "Nfo Film (2019)", "movie.nfo"),
    nfo("movie", "<title>Nfo Film</title>\n<year>2019</year>\n<tmdbid>475557</tmdbid>\n<imdbid>tt7286456</imdbid>"),
  )
  // A sidecar NFO named after the film, which is the other name a downloader writes one under.
  await film("Sidecar Film (2021)")
  await fs.writeFile(
    path.join(libraryDir, "Sidecar Film (2021)", "Sidecar Film (2021).nfo"),
    nfo("movie", "<title>Sidecar Film</title>\n<tmdbid>438631</tmdbid>\n<tvdbid>305288</tvdbid>"),
  )
  // An id in the file's own name, with a clean folder around it.
  await film("Imdb Film (1994)")
  await fs.writeFile(
    path.join(libraryDir, "Imdb Film (1994)", "movie.nfo"),
    nfo("movie", "<title>Imdb Film</title>\n<imdbid>tt0110413</imdbid>"),
  )
  // A tag in the file name rather than the folder, and an id TMDb will not recognize.
  await film("Wrong Id Film (2015)", "Wrong Id Film (2015) {tmdb-999999}")
  // A film nothing identifies, which must still be matched on its own name.
  await film("Plain Film (2018)")
  // Release-name leftovers: dots, quality and codec words, a group tag.
  await film("Junk.Film.2019.1080p.BluRay.x264-GRP")
  await film("Bare.Junk.Film.720p.WEB-DL.H264")
  // A show whose folder names its TVDb id and whose tvshow.nfo names its IMDb id.
  const showDir = path.join(libraryDir, "Tagged Show {tvdb-81189}")
  await fs.mkdir(path.join(showDir, "Season 01"), { recursive: true })
  await fs.copyFile(sample, path.join(showDir, "Season 01", "Tagged Show S01E01.mkv"))
  await fs.writeFile(path.join(showDir, "tvshow.nfo"), nfo("tvshow", "<title>Tagged Show</title>\n<imdbid>tt0903747</imdbid>"))

  return scanLibrary({ roots: [libraryDir], log: () => {} })
}

async function main() {
  /* ------------------------------------------------------------- what the scan reads out of the library */

  const library = await makeLibrary()
  const items = [...library.entries.values()].map((entry) => entry.item)
  const filmNamed = (name: string) => items.find((item) => item.Type === "Movie" && item.Name === name)
  const show = items.find((item) => item.Type === "Series" && item.Name === "Tagged Show")

  same(
    "the scan reads every fixture without an error",
    [library.errors, library.skipped.length, items.filter((item) => item.Type === "Movie").length, items.filter((item) => item.Type === "Series").length],
    [0, 0, 8, 1],
  )

  const tagged = filmNamed("Tagged Film")
  check("a folder tag names a film of its own", Boolean(tagged), "no film called Tagged Film")
  same("the tag is kept as the provider's TMDb id", tagged?.ProviderIds, { tmdb: "335984" })
  same("and the tag is not part of the title or the year", [tagged?.Name, tagged?.ProductionYear], ["Tagged Film", 2017])

  same(
    "a release name loses its quality and codec words",
    [filmNamed("Junk Film")?.ProductionYear, Boolean(filmNamed("Bare Junk Film"))],
    [2019, true],
  )

  const fromNfo = filmNamed("Nfo Film")
  same("an NFO's TMDb and IMDb ids are read", fromNfo?.ProviderIds, { tmdb: "475557", imdb: "tt7286456" })

  const sidecar = filmNamed("Sidecar Film")
  same("a sidecar NFO's TMDb and TVDb ids are read too", sidecar?.ProviderIds, { tmdb: "438631", tvdb: "305288" })

  const imdbOnly = filmNamed("Imdb Film")
  same("an NFO with only an IMDb id gives only that id", imdbOnly?.ProviderIds, { imdb: "tt0110413" })

  same("a tag in the file's name is read like one in the folder's", filmNamed("Wrong Id Film")?.ProviderIds, { tmdb: "999999" })

  const plain = filmNamed("Plain Film")
  check("a film with no tag and no NFO carries no ids", plain !== undefined && plain.ProviderIds === undefined, JSON.stringify(plain?.ProviderIds))

  same("a show's folder tag and its tvshow.nfo are read together", show?.ProviderIds, { tvdb: "81189", imdb: "tt0903747" })
  same("and the folder tag is not part of the show's title", show?.Name, "Tagged Show")

  /* ------------------------------------------------------------------- how the matcher uses an id */

  installFetch()
  const metadata = createMetadata({ cacheDir, apiKey: () => "test-key", log: () => {} })
  const metaOf = (item: MediaItem | undefined): MetaItem => {
    if (!item) throw new Error("the scan did not find a fixture title")
    return {
      Id: item.Id,
      Name: item.Name,
      Type: item.Type,
      ProductionYear: item.ProductionYear,
      PremiereDate: item.PremiereDate,
      ProviderIds: item.ProviderIds,
    }
  }

  // The provider's answer for the folder tag, and a decoy a title search would find instead.
  answer("/movie/335984", {
    id: 335984,
    title: "Tagged Film",
    release_date: "2017-10-06",
    overview: "A film whose folder names its TMDb id.",
    runtime: 164,
    vote_average: 8.1,
  })
  answer("/movie/335984/images", {
    posters: [{ file_path: "/tagged.jpg", width: 680, height: 1020, vote_count: 5, iso_639_1: "en" }],
    backdrops: [],
    logos: [],
  })
  answer("/search/movie?query=Tagged Film", { results: [{ id: 111, title: "Tagged Film", release_date: "2017-01-01" }] })

  const taggedMatch = await metadata.match(metaOf(tagged))
  same(
    "a film with a TMDb id is matched from the id, not from a search",
    taggedMatch && { kind: taggedMatch.kind, tmdbId: taggedMatch.tmdbId, title: taggedMatch.title, source: taggedMatch.source },
    { kind: "movie", tmdbId: "335984", title: "Tagged Film", source: "auto" },
  )
  check("and its title is never searched for", searchesFor("Tagged Film").length === 0, `${searchesFor("Tagged Film").length} searches`)
  check(
    "the synopsis is fetched before the page that reads it opens",
    (await metadata.peek(taggedMatch!))?.overview === "A film whose folder names its TMDb id.",
  )
  check("and the artwork list is fetched with it", asked.some((entry) => entry.startsWith("/movie/335984/images")), asked.join(" | "))

  // A show the folder and its tvshow.nfo identify together.
  answer("/find/81189", { tv_results: [{ id: 1396, name: "Tagged Show", first_air_date: "2008-01-20" }] })
  answer("/tv/1396", {
    id: 1396,
    name: "Tagged Show",
    first_air_date: "2008-01-20",
    overview: "A show whose folder names its TVDb id.",
    number_of_seasons: 5,
  })
  answer("/tv/1396/images", { posters: [], backdrops: [], logos: [] })

  const showMatch = await metadata.match(metaOf(show))
  same(
    "a show with a TVDb id is resolved through find",
    showMatch && { kind: showMatch.kind, tmdbId: showMatch.tmdbId, title: showMatch.title },
    { kind: "tv", tmdbId: "1396", title: "Tagged Show" },
  )
  check(
    "the find request names the TVDb source",
    asked.some((entry) => entry.startsWith("/find/81189?") && entry.includes("external_source=tvdb_id")),
    asked.join(" | "),
  )
  check(
    "and the show's details and artwork are fetched for the page that opens next",
    (await metadata.peek(showMatch!))?.seasons === 5 && asked.some((entry) => entry.startsWith("/tv/1396/images")),
  )

  // A film only an IMDb id names.
  answer("/find/tt0110413", { movie_results: [{ id: 603, title: "Imdb Film", release_date: "1994-09-14" }] })
  answer("/movie/603", {
    id: 603,
    title: "Imdb Film",
    release_date: "1994-09-14",
    overview: "A film identified only by its IMDb id.",
  })
  answer("/movie/603/images", { posters: [], backdrops: [], logos: [] })

  const imdbMatch = await metadata.match(metaOf(imdbOnly))
  same(
    "an IMDb id is resolved through find",
    imdbMatch && { kind: imdbMatch.kind, tmdbId: imdbMatch.tmdbId, title: imdbMatch.title },
    { kind: "movie", tmdbId: "603", title: "Imdb Film" },
  )
  check(
    "the find request names the IMDb source",
    asked.some((entry) => entry.startsWith("/find/tt0110413?") && entry.includes("external_source=imdb_id")),
    asked.join(" | "),
  )
  check(
    "no title with an id is searched for by name",
    asked.every((entry) => !entry.startsWith("/search/")),
    asked.filter((entry) => entry.startsWith("/search/")).join(" | "),
  )

  // A new client reads the file the matcher wrote, so a scan and a page that follow it see the
  // same answer without asking the provider again.
  const reopened = createMetadata({ cacheDir, apiKey: () => "test-key", log: () => {} })
  same(
    "every id route writes its match down for the next client",
    [
      (await reopened.knownMatch(metaOf(tagged)))?.tmdbId,
      (await reopened.knownMatch(metaOf(show)))?.tmdbId,
      (await reopened.knownMatch(metaOf(imdbOnly)))?.tmdbId,
    ],
    ["335984", "1396", "603"],
  )

  /* ------------------------------------------------------------------------- the 404 fallback */

  answer("/search/movie?query=Wrong Id Film", { results: [{ id: 550, title: "Wrong Id Film", release_date: "2015-10-15" }] })

  const wrongId = filmNamed("Wrong Id Film")
  const fallback = await metadata.match(metaOf(wrongId))
  same(
    "an id TMDb does not know falls back to a title search",
    fallback && { tmdbId: fallback.tmdbId, title: fallback.title, source: fallback.source },
    { tmdbId: "550", title: "Wrong Id Film", source: "auto" },
  )
  check("the unknown id is asked about first", asked.some((entry) => entry.startsWith("/movie/999999")), asked.join(" | "))
  check("and the title search follows it", searchesFor("Wrong Id Film").length === 1, `${searchesFor("Wrong Id Film").length} searches`)

  // A network failure is not evidence against an id: only a 404 is.
  answers["/movie/500500"] = { status: 500, body: {} }
  const unreachable = await metadata.match({
    Id: "keep",
    Name: "Keep Film",
    Type: "Movie",
    ProductionYear: 2016,
    ProviderIds: { tmdb: "500500" },
  })
  same(
    "a TMDb id is kept when the provider cannot answer",
    unreachable && { tmdbId: unreachable.tmdbId, title: unreachable.title },
    { tmdbId: "500500", title: "Keep Film" },
  )
  check("with no details invented for it", (await metadata.peek(unreachable!)) === null)

  /* --------------------------------------------------------------- the normalized name and the year */

  answer("/search/movie?query=Mission: Impossible - Fallout", {
    results: [{ id: 9552, title: "Mission: Impossible – Fallout", release_date: "2018-07-27" }],
  })
  answer("/search/movie?query=Mission Impossible", {
    results: [{ id: 9552, title: "Mission: Impossible – Fallout", release_date: "2018-07-27" }],
  })

  const wanted = (id: string, name: string, year: number): MetaItem => ({ Id: id, Name: name, Type: "Movie", ProductionYear: year })

  const near = await metadata.match(wanted("near", "Mission: Impossible - Fallout", 2019))
  same(
    "the same normalized title one year apart is the film",
    near && { tmdbId: near.tmdbId, year: near.year },
    { tmdbId: "9552", year: 2018 },
  )
  // Another client entirely, so the check reads the file as a later one would rather than a
  // snapshot taken before this match existed.
  const reopenedAgain = createMetadata({ cacheDir, apiKey: () => "test-key", log: () => {} })
  same(
    "and the name match is written down for the next client too",
    (await reopenedAgain.knownMatch(wanted("near", "Mission: Impossible - Fallout", 2019)))?.tmdbId,
    "9552",
  )

  const far = await metadata.match(wanted("far", "Mission: Impossible - Fallout", 2020))
  check("two years apart is not the same film, so it waits for a person", far === null, JSON.stringify(far))

  const shorter = await metadata.match(wanted("shorter", "Mission Impossible", 2018))
  check("a shorter title with the exact year is not enough either", shorter === null, JSON.stringify(shorter))

  /* ------------------------------------------------------- a film with no year in its name */

  answer("/search/movie?query=Quiet Harbor", { results: [{ id: 7001, title: "Quiet Harbor", release_date: "2021-05-01" }] })
  const noYear = await metadata.match({ Id: "noyear", Name: "Quiet Harbor", Type: "Movie" })
  same("a film with no year and one exact title is matched", noYear && noYear.tmdbId, "7001")

  answer("/search/movie?query=Twin Name", {
    results: [
      { id: 7101, title: "Twin Name", release_date: "1990-01-01" },
      { id: 7102, title: "Twin Name", release_date: "2015-01-01" },
    ],
  })
  const twins = await metadata.match({ Id: "twins", Name: "Twin Name", Type: "Movie" })
  check("two films of one name and no year wait for a person", twins === null, JSON.stringify(twins))

  answer("/search/movie?query=Late Premiere&year=2020", { results: [] })
  answer("/search/movie?query=Late Premiere", { results: [{ id: 7201, title: "Late Premiere", release_date: "2021-02-02" }] })
  const yearOff = await metadata.match(wanted("yearoff", "Late Premiere", 2020))
  same("a year the provider's filter rejects is tried again without it", yearOff && yearOff.tmdbId, "7201")

  /* ------------------------------------------------- the match downloads the art it is missing */

  /* A match is not only an identifier: the title it names should have its picture the next time a
     screen draws it. The provider lists the artwork, and the store here is the real one the server
     uses, so the file on disk is what is checked rather than the list the provider returned. */
  const posterBytes = new Uint8Array(600).fill(0x89)
  const backdropBytes = new Uint8Array(620).fill(0x89)
  answer("/movie/475557", {
    id: 475557,
    title: "Nfo Film",
    release_date: "2019-10-02",
    overview: "A film matched from the id in its NFO.",
  })
  answer("/movie/475557/images", {
    posters: [{ file_path: "/nfo-poster.jpg", width: 680, height: 1020, vote_count: 5, iso_639_1: "en" }],
    backdrops: [{ file_path: "/nfo-backdrop.jpg", width: 1920, height: 1080, vote_count: 4 }],
    logos: [],
  })
  answers["/t/p/original/nfo-poster.jpg"] = { status: 200, body: posterBytes }
  answers["/t/p/original/nfo-backdrop.jpg"] = { status: 200, body: backdropBytes }

  let autoJob: Promise<void> | null = null
  let onAuto: ((id: string) => void) | null = null
  const provider = createTmdbProvider({
    cacheDir,
    apiKey: () => "test-key",
    log: () => {},
    onAutoMatch: (item) => onAuto?.(item.Id),
  })
  const artworkStore = createLibraryMeta({
    cacheDir,
    metadata: provider,
    entries: () => library.entries,
    log: () => {},
  })
  await artworkStore.load()
  onAuto = (id) => {
    autoJob = artworkStore.fillArtwork(id)
  }

  const nfoItem = metaOf(fromNfo)
  await provider.match(nfoItem)
  await autoJob

  const posterFile = artworkStore.chosenFile(nfoItem.Id, "poster")
  const backdropFile = artworkStore.chosenFile(nfoItem.Id, "backdrop")
  const [posterOnDisk, backdropOnDisk] = await Promise.all([
    posterFile ? fs.readFile(posterFile) : Promise.resolve(Buffer.alloc(0)),
    backdropFile ? fs.readFile(backdropFile) : Promise.resolve(Buffer.alloc(0)),
  ])
  same(
    "a new automatic match downloads the poster and the backdrop it is missing",
    [posterOnDisk.length, backdropOnDisk.length],
    [posterBytes.length, backdropBytes.length],
  )
  const shown = artworkStore.apply(fromNfo!)
  check(
    "and the app is given the downloaded poster",
    typeof shown.ImageTags?.Primary === "string" && shown.ImageTags.Primary !== fromNfo?.ImageTags?.Primary,
  )
  check(
    "and the downloaded backdrop with it",
    typeof shown.BackdropImageTags?.[0] === "string" && shown.BackdropImageTags[0] !== fromNfo?.BackdropImageTags?.[0],
  )

  const posterRequests = () => asked.filter((entry) => entry.startsWith("/t/p/original/nfo-poster.jpg")).length
  same("the picture is downloaded once", posterRequests(), 1)
  await artworkStore.fillArtwork(nfoItem.Id)
  same("and asking again downloads nothing", posterRequests(), 1)

  // The server is what connects a match to the store. A source check is the only way this check
  // can see that wiring without starting the whole server.
  const serverSource = await fs.readFile(path.join(process.cwd(), "server", "mediaServer.ts"), "utf8")
  check(
    "the server hands each new automatic match to the artwork store",
    /onAutoMatch:\s*\(item\)\s*=>\s*autoArtwork\?\.\(item\.Id\)/.test(serverSource) &&
      /autoArtwork = \(id\) => void libraryMeta\.fillArtwork\(id\)/.test(serverSource),
  )

  console.log(failures === 0 ? "\nEverything passed" : `\n${failures} check(s) failed`)
  process.exitCode = failures === 0 ? 0 : 1
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
