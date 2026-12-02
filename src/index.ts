#!/usr/bin/env node
// RapidCode entry point: argument parsing and start-up. The interactive session lives in tui/repl.ts.
import { VERSION } from "./version.js"
import { parseArgs } from "./args.js"

const HELP = `rapidcode ${VERSION}  unofficial open-source terminal companion for Rapid Router

Usage:
  rapidcode [options]           interactive session
  rapidcode -p "<prompt>"       one-shot headless run          (milestone M7)

Options:
  -m, --model <id>      start with this model (any kind)
  -c, --continue        resume the last session started in this folder
  --permission-mode <m> default | acceptEdits | plan   (default: default)
  --dangerously-skip-permissions
                        yolo: run every tool call without asking
  --max-steps <n>       tool-loop steps per turn (default 40)
  --max-cost <usd>      session spend cap: warn at 80%, stop at 100%
  --max-turn-cost <usd> spend cap for one turn (a message and its tool steps)
  --no-tools            chat only, no file or shell tools
  -v, --version         print the version
  -h, --help            print this help

Environment:
  RAPIDROUTER_API_KEY   runtime key (sk-rr-v1-...)
  RAPIDCODE_MODEL       start-up model
  RAPIDCODE_HOME        state directory (default ~/.rapidcode)
  RAPIDCODE_BASE_URL    API base (https only, or localhost)
  RAPIDCODE_MAX_COST_USD, RAPIDCODE_MAX_TURN_COST_USD   default caps
  NO_COLOR              disable colour

In the session, /help lists commands. Switching model keeps the conversation.
Exit codes: 0 ok, 1 runtime error, 2 usage error, 4 the session ended at a spend cap.
`

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2))
  if (args.error) {
    process.stderr.write(`${args.error}\n\n${HELP}`)
    return 2
  }
  if (args.version) {
    console.log(VERSION)
    return 0
  }
  if (args.help) {
    console.log(HELP)
    return 0
  }
  if (args.print !== undefined) {
    process.stderr.write("Headless mode (-p) arrives in milestone M7. See docs/SOP.md.\n")
    return 2
  }

  const { resolveBase, loadConfig, loadProjectSettings, resolveKey, resolveStartModel, resolveLimits, resolveLowBalance } = await import("./core/config.js")
  const { BudgetGuard, BalanceWatch, balanceInr } = await import("./core/budget.js")
  const { Client } = await import("./core/api.js")
  const { getCatalog, findExact } = await import("./core/catalog.js")
  const { Session } = await import("./session/session.js")
  const { SessionStore, listSessions, loadSession, newSessionId } = await import("./session/store.js")
  const { Repl } = await import("./tui/repl.js")
  const { spinner } = await import("./tui/ui.js")
  const { builtinTools } = await import("./tools/builtin.js")

  let base: string
  try {
    base = resolveBase()
  } catch (e) {
    process.stderr.write((e as Error).message + "\n")
    return 2
  }
  const cwd = process.cwd()
  const cfg = loadConfig()
  const limits = resolveLimits(args, cfg)
  if (limits.error) {
    process.stderr.write(limits.error + "\n")
    return 2
  }
  let key = resolveKey(cfg)
  if (!key) {
    if (!process.stdin.isTTY) {
      process.stderr.write("No API key. Set RAPIDROUTER_API_KEY (a runtime key, sk-rr-v1-...).\n")
      return 2
    }
    const { onboardKey } = await import("./tui/onboarding.js")
    key = await onboardKey()
    if (!key) return 2
  }
  if (key.startsWith("sk-rr-mgmt-")) {
    process.stderr.write("RAPIDROUTER_API_KEY holds a management key. Chat needs a runtime key (sk-rr-v1-...).\n")
    return 2
  }

  const stop = spinner("loading model catalog")
  const catalog = await getCatalog({ base })
  stop()
  const notes: string[] = []
  if (catalog.error && !catalog.entries.length) notes.push(`model catalog unavailable (${catalog.error}); /models --refresh to retry`)

  const startId = resolveStartModel({ flag: args.model, cfg, project: loadProjectSettings(cwd) })
  const start = findExact(catalog.entries, startId) ?? { id: startId, kind: "chat" as const }
  if (catalog.entries.length && !findExact(catalog.entries, startId)) notes.push(`${startId} is not in the catalog; requests may fail. /model to pick another`)

  const sessionLogs = cfg.sessionLogs !== false
  let session
  if (args.cont) {
    const last = listSessions({ cwd }).find((s) => s.messages > 0)
    if (last) {
      session = Session.resume(loadSession(last.file), (id) => findExact(catalog.entries, id), start)
      if (args.model && session.model.id !== start.id) session.switchModel(start)
    } else notes.push("no earlier session in this folder; starting a new one")
  }
  session ??= new Session({ model: start, cwd, store: sessionLogs ? SessionStore.create(cwd, newSessionId()) : undefined })

  const client = new Client(key, { base })
  const budget = new BudgetGuard({ maxCost: limits.maxCost, maxTurnCost: limits.maxTurnCost })
  if (budget.active) notes.push(budget.describe().map((l) => l.trim().replace(/\s+/g, " ")).join(" · "))
  const repl = new Repl({
    client,
    session,
    catalog,
    cwd,
    base,
    sessionLogs,
    persistModel: true,
    compactModel: cfg.compactModel,
    processSigint: !process.stdin.isTTY,
    version: VERSION,
    notes,
    tools: args.noTools ? [] : builtinTools(),
    mode: args.yolo ? "yolo" : ((args.permissionMode ?? (["default", "acceptEdits", "plan"].includes(String(cfg.permissionMode)) ? cfg.permissionMode : "default")) as "default" | "acceptEdits" | "plan"),
    allowYolo: Boolean(args.yolo),
    maxSteps: args.maxSteps,
    budget,
    balance: new BalanceWatch(async () => balanceInr(await client.data("/credits", undefined, "GET")), resolveLowBalance(cfg)),
  })
  repl.banner()
  return repl.loop()
}

main().then(
  (code) => {
    process.exitCode = code
  },
  (e) => {
    process.stderr.write(`rapidcode: ${(e as Error)?.stack ?? e}\n`)
    process.exitCode = 1
  },
)