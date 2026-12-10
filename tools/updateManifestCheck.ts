import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  fetchUpdateManifest,
  isNewerProductVersion,
  parseUpdateManifest,
} from "../shared/updateManifest"

const artifact = {
  version: "0.2.37",
  releaseDate: "2026-12-09",
  releaseNotes: "Safer updates",
  downloadUrl: "https://github.com/wjmcspirit/miru/releases/latest/download/miru.apk",
  size: 1024,
  sha256: "a".repeat(64),
}

const manifest = parseUpdateManifest({
  schemaVersion: 1,
  server: {
    ...artifact,
    downloadUrl: "https://github.com/wjmcspirit/miru/releases/latest/download/Miru-Server.msi",
  },
  android: artifact,
})
assert.equal(manifest.android?.sha256, "a".repeat(64))
assert.equal(manifest.server?.version, "0.2.37")
assert.equal(isNewerProductVersion("0.2.37", "0.2.36"), true)
assert.equal(isNewerProductVersion("0.2.36", "0.2.36"), false)
assert.equal(isNewerProductVersion("0.2.9", "0.2.10"), false)

assert.throws(
  () =>
    parseUpdateManifest({
      schemaVersion: 1,
      server: null,
      android: { ...artifact, downloadUrl: "http://example.com/miru.apk" },
    }),
  /untrusted download URL/,
)
assert.throws(
  () =>
    parseUpdateManifest({
      schemaVersion: 1,
      server: null,
      android: { ...artifact, sha256: "not-a-checksum" },
    }),
  /SHA-256/,
)

const absent = await fetchUpdateManifest(async () => ({
  status: 404,
  ok: false,
  json: async () => ({}),
}))
assert.equal(absent, null)

const generatedManifestPath = process.argv[2]
if (generatedManifestPath) {
  const generated = parseUpdateManifest(JSON.parse(readFileSync(generatedManifestPath, "utf8")))
  assert.ok(generated.server)
  assert.ok(generated.android)
}

console.log("update manifest checks passed")
