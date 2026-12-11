import { useEffect, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { MediaImage } from "../components/Cards"
import { ExternalIcon, ImageIcon, ListIcon, PencilIcon, RefreshIcon, TargetIcon, UnlinkIcon, ViewIcon } from "../components/Icons"
import { MatchDialog } from "../components/MatchDialog"
import { usePrefs } from "../session"
import { ownBack } from "../lib/remote"
import * as api from "../lib/api"
import { imageUrl } from "../lib/images"
import {
  artworkUrl,
  jobLabel,
  matchKind,
  type ManageArtwork,
  type ManageEditView,
  type ManageFilter,
  type ManageItem,
  type ManageJob,
  type ManageOverview,
  type ManagePage,
} from "../lib/manage"

/**
 * Metadata management: one page for the whole library's identification, artwork and hand-written
 * corrections.
 *
 * It is built for a library of thousands: the overview and every page of rows are counted on the
 * server, rows are drawn from a page of sixty, and no artwork is fetched larger than a thumbnail
 * until a person opens a picker. Bulk work runs on the server as a job this page only watches, so
 * closing the page - or watching something - does not stop it or slow it down.
 */

const PAGE = 60

const FILTERS: { id: ManageFilter; label: string }[] = [
  { id: "all", label: "All titles" },
  { id: "movies", label: "Movies" },
  { id: "shows", label: "TV shows" },
  { id: "matched", label: "Matched" },
  { id: "unmatched", label: "Unmatched" },
  { id: "missing-poster", label: "Missing posters" },
  { id: "missing-backdrop", label: "Missing backdrops" },
  { id: "missing-metadata", label: "Missing details" },
  { id: "user", label: "Your matches" },
  { id: "auto", label: "Automatic" },
  { id: "edited", label: "Edited" },
]

export function ManagePage() {
  const { prefs, setPrefs } = usePrefs()
  const view = prefs.manageView
  const [overview, setOverview] = useState<ManageOverview | null>(null)
  const [page, setPage] = useState<ManagePage | null>(null)
  const [filter, setFilter] = useState<ManageFilter>("all")
  const [search, setSearch] = useState("")
  const [query, setQuery] = useState("")
  const [skip, setSkip] = useState(0)
  const [version, setVersion] = useState(0)
  const [problem, setProblem] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState("")
  const [dialog, setDialog] = useState<{ kind: "match" | "art" | "edit"; item: ManageItem } | null>(null)
  const [job, setJob] = useState<ManageJob | null>(null)
  const [jobError, setJobError] = useState("")
  const [poll, setPoll] = useState(0)
  const previousJob = useRef<string>("")

  // Search is typed at the speed of a person, so the list is asked 300ms after the last key.
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search.trim())
      setSkip(0)
    }, 300)
    return () => clearTimeout(timer)
  }, [search])

  // The chosen layout is a preference, not a filter: the two effects below deliberately do not
  // depend on it, so switching between grid and list redraws the page already on screen and never
  // asks the server for the overview or the page again.
  useEffect(() => {
    let cancel = false
    api
      .manageOverview()
      .then((result) => {
        if (!cancel) setOverview(result)
      })
      .catch((caught: unknown) => {
        if (!cancel) setProblem(caught instanceof Error ? caught.message : "Could not read the library.")
      })
    return () => {
      cancel = true
    }
  }, [version])

  useEffect(() => {
    let cancel = false
    api
      .manageItems({ filter, q: query, skip, limit: PAGE })
      .then((result) => {
        if (!cancel) setPage(result)
      })
      .catch((caught: unknown) => {
        if (!cancel) setProblem(caught instanceof Error ? caught.message : "Could not read the library.")
      })
    return () => {
      cancel = true
    }
  }, [filter, query, skip, version])

  // The job belongs to the server, so this page asks about it rather than owning it. It is read
  // again only while something is actually happening, and once more when it ends so the counts and
  // the rows show what the job changed.
  useEffect(() => {
    let cancel = false
    let timer: ReturnType<typeof setTimeout> | undefined
    async function tick() {
      try {
        const answer = await api.manageJob()
        if (cancel) return
        const status = answer.job?.status || ""
        setJob(answer.job)
        if (answer.job && ["running", "paused", "interrupted"].includes(status)) {
          timer = setTimeout(tick, 1200)
        } else if (previousJob.current && previousJob.current !== "done") {
          setVersion((value) => value + 1)
        }
        previousJob.current = status
      } catch {
        if (!cancel) timer = setTimeout(tick, 3000)
      }
    }
    void tick()
    return () => {
      cancel = true
      if (timer) clearTimeout(timer)
    }
  }, [poll])

  function refresh(message?: string) {
    setVersion((value) => value + 1)
    setProblem("")
    setNotice(message || "")
  }

  async function act(id: string, run: () => Promise<unknown>, message: string) {
    setBusy(id)
    setProblem("")
    setNotice("")
    try {
      await run()
      refresh(message)
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : "That did not work.")
    } finally {
      setBusy("")
    }
  }

  async function startJob(
    mode: "refresh" | "identify" | "repair" | "artwork",
    scope: "all" | "unmatched" | "missing-poster" | "missing-backdrop" | "missing-artwork",
  ) {
    setJobError("")
    try {
      const result = await api.manageStartJob(mode, scope)
      setJob(result.job)
      previousJob.current = result.job?.status || ""
      setPoll((value) => value + 1)
    } catch (caught) {
      setJobError(caught instanceof Error ? caught.message : "The job could not start.")
    }
  }

  async function control(action: "pause" | "resume" | "cancel" | "retry") {
    setJobError("")
    try {
      const result = await api.manageJobControl(action)
      setJob(result.job)
      setPoll((value) => value + 1)
    } catch (caught) {
      setJobError(caught instanceof Error ? caught.message : "The job could not be changed.")
    }
  }

  const configured = overview?.configured ?? true
  const filtered = filter !== "all"
  const empty = page && page.items.length === 0

  function chooseView(next: "grid" | "list") {
    if (next !== view) setPrefs({ manageView: next })
  }

  // One set of action handlers for both layouts. A grid card and a list row offer the same six
  // things to do, so neither can drift from the other as the screen changes.
  function actionsFor(item: ManageItem) {
    return {
      busy: busy === item.id,
      onMatch: () => setDialog({ kind: "match", item }),
      onArt: () => setDialog({ kind: "art", item }),
      onEdit: () => setDialog({ kind: "edit", item }),
      onRefresh: () => void act(item.id, () => api.manageRefresh(item.id), `${item.name} refreshed.`),
      onClear: () => void act(item.id, () => api.metadataUnmatch(item.id), `${item.name} is no longer matched.`),
    }
  }

  return (
    <div className="manage">
      <header className="manage-head">
        <p className="eyebrow">Library</p>
        <h1>Metadata</h1>
        <p className="hint">
          Identify what each title is, choose its artwork and write corrections by hand. Your matches, artwork and edits
          are kept through rescans and never replaced by an automatic refresh.
        </p>
      </header>

      {!configured && overview && (
        <p className="manage-notice">
          No TMDb key is set on this server, so identifying titles, refreshing metadata and browsing posters is
          unavailable. Everything that comes from your own files can still be edited here, and matches you already have
          keep working.
        </p>
      )}
      {problem && <p className="error">{problem}</p>}
      {notice && (
        <p className="manage-notice ok" role="status">
          {notice}
        </p>
      )}

      {overview && <Stats overview={overview} filter={filter} onPick={(next) => { setFilter(next); setSkip(0) }} />}

      <section className="manage-jobs" aria-label="Bulk metadata">
        <div className="manage-job-buttons">
          <button className="btn" type="button" disabled={!configured} onClick={() => void startJob("refresh", "all")}>
            Refresh library
          </button>
          <button className="btn" type="button" disabled={!configured} onClick={() => void startJob("identify", "unmatched")}>
            Identify unmatched
          </button>
          <button className="btn" type="button" disabled={!configured} onClick={() => void startJob("repair", "missing-poster")}>
            Fill missing posters
          </button>
          <button className="btn" type="button" disabled={!configured} onClick={() => void startJob("artwork", "missing-artwork")}>
            Fill missing artwork
          </button>
        </div>
        {job && (
          <div className={`manage-job ${job.status}`}>
            <div className="manage-job-top">
              <span>{jobLabel(job)}</span>
              <span className="hint">
                {job.matched} matched · {job.episodes || 0} episodes · {job.posters} posters · {job.backdrops} backdrops ·{" "}
                {job.logos || 0} logos · {job.failed} failed · {Math.max(0, job.total - job.done)} left
              </span>
            </div>
            <div className="manage-progress" role="progressbar" aria-valuemin={0} aria-valuemax={job.total} aria-valuenow={job.done}>
              <span style={{ width: `${job.total ? Math.round((job.done / job.total) * 100) : 0}%` }} />
            </div>
            {job.current && <p className="hint">{job.current}</p>}
            {(job.failures || []).length > 0 && (
              <p className="hint">
                Could not fetch artwork for {(job.failures || [])
                  .slice(0, 3)
                  .map((failure) => failure.name || failure.id)
                  .join(", ")}
                {(job.failures || []).length > 3 ? ` and ${(job.failures || []).length - 3} more` : ""}.
              </p>
            )}
            <div className="manage-job-buttons">
              {job.status === "running" && (
                <button className="btn" type="button" onClick={() => void control("pause")}>
                  Pause
                </button>
              )}
              {(job.status === "paused" || job.status === "interrupted") && (
                <button className="btn" type="button" onClick={() => void control("resume")}>
                  {job.status === "interrupted" ? "Continue" : "Resume"}
                </button>
              )}
              {["running", "paused", "interrupted"].includes(job.status) && (
                <button className="btn" type="button" onClick={() => void control("cancel")}>
                  Stop
                </button>
              )}
              {(job.failures || []).length > 0 && !["running", "paused"].includes(job.status) && (
                <button className="btn" type="button" onClick={() => void control("retry")}>
                  Retry {(job.failures || []).length} failed
                </button>
              )}
            </div>
          </div>
        )}
        {jobError && <p className="error">{jobError}</p>}
      </section>

      <section className="manage-list" aria-label="Titles">
        <div className="manage-toolbar">
          <input
            className="manage-search"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search titles"
            aria-label="Search titles"
          />
          <span className="hint" role="status">
            {page ? `${page.total.toLocaleString()} title${page.total === 1 ? "" : "s"}` : "Reading…"}
          </span>
          <div className="manage-view-toggle" role="group" aria-label="View">
            <button
              type="button"
              className={`manage-view-btn ${view === "grid" ? "on" : ""}`}
              aria-pressed={view === "grid"}
              onClick={() => chooseView("grid")}
            >
              <ViewIcon size={15} />
              Grid
            </button>
            <button
              type="button"
              className={`manage-view-btn ${view === "list" ? "on" : ""}`}
              aria-pressed={view === "list"}
              onClick={() => chooseView("list")}
            >
              <ListIcon size={15} />
              List
            </button>
          </div>
        </div>
        <div className="manage-filters" role="group" aria-label="Filters">
          {FILTERS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={`manage-filter ${filter === entry.id ? "on" : ""}`}
              aria-pressed={filter === entry.id}
              onClick={() => {
                setFilter(entry.id)
                setSkip(0)
              }}
            >
              {entry.label}
              {page ? <span className="manage-filter-count">{page.counts[entry.id] ?? 0}</span> : null}
            </button>
          ))}
        </div>

        {!page && <p className="hint">Reading the library…</p>}
        {empty && (
          <p className="hint" role="status">
            {query
              ? `Nothing matches “${query}”.`
              : filtered
                ? "Nothing in this view. Every title here is accounted for."
                : "This library has no movies or shows yet."}
          </p>
        )}
        {page && page.items.length > 0 && view === "grid" && (
          <ul className="manage-grid">
            {page.items.map((item) => (
              <ManageCard key={item.id} item={item} {...actionsFor(item)} />
            ))}
          </ul>
        )}
        {page && page.items.length > 0 && view === "list" && (
          <ul className="manage-rows">
            {page.items.map((item) => (
              <ManageRow key={item.id} item={item} {...actionsFor(item)} />
            ))}
          </ul>
        )}
        {page && page.total > PAGE && (
          <div className="manage-pages">
            <button className="btn" type="button" disabled={skip === 0} onClick={() => setSkip(Math.max(0, skip - PAGE))}>
              Previous
            </button>
            <span className="hint">
              {skip + 1}–{Math.min(skip + PAGE, page.total)} of {page.total.toLocaleString()}
            </span>
            <button
              className="btn"
              type="button"
              disabled={skip + PAGE >= page.total}
              onClick={() => setSkip(skip + PAGE)}
            >
              Next
            </button>
          </div>
        )}
      </section>

      {dialog?.kind === "match" && (
        <MatchDialog
          itemId={dialog.item.id}
          name={dialog.item.name}
          kind={matchKind(dialog.item)}
          current={dialog.item.match}
          onClose={() => setDialog(null)}
          onChanged={() => {
            setDialog(null)
            refresh("Match saved.")
          }}
        />
      )}
      {dialog?.kind === "art" && (
        <ArtworkDialog item={dialog.item} onClose={() => setDialog(null)} onChanged={(message) => refresh(message)} />
      )}
      {dialog?.kind === "edit" && (
        <EditDialog item={dialog.item} onClose={() => setDialog(null)} onChanged={(message) => refresh(message)} />
      )}
    </div>
  )
}

