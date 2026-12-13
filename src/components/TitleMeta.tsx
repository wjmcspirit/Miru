import { Link } from "react-router-dom"
import { MediaImage } from "./Cards"
import type { MetaResult } from "../lib/meta"

/**
 * What the provider adds to a title, as content rather than as a record.
 *
 * `TitleCast` is the people: a compact row of portraits that opens each person's own page. The
 * title's reference material - what it is, who made it, where it came from - is on the page
 * itself, and Media info states the file's own technical report; there is no second, smaller copy
 * of the page to open from the action band. Everything here is optional: a title with no match, a
 * server with no key and a provider that cannot be reached all leave the row with what the library
 * itself knows.
 */

/** How many faces a title's cast row draws. */
const CAST_LIMIT = 18

/**
 * The cast, with the provider's own portraits.
 *
 * Each card opens the person's page when the provider gave an id for them, and is drawn as a plain
 * card when it did not - a remote must never be able to open a page that does not exist. The part
 * they played sits under the name, which is what a viewer recognises them by.
 */
export function TitleCast({ meta }: { meta?: MetaResult | null }) {
  const cast = meta?.details?.cast?.slice(0, CAST_LIMIT) || []
  if (cast.length === 0) return null
  return (
    <section className="people-row">
      <div className="row-head">
        <h2>Cast</h2>
      </div>
      <div className="scroller">
        {cast.map((person) => (
          <PersonLink key={`${person.personId || person.name}:${person.role || ""}`} person={person} />
        ))}
      </div>
    </section>
  )
}

/** The people in one episode alone: its guest stars, shown under the row of stills. */
export function EpisodeCastRow({ cast }: { cast?: { name: string; role?: string; photo?: string; personId?: string }[] }) {
  const list = (cast || []).slice(0, CAST_LIMIT)
  if (list.length === 0) return null
  return (
    <section className="people-row episode-cast">
      <div className="row-head">
        <h2>Cast in this episode</h2>
      </div>
      <div className="scroller">
        {list.map((person) => (
          <PersonLink key={`${person.personId || person.name}:${person.role || ""}`} person={person} />
        ))}
      </div>
    </section>
  )
}

function PersonLink({ person }: { person: { name: string; role?: string; photo?: string; personId?: string } }) {
  const body = (
    <>
      <MediaImage src={person.photo || null} alt="" className="avatar" />
      <span className="person-copy">
        <span className="card-title">{person.name}</span>
        {person.role ? <span className="card-sub">{person.role}</span> : null}
      </span>
    </>
  )
  if (!person.personId) return <span className="person">{body}</span>
  return (
    <Link className="person" to={`/person/${person.personId}`}>
      {body}
    </Link>
  )
}
