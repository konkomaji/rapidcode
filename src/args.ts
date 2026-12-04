export interface Args {
  help?: boolean
  version?: boolean
  model?: string
  cont?: boolean
  print?: string
  permissionMode?: string
  yolo?: boolean
  maxSteps?: number
  noTools?: boolean
  noOpen?: boolean
  plain?: boolean
  outputFormat?: string
  allow?: string[]
  costTier?: string
  route?: string
  maxCost?: string
  maxTurnCost?: string
  error?: string
}

const MODES = ["default", "acceptEdits", "plan"]

function usdArg(v: string | undefined, name: string, a: Args): string | undefined {
  if (v === undefined) return undefined
  const n = Number(v.replace(/^\$/, ""))
  if (!Number.isFinite(n) || n <= 0) a.error = `${name} must be a positive amount in USD, for example ${name} 2`
  return v
}

export function parseArgs(argv: string[]): Args {
  const a: Args = {}
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i]
    const val = (name: string): string | undefined => {
      const eq = x.indexOf("=")
      if (x.startsWith("--") && eq > 0) return x.slice(eq + 1)
      const v = argv[++i]
      if (v === undefined) a.error = `${name} needs a value`
      return v
    }
    const is = (...names: string[]) => names.includes(x) || names.some((n) => n.startsWith("--") && x.startsWith(n + "="))
    if (is("-h", "--help")) a.help = true
    else if (is("-v", "--version")) a.version = true
    else if (is("-c", "--continue")) a.cont = true
    else if (is("-m", "--model")) a.model = val("--model")
    else if (is("-p", "--print")) {
      // the prompt may come from stdin instead: -p alone, or -p followed by another option
      const eq = x.indexOf("=")
      if (x.startsWith("--") && eq > 0) a.print = x.slice(eq + 1)
      else if (argv[i + 1] === undefined || (argv[i + 1].startsWith("-") && argv[i + 1] !== "-")) a.print = ""
      else a.print = argv[++i] === "-" ? "" : argv[i]
    } else if (is("--output-format")) {
      const v = val("--output-format")
      if (v !== undefined && !["text", "json", "stream-json"].includes(v)) a.error = "--output-format must be text, json or stream-json"
      a.outputFormat = v
    } else if (is("--allow")) {
      const v = val("--allow")
      if (v !== undefined) (a.allow ??= []).push(v)
    }
    else if (is("--permission-mode")) {
      const m = val("--permission-mode")
      const hit = MODES.find((k) => k.toLowerCase() === m?.toLowerCase())
      if (m !== undefined && !hit) a.error = `--permission-mode must be one of ${MODES.join(", ")} (yolo needs --dangerously-skip-permissions)`
      a.permissionMode = hit
    } else if (x === "--dangerously-skip-permissions") a.yolo = true
    else if (is("--max-steps")) {
      const v = val("--max-steps")
      const n = Number(v)
      if (v !== undefined && (!Number.isInteger(n) || n < 1)) a.error = "--max-steps must be a positive integer"
      a.maxSteps = n
    } else if (x === "--no-tools") a.noTools = true
    else if (x === "--no-open") a.noOpen = true
    else if (x === "--plain") a.plain = true
    else if (is("--cost-tier")) {
      const v = val("--cost-tier")
      if (v !== undefined && !["low", "medium", "high"].includes(v.toLowerCase())) a.error = "--cost-tier must be low, medium or high"
      a.costTier = v?.toLowerCase()
    } else if (is("--route")) {
      const v = val("--route")
      if (v !== undefined && !["price", "throughput", "latency"].includes(v.toLowerCase())) a.error = "--route must be price, throughput or latency"
      a.route = v?.toLowerCase()
    }
    else if (is("--max-cost")) a.maxCost = usdArg(val("--max-cost"), "--max-cost", a)
    else if (is("--max-turn-cost")) a.maxTurnCost = usdArg(val("--max-turn-cost"), "--max-turn-cost", a)
    else a.error = `unknown option: ${x}`
    if (a.error) break
  }
  return a
}
