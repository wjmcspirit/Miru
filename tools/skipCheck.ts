/**
 * A focused check of the segment answer the server gives the app: how chapter names are read, how
 * a range set by hand is applied, and what a rescan keeps.
 *
 * Everything here is a pure decision over data, plus one round trip through the store's file in a
 * temporary folder. Nothing touches the library, and no media is read.
 *
 * Run it with `npm run skipcheck`. Like the other harnesses here it is a check rather than a
 * suite: delete it when the project grows a real test runner.
 */
import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  chapterSegments,
  chapterType,
  cleanSkip,
  manualSegments,
  segmentsFor,
  SkipStore,
  skipSummary,
  TICKS,
  type ChapterMark,
  type SkipRange,
} from "../server/segments"

let failures = 0

function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail ? ` - ${detail}` : ""}`)
}

function same(name: string, actual: unknown, expected: unknown) {
  const got = JSON.stringify(actual)
  const wanted = JSON.stringify(expected)
  check(name, got === wanted, `got ${got}, wanted ${wanted}`)
}

const chapter = (title: string, start: number, end: number): ChapterMark => ({
  title,
  startTicks: start * TICKS,
  endTicks: end * TICKS,
})

const types = (segments: { Type: string }[]) => segments.map((segment) => segment.Type)

// What a chapter name has to say to be understood, and what it must not.
same("chapter 'Intro'", chapterType("Intro"), "Intro")
same("chapter 'Opening Credits'", chapterType("Opening Credits"), "Intro")
same("chapter 'Opening'", chapterType("Opening"), "Intro")
same("chapter 'OP1'", chapterType("OP1"), "Intro")
same("chapter 'End Credits'", chapterType("End Credits"), "Outro")
same("chapter 'Credits'", chapterType("Credits"), "Outro")
same("chapter 'ED'", chapterType("ED"), "Outro")
same("chapter 'Recap'", chapterType("Recap"), "Recap")
same("chapter 'Previously on'", chapterType("Previously on"), "Recap")
same("chapter 'Preview'", chapterType("Preview"), "Preview")
same("chapter 'Chapter 03'", chapterType("Chapter 03"), null)
same("chapter 'Main Feature'", chapterType("Main Feature"), null)
same("chapter 'Ending'", chapterType("Ending"), "Outro")

// A file that names its own segments.
const named = chapterSegments(
  "item",
  [chapter("Intro", 15, 95), chapter("Chapter 1", 95, 900), chapter("End Credits", 2500, 2580)],
  2580 * TICKS,
)
same("named chapters become segments", types(named), ["Intro", "Outro"])
same("intro ticks", named[0].StartTicks, 15 * TICKS)
same("credits run to the end", named[1].EndTicks, 2580 * TICKS)

same("a chapter too short to be a segment is dropped", types(chapterSegments("i", [chapter("Intro", 10, 11)], 100 * TICKS)), [])
same("a ten-minute 'intro' is not a title sequence", types(chapterSegments("i", [chapter("Intro", 0, 700)], 3600 * TICKS)), [])
same(
  "two chapters naming credits give one segment",
  types(chapterSegments("i", [chapter("Credits", 3000, 3100), chapter("End Credits", 3100, 3200)], 3200 * TICKS)),
  ["Outro"],
)

// A range set by hand.
const manual = manualSegments("item", 2580 * TICKS, { introStart: 10, introEnd: 90, creditsOffset: 90 })
same("manual intro then credits", types(manual), ["Intro", "Outro"])
same("manual credits start back from the end", manual[1].StartTicks, (2580 - 90) * TICKS)
same("manual intro too short is dropped", types(manualSegments("i", 100 * TICKS, { introStart: 10, introEnd: 12 })), [])
same("manual range is clamped to the file", manualSegments("i", 100 * TICKS, { introStart: 10, introEnd: 99999 })[0].EndTicks, 100 * TICKS)

// Both answers together: what was set by hand wins for its own type only.
const both = segmentsFor("item", 2580 * TICKS, [chapter("Intro", 20, 100), chapter("Credits", 2490, 2580)], {
  introStart: 5,
  introEnd: 85,
})
same("manual intro replaces the chapter intro", both.filter((segment) => segment.Type === "Intro").length, 1)
same("manual intro is the one used", both[0].StartTicks, 5 * TICKS)
same("chapter credits still apply", types(both), ["Intro", "Outro"])
same("segments are ordered", segmentsFor("i", 3000 * TICKS, [chapter("Credits", 2800, 3000)], { introStart: 10, introEnd: 80 }).map((segment) => segment.Type), ["Intro", "Outro"])

// Validation, so a half-typed number never becomes a segment.
same("an end before the start is dropped", cleanSkip({ introStart: 90, introEnd: 10 }), {})
same("a zero-length range is dropped", cleanSkip({ introStart: 10, introEnd: 12 }), {})
same("a negative number is dropped", cleanSkip({ creditsOffset: -5 }), {})
same("whole seconds are kept", cleanSkip({ introStart: 5.6, introEnd: 65.4, creditsOffset: 90 }), { introStart: 6, introEnd: 65, creditsOffset: 90 })
same("summary reads like a sentence", skipSummary({ introStart: 15, introEnd: 95, creditsOffset: 90 }), "intro 0:15–1:35 · credits 1:30 from the end")

// The store keeps only what a person typed, and a rescan does not touch it.
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "miru-skip-"))
const file = path.join(dir, "segments.json")
const store = new SkipStore(file)
await store.load()
same("a fresh store has no ranges", store.forSeries("show"), null)

await store.setSeries("show", { introStart: 15, introEnd: 95, creditsOffset: 90 })
same("a saved range is read back", store.forSeries("show"), { introStart: 15, introEnd: 95, creditsOffset: 90 })

const reopened = new SkipStore(file)
await reopened.load()
same("the range survives a restart", reopened.forSeries("show"), { introStart: 15, introEnd: 95, creditsOffset: 90 })
same("another show is untouched", reopened.forSeries("other"), null)

await reopened.setSeries("show", {} as SkipRange)
same("clearing removes the range", reopened.forSeries("show"), null)
const cleared = new SkipStore(file)
await cleared.load()
same("the clear survives a restart", cleared.forSeries("show"), null)
same("the file is still valid JSON", await fs.readFile(file, "utf8").then((text) => JSON.parse(text).version), 1)

await fs.rm(dir, { recursive: true, force: true })

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`)
  process.exit(1)
}
console.log("\nAll segment checks passed.")
