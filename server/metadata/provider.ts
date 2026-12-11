import type {
  ArtworkImage,
  MetaArticle,
  MetaAttribution,
  MetaCandidate,
  MetaCollection,
  MetaCredit,
  MetaDetails,
  MetaEpisode,
  MetaItem,
  MetaKind,
  MetaMatch,
  MetaPerson,
  MetaPersonCredit,
  MetaResult,
  MetaScore,
  MetaTrailer,
} from "../tmdb"

/**
 * The contract every metadata provider implements.
 *
 * Miru's metadata was written against one provider, TMDb. This module separates what the rest of
 * the server needs from how a particular service answers, so a keyless provider can be added later
 * without changing the details pages, the manager or the stores beside the library.
 *
 * Capabilities are declared, never inferred. A provider that cannot supply artwork says so, and a
 * caller must ask before drawing a poster picker or a cast row. The same rule applies to detail
 * fields: "this provider returned no tagline" and "this provider has no taglines" are different
 * facts, and the capability record is where the second one lives.
 *
 * The match model still names TMDb's identifier. Moving persisted matches to a provider-neutral id
 * is a later migration; this phase only wraps the existing client, so existing `matches.json` files
 * and user choices keep working unchanged.
 */

/** Every capability a metadata provider may declare. Keep this list explicit rather than inferred. */
export const METADATA_CAPABILITIES = [
  "movieMetadata",
  "tvMetadata",
  "movieSearch",
  "tvSearch",
  // People are their own subject: a provider can describe the cast of a title without being able
  // to say anything about the people in it, so biographies, portraits and a filmography are a
  // separate promise from "this title has credits".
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
  // A logo is the title's own wordmark rather than a picture of it, and a screen draws it in place
  // of the name in type. It is its own promise: a provider can offer posters and no logos.
  "logos",
  // A season's own poster. "Can show a poster" says nothing about whether a show's seasons are
  // drawn differently from one another, so it is stated separately.
  "seasonArtwork",
  "artworkGalleries",
  "seasons",
  "episodes",
  "episodeSynopsis",
  "episodeRuntime",
  "episodeArtwork",
  // A collection's own record - the prose about a series of films - is a separate answer from any
  // film's: "describes films" says nothing about whether the provider describes the series they
  // belong to, so it is its own promise.
  "collectionOverview",
  "similarTitles",
  "trailers",
  // Phase 3 additions. They are separate capabilities because "can show a plot" and "can find the
  // article it came from" are different promises, and a provider may keep one and not the other.
  "plot",
  "articleSearch",
  "articleIdentification",
  "sourceAttribution",
  "releaseDateVerification",
  // Phase 4 additions, for a television provider that numbers its own episodes and names its own
  // broadcaster. They stay separate from `episodes` and `companies` because "can list episodes"
  // says nothing about air dates or ordering, and a broadcaster is not a production company.
  "networks",
  "episodeAirDates",
  "episodeOrdering",
] as const

export type MetadataCapability = (typeof METADATA_CAPABILITIES)[number]

/** Explicit support for each capability: false means the provider cannot answer that question. */
export type MetadataCapabilities = Readonly<Record<MetadataCapability, boolean>>

/** Who supplied the data, for the attribution a public provider may require. */
export interface ProviderAttribution {
  name: string
  url?: string
  /** Required wording, when the provider's terms specify one. */
  notice?: string
  licence?: string
  licenceUrl?: string
  termsUrl?: string
}

export interface MetadataArtwork {
  posters: ArtworkImage[]
  backdrops: ArtworkImage[]
  /** Title wordmarks, best first. Empty when the provider offers none or does not support them. */
  logos: ArtworkImage[]
}

/**
 * One season, as the provider files it. The number is the provider's own: a provider that calls its
 * specials season zero, or that numbers a split season as two, is reported exactly as it states it
 * and is never remapped onto another provider's numbering.
 */
export interface MetadataSeason {
  number: number
  /** The provider's own season identifier, when it has one. */
  id?: string
  name?: string
  /** The provider's stated episode count for the season, when it gives one. */
  episodeCount?: number
  premiereDate?: string
  endDate?: string
  summary?: string
  /** A source image URL. Reported only; never downloaded or adopted as artwork. */
  image?: string
}

/**
 * Construction options shared by provider adapters. `apiKey` is read lazily so a settings change is
 * picked up without rebuilding the server; keyless providers may ignore it.
 */
export interface MetadataProviderOptions {
  cacheDir: string
  apiKey: () => string
  log: (message: string) => void
  /**
   * Told when the matcher commits to a title by itself, after the match is saved. The manager uses
   * it to download the artwork the title is missing; it must not delay the answer.
   */
  onAutoMatch?: (item: MetaItem, match: MetaMatch) => void
}

