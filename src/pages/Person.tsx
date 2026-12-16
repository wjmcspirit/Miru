import { useEffect, useMemo, useState, type CSSProperties } from "react"
import { Link, useParams } from "react-router-dom"
import { MediaImage } from "../components/Cards"
import { artWidth, backdropSrc, primarySrc } from "../lib/images"
import { Loading } from "../components/Status"
import { Synopsis } from "../components/Synopsis"
import * as api from "../lib/api"
import {
  creditKey,
  creditKind,
  localByCredit,
  personLifespan,
  type PersonCredit,
  type PersonLibraryEntry,
  type PersonProfile,
} from "../lib/people"
import { usePrefs } from "../session"

/**
 * A person's own page.
 *
 * It answers three questions in the order a viewer asks them: who this is (the portrait, the name,
 * the dates and the biography), what of theirs the viewer can watch (the library, matched by the
 * provider's own ids), and what else they have been in (the career the provider files, drawn as
 * career information rather than as something to press Play on).
 *
 * The distinction the page exists to make is between the second and third. A credit is never
 * assumed to be owned: a known-for work opens only when a remembered match says this library holds
 * the same film or series, and every other card says plainly that it is not in the library. No row
 * here can start playback, and none of it invents a fact the provider or the library did not state.
 */
export function PersonPage() {
  const { id = "" } = useParams()
  const { prefs } = usePrefs()
  const layout = prefs.libraryStyle === "landscape" ? "wide" : "poster"
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; person: PersonProfile | null; library: PersonLibraryEntry[]; configured: boolean }>({
    status: "loading",
    person: null,
    library: [],
    configured: true,
  })

  useEffect(() => {
    let cancel = false
    setState({ status: "loading", person: null, library: [], configured: true })
    api
      .person(id)
      .then((answer) => {
        if (cancel) return
        if (answer.person?.name) document.title = `${answer.person.name} · TUVO`
        setState({ status: "ready", person: answer.person, library: answer.library || [], configured: answer.configured })
      })
      .catch(() => {
        if (!cancel) setState({ status: "error", person: null, library: [], configured: true })
      })
    return () => {
      cancel = true
      document.title = "TUVO"
    }
  }, [id])

  if (state.status === "loading") {
    return (
      <article className="detail person-page person-profile">
        <Loading label="Loading person" />
      </article>
    )
  }

  if (state.status === "error" || !state.person) {
    return (
      <article className="detail person-page person-profile">
        <section className="person-missing">
          <p className="eyebrow">Person</p>
          <h1>This person isn't available</h1>
          <p className="hint">
            {state.configured
              ? "The metadata provider has nothing for this person, or could not be reached."
              : "Person biographies need a TMDb API key on the TUVO server. Everything from your own files is still here."}
          </p>
          <Link className="btn" to="/">
            Back to Home
          </Link>
        </section>
      </article>
    )
  }

  return <PersonBody profile={state.person} library={state.library} posterSize={prefs.posterSize} layout={layout} />
}

