import { useEffect, useRef, useState, type ReactNode } from "react"
import { useSearchParams } from "react-router-dom"
import { CARD_SIZES, CARD_STYLES, FAVORITES_NAV_ID, HOME_NAV_ID, WORTH_NAV_ID, isFixedNavId, isLiveTvLibrary, libraryRowId, mergeHomeRows, mergeNavItems, rowSize, sectionTitle } from "../lib/homeLayout"
import type { HomeCardSize, HomeCardStyle, HomeDensity, HomeRowSetting, HomeStyle, NavItemSetting } from "../lib/types"
import { usePrefs, useSession } from "../session"
import { Choice, MoveControl, Switch, type Option } from "./SettingsControls"

/**
 * Home's own settings, the size and shape every screen draws with, and the top bar - three
 * questions, each on its own tab.
 *
 * The page used to be one long column: a preview of Home, then the global size and shape controls,
 * then Home's rows, then the top bar. That mixed two kinds of setting in one scroll and made each
 * of them harder to find, so the three are separated here. Nothing about what a setting *means*
 * changed: every control reads and writes the same saved preference it always did, from the same
 * `prefs` object `lib/storage` persists, so leaving the page, reloading it or restarting Miru
 * cannot change an answer.
 *
 * The tabs are held in the address (`/settings/customize?tab=appearance`) rather than in component
 * state, so a section survives a reload and a Back press, and switching between them is a
 * re-render of this page rather than a navigation: nothing scrolls, nothing remounts, and no
 * setting is read back from the server while the viewer is looking at it.
 */

const SHAPES: Option<HomeCardStyle>[] = CARD_STYLES.map((style) => ({ value: style.id, label: style.label }))

const LIVE_TV_LAYOUTS: Option<HomeCardStyle>[] = [
  { value: "landscape", label: "Landscape (16:9)" },
  { value: "poster", label: "Portrait (2:3)" },
]

const SIZES: Option<HomeCardSize>[] = CARD_SIZES.map((size) => ({ value: size.id, label: size.label }))

/** The two ways the resume shelf can show the title a viewer is part-way through. */
const CONTINUE_STYLES: Option<HomeCardStyle>[] = [
  { value: "landscape", label: "Landscape (16:9)" },
  { value: "poster", label: "Portrait Poster (2:3)" },
]

const STYLES: Option<HomeStyle>[] = [
  { value: "cinema", label: "Cinema" },
  { value: "compact", label: "Compact" },
]

const DENSITIES: Option<HomeDensity>[] = [
  { value: "comfortable", label: "Comfortable" },
  { value: "compact", label: "Compact" },
]

/**
 * The featured title's beat.
 *
 * Fifteen seconds is the factory beat - the one `HERO_DWELL_MS` states - so a store written before
 * this setting existed reads as it always did. The steps around it are the useful room either side:
 * quick enough to browse a deck, slow enough to read a synopsis.
 */
const BEATS: Option<number>[] = [
  { value: 10, label: "10 s" },
  { value: 15, label: "15 s" },
  { value: 20, label: "20 s" },
  { value: 30, label: "30 s" },
]

type LayoutTab = "home" | "appearance" | "navigation"

const TABS: { id: LayoutTab; label: string; hint: string }[] = [
  {
    id: "home",
    label: "Home Experience",
    hint: "The featured title and the rows under it. Everything on this tab is Home's own.",
  },
  {
    id: "appearance",
    label: "Appearance",
    hint: "The default size and shape for browsing throughout Miru. Home rows can each use their own shape.",
  },
  {
    id: "navigation",
    label: "Navigation",
    hint: "Which destinations the top bar holds, and in what order. Home and Favorites are in the list too, so either can be moved or turned off. A hidden library is still in Search, and still has its own row on Home.",
  },
]

const TAB_IDS = TABS.map((entry) => entry.id)