/**
 * One metadata service.
 *
 * A provider that does not support a capability should still satisfy the method: return an empty
 * artwork set, no episodes or no details, and mark the capability false. Callers use the
 * capabilities to decide what to show, not the presence of an optional method.
 */
export interface MetadataProvider {
  /** Stable identifier, e.g. `tmdb`. */
  readonly id: string
  /** Human-readable name, e.g. `TMDb`. */
  readonly name: string
  /** Attribution the app may need to display when this provider supplies data. */
  readonly attribution: ProviderAttribution
  /** What this provider can actually answer. */
  readonly capabilities: MetadataCapabilities

  /** Whether the provider has everything it needs (such as an API key) to answer. */
  configured(): boolean

  /** Playable trailers for a matched library title, when the provider supplies them. */
  trailers?(item: MetaItem): Promise<MetaTrailer[]>

  /** Search for candidates the viewer can choose from. */
  search(query: string, kind?: MetaKind): Promise<MetaCandidate[]>

  /** A match already remembered for an item, without asking the provider. */
  knownMatch(item: MetaItem): Promise<MetaMatch | null>

  /** Find a match, saving it when the provider's matcher is confident. */
  match(item: MetaItem): Promise<MetaMatch | null>

  /** Full details for a matched title. `fresh` discards the cached answer first. */
  details(match: MetaMatch, fresh?: boolean): Promise<MetaDetails>

  /** Already-cached details, without a request. Used by the library-wide manager. */
  peek(match: MetaMatch): Promise<MetaDetails | null>

  /** Posters and backdrops, empty when the provider has none or does not support artwork. */
  images(match: MetaMatch): Promise<MetadataArtwork>

  /**
   * A person's own facts and body of work, when the provider knows people. Optional: a provider
   * that only describes titles leaves this out, and a person page says so rather than guessing.
   */
  person?(id: string): Promise<MetaPerson | null>

  /**
   * A collection's own record, by the provider id a film's answer names. Optional: a provider that
   * describes titles but not the series they belong to leaves this out, and a collection page then
   * draws no prose at all rather than prose borrowed from one of its films.
   */
  collection?(id: string): Promise<MetaCollection | null>

  /**
   * One season's own poster, when the provider files artwork per season. Optional: a provider that
   * only knows a title's own poster leaves this out, and callers fall back rather than guessing.
   */
  seasonArtwork?(match: MetaMatch, season: number): Promise<ArtworkImage | null>

  /**
   * Resolve a provider-relative artwork path to the original download URL. This keeps artwork
   * downloading out of the manager, which only knows the path it was given.
   */
  originalArtworkUrl(path: string): string

  /** One season of episodes, keyed `${season}:${episode}`; empty for non-TV providers. */
  seasonEpisodes(match: MetaMatch, season: number): Promise<Record<string, MetaEpisode>>

  /**
   * The seasons a provider knows, when it can list them. Optional: a provider that only answers
   * `seasonEpisodes` simply leaves this out, and callers must not assume it exists.
   */
  seasons?(match: MetaMatch): Promise<MetadataSeason[]>

  /** Refetch a title's details, replacing the cached answer. */
  refresh(match: MetaMatch): Promise<MetaDetails>

  /** Forget every cached answer about a title. */
  forget(match: MetaMatch): Promise<void>

  /** Everything a details page needs, including the configured/match/detail state. */
  forItem(item: MetaItem): Promise<MetaResult>

  /** Remember the viewer's correction. */
  setMatch(item: MetaItem, id: string, kind: MetaKind, title?: string, year?: number): Promise<MetaMatch>

  /** Forget a match so the provider may propose one again. */
  clearMatch(item: MetaItem): Promise<void>

  /** Similar titles, when the capability is true and the provider implements this. */
  similar?(match: MetaMatch): Promise<MetaCandidate[]>
}

/** Build a complete capability record from the list a provider supports. */
export function makeCapabilities(supported: readonly MetadataCapability[]): MetadataCapabilities {
  const enabled = new Set(supported)
  const record = {} as Record<MetadataCapability, boolean>
  for (const capability of METADATA_CAPABILITIES) record[capability] = enabled.has(capability)
  return Object.freeze(record)
}

/** Whether a provider supports a capability. Callers must use this rather than guessing. */
export function hasCapability(provider: Pick<MetadataProvider, "capabilities">, capability: MetadataCapability) {
  return provider.capabilities[capability] === true
}

export type {
  ArtworkImage,
  MetaArticle,
  MetaAttribution,
  MetaCandidate,
  MetaCollection,
  MetaCredit,
  MetaDetails,
  MetaEpisode,
  MetaItem,
  MetaKind,
  MetaMatch,
  MetaPerson,
  MetaPersonCredit,
  MetaResult,
  MetaScore,
  MetaTrailer,
}
