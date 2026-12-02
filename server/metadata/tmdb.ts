import { createMetadata, IMAGE } from "../tmdb"
import {
  makeCapabilities,
  type MetadataProvider,
  type MetadataProviderOptions,
  type MetadataCapability,
} from "./provider"

/**
 * TMDb as a provider.
 *
 * This is a wrapper, not a rewrite: `createMetadata` remains the implementation, with its cache,
 * pacing, match scoring, persisted matches and response mapping untouched. The wrapper adds only
 * the provider identity, its declared capabilities, attribution and the one provider-specific URL
 * rule the manager used to import directly.
 */

/** What the existing TMDb client can actually answer. Similar titles are not implemented yet. */
export const TMDB_CAPABILITIES: readonly MetadataCapability[] = [
  "movieMetadata",
  "tvMetadata",
  "movieSearch",
  "tvSearch",
  "people",
  "cast",
  "castCharacters",
  "castPortraits",
  "crew",
  "directors",
  "writers",
  "producers",
  "synopsis",
  "tagline",
  "releaseDate",
  "runtime",
  "status",
  "genres",
  "countries",
  "languages",
  "companies",
  "ratings",
  "voteCounts",
  "certification",
  "posters",
  "backdrops",
  "logos",
  "seasonArtwork",
  "artworkGalleries",
  "seasons",
  "episodes",
  "episodeSynopsis",
  "episodeRuntime",
  "episodeArtwork",
  "trailers",
  // The prose about a series of films, from the collection's own record. A film's answer names
  // its collection but does not describe it; TMDb describes it at `/collection/{id}`.
  "collectionOverview",
]

export function createTmdbProvider(options: MetadataProviderOptions): MetadataProvider {
  const client = createMetadata(options)
  return {
    // The client's methods are closures, so spreading them keeps their behaviour and their cache.
    ...client,
    id: "tmdb",
    name: "TMDb",
    attribution: {
      name: "The Movie Database (TMDb)",
      url: "https://www.themoviedb.org/",
      notice: "This product uses the TMDB API but is not endorsed or certified by TMDB.",
      termsUrl: "https://www.themoviedb.org/api-terms-of-use",
    },
    capabilities: makeCapabilities(TMDB_CAPABILITIES),
    originalArtworkUrl: (path: string) => `${IMAGE}/original${path}`,
  }
}
