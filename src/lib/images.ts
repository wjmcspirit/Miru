import { mediaUrl } from "./media"
import { getToken } from "./storage"
import type { HomeCardSize, Item } from "./types"

const ART_WIDTH = {
  poster: { small: 280, medium: 400, large: 480 },
  wide: { small: 480, medium: 640, large: 900 },
} as const

export function artWidth(layout: "poster" | "wide", size: HomeCardSize = "medium"): number {
  return ART_WIDTH[layout][size]
}

/**
 * The width the featured artwork on a title's own page is asked for at: a film's poster box is 320
 * of the app's own units, and this is the same figure for the poster at the head of a season's page.
 * One name states it for both, so the two pages cannot drift apart.
 */
export const FEATURED_ART_WIDTH = 900

function withKey(params: URLSearchParams) {
  const token = getToken()
  if (token) params.set("api_key", token)
  return params
}

export function imageUrl(
  itemId: string,
  imageType: "Primary" | "Backdrop" | "Thumb" | "Logo",
  options?: { maxWidth?: number; maxHeight?: number; tag?: string },
) {
  const params = new URLSearchParams()
  params.set("quality", "90")
  if (options?.maxWidth) params.set("maxWidth", String(options.maxWidth))
  if (options?.maxHeight) params.set("maxHeight", String(options.maxHeight))
  if (options?.tag) params.set("tag", options.tag)
  return mediaUrl(`/Items/${itemId}/Images/${imageType}?${withKey(params)}`)
}

export function userImageUrl(userId: string, tag?: string) {
  const params = new URLSearchParams({ quality: "90", maxWidth: "160" })
  if (tag) params.set("tag", tag)
  return mediaUrl(`/Users/${userId}/Images/Primary?${withKey(params)}`)
}

/** The item's own primary image, without borrowing series or album art. */
export function ownPrimarySrc(item: Item, maxWidth: number = ART_WIDTH.poster.medium) {
  if (item.ImageTags?.Primary) return imageUrl(item.Id, "Primary", { maxWidth, tag: item.ImageTags.Primary })
  if (item.PrimaryImageTag) return imageUrl(item.Id, "Primary", { maxWidth, tag: item.PrimaryImageTag })
  return null
}

export function primarySrc(item: Item, maxWidth: number = ART_WIDTH.poster.medium) {
  if (item.ImageTags?.Primary) {
    return imageUrl(item.Id, "Primary", { maxWidth, tag: item.ImageTags.Primary })
  }
  if (item.SeriesId && item.SeriesPrimaryImageTag) {
    return imageUrl(item.SeriesId, "Primary", { maxWidth, tag: item.SeriesPrimaryImageTag })
  }
  if (item.AlbumId && item.AlbumPrimaryImageTag) {
    return imageUrl(item.AlbumId, "Primary", { maxWidth, tag: item.AlbumPrimaryImageTag })
  }
  if (item.PrimaryImageTag) {
    return imageUrl(item.Id, "Primary", { maxWidth, tag: item.PrimaryImageTag })
  }
  return null
}

/** Show poster for an episode or series. Episode stills are left out. */
export function seriesPosterSrc(item: Item, maxWidth: number = ART_WIDTH.poster.medium) {
  if (item.Type === "Episode") {
    // An episode's own primary image is often a frame grab. Continue watching and poster shelves
    // ask for the show's artwork instead; if the series has no image, leave the card on its
    // placeholder rather than quietly turning an episode still into its poster.
    return item.SeriesId
      ? imageUrl(item.SeriesId, "Primary", { maxWidth, tag: item.SeriesPrimaryImageTag })
      : null
  }
  return primarySrc(item, maxWidth)
}

/**
 * One picture in the Continue watching artwork chain.
 *
 * The chain is described without URLs so it can be read and checked without a server or a
 * browser. `resumeArtwork` turns each step into the image address the card paints.
 */
export interface ResumeArtSource {
  /** Which layer of the priority this picture is: a title card, a backdrop, or a poster. */
  kind: "thumb" | "backdrop" | "poster"
  itemId: string
  imageType: "Thumb" | "Backdrop" | "Primary"
  tag?: string
}

export interface ResumeArtPlan {
  sources: ResumeArtSource[]
  /** The wordmark to lay over a backdrop that stands in for a title card. */
  logo: { itemId: string; tag?: string } | null
}

function thumbStep(item: Item): ResumeArtSource | null {
  const tag = item.ImageTags?.Thumb
  return tag ? { kind: "thumb", itemId: item.Id, imageType: "Thumb", tag } : null
}

