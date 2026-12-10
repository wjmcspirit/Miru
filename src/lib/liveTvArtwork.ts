import * as api from "./api"
import { artWidth, imageUrl, logoSrc } from "./images"
import {
  exactArtworkName,
  liveArtKind,
  liveArtworkOrder,
  ownerKinds,
  pickOwner,
  sameArtworkName,
  type ArtworkKind,
  type ArtworkLayout,
  type LiveArtKind,
} from "./liveTvArt"
import type { HomeCardSize, Item } from "./types"

interface ArtworkCandidate {
  src: string
  item: Item
  kind: ArtworkKind
}

interface PickedArtwork {
  src: string
  item: Item
  kind: LiveArtKind
}

export interface LiveTvArtwork extends PickedArtwork {
  /** The show or film wordmark, drawn over a backdrop or a station template. */
  logo: string | null
}

const LOOKUP_LIMIT = 160
const LOOKUP_RATIO_LIMIT = 640
const lookups = new Map<string, Promise<LiveTvArtwork | null>>()
const ratios = new Map<string, Promise<number | null>>()

function programEpisodeTitle(program: Item) {
  return (
    program.EpisodeTitle ||
    (program.Name && program.ChannelName && !sameArtworkName(program.Name, program.ChannelName) ? program.Name : "")
  )
}

function programSeriesName(program: Item) {
  if (program.SeriesName) return program.SeriesName
  if (program.Name && program.EpisodeTitle && !sameArtworkName(program.Name, program.EpisodeTitle)) return program.Name
  return program.Name
}

function findCurrentEpisode(program: Item, items: Item[]) {
  const title = programEpisodeTitle(program)
  if (!title) return null
  const seriesName = programSeriesName(program)
  const named = items.filter((item) => item.Type === "Episode" && exactArtworkName(item.Name, title))
  const compatible = named.filter((item) => {
    if (seriesName && item.SeriesName && !sameArtworkName(item.SeriesName, seriesName)) return false
    if (program.SeasonNumber != null && item.ParentIndexNumber != null && item.ParentIndexNumber !== program.SeasonNumber) return false
    if (program.EpisodeNumber != null && item.IndexNumber != null && item.IndexNumber !== program.EpisodeNumber) return false
    return true
  })
  // An exact series name is stronger evidence than a substring match when two shows share a word.
  const exactSeries = seriesName ? compatible.filter((item) => exactArtworkName(item.SeriesName, seriesName)) : []
  const pool = exactSeries.length > 0 ? exactSeries : compatible
  return (
    pool.find(
      (item) =>
        (program.SeasonNumber == null || item.ParentIndexNumber === program.SeasonNumber) &&
        (program.EpisodeNumber == null || item.IndexNumber === program.EpisodeNumber),
    ) ||
    pool[0] ||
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

function ownCandidates(item: Item, width: number, layout: ArtworkLayout): ArtworkCandidate[] {
  const tags: Partial<Record<ArtworkKind, string>> = {
    Backdrop: item.BackdropImageTags?.[0],
    Thumb: item.ImageTags?.Thumb,
    Primary: item.ImageTags?.Primary || item.PrimaryImageTag,
  }
  return liveArtworkOrder(layout).flatMap((kind) => {
    const tag = tags[kind]
    return tag ? [candidate(item, kind, tag, width)] : []
  })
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

async function choose(candidates: ArtworkCandidate[], layout: ArtworkLayout): Promise<PickedArtwork | null> {
  for (const entry of candidates) {
    const ratio = await imageRatio(entry.src)
    if (ratio == null) continue
    const kind = liveArtKind(entry.kind, ratio, layout)
    if (kind) return { src: entry.src, item: entry.item, kind }
  }
  return null
}

async function namedOwner(userId: string, name: string, kind: "Series" | "Movie") {
  const found = await api.liveTvArtworkSearch(userId, name, kind).catch(() => ({ Items: [] as Item[] }))
  return pickOwner(found.Items || [], name)
}

/**
 * The series or film that owns the airing programme. The guide's own image fields are never
 * trusted for an episode: the search finds the owner and only that owner's art is used.
 */
async function findOwner(userId: string, program: Item | null): Promise<Item | null> {
  if (!program) return null
  const kinds = ownerKinds(program)
  const name = programSeriesName(program)
  if (name) {
    for (const kind of kinds) {
      const owner = await namedOwner(userId, name, kind)
      if (owner) return owner
    }
  }
  if (kinds[0] !== "Series") return null
  const title = programEpisodeTitle(program)
  if (!title) return null
  const found = await api.liveTvArtworkSearch(userId, title, "Episode").catch(() => ({ Items: [] as Item[] }))
  const episode = findCurrentEpisode(program, found.Items || [])
  if (episode?.SeriesId) {
    const exact = await api.itemsByIds(userId, [episode.SeriesId]).catch(() => null)
    const series = (exact?.Items || []).find((item) => item.Id === episode.SeriesId)
    if (series) return series
  }
  if (episode?.SeriesName) return namedOwner(userId, episode.SeriesName, "Series")
  return null
}

async function resolve(
  userId: string,
  program: Item | null,
  channel: Item,
  layout: ArtworkLayout,
  size: HomeCardSize,
): Promise<LiveTvArtwork | null> {
  const width = artWidth(layout, size)
  const owner = await findOwner(userId, program)

  if (owner) {
    const picked = await choose(ownCandidates(owner, width, layout), layout)
    if (picked) {
      return {
        ...picked,
        logo: picked.kind === "backdrop" ? logoSrc(owner, { maxWidth: 420, maxHeight: 160 }) : null,
      }
    }
  }

  // A portrait card has no official poster to draw. It keeps the branded station template rather
  // than cropping a wide channel banner into a 2:3 frame.
  if (layout === "poster") return null

  const station = await choose(ownCandidates(channel, width, "wide"), "wide")
  if (!station) return null
  return {
    ...station,
    kind: "channel",
    logo: owner ? logoSrc(owner, { maxWidth: 420, maxHeight: 160 }) : null,
  }
}

/** Reuse current-program artwork lookups when focus rests on the same guide item again. */
export function cachedLiveTvArtwork(
  userId: string,
  program: Item | null,
  channel: Item,
  layout: ArtworkLayout,
  size: HomeCardSize,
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
  ].join("|")
  const existing = lookups.get(key)
  if (existing) return existing
  const result = resolve(userId, program, channel, layout, size).catch(() => null)
  lookups.set(key, result)
  while (lookups.size > LOOKUP_LIMIT) {
    const oldest = lookups.keys().next().value
    if (!oldest) break
    lookups.delete(oldest)
  }
  return result
}
