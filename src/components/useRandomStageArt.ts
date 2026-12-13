import { useEffect, useState } from "react"
import * as api from "../lib/api"
import { backdropSrc } from "../lib/images"
import type { Item } from "../lib/types"
import { useSession } from "../session"
import { usePageVisible, usePinnedArt } from "./Stage"

const POOL_MAX = 10
const BEAT_MS = 40_000

/**
 * A random backdrop on the shared stage, for pages that have no title of their own (Search and
 * Settings). Each visit asks the server for a fresh random handful of titles that carry a backdrop,
 * pins the first on the stage - the same layer every other page draws - and turns to the next every
 * forty seconds while the page is visible.
 */
export function useRandomStageArt() {
  const { userId } = useSession()
  const visible = usePageVisible()
  const [pool, setPool] = useState<Item[]>([])
  const [index, setIndex] = useState(0)

  useEffect(() => {
    if (!userId) return
    let cancel = false
    api
      .randomBackdrops(userId)
      .then((result) => {
        if (cancel) return
        const seen = new Set<string>()
        const picks: Item[] = []
        for (const item of result.Items || []) {
          const url = backdropSrc(item)
          if (!url || seen.has(url)) continue
          seen.add(url)
          picks.push(item)
          if (picks.length >= POOL_MAX) break
        }
        setIndex(0)
        setPool(picks)
      })
      .catch(() => {
        if (!cancel) setPool([])
      })
    return () => {
      cancel = true
    }
  }, [userId])

  useEffect(() => {
    if (pool.length < 2 || !visible) return
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    const timer = window.setInterval(() => setIndex((current) => current + 1), BEAT_MS)
    return () => window.clearInterval(timer)
  }, [pool, visible])

  usePinnedArt(pool.length ? pool[index % pool.length] : null)
}
