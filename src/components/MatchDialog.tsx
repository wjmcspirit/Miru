import { useEffect, useRef, useState } from "react"
import { MediaImage } from "./Cards"
import { metadataMatch, metadataSearch, metadataUnmatch } from "../lib/api"
import type { MetaCandidate, MetaKind } from "../lib/meta"
import { isBackKey, noteBackKeydown, ownBack } from "../lib/remote"

/**
 * Looking a title up by hand: type what it is called, choose the right row, and the choice is kept
 * as the viewer's, which no later scan or refresh replaces.
 *
 * Shared by the details page and the metadata manager, so both correct a match the same way.
 */
export function MatchDialog({
  itemId,
  name,
  kind,
  current,
  onClose,
  onChanged,
}: {
  itemId: string
  name: string
  kind: MetaKind
  current: { title: string; year?: number } | null
  onClose: () => void
  onChanged: () => void
}) {
  const [query, setQuery] = useState(name)
  const [results, setResults] = useState<MetaCandidate[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    // On a television the search box would raise the on-screen keyboard at once, and the first Back
    // press would only put that away. The remote starts on the dialog's first control instead.
    if (document.documentElement.classList.contains("television")) return
    input.current?.focus()
    input.current?.select()
  }, [])

  // Escape closes the dialog and nothing else. The app also treats Escape as "leave this page", and
  // it listens on the window as well, so the dialog takes the key in the capture phase and stops it
  // there: a modal that closes the page behind it is not a modal.
  useEffect(() => {
    const releaseOwn = ownBack(() => {
      onClose()
      return true
    })
    function onKey(event: KeyboardEvent) {
      if (!isBackKey(event)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      noteBackKeydown()
      onClose()
    }
    window.addEventListener("keydown", onKey, true)
    return () => {
      releaseOwn()
      window.removeEventListener("keydown", onKey, true)
    }
  }, [onClose])

  async function search() {
    const text = query.trim()
    if (!text || busy) return
    setBusy(true)
    setError("")
    try {
      const answer = await metadataSearch(text, kind)
      setResults(answer.results)
      if (answer.results.length === 0) setError(answer.message || "No titles found with that name.")
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not search.")
      setResults([])
    } finally {
      setBusy(false)
    }
  }

  async function choose(candidate: MetaCandidate) {
    setBusy(true)
    setError("")
    try {
      await metadataMatch(itemId, candidate)
      onChanged()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the match.")
      setBusy(false)
    }
  }

  async function forget() {
    setBusy(true)
    try {
      await metadataUnmatch(itemId)
      onChanged()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not clear the match.")
      setBusy(false)
    }
  }

  return (
    <div className="match-scrim" role="presentation" onClick={onClose}>
      <div
        className="match-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`Match ${name || "this title"} to TMDb`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="match-head">
          <h2>Match to TMDb</h2>
          <button className="btn icon-btn" type="button" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <form
          className="match-search"
          onSubmit={(event) => {
            event.preventDefault()
            void search()
          }}
        >
          <input
            ref={input}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={kind === "tv" ? "Show name" : "Movie name"}
            aria-label="Title to look up"
          />
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? "Searching…" : "Search"}
          </button>
        </form>
        {current && (
          <p className="meta-note">
            Currently matched to <strong>{current.title}</strong>
            {current.year ? ` (${current.year})` : ""}.{" "}
            <button className="meta-link" type="button" onClick={() => void forget()} disabled={busy}>
              Use none
            </button>
          </p>
        )}
        {error ? <p className="error">{error}</p> : null}
        {results && results.length > 0 && (
          <ul className="match-results">
            {results.map((candidate) => (
              <li key={`${candidate.kind}:${candidate.tmdbId}`}>
                <button type="button" className="match-result" onClick={() => void choose(candidate)} disabled={busy}>
                  <MediaImage src={candidate.poster || null} alt="" className="match-poster" />
                  <span className="match-copy">
                    <span className="card-title">{candidate.title}</span>
                    <span className="card-sub">
                      {candidate.year || "Year unknown"} · {candidate.kind === "tv" ? "TV" : "Movie"}
                    </span>
                    {candidate.overview ? <span className="match-overview">{candidate.overview}</span> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
