import type {
  MetaArticle,
  MetaAttribution,
  MetaCandidate,
  MetaCredit,
  MetaDetails,
  MetaEpisode,
  MetaItem,
  MetaMatch,
  MetadataCapabilities,
  MetadataProvider,
  MetadataSeason,
  MetaResult,
  ProviderAttribution,
} from "./provider"

/**
 * A read-only comparison for evaluating a shadow provider.
 *
 * The primary provider is only asked what it has already remembered and cached. It is never asked
 * to match or fetch anything, so opening a shadow comparison cannot create a TMDb match, change
 * artwork, or write into the existing metadata stores. The shadow provider owns its own cache and
 * match store under `cacheDir/wikidata`.
 */

export interface ShadowFieldComparison {
  primary?: unknown
  shadow?: unknown
  same: boolean
}

export interface ShadowProviderSummary {
  id: string
  name: string
  attribution: ProviderAttribution
  capabilities: MetadataCapabilities
}

export interface ShadowComparison {
  item: { id: string; name?: string; type?: string; year?: number }
  providers: { primary: ShadowProviderSummary; shadow: ShadowProviderSummary }
  primary: { match: MetaMatch | null; cachedDetails: MetaDetails | null }
  shadow: MetaResult & { wikidataId: string | null; candidates: MetaCandidate[] }
  comparison: Record<string, ShadowFieldComparison>
}

const FIELDS: (keyof MetaDetails)[] = [
  "originalTitle",
  "releaseDate",
  "runtime",
  "genres",
  "countries",
  "languages",
  "companies",
  "directors",
  "writers",
  "producers",
  "cast",
  "certification",
  "rating",
  "externalIds",
]

function summary(provider: MetadataProvider): ShadowProviderSummary {
  return {
    id: provider.id,
    name: provider.name,
    attribution: provider.attribution,
    capabilities: provider.capabilities,
  }
}

function sameValue(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right)
}

export async function compareShadow(
  item: MetaItem,
  primary: MetadataProvider,
  shadow: MetadataProvider,
): Promise<ShadowComparison> {
  // No `match()` and no `details()` here: only the stored TMDb match and an already-cached answer.
  const primaryMatch = await primary.knownMatch(item).catch(() => null)
  const primaryDetails = primaryMatch ? await primary.peek(primaryMatch).catch(() => null) : null

  const shadowResult = await shadow.forItem(item)
  const candidates = shadowResult.match ? [] : await shadow.search(item.Name || "", shadowResult.kind).catch(() => [])

  const comparison: Record<string, ShadowFieldComparison> = {}
  for (const field of FIELDS) {
    const left = primaryDetails?.[field]
    const right = shadowResult.details?.[field]
    comparison[field] = { primary: left, shadow: right, same: sameValue(left, right) }
  }

  return {
    item: { id: item.Id, name: item.Name, type: item.Type, year: item.ProductionYear },
    providers: { primary: summary(primary), shadow: summary(shadow) },
    primary: { match: primaryMatch, cachedDetails: primaryDetails },
    shadow: {
      ...shadowResult,
      wikidataId: shadowResult.match?.tmdbId || null,
      candidates,
    },
    comparison,
  }
}

/**
 * A read-only comparison for evaluating TVmaze against the television metadata MIRU already has.
 *
 * As with the other comparisons, the primary provider is only asked what it has already remembered
 * and cached: no `match()`, no `details()`, therefore no TMDb request and no new match. TVmaze's own
 * answers are fetched normally, because they are this provider's to fetch.
 *
 * Episodes are compared with care about what a difference means. Season and episode numbers, orders
 * and counts are each provider's own; TVmaze files specials as their own episodes and TMDb does not,
 * and a split season is numbered differently by both. A difference here is reported as a difference,
 * never as either provider being wrong.
 */
export interface TvmazeSeasonComparison {
  season: number
  /** TMDb's count for that season, when its episodes are cached; null when they are not. */
  primary: number | null
  tvmaze: number
}

