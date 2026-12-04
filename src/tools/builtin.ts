import fs from "node:fs"
import path from "node:path"
import { spawn } from "node:child_process"
import { clip, errorResult, type TodoItem, type Tool, type ToolResult } from "./registry.js"
import { lineDiff } from "./diff.js"

const SKIP = new Set(["node_modules", ".git", "dist", ".next", "__pycache__", ".venv", "rapidcode-output"])
const str = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v))
const one = (s: string, n: number) => {
  const x = s.replace(/\s+/g, " ").trim()
  return x.length > n ? x.slice(0, n - 1) + "…" : x
}

export function resolveIn(cwd: string, p: unknown): string {
  return path.resolve(cwd, str(p) || ".")
}

function rel(cwd: string, abs: string): string {
  const r = path.relative(cwd, abs)
  return (r || ".").split(path.sep).join("/")
}

function* walk(dir: string, root: string): Generator<string> {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const e of entries) {
    if (SKIP.has(e.name)) continue
    const full = path.join(dir, e.name)
    if (e.isDirectory()) yield* walk(full, root)
    else if (e.isFile()) yield path.relative(root, full).split(path.sep).join("/")
  }
}

export function globToRegex(g: string, ignoreCase = false): RegExp {
  let r = ""
  for (let i = 0; i < g.length; i++) {
    const ch = g[i]
    if (ch === "*" && g[i + 1] === "*") {
      i++
      if (g[i + 1] === "/") {
        i++
        r += "(?:.*/)?"
      } else r += ".*"
    } else if (ch === "*") r += "[^/]*"
    else if (ch === "?") r += "[^/]"
    else r += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&")
  }
  return new RegExp("^" + r + "$", ignoreCase ? "i" : "")
}

/** Environment for child processes: Rapid Router keys removed so a model-run command cannot read them. */
export function childEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) {
    if (/^RAPIDROUTER_(API|MANAGEMENT)_KEY$/i.test(k)) continue
    if (typeof v === "string" && /sk-rr-/.test(v)) continue
    out[k] = v
  }
  return out
}

function killTree(pid: number | undefined): void {
  if (!pid) return
  try {
    if (process.platform === "win32") spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" }).unref()
    else process.kill(-pid, "SIGKILL")
  } catch {
    /* already gone */
  }
}

/**
 * PowerShell -Command exits 1 for any failure; keep the last native program's own exit code instead,
 * so hooks can return 2 and the model sees real codes.
 */
export function psExitCode(cmd: string): string {
  return `${cmd}\n$__ok = $?; if ($__ok) { exit 0 } elseif ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 }`
}

export interface ShellResult {
  /** stdout and stderr interleaved, as a terminal would show them. */
  out: string
  stdout: string
  stderr: string
  code: number | null
  timedOut: boolean
  aborted: boolean
}

export function runShell(
  cmd: string,
  opts: { cwd: string; signal?: AbortSignal; timeoutMs: number; input?: string; env?: Record<string, string> },
): Promise<ShellResult> {
  return new Promise((resolve) => {
    const win = process.platform === "win32"
    const child = win
      ? spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", psExitCode(cmd)], { cwd: opts.cwd, env: { ...childEnv(), ...opts.env }, windowsHide: true })
      : spawn("/bin/sh", ["-c", cmd], { cwd: opts.cwd, env: { ...childEnv(), ...opts.env }, detached: true })
    let out = ""
    let stdout = ""
    let stderr = ""
    let timedOut = false
    let aborted = false
    const add = (d: Buffer) => {
      if (out.length < 200_000) out += d.toString()
    }
    child.stdout?.on("data", (d: Buffer) => {
      add(d)
      if (stdout.length < 200_000) stdout += d.toString()
    })
    child.stderr?.on("data", (d: Buffer) => {
      add(d)
      if (stderr.length < 200_000) stderr += d.toString()
    })
    child.stdin?.on("error", () => {})
    child.stdin?.end(opts.input ?? "")
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child.pid)
    }, opts.timeoutMs)
    const onAbort = () => {
      aborted = true
      killTree(child.pid)
    }
    if (opts.signal?.aborted) onAbort()
    opts.signal?.addEventListener("abort", onAbort, { once: true })
    const done = (code: number | null, extra = "") => {
      clearTimeout(timer)
      opts.signal?.removeEventListener("abort", onAbort)
      resolve({ out: out + extra, stdout, stderr: stderr + extra, code, timedOut, aborted })
    }
    child.on("error", (e) => done(null, `\n${e.message}`))
    child.on("close", (code) => done(code))
  })
}