function Stats({
  overview,
  filter,
  onPick,
}: {
  overview: ManageOverview
  filter: ManageFilter
  onPick: (filter: ManageFilter) => void
}) {
  const cards: { id: ManageFilter; label: string; value: number; hint?: string }[] = [
    { id: "all", label: "Titles", value: overview.movies + overview.shows, hint: `${overview.movies} movies · ${overview.shows} shows` },
    { id: "matched", label: "Matched", value: overview.matched, hint: `${overview.userMatched} by you · ${overview.autoMatched} automatic` },
    { id: "unmatched", label: "Unmatched", value: overview.unmatched, hint: "No provider match yet" },
    { id: "missing-poster", label: "Missing posters", value: overview.missingPoster, hint: "No real poster yet" },
    { id: "missing-backdrop", label: "Missing backdrops", value: overview.missingBackdrop },
    { id: "missing-metadata", label: "Missing details", value: overview.missingMetadata, hint: "No synopsis yet" },
  ]
  return (
    <div className="manage-stats">
      {cards.map((card) => (
        <button
          key={card.id}
          type="button"
          className={`manage-stat ${filter === card.id ? "on" : ""}`}
          aria-pressed={filter === card.id}
          onClick={() => onPick(card.id)}
        >
          <span className="manage-stat-value">{card.value.toLocaleString()}</span>
          <span className="manage-stat-label">{card.label}</span>
          {card.hint ? <span className="hint">{card.hint}</span> : null}
        </button>
      ))}
    </div>
  )
}

