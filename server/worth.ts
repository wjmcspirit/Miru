import { promises as fs } from "node:fs"
import path from "node:path"
import type { LibraryEntry } from "./mediaLibrary"

/**
 * What is worth watching tonight, read from what the library already knows.
 *
 * TUVO already holds a provider answer for every film and show it has matched: `meta/movie-<tmdbId>.json`
 * and `meta/tv-<tmdbId>.json` carry the audience score and the genres the provider reported. Those
 * two facts are enough to draw a shelf the viewer has not been shown - the rating says whether a
 * title is any good, the genre says whether it is the same kind of thing twice - and neither needs
 * a request. Nothing here asks the provider anything, writes a file or invents a rating: a title
 * with no remembered match, no answer on disk, or no usable score is simply not on the shelf.
 *
 * Only titles scored 7.5 or better are eligible; there is no lower tier to fall back to. The order
 * and membership come from a seed the caller pins, so one Home load draws one shelf and reopening
 * Home can draw another. A purely rating-ordered list would show the same titles forever; an
 * unseeded shuffle would change under the viewer. The seed is the middle: it chooses among the
 * well-rated titles, and Home keeps the same seed until it is reopened.
 */

/** The one score a title must reach to be called worth watching. */
export const WORTH_THRESHOLDS = [7.5] as const

/** The lowest score a title may have and still be called worth watching. */
export const WORTH_MIN_RATING = 7.5

/** How many titles the shelf holds at most. */
export const WORTH_LIMIT = 20

/** Fewer than this is not a shelf: Home draws no row at all. */
export const WORTH_MIN_ROW = 5

/** How many titles of one primary genre the shelf aims for. */
export const WORTH_GENRE_CAP = 3

/** What kind of title the cache describes. */
export type WorthKind = "Movie" | "Series"

/** One title as the cache describes it, paired with the library entry it names. */
export interface WorthFilm {
  id: string
  kind: WorthKind
  entry: LibraryEntry
  /**
   * The provider's audience score, 0-10, as it was cached, or null when the answer held none. A
   * title can still say what it is without being scored, which is what makes it usable as a
   * reference for "more like this" even though it is never offered as a recommendation itself.
   */
  rating: number | null
  /** The provider's genre names, in the order it reported them. */
  genres: string[]
}

/** A title with a score, and therefore one the shelf may offer. */
export type RatedWorthFilm = WorthFilm & { rating: number }

/** Whether the shelf may offer this entry: any title the provider scored. */
export function isRatedTitle(film: WorthFilm): film is RatedWorthFilm {
  return typeof film.rating === "number"
}

export interface WorthPick {
  entry: LibraryEntry
  rating: number
  /** The title's primary genre - the first the provider listed - or "" when it has none. */
  genre: string
  /** Every genre the provider listed, for a card that wants to say what the title is. */
  genres: string[]
}

export interface WorthSelection {
  picks: WorthPick[]
  /** The score the shelf was drawn at, or null when no shelf could be drawn. */
  threshold: number | null
}

export interface WorthOptions {
  /** Pin one Home load: the same seed draws the same shelf. */
  seed: string
  limit?: number
  /** Item ids already on the screen: a title is never offered twice. */
  exclude?: Iterable<string>
  /** Return every eligible title in rating order for the dedicated browse page. */
  all?: boolean
  /** This account's own scores, keyed by item id. They steer the shelf without changing a critic score. */
  personalRatings?: ReadonlyMap<string, number>
}

/** The cache the index is built from, and the library it is built for. */
interface IndexOptions {
  cacheDir: string
  /** The library as the scan left it; read on every build, never kept. */
  entries: () => Map<string, LibraryEntry>
}

/** One remembered match, as `matches.json` keeps it. */
interface StoredMatch {
  tmdbId?: string
  kind?: string
}

/** The parts of a cached provider answer a shelf is read from. */
interface StoredMovie {
  vote_average?: number
  genres?: ({ name?: string } | string)[]
}

/** A film's shelf genre: the provider's first, or "" when it named none. */
export function primaryGenre(film: { genres: string[] }) {
  return film.genres[0] || ""
}

export function cleanGenres(value: StoredMovie["genres"]): string[] {
  if (!Array.isArray(value)) return []
  const names = value
    .map((genre) => (typeof genre === "string" ? genre : typeof genre?.name === "string" ? genre.name : ""))
    .map((name) => name.trim())
    .filter(Boolean)
  return [...new Set(names)]
}

/** A rating the provider actually gave: a number in the provider's own 0-10 scale. */
function usableRating(value: unknown) {
  const rating = Number(value)
  return Number.isFinite(rating) && rating > 0 && rating <= 10 ? rating : null
}

