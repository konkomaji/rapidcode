#!/usr/bin/env node
// Compare Rapid Router's live OpenAPI with test/fixtures/openapi.snapshot.json.
// Reports added or removed operations, changed auth schemes and changed required request fields.
// Exit 0: no drift. Exit 1: drift found (see docs/sop/api-drift.md). Exit 2: could not fetch.
// Usage: node scripts/api-drift.mjs [--write]   (--write refreshes the snapshot)
import fs from "node:fs"

const URL_ = process.env.RAPIDROUTER_OPENAPI ?? "https://rapidrouter.ai/api/openapi.json"
const SNAP = new URL("../test/fixtures/openapi.snapshot.json", import.meta.url)
const METHODS = ["get", "post", "put", "patch", "delete"]

let live
try {
  const r = await fetch(URL_, { headers: { "user-agent": "rapidcode-api-drift" }, signal: AbortSignal.timeout(30_000) })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  live = await r.json()
} catch (e) {
  console.error(`could not fetch ${URL_}: ${e.message}`)
  process.exit(2)
}

if (process.argv.includes("--write")) {
  const sort = (v) => (Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v)
  fs.writeFileSync(SNAP, JSON.stringify(sort(live), null, 1) + "\n")
  console.log("snapshot refreshed")
  process.exit(0)
}

const snap = JSON.parse(fs.readFileSync(SNAP, "utf8"))

/** operation key -> { security, required body fields } */
function ops(spec) {
  const out = new Map()
  for (const [p, item] of Object.entries(spec.paths ?? {}))
    for (const m of METHODS) {
      const op = item[m]
      if (!op) continue
      const schema = op.requestBody?.content?.["application/json"]?.schema
      const resolved = schema?.$ref ? resolve(spec, schema.$ref) : schema
      out.set(`${m.toUpperCase()} ${p}`, {
        security: JSON.stringify((op.security ?? spec.security ?? []).map((s) => Object.keys(s).sort()).sort()),
        required: [...(resolved?.required ?? [])].sort().join(","),
      })
    }
  return out
}
function resolve(spec, ref) {
  return ref.replace(/^#\//, "").split("/").reduce((o, k) => o?.[k], spec)
}

const a = ops(snap)
const b = ops(live)
const lines = []
for (const k of b.keys()) if (!a.has(k)) lines.push(`added    ${k}`)
for (const k of a.keys()) if (!b.has(k)) lines.push(`removed  ${k}`)
for (const [k, v] of a) {
  const w = b.get(k)
  if (!w) continue
  if (v.security !== w.security) lines.push(`auth     ${k}: ${v.security} -> ${w.security}`)
  if (v.required !== w.required) lines.push(`required ${k}: [${v.required}] -> [${w.required}]`)
}
console.log(`snapshot ${snap.info?.version ?? "?"} (${a.size} operations), live ${live.info?.version ?? "?"} (${b.size} operations)`)
if (!lines.length) {
  console.log("no drift")
  process.exit(0)
}
for (const l of lines) console.log(l)
process.exit(1)
