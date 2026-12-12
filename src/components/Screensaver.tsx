import { useEffect, useRef, useState } from "react"
import * as api from "../lib/api"
import { isPhoneScreen } from "../lib/device"
import { backdropSrc } from "../lib/images"
import { usePrefs, useSession } from "../session"

export function Screensaver() {
  const { prefs } = usePrefs()
  const { userId } = useSession()
  const [active, setActive] = useState(false)
  const [closing, setClosing] = useState(false)
  const [images, setImages] = useState<string[]>([])
  const [index, setIndex] = useState(0)
  const [now, setNow] = useState(() => new Date())
  const hold = useRef(0)
  // A phone does not need this screen: it sleeps on its own, and the preview event must not put
  // artwork over a phone that is being used.
  const phone = isPhoneScreen()

  useEffect(() => {
    if (phone || prefs.screensaverMinutes <= 0) return
    let timer = window.setTimeout(() => setActive(true), prefs.screensaverMinutes * 60_000)
    let fade = 0
    let fading = false
    const wake = () => {
      if (Date.now() < hold.current) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setActive(true), prefs.screensaverMinutes * 60_000)
      // A pointer that keeps moving must not restart the fade on every event: the overlay leaves
      // once, over the same 280ms the stylesheet uses, and the page is back under it.
      if (fading) return
      fading = true
      setClosing(true)
      fade = window.setTimeout(() => {
        setActive(false)
        setClosing(false)
        fading = false
      }, 280)
    }
    const preview = () => {
      hold.current = Date.now() + 1500
      window.clearTimeout(fade)
      fading = false
      setClosing(false)
      setActive(true)
    }
    window.addEventListener("pointermove", wake)
    window.addEventListener("keydown", wake)
    window.addEventListener("miru-screensaver", preview)
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(fade)
      window.removeEventListener("pointermove", wake)
      window.removeEventListener("keydown", wake)
      window.removeEventListener("miru-screensaver", preview)
    }
  }, [phone, prefs.screensaverMinutes])

  useEffect(() => {
    if (!active) return
    let cancel = false
    api
      .resume(userId)
      .then((result) => {
        if (cancel) return
        const urls = (result.Items || []).map((item) => backdropSrc(item)).filter((url): url is string => Boolean(url))
        setImages(urls)
        setIndex(0)
      })
      .catch(() => {})
    return () => {
      cancel = true
    }
  }, [active, userId])

  useEffect(() => {
    if (!active || images.length < 2) return
    const timer = window.setInterval(() => setIndex((current) => (current + 1) % images.length), prefs.screensaverSeconds * 1000)
    return () => window.clearInterval(timer)
  }, [active, images.length, prefs.screensaverSeconds])

  useEffect(() => {
    if (!active || !prefs.showClock) return
    const timer = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [active, prefs.showClock])

  if (phone || !active || images.length === 0) return null
  const src = images[index % images.length]

  return (
    <div className={closing ? "screensaver is-closing" : "screensaver"} role="presentation">
      <div className="screensaver-art" style={{ backgroundImage: `url("${src}")` }} />
      {prefs.showClock && (
        <p className="screensaver-clock">{now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</p>
      )}
    </div>
  )
}
