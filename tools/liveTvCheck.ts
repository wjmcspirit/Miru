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
  guideWindowStale,
  listingsReach,
  liveCardLines,
  liveProgress,
  programAt,
  programWhenLabel,
  timeLeft,
} from "../src/lib/liveTv"
import { liveArtKind, ownerKinds, pickOwner } from "../src/lib/liveTvArt"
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
const shell = read("src/components/Shell.tsx")
const seasons = read("src/lib/seasons.ts")
const homeLiveRow = read("src/components/LiveTvRow.tsx")
const liveArtwork = read("src/lib/liveTvArtwork.ts")
const liveArt = read("src/lib/liveTvArt.ts")
const liveGuide = read("src/components/LiveTvGuide.tsx")
const stage = read("src/components/Stage.tsx")
const homeStyles = read("src/styles.css")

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
check(
  "Live TV art belongs to the series or film, never the broadcast's episode still",
  api.includes("export function liveTvArtworkSearch") &&
    api.includes('kind: "Episode" | "Series" | "Movie"') &&
    liveArtwork.includes("function findOwner") &&
    liveArtwork.includes("namedOwner(userId, name, kind)") &&
    liveArtwork.includes('liveTvArtworkSearch(userId, title, "Episode")') &&
    !liveArtwork.includes("ownCandidates(episode") &&
    !liveArtwork.includes("episodeArtwork") &&
    liveArt.includes("export function pickOwner") &&
    liveArt.includes("export function ownerKinds") &&
    liveArt.includes("export function liveArtKind") &&
    liveArt.includes('return layout === "poster" ? ["Primary"] : ["Thumb", "Backdrop", "Primary"]') &&
    homeLiveRow.includes("cachedLiveTvArtwork(userId, program, channel, layout, size)"),
  "liveTvArtwork.ts / LiveTvRow.tsx / api.ts",
)
check(
  "the Live card carries the branded LIVE pill, station bug, three lines and orange progress",
  homeLiveRow.includes('className="live-channel-mark"') &&
    homeLiveRow.includes('className="live-channel-network"') &&
    homeLiveRow.includes("liveProgress(program, now)") &&
    homeLiveRow.includes("liveCardLines(program, channel, now)") &&
    homeLiveRow.includes('className="live-channel-progress"') &&
    homeLiveRow.includes("live-channel-logo"),
  "LiveTvRow.tsx",
)
check(
  "the live pill is dark glass with a 1dp orange border and an orange glow",
  /\.live-channel-mark \{[^}]*border: 1px solid #ff8a00;[^}]*background: rgba\(18, 18, 18, 0\.85\);/s.test(homeStyles) &&
    /\.live-channel-mark \.live-dot \{[^}]*box-shadow: 0 0 9px #ff8a00/s.test(homeStyles),
  "styles.css",
)
check(
  "the live bar is 3dp white track with Miru orange fill, and the copy is brand blue and grey",
  /\.live-channel-progress \{[^}]*height: 3px;[^}]*background: rgba\(255, 255, 255, 0\.2\);/s.test(homeStyles) &&
    /\.live-channel-progress > span \{[^}]*background: #ff8a00;/s.test(homeStyles) &&
    /\.live-channel-copy-channel \{[^}]*color: #00b7ff;/s.test(homeStyles) &&
    /\.card\.live-channel \.card-sub \{[^}]*color: #9ca3af;/s.test(homeStyles),
  "styles.css",
)
check(
  "a focused live card lifts 1.04x and takes the 2dp blue stroke and glow",
  /\.card\.live-channel:focus,[\s\S]{0,260}?transform: scale\(1\.04\);/.test(homeStyles) &&
    /\.card\.live-channel:focus \.card-art,[\s\S]{0,300}?outline: 2px solid #00b7ff;/.test(homeStyles),
  "styles.css",
)
check(
  "a channel with no owner art keeps the centred station template and wordmark",
  homeLiveRow.includes("live-channel-template") &&
    homeLiveRow.includes('className="live-channel-station"') &&
    homeLiveRow.includes("seriesLogo") &&
    /\.live-channel-template-title \{/.test(homeStyles),
  "LiveTvRow.tsx / styles.css",
)
check(
  "the focused guide item pins its art into the shared wide dynamic Stage without changing playback routing",
  liveGuide.includes('cachedLiveTvArtwork(userId, program, channel, "wide", "large")') &&
    liveGuide.includes("usePinnedArt(heroArtwork?.item || null, false, true") &&
    library.includes("useCinemaStage(Boolean(movies || shows || collections || live), live)") &&
    stage.includes("const CINEMA_WIDE_LOOK") &&
    liveGuide.includes("to={channelPlayHref(channel.Id)}") &&
    !liveGuide.includes("className=\"live-hero-mark\""),
  "LiveTvGuide.tsx / Library.tsx / Stage.tsx",
)
check(
  "Home Live TV artwork fills its selected shape: cover for wide art, a blurred fill behind a poster",
  /\.live-channel-art img\.live-channel-image,[\s\S]{0,120}?object-fit: cover/s.test(homeStyles) &&
    homeStyles.includes(".card.wide .card-art, .episode-art, .still-lg { aspect-ratio: 16 / 9; }") &&
    homeStyles.includes(".live-channel-art img.live-channel-blur") &&
    homeStyles.includes(".live-channel-art img.live-channel-station-bg"),
  "styles.css",
)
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
  "a narrow window returns the guide to a page that scrolls rather than trapping it in a table",
  guideStyles.includes("@media (max-width: 900px)") && guideStyles.includes(".main.live-main"),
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
  guideWindowExpired(evening, new Date("2026-12-06T22:00:01-07:00")) &&
    !guideWindowExpired(evening, new Date("2026-12-06T21:30:00-07:00")),
)
/* The two-hour window rolls on at the half hour, not only when its last minute leaves the screen:
   the viewer always reads the same shape of guide and NOW is never at the edge of it. */
