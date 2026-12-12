import { promises as fs } from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { createMediaServer } from "../server/mediaServer"
import { TICKS } from "../server/mediaLibrary"

/**
 * Starts Miru's own server against a library made on the spot - one film, one show, a poster
 * beside the film - and asks it the questions the app asks: who are you, sign me in, what is in the
 * library, give me a frame, stream me the file, transcode it, hand me the subtitles, remember where
 * I stopped. Nothing here talks to Jellyfin; ffmpeg makes the media and does the transcoding.
 */

const workspace = path.join(process.cwd(), "node_modules", ".miru", "mediaServerCheck")
const ffmpeg = process.env.MIRU_FFMPEG || "ffmpeg"

let failures = 0

function check(label: string, ok: boolean, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? ` - ${detail}` : ""}`)
  if (!ok) failures += 1
}

function ffmpegRun(args: string[]) {
  const result = spawnSync(ffmpeg, args, { encoding: "utf8", windowsHide: true })
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${(result.stderr || "").slice(-600)}`)
}

/** The size of the picture in a file, read from the header ffmpeg prints for it. */
function imageSize(file: string) {
  const result = spawnSync(ffmpeg, ["-hide_banner", "-i", file], { encoding: "utf8", windowsHide: true })
  const match = /, (\d{2,5})x(\d{2,5})[ ,]/.exec(result.stderr || "")
  return match ? { width: Number(match[1]), height: Number(match[2]) } : null
}

