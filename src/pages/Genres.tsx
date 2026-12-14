import { useEffect, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { Loading, Problem } from "../components/Status"
import * as api from "../lib/api"
import { backdropSrc } from "../lib/images"
import { openAtTop } from "../lib/remote"
import type { Item } from "../lib/types"
import { useSession } from "../session"

/** The kind of title a library's genres are counted over. */
function typesFor(collectionType?: string) {
  if (collectionType === "tvshows") return "Series"
  if (collectionType === "boxsets") return "BoxSet"
  return "Movie"
}

/**
 * A library's genres as big picture tiles, the way a TV app shows them: one tile for each genre,
 * drawn on a backdrop of a random title in it. Choosing a tile opens the library already narrowed
 * to that genre, so there is no menu to walk.
 */
export function GenresPage() {
  const { id = "" } = useParams()
  const { userId, libraries } = useSession()
  const library = libraries.find((entry) => entry.Id === id)
  const [genres, setGenres] = useState<Item[] | null>(null)
  const [pictures, setPictures] = useState<Record<string, string>>({})
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    openAtTop()
  }, [id])

  useEffect(() => {
    let cancel = false
    setGenres(null)
    setPictures({})
    setFailed(false)
    api
      .genres(userId, id)
      .then((result) => {
        if (cancel) return
        const list = result.Items || []
        setGenres(list)
        const types = typesFor(library?.CollectionType)
        for (const genre of list) {
          api
            .genreSample(userId, id, genre.Id, types)
            .then((sample) => {
              const first = sample.Items?.[0]
              const url = first ? backdropSrc(first, 960) : null
              if (!cancel && url) setPictures((current) => ({ ...current, [genre.Id]: url }))
            })
            .catch(() => undefined)
        }
      })
      .catch(() => {
        if (!cancel) setFailed(true)
      })
    return () => {
      cancel = true
    }
  }, [id, userId, library?.CollectionType])

  if (failed) return <Problem message="Could not load the genres." />
  if (!genres) return <Loading />

  return (
    <section className="genres-page">
      <header className="page-head library-head">
        <div>
          <p className="eyebrow">{library?.Name || "Library"}</p>
          <h1>Genres</h1>
          <p className="count-line">{genres.length} genres</p>
        </div>
        <div className="library-icons">
          <Link className="tool-btn" to={`/library/${id}`}>
            <span className="tool-caption">All titles</span>
          </Link>
        </div>
      </header>
      <div className="genre-grid">
        {genres.map((genre) => {
          const picture = pictures[genre.Id]
          const href = `/library/${id}?genre=${encodeURIComponent(genre.Id)}&genreName=${encodeURIComponent(genre.Name || "")}`
          return (
            <Link key={genre.Id} to={href} className="genre-tile">
              {picture && <span className="genre-tile-art" style={{ backgroundImage: `url("${picture}")` }} aria-hidden="true" />}
              <span className="genre-tile-name">{genre.Name}</span>
            </Link>
          )
        })}
      </div>
    </section>
  )
}
