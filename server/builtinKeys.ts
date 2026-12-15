/**
 * Keys that ship inside TUVO so a new install shows posters, summaries and ratings with no sign-ups.
 *
 * THESE ARE EMPTY ON PURPOSE. The real keys are never committed. A release build fills them in
 * from the build machine's environment (TUVO_BUILTIN_TMDB_KEY, TUVO_BUILTIN_FANART_KEY) at bundle
 * time. Until then the server works exactly as before: it uses the key saved in the dashboard.
 *
 * Order of use: environment variable, then a key saved in the dashboard, then the built-in key.
 * A key someone pastes in the dashboard always wins over the built-in one.
 */
declare const __TUVO_BUILTIN_TMDB_KEY__: string | undefined
declare const __TUVO_BUILTIN_FANART_KEY__: string | undefined

export const BUILTIN_TMDB_KEY: string = typeof __TUVO_BUILTIN_TMDB_KEY__ === "string" ? __TUVO_BUILTIN_TMDB_KEY__ : ""
export const BUILTIN_FANART_KEY: string =
  typeof __TUVO_BUILTIN_FANART_KEY__ === "string" ? __TUVO_BUILTIN_FANART_KEY__ : ""
