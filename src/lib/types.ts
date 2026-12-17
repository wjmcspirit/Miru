export interface UserData {
  PlaybackPositionTicks?: number
  PlayedPercentage?: number
  Played?: boolean
  IsFavorite?: boolean
  UnplayedItemCount?: number
  PlayCount?: number
  LastPlayedDate?: string
  /** This account's own score, 0.5-10. */
  Rating?: number
}

export interface MediaStream {
  Index?: number
  Type?: "Video" | "Audio" | "Subtitle" | string
  Codec?: string
  Language?: string
  DisplayTitle?: string
  Title?: string
  IsDefault?: boolean
  IsForced?: boolean
  IsExternal?: boolean
  IsHearingImpaired?: boolean
  BitDepth?: number
  BitRate?: number
  VideoRange?: string
  VideoRangeType?: string
  VideoDoViTitle?: string
  Profile?: string
  Level?: number
  AverageFrameRate?: number
  Width?: number
  Height?: number
  IsInterlaced?: boolean
  ColorSpace?: string
  ColorTransfer?: string
  ColorPrimaries?: string
  PixelFormat?: string
  Channels?: number
  ChannelLayout?: string
  SampleRate?: number
  DeliveryMethod?: string
  DeliveryUrl?: string
  IsTextSubtitleStream?: boolean
}

export interface MediaSource {
  Id: string
  /** Tuner or file path from Jellyfin (often `/LiveTv/LiveStreamFiles/...` for live TV). */
  Path?: string
  Container?: string
  Size?: number
  SupportsDirectPlay?: boolean
  SupportsDirectStream?: boolean
  SupportsTranscoding?: boolean
  TranscodingUrl?: string | null
  DirectStreamUrl?: string | null
  Bitrate?: number
  DefaultAudioStreamIndex?: number
  DefaultSubtitleStreamIndex?: number
  MediaStreams?: MediaStream[]
  RunTimeTicks?: number
  LiveStreamId?: string
  RequiresOpening?: boolean
  OpenToken?: string
  TranscodingSubProtocol?: string
  TranscodingContainer?: string
}

export interface Chapter {
  Name?: string
  StartPositionTicks?: number
}

export interface Person {
  Id?: string
  Name?: string
  Role?: string
  Type?: string
  PrimaryImageTag?: string
}

export interface TrickplayInfo {
  Width: number
  Height: number
  TileWidth: number
  TileHeight: number
  ThumbnailCount: number
  Interval: number
  Bandwidth?: number
}

export interface MediaSegment {
  Id?: string
  ItemId?: string
  Type?: string
  StartTicks?: number
  EndTicks?: number
}

export type SegmentType = "Intro" | "Outro" | "Recap" | "Preview" | "Commercial"
export type SkipMode = "ask" | "auto" | "off"

/** What happens when a title ends. */
export type RepeatMode = "none" | "one" | "all"

/** How the picture is fitted to the screen. */
export type AspectMode = "auto" | "fit" | "fill" | "original" | "16:9"

export interface Item {
  Id: string
  Name?: string
  Type?: string
  MediaType?: string
  Overview?: string
  /** Episode title from an XMLTV programme's <sub-title> field. */
  EpisodeTitle?: string
  ProductionYear?: number
  PremiereDate?: string
  DateCreated?: string
  DateLastMediaAdded?: string
  EndDate?: string
  RunTimeTicks?: number
  CommunityRating?: number
  CriticRating?: number
  /** The signed-in viewer's own score, when one is set. */
  UserRating?: number
  /** The mean of every Tuvo account that has rated this title. */
  ServerAverageRating?: number
  ServerRatingCount?: number
  OfficialRating?: string
  ImageTags?: Record<string, string>
  /** Jellyfin provider identifiers (Tmdb, Imdb, Tvdb, ...) used to match external titles. */
  ProviderIds?: Record<string, string>
  PrimaryImageAspectRatio?: number
  BackdropImageTags?: string[]
  ParentBackdropItemId?: string
  ParentBackdropImageTags?: string[]
  ParentLogoItemId?: string
  ParentLogoImageTag?: string
  ParentThumbItemId?: string
  ParentThumbImageTag?: string
  Trickplay?: Record<string, Record<string, TrickplayInfo>>
  SeriesName?: string
  SeriesId?: string
  SeasonId?: string
  ChannelId?: string
  ChannelName?: string
  /** The channel's dial position, as the tuner lists it (guide channels carry it). */
  ChannelNumber?: string
  /** A guide listing's own season and episode numbers, where the tuner supplies them. */
  SeasonNumber?: number
  EpisodeNumber?: number
  StartDate?: string
  ParentId?: string
  SeasonName?: string
  IndexNumber?: number
  ParentIndexNumber?: number
  ChildCount?: number
  RecursiveItemCount?: number
  CollectionType?: string
  UserData?: UserData
  Status?: string
  ExtraType?: string
  Genres?: string[]
  GenreItems?: { Id?: string; Name?: string }[]
  People?: Person[]
  /** Guest stars for this one episode. */
  EpisodeCast?: { name: string; role?: string; photo?: string; personId?: string }[]
  Studios?: { Id?: string; Name?: string }[]
  Taglines?: string[]
  RemoteTrailers?: { Name?: string; Url?: string }[]
  LocalTrailerCount?: number
  MediaSources?: MediaSource[]
  MediaStreams?: MediaStream[]
  Chapters?: Chapter[]
  SeriesPrimaryImageTag?: string
  AlbumId?: string
  Album?: string
  AlbumPrimaryImageTag?: string
  Artists?: string[]
  HasPassword?: boolean
  PrimaryImageTag?: string
}

