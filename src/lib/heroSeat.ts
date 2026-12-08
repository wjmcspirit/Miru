import type { Item } from "./types"

/**
 * A hero's deck, kept for the session under the page it was chosen for.
 *
 * Several screens pick the few titles their hero turns through at random, and the server is often
 * the one choosing - a library asks it for a random sample of the shelf. Chosen afresh on every
 * mount, a reload featured a different title and asked for its backdrop and wordmark: megabytes of
 * artwork the browser had just finished downloading, to show something nobody had asked to change.
 * Keeping the slides a page's hero is turning through - five titles, not the library - makes a
 * revisit the page that was left. A new session, a different account, or a page narrowed to another
 * genre or studio chooses afresh.
 *
 * The deck is the slides themselves rather than their ids: it is small, and a page that gets its
 * titles from a random sample has no other list to look them up in.
 */
interface Seat {
  /** When the deck was chosen, so a page left open half a day picks again rather than never. */
  at: number
  deck: Item[]
}

/** How long a kept deck is trusted. The pictures it names are trusted for minutes, not a day. */
const SEAT_MS = 15 * 60 * 1000

export function keptDeck(seat: string) {
  try {
    const kept = sessionStorage.getItem(`miru.hero.${seat}`)
    if (!kept) return null
    const held = JSON.parse(kept) as Seat
    if (!held || !Array.isArray(held.deck) || !held.deck.length) return null
    // A deck may outlive a rescan but not the session's own idea of fresh: a title removed while
    // the page was open must not be featured until midnight.
    if (Date.now() - held.at > SEAT_MS) return null
    return held.deck
  } catch {
    return null
  }
}

export function keepDeck(seat: string, deck: Item[]) {
  if (!deck.length) return
  try {
    sessionStorage.setItem(`miru.hero.${seat}`, JSON.stringify({ at: Date.now(), deck } satisfies Seat))
  } catch {
    // A full or disabled session store costs a fresher deck, not the page.
  }
}

/**
 * The seat a page's hero starts on, kept for the session.
 *
 * The deck and its first slide used to be chosen afresh on every mount, so a reload showed a
 * different title's backdrop and wordmark. One number per session keeps the page the one that left,
 * and a new session still gets a new pick.
 */
export function heroSeed() {
  const key = "miru.hero.seed"
  const kept = sessionStorage.getItem(key)
  if (kept) return Number(kept) || 1
  const fresh = 1 + Math.floor(Math.random() * 2147483646)
  sessionStorage.setItem(key, String(fresh))
  return fresh
}
