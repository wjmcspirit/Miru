# Metadata (TMDb)

Miru's library is built from file and folder names, so it knows a title's name, year and runtime and
nothing else. The Details pages fill the rest — synopsis, cast and characters, crew, studios,
countries, language, certification, rating and (for shows) season counts — from
[The Movie Database](https://www.themoviedb.org/), when the server has a key.

Miru works fully without a key. The Details pages then show only what the library knows, and one
quiet line says why the extra panels are absent. Nothing is invented, and no placeholder cast or
rating is ever drawn.

## Setting a key

The key is read on the server and never reaches a browser. Either:

- **Dashboard** — open the dashboard (`http://127.0.0.1:8097/admin` on the machine running the server), find
  the *Metadata* card, paste the key and press *Save key*. It is written to `%APPDATA%\Miru\config.json` and
  used by the next lookup, with no restart. The box is masked and the saved key is never sent back to the
  page; type a new one to replace it, or press *Remove saved key* to clear it.
- **Environment** — set `MIRU_TMDB_KEY` (or `TMDB_API_KEY`) before starting the server. Use this for
  a development checkout:
  ```bash
  MIRU_TMDB_KEY=your-key npm run server
  ```
  An environment key takes precedence over one saved in the dashboard.
- **Settings file** — add `"tmdbApiKey": "your-key"` to `%APPDATA%\Miru\config.json` (on Linux/macOS,
  `~/.miru` or the folder named by `MIRU_HOME`). The Dashboard's own settings always preserve this field
  when it saves, so a rename or folder change does not wipe it.

A free key is available from your TMDb account under *Settings → API*. Do not commit a key, and do
not put one in the web app: the browser only ever asks this server for the answer.

## What it does

- **Matching.** A title Sonarr or Radarr already identified is matched from the provider id in its
  `movie.nfo` / `tvshow.nfo` or its folder name (`{tmdb-…}`, `{tvdb-…}`): a TMDb id is used as given,
  and a TVDb or IMDb id is resolved through TMDb. Without an id, the title is searched; a normalized
  title that matches exactly (punctuation and colons do not count) with a release year within one
  year is accepted automatically, as is an exact name with the matching year. A remake and its
  original are told apart by the year. A title the matcher is not confident about is left unmatched
  rather than guessed. A new automatic match also downloads the title's missing poster, backdrop
  and wordmark in the background; the *Fill missing artwork* job remains the bulk pass for a whole
  library and for season posters.
- **Correction.** The line under the details says which title was matched and offers *Wrong title?*,
  which searches TMDb and lets you choose. Your choice is stored as yours and is never replaced by
  an automatic match, including after a rescan. *Use none* forgets the match.
- **Never overwriting.** Retrieved details only fill gaps. A synopsis, cast, studio or rating the
  library already has — from a sidecar file, or from you — is kept. Local, retrieved and
  user-corrected values therefore stay distinguishable.
- **Caching.** Answers are cached on disk under `%APPDATA%\Miru\data\meta` for 30 days, and searches
  for a week. A film's page, season by season, asks TMDb once.
- **Pacing.** Lookups go through a small queue — at most two at a time, never back to back — so a
  library of thousands of titles cannot flood the provider or trip its rate limit. A failed lookup
  is remembered for ten minutes instead of being retried on every page view.
- **Failure.** No key, no network, a 401 from a bad key or a rate limit all end the same way: the
  page renders what the library has, the panel is absent, and the line offers *Find a match*. The
  search box distinguishes "the key was refused" from "no such title".
- **No writes to the library.** Matches live in `data/meta/matches.json`. The scan, the item records
  and the watch history are untouched, so no migration is involved.

## Images

Posters, backdrops and portraits are requested from TMDb's image CDN only when the details are
shown, and are cached by the browser and the image CDN. The library's own artwork still comes first:
a poster on disk is never replaced by a remote one.

## Managing the whole library

Settings → *Metadata* opens `/manage`, the manager for every title at once.

- **Overview and filters.** The counters across the top (titles, matched, unmatched, missing posters,
  missing backdrops, missing details) are buttons as well as numbers: pressing one filters the list.
  The filter row repeats them, adds *Movies*, *TV shows*, *Your matches* and *Edited*, and shows the
  count for each. A title matches *Missing posters* only when neither the folder nor a chosen poster
  provides one; the scanner's stand-in thumbnail does not count.
- **Rows.** Each row carries the poster, the name, the year, how it was matched (*Automatic*,
  *Your match*, *Edited*) and only the actions that apply: *Identify* or *Change match*, *Artwork*,
  *Edit*, *Refresh* (matched titles only), *Clear match*, *Open*. Grid view draws those actions as
  one row of icon buttons with tooltips; List view keeps the labeled buttons for bulk scanning.
- **Artwork.** *Artwork* lists the provider's posters and backdrops with previews, marks the one in
  use, and offers *Restore library poster/backdrop*. A choice is downloaded once into
  `data/meta/art` and served through the ordinary image endpoint, so a scan, a refresh or a restart
  changes nothing and no second download happens. A chosen image is never replaced automatically.
- **Editing.** Every field shows the provider or library value as its placeholder; a value you type
  is stored in `data/meta/edits.json`, tagged *Yours*, and can be reset on its own or all at once
  (which asks first). Editing never renames, moves or rewrites a media file.
- **Bulk work.** *Refresh library*, *Identify unmatched* and *Fill missing posters* run as one
  server-side job that walks the chosen titles a few at a time through the same queue and cache the
  details pages use. A title a job identifies has its missing poster, backdrop and wordmark
  downloaded with the match. *Fill missing artwork* is the wider pass that also fills titles matched
  before this behavior existed, and the season posters under a show. The bar shows progress and the
  current title, and *Pause* and *Stop* take effect at the next title. A job survives a restart as
  *interrupted*; start a new one instead.
- **What is never touched.** Matches, edits and artwork live in `data/meta/*.json` beside the
  library. Favorites, playback history, watched state and the media files themselves are not read
  or written by any of this.

## Wikidata shadow provider (Phase 2)

A second, keyless provider is available for backend evaluation. It reads Wikidata's CC0 structured
claims and never replaces TMDb: details pages, search results, matching, artwork, the manager and
playback all continue to use the TMDb provider exactly as before.

- **Evaluation route.** `GET /miru/meta/shadow/wikidata/{itemId}` returns the item's already-stored
  TMDb match and cached details (never a new TMDb lookup), the Wikidata result, candidate matches
  when the title is ambiguous, and a field-by-field comparison. It is authenticated but is not
  called by the web app.
- **What it reads.** Title and original title, aliases, release date/year, runtime, genres,
  countries, original language, production companies, cast and character names, directors,
  writers, producers, MPA certification, sourced review scores, and external IDs (Wikidata, IMDb,
  TMDb movie/TV). Missing values stay missing.
- **What it does not claim.** No synopsis, tagline, vote counts, cast portraits, posters,
  backdrops, episode lists or artwork galleries. A Wikidata `P18` image is never treated as a
  poster, even when it is the only image on the item. Character names and cast are explicitly
  partial.
- **Matching.** Title, original title, year and movie-versus-TV type are scored together. External
  identifiers are used when an item carries them. A tie is left unmatched and the candidates are
  returned instead of guessing a remake. Automatic shadow matches are not persisted; only an
  explicit shadow correction would be.
- **Isolation.** Cache and shadow state live under `wikidata/` in the server's data folder. The
  existing `meta/matches.json`, `meta/edits.json`, `meta/artwork.json`, chosen artwork and media
  files are never written by this provider.
- **Pacing.** Requests are made one at a time, six seconds apart, matching Wikimedia's
  unidentified-client budget. A deployment with a contact URL or email can set
  `MIRU_WIKIDATA_USER_AGENT`; relinquishing the default does not raise the request rate.
- **Licence.** Wikidata structured data is CC0 1.0. The provider carries that attribution in its
  provider metadata.

## Wikipedia shadow provider (Phase 3)

A third, keyless provider reads English Wikipedia for the one thing Wikidata cannot supply: prose —
a film's synopsis and plot, a show's description and premise. It is backend-only and shadow-only.
TMDb still draws every page, Wikidata is still the supplemental provider, and Wikipedia never
replaces, overwrites or interferes with either.

- **Evaluation route.** `GET /miru/meta/shadow/wikipedia/{itemId}` returns the item's already-stored
  TMDb match and cached synopsis (never a new TMDb lookup), the Wikipedia reading, the article it
  came from with its attribution, candidates when the title is ambiguous, and whether the article's
  year agrees with the library's. It is authenticated but is not called by the web app.
- **What it reads.** The lead of the article as a synopsis (bounded to its first paragraphs) and one
  plot-ish section as a plot, kept separate so a summary and a plot are never the same field. The
  plot text comes from a section named *Plot*, *Plot summary*, *Plot synopsis*, *Story*, *Synopsis*,
  *Premise*, *Summary* or *Series overview*, including the per-season subsections underneath it. A
  section named *Production*, *Reception*, *Cast*, *See also* or *References* is never taken, however
  long it is. Citation markers, reference tags and wikitext emphasis are removed; nothing is
  reworded.
- **What it does not claim.** No posters, backdrops, cast portraits, artwork galleries, structured
  cast or crew, ratings, vote counts, seasons, episodes, episode runtime, episode artwork or similar
  titles. No image is ever taken from an article page: Wikipedia image licensing is per-file and
  frequently non-free, so artwork stays outside this provider entirely.
- **Identification.** A Wikidata QID, when the item carries one, is turned into its English
  Wikipedia article through the item's sitelinks, and that article is used even if its prose is
  inconclusive. Without a QID, the title is searched and every result must say in its own opening
  sentence — or in a parenthetical disambiguator such as *(1999 film)* or *(American TV series)* —
  that it is a film or a series. A franchise, a character, a biography or a studio page is never a
  candidate, and a "may refer to" page is never a match. A title and year that agree is actable; a
  remake is told from its original by the year; a tie returns candidates instead of a pick.
- **Attribution.** Every reading carries the source, the article title, the article URL, the licence
  (`CC BY-SA 4.0`), the licence URL, the attribution notice, the ShareAlike flag and the revision id
  with its permanent link. Wikipedia text is **not** public domain, and CC BY-SA content may not be
  reused without attribution to the article and its contributors. The provider's own attribution
  record carries the same notice.
- **Isolation.** Cache and shadow state live under `wikipedia/` in the server's data folder. The
  existing `meta/matches.json`, `meta/edits.json`, `meta/artwork.json`, chosen artwork, media files
  and watch history are never written by this provider, and automatic Wikipedia matches are not
  persisted at all — only an explicit correction would be.
- **Pacing.** Requests are made one at a time, a second apart, with a 15-second timeout, a bounded
  retry that honours `Retry-After`, and a ten-minute failure cache so a broken lookup is not retried
  on every view. A deployment with a contact URL or email can set `MIRU_WIKIPEDIA_USER_AGENT`.
- **Licence of the code, not the text.** The provider reads the public MediaWiki Action API. The text
  it returns remains Wikipedia's, under the licence recorded beside it.

## TVmaze shadow provider (Phase 4)

A fourth, keyless provider answers questions about television: series details, cast with character
names, crew by role, seasons, and every episode with its air date, runtime and summary. It is
backend-only and shadow-only. TVmaze never replaces TMDb, and it is never used to identify a film.

- **Evaluation route.** `GET /miru/meta/shadow/tvmaze/{itemId}` returns the item's already-stored
  TMDb match and cached details (never a new TMDb lookup), the TVmaze series, cast, crew, seasons and
  episode totals, candidates when the title is ambiguous, and a comparison of the series fields, the
  cast and the episodes. It is authenticated but is not called by the web app.
- **What it reads.** Name, TVmaze page, official site, premiere and end dates, status, runtime,
  genres, language, network and country, rating with its source, and the external identifiers it
  carries (TVmaze, IMDb, TheTVDB, TVRage). Cast keeps TVmaze's billing order, with character names
  and the provider's own person and character identifiers. Crew is split into directors, writers and
  producers, and other categories keep their own role name rather than being merged into those.
- **Seasons and episodes.** One `/episodes` request returns the whole run, so a series costs five
  requests in total — show, cast, crew, seasons, episodes — and never one per episode. Season and
  episode numbers, their order and their counts are TVmaze's own and are stored exactly as it states
  them. Specials are kept, not dropped: an episode with no number is keyed beside the numbered ones
  (`0:special-1`), an episode that repeats a number gets its own key rather than overwriting the
  first, and nothing is renumbered by position. MIRU never maps TVmaze numbering onto TMDb's.
- **Artwork is not adopted.** TVmaze returns image URLs (`sourceImages` on a reading, `image` on an
  episode). They are reported for evaluation and nothing else: no poster, backdrop or episode image
  is downloaded, cached, displayed or chosen, `images()` always returns empty and
  `originalArtworkUrl()` always returns an empty string. Supplying a URL is not a licence, the rights
  to those images are not established by this API, and nothing here is claimed to be CC0 or public
  domain. If artwork is ever adopted from TVmaze it needs a separate decision about rights.
- **Matching.** A verified external identifier wins: a TVmaze id, or an IMDb id resolved through
  TVmaze's own lookup. Otherwise the title is searched and a show must agree on both title and
  premiere year, with a tie refused and the candidates returned instead. An exact title whose
  premiere is one year away is accepted, because TVmaze dates a show from its first broadcast — its
  Battlestar Galactica is filed under the 2003 miniseries. A film is never looked up, never searched
  and never matched; no request is made for one.
- **No TVmaze equivalent for a TMDb id.** TVmaze's API looks shows up by IMDb, TheTVDB and TVRage,
  not by TMDb, so a TMDb TV id cannot be verified against it. The comparison reports TVmaze's IMDb,
  TheTVDB and TVRage identifiers beside TMDb's so the two can be cross-checked by hand.
- **Isolation.** Cache and shadow state live under `tvmaze/` in the server's data folder. The
  existing `meta/matches.json`, `meta/edits.json`, `meta/artwork.json`, chosen artwork, media files
  and watch history are never written by this provider, and automatic TVmaze matches are not
  persisted at all — only an explicit correction would be.
- **Pacing.** One request at a time, just over half a second apart, inside TVmaze's published limit
  of roughly twenty calls in ten seconds. A 15-second timeout, a bounded retry that honours
  `Retry-After`, and a ten-minute failure cache keep a broken lookup from becoming a request loop. A
  deployment with a contact URL or email can set `MIRU_TVMAZE_USER_AGENT`.
- **Cast coverage is not completeness.** TVmaze lists a show's billed cast, not its guest cast, so a
  long-running anthology can legitimately return one credit. Coverage is reported as a count rather
  than claimed as complete.
