/**
 * A focused check of what the player does when an episode ends: which episode follows it, when it
 * is started, and where the switch that decides this keeps its setting.
 *
 * The decision is pure, so it is run here against real modules - the same helper the player calls,
 * and the store's own read and write path - rather than against a copy of the rule. The last block
 * reads `Player.tsx` to make sure the screen still asks that helper and offers the switch.
 *
 * Nothing here touches a television, the library or any media. Run it with `npm run autoplaycheck`.
 * Like the other harnesses here it is a check rather than a suite: delete it when the project grows
 * a real test runner.
 */
import { readFileSync } from "node:fs"
import { autoplayNext, creditsHandoff, endChoice, episodeTransitionLabel, firstEpisode, leavesSeries, nextEpisode, previousEpisode } from "../src/lib/autoplay"
import { loadPrefs, updatePrefs } from "../src/lib/storage"
import type { Item } from "../src/lib/types"

const PREFS_KEY = "miru.prefs"

let failures = 0

function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail ? ` - ${detail}` : ""}`)
}

function same(name: string, actual: unknown, expected: unknown) {
  const got = JSON.stringify(actual)
  const wanted = JSON.stringify(expected)
  check(name, got === wanted, `got ${got}, wanted ${wanted}`)
}

function nextId(result: ReturnType<typeof endChoice>) {
  return result.kind === "next" ? result.episode.Id : null
}

/** Node has no WebView store: a map stands in for it, with the same shape. */
const store = new Map<string, string>()
;(globalThis as unknown as { localStorage: Storage }).localStorage = {
  get length() {
    return store.size
  },
  clear: () => store.clear(),
  getItem: (key: string) => (store.has(key) ? store.get(key) ?? null : null),
  key: (index: number) => [...store.keys()][index] ?? null,
  removeItem: (key: string) => void store.delete(key),
  setItem: (key: string, value: string) => void store.set(key, String(value)),
}

function reset(raw?: string) {
  store.clear()
  // The skip schema is already current, so reading preferences never upgrades or rewrites them.
  store.set("miru.skipSchema", "3")
  if (raw !== undefined) store.set(PREFS_KEY, raw)
}

function episode(id: string, patch: Partial<Item> = {}): Item {
  return { Id: id, Name: id, Type: "Episode", SeriesId: "show", ...patch }
}

// --------------------------------------------------------------------------- which episode is next

const e1 = episode("e1", { IndexNumber: 1 })
const e2 = episode("e2", { IndexNumber: 2 })
const e3 = episode("e3", { IndexNumber: 3 })
const run = [e1, e2, e3]

same("the first episode leads to the second", nextEpisode(run, e1)?.Id, "e2")
same("the second leads to the third", nextEpisode(run, e2)?.Id, "e3")
same("the last episode has nothing after it", nextEpisode(run, e3), null)
same("the server's order is the run's order, not the episode numbers", nextEpisode([e2, e1, e3], e2)?.Id, "e1")
same("an episode the server no longer lists has no next", nextEpisode(run, episode("gone"))?.Id ?? null, null)
same("a film is not part of a run", nextEpisode(run, { Id: "m1", Type: "Movie" })?.Id ?? null, null)
same("an episode with no series has no next", nextEpisode(run, episode("orphan", { SeriesId: undefined }))?.Id ?? null, null)
same("no title at all has no next", nextEpisode(run, null)?.Id ?? null, null)
same("an empty list has no next", nextEpisode([], e1)?.Id ?? null, null)
same("a film filed in the run is skipped", nextEpisode([e1, { Id: "m1", Type: "Movie" }, e2], e1)?.Id, "e2")
same("an entry from another show is skipped", nextEpisode([e1, episode("other", { SeriesId: "elsewhere" }), e2], e1)?.Id, "e2")
same("the same episode listed twice is not its own next", nextEpisode([e1, episode("e1")], e1)?.Id ?? null, null)
same("an entry with no id is skipped", nextEpisode([e1, episode(""), e2], e1)?.Id, "e2")

// The numbers behind the server's order: seasons, specials and gaps in the library.
const s0e1 = episode("s0e1", { ParentIndexNumber: 0, IndexNumber: 1 })
const s1e1 = episode("s1e1", { ParentIndexNumber: 1, IndexNumber: 1 })
const s1e2 = episode("s1e2", { ParentIndexNumber: 1, IndexNumber: 2 })
const s1e3 = episode("s1e3", { ParentIndexNumber: 1, IndexNumber: 3 })
const s1e24 = episode("s1e24", { ParentIndexNumber: 1, IndexNumber: 24 })
const s2e1 = episode("s2e1", { ParentIndexNumber: 2, IndexNumber: 1 })
const s3e1 = episode("s3e1", { ParentIndexNumber: 3, IndexNumber: 1 })

same("the last episode of a season leads to the first of the next", nextEpisode([s1e1, s1e24, s2e1], s1e24)?.Id, "s2e1")
same("a special before the run leads into the first episode", nextEpisode([s0e1, s1e1], s0e1)?.Id, "s1e1")
same("a special filed after the run does not interrupt it", nextEpisode([s1e1, s0e1], s1e1)?.Id ?? null, null)
same("a special between two seasons is skipped for the next season", nextEpisode([s1e24, s0e1, s2e1], s1e24)?.Id, "s2e1")
same("a missing episode number leaves a gap the run carries on across", nextEpisode([s1e1, s1e3], s1e1)?.Id, "s1e3")
same("a season missing from the library does not stop the run", nextEpisode([s1e24, s3e1], s1e24)?.Id, "s3e1")
same("a list that runs backwards cannot replay an earlier episode", nextEpisode([s1e2, s1e1], s1e2)?.Id ?? null, null)
same("and it takes the next later entry instead", nextEpisode([s1e2, s1e1, s1e3], s1e2)?.Id, "s1e3")
same("an unnumbered entry still follows the server's order", nextEpisode([s1e1, e2], s1e1)?.Id, "e2")

// --------------------------------------------------------------------------- the previous episode

same("the second episode leads back to the first", previousEpisode(run, e2)?.Id, "e1")
same("the first episode has nothing before it", previousEpisode(run, e1), null)
same("a film has no previous episode", previousEpisode(run, { Id: "m1", Type: "Movie" }), null)
same("an episode the server no longer lists has no previous", previousEpisode(run, episode("gone")), null)
same("an empty list has no previous", previousEpisode([], e1), null)
same("the previous button follows the server's order", previousEpisode([e2, e1, e3], e1)?.Id, "e2")
same("a film filed in the run is skipped backwards", previousEpisode([e1, { Id: "m1", Type: "Movie" }, e2], e2)?.Id, "e1")
same("another show's entry is skipped backwards", previousEpisode([e1, episode("other", { SeriesId: "elsewhere" }), e2], e2)?.Id, "e1")
same("a special before the run is the first episode's previous", previousEpisode([s0e1, s1e1], s1e1)?.Id, "s0e1")
same("a special between seasons is the next season's previous", previousEpisode([s1e24, s0e1, s2e1], s2e1)?.Id, "s0e1")

// --------------------------------------------------------------------------- the run's first episode

same("Repeat All goes back to the entry the server lists first", firstEpisode(run, e3)?.Id, "e1")
same("a special filed before season one is the run's first", firstEpisode([s0e1, s1e1], s1e1)?.Id, "s0e1")
same("a one-episode run has no other first episode", firstEpisode([e1], e1), null)
same("a film has no run to go back to", firstEpisode(run, { Id: "m1", Type: "Movie" }), null)
same("no title means no first episode", firstEpisode(run, null), null)

// --------------------------------------------------------------------------- repeat and autoplay together

same("a picture that has not ended asks for nothing", endChoice(run, e1, false, true, "all"), { kind: "stop" })
same("Repeat One repeats the episode", endChoice(run, e1, true, false, "one"), { kind: "repeat" })
same("Repeat One repeats a film too", endChoice([], { Id: "m1", Type: "Movie" }, true, true, "one"), { kind: "repeat" })
same("Repeat None with autoplay on takes the next episode", nextId(endChoice(run, e1, true, true, "none")), "e2")
same("Repeat None with autoplay off stays on the finished episode", endChoice(run, e1, true, false, "none"), { kind: "stop" })
same("Repeat All carries on without autoplay", nextId(endChoice(run, e1, true, false, "all")), "e2")
same("Repeat All loops from the last episode to the first", nextId(endChoice(run, e3, true, false, "all")), "e1")
same("Repeat All repeats a one-episode series rather than stopping", endChoice([e1], e1, true, false, "all"), { kind: "repeat" })
same("Repeat All repeats a film", endChoice([], { Id: "m1", Type: "Movie" }, true, false, "all"), { kind: "repeat" })
same("Repeat None at the final episode stops", endChoice(run, e3, true, true, "none"), { kind: "stop" })

// --------------------------------------------------------------------------- the handoff at the credits

same("automatic credits hand off when autoplay is on", creditsHandoff(true, "auto", true), true)
same("the button choice keeps the credits", creditsHandoff(true, "ask", true), false)
same("playing through keeps the credits", creditsHandoff(true, "off", true), false)
same("autoplay off keeps the credits", creditsHandoff(false, "auto", true), false)
same("outside the credits there is no handoff", creditsHandoff(true, "auto", false), false)
same("Repeat One finishes its credits before repeating", creditsHandoff(true, "auto", true, "one"), false)
same("Repeat All hands off at the credits too", creditsHandoff(true, "auto", true, "all"), true)

// --------------------------------------------------------------------------- the end of an episode

same("an ended episode with autoplay off returns to its season", leavesSeries(true, true, false, "none"), true)
same("autoplay on does not return", leavesSeries(true, true, true, "none"), false)
same("a repeat choice does not return", leavesSeries(true, true, false, "all"), false)
same("a film does not return to a season", leavesSeries(true, false, false, "none"), false)
same("a picture that has not ended does not return", leavesSeries(false, true, false, "none"), false)

same(
  "the corner note pads the episode code",
  episodeTransitionLabel({ Id: "x", Name: "The Long Way", Type: "Episode", ParentIndexNumber: 1, IndexNumber: 2 }),
  "S01E02 · The Long Way",
)
same("a special without numbers is named", episodeTransitionLabel({ Id: "x", Name: "Special", Type: "Episode" }), "Special")

// --------------------------------------------------------------------------- when it is started

same("an ended episode with autoplay on starts the next one", autoplayNext(e1, e2, true, true)?.Id, "e2")
same("autoplay off leaves the viewer on the ended episode", autoplayNext(e1, e2, true, false), null)
same("a picture that has not ended goes nowhere", autoplayNext(e1, e2, false, true), null)
same("a film goes nowhere even with a following item", autoplayNext({ Id: "m1", Type: "Movie" }, e2, true, true), null)
same("an episode with no series goes nowhere", autoplayNext(episode("orphan", { SeriesId: undefined }), e2, true, true), null)
same("no following episode means nowhere", autoplayNext(e1, null, true, true), null)
same("an episode is never its own next", autoplayNext(e1, e1, true, true), null)
same("no current title means nowhere", autoplayNext(null, e2, true, true), null)

// --------------------------------------------------------------------------- the switch's setting

reset()
same("a fresh install has autoplay on", loadPrefs().autoplayNext, true)

reset()
updatePrefs({ autoplayNext: false })
same("switching autoplay off is saved", loadPrefs().autoplayNext, false)
same("and the store holds the switch", JSON.parse(store.get(PREFS_KEY) || "{}").autoplayNext, false)

reset()
updatePrefs({ autoplayNext: false })
updatePrefs({ autoplayNext: true })
same("switching it back on is saved too", loadPrefs().autoplayNext, true)

reset(JSON.stringify({ autoplayNext: false }))
same("a saved choice of off survives a launch", loadPrefs().autoplayNext, false)
reset(JSON.stringify({}))
same("a store that never held the switch starts on", loadPrefs().autoplayNext, true)
reset(JSON.stringify({ autoplayNext: "no" }))
same("only an explicit false switches autoplay off", loadPrefs().autoplayNext, true)

reset(JSON.stringify({ nextUp: "never", nextUpDelay: 4 }))
same("the old Next Up schedule does not switch autoplay off", loadPrefs().autoplayNext, true)
updatePrefs({})
same("and its removed fields are not written back", [("nextUp" in JSON.parse(store.get(PREFS_KEY) || "{}")), ("nextUpDelay" in JSON.parse(store.get(PREFS_KEY) || "{}"))], [false, false])

// --------------------------------------------------------------------------- repeat and aspect settings

reset()
same("a fresh install repeats nothing", loadPrefs().repeat, "none")
same("and fits the picture to the screen", loadPrefs().aspect, "auto")

reset()
updatePrefs({ repeat: "all", aspect: "fill" })
same("Repeat All is saved", loadPrefs().repeat, "all")
same("and the picture mode is saved", loadPrefs().aspect, "fill")
same("the store holds both", [JSON.parse(store.get(PREFS_KEY) || "{}").repeat, JSON.parse(store.get(PREFS_KEY) || "{}").aspect], ["all", "fill"])

reset(JSON.stringify({ repeat: "sometimes", aspect: "stretch" }))
same("an unknown repeat mode falls back to none", loadPrefs().repeat, "none")
same("an unknown picture mode falls back to auto", loadPrefs().aspect, "auto")

// --------------------------------------------------------------------------- the player's wiring

const player = readFileSync("src/pages/Player.tsx", "utf8")
const apiFile = readFileSync("src/lib/api.ts", "utf8")
const qualityFile = readFileSync("src/lib/quality.ts", "utf8")
const styles = readFileSync("src/styles.css", "utf8")
const settings = readFileSync("src/pages/Settings.tsx", "utf8")
const aspectJava = readFileSync("android/app/src/main/java/app/miru/tv/PlayerAspect.java", "utf8")

check(
  "the run is read in the few fields autoplay needs",
  /export function seriesRun\([\s\S]{0,400}?Fields: "SeasonId,ParentIndexNumber,IndexNumber"[\s\S]{0,120}?EnableImages: "false"/.test(apiFile),
  "api.ts",
)
check(
  "the player asks for the series run when an episode opens",
  /api\s*\.seriesRun\(userId, item\.SeriesId\)/.test(player),
  "Player.tsx",
)
check(
  "the run is read whenever an episode opens, not only with autoplay on",
  /setRun\(\[\]\)\s*if \(!item \|\| item\.Type !== "Episode" \|\| !item\.SeriesId\) return[\s\S]{0,400}?\.seriesRun\(userId, item\.SeriesId\)/.test(player),
  "Player.tsx",
)
check(
  "the whole list is kept for previous, next and repeat",
  /\.then\(\(list\) => \{\s*if \(!cancel\) setRun\(list\.Items \|\| \[\]\)/.test(player),
  "Player.tsx",
)
check(
  "a failed run read leaves the player working rather than failing the title",
  /\.catch\(\(\) => \{\s*if \(!cancel\) setRun\(\[\]\)/.test(player),
  "Player.tsx",
)
check(
  "a new title clears the run before it is read",
  /useEffect\(\(\) => \{\s*setRun\(\[\]\)\s*if \(!item/.test(player),
  "Player.tsx",
)
check(
  "the decision reads autoplay and repeat together",
  player.includes("endChoice(run, item, ended && !prelude, prefs.autoplayNext, prefs.repeat)"),
  "Player.tsx",
)
check(
  "the previous and next buttons are the run helpers' choices",
  player.includes("previousEpisode(run, item)") && player.includes("nextEpisode(run, item)"),
  "Player.tsx",
)
check(
  "an episode that ends starts the next one in place of the finished one",
  player.includes("navigate(`/play/${episode.Id}`, { replace: true })"),
  "Player.tsx",
)
check(
  "an ended episode hands off at once rather than after a countdown",
  /if \(choice\.kind === "next"\) \{\s*goToEpisode\(choice\.episode, true\)/.test(player),
  "Player.tsx",
)
check(
  "automatic credits hand off at the first credit",
  /activeSegment\.Type === "Outro"[\s\S]{0,900}?creditsHandoff\(prefs\.autoplayNext, activeMode, true, prefs\.repeat\)[\s\S]{0,900}?if \(chainTo\(following\)\) return[\s\S]{0,80}?goToEpisode\(following, true\)/.test(player),
  "Player.tsx",
)
check(
  "the episode left at the credit marker is settled as watched",
  /activeSegment\.Type === "Outro"[\s\S]{0,1200}?api\.setPlayed\(userId, item\.Id, true\)/.test(player),
  "Player.tsx",
)
check(
  "autoplay off returns to the episode's season page",
  player.includes("leavesSeries(ended, item?.Type === \"Episode\", prefs.autoplayNext, prefs.repeat)") &&
    player.includes("itemCardHref(item)"),
  "Player.tsx",
)
check(
  "the player has no next-up card, countdown or cancel control",
  !/NEXT_SECONDS|nextCancelled|setCountdown|className="next-up"|Play now|Cancel</.test(player),
  "Player.tsx",
)
check(
  "the handoff hides the HUD and resets the ended picture",
  /function goToEpisode\([\s\S]{0,600}?setEnded\(false\)[\s\S]{0,120}?setPaused\(false\)[\s\S]{0,120}?setChrome\(false\)/.test(player),
  "Player.tsx",
)
check(
  "the handoff names the episode in a corner note",
  player.includes("setEpisodeToast(episodeTransitionLabel(episode))") &&
    player.includes('className="episode-toast"'),
  "Player.tsx",
)
check(
  "repeated native completion reports are handled once per playback attempt",
  player.includes("let endedHandled = false") &&
    player.includes("if (cancel || endedHandled) return") &&
    player.includes("endedHandled = true"),
  "Player.tsx",
)
check(
  "the automatic episode handoff claims its route before navigating",
  /if \(!episode \|\| handoffStarted\.current\) return[\s\S]{0,160}?handoffStarted\.current = true[\s\S]{0,260}?navigate\(`\/play\/\$\{episode\.Id\}`/.test(player),
  "Player.tsx",
)
check(
  "a manual exit prevents a queued completion from advancing playback",
  /function leave\(\) \{[\s\S]{0,160}?handoffStarted\.current = true/.test(player),
  "Player.tsx",
)
check(
  "the next episode keeps its own resume point",
  !player.includes("/play/${episode.Id}?resume=0"),
  "Player.tsx",
)
check(
  "the next file's plan is read and its first bytes warmed before the handoff",
  player.includes(".nextPlaybackPlan({") &&
    player.includes("warmMedia(plan.url, plan.mode)") &&
    player.includes("api.mediaSegments(following.Id)"),
  "Player.tsx",
)
check(
  "the warm-up never starts a transcode",
  apiFile.includes("export async function nextPlaybackPlan") && /autoOpen: false[\s\S]{0,120}?direct: true/.test(apiFile),
  "api.ts",
)
check(
  "the next episode is put in the native player's own playlist while this one plays",
  /nativePlayer[\s\S]{0,40}?\.queueNext\(\{/.test(player) &&
    /queuedEpisode\.current = following/.test(player) &&
    player.includes("if (chainTo(following)) return"),
  "Player.tsx",
)
check(
  "a chain follows the player instead of opening the title again",
  player.includes("event.index") &&
    player.includes("if (adopted.Id !== id)") &&
    player.includes("window.history.replaceState") &&
    player.includes("setEpisodeToast(episodeTransitionLabel(adopted))"),
  "Player.tsx",
)
check(
  "the new episode's own markers are read so its intro can be skipped at once",
  /api\s*\.mediaSegments\(adopted\.Id\)/.test(player) && /autoSkipped\.current = new Set\(\)/.test(player),
  "Player.tsx",
)
check(
  "autoplay off takes the queued episode back out of the player",
  /if \(!wantsNext\)[\s\S]{0,260}?nativePlayer\.clearQueue\(\)/.test(player),
  "Player.tsx",
)
const nativePlugin = readFileSync("android/app/src/main/java/app/miru/tv/NativePlayerPlugin.java", "utf8")
check(
  "the native player really keeps a playlist: queue, clear and move",
  ["public void queueNext(", "public void clearQueue(", "public void next("].every((name) => nativePlugin.includes(name)) &&
    nativePlugin.includes("setPauseAtEndOfMediaItems(false)") &&
    nativePlugin.includes("seekToNextMediaItem()"),
  "NativePlayerPlugin.java",
)
check(
  "the native player reports which playlist item is on screen",
  nativePlugin.includes('data.put("index"') && nativePlugin.includes('data.put("mediaId"'),
  "NativePlayerPlugin.java",
)
check(
  "the corner note clears itself after three seconds",
  player.includes('setEpisodeToast(""), 3000'),
  "Player.tsx",
)
check(
  "the toast is styled as a small translucent corner note",
  /\.episode-toast \{[\s\S]{0,500}?top: 32px;[\s\S]{0,120}?right: 32px;/.test(styles) && styles.includes("pointer-events: none"),
  "styles.css",
)
check(
  "the chrome shows the episode's own artwork",
  player.includes('className="chrome-art"') && player.includes("primarySrc(item, 480)"),
  "Player.tsx",
)
check(
  "the switch is offered in Settings' Playback page",
  /title="Autoplay next episode"[\s\S]{0,400}?checked=\{prefs\.autoplayNext\}/.test(settings) &&
    settings.includes("setPrefs({ autoplayNext })"),
  "Settings.tsx",
)
check(
  "the ended path sends one stop before it clears the player",
  /const onEnded = \(\) => \{[\s\S]{0,1200}?report\("stop", true\)[\s\S]{0,160}?playback\.started = false/.test(player),
  "Player.tsx",
)
check(
  "and the transport no longer shows a pause over the ended picture",
  /const onEnded = \(\) => \{[\s\S]{0,1400}?setPaused\(true\)/.test(player),
  "Player.tsx",
)
check(
  "the finished Play control restarts through a new request",
  /if \(ended\) \{\s*restart\(\)/.test(player),
  "Player.tsx",
)
check(
  "a restart begins the title at its head",
  /function restart\(\) \{[\s\S]{0,1200}?startTicks: 0/.test(player),
  "Player.tsx",
)
check(
  "a restart closes any open menu",
  /function restart\(\) \{[\s\S]{0,300}?closeMenus\(\)/.test(player),
  "Player.tsx",
)
check(
  "the switch is offered in the transport's second row",
  player.includes('className="transport-secondary"') && /transport-secondary[\s\S]{0,4000}?Autoplay/.test(player),
  "Player.tsx",
)
check(
  "the switch shows and saves its state",
  player.includes('className={prefs.autoplayNext ? "transport-chip is-on" : "transport-chip"}') &&
    player.includes("aria-pressed={prefs.autoplayNext}") &&
    player.includes("setPrefs({ autoplayNext: !prefs.autoplayNext })"),
  "Player.tsx",
)
check(
  "the switch is offered for an episode that belongs to a series",
  player.includes('item?.Type === "Episode" && item.SeriesId'),
  "Player.tsx",
)

// --------------------------------------------------------------------------- the rest of the player

check(
  "the transport has previous and next episode buttons",
  player.includes('aria-label="Previous episode"') && player.includes('aria-label="Next episode"'),
  "Player.tsx",
)
check(
  "both buttons move through the run rather than guessing an id",
  player.includes("goToEpisode(previous)") && player.includes("goToEpisode(following)"),
  "Player.tsx",
)
check(
  "the settings live under one Playback chip",
  player.includes('openMenu("playback", event.currentTarget)') && player.includes('<Menu title="Playback settings">'),
  "Player.tsx",
)
check(
  "the picture offers Auto, Fit, Fill, Original and 16:9",
  ["auto", "fit", "fill", "original", "16:9"].every((mode) => player.includes(`{ value: "${mode}", label:`)),
  "Player.tsx",
)
check(
  "the native player is told the picture mode",
  player.includes("nativePlayer.aspectRatio({ mode: prefs.aspect") && aspectJava.includes("RESIZE_MODE_ZOOM"),
  "Player.tsx and PlayerAspect.java",
)
check(
  "the picture mode is a class on the player",
  player.includes("aspectClass") &&
    styles.includes(".player.aspect-wide video") &&
    styles.includes(".player.aspect-fill video") &&
    styles.includes(".player.aspect-original video"),
  "Player.tsx and styles.css",
)
check(
  "the speed menu offers every step",
  player.includes("[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]"),
  "Player.tsx",
)
check(
  "the quality menu offers Auto and every transcode cap",
  ["4_000_000", "8_000_000", "12_000_000", "20_000_000", "40_000_000", "80_000_000", "120_000_000"].every((bits) => qualityFile.includes(bits)) &&
    qualityFile.includes('label: "Auto"') &&
    player.includes("QUALITY_CHOICES"),
  "src/lib/quality.ts",
)
check(
  "a quality choice reaches the stream request",
  player.includes("maxBitrate: request.maxBitrate") && /function chooseQuality\([\s\S]{0,1100}?maxBitrate: bits/.test(player),
  "Player.tsx",
)
check(
  "repeat offers None, Repeat one and Repeat all",
  ["none", "one", "all"].every((mode) => player.includes(`{ value: "${mode}", label:`)),
  "Player.tsx",
)
check(
  "playback information reads the stream and the source",
  player.includes("const sourceInfo = plan?.media") &&
    player.includes("streamInfo") &&
    player.includes("Hls.Events.MANIFEST_PARSED") &&
    player.includes("<dt>Resolution</dt>") &&
    player.includes("<dt>Bitrate</dt>") &&
    player.includes("Buffer"),
  "Player.tsx",
)
check(
  "playback information names direct play or transcoding",
  player.includes("modeLabel") && /\.mode === "hls" \? "Transcoding"/.test(player),
  "Player.tsx",
)
check(
  "a failed picture can be tried again",
  player.includes("function retryPlayback(") && player.includes("Try again"),
  "Player.tsx",
)
check(
  "a stream that never starts is given up on and can be tried again",
  player.includes("const startStall") &&
    player.includes("The server did not start this stream in time. Try again.") &&
    player.includes("window.clearTimeout(startStall)"),
  "Player.tsx",
)
check(
  "subtitles can be turned off and switched",
  player.includes("subtitleOptions(plan.subtitles, subtitleIndex)") && player.includes("chooseSubtitle(option.index, option.burn)"),
  "Player.tsx",
)
check(
  "the native audio switch names the chosen track",
  player.includes("selectedAudio") && /nativePlayer\s*\.selectAudio\(\{ ordinal \}\)/.test(player),
  "Player.tsx",
)
check(
  "subtitle appearance reaches the native player",
  player.includes("nativePlayer.subtitleStyle"),
  "Player.tsx",
)
check(
  "fullscreen reports its state and does not throw when refused",
  player.includes('document.addEventListener("fullscreenchange"') &&
    player.includes('fullscreen ? "Exit fullscreen" : "Fullscreen"') &&
    /requestFullscreen\(\)\.catch/.test(player),
  "Player.tsx",
)

console.log(failures === 0 ? "\nAll autoplay checks passed." : `\n${failures} check(s) failed.`)
if (failures > 0) throw new Error(`${failures} check(s) failed`)
