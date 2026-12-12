import { memo, type CSSProperties, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { getLandscapeCardSize } from "../lib/cardSize"
import type { HomeCardSize } from "../lib/types"

export const Row = memo(function Row({
  title,
  className,
  href,
  layout,
  shelf,
  titlePill = false,
  children,
}: {
  title: string
  className?: string
  /** The library this row is drawn from, when the whole of it can be browsed. */
  href?: string
  /** The shape this row draws. A landscape row states its shared card size as CSS variables. */
  layout?: "poster" | "wide"
  /** The shelf this row is, when a compact screen needs to size it differently from its siblings. */
  shelf?: string
  /** The heading wears a backing pill, for a row that stands over the feature's artwork. */
  titlePill?: boolean
  children: ReactNode
}) {
  const sized = className?.split(/\s+/).some((name) => name.startsWith("size-")) ? className : `size-medium${className ? ` ${className}` : ""}`
  // The size class is the one size input: the same class that draws the poster width also chooses
  // the landscape width, so the two cannot disagree.
  const size = sized.split(/\s+/).find((name) => /^size-(small|medium|large)$/.test(name))?.slice(5) as HomeCardSize | undefined
  const landscape = layout === "wide" && size ? getLandscapeCardSize(size) : null
  const cardStyle = landscape
    ? ({
        "--card-w-wide": `${landscape.width}px`,
        "--card-h-wide": `${landscape.height}px`,
        "--card-radius": `${landscape.radius}px`,
        "--card-gap": `${landscape.gap}px`,
      } as CSSProperties)
    : undefined
  return (
    <section className={`row ${sized}`} style={cardStyle} data-shelf={shelf}>
      <div className={titlePill ? "row-head title-pill" : "row-head"}>
        <h2>{title}</h2>
        {/* A row is a handful of what a library holds, so the library itself is one press away
            from the heading that names it. */}
        {href ? (
          <Link className="see-all" to={href} aria-label={`See all in ${title}`}>
            See all
            <span aria-hidden="true">→</span>
          </Link>
        ) : null}
      </div>
      <div className="scroller">{children}</div>
    </section>
  )
})