const readFile: Tool = {
  name: "read_file",
  risk: "read",
  description: "Read a text file. Returns numbered lines. Use offset (1-based line) and limit to page through large files.",
  schema: {
    type: "object",
    properties: { path: { type: "string" }, offset: { type: "integer" }, limit: { type: "integer" } },
    required: ["path"],
  },
  paths: (a, cwd) => [resolveIn(cwd, a.path)],
  describe: (a) => ({ summary: `read ${str(a.path)}` }),
  async run(a, ctx) {
    const p = resolveIn(ctx.cwd, a.path)
    const buf = fs.readFileSync(p)
    if (buf.subarray(0, 8000).includes(0)) return errorResult(`${str(a.path)} looks like a binary file`)
    const lines = buf.toString("utf8").split("\n")
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop()
    const off = Math.max(0, Number(a.offset ?? 1) - 1)
    const lim = Math.max(1, Number(a.limit ?? 2000))
    const slice = lines.slice(off, off + lim)
    let body = slice.map((l, i) => `${String(off + i + 1).padStart(6)}\t${l.replace(/\r$/, "")}`).join("\n")
    if (!lines.length || (lines.length === 1 && lines[0] === "")) body = "(empty file)"
    if (off + lim < lines.length) body += `\n[showing lines ${off + 1}-${off + slice.length} of ${lines.length}; use offset to read more]`
    return { content: clip(body), display: `${slice.length} lines` }
  },
}

const writeFile: Tool = {
  name: "write_file",
  risk: "write",
  description: "Create or overwrite a file with the given content. Parent folders are created. Prefer edit_file for changes to existing files.",
  schema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
  paths: (a, cwd) => [resolveIn(cwd, a.path)],
  describe(a, cwd) {
    const p = resolveIn(cwd, a.path)
    const old = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : undefined
    return { summary: `${old === undefined ? "create" : "overwrite"} ${str(a.path)}`, detail: lineDiff(old ?? "", str(a.content)) }
  },
  async run(a, ctx) {
    const p = resolveIn(ctx.cwd, a.path)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    const content = str(a.content)
    const old = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : undefined
    fs.writeFileSync(p, content)
    const diff = lineDiff(old ?? "", content)
    const display = old === undefined ? `Created ${rel(ctx.cwd, p)} (${content.split("\n").length} lines)` : changeLine("Updated", rel(ctx.cwd, p), diff)
    return { content: `Wrote ${Buffer.byteLength(content)} bytes to ${rel(ctx.cwd, p)}`, display, diff }
  },
}

/** "Updated a.ts with 2 additions and 1 removal" from a lineDiff. */
function changeLine(verb: string, file: string, diff: string): string {
  const add = diff.split("\n").filter((l) => l.startsWith("+ ")).length
  const del = diff.split("\n").filter((l) => l.startsWith("- ")).length
  const n = (k: number, w: string) => `${k} ${w}${k === 1 ? "" : "s"}`
  return `${verb} ${file} with ${n(add, "addition")} and ${n(del, "removal")}`
}

/** Find old in text; on a CRLF file, also try old with CRLF line ends. */
function locate(text: string, oldS: string, newS: string): { oldS: string; newS: string; n: number } {
  let n = text.split(oldS).length - 1
  if (n === 0 && text.includes("\r\n") && oldS.includes("\n") && !oldS.includes("\r\n")) {
    const o = oldS.replace(/\n/g, "\r\n")
    const k = text.split(o).length - 1
    if (k > 0) return { oldS: o, newS: newS.replace(/\r?\n/g, "\r\n"), n: k }
  }
  return { oldS, newS, n }
}

