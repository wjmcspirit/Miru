import { useEffect, useRef, useState } from "react"
import { ImageIcon, PencilIcon, RefreshIcon, TargetIcon, UnlinkIcon } from "./Icons"
import { MatchDialog } from "./MatchDialog"
import { ArtworkDialog, EditDialog } from "../pages/Manage"
import * as api from "../lib/api"
import { matchKind, type ManageItem } from "../lib/manage"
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
  const box = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    let live = true
    void api.isOwner().then((value) => live && setOwner(value))
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.key !== "Backspace" && event.key !== "GoBack") return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      box.current?.querySelector<HTMLButtonElement>(".edit-action")?.focus()
    }
    window.addEventListener("mousedown", close)
    window.addEventListener("keydown", key, true)
    return () => {
      window.removeEventListener("mousedown", close)
      window.removeEventListener("keydown", key, true)
    }
  }, [open])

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
    if (changed.current) window.location.reload()
  }

  return (
    <span className="edit-menu" ref={box}>
      <button
        className="btn action-circle edit-action"
        type="button"
        aria-label="Edit match and artwork"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <PencilIcon size={20} />
        <span className="action-tooltip" aria-hidden="true">Edit</span>
      </button>
      {open && (
        <div className="edit-menu-list" role="menu">
          <button type="button" role="menuitem" onClick={() => void pick("match")}><TargetIcon size={16} /> Change match</button>
          <button type="button" role="menuitem" onClick={() => void pick("art")}><ImageIcon size={16} /> Artwork</button>
          <button type="button" role="menuitem" onClick={() => void pick("edit")}><PencilIcon size={16} /> Edit details</button>
          <button type="button" role="menuitem" onClick={() => void pick("refresh")}><RefreshIcon size={16} /> Refresh info</button>
          <button type="button" role="menuitem" onClick={() => void pick("clear")}><UnlinkIcon size={16} /> Clear match</button>
        </div>
      )}
      {note && <span className="edit-menu-note" role="status">{note}</span>}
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
    </span>
  )
}