/**
 * A small, fast generator seeded from a string.
 *
 * The shelf needs a shuffle both sides of a restart can agree on: `Math.random()` would give one
 * shelf per process, and sorting alone would give one shelf forever. This turns the seed into a
 * stream of numbers, so the same seed always walks the same films in the same order.
 */
function seededRandom(seed: string) {
  let state = 2166136261
  for (let index = 0; index < seed.length; index += 1) {
    state ^= seed.charCodeAt(index)
    state = Math.imul(state, 16777619)
  }
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

/** The pool in the seed's own order - the order the day decides, not the rating. */
function seededOrder<T extends WorthFilm>(films: T[], seed: string): T[] {
  const random = seededRandom(seed)
  const list = [...films]
  for (let index = list.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1))
    const held = list[index]
    list[index] = list[swap]
    list[swap] = held
  }
  return list
}

/**
 * The titles Home should offer: well-rated films and shows, spread across genres and seeded so the
 * selection can turn over without changing while the screen is open.
 *
 * Only titles the provider scored at 7.5 or better are eligible. There is no lower tier to fall
 * back to: an unrated title or a merely average one is not a recommendation. The seed decides the
 * order, and the shelf is taken with at most three titles of any one primary genre. The cap is
 * relaxed only when it would leave the shelf short of what the pool could fill: variety is worth
 * aiming for, but not at the cost of an empty half-row.
 *
 * Titles the caller already has on screen are removed before the shelf is counted, so an exclusion
 * can never be "worth watching" twice; a shelf that falls below five once they are removed is no
 * shelf at all.
 */
export function selectWorth(films: WorthFilm[], options: WorthOptions): WorthSelection {
  const excluded = new Set(options.exclude || [])
  const limit = Math.max(0, Math.min(Math.floor(options.limit ?? WORTH_LIMIT), WORTH_LIMIT))
  const personal = options.personalRatings
  const ownScore = (film: WorthFilm) => {
    const value = personal?.get(film.id)
    return typeof value === "number" && Number.isFinite(value) ? value : null
  }
  // Genres this viewer has loved. The shelf already prefers the loved title itself, but a rating
  // of eight or more should also bring its neighbours forward - especially once the loved title is
  // already on screen and therefore excluded from the row.
  const lovedGenres = new Map<string, number>()
  for (const film of films) {
    const own = ownScore(film)
    if (own == null || own < 8) continue
    film.genres.forEach((genre, index) => {
      const key = genre.toLowerCase()
      lovedGenres.set(key, Math.max(lovedGenres.get(key) || 0, index === 0 ? 2 : 1))
    })
  }
  const genreAffinity = (film: WorthFilm) =>
    Math.max(0, ...film.genres.map((genre) => lovedGenres.get(genre.toLowerCase()) || 0))
  // A title this viewer has scored at four or lower is not a recommendation. The score is not
  // folded into the critic rating: it is a separate signal that removes a title from the shelf.
  const usable = films
    .filter(isRatedTitle)
    .filter((film) => !excluded.has(film.id))
    .filter((film) => {
      const own = ownScore(film)
      return own === null || own > 4
    })
  const pool = usable.filter((film) => film.rating >= WORTH_MIN_RATING)
  if (options.all) {
    const ordered = [...pool].sort((a, b) => {
      const left = ownScore(a) || 0
      const right = ownScore(b) || 0
      return (
        Number(right >= 8) - Number(left >= 8) ||
        genreAffinity(b) - genreAffinity(a) ||
        b.rating - a.rating ||
        a.entry.item.Name.localeCompare(b.entry.item.Name)
      )
    })
    return {
      picks: ordered.map((film) => ({
        entry: film.entry,
        rating: film.rating,
        genre: primaryGenre(film),
        genres: [...film.genres],
      })),
      threshold: pool.length ? WORTH_MIN_RATING : null,
    }
  }
  if (pool.length < WORTH_MIN_ROW || limit < WORTH_MIN_ROW) return { picks: [], threshold: null }
  const ranked = seededOrder(pool, options.seed).sort((a, b) => {
    const left = ownScore(a) || 0
    const right = ownScore(b) || 0
    // A personal score of eight or more puts a title ahead of the rest of this seed's order; a
    // six or seven gets a smaller lift. Both are stable within their own group because the seed
    // already chose the order.
    return (
      Number(right >= 8) - Number(left >= 8) ||
      genreAffinity(b) - genreAffinity(a) ||
      Number(right >= 6) - Number(left >= 6)
    )
  })
  const target = Math.min(limit, ranked.length)
  const spread: RatedWorthFilm[] = []
  const overflow: RatedWorthFilm[] = []
  const perGenre = new Map<string, number>()
  for (const film of ranked) {
    if (spread.length >= target) break
    const genre = primaryGenre(film)
    const key = genre.toLowerCase()
    if (!key) {
      spread.push(film)
      continue
    }
    const used = perGenre.get(key) || 0
    if (used >= WORTH_GENRE_CAP) {
      overflow.push(film)
      continue
    }
    perGenre.set(key, used + 1)
    spread.push(film)
  }
  for (const film of overflow) {
    if (spread.length >= target) break
    spread.push(film)
  }
  return {
    picks: spread.map((film) => ({
      entry: film.entry,
      rating: film.rating,
      genre: primaryGenre(film),
      genres: [...film.genres],
    })),
    threshold: WORTH_MIN_RATING,
  }
}