const editFile: Tool = {
  name: "edit_file",
  risk: "write",
  description: "Replace old_string with new_string in a file. old_string must match exactly once unless replace_all is true. Include enough surrounding lines to make it unique.",
  schema: {
    type: "object",
    properties: { path: { type: "string" }, old_string: { type: "string" }, new_string: { type: "string" }, replace_all: { type: "boolean" } },
    required: ["path", "old_string", "new_string"],
  },
  paths: (a, cwd) => [resolveIn(cwd, a.path)],
  describe(a, cwd) {
    const p = resolveIn(cwd, a.path)
    try {
      const text = fs.readFileSync(p, "utf8")
      const l = locate(text, str(a.old_string), str(a.new_string))
      if (l.n > 0) {
        const after = a.replace_all ? text.split(l.oldS).join(l.newS) : text.replace(l.oldS, () => l.newS)
        return { summary: `edit ${str(a.path)}`, detail: lineDiff(text, after) }
      }
    } catch {
      /* the run reports the problem */
    }
    return { summary: `edit ${str(a.path)}`, detail: lineDiff(str(a.old_string), str(a.new_string)) }
  },
  async run(a, ctx) {
    const p = resolveIn(ctx.cwd, a.path)
    const text = fs.readFileSync(p, "utf8")
    if (!str(a.old_string)) return errorResult("old_string is empty; use write_file to create a file")
    const l = locate(text, str(a.old_string), str(a.new_string))
    if (l.n === 0) return errorResult(`old_string not found in ${str(a.path)}. Read the file again and copy the text exactly.`)
    if (l.n > 1 && a.replace_all !== true) return errorResult(`old_string matches ${l.n} times in ${str(a.path)}; add surrounding lines to make it unique, or set replace_all`)
    const after = a.replace_all === true ? text.split(l.oldS).join(l.newS) : text.replace(l.oldS, () => l.newS)
    fs.writeFileSync(p, after)
    const diff = lineDiff(text, after)
    return { content: `Edited ${rel(ctx.cwd, p)} (${l.n} replacement${l.n > 1 ? "s" : ""})`, display: changeLine("Updated", rel(ctx.cwd, p), diff), diff }
  },
}

const listFiles: Tool = {
  name: "list_files",
  risk: "read",
  description: "List files under a folder (default: the working folder), skipping node_modules, .git and build output. Optional glob such as src/**/*.ts.",
  schema: { type: "object", properties: { path: { type: "string" }, pattern: { type: "string" } } },
  paths: (a, cwd) => [resolveIn(cwd, a.path)],
  describe: (a) => ({ summary: `list ${str(a.path) || "."}${a.pattern ? ` ${str(a.pattern)}` : ""}` }),
  async run(a, ctx) {
    const root = resolveIn(ctx.cwd, a.path)
    const re = a.pattern ? globToRegex(str(a.pattern), process.platform === "win32") : null
    const out: string[] = []
    for (const f of walk(root, root)) {
      if (re && !re.test(f)) continue
      out.push(f)
      if (out.length >= 500) {
        out.push("[stopped at 500 files; narrow the path or pattern]")
        break
      }
    }
    return { content: out.join("\n") || "(no files)", display: `${Math.min(out.length, 500)} files` }
  },
}

