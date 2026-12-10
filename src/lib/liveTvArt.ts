import type { Item } from "./types"

export type ArtworkKind = "Backdrop" | "Thumb" | "Primary"
export type ArtworkLayout = "poster" | "wide"

/**
 * What the picture is. `thumb` is a wide title card with the name already in the art; `backdrop`
 * is a wide frame that needs the wordmark; `poster` is a 2:3 poster drawn over a blurred fill;
 * `channel` is the broadcaster's own branded card, used only when the programme has no owner art.
 */
export type LiveArtKind = "thumb" | "backdrop" | "poster" | "channel"

export function artworkName(value: string | undefined) {
  return (value || "")
    .toLowerCase()
    .replace(/^the\s+/, "")
    .replace(/[^a-z0-9]/g, "")
}

export function exactArtworkName(left: string | undefined, right: string | undefined) {
  const a = artworkName(left)
  const b = artworkName(right)
  return Boolean(a && b && a === b)
}

export function sameArtworkName(left: string | undefined, right: string | undefined) {
  const a = artworkName(left)
  const b = artworkName(right)
  // A prefix is a safe near-match ("RuPaul's Drag Race" / "... UK"); a substring is not, because
  // "Girls" sits inside "The Golden Girls" without naming the same show.
  return Boolean(a && b && (a === b || a.startsWith(b) || b.startsWith(a)))
}

/**
 * The owner a search result names. An exact normalized name wins over a substring: a programme
 * called "Girls" must not borrow "The Golden Girls" just because that result came first.
 */
export function pickOwner(items: Item[], name: string): Item | null {
  return items.find((item) => exactArtworkName(item.Name, name)) || items.find((item) => sameArtworkName(item.Name, name)) || null
}

/**
 * Which library kind to ask for first. A film channel carries no episode data, so it asks for the
 * film before a series that happens to share its name; an episodic programme asks for the series
 * first. The other kind remains a fallback.
 */
export function ownerKinds(
  program: Pick<Item, "EpisodeTitle" | "SeasonNumber" | "EpisodeNumber">,
): Array<"Series" | "Movie"> {
  const episodic = Boolean(program.EpisodeTitle || program.SeasonNumber != null || program.EpisodeNumber != null)
  return episodic ? ["Series", "Movie"] : ["Movie", "Series"]
}

/**
 * The owner's pictures, in the order a card wants them. A live programme never offers its own
 * still: the owner is the series or film, so a freeze-frame from the broadcast cannot enter.
 */
export function liveArtworkOrder(layout: ArtworkLayout): ArtworkKind[] {
  return layout === "poster" ? ["Primary"] : ["Thumb", "Backdrop", "Primary"]
}

/**
 * Whether a picture suits the card's shape. A title card or backdrop must be wide; a portrait
 * card accepts only a genuinely vertical primary (a near-square image is not a 2:3 poster); a
 * wide primary is used as a backdrop with the wordmark instead.
 */
export function liveArtKind(kind: ArtworkKind, ratio: number, layout: ArtworkLayout): LiveArtKind | null {
  if (layout === "poster") return kind === "Primary" && ratio < 0.9 ? "poster" : null
  if (kind === "Thumb" || kind === "Backdrop") {
    if (ratio < 1.25) return null
    return kind === "Thumb" ? "thumb" : "backdrop"
  }
  return ratio >= 1.3 ? "backdrop" : "poster"
}
