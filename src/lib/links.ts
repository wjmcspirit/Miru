import { Capacitor, registerPlugin } from "@capacitor/core"

interface LinksPlugin {
  openYouTube(options: { videoId: string }): Promise<void>
}

const Links = registerPlugin<LinksPlugin>("Links")

/**
 * Hand a trailer to the app that owns it.
 *
 * Miru plays trailers in a YouTube embed, but the video belongs to YouTube: when the embed
 * cannot play on a television - the studio blocks it outside youtube.com, the WebView lacks
 * the codec, the network drops - the YouTube app is the one path that still shows the
 * trailer. Only the shell can start another app, so it is asked here.
 */
export async function openTrailerInYouTube(videoId: string) {
  if (!videoId) throw new Error("This trailer has no video to open.")
  if (Capacitor.isNativePlatform()) {
    await Links.openYouTube({ videoId })
    return
  }
  // The web preview has no app to hand over to, so the video's own page is opened instead.
  window.open(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, "_blank", "noopener,noreferrer")
}
