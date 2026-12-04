// M5 acceptance bench: prompt-cache hit ratio over a long session (docs/SOP.md, M5).
// Spends real money. Runs N chat turns through RapidCode's own request path (same system prompt,
// append-only history, middle-out), then reports cached / prompt tokens per turn and overall.
//
//   RAPIDROUTER_API_KEY=sk-rr-v1-... npx tsx scripts/bench-cache.ts --model <id> [--turns 30] [--max-cost 0.5] [--min 70]
//
// Exit code 0 when the ratio from turn 5 on is at least --min percent, 1 when below, 2 on bad usage.
import { Client } from "../src/core/api.js"
import { resolveBase } from "../src/core/config.js"
import { Session } from "../src/session/session.js"
import { runChatTurn, SYSTEM_PROMPT } from "../src/agent/turn.js"

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf("--" + name)
  return i > 0 ? process.argv[i + 1] : fallback
}

const model = arg("model")
const turns = Number(arg("turns", "30"))
const maxCost = Number(arg("max-cost", "0.5"))
const min = Number(arg("min", "70"))
const key = process.env.RAPIDROUTER_API_KEY
if (!model || !key || !Number.isInteger(turns) || turns < 5 || !(maxCost > 0)) {
  console.error("usage: RAPIDROUTER_API_KEY=... npx tsx scripts/bench-cache.ts --model <id> [--turns 30] [--max-cost 0.5] [--min 70]")
  process.exit(2)
}

// A realistic stable prefix: providers usually cache only past ~1,024 tokens.
const PROJECT = Array.from({ length: 60 }, (_, i) => `- src/module${i}.ts: exports handler${i}(input) which validates input, calls service${i % 7} and returns a Result.`).join("\n")
const system = `${SYSTEM_PROMPT}\n\nProject notes (stable):\n${PROJECT}`
const questions = Array.from({ length: turns }, (_, i) => `Turn ${i + 1}: in one short sentence, which service does handler${(i * 7) % 60} call?`)

const client = new Client(key, { base: resolveBase() })
const session = new Session({ model: { id: model, kind: "chat" }, cwd: process.cwd() })
let prompt = 0
let cached = 0
let promptAfter5 = 0
let cachedAfter5 = 0
console.log(`model ${model}, ${turns} turns, cap $${maxCost}`)
console.log("turn   prompt   cached   ratio   cost")
for (let i = 0; i < turns; i++) {
  if (session.totalCost >= maxCost) {
    console.log(`stopped at the $${maxCost} cap after ${i} turns`)
    break
  }
  const before = session.totalCost
  const out = await runChatTurn({ client, session, system }, questions[i], {})
  const u = out.result?.usage
  const p = u?.prompt_tokens ?? 0
  const c = u?.prompt_tokens_details?.cached_tokens ?? 0
  prompt += p
  cached += c
  if (i >= 4) {
    promptAfter5 += p
    cachedAfter5 += c
  }
  const pct = p ? Math.round((c / p) * 100) : 0
  console.log(`${String(i + 1).padStart(4)} ${String(p).padStart(8)} ${String(c).padStart(8)} ${String(pct).padStart(6)}%  $${(session.totalCost - before).toFixed(5)}`)
}
const overall = prompt ? (cached / prompt) * 100 : 0
const steady = promptAfter5 ? (cachedAfter5 / promptAfter5) * 100 : 0
console.log(`overall ${overall.toFixed(1)}%   from turn 5 ${steady.toFixed(1)}%   spent $${session.totalCost.toFixed(4)}`)
console.log(steady >= min ? `PASS (>= ${min}%)` : `BELOW TARGET (< ${min}%)`)
process.exit(steady >= min ? 0 : 1)
