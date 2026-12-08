import type { LibraryEntry, MediaItem } from "./mediaLibrary"
import type { TunarrProgram } from "./tunarr"
import { tidyEpisodeTitle } from "./tunarr"

/**
 * Tunarr's guide only knows what the files tell it: when a file was never matched to an episode its
 * <sub-title> is the release name and it has no description. The library has both - and, once a
 * show is matched, TMDb names and synopses for its episodes - so the guide borrows them by matching
 * the show name and the season/episode numbers.
 */

let memo: { source: Map<string, LibraryEntry>; size: number; index: Map<string, LibraryEntry> } | null = null

function showKey(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "")
}

export function episodeKey(show: string, season: number, episode: number) {
  return showKey(show) + "|" + season + "|" + episode
}

const GENERIC_NAMES = /^(episode\s*\d*|untitled|unknown|no title)$/i

/** A usable episode title out of whatever the file or the provider offered. */
export function guideTitle(value: string | undefined) {
  if (!value) return ""
  const cleaned = tidyEpisodeTitle(value).trim()
  return !cleaned || GENERIC_NAMES.test(cleaned) ? "" : cleaned
}

function episodeIndex(entries: Map<string, LibraryEntry>) {
  if (memo && memo.source === entries && memo.size === entries.size) return memo.index
  const index = new Map<string, LibraryEntry>()
  for (const entry of entries.values()) {
    const item = entry.item
    if (item.Type !== "Episode" || !item.SeriesName) continue
    const season = item.ParentIndexNumber
    const episode = item.IndexNumber
    if (!Number.isFinite(season) || !Number.isFinite(episode)) continue
    const key = episodeKey(item.SeriesName, season!, episode!)
    if (!index.has(key)) index.set(key, entry)
  }
  memo = { source: entries, size: entries.size, index }
  return index
}

/**
 * Fill in what Tunarr could not: a readable episode title, and a description when the guide has
 * none. `describe` is the library's own metadata overlay, so a show TMDb already described gives
 * its real episode name; `warm` asks about shows that have not been described yet.
 */
export function enrichGuidePrograms(
  programs: TunarrProgram[],
  entries: Map<string, LibraryEntry>,
  describe: (item: MediaItem) => MediaItem = (item) => item,
  warm: (seriesId: string) => void = () => {},
): TunarrProgram[] {
  const index = episodeIndex(entries)
  if (index.size === 0) return programs
  let changed = false
  const items = programs.map((program) => {
    const ownTitle = guideTitle(program.EpisodeTitle)
    if (program.SeasonNumber === undefined || program.EpisodeNumber === undefined) {
      if (ownTitle === (program.EpisodeTitle || "") || (!ownTitle && !program.EpisodeTitle)) return program
      changed = true
      return { ...program, EpisodeTitle: ownTitle || undefined }
    }
    const entry = index.get(episodeKey(program.Name, program.SeasonNumber, program.EpisodeNumber))
    if (!entry) {
      if (ownTitle === (program.EpisodeTitle || "") || (!ownTitle && !program.EpisodeTitle)) return program
      changed = true
      return { ...program, EpisodeTitle: ownTitle || undefined }
    }
    if (entry.item.SeriesId) warm(entry.item.SeriesId)
    const described = describe(entry.item)
    const episodeTitle = ownTitle || guideTitle(described.Name) || guideTitle(entry.item.Name) || undefined
    const overview = program.Overview || described.Overview || entry.item.Overview
    if (episodeTitle === program.EpisodeTitle && overview === program.Overview) return program
    changed = true
    return { ...program, EpisodeTitle: episodeTitle, Overview: overview }
  })
  return changed ? items : programs
}
