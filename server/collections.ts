import { ID_SEEDS } from "../shared/legacyNames"
import { createHash } from "node:crypto"
import { promises as fs } from "node:fs"
import path from "node:path"
import type { LibraryEntry, MediaItem } from "./mediaLibrary"

/**
 * The film collections this server can describe from what it already has.
 *
 * TUVO matches a film to TMDb once, remembers that match in `meta/matches.json`, and writes the
 * provider's answer for that film to `meta/movie-<id>.json`. That answer carries the collection the
 * film belongs to - its id and its name - so a library that has been matched already holds
 * everything a collection page needs to name itself and list its films. Nothing here asks the
 * provider anything: the matches are read, the answers beside them are read, and the collections
 * are the films that were found in them. A film with no remembered match, or no answer on disk yet,
 * is in no collection rather than in a guessed one.
 *
 * What a film's answer does not carry is the prose about the collection: TMDb keeps that on the
 * collection's own record, in `meta/collection-<id>.json`. When the server has asked for one - see
 * the warm-up in `mediaServer` - it is read here exactly like a film's answer, and the collection is
 * drawn with the provider's own synopsis. When it has not, or the provider wrote none, the
 * collection simply has no overview: a collection is never given a film's synopsis and never given
 * an invented one.
 *
 * What is built is a view, not a library: the collections live for as long as the answers on disk
 * say the same thing, and they are built again when those answers change. No file is written and
 * the persisted state format is untouched, so a library with no collections is exactly the library
 * it was before.
 */

/** The folder that lists the collections: a real library to the client, absent from the scan. */
export const COLLECTIONS_LIBRARY_ID = createHash("md5").update(ID_SEEDS.collectionsLibrary).digest("hex")

/** One remembered match, as `matches.json` keeps it. */
interface StoredMatch {
  tmdbId?: string
  kind?: string
}

/** The parts of a cached provider answer a collection is read from. */
interface StoredMovie {
  release_date?: string
  belongs_to_collection?: { id?: number | string; name?: string } | null
}

/** The parts of a cached collection answer a collection page reads. */
interface StoredCollection {
  name?: string
  overview?: string
}

export interface VirtualCollection {
  /** Stable id: a hash of the provider's collection id, guarded against a library id. */
  id: string
  name: string
  /** The provider's own id for the collection: what its record is cached under, and asked by. */
  tmdbId: string
  /** The provider's own prose about the collection, or "" when it has none (or was never asked). */
  overview: string
  entry: LibraryEntry
  /** The films it holds, in release order: dated first, undated last, ties by name then id. */
  members: LibraryEntry[]
  /** The member whose artwork the collection borrows, when one of them has any. */
  art: LibraryEntry | null
}

export interface CollectionIndex {
  /** The Collections library, or null when the library holds no collection worth a page. */
  library: LibraryEntry | null
  collections: VirtualCollection[]
  byId: Map<string, VirtualCollection>
  /** A film's id to the collections it was found in. */
  byMember: Map<string, string[]>
  /** Every virtual id - the folder and each collection - for one lookup. */
  entries: Map<string, LibraryEntry>
}

interface Options {
  cacheDir: string
  /** The library as the scan left it; read on every build, never kept. */
  entries: () => Map<string, LibraryEntry>
  /** Whether a film has art to borrow: the same reading a card draws it from. */
  illustrated: (entry: LibraryEntry) => { poster: boolean; backdrop: boolean }
  /** Whether a logo is already kept for a TMDb collection id. */
  hasLogo?: (tmdbId: string) => boolean
}

const emptyIndex = (): CollectionIndex => ({
  library: null,
  collections: [],
  byId: new Map(),
  byMember: new Map(),
  entries: new Map(),
})

function hash(value: string) {
  return createHash("md5").update(value).digest("hex")
}

/**
 * The day a film was released: the provider's own date first, and the library's if it has one. A
 * year is not a day and is never stretched into one - a film with only a year in its folder name
 * is undated here, and stands after the films that have a date rather than at some invented
 * January.
 */
function releasedAt(item: MediaItem, cached: StoredMovie | undefined) {
  const provider = Date.parse(cached?.release_date || "")
  if (Number.isFinite(provider)) return provider
  return Date.parse(item.PremiereDate || "")
}

