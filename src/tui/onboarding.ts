import readline from "node:readline"
import { Writable } from "node:stream"
import { configPath, SITE, updateConfig } from "../core/config.js"
import { c } from "./ui.js"

/** First-run key prompt. The key is read with echo off and saved only after an explicit yes. */
export async function onboardKey(
  input: NodeJS.ReadStream = process.stdin,
  output: NodeJS.WriteStream = process.stdout,
): Promise<string | undefined> {
  let muted = false
  const sink = new Writable({
    write(chunk, enc, cb) {
      if (!muted) output.write(chunk, enc)
      cb()
    },
  })
  const rl = readline.createInterface({ input, output: sink, terminal: true })
  const q = (p: string) => new Promise<string>((r) => rl.question(p, r))
  try {
    output.write(`No Rapid Router API key found (RAPIDROUTER_API_KEY is not set).\n`)
    output.write(c.dim(`Create one at ${SITE}/dashboard under Keys. It starts with sk-rr-v1-.\n`))
    output.write("API key (input hidden): ")
    muted = true
    const key = (await q("")).trim()
    muted = false
    output.write("\n")
    if (!key) return undefined
    if (key.startsWith("sk-rr-mgmt-")) {
      output.write(c.red("That is a management key. Chat needs a runtime key (sk-rr-v1-...).\n"))
      return undefined
    }
    if (!key.startsWith("sk-rr-")) output.write(c.yellow("Warning: the key does not look like a Rapid Router key; trying it anyway.\n"))
    const save = (await q(`Save key to ${configPath()}? y/N `)).trim()
    if (/^y(es)?$/i.test(save)) {
      updateConfig({ apiKey: key })
      output.write(c.dim("Saved (file mode 0600). The RAPIDROUTER_API_KEY variable takes precedence when set.\n"))
    } else {
      output.write(c.dim("Not saved; using it for this session only.\n"))
    }
    return key
  } finally {
    muted = false
    rl.close()
  }
}
