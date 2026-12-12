import { useEffect, useRef, useState } from "react"
import * as api from "../lib/api"
import { isPhoneScreen } from "../lib/device"
import { backdropSrc } from "../lib/images"
import { usePrefs, useSession } from "../session"

export function Screensaver() {
  const { prefs } = usePrefs()
  const { userId } = useSession()
  const [active, setActive] = useState(false)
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
    const wake = () => {
      if (Date.now() < hold.current) return
      window.clearTimeout(timer)
      setActive(false)
      timer = window.setTimeout(() => setActive(true), prefs.screensaverMinutes * 60_000)
    }
    const preview = () => {
      hold.current = Date.now() + 1500
      setActive(true)
    }
    window.addEventListener("pointermove", wake)
    window.addEventListener("keydown", wake)
    window.addEventListener("miru-screensaver", preview)
    return () => {
      window.clearTimeout(timer)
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
    <div className="screensaver" role="presentation">
      <div className="screensaver-art" style={{ backgroundImage: `url("${src}")` }} />
      {prefs.showClock && (
        <p className="screensaver-clock">{now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</p>
      )}
    </div>
  )
}
