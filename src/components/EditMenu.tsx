import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { ImageIcon, PencilIcon, RefreshIcon, TargetIcon, UnlinkIcon } from "./Icons"
import { MatchDialog } from "./MatchDialog"
import { ArtworkDialog, EditDialog } from "../pages/Manage"
import * as api from "../lib/api"
import { matchKind, type ManageItem } from "../lib/manage"
import { holdBack, isBackKey, noteBackKeydown, ownBack, placeFocus } from "../lib/remote"
import type { Item } from "../lib/types"

/**
 * A pencil on a film's or show's page: Change match, Artwork, Edit details, Refresh and Clear match
 * in one small menu, so a correction no longer means going to Settings and finding the title in the
 * big list. Only the server owner sees it; the server refuses everyone else too. It reuses the manager's own dialogs, and every control in the menu is a plain button so
 * the remote walks it like any other row.
 */
export function EditMenu({ item }: { item: Item }) {
  const [open, setOpen] = useState(false)
  const [managed, setManaged] = useState<ManageItem | null>(null)
  const [dialog, setDialog] = useState<"match" | "art" | "edit" | null>(null)
  const [note, setNote] = useState("")
  const [owner, setOwner] = useState(false)
  const changed = useRef(false)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    void api.isOwner().then((value) => live && setOwner(value))
    return () => {
      live = false
    }
  }, [])

  // The menu is a small centred dialog, like Media info: it sits above everything, takes the
  // remote while it is open (Up and Down walk its rows, OK picks, Back closes), and puts the focus
  // back on the pencil when it goes.
  useEffect(() => {
    if (!open) return
    const release = holdBack()
    const releaseOwn = ownBack(() => {
      closeMenu()
      return true
    })
    const rows = () => [...(panel.current?.querySelectorAll<HTMLButtonElement>("button") || [])]
    rows()[0]?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (isBackKey(event)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        noteBackKeydown()
        closeMenu()
        return
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault()
        event.stopImmediatePropagation()
        const list = rows()
        const at = list.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === "ArrowDown" ? (at + 1) % list.length : (at - 1 + list.length) % list.length
        list[next]?.focus()
        return
      }
      if (event.key.startsWith("Arrow")) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => {
      release()
      releaseOwn()
      window.removeEventListener("keydown", onKey, true)
    }
  }, [open])

  function closeMenu() {
    setOpen(false)
    window.setTimeout(() => {
      if (button.current) placeFocus(button.current)
    }, 30)
  }

  if (!owner || (item.Type !== "Movie" && item.Type !== "Series") || !item.Id) return null

  async function find() {
    if (managed) return managed
    const page = await api.manageItems({ q: item.Name || "", limit: 50 })
    const found = page.items.find((entry) => entry.id === item.Id) || null
    setManaged(found)
    return found
  }

  async function pick(kind: "match" | "art" | "edit" | "refresh" | "clear") {
    setOpen(false)
    setNote("")
    try {
      const entry = await find()
      if (!entry) {
        setNote("Couldn't find this title in the library.")
        return
      }
      if (kind === "refresh") {
        await api.manageRefresh(entry.id)
        window.location.reload()
      } else if (kind === "clear") {
        await api.metadataUnmatch(entry.id)
        window.location.reload()
      } else setDialog(kind)
    } catch (error) {
      setNote(error instanceof Error ? error.message : "That didn't work.")
    }
  }

  function close() {
    setDialog(null)
    if (changed.current) {
      window.location.reload()
      return
    }
    // The window is gone, so the remote goes back to the pencil that opened it instead of nowhere.
    window.setTimeout(() => {
      if (button.current) placeFocus(button.current)
    }, 30)
  }

  return (
    <span className="edit-menu">
      <button
        className="btn action-circle edit-action"
        ref={button}
        type="button"
        aria-label="Edit match and artwork"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <PencilIcon size={20} />
        <span className="action-tooltip" aria-hidden="true">Edit</span>
      </button>
      {open &&
        createPortal(
          <div className="match-scrim" role="presentation" onClick={closeMenu}>
            <div
              className="match-dialog edit-menu-panel"
              role="dialog"
              aria-modal="true"
              aria-label={`Edit ${item.Name || "this title"}`}
              ref={panel}
              onClick={(event) => event.stopPropagation()}
            >
              <header className="match-head">
                <h2>{item.Name || "Edit"}</h2>
              </header>
              <button className="btn" type="button" onClick={() => void pick("match")}><TargetIcon size={18} /> Change match</button>
              <button className="btn" type="button" onClick={() => void pick("art")}><ImageIcon size={18} /> Artwork</button>
              <button className="btn" type="button" onClick={() => void pick("edit")}><PencilIcon size={18} /> Edit details</button>
              <button className="btn" type="button" onClick={() => void pick("refresh")}><RefreshIcon size={18} /> Refresh info</button>
              <button className="btn" type="button" onClick={() => void pick("clear")}><UnlinkIcon size={18} /> Clear match</button>
            </div>
          </div>,
          document.body,
        )}
      {note && <span className="edit-menu-note" role="status">{note}</span>}
      {/* The windows are drawn on the page body, above everything: inside the title page they sat
          behind the season row, which drew over the artwork picker. */}
      {dialog && managed &&
        createPortal(
          <>
      {dialog === "match" && managed && (
        <MatchDialog
          itemId={managed.id}
          name={managed.name}
          kind={matchKind(managed)}
          current={managed.match}
          onClose={close}
          onChanged={() => {
            changed.current = true
            close()
          }}
        />
      )}
      {dialog === "art" && managed && (
        <ArtworkDialog
          item={managed}
          onClose={close}
          onChanged={() => {
            changed.current = true
          }}
        />
      )}
      {dialog === "edit" && managed && (
        <EditDialog
          item={managed}
          onClose={close}
          onChanged={() => {
            changed.current = true
          }}
        />
      )}
          </>,
          document.body,
        )}
    </span>
  )
}
