import type { Item, RepeatMode, SkipMode } from "./types"

/**
 * Whether an entry is ahead of the one playing, when the numbers can say so.
 *
 * The server's list is the run's order, and the season and episode numbers are what that order
 * means: a later season follows, and within one season a later episode follows. A season-zero
 * entry is a special, shown before the run rather than inside it, so a special filed after the
 * season playing is skipped instead of interrupting it. An episode number missing from the library
 * leaves a gap in the list, and the next entry the server does list is still ahead. When either
 * side has no number to compare, the server's own order is the only answer and it is used.
 */
function after(current: Item, following: Item): boolean {
  const season = current.ParentIndexNumber
  const nextSeason = following.ParentIndexNumber
  if (season == null || nextSeason == null) return true
  if (nextSeason !== season) return nextSeason > season
  const episode = current.IndexNumber
  const nextEpisode = following.IndexNumber
  if (episode == null || nextEpisode == null) return true
  return nextEpisode > episode
}

/** Whether an entry is the current show's episode and can be played. */
function playable(episode: Item, current: Item): boolean {
  if (!episode || episode.Type !== "Episode" || !episode.Id || episode.Id === current.Id) return false
  // A list that mixes shows must never carry the viewer from one series into another.
  return !episode.SeriesId || episode.SeriesId === current.SeriesId
}

/**
 * Where a television series goes when one of its episodes ends.
 *
 * An episode is a place in a run, not a title of its own, so "the next one" is the next entry of
 * the series list the server returned - the server's own season and episode order. Only an
 * episode that is really in that list answers: an item the server no longer lists, a special that
 * carries another series, or the last episode of the run has nothing to follow it. The season and
 * episode numbers must also agree that the entry is ahead, so a list that runs backwards cannot
 * replay an earlier episode and an out-of-place special cannot interrupt the run. The player stays
 * on the title it finished rather than guessing or starting the series over.
 */
export function nextEpisode(episodes: Item[], current: Item | null): Item | null {
  if (!current || current.Type !== "Episode" || !current.SeriesId) return null
  const at = episodes.findIndex((episode) => episode.Id === current.Id)
  if (at < 0) return null
  for (let index = at + 1; index < episodes.length; index += 1) {
    const following = episodes[index]
    if (!following || !playable(following, current)) continue
    if (!after(current, following)) continue
    return following
  }
  return null
}

/**
 * The episode before this one in the server's run.
 *
 * The previous button is a manual move, so the server's list is the answer: the entry just
 * before the current one, in the order the server returned. Films in the run, another show's
 * entries and a duplicate of the current episode are skipped. A special filed before the first
 * episode is the first episode's previous episode; a special filed after the run is not.
 */
export function previousEpisode(episodes: Item[], current: Item | null): Item | null {
  if (!current || current.Type !== "Episode" || !current.SeriesId) return null
  const at = episodes.findIndex((episode) => episode.Id === current.Id)
  if (at < 0) return null
  for (let index = at - 1; index >= 0; index -= 1) {
    const earlier = episodes[index]
    if (!earlier || !playable(earlier, current)) continue
    return earlier
  }
  return null
}

/**
 * The first playable episode of a run, for Repeat All.
 *
 * It is the first entry the server lists, not the smallest episode number: a special the server
 * files before season one belongs at the start of the run. The current episode is left out, so a
 * one-episode run repeats itself rather than pretending to move.
 */
export function firstEpisode(episodes: Item[], current: Item | null): Item | null {
  if (!current || current.Type !== "Episode" || !current.SeriesId) return null
  for (const episode of episodes) {
    if (episode && playable(episode, current)) return episode
  }
  return null
}

/**
 * What to start when this title ends, or null to stay where the viewer is.
 *
 * The answer needs all three: the picture has actually ended, the viewer has the player's
 * autoplay switch on, and what is playing is an episode in a series with a following episode.
 * A film, a channel, an item with no run after it and an autoplay switch that is off all leave
 * the viewer on the finished title.
 */
