import { useEffect, useState } from "react"
import type { Item } from "./types"

/**
 * Cards remember the title they draw, so a page's feature can follow the card the remote is on
 * (Plex and Wholphin do the same) without every page handing it the list the grid was built from.
 */
const cards = new Map<string, Item>()

export function rememberCard(item: Item) {
  cards.set(item.Id, item)
}

/** The title of the card that holds the focus on a television, or null off a card or off a TV. */
export function useFocusedItem(): Item | null {
  const [item, setItem] = useState<Item | null>(null)
  useEffect(() => {
    if (!document.documentElement.classList.contains("television")) return
    let timer = 0
    const onFocus = (event: FocusEvent) => {
      const card = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-item-id]") : null
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setItem(card?.dataset.itemId ? cards.get(card.dataset.itemId) || null : null), 250)
    }
    document.addEventListener("focusin", onFocus)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener("focusin", onFocus)
    }
  }, [])
  return item
}
