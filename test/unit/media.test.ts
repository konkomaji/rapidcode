import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { checkFlags, MediaUsageError, safeName, saveOutput, sniff, splitFlags } from "../../src/modalities/media.js"

const bytes = (...parts: (string | number[])[]) => Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p))))

test("sniff: magic bytes decide the type and extension", () => {
  const cases: [Buffer, string | undefined, string | undefined][] = [
    [bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a]), "png", "image"],
    [bytes([0xff, 0xd8, 0xff, 0xe0]), "jpg", "image"],
    [bytes("RIFF", [1, 2, 3, 4], "WEBPVP8 "), "webp", "image"],
    [bytes("GIF89a"), "gif", "image"],
    [bytes("RIFF", [1, 2, 3, 4], "WAVEfmt "), "wav", "audio"],
    [bytes("ID3", [4, 0, 0]), "mp3", "audio"],
    [bytes([0xff, 0xfb, 0x90, 0x64]), "mp3", "audio"],
    [bytes([0xff, 0xf1, 0x50, 0x80]), "aac", "audio"],
    [bytes("OggS", [0, 2]), "ogg", "audio"],
    [bytes("fLaC"), "flac", "audio"],
    [bytes([0, 0, 0, 0x20], "ftypM4A "), "m4a", "audio"],
    [bytes([0, 0, 0, 0x18], "ftypisom"), "mp4", "video"],
    [bytes([0, 0, 0, 0x14], "ftypqt  "), "mov", "video"],
    [bytes([0x1a, 0x45, 0xdf, 0xa3]), "webm", "video"],
    [bytes("<html>"), undefined, undefined],
    [bytes("RIFF"), undefined, undefined],
    [Buffer.alloc(0), undefined, undefined],
  ]
  for (const [b, ext, type] of cases) {
    const s = sniff(b)
    assert.equal(s?.ext, ext, b.toString("latin1"))
    assert.equal(s?.type, type)
  }
})

test("safeName: no separators, control or reserved characters or names", () => {
  assert.equal(safeName("image-2026-12-04T10-00-00-000Z"), "image-2026-12-04T10-00-00-000Z")
  assert.equal(safeName("../../etc/passwd"), "etc-passwd")
  assert.equal(safeName('a<b>c:d"e|f?g*h\\i/j'), "a-b-c-d-e-f-g-h-i-j")
  assert.equal(safeName("bell\x07\x1b[2Jname"), "bell-[2Jname")
  assert.equal(safeName("CON"), "file-CON")
  assert.equal(safeName("nul.txt"), "file-nul.txt")
  assert.equal(safeName("..."), "file")
  assert.equal(safeName(""), "file")
  assert.equal(safeName("trailing. "), "trailing")
  assert.ok(safeName("x".repeat(300)).length <= 80)
})

test("saveOutput: under rapidcode-output, extension from content, never overwrites", () => {
  const cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rc-media-")))
  try {
    const png = bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a])
    const now = new Date("2026-12-04T10:00:00.000Z")
    const a = saveOutput("image", png, { cwd, now })
    const b = saveOutput("image", png, { cwd, now })
    assert.equal(a, path.join(cwd, "rapidcode-output", "image-2026-12-04T10-00-00-000Z.png"))
    assert.equal(b, path.join(cwd, "rapidcode-output", "image-2026-12-04T10-00-00-000Z-1.png"))
    assert.equal(path.dirname(saveOutput("../../evil", png, { cwd, now })), path.join(cwd, "rapidcode-output"))
    assert.match(saveOutput("speech", Buffer.from("??"), { cwd, now, ext: "wav" }), /speech-.*\.wav$/)
    assert.match(saveOutput("blob", Buffer.from("??"), { cwd, now }), /\.bin$/)
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true })
  }
})

test("splitFlags: only leading flags, quoted values, -- ends flags", () => {
  assert.deepEqual(splitFlags("a cat --size 1024"), { flags: {}, rest: "a cat --size 1024" })
  assert.deepEqual(splitFlags("--model flux --n=2 a red kite"), { flags: { model: "flux", n: "2" }, rest: "a red kite" })
  assert.deepEqual(splitFlags('--edit "my photo.png" make it night'), { flags: { edit: "my photo.png" }, rest: "make it night" })
  assert.deepEqual(splitFlags("--lang hi-IN -- --not a flag"), { flags: { lang: "hi-IN" }, rest: "--not a flag" })
  assert.deepEqual(splitFlags("  --resume vid_1  "), { flags: { resume: "vid_1" }, rest: "" })
  assert.throws(() => splitFlags("--model"), MediaUsageError)
  assert.doesNotThrow(() => checkFlags("image", { model: "m", edit: "f", n: "2" }))
  assert.throws(() => checkFlags("image", { voice: "x" }), /unknown option --voice for \/image/)
  assert.throws(() => checkFlags("tts", { voice: "" }), /--voice needs a value/)
})
