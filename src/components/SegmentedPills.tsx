import type { Ref } from "react"

export interface SegmentedPillOption<T extends string> {
  id: T
  label: string
}

/**
 * A compact segmented choice: one dark track, one highlighted pill for the choice in force.
 *
 * The Favorites category row and Worth watching's two-way choice share this track. A page with a
 * fixed set of choices uses this component instead of repeating the markup. The navigation markers
 * are opt-in: Favorites keeps its own path from the hero into its categories, while Worth asks the
 * remote to stop on the pills and enter them on the choice in force. The row is not a
 * `data-nav-flow="stack"`: Down from a pill is a request for the grid under it, not a step to the
 * next pill.
 */
export function SegmentedPills<T extends string>({
  options,
  value,
  onChange,
  label,
  className = "",
  rowRef,
  navStop = false,
  navEnterActive = false,
}: {
  options: readonly SegmentedPillOption<T>[]
  value: T
  onChange: (next: T) => void
  label: string
  className?: string
  rowRef?: Ref<HTMLDivElement>
  navStop?: boolean
  navEnterActive?: boolean
}) {
  return (
    <div
      ref={rowRef}
      className={`filter-row segmented-pills${className ? ` ${className}` : ""}`}
      role="group"
      aria-label={label}
      data-nav-enter={navEnterActive ? "active" : undefined}
      data-nav-stop={navStop ? "true" : undefined}
    >
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
