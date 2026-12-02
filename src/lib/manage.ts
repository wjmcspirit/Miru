import type { MetaKind } from "./meta"

/** One row of the metadata manager: what the library has, and what is missing. */
export interface ManageItem {
  id: string
  name: string
  type: "Movie" | "Series"
  year?: number
  match: { tmdbId: string; title: string; year?: number; source: "auto" | "user" } | null
  hasPoster: boolean
  hasBackdrop: boolean
  hasMetadata: boolean
  edited: boolean
  chosen: { poster: boolean; backdrop: boolean }
  tag?: string
  backdropTag?: string
}

export interface ManageOverview {
  configured: boolean
  movies: number
  shows: number
  matched: number
  unmatched: number
  userMatched: number
  autoMatched: number
  missingPoster: number
  missingBackdrop: number
  missingMetadata: number
  attention: number
}

export type ManageFilter =
  | "all"
  | "movies"
  | "shows"
  | "matched"
  | "unmatched"
  | "missing-poster"
  | "missing-backdrop"
  | "missing-metadata"
  | "user"
  | "auto"
  | "edited"

export interface ManagePage {
  total: number
  skip: number
  limit: number
  counts: Record<ManageFilter, number>
  items: ManageItem[]
}

export interface ArtworkImage {
  path: string
  width: number
  height: number
  language?: string
  votes: number
}

export interface ManageArtwork {
  configured: boolean
  match: { tmdbId: string; title: string; year?: number; source: "auto" | "user" } | null
  posters: ArtworkImage[]
  backdrops: ArtworkImage[]
  current: { poster: string | null; backdrop: string | null }
  local: { poster: boolean; backdrop: boolean }
}

export interface ManageEditView {
  configured: boolean
  item: { id: string; name: string; type: "Movie" | "Series" }
  match: { tmdbId: string; title: string; year?: number; source: "auto" | "user" } | null
  local: {
    name: string
    year?: number
    overview: string
    genres: string[]
    studios: string[]
    rating?: number
  }
  provider: {
    overview: string
    releaseDate: string
    genres: string[]
    rating?: number
    tagline: string
    directors: string[]
    studios: string[]
  } | null
  user: {
    Name?: string
    OriginalTitle?: string
    Overview?: string
    ProductionYear?: number
    PremiereDate?: string
    Genres?: string[]
    CommunityRating?: number
    Taglines?: string[]
    Directors?: string[]
    Studios?: string[]
    updatedAt?: string
  } | null
}

export type JobStatus = "running" | "paused" | "cancelled" | "done" | "interrupted" | "failed"

export interface ManageJob {
  id: string
  mode: "refresh" | "identify" | "repair" | "artwork"
  scope: string
  status: JobStatus
  total: number
  done: number
  matched: number
  failed: number
  downloaded: number
  posters: number
  backdrops: number
  /** Title wordmarks downloaded during the job. */
  logos: number
  /** Episodes the provider named or described during the job. */
  episodes: number
  failures: { id: string; name: string; reason: string }[]
  startedAt: string
  endedAt?: string
  current?: string
  message?: string
}

export function jobLabel(job: ManageJob) {
  const work =
    job.mode === "refresh"
      ? "Refreshing metadata"
      : job.mode === "identify"
        ? "Identifying titles"
        : job.mode === "artwork"
          ? "Fetching artwork"
          : "Repairing artwork"
  if (job.status === "done") return `${work} · finished`
  if (job.status === "cancelled") return `${work} · stopped`
  if (job.status === "interrupted") return `${work} · interrupted`
  if (job.status === "paused") return `${work} · paused`
  return `${work} · ${job.done} of ${job.total}`
}

export function matchKind(item: { type: "Movie" | "Series" }): MetaKind {
  return item.type === "Series" ? "tv" : "movie"
}

/** A provider image at a size that fits a picker, and the full one for a preview. */
export function artworkUrl(path: string, size: "w185" | "w342" | "w500" | "w780" | "original") {
  return `https://image.tmdb.org/t/p/${size}${path}`
}