type ManageItemActions = {
  busy: boolean
  onMatch: () => void
  onArt: () => void
  onEdit: () => void
  onRefresh: () => void
  onClear: () => void
}

function ManageRow({ item, busy, onMatch, onArt, onEdit, onRefresh, onClear }: ManageItemActions & { item: ManageItem }) {
  return (
    <li className="manage-row">
      <span className="manage-art">
        <MediaImage src={imageUrl(item.id, "Primary", { maxWidth: 160, tag: item.tag })} alt="" />
      </span>
      <span className="manage-copy">
        <span className="card-title">{item.name}</span>
        <span className="card-sub">
          {item.type === "Series" ? "TV show" : "Movie"}
          {item.year ? ` · ${item.year}` : ""}
        </span>
        <ManageBadges item={item} />
      </span>
      <ManageActions
        item={item}
        busy={busy}
        onMatch={onMatch}
        onArt={onArt}
        onEdit={onEdit}
        onRefresh={onRefresh}
        onClear={onClear}
      />
    </li>
  )
}

/**
 * A title as a poster card. The card keeps only what a viewer scans by: the poster, one line of
 * title, the subtitle and how the title was matched. Its six actions are a strip of icon buttons
 * under them, each with a tooltip and an accessible name; the list row keeps the labeled buttons
 * for bulk scanning.
 */