function backdropStep(item: Item): ResumeArtSource | null {
  const tag = item.BackdropImageTags?.[0]
  return tag ? { kind: "backdrop", itemId: item.Id, imageType: "Backdrop", tag } : null
}

function posterStep(item: Item): ResumeArtSource | null {
  // A landscape primary is not a vertical poster: cropping it into a 2:3 frame would cut the
  // picture apart. It is left out and the wide chain's backdrop remains the last real picture.
  if ((item.PrimaryImageAspectRatio || 0) >= 1.3) return null
  const tag = item.ImageTags?.Primary || item.PrimaryImageTag
  return tag ? { kind: "poster", itemId: item.Id, imageType: "Primary", tag } : null
}

function uniqueSteps(steps: (ResumeArtSource | null)[]): ResumeArtSource[] {
  const seen = new Set<string>()
  const kept: ResumeArtSource[] = []
  for (const step of steps) {
    if (!step) continue
    const key = `${step.itemId}|${step.imageType}`
    if (seen.has(key)) continue
    seen.add(key)
    kept.push(step)
  }
  return kept
}

/**
 * The pictures a Continue watching card may paint, in priority order.
 *
 * A TV episode never offers its own still. Its artwork belongs to the series: the series title
 * card (Thumb), then the series backdrop, then the series poster. A film is its own owner and
 * follows the same order with its own artwork. The episode's parent backdrop tags travel in the
 * resume response, so a card has a wide picture even before the series' full record arrives; the
 * parent record adds the title card and the wordmark.
 */
export function resumeArtPlan(item: Item, parent: Item | null): ResumeArtPlan {
  if (item.Type === "Episode") {
    const series = parent && (!item.SeriesId || parent.Id === item.SeriesId) ? parent : null
    const seriesId = series?.Id || item.SeriesId || ""
    // The parent tags in the resume response are the series' own pictures. They are the first
    // choice until the full series record arrives, and the fallback if that read fails.
    const parentThumb: ResumeArtSource | null =
      item.ParentThumbItemId && item.ParentThumbImageTag
        ? { kind: "thumb", itemId: item.ParentThumbItemId, imageType: "Thumb", tag: item.ParentThumbImageTag }
        : null
    const parentBackdrop: ResumeArtSource | null =
      item.ParentBackdropItemId && item.ParentBackdropImageTags?.[0]
        ? {
            kind: "backdrop",
            itemId: item.ParentBackdropItemId,
            imageType: "Backdrop",
            tag: item.ParentBackdropImageTags[0],
          }
        : null
    const parentLogo = item.ParentLogoItemId && item.ParentLogoImageTag
      ? { itemId: item.ParentLogoItemId, tag: item.ParentLogoImageTag }
      : null
    // A title card is the evidence that the title is baked into the picture. When the series
    // has none, the backdrop is paired with the wordmark; when it has one, the card is used as
    // it is, with no second title laid over it.
    const thumb = (series ? thumbStep(series) : null) || parentThumb
    const backdrop = (series ? backdropStep(series) : null) || parentBackdrop
    const poster: ResumeArtSource | null = series
      ? posterStep(series)
      : seriesId
        ? { kind: "poster", itemId: seriesId, imageType: "Primary", tag: item.SeriesPrimaryImageTag }
        : null
    const logoTag = series?.ImageTags?.Logo
    return {
      sources: uniqueSteps([thumb, backdrop, poster]),
      logo: (seriesId && logoTag ? { itemId: seriesId, tag: logoTag } : null) || parentLogo,
    }
  }

  const logoTag = item.ImageTags?.Logo
  return {
    sources: uniqueSteps([thumbStep(item), backdropStep(item), posterStep(item)]),
    logo: logoTag ? { itemId: item.Id, tag: logoTag } : null,
  }
}

/**
 * The artwork a Continue watching card paints.
 *
 * Wide cards walk the chain in order. Poster cards take only the owner's vertical poster, so the
 * row keeps the same 2:3 shape and styling as every other poster row. No step ever names an
 * episode's own image: the owner is the series for an episode and the film for itself.
 */
export function resumeArtwork(
  item: Item,
  parent: Item | null,
  layout: "poster" | "wide",
  maxWidth: number,
): { sources: { kind: ResumeArtSource["kind"]; src: string }[]; logo: string | null } {
  const plan = resumeArtPlan(item, parent)
  const steps = layout === "poster" ? plan.sources.filter((step) => step.kind === "poster") : plan.sources
  const sources = steps.map((step) => ({
    kind: step.kind,
    src: imageUrl(step.itemId, step.imageType, { maxWidth, tag: step.tag }),
  }))
  const logo =
    layout === "wide" && plan.logo
      ? imageUrl(plan.logo.itemId, "Logo", { maxWidth: 420, maxHeight: 160, tag: plan.logo.tag })
      : null
  return { sources, logo }
}

