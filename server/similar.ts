import type { RatedWorthFilm, WorthFilm } from "./worth"
import { primaryGenre } from "./worth"

/**
 * What else is like this, read from what the library already knows.
 *
 * A title is similar to another when the provider filed them under the same genres. That is a
 * small claim, and it is the only one the cached answers can support: no request is made, nothing
 * is fetched, and nothing is invented. Two films sharing two genres are closer than two sharing
 * one, and a title whose first-listed genre matches the reference's is a little closer still - the
 * provider lists the genre it thinks describes a title first.
 *
 * The choice is deterministic: the same cache and the same reference always draw the same list.
 * Closer comes first, then the better rated, then the item id - never a shuffle, because "more like
 * this" should not change under the viewer between two visits.
 */

/** The lowest score a recommendation may have. A genre match is not a licence to offer a bad film. */
export const SIMILAR_MIN_RATING = 6.0

/** How many recommendations of one primary genre are aimed for. */
export const SIMILAR_GENRE_CAP = 4

/** How many recommendations a page asks for when it does not say. */
export const SIMILAR_LIMIT = 16

/** The most a caller may ask for. */
export const SIMILAR_MAX_LIMIT = 50

export interface SimilarOptions {
  /** How many recommendations to draw. Defaults to 16, clamped to 1-50. */
  limit?: number
  /** Item ids that must not be offered, whatever else they are. */
  exclude?: Iterable<string>
  /** This account's own scores. A disliked title stays out; a loved one rises. */
  personalRatings?: ReadonlyMap<string, number>
}

export interface SimilarPick {
  entry: WorthFilm["entry"]
  id: string
  /** The provider's score, which is at or above the floor. */
  rating: number
  /** The score this pick was ranked by: 3 per shared genre, plus 2 for a shared primary genre. */
  score: number
  /** The genres the reference and this title share, in the reference's order. */
  shared: string[]
}

/** One the provider scored: the only kind a recommendation may point at. */
function isRated(film: WorthFilm): film is RatedWorthFilm {
  return typeof film.rating === "number"
}

/** How close one title is to the reference, before any ranking. */
function similarity(source: WorthFilm, candidate: WorthFilm) {
  const shared = source.genres.filter((genre) => candidate.genres.includes(genre))
  if (shared.length === 0) return null
  const primary = primaryGenre(source) !== "" && primaryGenre(source) === primaryGenre(candidate)
  return { shared, score: shared.length * 3 + (primary ? 2 : 0) }
}

/**
 * The titles that belong beside this one, nearest first.
 *
 * Only titles of the same kind are considered (a film is not answered with a show), only ones the
 * provider scored at or above the floor, and only ones it filed under a shared genre - the row is
 * never padded with something unrelated. The reference itself and whatever the caller excludes are
 * left out.
 *
 * A reference with no genres, or one the cache never described, has no list at all: an empty row is
 * an honest answer, where an alphabetical one is not.
 */
export function selectSimilar(
  pool: readonly WorthFilm[],
  source: WorthFilm,
  options: SimilarOptions = {},
): SimilarPick[] {
  if (source.genres.length === 0) return []
  const limit = Math.max(1, Math.min(Math.floor(options.limit ?? SIMILAR_LIMIT), SIMILAR_MAX_LIMIT))
  const excluded = new Set(options.exclude || [])
  type Scored = { film: RatedWorthFilm; shared: string[]; score: number }
  const scored: Scored[] = []
  for (const candidate of pool) {
    if (candidate.id === source.id || candidate.kind !== source.kind) continue
    if (excluded.has(candidate.id)) continue
    if (!isRated(candidate) || candidate.rating < SIMILAR_MIN_RATING) continue
    if (candidate.genres.length === 0) continue
    const match = similarity(source, candidate)
    if (!match) continue
    const own = options.personalRatings?.get(candidate.id)
    if (typeof own === "number" && own <= 4) continue
    const personalLift = typeof own === "number" && own >= 8 ? 5 : typeof own === "number" && own >= 6 ? 1 : 0
    scored.push({ film: candidate, shared: match.shared, score: match.score + personalLift })
  }
  scored.sort(
    (a, b) => b.score - a.score || b.film.rating - a.film.rating || a.film.id.localeCompare(b.film.id),
  )
  // Aim for variety first, then fill from what the cap held back: a row short of films is worse
  // than two of one genre, but four of one genre is enough while anything else is left.
  const picked: Scored[] = []
  const overflow: Scored[] = []
  const perGenre = new Map<string, number>()
  for (const candidate of scored) {
    if (picked.length >= limit) break
    const genre = primaryGenre(candidate.film).toLowerCase()
    if (genre && (perGenre.get(genre) || 0) >= SIMILAR_GENRE_CAP) {
      overflow.push(candidate)
      continue
    }
    if (genre) perGenre.set(genre, (perGenre.get(genre) || 0) + 1)
    picked.push(candidate)
  }
  for (const candidate of overflow) {
    if (picked.length >= limit) break
    picked.push(candidate)
  }
  return picked.map((candidate) => ({
    entry: candidate.film.entry,
    id: candidate.film.id,
    rating: candidate.film.rating,
    score: candidate.score,
    shared: [...candidate.shared],
  }))
}
