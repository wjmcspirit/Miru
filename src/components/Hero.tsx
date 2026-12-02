import { useLayoutEffect, useRef } from "react"
import type { Item } from "../lib/types"
import { HeroCopy, type HeroFace } from "./HeroCopy"

/** The controls the remote can land on inside a hero copy, in the order they are drawn. */
function controlsOf(node: HTMLElement | null) {
  if (!node) return [] as HTMLElement[]
  return Array.from(node.querySelectorAll<HTMLElement>(".actions a, .actions button"))
}

/**
 * The single-slide hero: one title, one picture, one copy.
 *
 * Collections and Favorites still feature one title at a time, so they draw this. Home, Movies and
 * TV Shows draw the shared `HeroCarousel` instead, which is the same copy - `HeroCopy` - one slide
 * per title, and the viewer moves it.
 */
export function Hero({
  item,
  onHold,
  onTrailer,
  presentation,
  playHref,
  playLabel,
  detail,
  eyebrow,
  focused = false,
  flow,
  holdOnHover = true,
}: {
  item: Item
  onHold: (hold: boolean) => void
  onTrailer: (open: boolean) => void
  presentation?: "new-episode"
  playHref?: string
  playLabel?: string
  detail?: string
  /** What the line above the title says, when the caller knows better than the item's own type. */
  eyebrow?: string
  focused?: boolean
  /** `"stack"`: the actions are also the page's vertical focus order; see `remote.ts`. */
  flow?: "stack"
  /**
   * Whether resting the pointer anywhere on the hero holds it still. Home turns it off: its hero is
   * a band the pointer crosses on the way to the rows, and holding a title for that is not the same
   * as a viewer using it - the controls still hold it, because focus is what they take.
   */
  holdOnHover?: boolean
}) {
  const face: HeroFace = { item, presentation, playHref, playLabel, detail, eyebrow, flow }
  const section = useRef<HTMLElement>(null)
  const at = useRef(-1)

  /**
   * A turn replaces the whole copy, so a control the remote is on would leave the tree along with
   * the outgoing title and the ring would be gone. The same control of the incoming copy takes the
   * focus instead - the same place in the same row of actions - so the ring stays where the viewer
   * put it and the next press does what its label says. Nothing is focused at all unless the viewer
   * was on a control of this hero: a turn never reaches for the focus on its own.
   */
  useLayoutEffect(() => {
    const index = at.current
    if (index < 0) return
    const controls = controlsOf(section.current)
    const incoming = controls[index]
    if (!incoming) return
    for (const control of controls) control.classList.remove("dpad-focus")
    incoming.classList.add("dpad-focus")
    incoming.focus()
  }, [item.Id])

  return (
    <section
      ref={section}
      className={focused ? "hero stage-copy hero-quick" : "hero stage-copy"}
      onMouseEnter={holdOnHover ? () => onHold(true) : undefined}
      onMouseLeave={holdOnHover ? () => onHold(false) : undefined}
      onFocus={() => {
        at.current = controlsOf(section.current).indexOf(document.activeElement as HTMLElement)
        onHold(true)
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          at.current = -1
          onHold(false)
        }
      }}
    >
      {/* Exactly one copy is mounted at a time, keyed on the title. */}
      <HeroCopy key={item.Id} face={face} onTrailer={onTrailer} />
    </section>
  )
}
