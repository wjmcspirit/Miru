import type { Item } from "./types"

/**
 * The metadata a Miru server can add to a title it found by file name.
 *
 * Deliberately separate from `Item`: the library's own record is what the server can serve without
 * the internet, and these details arrive later, may be missing, and are never written into the
 * library itself. `mergeMeta` is the one place where the two are combined, and it only ever fills
 * gaps - a title that already knows its synopsis keeps it.
 */

export type MetaKind = "movie" | "tv"

export interface MetaCredit {
  name: string
  role?: string
  photo?: string
  /** The provider's own person id, when it has one: what a cast card opens. */
  personId?: string
}

export interface MetaDetails {
  overview?: string
  tagline?: string
  releaseDate?: string
  runtime?: number
  rating?: number
  votes?: number
  certification?: string
  status?: string
  countries?: string[]
  languages?: string[]
  companies?: string[]
  genres?: string[]
  directors?: string[]
  writers?: string[]
  producers?: string[]
  cast?: MetaCredit[]
  seasons?: number
  episodes?: number
}

export interface MetaTrailer {
  name: string
  url: string
  official: boolean
  language?: string
}

export interface MetaMatch {
  kind: MetaKind
  tmdbId: string
  title: string
  year?: number
  source: "auto" | "user"
  updatedAt: string
}

export interface MetaResult {
  /** False when the server has no key, which is a configuration fact rather than an error. */
  configured: boolean
  match: MetaMatch | null
  details: MetaDetails | null
  kind: MetaKind
}

export interface MetaCandidate {
  tmdbId: string
  kind: MetaKind
  title: string
  year?: number
  poster?: string
  overview?: string
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

/** A date as a person reads it, and nothing at all when the value is not a date. */
export function formatMetaDate(value?: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || "")
  if (!match) return ""
  const month = MONTHS[Number(match[2]) - 1]
  if (!month) return match[1]
  return `${Number(match[3])} ${month} ${match[1]}`
}

/** Minutes as a running time: "2h 12m", "48m". */
export function formatMetaRuntime(minutes?: number) {
  if (!minutes || minutes <= 0) return ""
  const hours = Math.floor(minutes / 60)
  const rest = Math.round(minutes % 60)
  if (!hours) return `${rest}m`
  return rest ? `${hours}h ${rest}m` : `${hours}h`
}

/**
 * Fill the gaps in a library record with what the provider knows.
 *
 * Every field is guarded by the local one: a scan that read a synopsis from a sidecar file, or a
 * viewer who corrected a title, is never replaced by a remote answer. The returned item is the same
 * object when there is nothing to add, so a page does not re-render for a no-op.
 */
export function mergeMeta(item: Item, meta?: MetaResult | null): Item {
  const details = meta?.details
  if (!details) return item
  const patch: Partial<Item> = {}
  if (!item.Overview && details.overview) patch.Overview = details.overview
  if (!item.Taglines?.length && details.tagline) patch.Taglines = [details.tagline]
  if (item.CommunityRating == null && details.rating) patch.CommunityRating = details.rating
  if (!item.PremiereDate && details.releaseDate) patch.PremiereDate = details.releaseDate
  if (!item.OfficialRating && details.certification) patch.OfficialRating = details.certification
  /* A film keeps the two companies that lead its credits, when the library itself named no studio:
     a studio is part of what a viewer recognises a film by, and `Studios` is the field every page
     already reads. Two at most, because the field also feeds the line a hero states and a provider
     lists six or eight companies for a co-production; the whole list stays in the provider's
     record rather than in the library field. A show gets none of them: what a show aired on belongs to its library record, and the
     companies behind it are credits rather than facts about watching it. */
  if (meta.kind !== "tv" && !item.Studios?.length && details.companies?.length) {
    patch.Studios = details.companies.slice(0, 2).map((name) => ({ Name: name }))
  }
  if (!item.Genres?.length && details.genres?.length) patch.Genres = details.genres
  return Object.keys(patch).length > 0 ? { ...item, ...patch } : item
}
