import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import * as api from "../lib/api"
import { holdBack, isBackKey } from "../lib/remote"
import type { Item } from "../lib/types"

interface Found {
  fileId: number
  name: string
  language: string
  release: string
  downloads: number
  hearingImpaired: boolean
  exactMatch?: boolean
  aiTranslated?: boolean
}

const LANGUAGES: [string, string][] = [
  ["en", "English"],
  ["es", "Spanish"],
  ["fr", "French"],
  ["de", "German"],
  ["it", "Italian"],
  ["pt", "Portuguese"],
  ["ja", "Japanese"],
  ["ko", "Korean"],
  ["zh-cn", "Chinese"],
]

/** Searches OpenSubtitles through this server and saves the chosen file beside the video. */
export function SubtitleFinder({ item, onClose, inline = false }: { item: Item; onClose: () => void; inline?: boolean }) {
  const [language, setLanguage] = useState("en")
  const [results, setResults] = useState<Found[]>([])
  const [configured, setConfigured] = useState(true)
  const [status, setStatus] = useState("Searching…")
  const [alreadyHas, setAlreadyHas] = useState(false)
  const [saving, setSaving] = useState<number | null>(null)

  useEffect(() => {
    const release = holdBack()
    function onKey(event: KeyboardEvent) {
      if (isBackKey(event)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        onClose()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => {
      release()
      window.removeEventListener("keydown", onKey, true)
    }
  }, [onClose])

  useEffect(() => {
    let closed = false
    setStatus("Searching…")
    setResults([])
    api
      .searchSubtitles(item.Id, language)
      .then((found) => {
        if (closed) return
        setConfigured(found.configured)
        setResults(found.results)
        setAlreadyHas(Boolean(found.alreadyHas))
        setStatus(found.configured ? (found.results.length ? "" : "No subtitles found for this language.") : "")
      })
      .catch((caught: unknown) => {
        if (!closed) setStatus(caught instanceof Error ? caught.message : "The search failed.")
      })
    return () => {
      closed = true
    }
  }, [item.Id, language])

  async function save(found: Found) {
    setSaving(found.fileId)
    try {
      const saved = await api.saveSubtitle(item.Id, found.fileId, language)
      setStatus(`Saved as ${saved.file}. It shows up in the subtitle menu in a few seconds.`)
    } catch (caught) {
      setStatus(caught instanceof Error ? caught.message : "The download failed.")
    } finally {
      setSaving(null)
    }
  }

  const dialog = (
    <div className="info-pop media-pop" role="dialog" aria-modal="true" aria-label="Find subtitles">
      <div className="info-backdrop" onClick={onClose} />
      <div className="info-sheet media-sheet">
        <header className="media-head">
          <div className="media-head-copy">
            <p className="media-eyebrow">Find subtitles</p>
            <p className="media-title">{item.Name || "This title"}</p>
          </div>
          <button className="btn tiny" type="button" onClick={onClose} autoFocus>
            Close
          </button>
        </header>
        <div className="subtitle-body">
        {!configured ? (
          <p className="hint">
            Subtitle search is off. Add an OpenSubtitles key in the server dashboard under Metadata to turn it on.
          </p>
        ) : (
          <>
            <label className="field subtitle-language">
              Language
              <select value={language} onChange={(event) => setLanguage(event.target.value)}>
                {LANGUAGES.map(([code, name]) => (
                  <option key={code} value={code}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {alreadyHas && (
              <p className="hint">
                This video already has subtitles in this language built in. Those are usually in sync, so try them first in the Subtitles menu.
              </p>
            )}
            <ul className="subtitle-results">
              {results.map((found) => (
                <li key={found.fileId}>
                  <div>
                    <strong>{found.release || found.name}</strong>
                    <span className="hint">
                      {found.exactMatch ? "Exact match for your file · " : ""}{found.aiTranslated ? "Machine translated · " : ""}{found.downloads.toLocaleString()} downloads{found.hearingImpaired ? " · hearing impaired" : ""}
                    </span>
                  </div>
                  <button className="btn tiny" type="button" disabled={saving !== null} onClick={() => void save(found)}>
                    {saving === found.fileId ? "Saving…" : "Use this"}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {status && (
          <p className="hint" role="status">
            {status}
          </p>
        )}
        </div>
      </div>
    </div>
  )
  // Over a playing video the dialog stays inside the player, which may be the full-screen element.
  return inline ? dialog : createPortal(dialog, document.body)
}
