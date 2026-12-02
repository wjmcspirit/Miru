import { promises as fs } from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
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

async function main() {
  await fs.rm(workspace, { recursive: true, force: true })
  const libraryDir = path.join(workspace, "library")
  const filmDir = path.join(libraryDir, "Sample Film (2020)")
  const showDir = path.join(libraryDir, "Sample Show", "Season 01")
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
  await fs.copyFile(sample, path.join(showDir, "Sample Show S01E01.mkv"))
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

  // A key in the environment would let the server ask a real provider about the collections these
  // checks build: nothing here talks to the network, so the key is taken out of the picture first.
  delete process.env.MIRU_TMDB_KEY
  delete process.env.TMDB_API_KEY

  const started = await createMediaServer({
    roots: [libraryDir],
    cacheDir: path.join(workspace, "cache"),
    port: 0,
    userName: "Tester",
    serverName: "Check Server",
    ffmpeg,
    log: (message) => console.log(`     ${message}`),
  })
  const base = `http://127.0.0.1:${started.port}`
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

    const metaDir = path.join(workspace, "cache", "meta")
    await fs.mkdir(metaDir, { recursive: true })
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
    // The shows are matched too, with the answers the provider gives shows: the "more like this"
    // row reads them, and the shelf never offers them.
    const tvSeeded: Record<string, { kind: string; tmdbId: string; title: string; source: string }> = {
      [`tv:${seriesId}`]: { kind: "tv", tmdbId: "7001", title: "Sample Show", source: "auto" },
      [`tv:${secondSeriesId}`]: { kind: "tv", tmdbId: "7002", title: "Second Show", source: "auto" },
    }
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

    const backdrop = await call(`/Items/${filmId}/Images/Backdrop?maxWidth=640`)
    const backdropBytes = await backdrop.arrayBuffer()
    check(
      "artwork is generated from the film when there is none beside it",
      backdrop.status === 200 && backdropBytes.byteLength > 1000,
      `${backdrop.status} ${backdrop.headers.get("content-type")} ${backdropBytes.byteLength} bytes`,
    )

    const ranged = await call(`/Videos/${filmId}/stream?Static=true&MediaSourceId=${filmId}`, {
      headers: { Range: "bytes=0-99" },
    })
    const rangedBytes = await ranged.arrayBuffer()
    check("the original file streams with range support", ranged.status === 206 && rangedBytes.byteLength === 100)

    const playback = await json(`/Items/${filmId}/PlaybackInfo?userId=${userId}`, {
      method: "POST",
      body: JSON.stringify({ UserId: userId, StartTimeTicks: 0, EnableDirectPlay: true, EnableTranscoding: true }),
    })
    const sources = (playback.body as unknown as { MediaSources: { TranscodingUrl?: string; MediaStreams: { Index: number; Type: string }[] }[] })
      .MediaSources
    const transcodingUrl = sources?.[0]?.TranscodingUrl || ""
    check("playback answers with an HLS url", transcodingUrl.includes("/master.m3u8"), transcodingUrl.slice(0, 60))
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
    // the collections must be the same ones afterwards, under the same id.
    const lateFolder = path.join(libraryDir, "Late Film (2024)")
    await fs.mkdir(lateFolder, { recursive: true })
    await fs.copyFile(sample, path.join(lateFolder, "Late Film (2024).mkv"))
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
  } finally {
    await started.close()
    await fs.rm(workspace, { recursive: true, force: true })
  }

  console.log(failures === 0 ? "\nEverything passed." : `\n${failures} failed.`)
  process.exit(failures === 0 ? 0 : 1)
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