const grep: Tool = {
  name: "grep",
  risk: "read",
  description: "Search file contents with a regular expression. Returns file:line:text. Binary files and files over 1 MB are skipped.",
  schema: { type: "object", properties: { pattern: { type: "string" }, path: { type: "string" }, ignore_case: { type: "boolean" } }, required: ["pattern"] },
  paths: (a, cwd) => [resolveIn(cwd, a.path)],
  describe: (a) => ({ summary: `grep ${one(str(a.pattern), 60)}${a.path ? ` in ${str(a.path)}` : ""}` }),
  async run(a, ctx) {
    let re: RegExp
    try {
      re = new RegExp(str(a.pattern), a.ignore_case ? "i" : "")
    } catch (e) {
      return errorResult(`invalid regular expression: ${(e as Error).message}`)
    }
    const root = resolveIn(ctx.cwd, a.path)
    const single = fs.existsSync(root) && fs.statSync(root).isFile()
    const files = single ? [path.basename(root)] : [...walk(root, root)]
    const base = single ? path.dirname(root) : root
    const out: string[] = []
    for (const f of files) {
      if (ctx.signal.aborted) break
      const full = path.join(base, f)
      let buf: Buffer
      try {
        if (fs.statSync(full).size > 1_000_000) continue
        buf = fs.readFileSync(full)
      } catch {
        continue
      }
      if (buf.subarray(0, 8000).includes(0)) continue
      const lines = buf.toString("utf8").split("\n")
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          out.push(`${f}:${i + 1}:${lines[i].replace(/\r$/, "").slice(0, 300)}`)
          if (out.length >= 200) return { content: out.join("\n") + "\n[stopped at 200 matches; narrow the search]", display: "200+ matches" }
        }
      }
    }
    return { content: out.join("\n") || "(no matches)", display: `${out.length} matches` }
  },
}

export function bashTool(timeoutMs = 120_000): Tool {
  return {
    name: "bash",
    risk: "exec",
    description: `Run a shell command in the working folder and return its output (${process.platform === "win32" ? "PowerShell" : "/bin/sh"}). Timeout ${Math.round(timeoutMs / 1000)} s. No interactive input.`,
    schema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
    describe: (a) => ({ summary: `run: ${one(str(a.command), 160)}` }),
    async run(a, ctx): Promise<ToolResult> {
      const r = await runShell(str(a.command), { cwd: ctx.cwd, signal: ctx.signal, timeoutMs })
      let content = clip(r.out.trimEnd() || "(no output)")
      if (r.timedOut) content += `\n[killed after ${Math.round(timeoutMs / 1000)} s timeout]`
      if (r.aborted) content += "\n[cancelled by user]"
      if (r.code) content += `\n[exit code ${r.code}]`
      return { content, isError: Boolean(r.code) || r.timedOut, display: r.timedOut ? "timed out" : `exit ${r.code ?? "?"}` }
    },
  }
}

const todo: Tool = {
  name: "todo",
  risk: "read",
  description: "Maintain a short visible task list for multi-step work. Send the whole list each time; mark one item in_progress at a time.",
  schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: { type: "object", properties: { text: { type: "string" }, status: { type: "string", enum: ["pending", "in_progress", "done"] } }, required: ["text", "status"] },
      },
    },
    required: ["items"],
  },
  describe: () => ({ summary: "update task list" }),
  async run(a, ctx) {
    const items = (a.items as TodoItem[]) ?? []
    ctx.showTodos?.(items)
    const done = items.filter((i) => i.status === "done").length
    return { content: `Task list updated: ${items.length} items, ${done} done.`, display: `${done}/${items.length} done` }
  },
}

const askUser: Tool = {
  name: "ask_user",
  risk: "read",
  description: "Ask the user a short question when you need a decision or missing information. Do not guess when the answer changes what you do.",
  schema: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
  describe: (a) => ({ summary: `ask: ${one(str(a.question), 100)}` }),
  async run(a, ctx) {
    if (!ctx.ask) return errorResult("no user is available to answer in this mode; proceed with a stated assumption")
    const ans = await ctx.ask(str(a.question))
    return { content: ans?.trim() ? ans.trim() : "(the user gave no answer)" }
  },
}

export function builtinTools(opts: { bashTimeoutMs?: number } = {}): Tool[] {
  return [readFile, listFiles, grep, writeFile, editFile, bashTool(opts.bashTimeoutMs), todo, askUser]
}