export function createWorth(options: IndexOptions) {
  const metaDir = path.join(options.cacheDir, "meta")
  const matchesFile = path.join(metaDir, "matches.json")

  let films: WorthFilm[] | null = null
  /** The stamp the current index was built from. */
  let stamp = ""
  let building: Promise<WorthFilm[]> | null = null

  async function readJson<T>(file: string): Promise<T | null> {
    try {
      return JSON.parse(await fs.readFile(file, "utf8")) as T
    } catch {
      return null
    }
  }

  /**
   * What the shelf would be drawn from: when the matches were last written, and when the folder of
   * cached answers last changed. Two `stat`s, so a match made in the dashboard (which rewrites
   * `matches.json`) or a cached answer added or removed (which moves the folder) is noticed without
   * reading a thousand files to look. An answer rewritten in place is not seen by this alone - the
   * server invalidates the index when it refreshes one, exactly as it does for the collections.
   */
  async function cacheStamp() {
    const [matches, folder] = await Promise.all([
      fs.stat(matchesFile).then((stat) => `${stat.mtimeMs}:${stat.size}`, () => "0:0"),
      fs.stat(metaDir).then((stat) => String(stat.mtimeMs), () => "0"),
    ])
    return `${matches}|${folder}`
  }

  async function build(): Promise<WorthFilm[]> {
    const matches = (await readJson<Record<string, StoredMatch>>(matchesFile)) || {}
    const library = options.entries()
    const found: WorthFilm[] = []
    for (const entry of library.values()) {
      const kind: WorthKind | null =
        entry.item.Type === "Movie" ? "Movie" : entry.item.Type === "Series" ? "Series" : null
      if (!kind) continue
      // A title the server has never matched has no provider answer to read, and nothing is looked
      // up for it here: it is neither on the shelf nor a reference for "more like this".
      const match = matches[`${kind === "Movie" ? "movie" : "tv"}:${entry.item.Id}`]
      const tmdbId = String(match?.tmdbId || "")
      if (!tmdbId) continue
      const cached = await readJson<{ value?: StoredMovie }>(
        path.join(metaDir, `${kind === "Movie" ? "movie" : "tv"}-${tmdbId}.json`),
      )
      const rating = usableRating(cached?.value?.vote_average)
      const genres = cleanGenres(cached?.value?.genres)
      // A score with no genres is still worth watching; genres with no score still say what a title
      // is like. An answer that names neither is no answer at all.
      if (rating === null && genres.length === 0) continue
      found.push({ id: entry.item.Id, kind, entry, rating, genres })
    }
    // By id, so a build that reads the same answers hands back the same list however the library
    // map happened to be ordered.
    found.sort((a, b) => a.id.localeCompare(b.id))
    return found
  }

  async function current(): Promise<WorthFilm[]> {
    const seen = await cacheStamp()
    if (films && seen === stamp) return films
    if (!building) {
      // The stamp is taken before the build, so an answer written while it runs lands on the next
      // build rather than halfway through this one.
      const from = seen
      building = build()
        .then((built) => {
          films = built
          stamp = from
          return built
        })
        .finally(() => {
          building = null
        })
    }
    return building
  }

  return {
    index: current,
    /** Forget the shelf: the next question reads the answers on disk again. */
    invalidate: () => {
      films = null
      stamp = ""
    },
    /** What the shelf would be drawn from right now, without asking for a build. */
    peek: (): WorthFilm[] => films || [],
    /**
     * Read the answers in the background, so the first Home screen does not pay for the build.
     * A failed warm is simply a cold index later; nothing waits on it.
     */
    warm: () => {
      void current().catch(() => undefined)
    },
  }
}

export type Worth = ReturnType<typeof createWorth>
