import { viewsForNavigation } from "./homeLayout"
import { isLiveTvChannel } from "./liveTv"
import type { AuthResult, Favorites, Item, ItemList, LiveStreamResponse, MediaSegment, MediaSource, PlaybackInfo, PublicInfo, PublicUser } from "./types"
import { jellyfinFetchUrl, mediaUrl, playbackUrl } from "./media"
import type { MetaCandidate, MetaKind, MetaResult, MetaTrailer } from "./meta"
import type { PersonLibraryEntry, PersonProfile } from "./people"
import type { ManageArtwork, ManageEditView, ManageFilter, ManageJob, ManageOverview, ManagePage } from "./manage"
import { getDeviceId, getToken, getUserId, loadPrefs } from "./storage"
import { hevcSupported, isRemoteServer, usesHevcForTranscode } from "./transcode"
import { APP_VERSION } from "./version"

export class ApiError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = "ApiError"
    this.status = status
  }
}

let onUnauthorized: (failedToken: string) => void = () => {}

/**
 * What to do about a rejected request. It is told which token the request carried, because a
 * 401 is only ever evidence about that one.
 */
export function setUnauthorizedHandler(handler: (failedToken: string) => void) {
  onUnauthorized = handler
}

export function authHeader(token = getToken()) {
  const value = token.replaceAll('"', "")
  const parts = [
    'Client="TUVO"',
    'Device="TUVO"',
    `DeviceId="${getDeviceId()}"`,
    `Version="${APP_VERSION}"`,
  ]
  if (value) parts.push(`Token="${value}"`)
  return `MediaBrowser ${parts.join(", ")}`
}

async function readError(response: Response) {
  const text = await response.text()
  if (!text) return `Request failed (${response.status})`
  try {
    const body = JSON.parse(text) as { Message?: string; message?: string }
    return body.Message || body.message || text
  } catch {
    return text
  }
}