/** Where the tab bar is, and the section it is showing. */
export function LayoutSettings() {
  const [params, setParams] = useSearchParams()
  const asked = params.get("tab") as LayoutTab | null
  const tab: LayoutTab = asked && TAB_IDS.includes(asked) ? asked : "home"
  const active = TABS.find((entry) => entry.id === tab) || TABS[0]
  const saved = useSavedFlash()
  // Which rows are being sized for themselves is this page's, not a section's: switching tabs must
  // not quietly close a part of the page the viewer had opened.
  const [sizes, setSizes] = useState(false)

  /**
   * A tab is a place in this page, not a new one: the address carries it so a reload reopens the
   * section, and it is replaced rather than pushed, so Back still leaves Settings rather than
   * walking through tabs.
   */
  function open(next: LayoutTab) {
    setParams(next === "home" ? {} : { tab: next }, { replace: true })
  }

  return (
    <div className="layout-settings">
      <div className="settings-tabs" role="tablist" aria-label="Layout sections">
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            id={`layout-tab-${entry.id}`}
            className="settings-tab"
            aria-selected={entry.id === tab}
            aria-controls={`layout-panel-${entry.id}`}
            onClick={() => open(entry.id)}
          >
            {entry.label}
          </button>
        ))}
        {/* The saved state is a word in the tab bar's own line, never a toast or a banner: it holds
            its space whether or not it is showing, so it can never move a control under the remote
            or push a row out of view. */}
        <span className={saved ? "settings-saved on" : "settings-saved"} aria-live="polite">
          {saved ? "Saved" : ""}
        </span>
      </div>
      <div className="settings-panel" id={`layout-panel-${tab}`} role="tabpanel" aria-labelledby={`layout-tab-${tab}`}>
        {/* One description, under the tabs that named the section: the tab bar already says which
            section this is, so the panel does not repeat its own title beneath it. */}
        <header className="settings-section-head">
          <p className="hint">{active.hint}</p>
        </header>
        {tab === "home" && <HomeExperience sizes={sizes} onSizes={setSizes} />}
        {tab === "appearance" && <AppearanceSettings />}
        {tab === "navigation" && <NavigationSettings />}
      </div>
    </div>
  )
}

/**
 * The word the tab bar shows after a change.
 *
 * Every write already goes through `setPrefs`, which stores the whole preference object before the
 * page is drawn again - so by the time this runs the value is saved. This only says so: it watches
 * the saved preferences themselves rather than each control, which is why every setting on every
 * tab reports the same way, and why a change that is refused (a row list held back until the
 * libraries are known) cannot claim to have been saved.
 */
function useSavedFlash() {
  const { prefs } = usePrefs()
  const [saved, setSaved] = useState(false)
  const seen = useRef(prefs)
  useEffect(() => {
    if (seen.current === prefs) return
    seen.current = prefs
    setSaved(true)
    const timer = window.setTimeout(() => setSaved(false), 1500)
    return () => window.clearTimeout(timer)
  }, [prefs])
  return saved
}

