import { test, before, after, beforeEach } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import { startMock, PNG, WAV, type Mock } from "./mock-rr.js"
import { Client, ApiError } from "../../src/core/api.js"
import type { Entry } from "../../src/core/catalog.js"
import { Session } from "../../src/session/session.js"
import { Repl } from "../../src/tui/repl.js"
import { BilledError, download, genImage, genSpeech, genVideo, MediaUsageError, transcribe, translate, voiceChat, type MediaOpts } from "../../src/modalities/media.js"

let mock: Mock
let cwd: string
before(async () => {
  mock = await startMock()
})
after(async () => {
  await mock.close()
})
beforeEach(() => {
  cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rc-media-")))
  mock.requests.length = 0
  mock.videoPolls.clear()
})

const client = () => new Client("sk-rr-v1-testkey123456", { base: mock.url, retryBaseMs: 1, maxRetries: 0 })
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "")
function opts(flags: Record<string, string | true> = {}, extra: Partial<MediaOpts> = {}) {
  const lines: string[] = []
  const o: MediaOpts = { flags, cwd, open: false, print: (s) => lines.push(strip(s)), pollMs: 1, ...extra }
  return { o, text: () => lines.join("\n") }
}
const out = () => (fs.existsSync(path.join(cwd, "rapidcode-output")) ? fs.readdirSync(path.join(cwd, "rapidcode-output")) : [])
const last = () => mock.requests.at(-1)!

test("image: generate saves PNGs from base64 and from links; a rejected prompt writes nothing", async () => {
  const a = opts({ n: "2" })
  const r = await genImage(client(), "mock/img", "a hornbill", a.o)
  assert.equal(r.files.length, 2)
  assert.equal(r.cost, 0.04)
  assert.deepEqual(last().body, { model: "mock/img", prompt: "a hornbill", n: 2 })
  assert.ok(r.files.every((f) => f.endsWith(".png") && fs.readFileSync(f).equals(PNG)))
  assert.match(a.text(), /saved rapidcode-output[\\/]image-.*\.png/)
  assert.match(a.text(), /billed \$0\.04/)

  const b = await genImage(client(), "mock/img-url", "by link", opts().o)
  assert.ok(fs.readFileSync(b.files[0]).equals(PNG))

  const before = out().length
  await assert.rejects(genImage(client(), "mock/fail", "nope", opts().o), (e) => e instanceof ApiError && e.status === 400)
  assert.equal(out().length, before)
  await assert.rejects(genImage(client(), "mock/img", "", opts().o), MediaUsageError)
  await assert.rejects(genImage(client(), "mock/img", "x", opts({ n: "9" }).o), /--n must be 1 to 4/)
})

test("image: --edit sends the local file as a data URL; non-images and missing files are refused before any request", async () => {
  fs.writeFileSync(path.join(cwd, "photo.png"), PNG)
  fs.writeFileSync(path.join(cwd, "notes.txt"), "hello")
  const r = await genImage(client(), "mock/edit", "make it night", opts({ edit: "photo.png", mask: "photo.png", size: "1024x1024" }).o)
  assert.equal(r.files.length, 1)
  assert.equal(last().path, "/images/edits")
  assert.match(last().body.image, /^data:image\/png;base64,/)
  assert.match(last().body.mask, /^data:image\/png;base64,/)
  assert.equal(last().body.prompt, "make it night")
  assert.equal(last().body.size, "1024x1024")

  await genImage(client(), "bria/remove_background", "", opts({ edit: "photo.png" }).o)
  assert.equal("prompt" in last().body, false, "tool models need no prompt")

  const n = mock.requests.length
  await assert.rejects(genImage(client(), "mock/edit", "x", opts({ edit: "notes.txt" }).o), /not a PNG, JPEG or WEBP/)
  await assert.rejects(genImage(client(), "mock/edit", "x", opts({ edit: "missing.png" }).o), /file not found: missing\.png/)
  assert.equal(mock.requests.length, n)
})

test("speech: saves audio; Sarvam defaults to hi-IN; --voice and --lang pass through", async () => {
  const a = opts({ voice: "meera" })
  const r = await genSpeech(client(), "sarvam/bulbul", "Namaste", a.o)
  assert.deepEqual(last().body, { model: "sarvam/bulbul", input: "Namaste", voice: "meera", language: "hi-IN" })
  assert.ok(r.files[0].endsWith(".wav"))
  assert.equal(r.cost, 0.004)
  await genSpeech(client(), "openai/tts", "Hello", opts({ lang: "en-IN" }).o)
  assert.equal(last().body.language, "en-IN")
  await genSpeech(client(), "openai/tts", "Hello", opts().o)
  assert.equal("language" in last().body, false)
  const long = opts()
  await genSpeech(client(), "openai/tts", "x".repeat(600), long.o)
  assert.match(long.text(), /600 characters/)
})