function ManageCard({ item, busy, onMatch, onArt, onEdit, onRefresh, onClear }: ManageItemActions & { item: ManageItem }) {
  return (
    <li className="manage-card">
      <Link className="manage-card-link" to={`/item/${item.id}`}>
        <span className="manage-card-art">
          <MediaImage src={imageUrl(item.id, "Primary", { maxWidth: 320, tag: item.tag })} alt="" />
        </span>
        <span className="manage-card-copy">
          <span className="card-title">{item.name}</span>
          <span className="card-sub">
            {item.type === "Series" ? "TV show" : `Movie${item.year ? ` · ${item.year}` : ""}`}
          </span>
          <ManageStatus item={item} />
        </span>
      </Link>
      <ManageIconActions
        item={item}
        busy={busy}
        onMatch={onMatch}
        onArt={onArt}
        onEdit={onEdit}
        onRefresh={onRefresh}
        onClear={onClear}
      />
    </li>
  )
}

/** How a title was matched, in the one wording both layouts use. */
function matchLabel(item: ManageItem) {
  if (!item.match) return "Not matched"
  return item.match.source === "user" ? "Your match" : "Automatic"
}

/** The one badge a grid card keeps: how the title was matched. */
function ManageStatus({ item }: { item: ManageItem }) {
  return <span className={`manage-status ${item.match ? item.match.source : "none"}`}>{matchLabel(item)}</span>
}

