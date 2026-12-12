import { LEGACY_PREFIX } from "../shared/legacyNames"

/**
 * An older launcher or service may still set `MIRU_*` environment variables. Copy each one to its
 * `TUVO_*` name (unless that is already set) so the rest of the server reads one prefix.
 * Import this first in every entry point.
 */
for (const [name, value] of Object.entries(process.env)) {
  if (!name.startsWith(LEGACY_PREFIX.env) || value === undefined) continue
  const current = `TUVO_${name.slice(LEGACY_PREFIX.env.length)}`
  if (process.env[current] === undefined) process.env[current] = value
}