test("transcribe: audio file in, text out; non-audio refused", async () => {
  fs.writeFileSync(path.join(cwd, "q.wav"), WAV)
  fs.writeFileSync(path.join(cwd, "q.txt"), "not audio")
  const a = opts({ lang: "hi-IN" })
  const r = await transcribe(client(), "mock/stt", '"q.wav"', a.o)
  assert.equal(r.text, "hello from the mock")
  assert.equal(last().body.audio_b64, WAV.toString("base64"))
  assert.equal(last().body.language, "hi-IN")
  assert.match(a.text(), /billed \$0\.00600 \(language hi-IN, 1 billed min\)/)
  await assert.rejects(transcribe(client(), "mock/stt", "q.txt", opts().o), /not an audio file/)
})

test("translate: prefix or --to picks the target, default hi-IN, codes checked", async () => {
  assert.equal((await translate(client(), "", "ta-IN Good morning", opts().o)).text, "[ta-IN] Good morning")
  assert.equal((await translate(client(), "", "Good morning", opts().o)).text, "[hi-IN] Good morning")
  const r = await translate(client(), "", "ta-IN stays", opts({ to: "bn-IN", from: "en-IN" }).o)
  assert.equal(r.text, "[bn-IN] ta-IN stays")
  assert.deepEqual(last().body, { input: "ta-IN stays", target_language_code: "bn-IN", source_language_code: "en-IN" })
  await assert.rejects(translate(client(), "", "x", opts({ to: "hindi" }).o), /--to must be a language code/)
})

test("video: start, poll, save; synchronous models; resume; failure after start reports the spend", async () => {
  const a = opts()
  const r = await genVideo(client(), "mock/video", "a kite at dusk", a.o)
  assert.equal(r.cost, 0.5)
  assert.ok(r.files[0].endsWith(".mp4"))
  assert.equal(r.note, "video id vid_1")
  assert.equal(mock.videoPolls.get("vid_1"), 2)
  assert.match(a.text(), /render started, id vid_1, billed \$0\.5000/)
  assert.match(a.text(), /50%/)

  const s = await genVideo(client(), "mock/vsync", "sync", opts().o)
  assert.equal(s.cost, 0.4)
  assert.equal(mock.videoPolls.has("vsync_1"), false, "a done result needs no poll")

  mock.videoPolls.set("vid_1", 5)
  const n = mock.requests.length
  const resumed = await genVideo(client(), "mock/video", "", opts({ resume: "vid_1" }).o)
  assert.equal(resumed.cost, 0, "resuming bills nothing")
  assert.equal(mock.requests[n].path, "/videos/generations/status", "no new render was started")

  await assert.rejects(genVideo(client(), "mock/vfail", "bad", opts().o), (e) => e instanceof BilledError && e.cost === 0.5 && /video failed: content policy \(the start was billed\)/.test(e.message))
  await assert.rejects(genVideo(client(), "mock/vslow", "slow", opts({}, { pollTimeoutMs: 20 }).o), (e) => e instanceof BilledError && e.cost === 0.5 && /\/video --resume vid_slow/.test(e.message))
  await assert.rejects(genVideo(client(), "mock/fail", "x", opts().o), (e) => e instanceof ApiError && e.status === 502)

  const ctrl = new AbortController()
  const p = genVideo(client(), "mock/vslow", "slow", opts({}, { pollMs: 50, signal: ctrl.signal }).o)
  setTimeout(() => ctrl.abort(), 20)
  await assert.rejects(p, (e) => e instanceof BilledError && /stopped waiting; the render continues/.test(e.message))
})

test("download: https or localhost only, media content types only, size cap", async () => {
  const base = mock.url.replace(/\/api\/v1$/, "")
  assert.ok((await download(base + "/files/v.mp4", 1000)).length > 0)
  await assert.rejects(download(base + "/files/page.html", 1000), /content type text\/html is not media/)
  await assert.rejects(download(base + "/files/big", 1000), /over the .* limit/)
  await assert.rejects(download(base + "/files/v.mp4", 10), /over the .* limit/)
  await assert.rejects(download("http://example.com/x.mp4", 1000), /refusing to download over http/)
  await assert.rejects(download("file:///etc/passwd", 1000), /refusing to download over file/)
})