export function autoplayNext(
  current: Item | null,
  following: Item | null,
  ended: boolean,
  enabled: boolean,
): Item | null {
  if (!enabled || !ended) return null
  if (!current || current.Type !== "Episode" || !current.SeriesId) return null
  if (!following || !following.Id || following.Id === current.Id) return null
  return following
}

/** What the end of a title asks for once autoplay and repeat are both read. */
export type EndChoice =
  | { kind: "stop" }
  | { kind: "repeat" }
  | { kind: "next"; episode: Item }

/**
 * The end of a title, with repeat and autoplay read together.
 *
 * Repeat One repeats any title. Repeat All continues through a series and loops to its first
 * episode after the last one; a film repeats itself because it is a run of one. Repeat None uses
 * the viewer's autoplay switch, so an episode with the switch off still stops at its end. The
 * order is deliberate: a repeat choice is an explicit request to keep playing, while autoplay is
 * the viewer's default for the next episode. A series with one episode repeats that episode under
 * Repeat All instead of falling silent.
 */
export function endChoice(
  episodes: Item[],
  current: Item | null,
  ended: boolean,
  autoplay: boolean,
  repeat: RepeatMode,
): EndChoice {
  if (!ended || !current) return { kind: "stop" }
  if (repeat === "one") return { kind: "repeat" }
  if (current.Type === "Episode" && current.SeriesId) {
    const next = nextEpisode(episodes, current)
    if (next && (autoplay || repeat === "all")) return { kind: "next", episode: next }
    if (repeat === "all") {
      const first = firstEpisode(episodes, current)
      return first ? { kind: "next", episode: first } : { kind: "repeat" }
    }
    return { kind: "stop" }
  }
  return repeat === "all" ? { kind: "repeat" } : { kind: "stop" }
}

/**
 * Whether the credits the playhead has just entered should become the next episode now.
 *
 * This is the one place where the two settings meet. Autoplay says an episode carries on by
 * itself; the Credits choice says what the credit segment is worth. `auto` means the credits are
 * not worth watching, so the handoff takes their place the moment they begin - no card and no
 * countdown. `ask` and `off` keep the credits on screen: the handoff belongs on the end-of-stream
 * path instead, after the file has played to its end.
 *
 * Repeat One is deliberately left out. It is an explicit request to play this episode again, so
 * the credits are allowed to finish before the repeat, rather than turning them into another
 * episode.
 */
export function creditsHandoff(
  autoplay: boolean,
  skipCredits: SkipMode,
  atCredits: boolean,
  repeat: RepeatMode = "none",
): boolean {
  return autoplay && repeat !== "one" && skipCredits === "auto" && atCredits
}

/**
 * Whether the end of an episode returns the viewer to its season page.
 *
 * With autoplay switched off, an episode that has run out is done: the player leaves the screen
 * and the season the episode belongs to comes back, rather than an ended picture waiting for a
 * press. A film is not an episode and keeps its ended panel, and a repeat choice is an explicit
 * request to stay, so neither leaves this way.
 */
export function leavesSeries(
  ended: boolean,
  isEpisode: boolean,
  autoplay: boolean,
  repeat: RepeatMode,
): boolean {
  return ended && isEpisode && !autoplay && repeat === "none"
}

/**
 * The one-line label the corner toast shows after an automatic handoff.
 *
 * It is the episode code the season rows use, zero-padded to the shape a viewer reads at a
 * glance (S01E02), then the episode's name. A special with no season number keeps its own name
 * rather than inventing a code the server did not give it.
 */
export function episodeTransitionLabel(episode: Item): string {
  const code =
    episode.ParentIndexNumber != null && episode.IndexNumber != null
      ? `S${String(episode.ParentIndexNumber).padStart(2, "0")}E${String(episode.IndexNumber).padStart(2, "0")}`
      : ""
  return [code, episode.Name].filter(Boolean).join(" · ") || "Next episode"
}
