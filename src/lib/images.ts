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

export function backdropSrc(item: Item) {
  return backdropUrl(item, backdropWidth())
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

/**
 * Where a backdrop keeps its subject, as a background position.
 *
 * Read from the picture's own shape rather than centring every frame: a very wide still is held on
 * its middle, a 16:9 frame a little right of centre (where a film's artwork usually stands), and a
 * squarer frame further right still and nearer its top, which is where a portrait-ish still puts its
 * faces. The copy is drawn over the left of the frame, so the right of it is where the picture is
 * left to be looked at.
 */
export function artworkFocus(image: HTMLImageElement) {
  const width = image.naturalWidth
  const height = image.naturalHeight
  if (!width || !height) return { x: 58, y: 10 }
  const ratio = width / height
  if (ratio >= 1.85) return { x: 50, y: 6 }
  if (ratio >= 1.6) return { x: 58, y: 10 }
  if (ratio >= 1.3) return { x: 64, y: 8 }
  return { x: 70, y: 4 }
}

/** The focus of an artwork URL once it has loaded, or the default frame if it never does. */
export function artFocus(url: string): Promise<{ x: number; y: number }> {
  const fallback = { x: 58, y: 10 }
  if (typeof Image === "undefined") return Promise.resolve(fallback)
  const existing = focusCache.get(url)
  if (existing) return existing
  const promise = new Promise<{ x: number; y: number }>((resolve) => {
    const image = new Image()
    image.crossOrigin = "anonymous"
    image.onload = () => resolve(artworkFocus(image))
    image.onerror = () => resolve(fallback)
    image.src = url
  })
  focusCache.set(url, promise)
  return promise
}

const focusCache = new Map<string, Promise<{ x: number; y: number }>>()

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

/** The wordmark of the series an episode belongs to, for a card that names the series rather than
 * the episode. A resume card is titled with its show's name, and the resume answer carries no
 * parent-logo tag, so the show's own image endpoint is asked without a tag; a show with no logo
 * answers 404 and the card keeps its name in type. */
export function seriesLogoSrc(item: Item, options?: { maxWidth?: number; maxHeight?: number }) {
  if (item.Type === "Episode" && item.SeriesId) {
    return imageUrl(item.SeriesId, "Logo", logoSize(options))
  }
  return logoSrc(item, options)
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
