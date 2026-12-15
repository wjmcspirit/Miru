// Bundles the media server. A release build may set TUVO_BUILTIN_TMDB_KEY and
// TUVO_BUILTIN_FANART_KEY in the environment; they are baked in here and never stored in the repo.
import { build } from "esbuild"

const define = {
  __TUVO_BUILTIN_TMDB_KEY__: JSON.stringify((process.env.TUVO_BUILTIN_TMDB_KEY || "").trim()),
  __TUVO_BUILTIN_FANART_KEY__: JSON.stringify((process.env.TUVO_BUILTIN_FANART_KEY || "").trim()),
}

await build({
  entryPoints: ["server/mediaStart.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "warning",
  define,
  outfile: "node_modules/.tuvo/mediaServer.mjs",
})
