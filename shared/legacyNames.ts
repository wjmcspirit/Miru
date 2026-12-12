/**
 * The only file that spells the product's earlier names.
 *
 * TUVO used to be called Miru (and before that Mirufin). Everything visible and everything the code
 * names itself is TUVO now, but a few strings are not names at all - they are values that already
 * exist on viewers' devices and servers, and changing them would silently reset what those hold:
 *
 *  - the seeds that user, library, collection and channel ids are hashed from (a new seed is a new
 *    id, so favourites, watch history and saved rows would stop matching);
 *  - the places an older install kept its settings, which are read once and moved;
 *  - the old environment-variable prefix, the old request prefix and the old saved-key prefix, all
 *    still understood so an update never locks anyone out.
 *
 * Nothing else in the code base should mention an earlier name.
 */

/** Hash seeds. These keep the ids that were already handed out; do not "rename" them. */
export const ID_SEEDS = {
  user: "miru-user:",
  server: "miru-server:",
  movieLibrary: "miru:library:movies",
  showLibrary: "miru:library:shows",
  collectionsLibrary: "miru:library:collections",
  collection: "miru:collection:",
  liveChannel: "miru-live:",
  liveProgram: "miru-program:",
} as const

/** Prefixes an older build used for the same things. */
export const LEGACY_PREFIX = {
  /** Saved browser keys: `miru.token` is now `tuvo.token`. */
  storageKey: "miru.",
  /** The sign-in cookie that names the server. */
  serverCookie: "miru_server",
  /** The server's own routes: `/miru/meta/...` is now `/tuvo/meta/...`. */
  route: "/miru/",
  /** Environment variables: `MIRU_PORT` is now `TUVO_PORT`. */
  env: "MIRU_",
} as const

/** Where an older server kept its settings, newest first. */
export const LEGACY_HOME_FOLDERS = ["Miru", "Mirufin"] as const

/** Default names an older server was set up with. Only these exact defaults are renamed. */
export const LEGACY_SERVER_NAMES = ["Miru", "Miru Server"] as const
/** What an older Windows sign-in entry was called. */
export const LEGACY_STARTUP_NAMES = ["Miru Server", "Mirufin Server"] as const