check("the guide is two rolling hours", guideLib.includes("GUIDE_HOURS = 2"), "liveTv.ts")
check(
  "a new half hour moves the window on",
  !guideWindowStale(evening, new Date("2026-12-06T20:29:00-07:00")) &&
    guideWindowStale(evening, new Date("2026-12-06T20:30:00-07:00")),
  "liveTv.ts",
)
const airing: Item = {
  Id: "p2",
  Name: "The Long Way Round And Back Again",
  ChannelId: "c1",
  StartDate: "2026-12-06T20:10:00-07:00",
  EndDate: "2026-12-06T20:53:00-07:00",
}
check(
  "a programme states how much of it is left",
  timeLeft(airing, new Date("2026-12-06T20:10:00-07:00")) === "43m left" &&
    timeLeft(airing, new Date("2026-12-06T20:54:00-07:00")) === "",
  "liveTv.ts",
)
const liveNow = new Date("2026-12-10T18:15:00Z")
const liveProgramme: Item = {
  Id: "live-1",
  Name: "The Golden Girls",
  EpisodeTitle: "Bang the Drum, Stanley",
  SeasonNumber: 4,
  EpisodeNumber: 5,
  ChannelId: "c1",
  ChannelName: "The Golden Girls",
  StartDate: "2026-12-10T18:00:00Z",
  EndDate: "2026-12-10T18:30:00Z",
}
const liveLines = liveCardLines(liveProgramme, { Name: "The Golden Girls", ChannelNumber: "1" }, liveNow)
check(
  "a live card states the programme, its channel and its episode in three lines",
  liveLines.title === "The Golden Girls" &&
    liveLines.channel === "The Golden Girls • CH 1" &&
    liveLines.detail === "S04E05 · Bang the Drum, Stanley · 15m left",
  JSON.stringify(liveLines),
)
check(
  "the live bar measures the elapsed programme and hides outside its own clock",
  liveProgress(liveProgramme, liveNow) === 0.5 &&
    liveProgress(liveProgramme, new Date("2026-12-10T18:31:00Z")) === null &&
    liveProgress(liveProgramme, new Date("2026-12-10T17:59:00Z")) === null,
  "liveTv.ts",
)
const ownerTable: Item[] = [
  { Id: "golden", Name: "The Golden Girls", Type: "Series" },
  { Id: "girls", Name: "Girls", Type: "Series" },
]
check(
  "an exact owner name wins over a longer title that contains it",
  pickOwner(ownerTable, "Girls")?.Id === "girls" &&
    pickOwner(ownerTable, "The Golden Girls")?.Id === "golden" &&
    pickOwner([{ Id: "golden", Name: "The Golden Girls", Type: "Series" }], "Girls") === null,
  "liveTvArt.ts",
)
check(
  "a film channel asks for the film before a series, and an episode asks for the series first",
  ownerKinds({}).join(",") === "Movie,Series" && ownerKinds({ EpisodeTitle: "Pilot" }).join(",") === "Series,Movie",
  "liveTvArt.ts",
)
check(
  "a near-square primary is not accepted as a 2:3 poster, and a wide primary becomes a backdrop",
  liveArtKind("Primary", 1.29, "poster") === null &&
    liveArtKind("Primary", 0.667, "poster") === "poster" &&
    liveArtKind("Primary", 1.78, "wide") === "backdrop" &&
    liveArtKind("Thumb", 1.78, "wide") === "thumb" &&
    liveArtKind("Backdrop", 1.0, "wide") === null,
  "liveTvArt.ts",
)
check(
  "the hero dates the programme and states its times",
  programWhenLabel(airing, new Date("2026-12-06T20:10:00-07:00")).startsWith("Today, ") &&
    programWhenLabel(airing, new Date("2026-12-06T20:10:00-07:00")).includes(" – "),
  "liveTv.ts",
)
/* The screen itself: a cinematic hero outside the listings, taller rows that carry the episode,
   a favorite for the channel, and the roll put off while the remote is inside the guide. */
