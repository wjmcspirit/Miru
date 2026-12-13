/**
 * The app's own artwork, marked with the build that shipped it. Both pictures are the supplied TUVO
 * logo files, byte for byte (public/brand/supplied): they are only ever scaled, never redrawn,
 * recoloured or given a tagline.
 *
 * The server hands images out with a ten-minute cache, which is right for posters and backdrops
 * that never change but wrong for a logo that a new build replaces: a viewer would keep seeing the
 * old artwork until the cache expired. The marker is different for every build, so the browser
 * asks for the new file as soon as it is served.
 */
export const LOGO_SRC = `/brand/supplied/tuvo-logo-wide.png?v=${__BUILD_ID__}`
/** The ribbon icon alone, with no text: the compact header and the profile placeholders. */
export const MARK_SRC = `/brand/supplied/tuvo-logo-icon.png?v=${__BUILD_ID__}`
