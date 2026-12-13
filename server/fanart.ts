import { promises as fs } from "node:fs"
import path from "node:path"

/**
 * Collection logos from fanart.tv.
 *
 * TMDb has posters and backdrops for a collection but no wordmark. fanart.tv keeps one under the
 * collection's own TMDb id, in the same `movies` listing a film uses, which is what Jellyfin's
 * fanart plugin reads for a box set. A logo is looked up once with the viewer's own fanart.tv key
 * and kept in the cache folder; a collection fanart.tv has no logo for is remembered for a week so
 * it is not asked about on every page. Nothing here runs without a key.
 */
interface Options {
  cacheDir: string
  apiKey: () => string
  log?: (message: string) => void
  fetcher?: typeof fetch
}

interface Logo {
  url?: string
  lang?: string
  likes?: string
}

interface Answer {
  hdmovielogo?: Logo[]
  movielogo?: Logo[]
}

const MISS_MS = 7 * 24 * 60 * 60 * 1000

export function createFanartLogos(options: Options) {
  const dir = path.join(options.cacheDir, "fanart")
  const fetcher = options.fetcher ?? fetch
  const working = new Set<string>()

  const logoPath = (collectionId: string) => path.join(dir, `collection-${collectionId.replace(/\D/g, "")}.png`)
  const missPath = (collectionId: string) => path.join(dir, `collection-${collectionId.replace(/\D/g, "")}.none`)

  async function exists(file: string) {
    try {
      await fs.access(file)
      return true
    } catch {
      return false
    }
  }

  /** The cached logo for a TMDb collection id, or null. Never asks the network. */
  async function cached(collectionId: string): Promise<string | null> {
    const file = logoPath(collectionId)
    return (await exists(file)) ? file : null
  }

  /** The best logo in an answer: the high-definition one first, then English, then the most liked. */
  function best(answer: Answer): string | null {
    const pool = [...(answer.hdmovielogo || []).map((logo) => ({ logo, hd: 1 })), ...(answer.movielogo || []).map((logo) => ({ logo, hd: 0 }))]
      .filter((entry) => entry.logo.url)
      .sort((a, b) => {
        const english = (x: { logo: Logo }) => (x.logo.lang === "en" ? 1 : x.logo.lang === "" || !x.logo.lang ? 0.5 : 0)
        return b.hd - a.hd || english(b) - english(a) || (Number(b.logo.likes) || 0) - (Number(a.logo.likes) || 0)
      })
    return pool[0]?.logo.url || null
  }

  /** Fetch and keep a collection's logo. Resolves true when a new file was written. */
  async function fetchLogo(collectionId: string): Promise<boolean> {
    const key = options.apiKey().trim()
    const id = collectionId.replace(/\D/g, "")
    if (!key || !id || working.has(id)) return false
    if (await cached(id)) return false
    try {
      const missed = await fs.stat(missPath(id))
      if (Date.now() - missed.mtimeMs < MISS_MS) return false
    } catch {
      // Never asked, or the note is gone: ask.
    }
    working.add(id)
    try {
      const response = await fetcher(`https://webservice.fanart.tv/v3/movies/${id}?api_key=${encodeURIComponent(key)}`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(15000),
      })
      await fs.mkdir(dir, { recursive: true })
      if (response.status === 404) {
        await fs.writeFile(missPath(id), "")
        return false
      }
      if (!response.ok) {
        options.log?.(`fanart.tv answered ${response.status} for collection ${id}`)
        return false
      }
      const url = best((await response.json()) as Answer)
      if (!url || !/^https:\/\/[^/]*fanart\.tv\//i.test(url)) {
        await fs.writeFile(missPath(id), "")
        return false
      }
      const image = await fetcher(url, { signal: AbortSignal.timeout(30000) })
      if (!image.ok) return false
      const bytes = Buffer.from(await image.arrayBuffer())
      if (bytes.length < 100) return false
      const file = logoPath(id)
      await fs.writeFile(`${file}.part`, bytes)
      await fs.rename(`${file}.part`, file)
      return true
    } catch (error) {
      options.log?.(`fanart.tv lookup failed for collection ${id}: ${error instanceof Error ? error.message : String(error)}`)
      return false
    } finally {
      working.delete(id)
    }
  }

  return { cached, fetchLogo, configured: () => Boolean(options.apiKey().trim()) }
}
