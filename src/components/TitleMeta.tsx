import { useState } from "react"
import { MediaImage } from "./Cards"
import { MatchDialog } from "./MatchDialog"
import { formatMetaDate, formatMetaRuntime, type MetaDetails, type MetaKind, type MetaResult } from "../lib/meta"
import type { Item } from "../lib/types"

/**
 * What the provider adds to a title: the facts a file name cannot carry - who made it, where it was
 * made, when it came out, and who is in it.
 *
 * It sits under the cast row rather than in the hero, because the hero is the title's own pitch and
 * is already read by the time this arrives. Everything here is optional: a title with no match, a
 * server with no key, and a provider that cannot be reached all leave the page as it was, with one
 * quiet line saying so and, where it helps, a way to look the title up by hand.
 */
export function TitleMeta({
  item,
  meta,
  onChanged,
}: {
  item: Item
  /** Undefined while the first read is in flight; null when the server could not answer. */
  meta?: MetaResult | null
  /** Called after a match changed, so the page can reread both the title and its metadata. */
  onChanged: () => void
}) {
  const [dialog, setDialog] = useState(false)
  if (meta === undefined) return null
  const kind: MetaKind = item.Type === "Series" ? "tv" : "movie"
  const details = meta?.details || null

  return (
    <section className="title-meta">
      {details && <MetaPanels details={details} kind={kind} />}
      {details && details.cast && details.cast.length > 0 && <CastRow cast={details.cast.slice(0, 18)} />}
      <MatchLine meta={meta} kind={kind} onOpen={() => setDialog(true)} />
      {dialog && (
        <MatchDialog
          itemId={item.Id}
          name={item.Name || ""}
          kind={kind}
          current={meta?.match || null}
          onClose={() => setDialog(false)}
          onChanged={() => {
            setDialog(false)
            onChanged()
          }}
        />
      )}
    </section>
  )
}

/** Every fact the provider knows, grouped the way a person looks for it. */
function MetaPanels({ details, kind }: { details: MetaDetails; kind: MetaKind }) {
  const facts: [string, string][] = []
  const release = formatMetaDate(details.releaseDate)
  if (release) facts.push([kind === "tv" ? "First aired" : "Released", release])
  if (details.runtime) facts.push([kind === "tv" ? "Episode length" : "Runtime", formatMetaRuntime(details.runtime)])
  if (details.rating) {
    const votes = details.votes ? ` (${details.votes.toLocaleString()} votes)` : ""
    facts.push(["Rating", `${details.rating.toFixed(1)} / 10${votes}`])
  }
  if (details.certification) facts.push(["Certification", details.certification])
  if (details.status) facts.push(["Status", details.status])
  if (kind === "tv" && details.seasons) {
    facts.push(["Seasons", `${details.seasons}${details.episodes ? ` · ${details.episodes} episodes` : ""}`])
  }
  if (details.languages?.length) facts.push(["Language", details.languages.join(", ")])
  if (details.countries?.length) facts.push(["Country", details.countries.join(", ")])
  if (details.companies?.length) facts.push(["Studio", details.companies.join(", ")])
  if (details.genres?.length) facts.push(["Genres", details.genres.join(", ")])

  const crew: [string, string[]][] = []
  if (details.directors?.length) crew.push(["Director", details.directors])
  if (details.writers?.length) crew.push(["Writing", details.writers])
  if (details.producers?.length) crew.push(["Producers", details.producers])

  if (facts.length === 0 && crew.length === 0) return null

  return (
    <div className="meta-panels">
      {facts.length > 0 && (
        <div className="meta-panel">
          <h2>Information</h2>
          <dl className="meta-grid">
            {facts.map(([label, value]) => (
              <div className="meta-row" key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {crew.length > 0 && (
        <div className="meta-panel">
          <h2>Crew</h2>
          <dl className="meta-grid">
            {crew.map(([label, names]) => (
              <div className="meta-row" key={label}>
                <dt>{label}</dt>
                <dd>{names.join(", ")}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  )
}

/**
 * The cast, with the provider's own portraits. These are not library people - there is no person
 * page behind them - so they are drawn as cards rather than links, with the part they played under
 * the name, which is what a viewer recognises them by.
 */
function CastRow({ cast }: { cast: { name: string; role?: string; photo?: string }[] }) {
  return (
    <section className="people-row">
      <div className="row-head">
        <h2>Cast</h2>
      </div>
      <div className="scroller">
        {cast.map((person) => (
          <span className="person" key={`${person.name}:${person.role || ""}`}>
            <MediaImage src={person.photo || null} alt="" className="avatar" />
            <span className="person-copy">
              <span className="card-title">{person.name}</span>
              {person.role ? <span className="card-sub">{person.role}</span> : null}
            </span>
          </span>
        ))}
      </div>
    </section>
  )
}

/**
 * One line about where the title's details came from, and the way to correct them. A server with no
 * key says what to add instead of pretending the title has no cast.
 */
function MatchLine({ meta, kind, onOpen }: { meta: MetaResult | null; kind: MetaKind; onOpen: () => void }) {
  if (meta && !meta.configured) {
    return (
      <p className="meta-note">
        Cast, crew and release details need a TMDb API key on the Miru server. Everything from your own files is still
        shown above.
      </p>
    )
  }
  if (!meta) {
    return (
      <p className="meta-note">
        Extra details could not be loaded.{" "}
        <button className="meta-link" type="button" onClick={onOpen}>
          Find a match
        </button>
      </p>
    )
  }
  if (!meta.match) {
    return (
      <p className="meta-note">
        This {kind === "tv" ? "show" : "title"} has not been matched to TMDb yet.{" "}
        <button className="meta-link" type="button" onClick={onOpen}>
          Find a match
        </button>
      </p>
    )
  }
  return (
    <p className="meta-note">
      Details from TMDb · matched to <strong>{meta.match.title}</strong>
      {meta.match.year ? ` (${meta.match.year})` : ""}
      {meta.match.source === "user" ? " · your choice" : ""}{" "}
      <button className="meta-link" type="button" onClick={onOpen}>
        Wrong title?
      </button>
    </p>
  )
}