/** Season artwork: the season's own poster, then the series poster. Episode stills are left out. */
export function seasonArtSrc(season: Item, series?: Item | null, maxWidth: number = ART_WIDTH.poster.medium) {
  return ownPrimarySrc(season, maxWidth) || (series ? primarySrc(series, maxWidth) : null)
}

function ownBackdropUrl(item: Item, maxWidth: number) {
  if (item.BackdropImageTags?.[0]) {
    return imageUrl(item.Id, "Backdrop", { maxWidth, tag: item.BackdropImageTags[0] })
  }
  return null
}

/**
 * The item's own backdrop, and nothing else: no parent's artwork, no poster.
 *
 * `backdropSrc` deliberately borrows the artwork of the item that holds one - an episode's series,
 * an album's artist - because a still belongs to the show. A film is not like that: its parent is
 * the library it sits in, and the image a library holds for itself is not this film's artwork.
 * Painting it behind a film puts a library's own banner - very often a wordmark of the library's
 * name - under a film's title, which reads as a splash screen rather than as the film on screen.
 */
export function ownBackdropSrc(item: Item, maxWidth: number = 1920) {
  return ownBackdropUrl(item, maxWidth)
}

/**
 * The artwork a hero paints for the title it is featuring: the title's own backdrop, and its own
 * poster when it has none.
 *
 * Never another title's artwork and never a library's: the hero names one title and shows that
 * title, so a series with no backdrop of its own shows its poster rather than the picture of the
 * shelf it stands on.
 */
export function heroArt(item: Item) {
  // The artwork a hero actually paints: the title's own backdrop, or the backdrop of the item that
  // holds one for it - a series for its episodes. It is deliberately not the poster: a turn preloads
  // this URL before it happens, and decoding the poster while the screen paints the series backdrop
  // would leave the incoming picture still loading when the copy arrives.
  return backdropSrc(item)
}

/** The backdrop of the item that holds one for this one, such as a series. */
function parentBackdropUrl(item: Item, maxWidth: number) {
  if (item.ParentBackdropItemId && item.ParentBackdropImageTags?.[0]) {
    return imageUrl(item.ParentBackdropItemId, "Backdrop", {
      maxWidth,
      tag: item.ParentBackdropImageTags[0],
    })
  }
  return null
}

function backdropUrl(item: Item, maxWidth: number) {
  return ownBackdropUrl(item, maxWidth) || parentBackdropUrl(item, maxWidth)
}

export function backdropSrc(item: Item, maxWidth: number = backdropWidth()) {
  return backdropUrl(item, maxWidth)
}

/**
 * The width a full-screen backdrop is asked for.
 *
 * It used to be a flat 1920, which is right at 1080p and visibly soft on a 4K panel: the server
 * was asked for a picture a quarter of the pixels the screen would draw it at. The screen's own
 * width is what it is asked for now, rounded to the nearest hundred so the same panel keeps one
 * cache entry, and held between 1920 and 3840 - a browser window a few hundred pixels wide still
 * gets a picture worth filling it with.
 */
function backdropWidth() {
  // The checks import this module in Node, where there is no window: the figure they and a
  // fresh install read is the 1080p one.
  if (typeof window === "undefined") return 1920
  const screen = Math.round((window.innerWidth * (window.devicePixelRatio || 1)) / 100) * 100
  return Math.min(3840, Math.max(1920, screen || 1920))
}

function ownThumbUrl(item: Item, maxWidth: number) {
  if (item.ImageTags?.Thumb) return imageUrl(item.Id, "Thumb", { maxWidth, tag: item.ImageTags.Thumb })
  return null
}

/** The thumb of the item that holds one for this one, such as a series. */
function parentThumbUrl(item: Item, maxWidth: number) {
  if (item.ParentThumbItemId && item.ParentThumbImageTag) {
    return imageUrl(item.ParentThumbItemId, "Thumb", { maxWidth, tag: item.ParentThumbImageTag })
  }
  return null
}

function thumbOnly(item: Item, maxWidth: number) {
  return ownThumbUrl(item, maxWidth) || parentThumbUrl(item, maxWidth)
}

/** Wide library art for a title. Portrait posters and person photos are left out. */
export function wideBackdrop(item: Item | null | undefined) {
  if (!item) return null
  const backdrop = backdropSrc(item)
  if (backdrop) return backdrop
  const thumb = thumbOnly(item, 1920)
  if (thumb) return thumb
  if ((item.PrimaryImageAspectRatio || 0) >= 1.4) return primarySrc(item, 1600)
  return null
}

