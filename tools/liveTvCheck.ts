/**
 * Live TV guide layout and channel playback routing.
 */
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { guideRow, guideSlots, programAt } from "../src/lib/liveTv"
import type { Item } from "../src/lib/types"

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
const read = (path: string) => readFileSync(join(repo, path), "utf8")

let failures = 0

function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail ? ` - ${detail}` : ""}`)
}

const api = read("src/lib/api.ts")
const library = read("src/pages/Library.tsx")
const seasons = read("src/lib/seasons.ts")

check("views ask Jellyfin for Live TV", api.includes("includeExternalContent=true"), "api.ts")
check("the guide loads programs for a time window", api.includes("guidePrograms"), "api.ts")
check(
  "channels open straight into playback",
  seasons.includes("channelPlayHref(item.Id)") && read("src/lib/liveTv.ts").includes("live=1"),
  "seasons.ts",
)
check(
  "playback opens the live stream before transcoding",
  api.includes("isLiveTvChannel") && api.includes("live: true") && api.includes("LiveStreams/Open"),
  "api.ts",
)
check(
  "live TV direct play uses Jellyfin LiveStreamFiles",
  api.includes("LiveStreamFiles") && api.includes("source.Path"),
  "api.ts",
)
check("the guide queries programs by overlap", api.includes("MinEndDate") && api.includes("MaxStartDate"), "api.ts")
check("the Live TV library draws the guide", library.includes("<LiveTvGuide"), "Library.tsx")

const slots = guideSlots(new Date("2026-01-01T18:15:00Z"))
const programs: Item[] = [
  {
    Id: "p1",
    Name: "Evening News",
    ChannelId: "c1",
    StartDate: "2026-01-01T18:00:00Z",
    EndDate: "2026-01-01T19:00:00Z",
  },
]
check("the guide finds a program in its slot", programAt(programs, "c1", slots[0].start)?.Name === "Evening News")
check(
  "the guide merges adjacent slots for the same program",
  guideRow(programs, { Id: "c1", Name: "News" }, slots).some((segment) => segment.program?.Id === "p1" && segment.slots > 1),
)

console.log(failures === 0 ? "\nAll Live TV checks passed." : `\n${failures} check(s) failed.`)
if (failures > 0) throw new Error(`${failures} check(s) failed`)
