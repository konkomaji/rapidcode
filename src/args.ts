export interface Args {
  help?: boolean
  version?: boolean
  model?: string
  cont?: boolean
  print?: string
  error?: string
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
    if (x === "-h" || x === "--help") a.help = true
    else if (x === "-v" || x === "--version") a.version = true
    else if (x === "-c" || x === "--continue") a.cont = true
    else if (x === "-m" || x === "--model" || x.startsWith("--model=")) a.model = val("--model")
    else if (x === "-p" || x === "--print" || x.startsWith("--print=")) a.print = val("-p") ?? ""
    else a.error = `unknown option: ${x}`
    if (a.error) break
  }
  return a
}