async function request<T>(path: string, init?: RequestInit, quiet = false, token = getToken()): Promise<T> {
  const headers = new Headers(init?.headers)
  const authorization = authHeader(token)
  headers.set("Authorization", authorization)
  headers.set("X-Emby-Authorization", authorization)
  headers.set("Accept", "application/json")
  if (init?.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json")

  let response: Response
  try {
    response = await fetch(jellyfinFetchUrl(path), {
      ...init,
      headers,
      cache: "no-store",
      signal: init?.signal ?? AbortSignal.timeout(20000),
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error("The server took too long to answer.")
    }
    throw error instanceof Error ? error : new Error("Could not reach the server.")
  }

  if (!response.ok) {
    const message = await readError(response)
    const sentToken = token
    if (!quiet && response.status === 401 && sentToken && !path.includes("/AuthenticateByName") && !path.includes("/QuickConnect/")) {
      onUnauthorized(sentToken)
    }
    throw new ApiError(message || `Request failed (${response.status})`, response.status)
  }

  const text = await response.text()
  if (!text) return undefined as T
  if ((response.headers.get("content-type") || "").includes("json") || text.startsWith("{") || text.startsWith("[")) {
    return JSON.parse(text) as T
  }
  return undefined as T
}

interface CachedRead {
  at: number
  data: unknown
}

// Short-lived stale-while-revalidate cache for Jellyfin reads. Returning to a
// page renders instantly from cache and refreshes in the background; every
// mutation clears it so watched status and resume positions stay fresh.
const readCache = new Map<string, CachedRead>()
const READ_FRESH_MS = 30_000
const READ_MAX_ENTRIES = 300
let readGeneration = 0

/** Drop every cached read (called after mutations and auth changes). */
export function invalidateReads() {
  readGeneration += 1
  readCache.clear()
}

function cacheableRead(path: string, init?: RequestInit) {
  const method = (init?.method || "GET").toUpperCase()
  if (method !== "GET" || init?.body || init?.signal) return false
  // Auth and server discovery must always hit the network.
  if (path.includes("/AuthenticateByName") || path.includes("/QuickConnect/") || path.startsWith("/System/Info/Public")) return false
  return Boolean(getToken())
}

export async function jf<T>(path: string, init?: RequestInit): Promise<T> {
  const cacheable = cacheableRead(path, init)
  let stale: CachedRead | undefined
  if (cacheable) {
    const hit = readCache.get(path)
    if (hit) {
      const age = Date.now() - hit.at
      if (age <= READ_FRESH_MS) return hit.data as T
      // The old background refresh only updated this map, leaving mounted pages stale.
      // Revalidate expired library responses before returning them to the screen.
      stale = hit
    }
  }
  const generation = readGeneration
  let data: T
  try {
    data = await request<T>(path, init)
  } catch (error) {
    // Keep already loaded shelves usable while the server is offline; the next visit retries.
    if (stale) return stale.data as T
    throw error
  }
  if (cacheable) {
    // Skip caching if a mutation happened while this read was in flight.
    if (generation === readGeneration) {
      readCache.set(path, { at: Date.now(), data })
      if (readCache.size > READ_MAX_ENTRIES) {
        const oldest = readCache.keys().next().value
        if (oldest) readCache.delete(oldest)
      }
    }
  } else if ((init?.method || "GET").toUpperCase() !== "GET") {
    // Mutations invalidate all reads so stale watched/resume data never lingers.
    invalidateReads()
  }
  return data
}

const ITEM_FIELDS = [
  "Overview",
  "People",
  "Genres",
  // A genre is only explorable if it carries the id the library filters by, and Jellyfin sends
  // those separately from the names. Without this a title's genres are labels and nothing more.
  "GenreItems",
  "Studios",
  "MediaStreams",
  "MediaSources",
  "Chapters",
  "ProductionYear",
  "PremiereDate",
  "EndDate",
  "CommunityRating",
  "CriticRating",
  "OfficialRating",
  "Taglines",
  "RemoteTrailers",
  "SpecialEpisodeNumbers",
  "ItemCounts",
  "PrimaryImageAspectRatio",
  "UserData",
  "ImageTags",
  "ParentId",
  "Trickplay",
  // The artwork a season or an episode borrows from the title above it. A season has no
  // backdrop of its own on most servers, and its own page paints the series' one: without
  // these the stage would have nothing to show behind a season.
  "ParentBackdropItemId",
  "ParentBackdropImageTags",
  "ParentThumbItemId",
  "ParentThumbImageTag",
  "SeriesPrimaryImageTag",
  // A season names itself and says which series it belongs to; both are read on its page.
  "SeriesName",
  "IndexNumber",
].join(",")

const CARD_FIELDS = "PrimaryImageAspectRatio,PremiereDate,ProductionYear,Overview,ParentId,UserData,ImageTags,RunTimeTicks,RemoteTrailers,CriticRating,CommunityRating,UserRating,ServerAverageRating,ServerRatingCount"
const CARD_IMAGES = "Primary,Backdrop,Thumb,Logo"

/**
 * The genre or studio a library has been narrowed to, as Jellyfin's own query parameters.
 *
 * One place for both, because every query a discovery page makes has to be narrowed the same way
 * the grid is: the ids are the server's own - taken from the title the viewer pressed - and an id
 * that is not there is simply not asked for, rather than guessed at.
 */
export interface LibraryFilter {
  genreId?: string
  studioId?: string
}

function narrowedBy(params: URLSearchParams, filter?: LibraryFilter) {
  if (filter?.genreId) params.set("GenreIds", filter.genreId)
  if (filter?.studioId) params.set("StudioIds", filter.studioId)
  return params
}

/** Public server info. Pass a signal to bound the check (used for reachability probes). */
export function publicInfo(signal?: AbortSignal) {
  return jf<PublicInfo>("/System/Info/Public", signal ? { signal } : undefined)
}

export function publicUsers() {
  return jf<PublicUser[]>("/Users/Public")
}

/** What the server says about one token. */
export type TokenState = "valid" | "rejected" | "unknown"

/**
 * What the server says about one named token, for the one place that signs a viewer out.
 *
 * The token is named rather than read from the store, because a sign-out check is only ever
 * evidence about the token the rejected request was sent with: by the time the answer arrives
 * the viewer may have signed in again, and that newer token must not be judged for it. An
 * answer that never arrives proves nothing either, so it is `unknown` rather than a rejection.
 * The request is quiet, so asking does not arm the sign-out handler again.
 */
let ownerAnswer: Promise<boolean> | null = null
/** Whether the signed-in profile is the server's owner. Asked once and kept. */
export function isOwner() {
  ownerAnswer ??= request<PublicUser>("/Users/Me", undefined, true)
    .then((user) => user.IsOwner !== false)
    .catch(() => {
      ownerAnswer = null
      return false
    })
  return ownerAnswer
}

export async function verifyToken(token: string): Promise<TokenState> {
  try {
    await request<PublicUser>("/Users/Me", undefined, true, token)
    return "valid"
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return "rejected"
    return "unknown"
  }
}

export function authenticate(username: string, password: string) {
  return jf<AuthResult>("/Users/AuthenticateByName", {
    method: "POST",
    body: JSON.stringify({ Username: username, Pw: password, Password: password }),
  })
}

export function quickConnectStart() {
  return jf<{ Secret: string; Code: string }>("/QuickConnect/Initiate", { method: "POST" })
}

export function quickConnectFinish(secret: string) {
  return jf<AuthResult>(`/QuickConnect/Connect?secret=${encodeURIComponent(secret)}`)
}

export function views(userId: string) {
  return jf<ItemList>(`/Users/${userId}/Views?includeExternalContent=true`).then((result) => ({
    ...result,
    Items: viewsForNavigation(result.Items || []),
  }))
}

export function resume(userId: string) {
  const fields = `${CARD_FIELDS},SeriesId,SeriesName,SeriesPrimaryImageTag,ParentIndexNumber,IndexNumber`
  return jf<ItemList>(
    `/Users/${userId}/Items/Resume?Limit=18&MediaTypes=Video&Fields=${fields}&EnableImageTypes=${CARD_IMAGES}&ImageTypeLimit=1`,
  )
}

/**
 * Several titles by the ids that name them, with the image tags a card needs.
 *
 * Continue watching draws an episode but paints the series it belongs to. The resume response
 * names the series and the backdrop, not the series' title card or wordmark, so the parent
 * records are read in one request rather than one per card.
 */
export function itemsByIds(userId: string, ids: string[]) {
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length === 0) return Promise.resolve<ItemList>({ Items: [] })
  const params = new URLSearchParams({
    Ids: unique.join(","),
    Fields: "ImageTags,BackdropImageTags,PrimaryImageAspectRatio",
    EnableImageTypes: "Primary,Backdrop,Thumb,Logo",
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

/**
 * The completed episodes that prove a series has a predecessor for Up Next.
 *
 * Continue watching needs one fact per series - when its latest finished episode was played - and
 * nothing that is drawn. The request is therefore wide (a library can have many shows) and thin:
 * no images, no overview, no media streams. The date the episode joined the library is the fallback
 * when the server has no `LastPlayedDate`.
 */
export function playedEpisodeActivity(userId: string) {
  const params = new URLSearchParams({
    Recursive: "true",
    IncludeItemTypes: "Episode",
    Filters: "IsPlayed",
    SortBy: "DatePlayed",
    SortOrder: "Descending",
    Limit: "1000",
    Fields: "SeriesId,DateCreated,DateLastMediaAdded,UserData",
    EnableImages: "false",
  })
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

export function nextUp(userId: string, seriesId?: string, limit = 18) {
  const params = new URLSearchParams({
    userId,
    Limit: String(limit),
    Fields: `${CARD_FIELDS},SeriesId,SeriesName,SeriesPrimaryImageTag,SeasonId,ParentIndexNumber,IndexNumber`,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  if (seriesId) params.set("seriesId", seriesId)
  return jf<ItemList>(`/Shows/NextUp?${params}`)
}

export function upcomingPremieres(userId: string, options?: { startOffset?: number; days?: number; limit?: number }) {
  const start = new Date()
  start.setDate(start.getDate() + (options?.startOffset ?? 0))
  const end = new Date()
  end.setDate(end.getDate() + (options?.days ?? 21))
  const params = new URLSearchParams({
    Recursive: "true",
    IncludeItemTypes: "Episode",
    SortBy: "PremiereDate,SeriesName,ParentIndexNumber,IndexNumber",
    SortOrder: "Ascending",
    MinPremiereDate: dayStamp(start),
    MaxPremiereDate: dayStamp(end),
    Limit: String(options?.limit ?? 80),
    Fields: `${CARD_FIELDS},PremiereDate,SeriesName,SeriesId,ParentIndexNumber,IndexNumber`,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

export function onNow(userId: string) {
  const params = new URLSearchParams({
    userId,
    IsAiring: "true",
    Limit: "200",
    SortBy: "StartDate",
    Fields: `${CARD_FIELDS},ChannelName,ChannelId,StartDate,EndDate`,
  })
  return jf<ItemList>(`/LiveTv/Programs?${params}`).catch(() => ({ Items: [] as Item[] }))
}

/** Programs overlapping a time window, for the Live TV guide grid. */
export async function guidePrograms(userId: string, start: Date, end: Date, channelIds: string[] = []) {
  const load = (ids: string[]) => {
    const params = new URLSearchParams({
      userId,
      SortBy: "StartDate",
      EnableTotalRecordCount: "false",
      Limit: "500",
      Fields: `${CARD_FIELDS},ChannelId,ChannelName,StartDate,EndDate,Overview`,
    })
    // Overlap with [start, end]: End >= start and Start <= end. MinStartDate alone would drop
    // programs that began before the window but are still airing.
    params.set("MinEndDate", start.toISOString())
    params.set("MaxStartDate", end.toISOString())
    if (ids.length > 0) params.set("channelIds", ids.join(","))
    return jf<ItemList>(`/LiveTv/Programs?${params}`)
  }
  try {
    const primary = await load(channelIds)
    if ((primary.Items?.length || 0) > 0 || channelIds.length === 0) return primary
    return await load([])
  } catch {
    return { Items: [] as Item[] }
  }
}

/**
 * The hours the tuner's guide holds. Tuvo Server answers with the first start and last end it
 * read from Tunarr, which is a rolling window rather than a schedule of past days - the guide
 * uses it to keep its own controls inside the listings that exist.
 */
export async function guideRange() {
  return jf<{ Start?: string; End?: string }>("/LiveTv/Guide").catch(() => ({ Start: "", End: "" }))
}

export function recordings(userId: string) {
  const params = new URLSearchParams({
    userId,
    Limit: "24",
    Fields: CARD_FIELDS,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/LiveTv/Recordings?${params}`).catch(() => ({ Items: [] as Item[] }))
}

function dayStamp(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${date.getFullYear()}-${month}-${day}`
}

/**
 * The series a library has added episodes to lately, for a show library's own hero.
 *
 * Narrowed like the grid, so a library opened on a genre shows a series of that genre. `limit` is
 * how many the caller wants the server to offer: Home asks for its own row plus the shows it is
 * about to exclude, so the row still fills after the filtering; everything else takes the 24.
 */
export function seriesByRecentEpisodes(userId: string, parentId: string, filter?: LibraryFilter, limit = 24) {
  const params = narrowedBy(
    new URLSearchParams({
      ParentId: parentId,
      Recursive: "true",
      IncludeItemTypes: "Series",
      SortBy: "DateLastContentAdded",
      SortOrder: "Descending",
      Limit: String(limit),
      Fields: `${CARD_FIELDS},DateLastMediaAdded`,
      EnableImageTypes: CARD_IMAGES,
      ImageTypeLimit: "1",
    }),
    filter,
  )
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

export function recentEpisodes(
  userId: string,
  parentId: string,
  start: number,
  limit: number,
  options?: {
    filters?: string
    genreId?: string
    studioId?: string
    order?: string
    minDateCreated?: Date
    includeAllImages?: boolean
  },
) {
  const params = new URLSearchParams({
    ParentId: parentId,
    Recursive: "true",
    IncludeItemTypes: "Episode",
    SortBy: "DateCreated",
    SortOrder: options?.order === "Ascending" ? "Ascending" : "Descending",
    StartIndex: String(start),
    Limit: String(limit),
    Fields: `${CARD_FIELDS},DateCreated,BackdropImageTags,ParentBackdropItemId,ParentBackdropImageTags,ParentThumbItemId,ParentThumbImageTag,SeriesId,SeriesName,ParentIndexNumber,IndexNumber,SeriesPrimaryImageTag`,
    EnableImageTypes: options?.includeAllImages ? CARD_IMAGES : "Primary",
    ImageTypeLimit: "1",
  })
  if (options?.filters) params.set("Filters", options.filters)
  if (options?.genreId) params.set("GenreIds", options.genreId)
  if (options?.studioId) params.set("StudioIds", options.studioId)
  if (options?.minDateCreated) params.set("MinDateCreated", options.minDateCreated.toISOString())
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

export async function seriesByIds(userId: string, ids: string[], nameStartsWith?: string) {
  if (ids.length === 0) return { Items: [] as Item[] }
  const lists = await Promise.all(
    Array.from({ length: Math.ceil(ids.length / 60) }, (_, index) => {
      const chunk = ids.slice(index * 60, index * 60 + 60)
      const params = new URLSearchParams({
        Ids: chunk.join(","),
        IncludeItemTypes: "Series",
        Recursive: "true",
        Fields: `${CARD_FIELDS},Genres`,
        EnableImageTypes: CARD_IMAGES,
        ImageTypeLimit: "1",
        Limit: String(chunk.length),
      })
      if (nameStartsWith) params.set("NameStartsWith", nameStartsWith)
      return jf<ItemList>(`/Users/${userId}/Items?${params}`)
    }),
  )
  return { Items: lists.flatMap((list) => list.Items || []) }
}

export function newestEpisode(userId: string, seriesId: string) {
  const params = new URLSearchParams({
    ParentId: seriesId,
    Recursive: "true",
    IncludeItemTypes: "Episode",
    SortBy: "DateCreated",
    SortOrder: "Descending",
    Limit: "1",
    Fields: `${CARD_FIELDS},DateCreated,SeriesId,SeriesName,ParentIndexNumber,IndexNumber,PremiereDate,OfficialRating,CommunityRating,Genres`,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

export function latest(userId: string, parentId: string, limit = 16) {
  const params = new URLSearchParams({
    ParentId: parentId,
    Limit: String(limit),
    Fields: `${CARD_FIELDS},DateCreated,DateLastMediaAdded,Genres,OfficialRating,CommunityRating,Status,PremiereDate,BackdropImageTags,ParentBackdropItemId,ParentBackdropImageTags,SeriesId,SeriesName,SeriesPrimaryImageTag,ParentIndexNumber,IndexNumber`,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  return jf<Item[]>(`/Users/${userId}/Items/Latest?${params}`)
}

/**
 * The newest films and series in the library, for Home's featured carousel.
 *
 * Films and series only - episodes are never featured, and a season is not a title a viewer picks
 * from the top of the screen - sorted by when the server added them, newest first. The order is the
 * server's `DateCreated`, which is what "recently added" means in Jellyfin, so opening Home twice
 * shows the same five titles in the same order until something is added.
 */
export function recentTitles(userId: string, limit = 12) {
  const params = new URLSearchParams({
    Recursive: "true",
    IncludeItemTypes: "Movie,Series",
    ExcludeItemTypes: "BoxSet",
    CollapseBoxSetItems: "false",
    SortBy: "DateCreated",
    SortOrder: "Descending",
    Limit: String(limit),
    Fields: `${CARD_FIELDS},DateCreated,Genres,OfficialRating,CommunityRating,Status,PremiereDate,ChildCount,BackdropImageTags,ParentBackdropItemId,ParentBackdropImageTags`,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

/**
 * The worth watching shelf: the well-rated films and shows the library holds that the screen is not
 * already showing.
 *
 * The server chooses and orders it from the score and genres it already cached for each matched
 * title, using only titles scored 7.5 or better. The scores are the provider's own - nothing is
 * fetched and nothing is guessed. `exclude` is everything already on screen: the hero's deck and the
 * rows above the shelf, by id, so no title is offered twice. `seed` pins one Home load's selection,
 * so the cards turn over when the screen is reopened but stay still while it is being read.
 */
export function worthWatching(userId: string, options: { limit?: number; exclude?: string[]; seed?: string; all?: boolean } = {}) {
  const params = new URLSearchParams({
    Limit: String(options.limit ?? 20),
    Fields: `${CARD_FIELDS},Genres,CommunityRating`,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  if (options.exclude?.length) params.set("ExcludeIds", options.exclude.join(","))
  if (options.seed) params.set("Seed", options.seed)
  if (options.all) params.set("All", "1")
  return jf<ItemList & { Threshold?: number | null }>(`/Users/${userId}/Items/Worth?${params}`)
}

export function libraryItems(
  userId: string,
  parentId: string,
  options: { types?: string; sort: string; order: string; start: number; limit: number; filters?: string; genreId?: string; studioId?: string; nameStartsWith?: string },
) {
  const params = new URLSearchParams({
    ParentId: parentId,
    Recursive: "true",
    SortBy: options.sort,
    SortOrder: options.order,
    StartIndex: String(options.start),
    Limit: String(options.limit),
    Fields: CARD_FIELDS,
    ImageTypeLimit: "1",
    EnableImageTypes: CARD_IMAGES,
  })
  if (options.types) params.set("IncludeItemTypes", options.types)
  if (options.types === "Movie") {
    params.set("ExcludeItemTypes", "BoxSet")
    params.set("CollapseBoxSetItems", "false")
    params.set("Fields", `${CARD_FIELDS},Genres`)
  }
  if (options.types === "BoxSet") {
    params.set("Fields", `${CARD_FIELDS},BackdropImageTags`)
    params.set("ImageTypeLimit", "8")
  }
  if (options.filters) params.set("Filters", options.filters)
  narrowedBy(params, options)
  if (options.nameStartsWith) params.set("NameStartsWith", options.nameStartsWith)
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

/**
 * A random handful of the films in a library, for a library page's own hero.
 *
 * The same narrowing as the grid: a page opened on a genre shows a film of that genre at the top
 * of it, not one from somewhere else in the library.
 */
export function randomLibraryMovies(userId: string, parentId: string, limit = 40, filter?: LibraryFilter) {
  const params = narrowedBy(
    new URLSearchParams({
      ParentId: parentId,
      Recursive: "true",
      IncludeItemTypes: "Movie",
      ExcludeItemTypes: "BoxSet",
      CollapseBoxSetItems: "false",
      SortBy: "Random",
      Limit: String(limit),
      Fields: `${CARD_FIELDS},Genres,OfficialRating,CommunityRating,BackdropImageTags`,
      EnableImageTypes: CARD_IMAGES,
      ImageTypeLimit: "1",
    }),
    filter,
  )
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

/**
 * A random handful of the collections in a library, for a Collections page's own hero.
 *
 * A collection's hero is not the grid's first card. The grid is sorted the way the viewer asked -
 * alphabetically, by date added, by whatever - so a hero taken from that list would feature the
 * first collection of the sort every time, and would change when the viewer changed the sort. The
 * server is asked for a random sample of the library's collections instead, from the library at
 * large rather than from the page of results the grid happens to hold, and the page shuffles what
 * comes back. The same narrowing as the grid, so a page opened on a genre still features a
 * collection of that genre.
 */
export function randomLibraryCollections(userId: string, parentId: string, limit = 30, filter?: LibraryFilter) {
  const params = narrowedBy(
    new URLSearchParams({
      ParentId: parentId,
      Recursive: "true",
      IncludeItemTypes: "BoxSet",
      SortBy: "Random",
      Limit: String(limit),
      Fields: `${CARD_FIELDS},Genres,OfficialRating,CommunityRating,BackdropImageTags`,
      EnableImageTypes: CARD_IMAGES,
      ImageTypeLimit: "1",
    }),
    filter,
  )
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

export function childBackdrops(userId: string, parentId: string) {
  const params = new URLSearchParams({
    ParentId: parentId,
    Limit: "6",
    SortBy: "Random",
    Fields: `${CARD_FIELDS},BackdropImageTags`,
    EnableImageTypes: "Backdrop",
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

export function genres(userId: string, parentId: string) {
  const params = new URLSearchParams({
    userId,
    parentId,
    SortBy: "SortName",
    SortOrder: "Ascending",
    Recursive: "true",
  })
  return jf<ItemList>(`/Genres?${params}`)
}

export interface SubtitleSearch {
  configured: boolean
  results: { fileId: number; name: string; language: string; release: string; downloads: number; hearingImpaired: boolean; exactMatch?: boolean; aiTranslated?: boolean }[]
  alreadyHas?: boolean
}

/** Subtitles OpenSubtitles offers for one title, searched by this server. */
export function searchSubtitles(itemId: string, language: string) {
  return request<SubtitleSearch>(`/tuvo/subtitles/${encodeURIComponent(itemId)}?language=${encodeURIComponent(language)}`)
}

/** Saves one found subtitle beside the title's video file. */
export function saveSubtitle(itemId: string, fileId: number, language: string) {
  return request<{ ok: boolean; file: string }>(`/tuvo/subtitles/${encodeURIComponent(itemId)}`, {
    method: "POST",
    body: JSON.stringify({ fileId, language }),
  })
}

/** One random title of a genre in a library, for the picture on that genre's tile. */
export function genreSample(userId: string, parentId: string, genreId: string, types: string) {
  const params = new URLSearchParams({
    ParentId: parentId,
    Recursive: "true",
    IncludeItemTypes: types,
    GenreIds: genreId,
    SortBy: "Random",
    Limit: "1",
    Fields: `${CARD_FIELDS},BackdropImageTags`,
    EnableImageTypes: "Backdrop",
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

export function item(userId: string, itemId: string) {
  return jf<Item>(`/Users/${userId}/Items/${itemId}?Fields=${ITEM_FIELDS}`)
}

/**
 * Jellyfin answers this with a bare array (the Kotlin SDK types it List<BaseItemDto>), but the
 * endpoint has been wrapped in a paged result by some servers and proxies. Reading it as an
 * array only is what used to throw "items is not iterable" and take the whole title page - and
 * with it the app - down, so both shapes are accepted here.
 */
export async function specialFeatures(userId: string, itemId: string) {
  const list = await jf<Item[] | ItemList>(`/Users/${userId}/Items/${itemId}/SpecialFeatures?Fields=${CARD_FIELDS}`)
  return Array.isArray(list) ? list : list?.Items || []
}

export function seasons(userId: string, seriesId: string) {
  const params = new URLSearchParams({
    userId,
    Fields: "Overview,ItemCounts,UserData,ImageTags,IndexNumber,SeriesPrimaryImageTag,BackdropImageTags,ParentThumbItemId,ParentThumbImageTag",
    EnableImageTypes: "Primary,Thumb,Backdrop",
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Shows/${seriesId}/Seasons?${params}`)
}

/**
 * One season's episodes, in Jellyfin's own order.
 *
 * The streams come with them, so the banner above the row can say what an episode is without a
 * second request per episode: the resolution, the video and audio codecs, and whether there are
 * subtitles are what the viewer checks before pressing Play, and a season's worth of streams is
 * one modest answer rather than one per card.
 */
export function episodes(userId: string, seriesId: string, seasonId?: string) {
  const params = new URLSearchParams({
    userId,
    Fields: "Overview,UserData,ImageTags,RunTimeTicks,ParentIndexNumber,SeriesName,PremiereDate,SeasonId,ParentId,MediaStreams",
  })
  if (seasonId) params.set("seasonId", seasonId)
  return jf<ItemList>(`/Shows/${seriesId}/Episodes?${params}`)
}

/**
 * A series' episodes in the order the server plays them, in the few fields autoplay needs.
 *
 * Autoplay asks one question - which entry follows the one playing - and the answer is the
 * server's own order. Asking the season browser's `episodes` call instead would fetch overviews,
 * images and media streams for a whole series every time an episode opens; this keeps the read to
 * the ids and the run's season and episode numbers. A failed read is the caller's to absorb: the
 * player stays on the title it finished.
 */
export function seriesRun(userId: string, seriesId: string) {
  const params = new URLSearchParams({
    userId,
    Fields: "SeasonId,ParentIndexNumber,IndexNumber",
    EnableImages: "false",
  })
  return jf<ItemList>(`/Shows/${seriesId}/Episodes?${params}`)
}

/**
 * The watched state of every episode of a series, in one request.
 *
 * A series page draws a card per season and each card carries that season's watched count, so
 * the series is read once and grouped in the page (`seasonProgressBySeason`) rather than asking
 * the server again for every season - and never while the remote moves. Only the fields the
 * count needs are asked for, and images are left out: nothing from this response is drawn, so
 * nothing in it has to be fetched. A failure is the caller's to absorb: a series page without
 * this simply shows no progress rather than a number it cannot stand behind.
 */
export function episodeProgress(userId: string, seriesId: string) {
  const params = new URLSearchParams({
    userId,
    Fields: "UserData,SeasonId,ParentIndexNumber",
    EnableImages: "false",
  })
  return jf<ItemList>(`/Shows/${seriesId}/Episodes?${params}`)
}

export function similar(userId: string, itemId: string) {
  const params = new URLSearchParams({
    userId,
    Limit: "16",
    Fields: CARD_FIELDS,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Items/${itemId}/Similar?${params}`)
}

/**
 * A title's external metadata, as the server knows it.
 *
 * It is a second, separate read rather than part of the item: the page opens from what the library
 * has on disk, and this fills in afterwards (or not at all), so a slow provider never holds up the
 * screen the viewer asked for. A server with no key answers with `configured: false`, which the
 * page shows as a note rather than an error.
 */
export function metadata(itemId: string) {
  return request<MetaResult>(`/tuvo/meta/${itemId}`)
}

/** Playable YouTube trailers for one title, resolved by the server's configured metadata provider. */
export function metadataTrailers(itemId: string) {
  return request<MetaTrailer[]>(`/tuvo/meta/${itemId}/trailers`)
}

/** Titles the provider knows, for correcting a match by hand. */
export function metadataSearch(query: string, kind: MetaKind) {
  const params = new URLSearchParams({ q: query, kind })
  return request<{ configured: boolean; results: MetaCandidate[]; message?: string }>(`/tuvo/meta/search?${params}`)
}

/** Remember the viewer's choice, so a re-scan never replaces it. */
export function metadataMatch(itemId: string, candidate: MetaCandidate) {
  return request<MetaResult>(`/tuvo/meta/${itemId}/match`, {
    method: "POST",
    body: JSON.stringify({
      tmdbId: candidate.tmdbId,
      kind: candidate.kind,
      title: candidate.title,
      year: candidate.year,
    }),
  })
}

/** Forget the match entirely, leaving the title as the library alone describes it. */
export function metadataUnmatch(itemId: string) {
  return request<MetaResult>(`/tuvo/meta/${itemId}/unmatch`, { method: "POST" })
}

/**
 * The metadata manager. Everything under `/tuvo/manage` is one library-wide view, one page of
 * titles, or one title's own correction, and none of it touches media files or watch history.
 */
export function manageOverview() {
  return request<ManageOverview>("/tuvo/manage")
}

export function manageItems(query: { filter?: ManageFilter; q?: string; skip?: number; limit?: number }) {
  const params = new URLSearchParams()
  if (query.filter) params.set("filter", query.filter)
  if (query.q) params.set("q", query.q)
  if (query.skip) params.set("skip", String(query.skip))
  if (query.limit) params.set("limit", String(query.limit))
  return request<ManagePage>(`/tuvo/manage/items?${params}`)
}

export function manageArtwork(itemId: string) {
  return request<ManageArtwork>(`/tuvo/manage/item/${itemId}/images`)
}

export function manageSetArtwork(itemId: string, kind: "poster" | "backdrop", path: string | null) {
  return request<ManageArtwork>(`/tuvo/manage/item/${itemId}/artwork`, {
    method: "POST",
    body: JSON.stringify({ kind, path }),
  })
}

export function manageEdit(itemId: string) {
  return request<ManageEditView>(`/tuvo/manage/item/${itemId}/edit`)
}

export function manageSaveEdit(itemId: string, fields: Record<string, unknown>) {
  return request<ManageEditView>(`/tuvo/manage/item/${itemId}/edit`, {
    method: "POST",
    body: JSON.stringify({ fields }),
  })
}

export function manageResetEdit(itemId: string, field?: string) {
  return request<ManageEditView>(`/tuvo/manage/item/${itemId}/reset`, {
    method: "POST",
    body: JSON.stringify({ field }),
  })
}

export function manageRefresh(itemId: string) {
  return request<{ ok: boolean }>(`/tuvo/manage/item/${itemId}/refresh`, { method: "POST" })
}

export function manageJob() {
  return request<{ configured: boolean; job: ManageJob | null }>("/tuvo/manage/job")
}

export function manageStartJob(
  mode: "refresh" | "identify" | "repair" | "artwork",
  scope: "all" | "unmatched" | "missing-poster" | "missing-backdrop" | "missing-artwork",
) {
  return request<{ job: ManageJob | null }>("/tuvo/manage/job", {
    method: "POST",
    body: JSON.stringify({ mode, scope }),
  })
}

export function manageJobControl(action: "pause" | "resume" | "cancel" | "retry") {
  return request<{ job: ManageJob | null }>(`/tuvo/manage/job/${action}`, { method: "POST" })
}

export function children(userId: string, parentId: string, playlist = false) {
  if (playlist) {
    return jf<ItemList>(`/Playlists/${parentId}/Items?userId=${userId}&Fields=${CARD_FIELDS}`)
  }
  return jf<ItemList>(
    `/Users/${userId}/Items?ParentId=${parentId}&SortBy=IndexNumber,SortName&SortOrder=Ascending&Fields=${CARD_FIELDS}`,
  )
}

/**
 * The collections an item is included in.
 *
 * Jellyfin 12 answers this itself (jellyfin/jellyfin#15516). Every server before it has no route
 * that walks collection membership backwards, and answers 404 here - which `lib/collections`
 * reads as "this server cannot be asked" rather than as a failure, and falls back from.
 */
export function itemCollections(userId: string, itemId: string) {
  const params = new URLSearchParams({
    userId,
    Fields: `${CARD_FIELDS},ItemCounts,BackdropImageTags`,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Items/${itemId}/Collections?${params}`)
}

/**
 * What one collection holds, in the few fields the reverse index needs.
 *
 * The index reads every collection once to find which of them hold a title, so each answer is
 * kept as small as the server will make it: images are left out, because nothing from this
 * response is ever drawn.
 */
export function collectionMembers(userId: string, collectionId: string) {
  const params = new URLSearchParams({ EnableImages: "false" })
  return jf<ItemList>(`/Users/${userId}/Items?ParentId=${collectionId}&${params}`)
}

/**
 * What one collection holds, with the artwork its own page draws.
 *
 * A collection usually has no backdrop of its own, so its members are asked for the wide art the
 * stage falls back to when the collection has none.
 */
export function collectionItems(userId: string, collectionId: string) {
  const params = new URLSearchParams({
    ParentId: collectionId,
    SortBy: "IndexNumber,SortName",
    SortOrder: "Ascending",
    Fields: `${CARD_FIELDS},BackdropImageTags`,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

/**
 * A person's films and series, in one request.
 *
 * The order is the server's own - highest rated first, then newest - and is deliberately left
 * alone by the page that draws it: it is the one ordering Jellyfin answers for a whole body of
 * work, and it puts the titles a viewer is most likely to want at the front.
 */
/**
 * A person's page as the server answers it: what the provider knows about them, and which of
 * their credits this library holds. The two are separate answers on purpose - the library list is
 * matched by the provider's own ids, so a title is only ever offered as owned when it is owned.
 */
export function person(id: string) {
  return request<{ configured: boolean; person: PersonProfile | null; library: PersonLibraryEntry[] }>(
    `/tuvo/person/${encodeURIComponent(id)}`,
  )
}

export function filmography(userId: string, personId: string) {
  const params = new URLSearchParams({
    PersonIds: personId,
    Recursive: "true",
    IncludeItemTypes: "Movie,Series",
    SortBy: "CommunityRating,PremiereDate",
    SortOrder: "Descending",
    Limit: "48",
    Fields: `${CARD_FIELDS},BackdropImageTags,ParentBackdropItemId,ParentBackdropImageTags`,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

export function librarySample(userId: string) {
  const params = new URLSearchParams({
    Recursive: "true",
    IncludeItemTypes: "Movie,Series",
    ExcludeItemTypes: "BoxSet",
    CollapseBoxSetItems: "false",
    SortBy: "Random",
    Limit: "48",
    Fields: `${CARD_FIELDS},BackdropImageTags`,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

export function recentMedia(userId: string) {
  const params = new URLSearchParams({
    Recursive: "true",
    IncludeItemTypes: "Movie,Series",
    ExcludeItemTypes: "BoxSet",
    CollapseBoxSetItems: "false",
    SortBy: "DateCreated",
    SortOrder: "Descending",
    Limit: "16",
    Fields: `${CARD_FIELDS},BackdropImageTags`,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

export function search(userId: string, term: string) {
  const params = new URLSearchParams({
    SearchTerm: term,
    Recursive: "true",
    // Collections are titles of a kind in the page's own groups, so a search looks for them too:
    // the server's collections are items like any other, and one the viewer can open should be
    // findable by its name.
    IncludeItemTypes: "Movie,Series,Episode,BoxSet,Person,MusicAlbum,Audio,Video",
    Limit: "48",
    // Episodes read as a show's run - its series, then its season and episode - and everything else
    // stays alphabetical, so one order suits every group the page draws.
    SortBy: "SeriesName,ParentIndexNumber,IndexNumber,SortName",
    Fields: `${CARD_FIELDS},SeriesId,SeriesName,SeasonId,ParentIndexNumber,IndexNumber`,
  })
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

/** Narrow artwork lookup for the episode or series named by a Live TV guide entry. */
export function liveTvArtworkSearch(userId: string, term: string, kind: "Episode" | "Series" | "Movie") {
  const params = new URLSearchParams({
    SearchTerm: term,
    Recursive: "true",
    IncludeItemTypes: kind,
    Limit: "24",
    Fields: `${CARD_FIELDS},BackdropImageTags,ParentBackdropItemId,ParentBackdropImageTags,ParentThumbItemId,ParentThumbImageTag,SeriesId,SeriesName,SeriesPrimaryImageTag,ParentIndexNumber,IndexNumber`,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

/**
 * The viewer's favorites, and whether the server answered for the people among them.
 *
 * Jellyfin keeps a favorite flag on the items in its libraries, and a person is not one of those: a
 * person is a credit on the titles that hold them, and the people a viewer has favorited are
 * answered by the endpoint that knows what a person is rather than by the item list. So the shelf
 * is two requests, and the second is allowed to fail - a server that cannot answer for people is a
 * server whose viewer is offered no People category, rather than one whose whole shelf is lost.
 *
 * A collection is an item like any other and takes the same filter, so it is asked for here.
 * People are listed after the titles, each kind in the server's own order, so the shelf reads as
 * the library does: what is watched first, and the people who are in it after.
 */
export async function favorites(userId: string): Promise<Favorites> {
  const params = new URLSearchParams({
    Filters: "IsFavorite",
    Recursive: "true",
    IncludeItemTypes: "Movie,Series,Episode,BoxSet,Video,MusicAlbum,Audio",
    SortBy: "SeriesName,ParentIndexNumber,IndexNumber,SortName",
    SortOrder: "Ascending",
    Limit: "80",
    // An episode is a favorite of its own, so the shelf is told which show it belongs to, which
    // season it is in and its number there: that is what lets a hearted episode be drawn as an
    // episode - the show's name and S2:E5 under its own title - and opened on the season it lives in,
    // rather than read as a title with no series and no number.
    Fields: `${CARD_FIELDS},ChildCount,BackdropImageTags,ParentBackdropItemId,ParentBackdropImageTags,SeriesId,SeriesName,SeasonId,ParentIndexNumber,IndexNumber`,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  const [items, people] = await Promise.all([
    jf<ItemList>(`/Users/${userId}/Items?${params}`),
    peopleKnownMissing
      ? Promise.resolve(null)
      : favoritePeople(userId).catch(() => {
          peopleKnownMissing = true
          return null
        }),
  ])
  return { Items: [...(items.Items || []), ...(people?.Items || [])], people: people !== null }
}

/**
 * The people the viewer has favorited.
 *
 * `/Persons` is the endpoint that knows what a person is: it answers for the people credited on
 * the library's items, takes the same `IsFavorite` filter the item list takes, and returns each
 * one with the user data that says so. It is Jellyfin 10.9 and later - an older server answers
 * with an error, which `favorites` reads as "this server has no people to offer".
 */
/**
 * Whether this server has already refused to answer for people in this run of the app.
 *
 * The refusal is an answer: Tuvo has no favorite people, and Jellyfin older than 10.9 has no such
 * endpoint. Asking again on every visit would put a request that cannot succeed on the path of a
 * screen the viewer opens all evening, and a 404 in the console that means nothing is wrong.
 */
let peopleKnownMissing = false

export function favoritePeople(userId: string) {
  const params = new URLSearchParams({
    userId,
    isFavorite: "true",
    Limit: "80",
    Fields: CARD_FIELDS,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Persons?${params}`)
}

export function randomBackdrops(userId: string) {
  const params = new URLSearchParams({
    Recursive: "true",
    IncludeItemTypes: "Movie,Series",
    SortBy: "Random",
    Limit: "24",
    Fields: `${CARD_FIELDS},BackdropImageTags`,
    EnableImageTypes: "Backdrop",
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

export function mediaSegments(itemId: string) {
  return jf<{ Items?: MediaSegment[] }>(`/MediaSegments/${itemId}`).catch(() => ({ Items: [] as MediaSegment[] }))
}

export function intros(userId: string, itemId: string) {
  return jf<ItemList>(`/Users/${userId}/Items/${itemId}/Intros`).catch(() => ({ Items: [] as Item[] }))
}

export function localTrailers(userId: string, itemId: string) {
  return jf<ItemList>(`/Users/${userId}/Items/${itemId}/LocalTrailers`).catch(() => ({ Items: [] as Item[] }))
}

const DIRECT_CONTAINERS = new Set(["mp4", "m4v", "webm"])

export function directVideoUrl(item: Item) {
  const source = item.MediaSources?.find((entry) => DIRECT_CONTAINERS.has((entry.Container || "").toLowerCase()))
  if (!source?.Id) return null
  const params = new URLSearchParams({ static: "true", mediaSourceId: source.Id })
  return mediaUrl(`/Videos/${item.Id}/stream.${(source.Container || "mp4").toLowerCase()}?${params}`)
}

export function themeSongs(itemId: string, userId: string) {
  return jf<ItemList>(`/Items/${itemId}/ThemeSongs?userId=${encodeURIComponent(userId)}&inheritFromParent=true`)
}

export function audioUrl(itemId: string) {
  const params = new URLSearchParams({ audioCodec: "aac", maxStreamingBitrate: "192000" })
  const token = getToken()
  if (token) params.set("api_key", token)
  return mediaUrl(`/Audio/${itemId}/stream.aac?${params}`)
}

export function channels(userId: string) {
  return jf<ItemList>(`/LiveTv/Channels?userId=${userId}&Fields=${CARD_FIELDS}`)
}

/** A favorite the app has just written: whose it is, which item, and the flag's new value. */
export interface FavoriteChange {
  userId: string
  itemId: string
  favorite: boolean
}

/**
 * The listeners that keep every other copy of a favorite in step with the server's.
 *
 * A favorite is one flag on one item, and the screens that draw it do not all read it from the
 * server: a hero keeps the pressed button's own answer, an episode row maps each episode, and the
 * Favorites page keeps the shelf it last read beside itself so a title opened and closed again
 * paints at once. A write has to reach those copies, or a shelf the viewer comes back to draws the
 * card that was just removed until the read behind the paint lands.
 */
const favoriteWatchers = new Set<(change: FavoriteChange) => void>()

/** Watch every favorite the app writes, whichever screen writes it. Returns the way to stop. */
export function watchFavorites(watcher: (change: FavoriteChange) => void) {
  favoriteWatchers.add(watcher)
  return () => {
    favoriteWatchers.delete(watcher)
  }
}

/**
 * Write one item's favorite, then tell every other copy of it.
 *
 * Jellyfin applies a favorite to the one item it names, so every button that offers one - a
 * title's page, a season's episode row, a hero - comes through here, and each answer is passed on
 * to the watchers above. `jf` has already cleared the read cache on the way through, as every
 * non-GET does, so the next read of a shelf is the server's own answer. A write the server refuses
 * tells nobody: the screen that made the press reports its own error and leaves the flag as it was.
 */
export async function setFavorite(userId: string, itemId: string, favorite: boolean) {
  await jf(`/Users/${userId}/FavoriteItems/${itemId}`, { method: favorite ? "POST" : "DELETE" })
  // The answer is the server's, so the other copies are told outside the promise the caller
  // awaits: a listener that fails must not turn a favorite already written into a refused one.
  queueMicrotask(() => {
    for (const watcher of favoriteWatchers) watcher({ userId, itemId, favorite })
  })
}

/**
 * Mark one item played or unplayed.
 *
 * Jellyfin applies this to a folder's descendants too: a series or season is marked by writing
 * every episode beneath it, and unmarking it clears them all. That is what lets one control on a
 * show or season page settle the whole container.
 */
export async function setPlayed(userId: string, itemId: string, played: boolean) {
  const answer = await jf(`/Users/${userId}/PlayedItems/${itemId}`, { method: played ? "POST" : "DELETE" })
  // A shelf of unwatched titles on the screen reads itself again.
  window.dispatchEvent(new Event("tuvo-played"))
  return answer
}

/** A show library's unwatched episodes, newest air date first. */
export function unwatchedEpisodesByAirDate(userId: string, parentId: string, limit = 500) {
  const params = new URLSearchParams({
    ParentId: parentId,
    Recursive: "true",
    IncludeItemTypes: "Episode",
    Filters: "IsUnplayed",
    SortBy: "PremiereDate",
    SortOrder: "Descending",
    Limit: String(limit),
    Fields: `${CARD_FIELDS},PremiereDate,SeriesId,SeriesName,SeriesPrimaryImageTag,ParentIndexNumber,IndexNumber,OfficialRating,BackdropImageTags,ParentBackdropItemId,ParentBackdropImageTags,ParentThumbItemId,ParentThumbImageTag`,
    EnableImageTypes: CARD_IMAGES,
    ImageTypeLimit: "1",
  })
  return jf<ItemList>(`/Users/${userId}/Items?${params}`)
}

/** One personal rating the app has just written. */
export interface RatingChange {
  userId: string
  itemId: string
  rating: number | null
  average?: number
  count: number
}

const ratingWatchers = new Set<(change: RatingChange) => void>()

/** Watch every rating the app writes, so a badge on another screen follows the press. */
export function watchRatings(watcher: (change: RatingChange) => void) {
  ratingWatchers.add(watcher)
  return () => {
    ratingWatchers.delete(watcher)
  }
}

/**
 * Write or clear this account's own score. The critic score is never part of this request: the
 * answer carries the separate server mean, which is what the optional Server badge reads.
 */
export async function setRating(userId: string, itemId: string, rating: number | null) {
  const path =
    rating === null
      ? `/Users/${encodeURIComponent(userId)}/Items/${encodeURIComponent(itemId)}/Rating`
      : `/Users/${encodeURIComponent(userId)}/Items/${encodeURIComponent(itemId)}/Rating?rating=${encodeURIComponent(String(rating))}`
  const result = await jf<{ UserRating?: number; ServerAverageRating?: number; ServerRatingCount?: number }>(path, {
    method: rating === null ? "DELETE" : "POST",
  })
  queueMicrotask(() => {
    const change: RatingChange = {
      userId,
      itemId,
      rating,
      average: result?.ServerAverageRating,
      count: result?.ServerRatingCount || 0,
    }
    for (const watcher of ratingWatchers) watcher(change)
  })
  return result
}

interface PlaybackRequest {
  itemId: string
  userId: string
  startTicks: number
  maxBitrate: number
  audioStreamIndex?: number
  subtitleStreamIndex?: number | null
  burnSubtitle?: boolean
  autoOpen: boolean
  direct: boolean
  native: boolean
  live?: boolean
  /** Live TV retry (web): direct stream/remux only (no ffmpeg transcode). */
  directOnly?: boolean
  /** Live TV retry (native): HLS transcode only (no direct tuner MPEG-TS). */
  transcodeOnly?: boolean
  /** This device can decode HEVC in fragmented MP4, so a transcode may produce it. */
  hevc?: boolean
  /** The device's decoder list, which decides whether an HEVC file may play directly. */
  hevcCapable?: boolean
}

function deviceProfile(maxBitrate: number, burnSubtitle: boolean, native: boolean, hevc = false, hevcCapable = true) {
  const subtitles = burnSubtitle
    ? [
        { Format: "srt", Method: "Encode" },
        { Format: "subrip", Method: "Encode" },
        { Format: "vtt", Method: "Encode" },
        { Format: "ass", Method: "Encode" },
        { Format: "ssa", Method: "Encode" },
        { Format: "pgssub", Method: "Encode" },
        { Format: "dvdsub", Method: "Encode" },
        { Format: "dvbsub", Method: "Encode" },
      ]
    : native
      ? [
          { Format: "vtt", Method: "External" },
          { Format: "srt", Method: "External" },
          { Format: "subrip", Method: "Embed" },
          { Format: "ass", Method: "Embed" },
          { Format: "ssa", Method: "Embed" },
          { Format: "pgssub", Method: "Embed" },
          { Format: "dvdsub", Method: "Embed" },
          { Format: "dvbsub", Method: "Embed" },
        ]
      : [
          { Format: "vtt", Method: "External" },
          { Format: "srt", Method: "External" },
          { Format: "subrip", Method: "External" },
          { Format: "ass", Method: "External" },
          { Format: "ssa", Method: "External" },
          { Format: "pgssub", Method: "Encode" },
          { Format: "dvdsub", Method: "Encode" },
          { Format: "dvbsub", Method: "Encode" },
        ]

  const directPlay = native
    ? [
        {
          Container: "mkv,mp4,m4v,mov,webm,ts,m2ts,mpegts,hls,avi,mpeg,mpg,wmv,ogv,3gp",
          Type: "Video",
          VideoCodec: hevcCapable
            ? "h264,hevc,vp8,vp9,av1,mpeg2video,mpeg4,vc1,h263"
            : "h264,vp8,vp9,av1,mpeg2video,mpeg4,vc1,h263",
          AudioCodec: "aac,mp3,mp2,opus,flac,vorbis,ac3,eac3,dts,truehd,mlp,alac,pcm_s16le,pcm_s24le",
        },
        { Container: "mp3", Type: "Audio", AudioCodec: "mp3" },
        { Container: "aac,m4a", Type: "Audio", AudioCodec: "aac" },
        { Container: "flac", Type: "Audio", AudioCodec: "flac" },
        { Container: "ogg,oga", Type: "Audio", AudioCodec: "opus,vorbis" },
      ]
    : [
        {
          Container: "mp4,m4v,mov",
          Type: "Video",
          VideoCodec: hevcCapable ? "h264,hevc,vp9,av1" : "h264,vp9,av1",
          AudioCodec: "aac,mp3,opus,flac,vorbis",
        },
        { Container: "webm", Type: "Video", VideoCodec: "vp8,vp9,av1", AudioCodec: "vorbis,opus" },
        { Container: "mp3", Type: "Audio", AudioCodec: "mp3" },
        { Container: "aac,m4a", Type: "Audio", AudioCodec: "aac" },
        { Container: "flac", Type: "Audio", AudioCodec: "flac" },
        { Container: "ogg,oga", Type: "Audio", AudioCodec: "opus,vorbis" },
      ]

  return {
    Name: native ? "AndroidTV-Default" : "TUVO",
    MaxStreamingBitrate: maxBitrate,
    MaxStaticBitrate: native ? 1_000_000_000 : maxBitrate,
    MusicStreamingTranscodingBitrate: 384000,
    DirectPlayProfiles: directPlay,
    TranscodingProfiles: [
      ...(hevc
        ? [
            {
              Container: "mp4",
              Type: "Video",
              AudioCodec: "aac",
              VideoCodec: "hevc,hvc1",
              Context: "Streaming",
              Protocol: "hls",
              MaxAudioChannels: "2",
              MinSegments: "1",
              BreakOnNonKeyFrames: true,
              EnableSubtitlesInManifest: true,
            },
          ]
        : []),
      {
        Container: "ts",
        Type: "Video",
        AudioCodec: "aac",
        VideoCodec: "h264",
        Context: "Streaming",
        Protocol: "hls",
        MaxAudioChannels: "2",
        MinSegments: "1",
        BreakOnNonKeyFrames: true,
        EnableSubtitlesInManifest: true,
      },
      {
        Container: "mp3",
        Type: "Audio",
        AudioCodec: "mp3",
        Context: "Streaming",
        Protocol: "http",
        MaxAudioChannels: "2",
      },
    ],
    ContainerProfiles: [],
    CodecProfiles: native
      ? []
      : [
          {
            Type: "Video",
            Codec: "h264",
            Conditions: [
              { Condition: "NotEquals", Property: "IsAnamorphic", Value: "true", IsRequired: false },
              { Condition: "EqualsAny", Property: "VideoProfile", Value: "high|main|baseline|constrained baseline", IsRequired: false },
              { Condition: "LessThanEqual", Property: "VideoLevel", Value: "51", IsRequired: false },
            ],
          },
        ],
    SubtitleProfiles: subtitles,
    ResponseProfiles: [{ Type: "Video", Container: "m4v", MimeType: "video/mp4" }],
  }
}

async function requestPlayback(request: PlaybackRequest) {
  const prefsBitrate = request.maxBitrate
  const live = Boolean(request.live)
  const directOnly = Boolean(request.directOnly)
  const transcodeOnly = Boolean(request.transcodeOnly)
  const useHevc = Boolean(request.hevc)
  const hevcCapable = request.hevcCapable !== false
  const profile = deviceProfile(prefsBitrate, Boolean(request.burnSubtitle), request.native, useHevc, hevcCapable)
  const body: Record<string, unknown> = {
    UserId: request.userId,
    StartTimeTicks: request.startTicks,
    IsPlayback: live ? true : request.autoOpen,
    AutoOpenLiveStream: live,
    MaxStreamingBitrate: prefsBitrate,
    EnableDirectPlay: live ? !transcodeOnly : request.direct,
    EnableDirectStream: live ? !transcodeOnly : request.direct,
    EnableTranscoding: live ? !directOnly : true,
    AllowVideoStreamCopy: live ? true : request.direct,
    AllowAudioStreamCopy: live ? true : request.direct,
    // A Tuvo server reads this to choose its output codec. Jellyfin ignores it and reads the
    // transcoding profile above instead.
    SupportsHevc: useHevc,
    DeviceProfile: profile,
  }
  if (request.audioStreamIndex != null) body.AudioStreamIndex = request.audioStreamIndex
  if (request.subtitleStreamIndex != null) body.SubtitleStreamIndex = request.subtitleStreamIndex
  const info = await jf<PlaybackInfo>(`/Items/${request.itemId}/PlaybackInfo?userId=${encodeURIComponent(request.userId)}`, {
    method: "POST",
    body: JSON.stringify(body),
  })
  if (info.ErrorCode) {
    throw new Error(`The server rejected playback (${info.ErrorCode}).`)
  }
  return info
}

async function openLiveStream(
  userId: string,
  itemId: string,
  playSessionId: string | undefined,
  mediaSource: MediaSource,
  maxBitrate: number,
  native: boolean,
  burnSubtitle: boolean,
  hevcCapable: boolean,
) {
  const params = new URLSearchParams({
    UserId: userId,
    ItemId: itemId,
    StartTimeTicks: "0",
    MaxStreamingBitrate: String(maxBitrate),
  })
  if (playSessionId) params.set("PlaySessionId", playSessionId)
  const profile = deviceProfile(maxBitrate, burnSubtitle, native, false, hevcCapable)
  return jf<LiveStreamResponse>(`/LiveStreams/Open?${params}`, {
    method: "POST",
    body: JSON.stringify({
      DeviceProfile: profile,
      OpenToken: mediaSource.OpenToken,
    }),
  })
}

async function resolveLiveMediaSource(
  userId: string,
  itemId: string,
  opened: PlaybackInfo,
  maxBitrate: number,
  native: boolean,
  burnSubtitle: boolean,
  hevcCapable: boolean,
) {
  let source = opened.MediaSources?.[0]
  if (!source) throw new Error("Jellyfin did not return a playable stream for this channel.")
  if (source.RequiresOpening && !source.LiveStreamId) {
    const live = await openLiveStream(userId, itemId, opened.PlaySessionId, source, maxBitrate, native, burnSubtitle, hevcCapable)
    source = live.MediaSource || source
  }
  if (!source.LiveStreamId && !source.DirectStreamUrl && !source.TranscodingUrl) {
    throw new Error("Jellyfin could not open this live channel. Check Live TV and ffmpeg on the server.")
  }
  return source
}

function streamByType(source: MediaSource, type: string, index?: number) {
  const streams = source.MediaStreams?.filter((stream) => stream.Type === type) || []
  if (index != null) return streams.find((stream) => stream.Index === index) || streams[0]
  return streams[0]
}

function browserCanPlay(source: MediaSource, audioIndex?: number, native = false, hevcCapable = true) {
  const video = streamByType(source, "Video")
  const audio = streamByType(source, "Audio", audioIndex ?? source.DefaultAudioStreamIndex)
  if (video && ["hevc", "h265"].includes((video.Codec || "").toLowerCase()) && !hevcCapable) return false
  if (native) return Boolean(video || audio)
  if (!video) {
    const container = (source.Container || "").toLowerCase()
    const codec = (audio?.Codec || "").toLowerCase()
    const containerOk = ["mp3", "aac", "m4a", "flac", "ogg", "oga", "webm"].includes(container)
    const codecOk = ["mp3", "aac", "flac", "opus", "vorbis"].includes(codec)
    return containerOk || codecOk
  }
  const videoCodec = (video.Codec || "").toLowerCase()
  const audioCodec = (audio?.Codec || "").toLowerCase()
  const videoOk = ["h264", "avc", "hevc", "h265", "vp8", "vp9", "av1"].includes(videoCodec)
  const audioOk = !audio || ["aac", "mp3", "opus", "vorbis", "flac"].includes(audioCodec)
  const sdr = !video.VideoRange || video.VideoRange === "SDR"
  const depthOk = (video.BitDepth ?? 8) <= 8
  return videoOk && audioOk && sdr && depthOk
}

/**
 * How the server should hand this file to the player: its own bytes, or a remuxed stream.
 *
 * The preload and the real open both ask this question, and they have to answer it the same way:
 * a warm address that the next player does not use is work for nothing. Direct play is the file's
 * own container; a remux is the server's `stream.mp4` wrapper around it. A file that needs neither
 * (one that only a transcode can play) answers null and is left alone until it is opened.
 */
function directPlaybackPlan(
  itemId: string,
  source: MediaSource,
  playSessionId: string | undefined,
  native: boolean,
): { url: string; mode: "direct" | "remux" } | null {
  const hasVideo = Boolean(streamByType(source, "Video"))
  if (source.SupportsDirectPlay !== false && directContainer(source, native)) {
    const kind = hasVideo ? "Videos" : "Audio"
    return {
      url: mediaUrl(`/${kind}/${itemId}/stream?Static=true&MediaSourceId=${encodeURIComponent(source.Id)}`),
      mode: "direct",
    }
  }
  if (hasVideo && source.SupportsDirectStream !== false) {
    const params = new URLSearchParams({ Static: "false", MediaSourceId: source.Id })
    if (playSessionId) params.set("PlaySessionId", playSessionId)
    return { url: mediaUrl(`/Videos/${itemId}/stream.mp4?${params}`), mode: "remux" }
  }
  return null
}

function directContainer(source: MediaSource, native = false) {
  const container = (source.Container || "").toLowerCase()
  if (native) return ["mkv", "mp4", "m4v", "mov", "webm", "ts", "m2ts", "avi", "mpeg", "mpg", "wmv", "ogv", "3gp", "mp3", "aac", "m4a", "flac", "ogg", "oga"].includes(container)
  return ["mp4", "m4v", "mov", "webm", "mp3", "aac", "m4a", "flac", "ogg", "oga"].includes(container)
}

export interface SubtitleChoice {
  index: number
  label: string
  src?: string
  burn: boolean
  external?: boolean
}

export interface AudioChoice {
  index: number
  label: string
}

export interface PlaybackPlan {
  playSessionId?: string
  mediaSourceId: string
  liveStreamId?: string
  url: string
  mode: "direct" | "remux" | "hls"
  /** Whether this source can be transcoded if the viewer selects a bitrate cap. */
  supportsTranscoding?: boolean
  mimeType?: string
  /** Live TV only: which of the channel's two streams this plan hands the player. */
  liveStream?: "transcode" | "direct"
  offsetTicks: number
  subtitles: SubtitleChoice[]
  audio: AudioChoice[]
  /** The source file's own picture and sound, for the playback information panel. */
  media?: {
    width?: number
    height?: number
    videoCodec?: string
    videoRange?: string
    audioCodec?: string
    audioChannels?: number
    audioLanguage?: string
    /** The file's total bitrate, or the best stream bitrate the server listed. */
    bitrate?: number
    container?: string
  }
  /** The audio track the server will play when no choice was made. */
  defaultAudioIndex?: number
  runTimeTicks?: number
}

function subtitleChoices(itemId: string, source: MediaSource): SubtitleChoice[] {
  return (source.MediaStreams || [])
    .filter((stream) => stream.Type === "Subtitle")
    .map((stream) => {
      const label = stream.DisplayTitle || stream.Language || stream.Title || `Subtitle ${stream.Index ?? ""}`
      if (stream.IsTextSubtitleStream && stream.Index != null) {
        const delivery = stream.DeliveryUrl ? playbackUrl(stream.DeliveryUrl) : undefined
        const built = mediaUrl(`/Videos/${itemId}/${source.Id}/Subtitles/${stream.Index}/Stream.vtt`)
        return { index: stream.Index, label, src: delivery || built, burn: false, external: stream.IsExternal }
      }
      return { index: stream.Index ?? 0, label, burn: true, external: stream.IsExternal }
    })
}

function audioChoices(source: MediaSource): AudioChoice[] {
  return (source.MediaStreams || [])
    .filter((stream) => stream.Type === "Audio" && stream.Index != null)
    .map((stream) => {
      const displayed = stream.DisplayTitle || stream.Title || ""
      const details = [
        displayed || stream.Language,
        !displayed && stream.Title,
        !displayed && stream.Codec?.toUpperCase(),
        stream.ChannelLayout || (stream.Channels ? `${stream.Channels} ch` : ""),
        stream.IsDefault ? "Default" : "",
      ].filter((value): value is string => Boolean(value))
      return {
        index: stream.Index as number,
        label: [...new Set(details)].join(" · ") || stream.Codec?.toUpperCase() || `Audio ${stream.Index}`,
      }
    })
}

/** The source file's picture and sound, without guessing what a transcode will produce. */
function planMedia(source: MediaSource): NonNullable<PlaybackPlan["media"]> {
  const video = streamByType(source, "Video")
  const audio = streamByType(source, "Audio", source.DefaultAudioStreamIndex)
  return {
    width: video?.Width,
    height: video?.Height,
    videoCodec: video?.Codec,
    videoRange: video?.VideoRange,
    audioCodec: audio?.Codec,
    audioChannels: audio?.Channels,
    audioLanguage: audio?.Language,
    bitrate: source.Bitrate || video?.BitRate || audio?.BitRate,
    container: source.Container,
  }
}

function liveStreamContainer(source: MediaSource) {
  const raw = (source.Container || "ts").toLowerCase()
  if (raw === "mpegts" || raw === "m2ts") return "ts"
  if (raw === "hls") return "ts"
  return raw
}

/** Jellyfin serves open tuners at `/LiveTv/LiveStreamFiles/{id}/stream.ts` (not `/Videos/...`). */
function liveStreamFileUrl(source: MediaSource) {
  if (!source.LiveStreamId) return undefined
  const container = liveStreamContainer(source)
  return mediaUrl(
    `/LiveTv/LiveStreamFiles/${encodeURIComponent(source.LiveStreamId)}/stream.${container}`,
  )
}

function liveDirectStreamUrl(
  itemId: string,
  source: MediaSource,
  playSessionId: string | undefined,
) {
  if (source.Path) return playbackUrl(source.Path)
  if (source.DirectStreamUrl) return playbackUrl(source.DirectStreamUrl)
  const liveFile = liveStreamFileUrl(source)
  if (liveFile) return liveFile
  const container = liveStreamContainer(source)
  const params = new URLSearchParams({
    Static: "true",
    MediaSourceId: source.Id,
    DeviceId: getDeviceId(),
  })
  if (playSessionId) params.set("PlaySessionId", playSessionId)
  if (source.LiveStreamId) params.set("LiveStreamId", source.LiveStreamId)
  return mediaUrl(`/Videos/${itemId}/stream.${container}?${params}`)
}

function liveTranscodeStreamUrl(
  itemId: string,
  source: MediaSource,
  playSessionId: string | undefined,
  maxBitrate: number,
) {
  if (source.TranscodingUrl) return playbackUrl(source.TranscodingUrl)
  const params = new URLSearchParams({
    DeviceId: getDeviceId(),
    MediaSourceId: source.Id,
    VideoCodec: "h264",
    AudioCodec: "aac",
    AudioStreamCopy: "false",
    VideoStreamCopy: "false",
    TranscodingMaxAudioChannels: "2",
    MaxWidth: "1920",
    MaxHeight: "1080",
    MaxFramerate: "60",
    MaxBitrate: String(maxBitrate),
    StartTimeTicks: "0",
    SegmentContainer: "ts",
    MinSegments: "1",
    BreakOnNonKeyFrames: "True",
  })
  if (playSessionId) params.set("PlaySessionId", playSessionId)
  if (source.LiveStreamId) params.set("LiveStreamId", source.LiveStreamId)
  return mediaUrl(`/Videos/${itemId}/master.m3u8?${params}`)
}

function isLiveHls(source: MediaSource, url: string) {
  const sub = (source.TranscodingSubProtocol || "").toUpperCase()
  const container = (source.Container || "").toUpperCase()
  if (sub === "HLS" || container === "HLS" || container === "M3U8") return true
  return url.toLowerCase().includes(".m3u8")
}

function liveStreamMode(source: MediaSource, url: string): PlaybackPlan["mode"] {
  return isLiveHls(source, url) ? "hls" : "remux"
}

/**
 * The mime ExoPlayer's DefaultMediaSourceFactory maps to HLS. The common
 * `application/vnd.apple.mpegurl` spelling is *not* recognised by it, and a playlist handed to it
 * that way is read as a progressive file instead, which no extractor can open.
 */
const HLS_MIME = "application/x-mpegURL"

function playbackMimeType(url: string, mode: PlaybackPlan["mode"], source?: MediaSource) {
  if (mode === "hls") return HLS_MIME
  const lower = url.toLowerCase()
  if (lower.includes(".m3u8") || source?.TranscodingSubProtocol?.toLowerCase() === "hls") {
    return HLS_MIME
  }
  if (lower.includes(".ts") || lower.includes("mpegts")) return "video/mp2t"
  if (lower.includes(".mp4") || lower.includes(".m4v")) return "video/mp4"
  if (lower.includes(".mkv")) return "video/x-matroska"
  if (mode === "remux") return "video/mp2t"
  return undefined
}

function liveDirectPlan(
  itemId: string,
  source: MediaSource,
  playSessionId: string | undefined,
): { url: string; mode: PlaybackPlan["mode"]; mimeType?: string } {
  const url = liveDirectStreamUrl(itemId, source, playSessionId)
  // Tunarr's proxy returns an HLS manifest and rewritten segments even though the proxy URL has
  // no .m3u8 suffix. The unified Live TV proxy does the same for an M3U8 source. Always send
  // those through hls.js / the platform HLS source, not raw video.
  const mode = source.DirectStreamUrl?.startsWith("/Tunarr/Stream/") || isLiveHls(source, url) ? "hls" : "remux"
  return { url, mode, mimeType: playbackMimeType(url, mode, source) }
}

function liveTranscodePlan(
  itemId: string,
  source: MediaSource,
  playSessionId: string | undefined,
  maxBitrate: number,
): { url: string; mode: PlaybackPlan["mode"]; mimeType?: string } {
  if (source.TranscodingUrl) {
    const url = playbackUrl(source.TranscodingUrl)
    const mode = liveStreamMode(source, url)
    return { url, mode, mimeType: playbackMimeType(url, mode, source) }
  }
  const url = liveTranscodeStreamUrl(itemId, source, playSessionId, maxBitrate)
  const mode = liveStreamMode(source, url)
  return { url, mode, mimeType: playbackMimeType(url, mode, source) }
}

function liveChannelPlan(
  itemId: string,
  source: MediaSource,
  playSessionId: string | undefined,
  maxBitrate: number,
  alternateStream: boolean,
  native: boolean,
): { url: string; mode: PlaybackPlan["mode"]; mimeType?: string; liveStream: "transcode" | "direct" } {
  // Tunarr's HTTP endpoint is a tuner transport, not a browser/player-ready file: it carries the
  // channel's own encode, which some tuners deliver as 10-bit H.264 that a television cannot
  // decode. So a Tunarr channel starts on Tuvo's HLS transcode and *stays* on it: a retry asks the
  // server for the same 8-bit H.264 encode again (a cold ffmpeg can serve an empty playlist on the
  // first ask) instead of handing the raw stream to a player that may only fail on it.
  if (source.DirectStreamUrl?.startsWith("/Tunarr/Stream/")) {
    return { ...liveTranscodePlan(itemId, source, playSessionId, maxBitrate), liveStream: "transcode" }
  }
  // TV: tuner MPEG-TS via LiveStreamFiles first; HLS transcode on retry (matches Jellyfin/Wholphin).
  if (native) {
    return alternateStream
      ? { ...liveTranscodePlan(itemId, source, playSessionId, maxBitrate), liveStream: "transcode" }
      : { ...liveDirectPlan(itemId, source, playSessionId), liveStream: "direct" }
  }
  return alternateStream
    ? { ...liveDirectPlan(itemId, source, playSessionId), liveStream: "direct" }
    : { ...liveTranscodePlan(itemId, source, playSessionId, maxBitrate), liveStream: "transcode" }
}

export async function openPlayback(options: {
  itemId: string
  userId: string
  startTicks: number
  audioStreamIndex?: number
  subtitleStreamIndex?: number | null
  burnSubtitle?: boolean
  forceTranscode?: boolean
  native?: boolean
  itemType?: string
  /** A one-off quality ceiling. The saved preference is used when this is absent. */
  maxBitrate?: number
  /** Second attempt for live TV: try the other stream type (direct MPEG-TS vs HLS transcode). */
  alternateLiveStream?: boolean
  /** Route flag `live=1` — use Jellyfin live TV playback even if Type is missing. */
  forceLive?: boolean
}): Promise<PlaybackPlan> {
  const prefs = loadPrefs()
  const maxBitrate = options.maxBitrate ?? prefs.maxBitrate
  const native = Boolean(options.native)
  const isChannel = Boolean(options.forceLive) || isLiveTvChannel({ Type: options.itemType })
  // Live TV keeps its MPEG-TS transcode pipeline, but Direct Play still follows this device's
  // decoder. A title asks whether it can decode H.265 before the server is told which codec to
  // produce, and the same answer keeps an HEVC file from being offered directly to a device
  // that cannot show it.
  const hevcCapable = await hevcSupported()
  const hevc = isChannel ? false : usesHevcForTranscode(prefs, hevcCapable, isRemoteServer())
  const base = {
    itemId: options.itemId,
    userId: options.userId,
    startTicks: isChannel ? 0 : options.startTicks,
    maxBitrate,
    audioStreamIndex: options.audioStreamIndex,
    subtitleStreamIndex: options.subtitleStreamIndex,
    burnSubtitle: options.burnSubtitle,
    native,
    hevc,
    hevcCapable,
  }

  if (isChannel) {
    const directOnly = Boolean(options.alternateLiveStream && !native)
    const transcodeOnly = Boolean(options.alternateLiveStream && native)
    const opened = await requestPlayback({
      ...base,
      autoOpen: true,
      live: true,
      directOnly,
      transcodeOnly,
      direct: false,
      burnSubtitle: Boolean(options.burnSubtitle),
    })
    const source = await resolveLiveMediaSource(
      options.userId,
      options.itemId,
      opened,
      maxBitrate,
      native,
      Boolean(options.burnSubtitle),
      hevcCapable,
    )
    const stream = liveChannelPlan(
      options.itemId,
      source,
      opened.PlaySessionId,
      maxBitrate,
      Boolean(options.alternateLiveStream),
      native,
    )
    return {
      playSessionId: opened.PlaySessionId,
      mediaSourceId: source.Id,
      liveStreamId: source.LiveStreamId,
      url: stream.url,
      mode: stream.mode,
      supportsTranscoding: source.SupportsTranscoding !== false || Boolean(source.TranscodingUrl),
      mimeType: stream.mimeType,
      liveStream: stream.liveStream,
      offsetTicks: 0,
      subtitles: subtitleChoices(options.itemId, source),
      audio: audioChoices(source),
      media: planMedia(source),
      defaultAudioIndex: source.DefaultAudioStreamIndex,
      runTimeTicks: source.RunTimeTicks,
    }
  }

  if (!options.forceTranscode && !options.burnSubtitle) {
    const probe = await requestPlayback({
      ...base,
      autoOpen: false,
      direct: true,
      subtitleStreamIndex: options.subtitleStreamIndex === -1 ? -1 : null,
    })
    const source = probe.MediaSources?.[0]
    if (!source) throw new Error("Jellyfin did not return a playable version of this title.")
    // A file whose preferred audio track is not its first cannot be played straight from the file,
    // because a player starts on the first track. The server's own stream starts on the right one.
    const firstAudio = streamByType(source, "Audio")?.Index
    // The native player is the exception: it opens the file as it is and the player screen then
    // selects the preferred track in the open player, so the original picture is kept instead of
    // a re-encode that is softer and drops HDR and 10-bit colour.
    const wrongFirstTrack =
      !native && options.audioStreamIndex == null && source.DefaultAudioStreamIndex != null && firstAudio != null && source.DefaultAudioStreamIndex !== firstAudio
    const friendly = !wrongFirstTrack && browserCanPlay(source, options.audioStreamIndex, native, hevcCapable)
    const direct = friendly ? directPlaybackPlan(options.itemId, source, probe.PlaySessionId, native) : null
    if (direct) {
      return {
        playSessionId: probe.PlaySessionId,
        mediaSourceId: source.Id,
        url: direct.url,
        mode: direct.mode,
        supportsTranscoding: source.SupportsTranscoding !== false,
        offsetTicks: options.startTicks,
        subtitles: subtitleChoices(options.itemId, source),
        audio: audioChoices(source),
        media: planMedia(source),
        defaultAudioIndex: source.DefaultAudioStreamIndex,
        runTimeTicks: source.RunTimeTicks,
      }
    }
  }

  const live = await requestPlayback({
    ...base,
    autoOpen: true,
    direct: false,
    burnSubtitle: Boolean(options.burnSubtitle),
  })
  const source = live.MediaSources?.[0]
  if (!source?.TranscodingUrl) {
    throw new Error("Jellyfin could not start playback for this file. Check that ffmpeg is available on the server.")
  }
  return {
    playSessionId: live.PlaySessionId,
    mediaSourceId: source.Id,
    url: playbackUrl(source.TranscodingUrl),
    mode: "hls",
    supportsTranscoding: true,
    offsetTicks: options.startTicks,
    subtitles: subtitleChoices(options.itemId, source),
    audio: audioChoices(source),
    media: planMedia(source),
    defaultAudioIndex: source.DefaultAudioStreamIndex,
    runTimeTicks: source.RunTimeTicks,
  }
}

/** The plan of the episode that follows: a file the player can take without a transcode. */
export interface NextPlaybackPlan extends PlaybackPlan {
  mode: "direct" | "remux"
}

/**
 * The full plan for the episode that follows, read without starting a transcode.
 *
 * It is the same answer `openPlayback` gives for a file the player can take directly, which is
 * what the native playlist needs: the address to queue, and the tracks and picture details the
 * player's menus should name once the queued episode starts. A file that only a transcode can
 * play answers null and is opened the ordinary way when it is reached.
 */
export async function nextPlaybackPlan(options: {
  itemId: string
  userId: string
  startTicks?: number
  native?: boolean
  audioStreamIndex?: number
  maxBitrate?: number
}): Promise<NextPlaybackPlan | null> {
  const native = Boolean(options.native)
  const hevcCapable = await hevcSupported()
  const probe = await requestPlayback({
    itemId: options.itemId,
    userId: options.userId,
    startTicks: options.startTicks ?? 0,
    maxBitrate: options.maxBitrate ?? loadPrefs().maxBitrate,
    audioStreamIndex: options.audioStreamIndex,
    subtitleStreamIndex: null,
    autoOpen: false,
    direct: true,
    native,
    hevcCapable,
  })
  const source = probe.MediaSources?.[0]
  if (!source) return null
  if (!browserCanPlay(source, options.audioStreamIndex, native, hevcCapable)) return null
  const direct = directPlaybackPlan(options.itemId, source, probe.PlaySessionId, native)
  if (!direct) return null
  return {
    playSessionId: probe.PlaySessionId,
    mediaSourceId: source.Id,
    url: direct.url,
    mode: direct.mode,
    supportsTranscoding: source.SupportsTranscoding !== false,
    offsetTicks: options.startTicks ?? 0,
    subtitles: subtitleChoices(options.itemId, source),
    audio: audioChoices(source),
    media: planMedia(source),
    defaultAudioIndex: source.DefaultAudioStreamIndex,
    runTimeTicks: source.RunTimeTicks,
  }
}

export async function reportPlayback(
  kind: "start" | "progress" | "stop",
  body: {
    itemId: string
    playSessionId?: string
    mediaSourceId?: string
    positionTicks: number
    paused?: boolean
    mode?: PlaybackPlan["mode"]
    live?: boolean
  },
) {
  const path = kind === "start" ? "/Sessions/Playing" : kind === "progress" ? "/Sessions/Playing/Progress" : "/Sessions/Playing/Stopped"
  const playMethod = body.mode === "hls" ? "Transcode" : body.mode === "remux" ? "DirectStream" : "DirectPlay"
  try {
    await jf(path, {
      method: "POST",
      body: JSON.stringify({
        UserId: getUserId(),
        ItemId: body.itemId,
        PlaySessionId: body.playSessionId,
        MediaSourceId: body.mediaSourceId,
        PositionTicks: body.positionTicks,
        IsPaused: Boolean(body.paused),
        CanSeek: body.live ? false : true,
        PlayMethod: playMethod,
        EventName: kind === "progress" ? (body.paused ? "Pause" : "TimeUpdate") : undefined,
      }),
    })
  } catch {
    /* Progress reporting should not interrupt playback. */
  }
}

export async function stopEncoding(playSessionId: string) {
  const params = new URLSearchParams({
    deviceId: getDeviceId(),
    playSessionId,
  })
  try {
    await jf(`/Videos/ActiveEncodings?${params}`, { method: "DELETE" })
  } catch {
    /* The stream may already be closed. */
  }
}

export async function closeLiveStream(liveStreamId: string) {
  try {
    await jf(`/LiveStreams/${encodeURIComponent(liveStreamId)}/Close`, { method: "POST" })
  } catch {
    /* The tuner may already be closed. */
  }
}
