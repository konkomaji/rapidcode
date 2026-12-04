import readline from "node:readline"
import { Writable } from "node:stream"
import { browserLogin } from "../auth/login.js"
import { siteOf } from "../commands/login.js"
import { configPath, resolveBase, SITE, updateConfig } from "../core/config.js"
import { openUrl } from "../modalities/media.js"
import { box, c, glyph, mark } from "./ui.js"

type In = NodeJS.ReadStream
type Out = NodeJS.WriteStream

/** Rows of the terminal the picker last drew, so it can redraw in place. */
function clearUp(out: Out, rows: number): void {
  if (rows > 0) out.write(`\x1b[${rows}A`)
  out.write("\r\x1b[J")
}

/**
 * A boxed choice list driven by the arrow keys, like Claude Code's first-run menus: ↑↓ move, Enter picks,
 * a number picks directly, Esc returns -1. Raw mode is on only while it is open.
 */
export async function pick(input: In, output: Out, title: string, options: { label: string; hint?: string }[], lines: string[] = []): Promise<number> {
  const width = Math.min(Math.max(40, (output.columns || 80) - 1), 76)
  let sel = 0
  let drawn = 0
  const draw = () => {
    clearUp(output, drawn)
    const body = [...lines, ...(lines.length ? [""] : [])]
    options.forEach((o, i) => {
      const t = `${i + 1}. ${o.label}${o.hint ? c.dim("  " + o.hint) : ""}`
      body.push(i === sel ? c.accent(glyph.sel + " ") + c.bold(t) : "  " + t)
    })
    const rows = [...box(body, width, { title, colour: c.accent }), c.dim(`  ↑↓ select · enter confirm · 1-${options.length} pick · esc cancel`)]
    output.write(rows.join("\r\n"))
    drawn = rows.length - 1
  }
  readline.emitKeypressEvents(input, { escapeCodeTimeout: 50 } as unknown as readline.Interface)
  const raw = input.isTTY ? input.isRaw : false
  if (input.isTTY) input.setRawMode(true)
  input.resume()
  output.write("\x1b[?25l")
  draw()
  try {
    return await new Promise<number>((resolve) => {
      const onKey = (s: string | undefined, k: readline.Key | undefined) => {
        const done = (v: number) => {
          input.off("keypress", onKey)
          resolve(v)
        }
        if (k?.name === "up") sel = (sel - 1 + options.length) % options.length
        else if (k?.name === "down" || k?.name === "tab") sel = (sel + 1) % options.length
        else if (k?.name === "return" || k?.name === "enter") return done(sel)
        else if (k?.name === "escape" || (k?.ctrl && k?.name === "c")) return done(-1)
        else if (s && /^[1-9]$/.test(s) && Number(s) <= options.length) return done(Number(s) - 1)
        else return
        draw()
      }
      input.on("keypress", onKey)
    })
  } finally {
    clearUp(output, drawn)
    output.write("\x1b[?25h")
    if (input.isTTY) input.setRawMode(raw)
    input.pause()
  }
}

/** Wait for Enter (or Esc), raw mode only while waiting. */
async function pressEnter(input: In, output: Out, text: string): Promise<void> {
  output.write(text)
  readline.emitKeypressEvents(input)
  const raw = input.isTTY ? input.isRaw : false
  if (input.isTTY) input.setRawMode(true)
  input.resume()
  await new Promise<void>((r) => {
    const onKey = (_s: string | undefined, k: readline.Key | undefined) => {
      if (k?.name === "return" || k?.name === "enter" || k?.name === "escape" || (k?.ctrl && k?.name === "c")) {
        input.off("keypress", onKey)
        r()
      }
    }
    input.on("keypress", onKey)
  })
  if (input.isTTY) input.setRawMode(raw)
  input.pause()
  output.write("\r\n")
}

/** Read a key with echo off. */
async function hiddenKey(input: In, output: Out): Promise<string> {
  let muted = false
  const sink = new Writable({
    write(chunk, enc, cb) {
      if (!muted) output.write(chunk, enc)
      cb()
    },
  })
  const rl = readline.createInterface({ input, output: sink, terminal: true })
  try {
    output.write("Paste your API key (input hidden): ")
    muted = true
    const k = await new Promise<string>((r) => rl.question("", r))
    muted = false
    output.write("\n")
    return k.trim()
  } finally {
    rl.close()
  }
}

/**
 * First run, in the same shape as Claude Code's: a welcome panel, a login-method menu, the browser sign-in,
 * "Login successful", Enter to continue. Returns the key, or undefined when the user backs out.
 */
export async function onboardKey(input: In = process.stdin, output: Out = process.stdout, version = ""): Promise<string | undefined> {
  const width = Math.min(Math.max(40, (output.columns || 80) - 1), 76)
  const [m1, m2] = mark()
  output.write(
    "\n" +
      box([`${m1}  ${c.bold("Welcome to RapidCode")} ${c.dim(version)}`, `${m2}  ${c.dim("every model on Rapid Router, in your terminal · unofficial")}`], width, { colour: c.accent }).join("\n") +
      "\n\n",
  )
  for (;;) {
    const how = await pick(input, output, "Select login method", [
      { label: "Sign in with Rapid Router", hint: "opens your browser, recommended" },
      { label: "Paste an API key", hint: "sk-rr-v1-…" },
    ], [c.dim("RapidCode needs a Rapid Router key. Usage is billed to your Rapid Router balance.")])
    if (how === -1) {
      output.write(c.dim("No key; nothing was changed. Run rapidcode login any time.\n"))
      return undefined
    }
    if (how === 0) {
      try {
        const key = await browserLogin({ site: siteOf(resolveBase()), base: resolveBase(), open: openUrl, say: (l) => output.write(c.dim(l) + "\n") })
        updateConfig({ apiKey: key })
        output.write(`\n${c.accent(glyph.ok)} ${c.bold("Login successful.")} ${c.dim(`Key saved to ${configPath()}.`)}\n`)
        output.write(c.dim("  Tip: give the key a spend limit in the Rapid Router dashboard.\n"))
        await pressEnter(input, output, c.dim("  Press Enter to continue…"))
        return key
      } catch (e) {
        output.write(`${c.red(glyph.no)} ${(e as Error).message}\n\n`)
        continue
      }
    }
    output.write(c.dim(`Create a key at ${SITE}/dashboard under Keys. It starts with sk-rr-v1-.\n`))
    const key = await hiddenKey(input, output)
    if (!key) continue
    if (key.startsWith("sk-rr-mgmt-")) {
      output.write(c.red("That is a management key. Chat needs a runtime key (sk-rr-v1-...).\n\n"))
      continue
    }
    if (!key.startsWith("sk-rr-")) output.write(c.yellow("The key does not look like a Rapid Router key; trying it anyway.\n"))
    const save = await pick(input, output, "Save the key on this computer?", [
      { label: "Yes, save it", hint: configPath() },
      { label: "No, this session only" },
    ])
    if (save === 0) {
      updateConfig({ apiKey: key })
      output.write(`${c.accent(glyph.ok)} ${c.dim("Saved (file mode 0600). RAPIDROUTER_API_KEY takes precedence when set.")}\n`)
    } else output.write(c.dim("Not saved; using it for this session only.\n"))
    return key
  }
}