const warmed: string[] = []
const loaded = new Map<string, Promise<boolean>>()

/** Decode an artwork URL once and remember whether it is usable. */
export function loadImage(url: string) {
  const existing = loaded.get(url)
  if (existing) return existing
  const promise = new Promise<boolean>((resolve) => {
    const image = new Image()
    image.crossOrigin = "anonymous"
    image.decoding = "async"
    image.onload = () => resolve(true)
    image.onerror = () => resolve(false)
    image.src = url
  })
  loaded.set(url, promise)
  return promise
}

export function warmImage(url: string | null | undefined) {
  if (!url || warmed.includes(url)) return
  warmed.push(url)
  if (warmed.length > 24) warmed.shift()
  void loadImage(url)
}

/**
 * Ask for the picture a card is about to draw, in the card's own mode.
 *
 * A card paints a plain `<img>`; a preload that asks with CORS - `loadImage`, which is the stage's
 * own copy, made to read a picture's colour - is a *second* request the browser keeps apart from
 * the card's, so the card still waits for its own. This asks the way the card does, without the
 * CORS flag, and the request the ring starts is the one the card's picture is answered from.
 *
 * Nothing is remembered here: the browser already knows which pictures it has asked for, and a
 * second `Image` of one it holds - or is still fetching - is answered without another request.
 */
export function preloadPicture(url: string | null | undefined) {
  if (!url) return
  const image = new Image()
  image.decoding = "async"
  image.src = url
}

/** How long the ring rests on a card before the pictures beside it are asked for too. */
const WARM_BESIDE_MS = 140
let besideTimer = 0
let besideSeat: HTMLElement | null = null

/** The URL of the picture a control is drawing, if it is drawing one. */
function pictureOf(node: Element | null) {
  const image = node?.querySelector("img")
  return image?.getAttribute("src") || ""
}

/**
 * Start the artwork of the card the remote has just landed on, and of the two beside it once the
 * ring stops.
 *
 * A card's picture is `loading="lazy"`, so the browser decides when to fetch it by how far it is
 * from the screen - a rule made for a web page over the network, not for a remote moving one card
 * at a time on a television. On a slow link the ring can land on a card whose picture has not been
 * asked for at all yet, and the viewer watches the placeholder fill in under it. Asking for it here
 * starts the request on the press that chose it; the neighbours are asked for a beat later, because
 * the next press is almost always one of them, and a picture already on its way is a picture that
 * is drawn the moment the ring arrives. Only a card that has stopped under the ring warms them, so
 * holding a direction down asks for one picture per step rather than three.
 */
export function warmAround(node: HTMLElement) {
  const card = node.closest<HTMLElement>(".card, .episode")
  if (!card) return
  preloadPicture(pictureOf(card))
  besideSeat = card
  window.clearTimeout(besideTimer)
  besideTimer = window.setTimeout(() => {
    const seat = besideSeat
    besideSeat = null
    if (!seat || !seat.isConnected || document.activeElement !== seat) return
    const siblings = seat.parentElement ? Array.from(seat.parentElement.children) : []
    const at = siblings.indexOf(seat)
    if (at < 0) return
    preloadPicture(pictureOf(siblings[at - 1] || null))
    preloadPicture(pictureOf(siblings[at + 1] || null))
  }, WARM_BESIDE_MS)
}

/**
 * Settle the artwork a card is drawing, so that card paints a decoded picture rather than an empty
 * box that is repainted once the decode lands.
 *
 * `loadImage` warms a URL on the app's behalf - a hero's next slide, the picture a hover is about
 * to ask for - with a copy of its own. A card cannot wait on that copy: the image it paints is its
 * own `<img>`, and a second `Image()` of the same picture is a second request that the card still
 * has to draw (and one a server the viewer addresses directly answers without the CORS headers
 * `loadImage` asks for). So the decode is asked of the element itself: `decode()` resolves once the
 * frame is ready to draw - at once for a picture that is already decoded, including one a preload
 * has warmed - and rejects for a picture that will not draw at all, which the card's own `onError`
 * handles by stepping down its fallback chain.
 */
export function artworkDecoded(image: HTMLImageElement): Promise<boolean> {
  if (typeof image.decode !== "function") return Promise.resolve(image.naturalWidth > 0)
  return image.decode().then(
    () => image.naturalWidth > 0,
    () => false,
  )
}