/** The grid card's six actions: one compact row of icon buttons with tooltips. */
function ManageIconActions({ item, busy, onMatch, onArt, onEdit, onRefresh, onClear }: ManageItemActions & { item: ManageItem }) {
  const named = (action: string) => (item.name ? `${action} ${item.name}` : action)
  const change = item.match ? "Change match" : "Identify"
  return (
    <span className="manage-icon-actions">
      <button className="manage-icon-btn" type="button" title={change} aria-label={named(change)} onClick={onMatch}>
        <TargetIcon size={15} />
      </button>
      <button className="manage-icon-btn" type="button" title="Artwork" aria-label={named("Artwork for")} onClick={onArt}>
        <ImageIcon size={15} />
      </button>
      <button className="manage-icon-btn" type="button" title="Edit metadata" aria-label={named("Edit")} onClick={onEdit}>
        <PencilIcon size={15} />
      </button>
      <button
        className="manage-icon-btn"
        type="button"
        title="Refresh"
        aria-label={named("Refresh")}
        onClick={onRefresh}
        disabled={busy || !item.match}
      >
        <RefreshIcon size={15} />
      </button>
      <button
        className="manage-icon-btn"
        type="button"
        title="Clear match"
        aria-label={named("Clear match for")}
        onClick={onClear}
        disabled={busy || !item.match}
      >
        <UnlinkIcon size={15} />
      </button>
      <Link className="manage-icon-btn" to={`/item/${item.id}`} title="Open" aria-label={named("Open")}>
        <ExternalIcon size={15} />
      </Link>
    </span>
  )
}

function ManageBadges({ item }: { item: ManageItem }) {
  return (
    <span className="manage-badges">
      <span className={`badge ${item.match ? item.match.source : "warn"}`}>
        {matchLabel(item)}
        {item.match && item.match.title && item.match.title !== item.name ? ` · ${item.match.title}` : ""}
      </span>
      {!item.hasPoster && <span className="badge warn">No poster</span>}
      {!item.hasBackdrop && <span className="badge">No backdrop</span>}
      {!item.hasMetadata && <span className="badge">No details</span>}
      {item.edited && <span className="badge">Edited</span>}
    </span>
  )
}

function ManageActions({ item, busy, onMatch, onArt, onEdit, onRefresh, onClear }: ManageItemActions & { item: ManageItem }) {
  // Every row repeats the same six controls, so each accessible name carries the title it acts on.
  const named = (action: string) => (item.name ? `${action} ${item.name}` : action)
  const change = item.match ? "Change match" : "Identify"
  return (
    <span className="manage-actions">
      <button className="btn" type="button" onClick={onMatch} aria-label={named(change)}>
        {change}
      </button>
      <button className="btn" type="button" onClick={onArt} aria-label={named("Artwork for")}>
        Artwork
      </button>
      <button className="btn" type="button" onClick={onEdit} aria-label={named("Edit")}>
        Edit
      </button>
      <button className="btn" type="button" onClick={onRefresh} disabled={busy || !item.match} aria-label={named("Refresh")}>
        {busy ? "Working…" : "Refresh"}
      </button>
      {item.match && (
        <button className="btn" type="button" onClick={onClear} disabled={busy} aria-label={named("Clear match for")}>
          Clear match
        </button>
      )}
      <Link className="btn" to={`/item/${item.id}`} aria-label={named("Open")}>
        Open
      </Link>
    </span>
  )
}

/**
 * Posters and backdrops the provider offers, with the one in use marked. Choosing downloads it once
 * and the library's own image endpoint serves that copy from then on, so the details page, the rows
 * and this list all show the same picture without asking the provider again.
 */
