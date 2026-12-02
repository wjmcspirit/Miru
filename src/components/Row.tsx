import { memo, type ReactNode } from "react"
import { Link } from "react-router-dom"

export const Row = memo(function Row({
  title,
  className,
  href,
  children,
}: {
  title: string
  className?: string
  /** The library this row is drawn from, when the whole of it can be browsed. */
  href?: string
  children: ReactNode
}) {
  const sized = className?.split(/\s+/).some((name) => name.startsWith("size-")) ? className : `size-medium${className ? ` ${className}` : ""}`
  return (
    <section className={`row ${sized}`}>
      <div className="row-head">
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