export function createCollections(options: Options) {
  const metaDir = path.join(options.cacheDir, "meta")
  const matchesFile = path.join(metaDir, "matches.json")
  /** Films a person put in a collection by hand: film id to the collection's name. */
  const overridesFile = path.join(metaDir, "collection-overrides.json")
  let overrides: Record<string, string> = {}

  let index: CollectionIndex | null = null
  /** The `matches.json` stamp the current index was built from. */
  let stamp = ""
  let building: Promise<CollectionIndex> | null = null

  async function readJson<T>(file: string): Promise<T | null> {
    try {
      return JSON.parse(await fs.readFile(file, "utf8")) as T
    } catch {
      return null
    }
  }

  /**
   * When the matches were last written, and how large the file is. Reading that is how a new
   * match - made in the dashboard or by the metadata job, both of which rewrite this file - is
   * noticed without a second copy of the matches being kept here. The size is part of it so two
   * writes in the same millisecond still differ.
   */
  async function matchStamp() {
    const read = (file: string) => fs.stat(file).then((stat) => `${stat.mtimeMs}:${stat.size}`, () => "0:0")
    return `${await read(matchesFile)}|${await read(overridesFile)}`
  }

  async function build(): Promise<CollectionIndex> {
    const matches = (await readJson<Record<string, StoredMatch>>(matchesFile)) || {}
    overrides = (await readJson<Record<string, string>>(overridesFile)) || {}
    const library = options.entries()
    const groups = new Map<string, { name: string; members: { entry: LibraryEntry; released: number; dated: boolean; name: string }[] }>()
    type Group = { name: string; members: { entry: LibraryEntry; released: number; dated: boolean; name: string }[] }
    const placed = new Set<string>()

    for (const entry of library.values()) {
      if (entry.item.Type !== "Movie") continue
      // Only a match the library already remembered and an answer already on disk: a film the
      // server has never looked up is in no collection, and nothing is looked up for it here.
      const match = matches[`movie:${entry.item.Id}`]
      const tmdbId = String(match?.tmdbId || "")
      // A collection chosen by hand beats the provider's: it is handled after this loop, so the
      // film is skipped here rather than placed twice.
      if (overrides[entry.item.Id]) continue
      if (!tmdbId) continue
      const cached = await readJson<{ value?: StoredMovie }>(path.join(metaDir, `movie-${tmdbId}.json`))
      const belongs = cached?.value?.belongs_to_collection
      const groupId = belongs && belongs.id != null ? String(belongs.id) : ""
      const groupName = belongs && belongs.name ? String(belongs.name).trim() : ""
      // Both a name and an id are needed: a collection that cannot be named is not drawn, and one
      // that cannot be identified cannot be kept stable from one build to the next.
      if (!groupId || !groupName) continue
      const released = releasedAt(entry.item, cached?.value)
      const group = groups.get(groupId) || { name: groupName, members: [] }
      group.members.push({
        entry,
        released: Number.isFinite(released) ? released : 0,
        dated: Number.isFinite(released),
        name: entry.item.Name || "",
      })
      groups.set(groupId, group)
    }

    // Films placed by hand. A name that matches a collection already found - ignoring case - joins
    // it; any other name makes a collection of its own, with no provider id.
    for (const entry of library.values()) {
      const wanted = (overrides[entry.item.Id] || "").trim()
      if (!wanted || entry.item.Type !== "Movie" || placed.has(entry.item.Id)) continue
      placed.add(entry.item.Id)
      let key = ""
      for (const [groupKey, group] of groups) {
        if (group.name.toLowerCase() === wanted.toLowerCase()) key = groupKey
      }
      if (!key) key = `custom:${wanted.toLowerCase()}`
      const match = matches[`movie:${entry.item.Id}`]
      const cached = match?.tmdbId ? await readJson<{ value?: StoredMovie }>(path.join(metaDir, `movie-${String(match.tmdbId)}.json`)) : null
      const released = releasedAt(entry.item, cached?.value)
      const group: Group = groups.get(key) || { name: wanted, members: [] }
      group.members.push({
        entry,
        released: Number.isFinite(released) ? released : 0,
        dated: Number.isFinite(released),
        name: entry.item.Name || "",
      })
      groups.set(key, group)
    }

    // An id is taken by a virtual collection only if no library item already answers to it, and
    // only once: the salt in the second hash is what a rebuild would use again if the same
    // collision ever happened, so the ids stay deterministic as well as unique.
    const used = new Set<string>([COLLECTIONS_LIBRARY_ID, ...library.keys()])
    const collections: VirtualCollection[] = []
    for (const [collectionId, group] of groups) {
      // A collection with one film in it is not a franchise to browse: it is a film that happens to
      // belong to a series the library does not hold. Jellyfin draws those; this does not.
      if (group.members.length < 2) continue
      group.members.sort(
        (a, b) =>
          (a.dated !== b.dated ? (a.dated ? -1 : 1) : 0) ||
          a.released - b.released ||
          a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
          a.entry.item.Id.localeCompare(b.entry.item.Id),
      )
      let id = hash(`${ID_SEEDS.collection}${collectionId}`)
      for (let salt = 1; used.has(id); salt += 1) id = hash(`${ID_SEEDS.collection}${collectionId}#${salt}`)
      used.add(id)

      // The collection's own record, when the server has fetched one. An absent file, an unreadable
      // one and an answer with no prose are the same thing here: no synopsis, rather than a file's.
      const custom = collectionId.startsWith("custom:")
      const record = custom ? null : await readJson<{ value?: StoredCollection }>(path.join(metaDir, `collection-${collectionId}.json`))
      const overview = (record?.value?.overview || "").trim()

      const members = group.members
      const dated = members.filter((member) => member.dated)
      const first = (dated[0] || members[0]).entry.item
      const created = members.reduce((newest, member) => Math.max(newest, Date.parse(member.entry.item.DateCreated || "") || 0), 0)
      const art = members.find((member) => options.illustrated(member.entry).poster)?.entry || null
      const artEntry = art || members.find((member) => options.illustrated(member.entry).backdrop)?.entry || null
      const item: MediaItem = {
        Id: id,
        Name: group.name,
        Type: "BoxSet",
        IsFolder: true,
        ChildCount: members.length,
        RecursiveItemCount: members.length,
        ProductionYear: first.ProductionYear || (dated.length > 0 ? new Date(dated[0].released).getUTCFullYear() : undefined),
        PremiereDate: first.PremiereDate || (dated.length > 0 ? new Date(dated[0].released).toISOString() : undefined),
        // The day the newest film in it was added: what "Recently added" orders a shelf by.
        DateCreated: created > 0 ? new Date(created).toISOString() : undefined,
        // The collection's own art is a member's, borrowed: no provider image is downloaded, and
        // the client asks this server for the collection exactly as it asks for a film.
        ImageTags: { ...(art ? { Primary: "collection" } : {}), ...(options.hasLogo?.(collectionId) ? { Logo: "fanart" } : {}) },
        BackdropImageTags: artEntry && options.illustrated(artEntry).backdrop ? ["collection"] : [],
        // The collection's own prose, and only that: a provider that wrote none leaves the page
        // to its artwork, name, count and years rather than to a borrowed synopsis.
        Overview: overview || undefined,
        Genres: [],
        GenreItems: [],
        People: [],
        Studios: [],
      }
      collections.push({
        id,
        name: group.name,
        tmdbId: custom ? "" : collectionId,
        overview,
        members: members.map((member) => member.entry),
        art: artEntry,
        entry: { item, ancestors: [COLLECTIONS_LIBRARY_ID], art: {}, subtitles: [], streams: [], durationTicks: 0, size: 0 },
      })
    }
    collections.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id))

    const byId = new Map<string, VirtualCollection>()
    const byMember = new Map<string, string[]>()
    const entries = new Map<string, LibraryEntry>()
    for (const collection of collections) {
      byId.set(collection.id, collection)
      entries.set(collection.id, collection.entry)
      for (const member of collection.members) {
        const held = byMember.get(member.item.Id)
        if (!held) byMember.set(member.item.Id, [collection.id])
        else held.push(collection.id)
      }
    }
    const folder: LibraryEntry | null =
      collections.length > 0
        ? {
            item: {
              Id: COLLECTIONS_LIBRARY_ID,
              Name: "Collections",
              Type: "CollectionFolder",
              CollectionType: "boxsets",
              IsFolder: true,
              ChildCount: collections.length,
              RecursiveItemCount: collections.length,
              ImageTags: {},
              BackdropImageTags: [],
              Genres: [],
              GenreItems: [],
              People: [],
              Studios: [],
            },
            ancestors: [],
            art: {},
            subtitles: [],
            streams: [],
            durationTicks: 0,
            size: 0,
          }
        : null
    if (folder) entries.set(folder.item.Id, folder)
    return { library: folder, collections, byId, byMember, entries }
  }

  async function current(): Promise<CollectionIndex> {
    const seen = await matchStamp()
    if (index && seen === stamp) return index
    if (!building) {
      // The stamp is taken before the build: a match written while it runs lands on the next one,
      // so what is handed out is always a reading of answers that were all there when it began.
      const from = seen
      building = build()
        .then((built) => {
          index = built
          stamp = from
          return built
        })
        .finally(() => {
          building = null
        })
    }
    return building
  }

  return {
    index: current,
    /** Forget the collections: the next question builds them from what is on disk then. */
    invalidate: () => {
      index = null
      stamp = ""
    },
    /** The films placed by hand, film id to collection name. */
    overrides: async () => {
      overrides = (await readJson<Record<string, string>>(overridesFile)) || {}
      return { ...overrides }
    },
    /** Place a film in a collection by name, or take the placement away with null. */
    setOverride: async (filmId: string, name: string | null) => {
      const next = (await readJson<Record<string, string>>(overridesFile)) || {}
      const clean = (name || "").trim().slice(0, 120)
      if (clean) next[filmId] = clean
      else delete next[filmId]
      await fs.mkdir(metaDir, { recursive: true })
      await fs.writeFile(overridesFile, JSON.stringify(next, null, 2))
      overrides = next
      index = null
      stamp = ""
    },
    /** What the library holds right now, without asking for a build. */
    peek: () => index || emptyIndex(),
  }
}

export type Collections = ReturnType<typeof createCollections>