check(
  "the screen is a hero above a guide, not a panel beside it",
  guide.includes("live-hero") &&
    !guide.includes("live-guide-detail") &&
    guide.indexOf("live-hero") < guide.indexOf("live-guide-scroll"),
  "LiveTvGuide.tsx",
)
check(
  "the channel can be favorited from the hero, and the server path is the app's own",
  guide.includes("toggleFavourite") &&
    guide.includes("setFavorite(userId, selectedChannel.Id") &&
    api.includes("export async function setFavorite"),
  "LiveTvGuide.tsx / api.ts",
)
check(
  "a half-hour roll waits for the remote to leave the guide",
  guide.includes("guideWindowStale") && guide.includes("document.activeElement") && guide.includes("screenRef.current?.contains"),
  "LiveTvGuide.tsx",
)
check(
  "the hero and the cards share one naming rule: programme above, episode below",
  guideLib.includes("export function programmeLabels") &&
    guide.includes("programmeLabels(program)") &&
    guide.includes("programmeLabels(entry)"),
  "liveTv.ts / LiveTvGuide.tsx",
)
check(
  "the guide names the day when its listings end on another day",
  listingsReach(new Date("2026-12-08T23:30:00-07:00"), new Date("2026-12-08T17:30:00-07:00")) === "11:30 PM" &&
    listingsReach(new Date("2026-12-09T16:38:00-07:00"), new Date("2026-12-08T17:30:00-07:00")).startsWith("Wednesday "),
  "liveTv.ts",
)
check(
  "a listing that has not begun states no time left",
  timeLeft(
    { Id: "p3", Name: "Later", StartDate: "2026-12-06T21:30:00-07:00", EndDate: "2026-12-06T22:00:00-07:00" } as Item,
    new Date("2026-12-06T21:05:00-07:00"),
  ) === "",
  "liveTv.ts",
)
check(
  "the guide box owns the remote for the recordings under the listings too",
  read("src/lib/remote.ts").includes("node.closest<HTMLElement>(\".live-guide-scroll\")") &&
    read("src/lib/remote.ts").includes("guideBox.scrollHeight > guideBox.clientHeight"),
  "remote.ts",
)
check(
  "the hero's episode line is held to one line, so a long title cannot push the copy to the rail",
  /\.live-hero-episode \{[^}]*-webkit-line-clamp: 1/.test(guideStyles),
  "styles.css",
)
check(
  "the recordings sit under the guide's listings",
  guide.includes("live-guide-recordings") &&
    guide.indexOf("live-guide-recordings") > guide.indexOf("live-guide-table") &&
    library.includes("recordings={saved}") &&
    !library.includes('<Row title="Recordings">'),
  "LiveTvGuide.tsx / Library.tsx",
)
check(
  "Live TV is one screen: the rail over the hero, and the column is the guide's scroller",
  shell.includes("isLiveTvLibrary(viewedLibrary)") &&
    shell.includes("liveLibrary") &&
    shell.includes('"main live-main"') &&
    library.includes("live-page") &&
    guideStyles.includes(".main.live-main"),
  "Shell.tsx / Library.tsx / styles.css",
)
check(
  "the guide's rows are taller than the rolled-up guide they replace",
  /--guide-row-h: clamp\(76px, 9\.6vh, 104px\)/.test(guideStyles) &&
    /--guide-channel-w: clamp\(170px, 17vw, 230px\)/.test(guideStyles),
  "styles.css",
)
check(
  "orange belongs to the live moment, not to the card the remote is on",
  !guideStyles.includes(".live-guide-cell.is-now") && guideStyles.includes(".live-guide-btn.is-live"),
  "styles.css",
)

console.log(failures === 0 ? "\nAll Live TV checks passed." : `\n${failures} check(s) failed.`)
if (failures > 0) throw new Error(`${failures} check(s) failed`)