function PersonBody({ profile, library, posterSize, layout }: { profile: PersonProfile; library: PersonLibraryEntry[]; posterSize: "small" | "medium" | "large"; layout: "poster" | "wide" }) {
  const local = useMemo(() => localByCredit(library), [library])
  const credits = useMemo(
    () => profile.credits.slice().sort((a, b) => (b.year || 0) - (a.year || 0) || a.title.localeCompare(b.title)),
    [profile.credits],
  )
  const lifespan = personLifespan(profile.birthday, profile.deathday)
  const facts = [lifespan, profile.placeOfBirth ? profile.placeOfBirth : ""].filter(Boolean).join("  ·  ")
  const department = profile.department ? (profile.department === "Acting" ? "Actor" : profile.department) : ""
  const backdrop = library[0] ? backdropSrc(library[0].item) : null
  const heroStyle = { "--person-backdrop": backdrop ? `url("${backdrop.replace(/"/g, "%22")}")` : "none" } as CSSProperties

  return (
    <article className="detail person-page person-profile">
      <header className="detail-hero stage-copy person-hero" style={heroStyle}>
        <div className="detail-layout">
          <div className="poster-lg person-portrait">
            <MediaImage src={profile.profile || null} alt="" label={profile.name} />
          </div>
          <div className="detail-copy person-bio">
            <p className="eyebrow">{department || "Person"}</p>
            <h1 className="person-name">{profile.name}</h1>
            {facts && <p className="kicker">{facts}</p>}
            {profile.biography ? (
              <Synopsis text={profile.biography} title={profile.name} />
            ) : (
              <p className="hint">No biography is available for this person.</p>
            )}
          </div>
        </div>
        {profile.profileImages?.find((image) => image !== profile.profile) ? (
          <div className="person-side-portrait" aria-hidden="true">
            <MediaImage
              src={profile.profileImages.find((image) => image !== profile.profile) || null}
              alt=""
              label={profile.name}
              loading="lazy"
            />
          </div>
        ) : null}
      </header>
      <div className="detail-body">
        <LibraryRow library={library} posterSize={posterSize} name={profile.name} layout={layout} />
        <KnownForRow profile={profile} local={local} posterSize={posterSize} layout={layout} />
        <Filmography credits={credits} local={local} />
      </div>
    </article>
  )
}

/**
 * What the viewer can actually watch.
 *
 * This row is the library's answer, not the provider's: every card is a title the server matched
 * to one of this person's credits, and pressing it opens that title's own page - the same page a
 * library would open it from, with the same playback behind it. A person with nothing in the
 * library says so rather than leaving the section empty.
 */
function LibraryRow({
  library,
  posterSize,
  name,
  layout,
}: {
  library: PersonLibraryEntry[]
  posterSize: "small" | "medium" | "large"
  name: string
  layout: "poster" | "wide"
}) {
  if (library.length === 0) {
    return (
      <section className="person-library-empty">
        <h2>In your library</h2>
        <p className="hint">None of {name || "this person"}'s films or shows are in your TUVO library.</p>
      </section>
    )
  }
  return (
    <section className={`row person-library-row size-${posterSize}`}>
      <div className="row-head">
        <h2>In your library</h2>
        <span className="person-row-note">
          {library.length} {library.length === 1 ? "title" : "titles"} you can watch
        </span>
      </div>
      {/* One strip at every screen size: a long list runs off to the side rather than down the page. */}
      <div className="scroller">
        {library.map((entry) => (
          <LibraryCard key={entry.item.Id} entry={entry} posterSize={posterSize} layout={layout} />
        ))}
      </div>
    </section>
  )
}

/**
 * One owned title, as the library's own card.
 *
 * The poster is the library's artwork and the card opens the library's page, so everything it
 * says is the library's: the title, the year it was made, what kind of thing it is and - when the
 * provider credits one - the part the person played. That last line is why this is not the shared
 * poster card: a viewer looking at an actor's page wants to know who they were in it.
 */
function LibraryCard({ entry, posterSize, layout }: { entry: PersonLibraryEntry; posterSize: "small" | "medium" | "large"; layout: "poster" | "wide" }) {
  const { item, role } = entry
  const kind = item.Type === "Series" ? "Series" : "Movie"
  const meta = [item.ProductionYear ? String(item.ProductionYear) : "", kind].filter(Boolean).join("  ·  ")
  return (
    <Link className={`card ${layout} library-card`} data-stage="" to={`/item/${item.Id}`}>
      <span className="card-art">
        <MediaImage src={primarySrc(item, artWidth(layout, posterSize))} alt="" label={item.Name} />
      </span>
      <span className="card-copy">
        <span className="card-title">{item.Name}</span>
        <span className="card-sub">{meta}</span>
        {role ? <span className="card-sub library-role">{role}</span> : null}
      </span>
    </Link>
  )
}