test("voice: three stages with their costs; a failed stage names what was billed", async () => {
  fs.writeFileSync(path.join(cwd, "ask.wav"), WAV)
  const a = opts({ voice: "anushka", format: "wav" })
  const r = await voiceChat(client(), "", "ask.wav", a.o)
  assert.equal(r.cost, 0.006)
  assert.equal(r.files.length, 1)
  assert.deepEqual(Object.keys(last().body).sort(), ["audio_b64", "mime_type", "response_format", "voice"])
  assert.equal(last().body.mime_type, "audio/wav")
  assert.match(a.text(), /you said: what is chai/)
  assert.match(a.text(), /Tea with spices\./)
  assert.match(a.text(), /stt \$0\.00100 · chat \$0\.00200 · tts \$0\.00300/)
  await assert.rejects(voiceChat(client(), "mock/voicefail", "ask.wav", opts().o), (e) => e instanceof BilledError && /already billed: stt/.test(e.message))
})

// ---------- REPL ----------

const CHAT: Entry = { id: "mock/a", kind: "chat", ctx: 100000 }
const CATALOG: Entry[] = [CHAT, { id: "mock/img", kind: "image" }, { id: "mock/img2", kind: "image" }, { id: "mock/video", kind: "video" }, { id: "sarvam/mayura", kind: "translate" }]

async function drive(lines: string[], session = new Session({ model: CHAT, cwd }), mediaDefaults: Record<string, string> = {}) {
  const input = new PassThrough()
  const output = new PassThrough()
  let text = ""
  output.on("data", (d) => (text += d))
  const repl = new Repl({ client: client(), session, catalog: { entries: CATALOG, fromCache: true }, cwd, base: mock.url, input, output, mediaDefaults, openOutputs: false, mediaPollMs: 1 })
  const done = repl.loop()
  input.end(lines.join("\n") + "\n")
  const code = await done
  return { code, text: strip(text), session }
}

test("REPL one-shots: run without switching model, note results in history, remember --model", async () => {
  const { text, session } = await drive(["/image --model mock/img2 a red kite", "/image a blue kite", "/translate ta-IN hello", "/exit"])
  assert.equal(session.model.id, "mock/a", "the current model is unchanged")
  assert.match(text, /saved rapidcode-output\/image-|saved rapidcode-output\\image-/)
  const images = mock.requests.filter((r) => r.path === "/images/generations").map((r) => r.body.model)
  assert.deepEqual(images, ["mock/img2", "mock/img2"], "--model is remembered for the next /image")
  assert.match(text, /\[ta-IN\] hello/)
  const notes = session.history.filter((m) => m.role === "assistant").map((m) => String(m.content))
  assert.match(notes[0], /^\[image result from mock\/img2\]\nsaved: rapidcode-output\/image-.*\.png$/)
  assert.match(String(session.history[0].content), /^\[image request to mock\/img2\] a red kite$/)
  assert.match(notes[2], /output:\n\[ta-IN\] hello/)
  assert.ok(session.totalCost > 0.04)
})

test("REPL one-shots: ask for a model when several fit; video asks before billing; errors say nothing was billed", async () => {
  const { text } = await drive(["/image a kite", "/image --model mock/a x", "/image --model nomatch x", "/video --model mock/video a kite", "n", "/image --model mock/img --bogus 1 x", "/exit"])
  assert.match(text, /pick a model for \/image first: \/image --model <id>/)
  assert.match(text, /mock\/a is a chat model, not image/)
  assert.match(text, /no image model matches "nomatch"/)
  assert.match(text, /Video bills a flat price when the render starts\.\n\s+Render with mock\/video\?  1\. Yes, render  2\. No, cancel/)
  assert.match(text, /cancelled; nothing billed/)
  assert.match(text, /unknown option --bogus for \/image/)
  assert.equal(mock.requests.filter((r) => r.path.startsWith("/images") || r.path.startsWith("/videos")).length, 0)

  const r = await drive(["/video --model mock/video go", "y", "/exit"])
  assert.match(r.text, /render started, id vid_1/)
  assert.match(r.text, /video · \$0\.5000/)
})

test("REPL: a media model takes prompts directly, with the same flags; a failure adds nothing to history", async () => {
  const s = new Session({ model: { id: "mock/img", kind: "image" }, cwd })
  const { text, session } = await drive(["--n 2 two kites", "/exit"], s)
  assert.equal(mock.requests.at(-1)!.body.n, 2)
  assert.match(text, /image · \$0\.0400/)
  assert.equal(session.history.length, 2)

  const s2 = new Session({ model: { id: "mock/fail", kind: "image" }, cwd })
  const bad = await drive(["a kite", "/exit"], s2)
  assert.match(bad.text, /400 .*Nothing was billed/i)
  assert.equal(bad.session.history.length, 0)
})