export interface ItemList {
  Items: Item[]
  TotalRecordCount?: number
}

/**
 * The viewer's favorites: every title they have hearted, and whether the server could answer for
 * the people among them. See `api.favorites`.
 */
export interface Favorites {
  Items: Item[]
  people: boolean
}

export interface PublicUser {
  Id: string
  Name: string
  HasPassword: boolean
  /** True for the server's owner: the one profile that may change matches and artwork. */
  IsOwner?: boolean
  PrimaryImageTag?: string
}

export interface AuthResult {
  AccessToken: string
  User: { Id: string; Name: string }
  ServerId?: string
}

export interface PublicInfo {
  ServerName?: string
  /** What the server calls itself; another product answering the same protocol says Jellyfin. */
  ProductName?: string
  Version?: string
  Id?: string
  LocalAddress?: string
}

export interface PlaybackInfo {
  PlaySessionId?: string
  MediaSources?: MediaSource[]
  ErrorCode?: string
}

export interface LiveStreamResponse {
  MediaSource?: MediaSource
}

export type HomeCardStyle = "poster" | "landscape"
export type HomeCardSize = "small" | "medium" | "large"

/**
 * How Home opens. `cinema` gives the featured title the top of the screen and the rows follow it;
 * `compact` starts at the rows, so one more of them fits above the fold. The two are the same
 * screen composed two ways, not two screens: every row, shape and size setting stays in force.
 */
export type HomeStyle = "cinema" | "compact"

/** How much room Home puts between its rows, and how tightly a strip is packed. */
export type HomeDensity = "comfortable" | "compact"

/** Which scores are drawn with a title. "both" is what Tuvo has always shown. */
export type RatingsDisplay = "both" | "community" | "critic" | "none"

/** The codec the server should use when it has to transcode for this device. */
export type TranscodeCodec = "auto" | "hevc" | "h264"

/** One entry in the navigation rail: a library, Home or Favorites (see `HOME_NAV_ID`), and whether the rail shows it. */
export interface NavItemSetting {
  id: string
  visible: boolean
}

export interface HomeRowSetting {
  id: string
  visible: boolean
  style: HomeCardStyle
  /**
   * The row's own poster size, when the viewer chose one for that row. A row without it follows
   * `Preferences.posterSize`, which is what every other screen draws with.
   */
  size?: HomeCardSize
}

/**
 * What one library's toolbar remembers between visits: the sort the Sort menu applied, the
 * direction it toggles, the Filter menu's choice, and the A-Z letter a title-sorted library
 * is showing. One of these is kept per library, so a choice made in Movies is never forced
 * on the TV library, and the entry for a library is written only when the viewer changes it.
 */
export interface LibraryView {
  sort: string
  order: "Ascending" | "Descending"
  filter: string
  letter: string
}

export type ManageView = "grid" | "list"

export interface Preferences {
  showTitles: boolean
  preferLogos: boolean
  ratings: RatingsDisplay
  showClock: boolean
  signInAutomatically: boolean
  themeMusic: boolean
  pauseWithOneClick: boolean
  /** Whether an episode carries on to the next one when it ends. */
  autoplayNext: boolean
  /** What to do when any title ends: stop, repeat it, or play the run again. */
  repeat: RepeatMode
  /** How the picture is fitted to the screen. */
  aspect: AspectMode
  resumeRewind: number
  skipBack: number
  skipForward: number
  cinemaMode: boolean
  screensaverMinutes: number
  screensaverSeconds: number
  maxBitrate: number
  /** Which codec a transcode should produce, when this device can decode it. */
  transcodeCodec: TranscodeCodec
  /** Let Auto use H.265 for a remote stream, where the bitrate saving matters most. */
  remoteHevc: boolean
  /**
   * Hand Dolby sound to a soundbar or receiver untouched instead of decoding it on this device.
   * Off by default: on some televisions passing it through freezes the picture after a seek.
   */
  surroundPassthrough: boolean
  skip: Record<SegmentType, SkipMode>
  subtitleSize: "small" | "medium" | "large"
  subtitleRaise: number
  showHero: boolean
  /**
   * The shape of Home's top. Kept apart from `showHero`: the featured title is one thing to turn
   * off for a while, and the layout is another thing to choose once.
   */
  homeStyle: HomeStyle
  /** Roomy rows, or one more of them on the screen. */
  density: HomeDensity
  /**
   * How long the featured title holds before the hero turns to the next one, in seconds.
   *
   * It is one beat for every screen that features a title - Home, the library screens and Favorites
   * draw the same hero - and the factory value is the 15 seconds `HERO_DWELL_MS` has always been.
   */
  heroInterval: number
  homeRows: HomeRowSetting[]
  navItems: NavItemSetting[]
  libraryStyle: HomeCardStyle
  /**
   * The shape of the Continue watching cards. Landscape is the wide title card or backdrop;
   * poster is the owner's 2:3 poster. It is Home's own setting, independent of the other rows.
   */
  continueStyle: HomeCardStyle
  /**
   * How the Metadata screen lays its titles out: a wall of posters to read at a glance, or the
   * compact rows that keep every action beside its title. Saved with the rest of the preferences,
   * so the screen opens the way the viewer last left it.
   */
  manageView: ManageView
  /**
   * THE poster and artwork size: what every grid and every row that has not been sized for itself
   * draws with. One value for the whole app, saved with the rest of the preferences, so a viewer
   * who chooses Small or Large keeps it on every screen until they choose another.
   */
  posterSize: HomeCardSize
  libraryViews: Record<string, LibraryView>
}
