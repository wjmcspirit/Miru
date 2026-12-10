import * as api from "./api"
import { artWidth, imageUrl } from "./images"
import type { HomeCardSize, Item } from "./types"

type ArtworkKind = "Backdrop" | "Thumb" | "Primary"
type ArtworkLayout = "poster" | "wide"

interface ArtworkCandidate {
  src: string
  item: Item
  kind: ArtworkKind
}

export interface LiveTvArtwork {
  /** The selected URL for a card; the Stage uses `item` to request this same tagged source at screen size. */
  src: string
  item: Item
  ratio: number
}

interface Choice {
  primary: LiveTvArtwork | null
  fallback: LiveTvArtwork | null
}

const LOOKUP_LIMIT = 160
const LOOKUP_RATIO_LIMIT = 640
const lookups = new Map<string, Promise<LiveTvArtwork | null>>()
const ratios = new Map<string, Promise<number | null>>()

function artworkName(value: string | undefined) {
  return (value || "")
    .toLowerCase()
    .replace(/^the\s+/, "")
    .replace(/[^a-z0-9]/g, "")
}

function sameArtworkName(left: string | undefined, right: string | undefined) {
  const a = artworkName(left)
  const b = artworkName(right)
  return Boolean(a && b && (a === b || a.includes(b) || b.includes(a)))
}

function programEpisodeTitle(program: Item) {
  return (
    program.EpisodeTitle ||
    (program.Name && program.ChannelName && !sameArtworkName(program.Name, program.ChannelName) ? program.Name : "")
  )
}

function programSeriesName(program: Item) {
  if (program.SeriesName) return program.SeriesName
  if (program.Name && program.EpisodeTitle && !sameArtworkName(program.Name, program.EpisodeTitle)) return program.Name
  return program.Name && sameArtworkName(program.Name, program.ChannelName) ? program.Name : undefined
}

function findCurrentEpisode(program: Item, items: Item[]) {
  const title = programEpisodeTitle(program)
  if (!title) return null
  const seriesName = programSeriesName(program)
  const named = items.filter((item) => item.Type === "Episode" && artworkName(item.Name) === artworkName(title))
  const compatible = named.filter((item) => {
    if (seriesName && item.SeriesName && !sameArtworkName(item.SeriesName, seriesName)) return false
    if (program.SeasonNumber != null && item.ParentIndexNumber != null && item.ParentIndexNumber !== program.SeasonNumber) return false
    if (program.EpisodeNumber != null && item.IndexNumber != null && item.IndexNumber !== program.EpisodeNumber) return false
    return true
  })
  return (
    compatible.find(
      (item) =>
        (program.SeasonNumber == null || item.ParentIndexNumber === program.SeasonNumber) &&
        (program.EpisodeNumber == null || item.IndexNumber === program.EpisodeNumber),
    ) ||
    compatible[0] ||
    null
  )
}

function sourceItem(item: Item, kind: ArtworkKind, tag: string) {
  const {
    ImageTags: _images,
    PrimaryImageTag: _primary,
    BackdropImageTags: _backdrops,
    ParentBackdropItemId: _parentBackdropId,
    ParentBackdropImageTags: _parentBackdrops,
    ParentThumbItemId: _parentThumbId,
    ParentThumbImageTag: _parentThumb,
    ...base
  } = item
  const cleaned: Item = { ...base }
  if (kind === "Backdrop") cleaned.BackdropImageTags = [tag]
  else cleaned.ImageTags = { [kind]: tag }
  return cleaned
}

function candidate(item: Item, kind: ArtworkKind, tag: string, width: number): ArtworkCandidate {
  return {
    src: imageUrl(item.Id, kind, { maxWidth: width, tag }),
    item: sourceItem(item, kind, tag),
    kind,
  }
}

function ownCandidates(item: Item, width: number, layout: ArtworkLayout, kinds?: ArtworkKind[]): ArtworkCandidate[] {
  const tags: Partial<Record<ArtworkKind, string>> = {
    Backdrop: item.BackdropImageTags?.[0],
    Thumb: item.ImageTags?.Thumb,
    Primary: item.ImageTags?.Primary || item.PrimaryImageTag,
  }
  const order: ArtworkKind[] =
    kinds ||
    (layout === "poster" ? ["Primary", "Backdrop", "Thumb"] : ["Backdrop", "Thumb", "Primary"])
  return order.flatMap((kind) => {
    const tag = tags[kind]
    return tag ? [candidate(item, kind, tag, width)] : []
  })
}

function inheritedCandidates(item: Item, width: number, layout: ArtworkLayout): ArtworkCandidate[] {
  const candidates: ArtworkCandidate[] = []
  if (item.ParentBackdropItemId && item.ParentBackdropImageTags?.[0]) {
    candidates.push(
      candidate(
        { Id: item.ParentBackdropItemId, Name: item.SeriesName || item.Name, Type: "Series" },
        "Backdrop",
        item.ParentBackdropImageTags[0],
        width,
      ),
    )
  }
  if (item.ParentThumbItemId && item.ParentThumbImageTag) {
    candidates.push(
      candidate(
        { Id: item.ParentThumbItemId, Name: item.SeriesName || item.Name, Type: "Series" },
        "Thumb",
        item.ParentThumbImageTag,
        width,
      ),
    )
  }
  return layout === "poster" ? candidates.reverse() : candidates
}