export interface TvmazeShadowComparison {
  item: { id: string; name?: string; type?: string; year?: number }
  providers: { primary: ShadowProviderSummary; provider: ShadowProviderSummary }
  primary: { match: MetaMatch | null; cachedDetails: MetaDetails | null }
  tvmaze: {
    match: MetaMatch | null
    candidates: MetaCandidate[]
    series: {
      title: string | null
      url: string | null
      homepage: string | null
      premiered: string | null
      ended: string | null
      status: string | null
      runtime: number | null
      genres: string[]
      networks: string[]
      countries: string[]
      languages: string[]
      rating: number | null
      ratingSource: string | null
      externalIds: Record<string, string>
      overviewAvailable: boolean
      /** Reported for evaluation only. Nothing here is downloaded, cached or displayed. */
      imageUrls: string[]
      matchConfidence: number | null
    }
    cast: { count: number; characters: number; credits: MetaCredit[] }
    crew: { directors: string[]; writers: string[]; producers: string[] }
    seasons: MetadataSeason[]
    episodes: {
      total: number
      summarised: number
      withRuntime: number
      withAirDate: number
      specials: number
      bySeason: { season: number; count: number }[]
      /** The first few episodes, with the keys this provider numbers them by. */
      numbering: { key: string; title: string | null; airDate: string | null }[]
    }
  }
  comparison: {
    series: Record<string, ShadowFieldComparison>
    cast: {
      primaryCached: boolean
      primary: number | null
      tvmaze: number
      shared: number
      onlyPrimary: string[]
      onlyTvmaze: string[]
    }
    episodes: {
      primaryCached: boolean
      primaryTotal: number | null
      tvmazeTotal: number
      bySeason: TvmazeSeasonComparison[]
      /** Why a numbering difference is not a verdict on either provider. */
      note: string
    }
  }
}

const NUMBERING_NOTE =
  "Season and episode numbers, order and counts are each provider's own. TVmaze files specials as " +
  "episodes of their own and TMDb may not; a split season is numbered differently by both. A " +
  "difference here is not evidence that either provider is wrong, and MIRU never remaps one onto the " +
  "other."

function lowerNames(cast?: MetaCredit[]) {
  return new Set((cast || []).map((credit) => credit.name.trim().toLowerCase()).filter(Boolean))
}

/** The season numbers present in an episode map keyed `${season}:${episode}`. */
function seasonCounts(episodeMap?: Record<string, MetaEpisode>) {
  const counts = new Map<number, number>()
  for (const key of Object.keys(episodeMap || {})) {
    const season = Number(key.split(":")[0])
    if (!Number.isFinite(season)) continue
    counts.set(season, (counts.get(season) || 0) + 1)
  }
  return counts
}

