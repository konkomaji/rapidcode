#!/usr/bin/env node
// RapidCode entry point: argument parsing and start-up. The interactive session lives in tui/repl.ts.
import { parseHooks } from "./hooks/hooks.js"
import { VERSION } from "./version.js"
import { parseArgs } from "./args.js"

const HELP = `rapidcode ${VERSION}  unofficial open-source terminal companion for Rapid Router

Usage:
  rapidcode [options]           interactive session
  rapidcode login               sign in with Rapid Router in your browser (saves a key)
  rapidcode logout              remove the saved key from this computer
  rapidcode keys <command>      manage runtime keys (management key)
  rapidcode analytics [opts]    account usage breakdowns (management key)
  rapidcode request <id>        cost and tokens of one request
  rapidcode export [opts]       usage CSV for accounting (--days, --from/--to, --out)
  rapidcode batch <command>     bulk chat completions via the Batch API
  rapidcode sessions list|purge saved sessions for this folder (--all: every folder)
  rapidcode completion <shell>  completion script for bash, zsh, fish or powershell
  rapidcode -p "<prompt>"       one prompt, no questions; output on stdout (also reads stdin)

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
  --no-open             save media without opening it in the OS viewer
  --plain               classic line prompt instead of the full interface
  --cost-tier <t>       low | medium | high: bias of rapidrouter/auto
  --route <r>           price | throughput | latency: provider order
  --output-format <f>   with -p: text | json | stream-json
  --allow <rule>        with -p: allow a tool call nobody can approve, e.g. "bash(npm test)", "edit", "mcp__github" (repeatable)
  -v, --version         print the version
  -h, --help            print this help

Environment:
  RAPIDROUTER_API_KEY   runtime key (sk-rr-v1-...)
  RAPIDROUTER_MANAGEMENT_KEY   management key (sk-rr-mgmt-...) for keys and analytics
  RAPIDCODE_MODEL       start-up model
  RAPIDCODE_HOME        state directory (default ~/.rapidcode)
  RAPIDCODE_BASE_URL    API base (https only, or localhost)
  RAPIDCODE_MAX_COST_USD, RAPIDCODE_MAX_TURN_COST_USD   default caps
  RAPIDCODE_NO_OPEN     same as --no-open
  RAPIDCODE_PLAIN       same as --plain
  NO_COLOR              disable colour

Exit codes: 0 done, 1 error, 2 usage, 3 a tool call was denied (-p), 4 spend cap, 5 API or network, 130 interrupted

In the session, /help lists commands. Switching model keeps the conversation.
Exit codes: 0 ok, 1 runtime error, 2 usage error, 4 the session ended at a spend cap.
`

const SUBCOMMANDS = ["login", "logout", "keys", "analytics", "request", "export", "batch", "sessions", "completion"]

/** keys, analytics, request, export: one-shot account commands, no session. */
async function subcommand(name: string, argv: string[]): Promise<number> {
  const { resolveBase, loadConfig, resolveKey, resolveManagementKey } = await import("./core/config.js")
  const { Client } = await import("./core/api.js")
  const k = await import("./commands/keys.js")
  const io: import("./commands/keys.js").CliIO = {
    out: (s = "") => process.stdout.write(s + "\n"),
    err: (s) => process.stderr.write(s + "\n"),
    confirm: async (q) => {
      if (!process.stdin.isTTY) return null
      const rl = (await import("node:readline")).createInterface({ input: process.stdin, output: process.stderr })
      const a = await new Promise<string>((r) => rl.question(q, r))
      rl.close()
      return /^y(es)?$/i.test(a.trim())
    },
  }
  try {
    if (name === "sessions") return await (await import("./commands/sessions.js")).sessionsCommand(argv, io)
    if (name === "completion") return (await import("./commands/completion.js")).completionCommand(argv, (s) => process.stdout.write(s), io.err)
    if (name === "logout") return (await import("./commands/login.js")).logoutCommand(argv, io)
    if (name === "login") return await (await import("./commands/login.js")).loginCommand(argv, io, resolveBase())
    const base = resolveBase()
    const cfg = loadConfig()
    if (name === "request") {
      const id = argv.find((a) => !a.startsWith("-"))
      if (!id || argv.includes("--help") || argv.includes("-h")) {
        io.out("rapidcode request <id>   cost and tokens of one request (the x-request-id shown with errors, or a log id)")
        return id ? 0 : 2
      }
      const key = resolveKey(cfg)
      if (!key) throw new k.UsageError("No API key. Set RAPIDROUTER_API_KEY (a runtime key, sk-rr-v1-...).")
      for (const l of await k.requestLines(new Client(key, { base }), id)) io.out(l)
      return 0
    }
    if (name === "batch") {
      const b = await import("./commands/batch.js")
      if (!argv.length || argv[0] === "help" || argv.includes("--help") || argv.includes("-h")) return io.out(b.BATCH_HELP), argv.length ? 0 : 2
      const key = resolveKey(cfg)
      if (!key) throw new k.UsageError("No API key. Set RAPIDROUTER_API_KEY (a runtime key, sk-rr-v1-...).")
      return await b.batchCommand(new Client(key, { base }), argv, io)
    }
    if (name === "export") {
      const a = await import("./commands/account.js")
      if (argv[0] === "help" || argv.includes("--help") || argv.includes("-h")) return io.out(a.EXPORT_HELP), 0
      const key = resolveKey(cfg)
      if (!key) throw new k.UsageError("No API key. Set RAPIDROUTER_API_KEY (a runtime key, sk-rr-v1-...).")
      return await a.exportCommand(new Client(key, { base }), argv, io)
    }
    const help = argv.length === 0 ? name === "keys" : argv[0] === "help" || argv.includes("--help") || argv.includes("-h")
    if (help) return io.out(name === "keys" ? k.KEYS_HELP : k.ANALYTICS_HELP), 0
    const mk = resolveManagementKey(cfg)
    if (!mk.key) throw new k.UsageError(mk.error!)
    const cl = new Client(mk.key, { base })
    return name === "keys" ? await k.keysCommand(cl, argv, io) : await k.analyticsCommand(cl, argv, io)
  } catch (e) {
    io.err(k.cliError(e, name === "keys" || name === "analytics"))
    return e instanceof k.UsageError || /must use https|not a valid URL/.test((e as Error)?.message ?? "") ? 2 : 1
  }
}

