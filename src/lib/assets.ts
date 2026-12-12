/**
 * The app's own artwork, marked with the build that shipped it.
 *
 * The server hands images out with a ten-minute cache, which is right for posters and backdrops
 * that never change but wrong for a logo that a new build replaces: a viewer would keep seeing the
 * old artwork until the cache expired. The marker is different for every build, so the browser
 * asks for the new file as soon as it is served.
 */
export const LOGO_SRC = `/tuvo-lockup.png?v=${__BUILD_ID__}`
/** The mark alone: the collapsed rail has room for the icon, not the wordmark. */
export const MARK_SRC = `/tuvo-mark.png?v=${__BUILD_ID__}`