export async function compareTvmazeShadow(
  item: MetaItem,
  primary: MetadataProvider,
  shadow: MetadataProvider,
): Promise<TvmazeShadowComparison> {
  const primaryMatch = await primary.knownMatch(item).catch(() => null)
  const primaryDetails = primaryMatch ? await primary.peek(primaryMatch).catch(() => null) : null

  const result = await shadow.forItem(item)
  const details = result.details
  const candidates = result.match ? [] : await shadow.search(item.Name || "", result.kind).catch(() => [])

  const seasons = result.match ? (await shadow.seasons?.(result.match).catch(() => [])) || [] : []
  const episodeRows: { season: number; key: string; episode: MetaEpisode }[] = []
  for (const season of seasons) {
    const map = await shadow.seasonEpisodes(result.match!, season.number).catch(() => ({} as Record<string, MetaEpisode>))
    for (const [key, episode] of Object.entries(map)) episodeRows.push({ season: season.number, key, episode })
  }

  const bySeason = new Map<number, number>()
  for (const row of episodeRows) bySeason.set(row.season, (bySeason.get(row.season) || 0) + 1)
  const summarised = episodeRows.filter((row) => Boolean(row.episode.overview)).length
  const withRuntime = episodeRows.filter((row) => typeof row.episode.runtime === "number").length
  const withAirDate = episodeRows.filter((row) => Boolean(row.episode.airDate)).length
  const specials = episodeRows.filter((row) => /special/i.test(row.episode.type || "")).length

  const primaryEpisodes = primaryDetails?.episodeMap
  const primaryCounts = seasonCounts(primaryEpisodes)
  const primaryTotal = primaryEpisodes ? Object.keys(primaryEpisodes).length : null

  const primaryCast = lowerNames(primaryDetails?.cast)
  const tvmazeCast = lowerNames(details?.cast)
  const shared = [...tvmazeCast].filter((name) => primaryCast.has(name)).length

  const same = (left: unknown, right: unknown) => sameValue(left, right)
  const series: Record<string, ShadowFieldComparison> = {
    overview: { primary: primaryDetails?.overview, shadow: details?.overview, same: same(primaryDetails?.overview, details?.overview) },
    status: { primary: primaryDetails?.status, shadow: details?.status, same: same(primaryDetails?.status, details?.status) },
    genres: { primary: primaryDetails?.genres, shadow: details?.genres, same: same(primaryDetails?.genres, details?.genres) },
    runtime: { primary: primaryDetails?.runtime, shadow: details?.runtime, same: same(primaryDetails?.runtime, details?.runtime) },
    rating: { primary: primaryDetails?.rating, shadow: details?.rating, same: same(primaryDetails?.rating, details?.rating) },
    releaseDate: {
      primary: primaryDetails?.releaseDate,
      shadow: details?.releaseDate,
      same: same(primaryDetails?.releaseDate, details?.releaseDate),
    },
    endDate: { primary: primaryDetails?.endDate, shadow: details?.endDate, same: same(primaryDetails?.endDate, details?.endDate) },
    // TMDb reports production companies rather than broadcasters, so this is normally absent on the
    // primary side: that is missing data, not a disagreement.
    networks: { primary: primaryDetails?.networks, shadow: details?.networks, same: same(primaryDetails?.networks, details?.networks) },
    externalIds: {
      primary: primaryDetails?.externalIds,
      shadow: details?.externalIds,
      same: same(primaryDetails?.externalIds, details?.externalIds),
    },
  }

  const seasonRows: TvmazeSeasonComparison[] = seasons.map((season) => ({
    season: season.number,
    primary: primaryEpisodes ? primaryCounts.get(season.number) || 0 : null,
    tvmaze: bySeason.get(season.number) || 0,
  }))

  return {
    item: { id: item.Id, name: item.Name, type: item.Type, year: item.ProductionYear },
    providers: { primary: summary(primary), provider: summary(shadow) },
    primary: { match: primaryMatch, cachedDetails: primaryDetails },
    tvmaze: {
      match: result.match,
      candidates,
      series: {
        title: result.match?.title || null,
        url: result.match ? `https://www.tvmaze.com/shows/${result.match.tmdbId}` : null,
        homepage: details?.homepage || null,
        premiered: details?.releaseDate || null,
        ended: details?.endDate || null,
        status: details?.status || null,
        runtime: details?.runtime ?? null,
        genres: details?.genres || [],
        networks: details?.networks || [],
        countries: details?.countries || [],
        languages: details?.languages || [],
        rating: details?.rating ?? null,
        ratingSource: details?.ratingSource || null,
        externalIds: details?.externalIds || {},
        overviewAvailable: Boolean(details?.overview),
        imageUrls: details?.sourceImages || [],
        matchConfidence: details?.matchConfidence ?? null,
      },
      cast: {
        count: details?.cast?.length || 0,
        characters: (details?.cast || []).filter((credit) => Boolean(credit.role)).length,
        credits: details?.cast || [],
      },
      crew: {
        directors: details?.directors || [],
        writers: details?.writers || [],
        producers: details?.producers || [],
      },
      seasons,
      episodes: {
        total: episodeRows.length,
        summarised,
        withRuntime,
        withAirDate,
        specials,
        bySeason: [...bySeason.entries()].sort((a, b) => a[0] - b[0]).map(([season, count]) => ({ season, count })),
        numbering: episodeRows.slice(0, 8).map((row) => ({
          key: row.key,
          title: row.episode.name || null,
          airDate: row.episode.airDate || null,
        })),
      },
    },
    comparison: {
      series,
      cast: {
        primaryCached: Boolean(primaryDetails),
        primary: primaryDetails ? (primaryDetails.cast?.length ?? null) : null,
        tvmaze: details?.cast?.length || 0,
        shared,
        onlyPrimary: [...primaryCast].filter((name) => !tvmazeCast.has(name)),
        onlyTvmaze: [...tvmazeCast].filter((name) => !primaryCast.has(name)),
      },
      episodes: {
        primaryCached: Boolean(primaryEpisodes),
        primaryTotal,
        tvmazeTotal: episodeRows.length,
        bySeason: seasonRows,
        note: NUMBERING_NOTE,
      },
    },
  }
}