function ArtworkDialog({
  item,
  onClose,
  onChanged,
}: {
  item: ManageItem
  onClose: () => void
  onChanged: (message: string) => void
}) {
  const [tab, setTab] = useState<"poster" | "backdrop">("poster")
  const [data, setData] = useState<ManageArtwork | null>(null)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const tabRef = useRef<HTMLButtonElement | null>(null)
  // The picker takes the remote as it opens and gives it back as it closes. Opened by a remote, it
  // owns the keys from the first press: the tab row takes the focus, so Down walks into the wall
  // instead of the press landing on the Manage page behind the scrim (which is what left the wall
  // unreachable from a television). Closing puts the remote back on the button that opened the
  // picker - captured before the tab is focused, or the dialog would be handing focus back to a tab
  // it is about to unmount - so the row the viewer came from carries on where they left it.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    tabRef.current?.focus({ preventScroll: true })
    return () => {
      if (opener && opener.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    let cancel = false
    api
      .manageArtwork(item.id)
      .then((result) => {
        if (!cancel) setData(result)
      })
      .catch((caught: unknown) => {
        if (!cancel) setError(caught instanceof Error ? caught.message : "Could not read the artwork.")
      })
    return () => {
      cancel = true
    }
  }, [item.id])

  useEffect(() => {
    const releaseOwn = ownBack(() => {
      onClose()
      return true
    })
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopImmediatePropagation()
      onClose()
    }
    window.addEventListener("keydown", onKey, true)
    return () => {
      releaseOwn()
      window.removeEventListener("keydown", onKey, true)
    }
  }, [onClose])

  const images = data ? (tab === "poster" ? data.posters : data.backdrops) : []
  const chosen = data ? (tab === "poster" ? data.current.poster : data.current.backdrop) : null

  async function choose(path: string | null) {
    setBusy(path || "restore")
    setError("")
    try {
      const result = await api.manageSetArtwork(item.id, tab, path)
      setData(result)
      onChanged(path ? `${tab === "poster" ? "Poster" : "Backdrop"} updated.` : "Library artwork restored.")
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save that artwork.")
    } finally {
      setBusy("")
    }
  }

  return (
    <div className="match-scrim" role="presentation" onClick={onClose}>
      <div className="match-dialog art-dialog" role="dialog" aria-modal="true" aria-label={`Artwork for ${item.name}`} onClick={(event) => event.stopPropagation()}>
        <div className="match-head">
          <h2>{item.name}</h2>
          <button className="btn icon-btn" type="button" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="art-tabs" role="tablist">
          <button ref={tabRef} type="button" role="tab" aria-selected={tab === "poster"} className={tab === "poster" ? "on" : ""} onClick={() => setTab("poster")}>
            Posters
          </button>
          <button type="button" role="tab" aria-selected={tab === "backdrop"} className={tab === "backdrop" ? "on" : ""} onClick={() => setTab("backdrop")}>
            Backdrops
          </button>
        </div>
        {!data && !error && <p className="hint">Reading artwork…</p>}
        {error && <p className="error">{error}</p>}
        {data && !data.match && <p className="hint">This title is not matched to the provider, so it has no artwork to choose from. Identify it first.</p>}
        {data?.match && images.length === 0 && <p className="hint">The provider lists no {tab === "poster" ? "posters" : "backdrops"} for this title.</p>}
        {data?.match && images.length > 0 && (
          // Keyed on the tab: a new wall starts at its own top rather than at the offset the other
          // tab was left scrolled to, where the viewer would be looking at pictures they have not
          // walked to yet.
          <div key={tab} className={`art-grid ${tab}`}>
            {images.map((image) => (
              <button
                key={image.path}
                type="button"
                className={`art-choice ${chosen === image.path ? "on" : ""}`}
                onClick={() => void choose(image.path)}
                disabled={Boolean(busy)}
                title={`${image.width}×${image.height}${image.language ? ` · ${image.language}` : ""}`}
              >
                <MediaImage src={artworkUrl(image.path, tab === "poster" ? "w342" : "w780")} alt="" />
                {chosen === image.path ? <span className="art-mark">In use</span> : null}
              </button>
            ))}
          </div>
        )}
        <div className="manage-job-buttons">
          <button className="btn" type="button" onClick={() => void choose(null)} disabled={Boolean(busy) || !chosen}>
            {busy === "restore" ? "Restoring…" : tab === "poster" ? "Restore library poster" : "Restore library backdrop"}
          </button>
          <span className="hint">
            {data?.local[tab]
              ? "This title has its own artwork on disk; restoring uses that."
              : "With no artwork of its own, the library draws a still from the file."}
          </span>
        </div>
      </div>
    </div>
  )
}

