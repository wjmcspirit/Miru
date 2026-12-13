import "./legacyEnv"
import { startServer } from "./start"

/**
 * The entry point for `npm run server` and for the tray app: it is what the server bundle runs.
 * The work itself lives in start.ts, so the single-file Windows build starts the server the same
 * way rather than keeping a second copy of this.
 */
void startServer().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "The server could not start.")
  process.exit(1)
})
