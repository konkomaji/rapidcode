// Opt-in live smoke suite for M4 media (docs/SOP.md, M4 acceptance). Spends real money.
// Runs only with RAPIDCODE_SMOKE=1 and a runtime key in RAPIDROUTER_API_KEY. Each kind runs only when
// its model is named, so nothing expensive happens by accident:
//   RAPIDCODE_SMOKE_IMAGE=<image model>  RAPIDCODE_SMOKE_TTS=<speech model>  RAPIDCODE_SMOKE_STT=<transcription model>
//   RAPIDCODE_SMOKE_VIDEO=<video model>  RAPIDCODE_SMOKE_VOICE=1 (server default models)
// translate always runs (sarvam/mayura, a fraction of a cent). Use a key with a low spend limit.
//   npm run smoke
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Client, ApiError } from "../../src/core/api.js"
import { resolveBase } from "../../src/core/config.js"
import { balanceInr } from "../../src/core/budget.js"
import { genImage, genSpeech, genVideo, sniff, transcribe, translate, voiceChat, type MediaOpts } from "../../src/modalities/media.js"

const env = process.env
const on = env.RAPIDCODE_SMOKE === "1" && Boolean(env.RAPIDROUTER_API_KEY)
const skip = on ? false : "set RAPIDCODE_SMOKE=1 and RAPIDROUTER_API_KEY to run"
const cl = () => new Client(env.RAPIDROUTER_API_KEY!, { base: resolveBase() })
const cwd = on ? fs.mkdtempSync(path.join(os.tmpdir(), "rc-smoke-")) : os.tmpdir()
const o = (flags: Record<string, string> = {}): MediaOpts => ({ flags, cwd, open: false, print: (s) => console.log("   " + s) })
let speechFile: string | undefined

test("image round-trip", { skip: skip || (!env.RAPIDCODE_SMOKE_IMAGE && "RAPIDCODE_SMOKE_IMAGE not set") }, async () => {
  const r = await genImage(cl(), env.RAPIDCODE_SMOKE_IMAGE!, "a small red circle on white", o())
  assert.equal(sniff(fs.readFileSync(r.files[0]))?.type, "image")
  assert.ok(r.cost > 0)
})

test("speech round-trip", { skip: skip || (!env.RAPIDCODE_SMOKE_TTS && "RAPIDCODE_SMOKE_TTS not set") }, async () => {
  const r = await genSpeech(cl(), env.RAPIDCODE_SMOKE_TTS!, "Hello from RapidCode.", o())
  assert.equal(sniff(fs.readFileSync(r.files[0]))?.type, "audio")
  speechFile = r.files[0]
})

test("transcription round-trip (uses the speech output)", { skip: skip || (!env.RAPIDCODE_SMOKE_STT && "RAPIDCODE_SMOKE_STT not set") }, async (t) => {
  if (!speechFile) return t.skip("needs the speech test's file (set RAPIDCODE_SMOKE_TTS)")
  const r = await transcribe(cl(), env.RAPIDCODE_SMOKE_STT!, speechFile, o())
  assert.match(r.text ?? "", /hello|rapid/i)
})

test("translate round-trip", { skip }, async () => {
  const r = await translate(cl(), "sarvam/mayura", "Good morning", o({ to: "hi-IN" }))
  assert.ok((r.text ?? "").length > 0)
})

test("voice round-trip (uses the speech output)", { skip: skip || (!env.RAPIDCODE_SMOKE_VOICE && "RAPIDCODE_SMOKE_VOICE not set") }, async (t) => {
  if (!speechFile) return t.skip("needs the speech test's file (set RAPIDCODE_SMOKE_TTS)")
  const r = await voiceChat(cl(), "", speechFile, o())
  assert.ok(r.cost > 0)
})

test("video round-trip", { skip: skip || (!env.RAPIDCODE_SMOKE_VIDEO && "RAPIDCODE_SMOKE_VIDEO not set"), timeout: 20 * 60_000 }, async () => {
  const r = await genVideo(cl(), env.RAPIDCODE_SMOKE_VIDEO!, "a paper boat on a calm lake, 3 seconds", o())
  assert.equal(sniff(fs.readFileSync(r.files[0]))?.type, "video")
})

test("a failed generation returns the provider error and bills nothing", { skip }, async () => {
  const before = balanceInr(await cl().data("/credits", undefined, "GET"))
  await assert.rejects(genImage(cl(), "rapidcode-smoke/no-such-model", "x", o()), (e) => e instanceof ApiError && e.status >= 400 && e.status < 500)
  const after = balanceInr(await cl().data("/credits", undefined, "GET"))
  assert.equal(after, before)
})