/**
 * Hand-written metadata, with every value shown against where it came from. A field a person typed
 * is theirs until they clear it; clearing one field or all of them reveals the provider's value
 * again, and saving never touches the file, its name or its place in the library.
 */
function EditDialog({
  item,
  onClose,
  onChanged,
}: {
  item: ManageItem
  onClose: () => void
  onChanged: (message: string) => void
}) {
  const [data, setData] = useState<ManageEditView | null>(null)
  const [form, setForm] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")

  useEffect(() => {
    let cancel = false
    api
      .manageEdit(item.id)
      .then((result) => {
        if (cancel) return
        setData(result)
        setForm({
          Name: result.user?.Name || "",
          OriginalTitle: result.user?.OriginalTitle || "",
          ProductionYear: result.user?.ProductionYear ? String(result.user.ProductionYear) : "",
          PremiereDate: result.user?.PremiereDate || "",
          Overview: result.user?.Overview || "",
          Genres: (result.user?.Genres || []).join(", "),
          CommunityRating: result.user?.CommunityRating !== undefined ? String(result.user.CommunityRating) : "",
          Taglines: (result.user?.Taglines || []).join(" | "),
          Directors: (result.user?.Directors || []).join(", "),
          Studios: (result.user?.Studios || []).join(", "),
        })
      })
      .catch((caught: unknown) => {
        if (!cancel) setError(caught instanceof Error ? caught.message : "Could not read this title.")
      })
    return () => {
      cancel = true
    }
  }, [item.id])

  useEffect(() => {
    const releaseOwn = ownBack(() => {
      onClose()
      return true
    })
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopImmediatePropagation()
      onClose()
    }
    window.addEventListener("keydown", onKey, true)
    return () => {
      releaseOwn()
      window.removeEventListener("keydown", onKey, true)
    }
  }, [onClose])

  const words = (value: string) => value.split(",").map((entry) => entry.trim()).filter(Boolean)

  async function save() {
    setBusy("save")
    setError("")
    try {
      const result = await api.manageSaveEdit(item.id, {
        Name: form.Name,
        OriginalTitle: form.OriginalTitle,
        ProductionYear: form.ProductionYear,
        PremiereDate: form.PremiereDate,
        Overview: form.Overview,
        Genres: words(form.Genres),
        CommunityRating: form.CommunityRating,
        Taglines: form.Taglines.split("|").map((entry) => entry.trim()).filter(Boolean),
        Directors: words(form.Directors),
        Studios: words(form.Studios),
      })
      setData(result)
      onChanged("Metadata saved.")
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save.")
    } finally {
      setBusy("")
    }
  }

  async function reset(field?: string) {
    if (!field && !window.confirm("Restore every field to the library and provider values? Your edits for this title will be removed.")) {
      return
    }
    setBusy(field || "all")
    setError("")
    try {
      const result = await api.manageResetEdit(item.id, field)
      setData(result)
      setForm({
        Name: result.user?.Name || "",
        OriginalTitle: result.user?.OriginalTitle || "",
        ProductionYear: result.user?.ProductionYear ? String(result.user.ProductionYear) : "",
        PremiereDate: result.user?.PremiereDate || "",
        Overview: result.user?.Overview || "",
        Genres: (result.user?.Genres || []).join(", "),
        CommunityRating: result.user?.CommunityRating !== undefined ? String(result.user.CommunityRating) : "",
        Taglines: (result.user?.Taglines || []).join(" | "),
        Directors: (result.user?.Directors || []).join(", "),
        Studios: (result.user?.Studios || []).join(", "),
      })
      onChanged(field ? "Field restored." : "Metadata restored.")
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not restore.")
    } finally {
      setBusy("")
    }
  }

  return (
    <div className="match-scrim" role="presentation" onClick={onClose}>
      <div className="match-dialog edit-dialog" role="dialog" aria-modal="true" aria-label={`Edit ${item.name}`} onClick={(event) => event.stopPropagation()}>
        <div className="match-head">
          <h2>Edit metadata</h2>
          <button className="btn icon-btn" type="button" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {!data && !error && <p className="hint">Reading this title…</p>}
        {error && <p className="error">{error}</p>}
        {data && (
          <>
            <p className="hint">
              {data.provider ? "Values from TMDb are shown under each field." : "This title has no provider details cached yet, so only your own values are available."}
              {data.match ? ` Matched to ${data.match.title}${data.match.year ? ` (${data.match.year})` : ""}.` : " Not matched."}
            </p>
            <div className="edit-grid">
              <EditField label="Title" value={form.Name} onChange={(value) => setForm({ ...form, Name: value })} placeholder={data.local.name} edited={Boolean(data.user?.Name)} onReset={() => void reset("Name")} />
              <EditField label="Original title" value={form.OriginalTitle} onChange={(value) => setForm({ ...form, OriginalTitle: value })} edited={Boolean(data.user?.OriginalTitle)} onReset={() => void reset("OriginalTitle")} />
              <EditField label="Year" value={form.ProductionYear} onChange={(value) => setForm({ ...form, ProductionYear: value })} type="number" placeholder={data.local.year ? String(data.local.year) : ""} edited={Boolean(data.user?.ProductionYear)} onReset={() => void reset("ProductionYear")} />
              <EditField label="Release date" value={form.PremiereDate} onChange={(value) => setForm({ ...form, PremiereDate: value })} type="date" placeholder={data.provider?.releaseDate || ""} edited={Boolean(data.user?.PremiereDate)} onReset={() => void reset("PremiereDate")} />
              <EditField label="Rating" value={form.CommunityRating} onChange={(value) => setForm({ ...form, CommunityRating: value })} type="number" step="0.1" placeholder={data.provider?.rating ? String(data.provider.rating) : data.local.rating ? String(data.local.rating) : ""} edited={data.user?.CommunityRating !== undefined} onReset={() => void reset("CommunityRating")} />
              <EditField label="Genres" value={form.Genres} onChange={(value) => setForm({ ...form, Genres: value })} hint="Comma separated" placeholder={(data.provider?.genres || data.local.genres).join(", ")} edited={Boolean(data.user?.Genres)} onReset={() => void reset("Genres")} />
              <EditField label="Director" value={form.Directors} onChange={(value) => setForm({ ...form, Directors: value })} hint="Comma separated" placeholder={(data.provider?.directors || []).join(", ")} edited={Boolean(data.user?.Directors)} onReset={() => void reset("Directors")} />
              <EditField label="Studios" value={form.Studios} onChange={(value) => setForm({ ...form, Studios: value })} hint="Comma separated" placeholder={(data.provider?.studios || data.local.studios).join(", ")} edited={Boolean(data.user?.Studios)} onReset={() => void reset("Studios")} />
              <EditField label="Tagline" value={form.Taglines} onChange={(value) => setForm({ ...form, Taglines: value })} hint="Separate several with |" placeholder={data.provider?.tagline || ""} edited={Boolean(data.user?.Taglines)} onReset={() => void reset("Taglines")} wide />
              <EditField label="Synopsis" value={form.Overview} onChange={(value) => setForm({ ...form, Overview: value })} placeholder={data.provider?.overview || data.local.overview} edited={Boolean(data.user?.Overview)} onReset={() => void reset("Overview")} multiline wide />
            </div>
            <div className="manage-job-buttons">
              <button className="btn btn-primary" type="button" onClick={() => void save()} disabled={Boolean(busy)}>
                {busy === "save" ? "Saving…" : "Save changes"}
              </button>
              <button className="btn" type="button" onClick={() => void reset()} disabled={Boolean(busy) || !data.user}>
                Restore all
              </button>
              <span className="hint">Editing does not rename, move or change any file.</span>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function EditField({
  label,
  value,
  onChange,
  placeholder,
  hint,
  edited,
  onReset,
  multiline,
  wide,
  type = "text",
  step,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  hint?: string
  edited: boolean
  onReset: () => void
  multiline?: boolean
  wide?: boolean
  type?: string
  step?: string
}) {
  return (
    <label className={`edit-field ${wide ? "wide" : ""}`}>
      <span className="edit-label">
        {label}
        {edited && <span className="badge">Yours</span>}
        {edited && (
          <button
            className="meta-link"
            type="button"
            onClick={(event) => {
              event.preventDefault()
              onReset()
            }}
          >
            Reset
          </button>
        )}
      </span>
      {multiline ? (
        <textarea value={value} rows={4} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <input type={type} step={step} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
      )}
      {hint && <span className="hint">{hint}</span>}
    </label>
  )
}
