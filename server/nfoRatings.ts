import { promises as fs } from "node:fs"
import path from "node:path"
import type { LibraryEntry } from "./mediaLibrary"

/**
 * Critic and personal ratings that already live beside a title.
 *
 * `<rating>` is the critic or provider score, on the ten-point scale most NFO writers use.
 * `<userrating>` is the owner's own score. Neither is ever rewritten by a scan: the personal rating
 * is a separate record, and only this module writes the one tag Miru is allowed to update.
 */
export interface NfoRatings {
  critic?: number
  user?: number
  /** The file the values came from, or the file a later write should use. */
  file?: string
}

function score(value: string | undefined): number | undefined {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return undefined
  // Some writers put a percentage in `<rating>`. The app's critic score is ten-point, so a value
  // above ten is read as a percentage rather than shown as 82 stars.
  const normalized = number > 10 && number <= 100 ? number / 10 : number
  if (normalized < 1 || normalized > 10) return undefined
  return Math.round(normalized * 10) / 10
}

export function parseNfoRatings(text: string): Pick<NfoRatings, "critic" | "user"> {
  const critic = /<rating\b[^>]*>\s*([^<]+?)\s*<\/rating>/i.exec(text)
  const user = /<userrating\b[^>]*>\s*([^<]+?)\s*<\/userrating>/i.exec(text)
  return {
    critic: score(critic?.[1]),
    user: score(user?.[1]),
  }
}

/**
 * Read the first NFO that exists among the names a title may use.
 *
 * `fallback` is where a rating write goes when none exists yet. A missing NFO is normal, not an
 * error: it simply leaves the file path ready for a later owner rating.
 */
export async function readNfoRatings(dir: string, names: string[], fallback: string): Promise<NfoRatings> {
  for (const name of names) {
    const file = path.join(dir, name)
    try {
      const text = await fs.readFile(file, "utf8")
      return { ...parseNfoRatings(text), file }
    } catch {
      // Try the next conventional name.
    }
  }
  return { file: path.join(dir, fallback) }
}

function nfoRoot(type: string | undefined) {
  if (type === "Series") return "tvshow"
  if (type === "Episode") return "episodedetails"
  return "movie"
}

/** The NFO Miru updates for this entry, if it has one or can make one beside its media. */
export function nfoFileFor(entry: LibraryEntry): string | undefined {
  if (entry.nfo) return entry.nfo
  if (!entry.file) return undefined
  const dir = path.dirname(entry.file)
  if (entry.item.Type === "Series") return path.join(dir, "tvshow.nfo")
  if (entry.item.Type === "Movie") return path.join(dir, "movie.nfo")
  const stem = path.basename(entry.file, path.extname(entry.file))
  return path.join(dir, `${stem}.nfo`)
}

/**
 * Set or remove `<userrating>` without touching the critic fields.
 *
 * The tag is inserted before the root's closing tag so the file keeps its declaration, its other
 * elements and its own line endings. A file that does not exist is created from a minimal root only
 * when there is a rating to write; clearing a rating on a machine with no NFO does nothing.
 */
export async function writeNfoUserRating(entry: LibraryEntry, rating: number | null): Promise<boolean> {
  const file = nfoFileFor(entry)
  if (!file) return false
  let text = ""
  try {
    text = await fs.readFile(file, "utf8")
  } catch {
    if (rating === null) return false
  }
  const root = nfoRoot(entry.item.Type)
  if (!text.trim()) {
    text = `<?xml version="1.0" encoding="utf-8"?>\n<${root}>\n</${root}>\n`
  }
  let next = text.replace(/\s*<userrating\b[^>]*>[\s\S]*?<\/userrating>\s*/gi, "\n")
  if (rating !== null) {
    const value = String(Math.round(rating * 10) / 10)
    // Keep the root's own spelling and attributes. A self-closing root is expanded rather than
    // followed by a second root, which would make the file invalid XML.
    const close = new RegExp(`</(${root})>`, "i")
    const selfClosing = new RegExp(`<(${root})\\b([^>]*)/\\s*>`, "i")
    if (close.test(next)) {
      next = next.replace(close, (tag) => `  <userrating>${value}</userrating>\n${tag}`)
    } else if (selfClosing.test(next)) {
      next = next.replace(selfClosing, (_tag, name: string, attributes: string) =>
        `<${name}${attributes}>\n  <userrating>${value}</userrating>\n</${name}>`,
      )
    } else {
      next = `${next.trimEnd()}\n<${root}><userrating>${value}</userrating></${root}>\n`
    }
  }
  if (next === text) return true
  const temporary = `${file}.tmp`
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(temporary, next, "utf8")
  await fs.rename(temporary, file)
  return true
}