async function main() {
  await fs.rm(workspace, { recursive: true, force: true })
  const libraryDir = path.join(workspace, "library")
  const filmDir = path.join(libraryDir, "Sample Film (2020)")
  const showDir = path.join(libraryDir, "Sample Show", "Season 01")
  // A show's series id is made from the folder the scan groups its episodes under, not the season
  // folder inside it. The fixture below uses it before the scan has run.
  const firstShowDir = path.join(libraryDir, "Sample Show")
  const firstShowId = createHash("md5").update(`${firstShowDir}#series`).digest("hex")
  // The film the second scan adds. Its folder is made just before the rescan; the provider's
  // answer and match are written before the server starts, so the rescan is what puts them on the
  // film. The id is the scan's own: a film's id is the md5 of its file's path.
  const lateFolder = path.join(libraryDir, "Late Film (2024)")
  const lateFile = path.join(lateFolder, "Late Film (2024).mkv")
  const lateTmdbId = "9007"
  const lateRating = 7.5
  // A score the full show answer written later does not use, so the check below can prove the
  // overlay read the pre-start copy rather than the file that replaces it.
  const showFactRating = 7.3
  const lateFilmId = createHash("md5").update(lateFile).digest("hex")
  await fs.mkdir(filmDir, { recursive: true })
  await fs.mkdir(showDir, { recursive: true })

  const subtitle = path.join(workspace, "subs.srt")
  await fs.writeFile(subtitle, "1\n00:00:00,000 --> 00:00:04,000\nHello from the file.\n")
  const sample = path.join(workspace, "sample.mkv")
  ffmpegRun([
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x240:rate=24",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000",
    "-f",
    "srt",
    "-i",
    subtitle,
    "-t",
    "6",
    "-map",
    "0:v",
    "-map",
    "1:a",
    "-map",
    "2:s",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-c:s",
    "srt",
    "-shortest",
    sample,
  ])
  await fs.copyFile(sample, path.join(filmDir, "Sample Film (2020).mkv"))
  // The show's episode carries its own chapter markers, so the server has a real segment answer to
  // give: a chapter called Intro near the start is what the app turns into a skip button.
  const chaptersFile = path.join(workspace, "chapters.txt")
  await fs.writeFile(
    chaptersFile,
    ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=200\nEND=3500\ntitle=Intro\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=3500\nEND=6000\ntitle=Chapter 1\n",
  )
  const chaptered = path.join(workspace, "chaptered.mkv")
  ffmpegRun([
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    sample,
    "-f",
    "ffmetadata",
    "-i",
    chaptersFile,
    "-map",
    "0",
    "-map_metadata",
    "1",
    "-c",
    "copy",
    chaptered,
  ])
  await fs.copyFile(chaptered, path.join(showDir, "Sample Show S01E01.mkv"))
  // A second show, so "more like this" can be asked of a show and answered with another one.
  const secondShowDir = path.join(libraryDir, "Second Show", "Season 01")
  await fs.mkdir(secondShowDir, { recursive: true })
  await fs.copyFile(sample, path.join(secondShowDir, "Second Show S01E01.mkv"))
  // One saga's worth of films, so collections can be asked about: two dated out of order, a tie,
  // one undated, one that is alone in its collection, and one with no match at all.
  const extraFilms = [
    "Second Saga Film (2021)",
    "Early Saga Film (2019)",
    "Twin Saga Film (2019)",
    "Undated Saga Film (2023)",
    "Lone Film (2022)",
    "Unmatched Film (2018)",
  ]
  for (const name of extraFilms) {
    const folder = path.join(libraryDir, name)
    await fs.mkdir(folder, { recursive: true })
    await fs.copyFile(sample, path.join(folder, `${name}.mkv`))
  }
  ffmpegRun([
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-ss",
    "1",
    "-i",
    sample,
    "-frames:v",
    "1",
    "-q:v",
    "5",
    path.join(filmDir, "poster.jpg"),
  ])
  await fs.writeFile(path.join(libraryDir, "notes.txt"), "Not a video.\n")

  // A film that is about to be added is already known to the provider. The match store is read once
  // per server run, so this has to be on disk before the server starts, and it names the film by the
  // id the scan will give it. The answer beside it is what the rescan has to read: no folder is made
  // for it yet, so the first scan cannot see the film, and the overlay it builds has no entry for
  // it. Without the rescan rebuilding that overlay the film would carry no score until a restart.
  //
  // The overlay also needs one answer for a title that is already here. `warmFacts` treats a
  // non-empty overlay as complete, so without it the old pass would happen to run again when asked
  // about the new library and the check would pass for the wrong reason. A show's answer with one
  // score is enough: it is a fact in the map, and it adds no score or genre to any film. The full
  // answer is written over this file later; the overlay keeps this copy, while the shelf reads the
  // file from disk.
  const metaDir = path.join(workspace, "cache", "meta")
  await fs.mkdir(metaDir, { recursive: true })
  await fs.writeFile(path.join(metaDir, "tv-7001.json"), JSON.stringify({ at: Date.now(), value: { vote_average: showFactRating } }))
  await fs.writeFile(
    path.join(metaDir, `movie-${lateTmdbId}.json`),
    JSON.stringify({
      at: Date.now(),
      value: { vote_average: lateRating },
    }),
  )
  await fs.writeFile(
    path.join(metaDir, "matches.json"),
    JSON.stringify({
      [`movie:${lateFilmId}`]: { kind: "movie", tmdbId: lateTmdbId, title: "Late Film", source: "auto" },
      [`tv:${firstShowId}`]: { kind: "tv", tmdbId: "7001", title: "Sample Show", source: "auto" },
    }),
  )

  // A key in the environment would let the server ask a real provider about the collections these
  // checks build: nothing here talks to the network, so the key is taken out of the picture first.
  delete process.env.MIRU_TMDB_KEY
  delete process.env.TMDB_API_KEY

  // TheIntroDB answers only for what a file does not name, and is never asked during a scan. A
  // local stand-in answers here, so the check stays offline and the asks can be counted.
  const introHits: string[] = []
  const introStub = createServer((request, response) => {
    introHits.push(String(request.url))
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({ intro: [], credits: [{ start_ms: 500, end_ms: 3900 }] }))
  })
  await new Promise<void>((resolve) => introStub.listen(0, "127.0.0.1", () => resolve()))
  process.env.MIRU_INTRODB_URL = `http://127.0.0.1:${(introStub.address() as AddressInfo).port}/v4`

  // Everything the server says is kept, so a scan that failed without failing a request is still
  // visible to the checks: a library can be committed before the work after the commit throws.
  const logged: string[] = []
  const keepLog = (message: string) => {
    logged.push(message)
    console.log(`     ${message}`)
  }

  const started = await createMediaServer({
    roots: [libraryDir],
    cacheDir: path.join(workspace, "cache"),
    port: 0,
    userName: "Tester",
    serverName: "Check Server",
    ffmpeg,
    log: keepLog,
  })
  // The wordmark checks at the end start the server again, on the same cache, so both the address
  // and the server itself are kept in variables a block can replace.
  let base = `http://127.0.0.1:${started.port}`
  let running = started
  let token = ""

  const call = (pathname: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    headers.set("Accept", "application/json")
    if (token) {
      headers.set(
        "Authorization",
        `MediaBrowser Client="check", Device="check", DeviceId="check", Version="0", Token="${token}"`,
      )
    }
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json")
    return fetch(`${base}${pathname}`, { ...init, headers })
  }

  const json = async (pathname: string, init?: RequestInit) => {
    const response = await call(pathname, init)
    const text = await response.text()
    return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> }
  }

  try {
    const info = await json("/System/Info/Public")
    check("the server names itself", info.status === 200 && info.body.ServerName === "Check Server")
    check("it reports a version a client can compare", Boolean(info.body.Version))

    const users = await json("/Users/Public")
    const publicUsers = users.body as unknown as { Id: string; Name: string; HasPassword: boolean }[]
    check("one user is offered for sign-in", publicUsers.length === 1 && publicUsers[0].Name === "Tester")
    check("the user has no password, so one tap signs in", publicUsers[0].HasPassword === false)

    const anonymous = await call("/Users/Me")
    check("an unauthenticated read is refused", anonymous.status === 401)

    const wrong = await json("/Users/AuthenticateByName", {
      method: "POST",
      body: JSON.stringify({ Username: "Someone Else", Pw: "" }),
    })
    check("a name the server does not know is refused", wrong.status === 401)

    const auth = await json("/Users/AuthenticateByName", {
      method: "POST",
      body: JSON.stringify({ Username: "Tester", Pw: "" }),
    })
    const session = auth.body as unknown as { AccessToken: string; User: { Id: string } }
    token = session.AccessToken
    const userId = session.User.Id
    check("signing in returns a token", Boolean(token))

    const views = await json(`/Users/${userId}/Views?includeExternalContent=true`)
    const libraries = (views.body as unknown as { Items: { Id: string; Name: string; CollectionType: string }[] }).Items
    const moviesId = libraries.find((entry) => entry.CollectionType === "movies")?.Id || ""
    const showsId = libraries.find((entry) => entry.CollectionType === "tvshows")?.Id || ""
    check("both libraries are reported", libraries.length === 2)
    check("the film folder became a Movies library", Boolean(moviesId))
    check("the show folder became a TV Shows library", Boolean(showsId))

    const filmList = await json(
      `/Users/${userId}/Items?ParentId=${moviesId}&Recursive=true&IncludeItemTypes=Movie&Fields=MediaSources`,
    )
    type Film = { Id: string; Name: string; ProductionYear?: number }
    const films = (filmList.body as unknown as { Items: Film[] }).Items
    const sampleFilm = films.find((film) => film.Name.trim() === "Sample Film") || films[0]
    check("the film is in the library", films.length === 7, `${films.length} films`)
    check("its year came from the folder name", sampleFilm?.ProductionYear === 2020)
    check(
      "the film the second scan adds is not in the first scan",
      !films.some((film) => film.Name.trim() === "Late Film"),
      films.map((film) => film.Name).join(", "),
    )
    const filmId = sampleFilm?.Id || ""

    const seriesList = await json(`/Users/${userId}/Items?ParentId=${showsId}&Recursive=true&IncludeItemTypes=Series`)
    const series = (seriesList.body as unknown as { Items: { Id: string; Name: string }[] }).Items
    check(
      "the folders of episodes became series",
      series.length === 2 && series.some((entry) => entry.Name === "Sample Show") && series.some((entry) => entry.Name === "Second Show"),
      series.map((entry) => entry.Name).join(","),
    )
    const seriesId = series.find((entry) => entry.Name === "Sample Show")?.Id || ""
    const secondSeriesId = series.find((entry) => entry.Name === "Second Show")?.Id || ""
    check("the fixture names a show by the id the scan gives it", firstShowId === seriesId, `${firstShowId} vs ${seriesId}`)

    /* ------------------------------------------------------------------ collections
       The films above belong to a saga the server has never been asked about. What it has is the
       file the metadata manager writes when a film is matched and the provider answer beside it;
       the collections below are read from those two, and nothing is fetched for them. */

    const boxsetsBefore = await json(`/Users/${userId}/Items?Recursive=true&IncludeItemTypes=BoxSet`)
    check(
      "a library whose films are not matched offers no collections",
      (boxsetsBefore.body as unknown as { TotalRecordCount: number }).TotalRecordCount === 0,
    )
    check("and no Collections library either", libraries.length === 2)

    // The match store is read once per run. Ask for a rating sort here, before the fixtures below
    // write their matches, so the read that fills the overlay has definitely happened: otherwise
    // the first scan could still be reading the pre-start file after it has been replaced, and the
    // ordinary film list would unexpectedly gain the scores of every fixture.
    const earlyRating = await json(
      `/Users/${userId}/Items?Recursive=true&IncludeItemTypes=Movie,Series&SortBy=CommunityRating&SortOrder=Descending&Fields=CommunityRating`,
    )
    check("a rating sort before the fixtures are written is answered", earlyRating.status === 200)
    const earlyShow = (earlyRating.body as unknown as { Items: { Id: string; CommunityRating?: number }[] }).Items.find(
      (entry) => entry.Id === seriesId,
    )
    check(
      "the overlay already holds the show's score before the rescan",
      earlyShow?.CommunityRating === showFactRating,
      `${earlyShow?.CommunityRating ?? "-"}`,
    )

    const catalogue: Record<
      string,
      { tmdbId: string; release?: string; collection?: { id: number; name: string }; rating?: number; genres?: { id: number; name: string }[] }
    > = {
      "Sample Film": { tmdbId: "9001", release: "2020-06-01", collection: { id: 777, name: "Sample Saga" }, rating: 8.2, genres: [{ id: 28, name: "Action" }] },
      "Second Saga Film": { tmdbId: "9002", release: "2021-05-01", collection: { id: 777, name: "Sample Saga" }, rating: 7.8, genres: [{ id: 18, name: "Drama" }] },
      "Early Saga Film": { tmdbId: "9003", release: "2019-03-01", collection: { id: 777, name: "Sample Saga" }, rating: 7.8, genres: [{ id: 35, name: "Comedy" }] },
      "Twin Saga Film": { tmdbId: "9004", release: "2019-03-01", collection: { id: 777, name: "Sample Saga" }, rating: 7.7, genres: [{ id: 28, name: "Action" }] },
      // A matched film whose provider answer carries no release date: undated, however its folder
      // was named.
      "Undated Saga Film": { tmdbId: "9005", collection: { id: 777, name: "Sample Saga" }, rating: 7.9, genres: [{ id: 18, name: "Drama" }] },
      "Lone Film": { tmdbId: "9006", release: "2022-01-01", collection: { id: 888, name: "Lone Collection" }, rating: 6.9, genres: [{ id: 28, name: "Action" }] },
    }
    const matchesFile = path.join(metaDir, "matches.json")
    const seeded: Record<string, { kind: string; tmdbId: string; title: string; source: string }> = {}
    for (const [name, cached] of Object.entries(catalogue)) {
      const film = films.find((entry) => entry.Name.trim() === name)
      if (!film) continue
      seeded[`movie:${film.Id}`] = { kind: "movie", tmdbId: cached.tmdbId, title: name, source: "auto" }
      await fs.writeFile(
        path.join(metaDir, `movie-${cached.tmdbId}.json`),
        JSON.stringify({
          at: Date.now(),
          value: {
            release_date: cached.release,
            belongs_to_collection: cached.collection || null,
            vote_average: cached.rating,
            genres: cached.genres || [],
          },
        }),
      )
    }
    // The film the rescan adds is matched too, though it is not in the library yet: its answer is
    // the one the rescan must read when it commits the new library.
    seeded[`movie:${lateFilmId}`] = { kind: "movie", tmdbId: lateTmdbId, title: "Late Film", source: "auto" }
    // The shows are matched too, with the answers the provider gives shows: the "more like this"
    // row reads them, and the shelf never offers them.
    const tvSeeded: Record<string, { kind: string; tmdbId: string; title: string; source: string }> = {
      [`tv:${seriesId}`]: { kind: "tv", tmdbId: "7001", title: "Sample Show", source: "auto" },
      [`tv:${secondSeriesId}`]: { kind: "tv", tmdbId: "7002", title: "Second Show", source: "auto" },
    }
    // The full answer replaces the pre-start copy; the overlay keeps the pre-start score.
    await fs.writeFile(
      path.join(metaDir, "tv-7001.json"),
      JSON.stringify({ at: Date.now(), value: { name: "Sample Show", vote_average: 8.1, genres: [{ name: "Drama" }, { name: "Crime" }] } }),
    )
    await fs.writeFile(
      path.join(metaDir, "tv-7002.json"),
      JSON.stringify({ at: Date.now(), value: { name: "Second Show", vote_average: 7.4, genres: [{ name: "Drama" }, { name: "Mystery" }] } }),
    )
    await fs.writeFile(matchesFile, JSON.stringify({ ...seeded, ...tvSeeded }))

    const viewsAfter = await json(`/Users/${userId}/Views`)
    const librariesAfter = (viewsAfter.body as unknown as { Items: { Id: string; Name: string; CollectionType: string; ChildCount?: number }[] })
      .Items
    const collectionsId = librariesAfter.find((entry) => entry.CollectionType === "boxsets")?.Id || ""
    check("a library with collections offers one", Boolean(collectionsId), `${librariesAfter.length} libraries`)
    check("and it is named for what it holds", librariesAfter.find((entry) => entry.Id === collectionsId)?.Name === "Collections")

    const sagaList = async () => {
      const list = await json(`/Users/${userId}/Items?ParentId=${collectionsId}&Recursive=true&IncludeItemTypes=BoxSet`)
      return (list.body as unknown as { Items: { Id: string; Name: string; Type: string; ChildCount?: number }[] }).Items
    }
    const boxes = await sagaList()
    const saga = boxes.find((entry) => entry.Name === "Sample Saga")
    check("two films in one collection make one collection", boxes.length === 1 && Boolean(saga), `${boxes.length} collections`)
    check("a collection holding one film is not shown", !boxes.some((entry) => entry.Name === "Lone Collection"))
    check("and it counts only the films this library holds", saga?.ChildCount === 5, String(saga?.ChildCount))
    check("a collection says how many it holds on the library", librariesAfter.find((entry) => entry.Id === collectionsId)?.ChildCount === 1)

    const sagaId = saga?.Id || ""
    const opened = await json(`/Users/${userId}/Items/${sagaId}`)
    const openedBody = opened.body as unknown as { Id: string; Type: string; Name: string; MediaType?: string }
    check("a collection opens by its own id", opened.status === 200 && openedBody.Id === sagaId && openedBody.Type === "BoxSet")
    check("and it is not a film", openedBody.MediaType === undefined)
    check(
      "a collection with no record of its own is drawn without a synopsis",
      (openedBody as unknown as { Overview?: string }).Overview === undefined,
      String((openedBody as unknown as { Overview?: string }).Overview),
    )

    /* The collection's own record is a separate provider answer, written here as the server's own
       background fetch would write it. The matches are written again so the index is built from the
       answers on disk: that file's stamp is what tells the collections their answers changed. */
    await fs.writeFile(
      path.join(metaDir, "collection-777.json"),
      JSON.stringify({ at: Date.now(), value: { id: 777, name: "Sample Saga", overview: "Five films, told out of order." } }),
    )
    await fs.writeFile(matchesFile, JSON.stringify({ ...seeded, ...tvSeeded }))
    const reopened = await json(`/Users/${userId}/Items/${sagaId}`)
    check(
      "with one it is drawn with the provider's own prose",
      (reopened.body as unknown as { Overview?: string }).Overview === "Five films, told out of order.",
      String((reopened.body as unknown as { Overview?: string }).Overview),
    )
    const relisted = await sagaList()
    check(
      "and the list the client browses carries it too",
      (relisted.find((entry) => entry.Id === sagaId) as unknown as { Overview?: string } | undefined)?.Overview ===
        "Five films, told out of order.",
    )

    const members = await json(`/Users/${userId}/Items?ParentId=${sagaId}&SortBy=IndexNumber,SortName&SortOrder=Ascending&Fields=UserData`)
    const order = (members.body as unknown as { Items: { Name: string }[] }).Items.map((entry) => entry.Name.replace(/\s*\(\d{4}\)$/, ""))
    check(
      "the collection holds its films in release order, undated last, ties by name",
      JSON.stringify(order) ===
        JSON.stringify(["Early Saga Film", "Twin Saga Film", "Sample Film", "Second Saga Film", "Undated Saga Film"]),
      order.join(" | "),
    )

    const earlyFilm = films.find((film) => film.Name.trim() === "Early Saga Film") || films[0]
    const reverse = await json(`/Items/${earlyFilm.Id}/Collections`)
    const reverseItems = (reverse.body as unknown as { Items: { Id: string }[] }).Items
    check(
      "a film answers which collections hold it",
      reverse.status === 200 && reverseItems.length === 1 && reverseItems[0].Id === sagaId,
      `${reverse.status}`,
    )
    const loneFilm = films.find((film) => film.Name.trim() === "Lone Film") || films[0]
    const loneReverse = await json(`/Items/${loneFilm.Id}/Collections`)
    check(
      "a film alone in its collection answers none",
      loneReverse.status === 200 && (loneReverse.body as unknown as { Items: unknown[] }).Items.length === 0,
    )
    const unmatchedFilm = films.find((film) => film.Name.trim() === "Unmatched Film") || films[0]
    const unmatchedReverse = await json(`/Items/${unmatchedFilm.Id}/Collections`)
    check(
      "a film with no match answers an empty list rather than an error",
      unmatchedReverse.status === 200 && (unmatchedReverse.body as unknown as { Items: unknown[] }).Items.length === 0,
    )

    const movieRows = await json(`/Users/${userId}/Items?ParentId=${moviesId}&Recursive=true`)
    const movieEntries = (movieRows.body as unknown as { Items: { Id: string; Type: string }[] }).Items
    check("the Movies library still lists only its films", movieEntries.length === 7 && !movieEntries.some((entry) => entry.Type === "BoxSet"))
    const movieCount = await json(`/Users/${userId}/Items?Recursive=true&IncludeItemTypes=Movie`)
    check(
      "and asking for films answers films",
      (movieCount.body as unknown as { TotalRecordCount: number }).TotalRecordCount === 7,
    )

    /* ------------------------------------------------------------------ worth watching
       The shelf is drawn from the same cached answers the collections read - the score and the
       genres the provider gave - and from nothing else. What Home already has on screen is sent as
       ids, exactly as the screen sends them, and the films the viewer is part way through are
       removed by the server. Nothing here may write to the cache or reach a provider. */

    type ShelfItem = { Id: string; Name: string; Type: string; CommunityRating?: number; Genres?: string[] }
    type Shelf = { Items: ShelfItem[]; TotalRecordCount: number; Threshold?: number | null }
    const worthCall = async (query: string) =>
      (await json(`/Users/${userId}/Items/Worth?${query}`)).body as unknown as Shelf
    const shelfStamp = async () => {
      const dir = path.join(workspace, "cache", "meta")
      const names = (await fs.readdir(dir)).sort()
      const parts: string[] = []
      for (const name of names) {
        const stat = await fs.stat(path.join(dir, name))
        parts.push(`${name}:${stat.mtimeMs}:${stat.size}`)
      }
      return parts.join("|")
    }
    const cacheBefore = await shelfStamp()
    const shelf = await worthCall("Limit=20&Seed=check-day")
    check("a shelf of well-rated titles is offered", shelf.Items.length >= 5, `${shelf.Items.length} titles`)
    check(
      "every card carries the provider's score at 7.5 or better",
      shelf.Items.every((entry) => typeof entry.CommunityRating === "number" && entry.CommunityRating >= 7.5),
    )
    check("and the genre it was drawn for", shelf.Items.every((entry) => Array.isArray(entry.Genres) && entry.Genres.length > 0))
    check(
      "the shelf holds films and shows, never a collection",
      shelf.Items.every((entry) => entry.Type === "Movie" || entry.Type === "Series"),
    )
    check("only the 7.5 shelf is offered", shelf.Threshold === 7.5, String(shelf.Threshold))

    // A sort by a rating the file does not carry has to read the rating the app shows: the provider
    // fills it, and a sort on the file's own empty field left the whole library in one heap - a
    // library asked for by Rating came back in the order it arrived in, so the sort the viewer had
    // just chosen looked like it had not been applied at all.
    const ratedList = await json(
      `/Users/${userId}/Items?ParentId=${moviesId}&Recursive=true&IncludeItemTypes=Movie&SortBy=CommunityRating&SortOrder=Descending&Fields=CommunityRating`,
    )
    const rated = (ratedList.body as unknown as { Items: { Name: string; CommunityRating?: number }[] }).Items
    check(
      "a library asked for by rating is in the order of the ratings it shows",
      rated.length > 2 &&
        rated.every((entry, index) => index === 0 || (rated[index - 1].CommunityRating ?? 0) >= (entry.CommunityRating ?? 0)),
      rated.map((entry) => `${entry.Name}:${entry.CommunityRating ?? "-"}`).join(", "),
    )
    const sameDay = await worthCall("Limit=20&Seed=check-day")
    check(
      "the same seed draws the same shelf, in the same order",
      JSON.stringify(sameDay.Items.map((entry) => entry.Id)) === JSON.stringify(shelf.Items.map((entry) => entry.Id)),
    )
    const nextDay = await worthCall("Limit=20&Seed=next-day")
    check("another day draws a shelf of its own", nextDay.Items.length >= 5 && JSON.stringify(nextDay.Seed) === '"next-day"')

    const shownOnScreen = shelf.Items[0].Id
    const withoutOne = await worthCall(`Limit=20&Seed=check-day&ExcludeIds=${shownOnScreen}`)
    check(
      "a film already on screen is not offered twice",
      withoutOne.Items.length === shelf.Items.length - 1 && !withoutOne.Items.some((entry) => entry.Id === shownOnScreen),
      `${withoutOne.Items.length} left`,
    )
    const starved = await worthCall(
      `Limit=20&Seed=check-day&ExcludeIds=${shelf.Items
        .slice(0, 3)
        .map((entry) => entry.Id)
        .join(",")}`,
    )
    check("a shelf that cannot reach five cards is not drawn at all", starved.Items.length === 0, `${starved.Items.length}`)

    const inProgressFilm = films.find((film) => film.Name.trim() === "Twin Saga Film") || films[0]
    await call("/Sessions/Playing", {
      method: "POST",
      body: JSON.stringify({ ItemId: inProgressFilm.Id, PositionTicks: 10_000_000 }),
    })
    const duringPlayback = await worthCall("Limit=20&Seed=check-day")
    check(
      "a film part way through belongs to Continue watching, not the shelf",
      !duringPlayback.Items.some((entry) => entry.Id === inProgressFilm.Id),
    )
    await call(`/Users/${userId}/PlayedItems/${inProgressFilm.Id}`, { method: "DELETE" })

    const ordinary = (await json(`/Users/${userId}/Items?ParentId=${moviesId}&Recursive=true&IncludeItemTypes=Movie&Limit=50`))
      .body as unknown as { Items: ShelfItem[]; TotalRecordCount: number }
    check(
      "an ordinary film list gains no score and no genre",
      ordinary.Items.every((entry) => entry.CommunityRating === undefined && (entry.Genres || []).length === 0),
    )
    check("and the Movies library still holds its seven films", ordinary.TotalRecordCount === 7, String(ordinary.TotalRecordCount))
    check("drawing a shelf wrote nothing to the metadata cache", (await shelfStamp()) === cacheBefore)

    /* ------------------------------------------------------------------ more like this
       The row is drawn from the same cached answers as the shelf, by genre: a film is answered
       with the films it shares genres with, nearest first, and never with the alphabetical head
       of the library. Nothing here may write to the cache or reach a provider. */

    type SimilarItem = { Id: string; Name: string; Type: string; CommunityRating?: number; Genres?: string[] }
    type SimilarList = { Items: SimilarItem[]; TotalRecordCount: number }
    const similarCall = async (id: string, query = "") =>
      (await json(`/Items/${id}/Similar${query ? `?${query}` : ""}`)).body as unknown as SimilarList

    const twin = films.find((film) => film.Name.trim() === "Twin Saga Film") || { Id: "", Name: "" }
    const sampleSimilar = await similarCall(filmId, "Limit=16")
    const sampleRow = sampleSimilar.Items
    check("a film is answered with the films it shares genres with", sampleRow.length > 0, `${sampleRow.length} films`)
    check("and never with itself", !sampleRow.some((entry) => entry.Id === filmId))
    check(
      "and never with the alphabetically first film in the library",
      !sampleRow.some((entry) => entry.Id === earlyFilm.Id),
      sampleRow.map((entry) => entry.Name).join(" | "),
    )
    check("the nearest is the other Action/Thriller film", sampleRow[0]?.Id === twin.Id, sampleRow[0]?.Name)
    check("only films are offered to a film", sampleRow.every((entry) => entry.Type === "Movie"))
    check(
      "and only films sharing a genre the cache gave it",
      sampleRow.every((entry) => ["Twin Saga Film", "Lone Film", "Second Saga Film"].includes(entry.Name.trim())),
      sampleRow.map((entry) => entry.Name).join(" | "),
    )
    check(
      "the count is what was selected, not the library",
      sampleSimilar.TotalRecordCount === sampleRow.length && sampleRow.length < 7,
      String(sampleSimilar.TotalRecordCount),
    )
    check(
      "the row carries no score or genre of its own",
      sampleRow.every((entry) => entry.CommunityRating === undefined && (entry.Genres || []).length === 0),
    )
    const limitedSimilar = await similarCall(filmId, "Limit=2")
    check(
      "a limit is honoured, and the count follows it",
      limitedSimilar.Items.length === 2 && limitedSimilar.TotalRecordCount === 2,
      String(limitedSimilar.Items.length),
    )
    const repeatedSimilar = await similarCall(filmId, "Limit=16")
    check(
      "asking twice draws the same list in the same order",
      JSON.stringify(repeatedSimilar.Items.map((entry) => entry.Id)) === JSON.stringify(sampleRow.map((entry) => entry.Id)),
    )

    const showSimilar = await similarCall(seriesId, "Limit=16")
    check(
      "a show is answered with a show",
      showSimilar.Items.length === 1 && showSimilar.Items.every((entry) => entry.Type === "Series"),
      showSimilar.Items.map((entry) => entry.Name).join(" | "),
    )
    check("and with the one that shares its genres", showSimilar.Items[0]?.Id === secondSeriesId, showSimilar.Items[0]?.Name)
    const secondShowSimilar = await similarCall(secondSeriesId, "Limit=16")
    check("the show is offered back, and never a film", secondShowSimilar.Items.length === 1 && secondShowSimilar.Items[0]?.Id === seriesId)

    const unmatchedSimilar = await json(`/Items/${unmatchedFilm.Id}/Similar`)
    check(
      "a film with no cached answer has no row",
      unmatchedSimilar.status === 200 && (unmatchedSimilar.body as unknown as SimilarList).Items.length === 0,
      String(unmatchedSimilar.status),
    )
    const collectionSimilar = await similarCall(sagaId, "Limit=16")
    check("a collection is not answered with recommendations", collectionSimilar.Items.length === 0 && collectionSimilar.TotalRecordCount === 0)
    const unknownSimilar = await json(`/Items/does-not-exist/Similar`)
    check("an unknown id is still a 404", unknownSimilar.status === 404, String(unknownSimilar.status))
    check("drawing the row wrote nothing to the metadata cache", (await shelfStamp()) === cacheBefore)

    // A match is what puts a film in the row: take it away and the row loses the film; put the same
    // answer back and it returns, without a restart.
    const withoutLone = Object.fromEntries(
      Object.entries({ ...seeded, ...tvSeeded }).filter(([key]) => key !== `movie:${loneFilm.Id}`),
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    await fs.writeFile(matchesFile, JSON.stringify(withoutLone))
    const afterLone = await similarCall(filmId, "Limit=16")
    check(
      "a match taken away takes its film out of the row",
      !afterLone.Items.some((entry) => entry.Id === loneFilm.Id),
      afterLone.Items.map((entry) => entry.Name).join(" | "),
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    await fs.writeFile(matchesFile, JSON.stringify({ ...seeded, ...tvSeeded }))
    const backLone = await similarCall(filmId, "Limit=16")
    check("and the same answer puts it back", backLone.Items.some((entry) => entry.Id === loneFilm.Id))

    check(
      "the collection id is not a film's, nor a library's",
      sagaId !== "" && ![moviesId, showsId, ...films.map((film) => film.Id)].includes(sagaId),
    )

    const searched = await json(`/Users/${userId}/Items?SearchTerm=Saga`)
    check("a search of everything finds the collection", (searched.body as unknown as { Items: { Id: string }[] }).Items.some((entry) => entry.Id === sagaId))

    await call(`/Users/${userId}/FavoriteItems/${sagaId}`, { method: "POST" })
    const favorites = await json(`/Users/${userId}/Items?Filters=IsFavorite&IncludeItemTypes=Movie,Series,Episode,BoxSet`)
    check(
      "a collection can be favourited and found among favourites",
      (favorites.body as unknown as { Items: { Id: string }[] }).Items.some((entry) => entry.Id === sagaId),
    )
    await call(`/Users/${userId}/FavoriteItems/${sagaId}`, { method: "DELETE" })
    const unfavorited = await json(`/Users/${userId}/Items?Filters=IsFavorite&IncludeItemTypes=Movie,Series,Episode,BoxSet`)
    check("and taken out of them again", !(unfavorited.body as unknown as { Items: { Id: string }[] }).Items.some((entry) => entry.Id === sagaId))

    // People are not items, so there is no favourite flag to read for one. The shelf offers its
    // People category only to a server that answers for people, and an empty success is not that
    // answer: a viewer's app would read it as "this server knows about people, you have none" and
    // offer a category that can never fill. The refusal is the contract.
    const people = await call(`/Persons?userId=${userId}&isFavorite=true`)
    check("the server does not pretend to answer for favourited people", people.status === 404)

    // The matches are what membership is read from: taking four of the five away leaves one film,
    // which is not a collection, and putting them back restores it under the same id.
    const keepOnly = Object.fromEntries(Object.entries(seeded).filter(([key]) => key.endsWith(earlyFilm.Id)))
    await new Promise((resolve) => setTimeout(resolve, 20))
    await fs.writeFile(matchesFile, JSON.stringify(keepOnly))
    const afterRemoval = await sagaList()
    check("a match taken away takes its film out of the collection", afterRemoval.length === 0, `${afterRemoval.length} collections`)
    await new Promise((resolve) => setTimeout(resolve, 20))
    await fs.writeFile(matchesFile, JSON.stringify({ ...seeded, ...tvSeeded }))
    const restored = await sagaList()
    check(
      "and the same answers put it back under the same id",
      restored.length === 1 && restored[0].Id === sagaId && restored[0].ChildCount === 5,
    )

    const seasonList = await json(`/Shows/${seriesId}/Seasons?userId=${userId}`)
    const seasons = (seasonList.body as unknown as { Items: { Id: string; Name: string }[] }).Items
    check("the season folder became a season", seasons.length === 1 && seasons[0].Name === "Season 1")

    const seriesPoster = await call(`/Items/${seriesId}/Images/Primary?maxWidth=300`)
    const seriesPosterBytes = await seriesPoster.arrayBuffer()
    check(
      "a series with no file of its own gets art from its episode",
      seriesPoster.status === 200 && seriesPosterBytes.byteLength > 1000,
      `${seriesPoster.status} ${seriesPosterBytes.byteLength} bytes`,
    )

    const episodeList = await json(`/Shows/${seriesId}/Episodes?userId=${userId}`)
    const episodes = (episodeList.body as unknown as { Items: { Id: string; Name: string; SeriesName?: string }[] }).Items
    check("the episode is listed under its series", episodes.length === 1 && episodes[0].SeriesName === "Sample Show")

    // The segment answer the player reads: a file naming an Intro chapter offers exactly that, in
    // ticks, and a film with no chapter of its own offers nothing rather than a made-up button.
    const segmentList = await json(`/MediaSegments/${episodes[0]?.Id || ""}`)
    const segments = (segmentList.body as unknown as { Items: { Type: string; StartTicks: number; EndTicks: number }[] }).Items || []
    check("a named chapter becomes an intro segment", segments.some((segment) => segment.Type === "Intro"), JSON.stringify(segments))
    check(
      "the segment carries the chapter's own start and end",
      segments[0]?.StartTicks === Math.round(0.2 * TICKS) && segments[0]?.EndTicks === Math.round(3.5 * TICKS),
    )
    const filmSegments = (await json(`/MediaSegments/${filmId}`)).body as unknown as { Items: unknown[] }
    check("a file with no chapters and no match offers no segments", (filmSegments.Items || []).length === 0)

    // A favorite is a mark on the one item that was pressed, never on the folder around it: a show
    // can be hearted with none of its episodes hearted, and an episode can be hearted on its own
    // under a show nobody hearted. The shelf is what the app reads, so the shelf is what is asked.
    const favoriteItems = async () =>
      (await json(`/Users/${userId}/Items?Filters=IsFavorite&IncludeItemTypes=Movie,Series,Episode,BoxSet`)).body as unknown as {
        Items: { Id: string }[]
      }
    const soloEpisodeId = episodes[0]?.Id || ""
    await call(`/Users/${userId}/FavoriteItems/${seriesId}`, { method: "POST" })
    const showHearted = await favoriteItems()
    check("a show can be favorited", showHearted.Items.some((entry) => entry.Id === seriesId))
    check(
      "and none of its episodes are favorited with it",
      soloEpisodeId !== "" && !showHearted.Items.some((entry) => entry.Id === soloEpisodeId),
      showHearted.Items.map((entry) => entry.Id).join(" | "),
    )
    await call(`/Users/${userId}/FavoriteItems/${seriesId}`, { method: "DELETE" })
    const showCleared = await favoriteItems()
    check("unfavoriting the show takes it off the shelf", !showCleared.Items.some((entry) => entry.Id === seriesId))
    await call(`/Users/${userId}/FavoriteItems/${soloEpisodeId}`, { method: "POST" })
    const oneEpisode = await favoriteItems()
    check(
      "one episode is favorited on its own, under a show nobody hearted",
      oneEpisode.Items.length === 1 && oneEpisode.Items[0].Id === soloEpisodeId,
      oneEpisode.Items.map((entry) => entry.Id).join(" | "),
    )
    const showRecord = await json(`/Users/${userId}/Items/${seriesId}?Fields=UserData`)
    check(
      "and hearting the episode leaves the show as it was",
      (showRecord.body as unknown as { UserData?: { IsFavorite?: boolean } }).UserData?.IsFavorite !== true,
    )
    await call(`/Users/${userId}/FavoriteItems/${soloEpisodeId}`, { method: "DELETE" })
    check("unfavoriting the episode leaves the shelf empty again", (await favoriteItems()).Items.length === 0)

    const image = await call(`/Items/${filmId}/Images/Primary?maxWidth=200&quality=90`)
    const imageBytes = await image.arrayBuffer()
    check(
      "the poster beside the film is served",
      image.status === 200 && image.headers.get("content-type") === "image/jpeg" && imageBytes.byteLength > 1000,
      `${imageBytes.byteLength} bytes`,
    )

    // A card asks for the picture at the width it draws it. The scan found this poster at 320 wide
    // and a card on a television is 168: the answer is a 200-wide picture, not the whole file - a
    // shelf of a hundred of them is small enough to arrive quickly and to keep.
    const sizedRes = await call(`/Items/${filmId}/Images/Primary?maxWidth=200&quality=90`)
    const sizedPath = path.join(workspace, "sized.jpg")
    await fs.writeFile(sizedPath, Buffer.from(await sizedRes.arrayBuffer()))
    const sized = imageSize(sizedPath)
    check("a poster is served at the width the card asks for", sized?.width === 200, JSON.stringify(sized))
    // A shelf is drawn from the browser's own cache on the next visit: the answer is cacheable and
    // carries the tag the browser asks about with it - and the ask that carries it back is a 304.
    const cache = sizedRes.headers.get("cache-control") || ""
    const etag = sizedRes.headers.get("etag") || ""
    check("and the browser is told it may keep it", /max-age=\d+/.test(cache) && etag !== "", `${cache} ${etag}`)
    const asked = await call(`/Items/${filmId}/Images/Primary?maxWidth=200&quality=90`, {
      headers: { "If-None-Match": etag },
    })
    check("and an ask that already has it is answered without the picture", asked.status === 304, String(asked.status))

    // The picture is never blown up to the ask: the poster beside this film is 320 wide, and a
    // card asking for 400 is answered with the 320 it has rather than an enlarged copy.
    const upAsk = await call(`/Items/${filmId}/Images/Primary?maxWidth=400`)
    const upPath = path.join(workspace, "upsized.jpg")
    await fs.writeFile(upPath, Buffer.from(await upAsk.arrayBuffer()))
    check("and a picture smaller than the ask is not blown up to it", imageSize(upPath)?.width === 320, JSON.stringify(imageSize(upPath)))

    // A nonsense width cannot leave a thumbnail-sized file behind: the same floor the frame path
    // uses applies to a poster that was found on disk.
    const tinyRes = await call(`/Items/${filmId}/Images/Primary?maxWidth=1`)
    const tinyPath = path.join(workspace, "tiny.jpg")
    await fs.writeFile(tinyPath, Buffer.from(await tinyRes.arrayBuffer()))
    check("a nonsense width is floored at a readable thumbnail", imageSize(tinyPath)?.width === 160, JSON.stringify(imageSize(tinyPath)))

    const backdrop = await call(`/Items/${filmId}/Images/Backdrop?maxWidth=640`)
    const backdropBytes = await backdrop.arrayBuffer()
    check(
      "artwork is generated from the film when there is none beside it",
      backdrop.status === 200 && backdropBytes.byteLength > 1000,
      `${backdrop.status} ${backdrop.headers.get("content-type")} ${backdropBytes.byteLength} bytes`,
    )

    // The scan found a poster beside the film, and a tag names that file; neither knows the file can
    // go afterwards. With the poster deleted, the frame stands in for it rather than a 404.
    await fs.rm(path.join(filmDir, "poster.jpg"), { force: true })
    const posterGone = await call(`/Items/${filmId}/Images/Primary?maxWidth=200&quality=90`)
    const posterGoneBytes = await posterGone.arrayBuffer()
    check(
      "a poster deleted after the scan falls back to a frame instead of a 404",
      posterGone.status === 200 && posterGoneBytes.byteLength > 1000,
      `${posterGone.status} ${posterGoneBytes.byteLength} bytes`,
    )

    // A film whose file is gone has nothing left to draw. The server stops advertising artwork for
    // it, so the app draws its placeholder instead of asking for the same 404 on every visit.
    const goneFilm = films.find((film) => film.Name.trim() === "Unmatched Film")
    await fs.rm(path.join(libraryDir, "Unmatched Film (2018)", "Unmatched Film (2018).mkv"), { force: true })
    const goneImage = await call(`/Items/${goneFilm?.Id}/Images/Primary?maxWidth=200`)
    check("a film whose file is gone has no artwork to serve", goneImage.status === 404, String(goneImage.status))
    const goneRecord = await json(`/Items/${goneFilm?.Id}`)
    const goneBody = goneRecord.body as unknown as { ImageTags?: Record<string, string>; BackdropImageTags?: string[] }
    check(
      "and it stops advertising artwork it cannot serve",
      !goneBody.ImageTags?.Primary && (goneBody.BackdropImageTags || []).length === 0,
      `${JSON.stringify(goneBody.ImageTags)} ${JSON.stringify(goneBody.BackdropImageTags)}`,
    )
    // The film is put back for the rescan at the end, which counts what is on disk.
    await fs.copyFile(sample, path.join(libraryDir, "Unmatched Film (2018)", "Unmatched Film (2018).mkv"))

    const ranged = await call(`/Videos/${filmId}/stream?Static=true&MediaSourceId=${filmId}`, {
      headers: { Range: "bytes=0-99" },
    })
    const rangedBytes = await ranged.arrayBuffer()
    check("the original file streams with range support", ranged.status === 206 && rangedBytes.byteLength === 100)

    const playback = await json(`/Items/${filmId}/PlaybackInfo?userId=${userId}`, {
      method: "POST",
      body: JSON.stringify({
        UserId: userId,
        StartTimeTicks: 0,
        MaxStreamingBitrate: 2_000_000,
        EnableDirectPlay: true,
        EnableTranscoding: true,
      }),
    })
    const sources = (playback.body as unknown as { MediaSources: { TranscodingUrl?: string; MediaStreams: { Index: number; Type: string }[] }[] })
      .MediaSources
    const transcodingUrl = sources?.[0]?.TranscodingUrl || ""
    check("playback answers with an HLS url", transcodingUrl.includes("/master.m3u8"), transcodingUrl.slice(0, 60))
    check("the selected transcode ceiling reaches the HLS request", new URL(transcodingUrl, base).searchParams.get("MaxBitrate") === "2000000")
    check("the film's streams are described", (sources?.[0]?.MediaStreams || []).some((stream) => stream.Type === "Video"))

    const playlistResponse = await call(transcodingUrl)
    const playlist = await playlistResponse.text()
    check("the playlist is HLS", playlistResponse.status === 200 && playlist.includes("#EXTM3U"))
    check("segments are addressed relative to the playlist", /hls\/[0-9a-f]{32}\/seg00000\.ts/.test(playlist))
    check("ffmpeg produced real segments", playlist.includes("#EXTINF"))

    const segmentLine = playlist.split("\n").find((line) => line.trim() && !line.startsWith("#")) || ""
    const segmentUrl = new URL(segmentLine, `${base}${transcodingUrl}`)
    const segment = await call(segmentUrl.pathname + segmentUrl.search)
    const segmentBytes = await segment.arrayBuffer()
    check(
      "a transcoded segment is served",
      segment.status === 200 && segment.headers.get("content-type") === "video/mp2t" && segmentBytes.byteLength > 1000,
      `${segmentBytes.byteLength} bytes`,
    )

    // A device that advertises HEVC gets a fragmented MP4 stream, and its init and media segments
    // are served from the same cache folder as the H.264 transport stream.
    const hevcPlayback = await json(`/Items/${filmId}/PlaybackInfo?userId=${userId}`, {
      method: "POST",
      body: JSON.stringify({
        UserId: userId,
        StartTimeTicks: 0,
        MaxStreamingBitrate: 2_000_000,
        EnableDirectPlay: true,
        EnableTranscoding: true,
        SupportsHevc: true,
      }),
    })
    const hevcUrl = (hevcPlayback.body as unknown as { MediaSources: { TranscodingUrl?: string }[] }).MediaSources?.[0]?.TranscodingUrl || ""
    check("an HEVC-capable client is sent an HEVC transcode URL", new URL(hevcUrl, base).searchParams.get("VideoCodec") === "hevc", hevcUrl.slice(0, 80))
    check("and asked for fragmented MP4 segments", new URL(hevcUrl, base).searchParams.get("SegmentContainer") === "mp4")

    const hevcPlaylistResponse = await call(hevcUrl)
    const hevcPlaylist = await hevcPlaylistResponse.text()
    check(
      "the HEVC playlist is fragmented MP4 with an init segment",
      hevcPlaylistResponse.status === 200 && hevcPlaylist.includes("#EXT-X-MAP:") && /hls\/[0-9a-f]{32}\/init\.mp4/.test(hevcPlaylist),
      hevcPlaylist.slice(0, 200),
    )
    check("ffmpeg produced HEVC media segments", /hls\/[0-9a-f]{32}\/seg00000\.m4s/.test(hevcPlaylist), hevcPlaylist.slice(0, 240))
    const mapLine = hevcPlaylist.split("\n").find((line) => line.startsWith("#EXT-X-MAP:")) || ""
    const initUrl = /URI="([^"]+)"/.exec(mapLine)?.[1] || ""
    const init = await call(new URL(initUrl, `${base}${hevcUrl}`).pathname)
    const initBytes = await init.arrayBuffer()
    check(
      "the fMP4 init segment is served as MP4",
      init.status === 200 && init.headers.get("content-type") === "video/mp4" && initBytes.byteLength > 100,
      `${init.status} ${initBytes.byteLength} bytes`,
    )
    const hevcSegmentLine = hevcPlaylist.split("\n").find((line) => line.trim() && !line.startsWith("#")) || ""
    const hevcSegment = await call(new URL(hevcSegmentLine, `${base}${hevcUrl}`).pathname)
    const hevcSegmentBytes = await hevcSegment.arrayBuffer()
    check(
      "an fMP4 media segment is served",
      hevcSegment.status === 200 && hevcSegment.headers.get("content-type") === "video/iso.segment" && hevcSegmentBytes.byteLength > 1000,
      `${hevcSegment.headers.get("content-type")} ${hevcSegmentBytes.byteLength} bytes`,
    )

    const detail = await json(`/Users/${userId}/Items/${filmId}?Fields=MediaSources`)
    const detailSources = (detail.body as unknown as { MediaSources: { Id: string; MediaStreams: { Index: number; Type: string }[] }[] })
      .MediaSources
    const subtitleStream = detailSources[0]?.MediaStreams.find((stream) => stream.Type === "Subtitle")
    check("the embedded subtitle is described to the client", Boolean(subtitleStream))
    if (subtitleStream) {
      const vtt = await call(`/Videos/${filmId}/${detailSources[0].Id}/Subtitles/${subtitleStream.Index}/Stream.vtt`)
      const text = await vtt.text()
      check("subtitles convert to WebVTT", vtt.status === 200 && text.includes("WEBVTT"), text.slice(0, 20))
    }

    const progress = await json("/Sessions/Playing", {
      method: "POST",
      body: JSON.stringify({ UserId: userId, ItemId: filmId, PositionTicks: Math.round(6 * TICKS * 0.3) }),
    })
    check("a progress report is accepted", progress.status === 204)

    const resume = await json(`/Users/${userId}/Items/Resume?Limit=18&MediaTypes=Video`)
    const resumable = (resume.body as unknown as { Items: { Id: string; UserData?: { PlaybackPositionTicks?: number } }[] }).Items
    check(
      "the film now continues where it stopped",
      resumable.some((entry) => entry.Id === filmId && (entry.UserData?.PlaybackPositionTicks || 0) > 0),
    )

    // A list asked for in the order things were played is read from the same reports the player
    // sends - so the show played second answers before the film played first, and the film played
    // again takes its place back. A name sort could not do either: the film sorts first by name.
    const episodeId = episodes[0]?.Id || ""
    const playedOrder = async () => {
      const list = await json(
        `/Users/${userId}/Items?Recursive=true&IncludeItemTypes=Movie,Episode&SortBy=DatePlayed&SortOrder=Descending&Fields=UserData`,
      )
      return (list.body as unknown as { Items: { Id: string }[] }).Items.map((entry) => entry.Id)
    }
    await json("/Sessions/Playing", {
      method: "POST",
      body: JSON.stringify({ UserId: userId, ItemId: episodeId, PositionTicks: Math.round(6 * TICKS * 0.1) }),
    })
    check("a list sorted by when it was played leads with the episode just played", (await playedOrder())[0] === episodeId)
    await new Promise((resolve) => setTimeout(resolve, 30))
    await json("/Sessions/Playing", {
      method: "POST",
      body: JSON.stringify({ UserId: userId, ItemId: filmId, PositionTicks: Math.round(6 * TICKS * 0.3) }),
    })
    check("and the film played after it takes the place back", (await playedOrder())[0] === filmId)

    const played = await call(`/Users/${userId}/PlayedItems/${filmId}`, { method: "POST" })
    const afterPlayed = await json(`/Users/${userId}/Items/${filmId}`)
    check("marking played is remembered", played.status === 204 && Boolean((afterPlayed.body as unknown as { UserData: { Played?: boolean } }).UserData?.Played))

    const search = await json(`/Users/${userId}/Items?SearchTerm=sample&IncludeItemTypes=Movie`)
    check("search finds the film", (search.body as unknown as { Items: unknown[] }).Items.length === 1)

    const preflight = await fetch(`${base}/Users/Me`, { method: "OPTIONS" })
    check(
      "the television app is allowed to call it cross-origin",
      preflight.status === 204 && preflight.headers.get("access-control-allow-origin") === "*",
    )

    // A rescan commits a new library, which is what the collections are read from. The film added
    // just before it is the signal that the new library has arrived: it is in no collection, so
    // the collections must be the same ones afterwards, under the same id. It is also the film the
    // provider already answered for, so the rescan is where its score has to reach the library.
    await fs.mkdir(lateFolder, { recursive: true })
    await fs.copyFile(sample, lateFile)
    const refresh = await call("/Library/Refresh", { method: "POST" })
    check("the library can be rescanned without a restart", refresh.status === 204)
    let rescanned = false
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const list = await json(`/Users/${userId}/Items?ParentId=${moviesId}&Recursive=true&IncludeItemTypes=Movie&Limit=100`)
      if ((list.body as unknown as { TotalRecordCount: number }).TotalRecordCount === 8) {
        rescanned = true
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    check("the rescan finished, and the film added before it is in the library", rescanned)
    const afterRescan = await sagaList()
    check(
      "and the collections are the same ones, under the same id",
      afterRescan.length === 1 && afterRescan[0].Id === sagaId && afterRescan[0].ChildCount === 5,
      `${afterRescan.length} collections`,
    )

    // The rescan rebuilt the provider overlay for the new library. The film it added was not in the
    // old library, and the overlay already held a fact for a show, so the old pass would have
    // stopped early and left the film with nothing until a restart. The rating sort is what makes
    // that visible, and running it both ways shows the film is placed by the score rather than by
    // when it arrived.
    const lateByRating = async (order: "Ascending" | "Descending") => {
      const list = await json(
        `/Users/${userId}/Items?ParentId=${moviesId}&Recursive=true&IncludeItemTypes=Movie&SortBy=CommunityRating&SortOrder=${order}&Fields=CommunityRating`,
      )
      return (list.body as unknown as { Items: { Id: string; Name: string; CommunityRating?: number }[] }).Items
    }
    const lateRated = await lateByRating("Descending")
    const lateRatedFilm = lateRated.find((entry) => entry.Name.trim() === "Late Film")
    const ratedDetail = (list: { Name: string; CommunityRating?: number }[]) =>
      list.map((entry) => `${entry.Name}:${entry.CommunityRating ?? "-"}`).join(", ")
    check(
      "the fixture names the new film by the id the scan gives it",
      lateRatedFilm?.Id === lateFilmId,
      `${lateFilmId} vs ${lateRatedFilm?.Id || "missing"}`,
    )
    check(
      "a film added by the second scan carries the provider answer already on disk",
      lateRatedFilm?.CommunityRating === lateRating,
      `${lateRatedFilm?.Name || "missing"}:${lateRatedFilm?.CommunityRating ?? "-"} (${ratedDetail(lateRated)})`,
    )
    check(
      "and a rating sort puts it by that score, above every unrated film",
      Boolean(lateRatedFilm) &&
        lateRated[0]?.Id === lateRatedFilm?.Id &&
        lateRated.every((entry, index) => index === 0 || (lateRated[index - 1].CommunityRating ?? 0) >= (entry.CommunityRating ?? 0)),
      ratedDetail(lateRated),
    )
    const lateUp = await lateByRating("Ascending")
    check(
      "and turning the sort around puts it at the other end",
      Boolean(lateRatedFilm) &&
        lateUp[lateUp.length - 1]?.Id === lateRatedFilm?.Id &&
        lateUp.every((entry, index) => index === 0 || (lateUp[index - 1].CommunityRating ?? 0) <= (entry.CommunityRating ?? 0)),
      ratedDetail(lateUp),
    )
    // The show has a lower score of its own before the rescan, so a mixed sort has two rated titles
    // to compare rather than only rated and unrated ones. The film must come first.
    const ratedTogether = await json(
      `/Users/${userId}/Items?Recursive=true&IncludeItemTypes=Movie,Series&SortBy=CommunityRating&SortOrder=Descending&Fields=CommunityRating`,
    )
    const together = (ratedTogether.body as unknown as { Items: { Id: string; Name: string; CommunityRating?: number }[] }).Items
    check(
      "and it sorts above the rated show, not only above unrated films",
      together[0]?.Id === lateRatedFilm?.Id &&
        together[1]?.Id === seriesId &&
        together[1]?.CommunityRating === showFactRating,
      ratedDetail(together),
    )

    // Last, because setting a match through the API replaces the fixture's matches file with the
    // client's own copy, which the collection checks have finished reading by now. The route is
    // how a viewer's choice reaches a running client; the same call is what makes TheIntroDB
    // reachable for the show.
    const setMatch = await json(`/miru/meta/${seriesId}/match`, {
      method: "POST",
      body: JSON.stringify({ tmdbId: "7001", kind: "tv", title: "Sample Show" }),
    })
    check("a show can be matched to a provider id", setMatch.status === 200)
    const filled = (await json(`/MediaSegments/${episodes[0]?.Id || ""}`)).body as unknown as {
      Items: { Type: string; StartTicks: number; EndTicks: number }[]
    }
    check(
      "the database fills the credits the file does not name",
      filled.Items.some((segment) => segment.Type === "Outro" && segment.StartTicks === 5_000_000 && segment.EndTicks === 39_000_000),
      JSON.stringify(filled.Items),
    )
    const asksBefore = introHits.length
    await json(`/MediaSegments/${episodes[0]?.Id || ""}`)
    check("and the answer is kept, not asked for again", introHits.length === asksBefore, `${introHits.length} asks`)

    check(
      "the first scan finished without an error",
      !logged.some((line) => /scan failed/i.test(line)),
      logged.filter((line) => /scan failed/i.test(line)).join(" | "),
    )

    /* ------------------------------------------------------------------ wordmarks
       A title's wordmark is downloaded by the metadata job and read when the server starts, so one
       is planted in the artwork store and the server started again. A light picture is answered as
       the file itself - starting an encoder to reproduce a small picture at its own size costs
       seconds and buys nothing - and a heavy one is drawn down to the box the app shows it in. The
       cache a wordmark is answered with is the one a browser may keep, and the list the app reads
       names the logo so a page draws it instead of the title. */
    const lateList = await json(`/Users/${userId}/Items?ParentId=${moviesId}&Recursive=true&IncludeItemTypes=Movie&Limit=100`)
    const lateId = (lateList.body as unknown as { Items: { Id: string; Name: string }[] }).Items.find(
      (entry) => entry.Name === "Late Film",
    )?.Id
    const wideId = (lateList.body as unknown as { Items: { Id: string }[] }).Items.find(
      (entry) => entry.Id !== filmId && entry.Id !== lateId,
    )?.Id
    const artFolder = path.join(workspace, "cache", "meta", "art")
    await fs.mkdir(artFolder, { recursive: true })
    const lightLogo = path.join(artFolder, `${filmId}-logo.png`)
    const heavyLogo = path.join(artFolder, `${lateId}-logo.png`)
    // Light, but seven times the width of the box it is drawn in: small bytes are not the whole
    // question, and this one must be drawn down rather than decoded whole on a television.
    const wideLogo = path.join(artFolder, `${wideId}-logo.png`)
    ffmpegRun(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=320x120", "-frames:v", "1", "-y", lightLogo])
    ffmpegRun(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=blue:s=1400x200", "-frames:v", "1", "-y", wideLogo])
    ffmpegRun([
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "nullsrc=s=1400x520,geq=random(1)*255:random(2)*255:random(3)*255",
      "-frames:v",
      "1",
      "-y",
      heavyLogo,
    ])
    const stamped = new Date().toISOString()
    await fs.writeFile(
      path.join(workspace, "cache", "meta", "artwork.json"),
      JSON.stringify({
        [filmId]: { logo: { path: "/light.png", file: lightLogo, tag: "light", at: stamped } },
        [lateId]: { logo: { path: "/heavy.png", file: heavyLogo, tag: "heavy", at: stamped } },
        [wideId]: { logo: { path: "/wide.png", file: wideLogo, tag: "wide", at: stamped } },
      }),
    )
    await running.close()
    running = await createMediaServer({
      roots: [libraryDir],
      cacheDir: path.join(workspace, "cache"),
      port: 0,
      userName: "Tester",
      serverName: "Check Server",
      ffmpeg,
      log: keepLog,
    })
    base = `http://127.0.0.1:${running.port}`
    const signedInAgain = await json("/Users/AuthenticateByName", {
      method: "POST",
      body: JSON.stringify({ Username: "Tester", Pw: "" }),
    })
    token = (signedInAgain.body as unknown as { AccessToken: string }).AccessToken
    const named = await json(`/Users/${userId}/Items?ParentId=${moviesId}&Recursive=true&IncludeItemTypes=Movie&Limit=100`)
    const filmWithLogo = (named.body as unknown as { Items: { Id: string; ImageTags?: { Logo?: string } }[] }).Items.find(
      (entry) => entry.Id === filmId,
    )
    check("a list names a title's wordmark, so a page draws it instead of the name", filmWithLogo?.ImageTags?.Logo === "light")
    const light = await call(`/Items/${filmId}/Images/Logo?maxWidth=800&tag=light`)
    const lightBytes = Buffer.from(await light.arrayBuffer())
    const lightSize = await fs.stat(lightLogo).then((info) => info.size, () => 0)
    check(
      "a light wordmark is answered as the file itself, not drawn again",
      light.status === 200 && lightBytes.length === lightSize && lightSize > 0,
      `${lightBytes.length} of ${lightSize} bytes`,
    )
    check(
      "and with a cache a browser may keep, because the url carries the picture's tag",
      (light.headers.get("cache-control") || "").includes("immutable"),
      light.headers.get("cache-control") || "",
    )
    const wide = await call(`/Items/${wideId}/Images/Logo?maxWidth=800&tag=wide`)
    check(
      "a light wordmark wider than the box is drawn down, not sent whole",
      wide.status === 200 && wide.headers.get("content-type") === "image/webp",
      `${wide.status}, ${wide.headers.get("content-type")}`,
    )
    const heavy = await call(`/Items/${lateId}/Images/Logo?maxWidth=800&tag=heavy`)
    const heavyBytes = Buffer.from(await heavy.arrayBuffer())
    const heavySize = await fs.stat(heavyLogo).then((info) => info.size, () => 0)
    check(
      "a heavy wordmark is drawn down to the box it is shown in",
      heavy.status === 200 &&
        heavy.headers.get("content-type") === "image/webp" &&
        heavyBytes.length > 1000 &&
        heavyBytes.length * 4 < heavySize,
      `${heavyBytes.length} of ${heavySize} bytes, ${heavy.headers.get("content-type")}`,
    )
    check(
      "a drawn wordmark is kept for good too, because its url names the picture",
      (heavy.headers.get("cache-control") || "").includes("immutable"),
      heavy.headers.get("cache-control") || "",
    )
    const onceMore = await call(`/Items/${lateId}/Images/Logo?maxWidth=800&tag=heavy`)
    check(
      "and the copy it drew is what the next ask is answered from",
      onceMore.status === 200 && Buffer.from(await onceMore.arrayBuffer()).length === heavyBytes.length,
    )
    // A picture that has gone is withdrawn rather than advertised: the app draws the name, and the
    // next fill downloads the wordmark again.
    await fs.rm(heavyLogo, { force: true })
    const withdrawn = await call(`/Items/${lateId}/Images/Logo?maxWidth=800&tag=heavy`)
    check("a wordmark whose file has gone is withdrawn, not broken", withdrawn.status === 404, `${withdrawn.status}`)
    const afterWithdraw = await json(`/Users/${userId}/Items?ParentId=${moviesId}&Recursive=true&IncludeItemTypes=Movie&Limit=100`)
    const lateFilm = (afterWithdraw.body as unknown as { Items: { Id: string; ImageTags?: { Logo?: string } }[] }).Items.find(
      (entry) => entry.Id === lateId,
    )
    check("and the list stops naming it, so the title's name is drawn", !lateFilm?.ImageTags?.Logo)
  } finally {
    await running.close().catch(() => {})
    await new Promise<void>((resolve) => introStub.close(() => resolve()))
    delete process.env.MIRU_INTRODB_URL
    await fs.rm(workspace, { recursive: true, force: true })
  }

  console.log(failures === 0 ? "\nEverything passed." : `\n${failures} failed.`)
  process.exit(failures === 0 ? 0 : 1)
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