/**
 * The career the provider files.
 *
 * These are notable works rather than owned ones. A work whose id is a title in this library opens
 * that title; the rest are drawn as career information, quieter and clearly captioned, so no card
 * here can be mistaken for something that can be played.
 */
function KnownForRow({
  profile,
  local,
  posterSize,
  layout,
}: {
  profile: PersonProfile
  local: Map<string, PersonLibraryEntry>
  posterSize: "small" | "medium" | "large"
  layout: "poster" | "wide"
}) {
  const known = profile.knownFor.filter((credit) => credit.title)
  if (known.length === 0) return null
  return (
    <section className={`row person-known-row size-${posterSize}`}>
      <div className="row-head">
        <h2>Known for</h2>
        <span className="person-row-note">From TMDb · not everything here is in your library</span>
      </div>
      <div className="scroller">
        {known.map((credit) => (
          <KnownCard key={creditKey(credit)} credit={credit} owned={local.get(creditKey(credit)) || null} layout={layout} />
        ))}
      </div>
    </section>
  )
}

function KnownCard({ credit, owned, layout }: { credit: PersonCredit; owned: PersonLibraryEntry | null; layout: "poster" | "wide" }) {
  const meta = [creditKind(credit), credit.year].filter(Boolean).join("  ·  ")
  const body = (
    <>
      <span className="card-art">
        <MediaImage src={credit.poster || null} alt="" label={credit.title} loading="lazy" />
      </span>
      <span className="card-copy">
        <span className="card-title">{credit.title}</span>
        <span className="card-sub">{meta}</span>
        <span className={owned ? "card-badge" : "card-badge muted"}>{owned ? "In your library" : "Not in your library"}</span>
      </span>
    </>
  )
  if (owned) {
    return (
      <Link className={`card ${layout} known-card owned`} to={`/item/${owned.item.Id}`}>
        {body}
      </Link>
    )
  }
  // A button, not a div, so the remote can stop on it and scroll the whole row.
  return (
    <button type="button" className={`card ${layout} known-card external`}>
      {body}
    </button>
  )
}

/**
 * The rest of the career, folded away.
 *
 * A prolific actor's filmography is hundreds of entries, and a page that laid all of them out
 * would be a database again. The list is drawn newest first inside its own scroller, opened by the
 * one summary line, and each title that the library holds is a door back into the library.
 */
function Filmography({ credits, local }: { credits: PersonCredit[]; local: Map<string, PersonLibraryEntry> }) {
  const [open, setOpen] = useState(false)
  if (credits.length === 0) return null
  return (
    <section className={`person-filmography${open ? " open" : ""}`}>
      {/* A button rather than a `<details>` summary, for the reason every disclosure in the app
          is one: the app's own focus walk only stops on real controls. */}
      <button className="person-filmography-toggle" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="person-filmography-title">Filmography</span>
        <span className="person-row-note">{credits.length} credits</span>
        <span className="person-filmography-mark" aria-hidden="true">
          {open ? "–" : "+"}
        </span>
      </button>
      {open && (
      <ol className="filmography-list">
        {credits.map((credit) => {
          const owned = local.get(creditKey(credit))
          return (
            <li className="filmography-row" key={creditKey(credit)}>
              <span className="filmography-year">{credit.year || "—"}</span>
              {owned ? (
                <Link className="filmography-title" to={`/item/${owned.item.Id}`}>
                  {credit.title}
                </Link>
              ) : (
                <span className="filmography-title">{credit.title}</span>
              )}
              <span className="filmography-role">{credit.role || ""}</span>
              <span className="filmography-kind">{creditKind(credit)}</span>
              {owned ? <span className="card-badge">In your library</span> : <span className="filmography-owned" />}
            </li>
          )
        })}
      </ol>
      )}
    </section>
  )
}
