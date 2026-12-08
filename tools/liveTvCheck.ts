/**
 * Live TV guide layout and channel playback routing.
 */
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  guideRow,
  guideSlots,
  guideWindow,
  guideWindowExpired,
  programAt,
} from "../src/lib/liveTv"
import type { Item } from "../src/lib/types"
import { tidyEpisodeTitle } from "../server/tunarr"
import { enrichGuidePrograms, guideTitle } from "../server/guideMeta"
import type { LibraryEntry } from "../server/mediaLibrary"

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
// A screen that reads itself again - the guide, on a screensaver return or a press of NOW - must not
// clear its items first: the guide would be unmounted under the viewer and the remote left on the
// body. The live TV branch marks the library as shown, so the next read is a refresh in place.
const liveStart = library.indexOf('CollectionType === "livetv"')
const liveEnd = library.indexOf("const current = library ||")
// A marker that moved would make the slice run to the end of the file, and the check would pass on
// a line written anywhere in it. An empty slice fails instead, which is the honest answer.
const liveBranch = liveStart >= 0 && liveEnd > liveStart ? library.slice(liveStart, liveEnd) : ""
check(
  "a live TV refresh keeps the guide mounted",
  liveBranch.includes("shownLibrary.current = id"),
  "Library.tsx",
)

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

check(
  "release file names become readable episode titles",
  tidyEpisodeTitle("Wonder.Woman.S02E08.I.Do.I.Do.1080p.BD") === "I Do I Do" &&
    tidyEpisodeTitle("Black.Mirror.S03E05.Men.Against.Fire.EAC3.5.1.1080p.Bluray.x265-iVy") === "Men Against Fire",
)
check(
  "file names that only hold release tags fall back to the show name",
  tidyEpisodeTitle("2.Broke.Girls.2011.S06E07.1080p.NF.WEB-DL.DDP5.1.AV1-Vialle") === "" &&
    tidyEpisodeTitle("threes.company.s02e12.internal.dvdrip.xvid-runner") === "",
)
check("real episode titles are left alone", tidyEpisodeTitle("Lucy Goes to a Rodeo") === "Lucy Goes to a Rodeo")
check(
  "multi-episode file names keep their title",
  tidyEpisodeTitle("The.Golden.Girls.S07E25E26.One.Flew.Out.of.the.Cuckoos.Nest.NTSC.DVD.DD2.0.MPEG-2.REMUX-S0NNY") ===
    "One Flew Out of the Cuckoos Nest",
)
check(
  "library file names and placeholder names are not shown",
  guideTitle("Black.Mirror.S06E04.2019.1080p.Netflix.WEB-DL.AVC.DDP.5.1.Atmos-DBTV") === "" && guideTitle("2019 1080p Netflix WEB-DL AVC DDP 5 1 Atmos-DBTV") === "" && guideTitle("Episode 3") === "",
)

const guideLibrary = new Map<string, LibraryEntry>([
  [
    "episode-1",
    {
      item: {
        Id: "episode-1",
        Name: "I Do, I Do",
        Type: "Episode",
        SeriesName: "Wonder Woman",
        ParentIndexNumber: 2,
        IndexNumber: 8,
        Overview: "Diana finally marries Steve Trevor.",
      },
      ancestors: [],
      art: {},
      subtitles: [],
      streams: [],
      durationTicks: 0,
      size: 0,
    },
  ],
])
const guideRows = enrichGuidePrograms(
  [{ Id: "p1", Name: "Wonder Woman", Type: "Program", ChannelId: "c1", ChannelName: "Wonder Woman", StartDate: "", EndDate: "", SeasonNumber: 2, EpisodeNumber: 8 }],
  guideLibrary,
)
check(
  "the guide borrows episode titles and descriptions from the library",
  guideRows[0].EpisodeTitle === "I Do, I Do" && guideRows[0].Overview === "Diana finally marries Steve Trevor.",
)

// The guide is one rolling window on the clock: nowhere else to browse to, and nothing to step to.
const evening = guideWindow(new Date("2026-12-06T20:00:00-07:00"))
const guide = read("src/components/LiveTvGuide.tsx")
const guideLib = read("src/lib/liveTv.ts")
const guideStyles = read("src/styles.css")
check("the server reports the hours its guide holds", read("server/mediaServer.ts").includes('parts[1] === "Guide"') && api.includes('"/LiveTv/Guide"'))
check(
  "the guide offers no earlier or later window",
  !guide.includes("Earlier programs") && !guide.includes("Later programs") && !guideLib.includes("shiftGuideWindow"),
  "LiveTvGuide.tsx",
)
check(
  "NOW puts the guide back on the clock and scrolls to the current time",
  guide.includes("jumpToNow") && guide.includes("live-guide-now-line") && library.includes("setGuideSpan(guideWindowNow())"),
  "LiveTvGuide.tsx / Library.tsx",
)
check(
  "a narrow screen gives the title a third line",
  guideStyles.includes("@media (max-width: 1100px)") && guideStyles.includes("-webkit-line-clamp: 3"),
  "styles.css",
)
check(
  "the remote can reach the panel's Watch action from the guide",
  read("src/lib/remote.ts").includes("live-guide-watch"),
  "remote.ts",
)
check("the guide is one screen, with no date strip", !guide.includes("live-guide-day"))
check(
  "the guide moves on by itself when its window runs out",
  guideWindowExpired(evening, new Date("2026-12-07T00:00:01-07:00")) &&
    !guideWindowExpired(evening, new Date("2026-12-06T22:00:00-07:00")),
)

console.log(failures === 0 ? "\nAll Live TV checks passed." : `\n${failures} check(s) failed.`)
if (failures > 0) throw new Error(`${failures} check(s) failed`)