function imageRatio(src: string) {
  const existing = ratios.get(src)
  if (existing) return existing
  const read = new Promise<number | null>((resolve) => {
    const image = new Image()
    image.onload = () => resolve(image.naturalHeight > 0 ? image.naturalWidth / image.naturalHeight : null)
    image.onerror = () => resolve(null)
    image.src = src
  })
  ratios.set(src, read)
  while (ratios.size > LOOKUP_RATIO_LIMIT) {
    const oldest = ratios.keys().next().value
    if (!oldest) break
    ratios.delete(oldest)
  }
  return read
}

async function choose(candidates: ArtworkCandidate[], layout: ArtworkLayout, requireLandscape: boolean): Promise<Choice> {
  let fallback: LiveTvArtwork | null = null
  for (const entry of candidates) {
    const ratio = await imageRatio(entry.src)
    if (ratio == null) continue
    const item =
      entry.kind === "Primary"
        ? { ...entry.item, PrimaryImageAspectRatio: ratio }
        : entry.item
    fallback = { src: entry.src, item, ratio }
    if (layout === "poster" || ratio >= 1.25) return { primary: fallback, fallback }
  }
  return { primary: requireLandscape ? null : fallback, fallback }
}

async function resolve(
  userId: string,
  program: Item | null,
  channel: Item,
  layout: ArtworkLayout,
  size: HomeCardSize,
  requireLandscape: boolean,
): Promise<LiveTvArtwork | null> {
  const width = artWidth(layout, size)
  let episode: Item | null = null
  if (program) {
    const title = programEpisodeTitle(program)
    if (title) {
      const found = await api.liveTvArtworkSearch(userId, title, "Episode").catch(() => ({ Items: [] as Item[] }))
      episode = findCurrentEpisode(program, found.Items || [])
    }
  }

  let episodeFallback: LiveTvArtwork | null = null
  if (episode) {
    const own = await choose(ownCandidates(episode, width, layout), layout, requireLandscape)
    if (own.primary) return own.primary
    episodeFallback = own.fallback

    const inherited = await choose(inheritedCandidates(episode, width, layout), layout, requireLandscape)
    if (inherited.primary) return inherited.primary
    episodeFallback ||= inherited.fallback
  }

  // Some guides expose artwork directly on the program entry instead of an episode id/title.
  if (program) {
    const direct = await choose(
      [...ownCandidates(program, width, layout), ...inheritedCandidates(program, width, layout)],
      layout,
      requireLandscape,
    )
    if (direct.primary) return direct.primary
    episodeFallback ||= direct.fallback
  }

  const seriesName = episode?.SeriesName || (program ? programSeriesName(program) || program.Name : undefined)
  let seriesFallback: LiveTvArtwork | null = null
  if (seriesName) {
    const found = await api.liveTvArtworkSearch(userId, seriesName, "Series").catch(() => ({ Items: [] as Item[] }))
    const series = (found.Items || []).find((item) => item.Type === "Series" && sameArtworkName(item.Name, seriesName))
    if (series) {
      const art = await choose(ownCandidates(series, width, layout), layout, requireLandscape)
      if (art.primary) return art.primary
      seriesFallback = art.fallback
    }
  }

  // A channel may expose a real backdrop or thumbnail, but its logo is intentionally never used
  // as a landscape hero. If none of these sources fits, the Stage keeps its neutral fallback.
  const channelCandidates = [
    ...ownCandidates(channel, width, layout, ["Backdrop", "Thumb"]),
    ...inheritedCandidates(channel, width, layout),
  ]
  const channelArt = await choose(channelCandidates, layout, requireLandscape)
  if (channelArt.primary) return channelArt.primary
  if (requireLandscape) return null
  return episodeFallback || seriesFallback || channelArt.fallback
}

/** Reuse current-program artwork lookups when focus rests on the same guide item again. */
export function cachedLiveTvArtwork(
  userId: string,
  program: Item | null,
  channel: Item,
  layout: ArtworkLayout,
  size: HomeCardSize,
  requireLandscape = false,
) {
  const key = [
    userId,
    channel.Id,
    program?.Id || "no-program",
    program?.EpisodeTitle || "",
    program?.SeasonNumber ?? "",
    program?.EpisodeNumber ?? "",
    layout,
    size,
    requireLandscape ? "wide-only" : "allow-fallback",
  ].join("|")
  const existing = lookups.get(key)
  if (existing) return existing
  const result = resolve(userId, program, channel, layout, size, requireLandscape).catch(() => null)
  lookups.set(key, result)
  while (lookups.size > LOOKUP_LIMIT) {
    const oldest = lookups.keys().next().value
    if (!oldest) break
    lookups.delete(oldest)
  }
  return result
}