/** What Home opens on, and the rows it draws under it. */
function HomeExperience({ sizes, onSizes }: { sizes: boolean; onSizes: (next: boolean) => void }) {
  const { prefs, setPrefs } = usePrefs()
  const { rows, ready, moveRow, patchRow } = useHomeRows()
  const { libraries } = useSession()
  return (
    <section className="settings-section">
      <div className="settings-block">
        <SettingsLine
          title="Featured title"
          hint="Home opens on one large title above the rows, changing every few seconds."
        >
          <Switch label="Featured title" checked={prefs.showHero} onChange={(showHero) => setPrefs({ showHero })} />
        </SettingsLine>
        <SettingsLine title="Hero rotation" hint="How long the featured title holds before the next one turns in.">
          <Choice
            label="Hero rotation"
            value={prefs.heroInterval}
            options={BEATS}
            onChange={(heroInterval) => setPrefs({ heroInterval })}
          />
        </SettingsLine>
        <SettingsLine
          title="Home opening"
          hint="Cinema opens on the featured title. Compact starts at the rows, so one more of them fits."
        >
          <Choice label="Home opening" value={prefs.homeStyle} options={STYLES} onChange={(homeStyle) => setPrefs({ homeStyle })} />
        </SettingsLine>
        <SettingsLine
          title="Continue Watching Card Style"
          hint="Landscape uses the show's or film's wide title card, then its backdrop with the logo. Portrait uses its 2:3 poster. Episode stills are never used."
        >
          <Choice
            label="Continue Watching Card Style"
            value={prefs.continueStyle}
            options={CONTINUE_STYLES}
            onChange={(continueStyle) => setPrefs({ continueStyle })}
          />
        </SettingsLine>
      </div>
      <div className="settings-block">
        <h3>Home rows</h3>
        <p className="hint">
          {ready
            ? "Choose Poster or Landscape for each row independently; Continue watching uses its own style above. Live TV Artwork Layout controls its 16:9 or 2:3 artwork. The arrows reorder rows."
            : "Your home rows appear once the server's libraries load."}
        </p>
        <div className="row-list">
          {rows.map((row, index) => {
            const liveTvRow = libraries.some((library) => isLiveTvLibrary(library) && libraryRowId(library.Id) === row.id)
            return (
              <div className={row.visible ? "row-item" : "row-item off"} key={row.id}>
                <span className="row-item-name">{row.title}</span>
                <div className="row-item-tools">
                  {row.id === "continue" ? null : (
                    <Choice
                      label={liveTvRow ? "Live TV Artwork Layout" : `${row.title} shape`}
                      value={row.style}
                      options={liveTvRow ? LIVE_TV_LAYOUTS : SHAPES}
                      onChange={(style) => patchRow(row.id, { style })}
                    />
                  )}
                  {sizes && (
                    <Choice
                      label={`${row.title} size`}
                      value={rowSize(row, prefs.posterSize)}
                      options={SIZES}
                      onChange={(size) => patchRow(row.id, { size })}
                    />
                  )}
                  <MoveControl label={row.title} index={index} count={rows.length} onMove={(delta) => moveRow(row.id, delta)} />
                  <Switch
                    label={`${row.title} on Home`}
                    checked={row.visible}
                    onChange={(visible) => patchRow(row.id, { visible })}
                  />
                </div>
              </div>
            )
          })}
        </div>
        <div className="actions">
          <button className="btn tiny" type="button" aria-pressed={sizes} onClick={() => onSizes(!sizes)}>
            {sizes ? "Hide sizes" : "Size each row"}
          </button>
          {sizes && (
            <button
              className="btn tiny"
              type="button"
              onClick={() =>
                setPrefs((current) => ({
                  homeRows: mergeHomeRows(
                    current.homeRows,
                    libraries.map((library) => library.Id),
                    libraries.find(isLiveTvLibrary)?.Id,
                  ).map((row) => ({ ...row, size: undefined })),
                }))
              }
            >
              Follow the poster size
            </button>
          )}
        </div>
      </div>
    </section>
  )
}

/** The poster size and default card shape used throughout Miru. */
function AppearanceSettings() {
  const { prefs, setPrefs } = usePrefs()
  const label = CARD_SIZES.find((size) => size.id === prefs.posterSize)?.label || "Medium"
  return (
    <section className="settings-section">
      <div className="settings-block">
        <SettingsLine
          title="Poster size"
          hint="The width of every poster in Miru: Home, libraries, Favorites, Collections, seasons and Search. Small fits more on screen; Large shows more of each picture."
        >
          <Choice label="Poster size" value={prefs.posterSize} options={SIZES} onChange={(posterSize) => setPrefs({ posterSize })} />
        </SettingsLine>
        <SettingsLine
          title="Default card shape"
          hint="Poster or Landscape applies to library grids, Search, Favorites, seasons and related titles. Home rows use the individual choices above."
        >
          <Choice
            label="Default card shape"
            value={prefs.libraryStyle}
            options={SHAPES}
            onChange={(libraryStyle) => setPrefs({ libraryStyle })}
          />
        </SettingsLine>
        <SettingsLine title="Row spacing" hint="Comfortable leaves room between rows; Compact fits more rows on the screen.">
          <Choice label="Row spacing" value={prefs.density} options={DENSITIES} onChange={(density) => setPrefs({ density })} />
        </SettingsLine>
        {/* A thumbnail, not a Preview panel: it says which of the three widths is in force at the
            width in force, in one line, instead of taking a screen's worth of height to say it. */}
        <div className={`size-sample size-${prefs.posterSize}`} aria-hidden="true">
          <span className="size-sample-card">
            <span className="size-sample-mark">M</span>
          </span>
          <span className="hint">{label}: each poster this wide, on every screen.</span>
        </div>
      </div>
    </section>
  )
}