export function thumbSrc(item: Item, maxWidth: number = ART_WIDTH.wide.medium) {
  if (item.ImageTags?.Thumb) {
    return imageUrl(item.Id, "Thumb", { maxWidth, tag: item.ImageTags.Thumb })
  }
  if (item.ParentThumbItemId && item.ParentThumbImageTag) {
    return imageUrl(item.ParentThumbItemId, "Thumb", { maxWidth, tag: item.ParentThumbImageTag })
  }
  return backdropUrl(item, maxWidth) || primarySrc(item, maxWidth)
}

/** Still that belongs to this episode. Parent series art is left out. */
export function episodeOwnStill(item: Item, maxWidth: number = ART_WIDTH.wide.medium) {
  return ownPrimarySrc(item, maxWidth) || ownThumbUrl(item, maxWidth) || ownBackdropUrl(item, maxWidth)
}

/** Episode card art: the episode still, then artwork from the loaded series or season. */
export function episodeStillSrc(item: Item, maxWidth: number = ART_WIDTH.wide.medium, series?: Item | null) {
  const own = episodeOwnStill(item, maxWidth)
  if (own) return own
  if (!series || series.Id === item.Id) return null
  return primarySrc(series, maxWidth) || thumbSrc(series, maxWidth)
}

/**
 * Landscape artwork for an episode's detail panel. The episode's own still comes
 * first, then the wide art of the series it belongs to, so a 16:9 frame is never
 * filled with a portrait poster: `PrimaryImageAspectRatio` describes the
 * episode's own primary image, and a primary that is known to be portrait is
 * skipped in favour of the episode's thumb or backdrop.
 */
export function episodeWideStill(item: Item, maxWidth: number = ART_WIDTH.wide.large) {
  const ratio = item.PrimaryImageAspectRatio
  // A primary that is known to be portrait is not a still: leave it out.
  const still = ratio && ratio < 1.4 ? null : ownPrimarySrc(item, maxWidth)
  return (
    still ||
    ownThumbUrl(item, maxWidth) ||
    ownBackdropUrl(item, maxWidth) ||
    parentBackdropUrl(item, maxWidth) ||
    parentThumbUrl(item, maxWidth)
  )
}

/**
 * Live TV cards prefer artwork owned by the airing episode. Landscape cards use a backdrop or
 * episode thumbnail before the primary image (which is often a portrait frame); portrait cards
 * prefer that primary variant when present.
 */
export function liveEpisodeArtworkCandidates(
  item: Item,
  maxWidth: number = ART_WIDTH.wide.medium,
  layout: "poster" | "wide" = "wide",
) {
  const primary = ownPrimarySrc(item, maxWidth)
  const thumb = ownThumbUrl(item, maxWidth)
  const backdrop = ownBackdropUrl(item, maxWidth)
  const candidates = layout === "poster" ? [primary, backdrop, thumb] : [backdrop, thumb, primary]
  return candidates.filter((src, index): src is string => Boolean(src) && candidates.indexOf(src) === index)
}

function logoSize(options?: { maxWidth?: number; maxHeight?: number }) {
  return { maxWidth: options?.maxWidth ?? 800, maxHeight: options?.maxHeight ?? 240 }
}

export function logoSrc(item: Item, options?: { maxWidth?: number; maxHeight?: number }) {
  const size = logoSize(options)
  if (item.ImageTags?.Logo) {
    return imageUrl(item.Id, "Logo", { ...size, tag: item.ImageTags.Logo })
  }
  if (item.ParentLogoItemId && item.ParentLogoImageTag) {
    return imageUrl(item.ParentLogoItemId, "Logo", { ...size, tag: item.ParentLogoImageTag })
  }
  return null
}

/** The logo endpoint with no version tag. Unlike `logoSrc`, this does not claim a wordmark exists:
 * it is the URL to ask while a page is open, so a wordmark the server is still downloading can be
 * found as soon as it reaches disk without waiting for the item to be read again.
 *
 * Only items whose logo is their own are watched. A collection borrows a member's logo from the
 * image endpoint, so probing one would put a film's wordmark over the collection's name; people,
 * seasons and other items have no wordmark of their own to wait for either. */
export function probeLogoSrc(item: Item, options?: { maxWidth?: number; maxHeight?: number }) {
  const ownerId =
    item.Type === "Episode"
      ? item.SeriesId
      : item.Type === "Movie" || item.Type === "Series"
        ? item.Id
        : null
  return ownerId ? imageUrl(ownerId, "Logo", logoSize(options)) : null
}

export function trickplayUrl(itemId: string, width: number, index: number, mediaSourceId?: string) {
  const params = new URLSearchParams()
  if (mediaSourceId) params.set("mediaSourceId", mediaSourceId)
  return mediaUrl(`/Videos/${itemId}/Trickplay/${width}/${index}.jpg?${withKey(params)}`)
}