/**
 * A read-only comparison for evaluating Wikipedia's prose against the synopsis MIRU already shows.
 *
 * Like `compareShadow`, the primary provider is only asked what it has already remembered and
 * cached: no `match()`, no `details()`, therefore no TMDb request and no new match. The Wikipedia
 * side owns its own cache and match store under `cacheDir/wikipedia`, and its text is reported as
 * `synopsis`/`plot` rather than `overview`, so the two sources can never be confused.
 */
export interface WikipediaShadowComparison {
  item: { id: string; name?: string; type?: string; year?: number }
  providers: { primary: ShadowProviderSummary; provider: ShadowProviderSummary }
  primary: { match: MetaMatch | null; synopsis: string | null; cached: boolean }
  wikipedia: {
    match: MetaMatch | null
    candidates: MetaCandidate[]
    articleTitle: string | null
    articleUrl: string | null
    wikidataId: string | null
    synopsis: string | null
    plot: string | null
    /** The section the plot text came from, e.g. `Plot`. */
    plotHeading: string | null
    /** Whether the source supplied a summary or a plot section at all. */
    hasSummary: boolean
    hasPlot: boolean
    releaseYear: number | null
    /** Whether the article's year agrees with the library's; null when either is unknown. */
    yearVerified: boolean | null
    confidence: number | null
    attribution: MetaAttribution | null
  }
  comparison: Record<string, ShadowFieldComparison>
}

function yearFrom(value?: string) {
  const match = /^(\d{4})/.exec(value || "")
  return match ? Number(match[1]) : undefined
}

export async function compareWikipediaShadow(
  item: MetaItem,
  primary: MetadataProvider,
  shadow: MetadataProvider,
): Promise<WikipediaShadowComparison> {
  const primaryMatch = await primary.knownMatch(item).catch(() => null)
  const primaryDetails = primaryMatch ? await primary.peek(primaryMatch).catch(() => null) : null

  const result = await shadow.forItem(item)
  const candidates = result.match ? [] : await shadow.search(item.Name || "", result.kind).catch(() => [])

  const details = result.details
  const article: MetaArticle | null = details?.article || null
  const releaseYear = yearFrom(details?.releaseDate)
  const wantedYear = item.ProductionYear || yearFrom(item.PremiereDate)
  const yearVerified = releaseYear && wantedYear ? Math.abs(releaseYear - wantedYear) <= 1 : null
  const primarySynopsis = primaryDetails?.overview
  const comparison: Record<string, ShadowFieldComparison> = {
    synopsis: {
      primary: primarySynopsis,
      shadow: details?.synopsis,
      same: sameValue(primarySynopsis, details?.synopsis),
    },
    plot: { primary: primaryDetails?.plot, shadow: details?.plot, same: sameValue(primaryDetails?.plot, details?.plot) },
    releaseDate: {
      primary: primaryDetails?.releaseDate,
      shadow: details?.releaseDate,
      same: sameValue(primaryDetails?.releaseDate, details?.releaseDate),
    },
  }

  return {
    item: { id: item.Id, name: item.Name, type: item.Type, year: item.ProductionYear },
    providers: { primary: summary(primary), provider: summary(shadow) },
    primary: { match: primaryMatch, synopsis: primarySynopsis || null, cached: Boolean(primaryDetails) },
    wikipedia: {
      match: result.match,
      candidates,
      articleTitle: article?.title || null,
      articleUrl: article?.url || null,
      wikidataId: article?.wikidataId || null,
      synopsis: details?.synopsis || null,
      plot: details?.plot || null,
      plotHeading: article?.plotHeading || null,
      hasSummary: Boolean(details?.synopsis),
      hasPlot: Boolean(details?.plot),
      releaseYear: releaseYear ?? null,
      yearVerified,
      confidence: details?.matchConfidence ?? null,
      attribution: article?.attribution || null,
    },
    comparison,
  }
}