async function main(): Promise<number> {
  const argv0 = process.argv[2]
  if (argv0 && SUBCOMMANDS.includes(argv0)) return subcommand(argv0, process.argv.slice(3))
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
  const headless = args.print !== undefined
  if (!headless && (args.outputFormat || args.allow)) {
    process.stderr.write("--output-format and --allow apply to -p runs only\n")
    return 2
  }

  const { resolveBase, loadConfig, loadProjectSettings, resolveKey, resolveStartModel, resolveLimits, resolveLowBalance, DEFAULT_BASE } = await import("./core/config.js")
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
  // threat model T4: say where the key goes when it is not the default host
  if (base !== DEFAULT_BASE.replace(/\/$/, "")) process.stderr.write(`note: RAPIDCODE_BASE_URL is set; requests and your key go to ${base}\n`)
  const cwd = process.cwd()
  const cfg = loadConfig()
  const limits = resolveLimits(args, cfg)
  if (limits.error) {
    process.stderr.write(limits.error + "\n")
    return 2
  }
  let key = resolveKey(cfg)
  if (!key) {
    if (!process.stdin.isTTY || headless) {
      process.stderr.write("No API key. Run rapidcode login, or set RAPIDROUTER_API_KEY (a runtime key, sk-rr-v1-...).\n")
      return 2
    }
    const { onboardKey } = await import("./tui/onboarding.js")
    key = await onboardKey(process.stdin, process.stdout, VERSION)
    if (!key) return 2
  }
  if (key.startsWith("sk-rr-mgmt-")) {
    process.stderr.write("RAPIDROUTER_API_KEY holds a management key. Chat needs a runtime key (sk-rr-v1-...).\n")
    return 2
  }

  const stop = headless ? () => {} : spinner("loading model catalog")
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
  const { parseTier, parseSort } = await import("./core/routing.js")
  const userHooks = parseHooks(cfg.hooks, "user")
  const { parseMcpServers } = await import("./mcp/client.js")
  const userMcp = parseMcpServers(cfg.mcpServers, "user")
  const mode = args.yolo ? "yolo" : ((args.permissionMode ?? (["default", "acceptEdits", "plan"].includes(String(cfg.permissionMode)) ? cfg.permissionMode : "default")) as "default" | "acceptEdits" | "plan")
  const prefs = { costTier: parseTier(args.costTier ?? cfg.costTier), sort: parseSort(args.route ?? cfg.providerSort) }

  if (headless) {
    const { runHeadless, EXIT } = await import("./headless.js")
    let piped = ""
    if (!process.stdin.isTTY) {
      const chunks: Buffer[] = []
      let size = 0
      for await (const ch of process.stdin) {
        chunks.push(ch as Buffer)
        size += (ch as Buffer).length
        if (size > 5_000_000) {
          process.stderr.write("stdin is over 5 MB; send a smaller input\n")
          return EXIT.usage
        }
      }
      piped = Buffer.concat(chunks).toString("utf8").trim()
    }
    for (const e of [...userHooks.errors.map((x) => "hooks: " + x), ...userMcp.errors.map((x) => "mcpServers: " + x)]) process.stderr.write(`config.json ${e}\n`)
    const ctrl = new AbortController()
    process.once("SIGINT", () => ctrl.abort())
    return runHeadless([args.print, piped].filter(Boolean).join("\n\n"), {
      client,
      session,
      cwd,
      tools: args.noTools ? [] : builtinTools(),
      mode,
      allow: args.allow ?? [],
      budget,
      prefs,
      maxSteps: args.maxSteps,
      compactModel: cfg.compactModel,
      format: (args.outputFormat ?? "text") as "text" | "json" | "stream-json",
      hooks: userHooks.hooks,
      mcpServers: userMcp.servers,
      out: process.stdout,
      err: process.stderr,
      signal: ctrl.signal,
    })
  }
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
    mode,
    allowYolo: Boolean(args.yolo),
    maxSteps: args.maxSteps,
    budget,
    mediaDefaults: { ...cfg.defaults },
    prefs,
    compareModels: Array.isArray(cfg.compareModels) ? cfg.compareModels.filter((m): m is string => typeof m === "string") : undefined,
    openOutputs: args.noOpen || process.env.RAPIDCODE_NO_OPEN ? false : undefined,
    plain: args.plain || Boolean(process.env.RAPIDCODE_PLAIN),
    hooks: userHooks.hooks,
    hookErrors: userHooks.errors,
    mcpServers: userMcp.servers,
    mcpErrors: userMcp.errors,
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