/** The top bar: which destinations it holds - Home, the libraries and Favorites - and in what order. */
function NavigationSettings() {
  const { items, ready, moveItem, patchItem } = useNavItems()
  return (
    <section className="settings-section">
      {!ready && <p className="hint">Your libraries appear once the server's libraries load.</p>}
      <div className="row-list">
        {items.map((item, index) => (
          <div className={item.visible ? "row-item" : "row-item off"} key={item.id}>
            <span className="row-item-name">{item.title}</span>
            <div className="row-item-tools">
              <MoveControl label={item.title} index={index} count={items.length} onMove={(delta) => moveItem(item.id, delta)} />
              <Switch
                label={`${item.title} in the rail`}
                checked={item.visible}
                onChange={(visible) => patchItem(item.id, { visible })}
              />
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

/**
 * Home's rows, as the saved preference rather than as a copy of it.
 *
 * Every write merges the saved list first and then applies one row's change, so a row is only ever
 * where the viewer put it: hiding a row or changing its shape patches that row in place, and only
 * the move controls splice the list. A library this launch has not reported yet keeps the list
 * untouched rather than being dropped from it - writing the rows on screen would silently reset an
 * arranged Home screen.
 */
function useHomeRows() {
  const { libraries } = useSession()
  const { prefs, setPrefs } = usePrefs()
  const ids = libraries.map((library) => library.Id)
  const liveTvLibraryId = libraries.find(isLiveTvLibrary)?.Id
  const rows = mergeHomeRows(prefs.homeRows, ids, liveTvLibraryId).map((row) => ({ ...row, title: sectionTitle(row.id, libraries) }))

  function saveRows(update: (rows: HomeRowSetting[]) => HomeRowSetting[]) {
    setPrefs((current) => {
      const known = new Set(ids.map(libraryRowId))
      const hidden = current.homeRows.some((row) => row.id.startsWith("lib:") && !known.has(row.id))
      if (hidden) return current
      return { homeRows: update(mergeHomeRows(current.homeRows, ids, liveTvLibraryId)) }
    })
  }

  function moveRow(id: string, delta: number) {
    saveRows((list) => {
      const index = list.findIndex((row) => row.id === id)
      const target = index + delta
      if (index < 0 || target < 0 || target >= list.length) return list
      const next = list.slice()
      const [row] = next.splice(index, 1)
      next.splice(target, 0, row)
      return next
    })
  }

  function patchRow(id: string, patch: Partial<HomeRowSetting>) {
    saveRows((list) => list.map((row) => (row.id === id ? { ...row, ...patch } : row)))
  }

  return { rows, ready: libraries.length > 0, moveRow, patchRow }
}

/** The top bar's list, saved the same way and with the same rule about unknown libraries. */
function useNavItems() {
  const { libraries } = useSession()
  const { prefs, setPrefs } = usePrefs()
  /** What the rail calls a destination: the two it always had, or the library's own name. */
  function title(id: string) {
    if (id === HOME_NAV_ID) return "Home"
    if (id === WORTH_NAV_ID) return "Worth watching"
    if (id === FAVORITES_NAV_ID) return "Favorites"
    return libraries.find((library) => library.Id === id)?.Name || "Library"
  }
  const items = mergeNavItems(prefs.navItems, libraries).map((item) => ({ ...item, title: title(item.id) }))

  function saveItems(update: (items: NavItemSetting[]) => NavItemSetting[]) {
    setPrefs((current) => {
      const known = new Set(libraries.map((library) => library.Id))
      const missing = current.navItems.some((item) => !known.has(item.id) && !isFixedNavId(item.id))
      if (missing) return current
      return { navItems: update(mergeNavItems(current.navItems, libraries)) }
    })
  }

  function moveItem(id: string, delta: number) {
    saveItems((list) => {
      const index = list.findIndex((item) => item.id === id)
      const target = index + delta
      if (index < 0 || target < 0 || target >= list.length) return list
      const next = list.slice()
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return next
    })
  }

  function patchItem(id: string, patch: Partial<NavItemSetting>) {
    saveItems((list) => list.map((item) => (item.id === id ? { ...item, ...patch } : item)))
  }

  return { items, ready: libraries.length > 0, moveItem, patchItem }
}

/** A settings line: the copy on one side, the control on the other. */
function SettingsLine({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <div className="settings-row">
      <span className="settings-copy">
        <strong>{title}</strong>
        <span className="hint">{hint}</span>
      </span>
      <div className="settings-control">{children}</div>
    </div>
  )
}
