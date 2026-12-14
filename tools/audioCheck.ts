import assert from "node:assert/strict"
import { preferredAudioIndex, type MediaStreamInfo } from "../server/mediaLibrary"

const a = (Index: number, Language: string, extra: Partial<MediaStreamInfo> = {}): MediaStreamInfo => ({ Index, Type: "Audio", Language, ...extra })
// First track dubbed, English second: English wins even when the dub is the file's default.
assert.equal(preferredAudioIndex([a(1, "spa", { IsDefault: true }), a(2, "eng")]), 2)
// Commentary is never chosen over the real English track.
assert.equal(preferredAudioIndex([a(1, "eng", { Title: "Director's Commentary" }), a(2, "eng")]), 2)
// No English at all: the file's default track.
assert.equal(preferredAudioIndex([a(1, "fre"), a(2, "ger", { IsDefault: true })]), 2)
// A different preferred language.
assert.equal(preferredAudioIndex([a(1, "eng"), a(2, "spa")], "es"), 2)
assert.equal(preferredAudioIndex([]), undefined)
console.log("Audio language checks passed")
