import type { MetadataProvider, MetadataProviderOptions } from "./provider"
import { createTmdbProvider } from "./tmdb"

/**
 * Provider selection.
 *
 * The primary factory still registers only TMDb. Phase 2 exports a separate Wikidata provider for
 * backend shadow evaluation; it is never passed to the pages, the manager or the existing stores.
 */
export function createMetadataProvider(options: MetadataProviderOptions): MetadataProvider {
  return createTmdbProvider(options)
}

export { createTmdbProvider, TMDB_CAPABILITIES } from "./tmdb"
export { createWikidataProvider, WIKIDATA_CAPABILITIES } from "./wikidata"
export { createWikipediaProvider, WIKIPEDIA_CAPABILITIES, LICENCE_NOTICE } from "./wikipedia"
export { createTvmazeProvider, TVMAZE_CAPABILITIES } from "./tvmaze"
export { compareShadow, compareTvmazeShadow, compareWikipediaShadow } from "./shadow"
export { hasCapability, makeCapabilities, METADATA_CAPABILITIES } from "./provider"
export type {
  ShadowComparison,
  ShadowFieldComparison,
  ShadowProviderSummary,
  TvmazeShadowComparison,
  WikipediaShadowComparison,
} from "./shadow"
export type { WikidataEntity } from "./wikidata"
export type { ArticleIdentification, ArticleTarget, WikipediaCandidate } from "./wikipedia"
export type { TvmazeCrewEntry, TvmazeEpisode, TvmazeSeason, TvmazeShow } from "./tvmaze"
export type {
  ArtworkImage,
  MetaArticle,
  MetaAttribution,
  MetadataArtwork,
  MetadataCapabilities,
  MetadataCapability,
  MetadataProvider,
  MetadataProviderOptions,
  MetadataSeason,
  MetaCandidate,
  MetaCollection,
  MetaDetails,
  MetaEpisode,
  MetaItem,
  MetaKind,
  MetaMatch,
  MetaResult,
  MetaScore,
  ProviderAttribution,
} from "./provider"
