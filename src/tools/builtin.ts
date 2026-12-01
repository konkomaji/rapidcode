import fs from "node:fs"
import path from "node:path"
import { spawn } from "node:child_process"
import { trunc } from "../tui/ui.js"

function fn(name: string, description: string, properties: Record<string, unknown>, required: string[]) {
  return { type: "function", function: { name, description, parameters: { type: "object", properties, required } } }
}

export const TOOLS = [
  fn(
    "read_file",
    "Read a text file. Returns numbered lines. Use offset (1-based line) and limit for large files.",
    { path: { type: "string" }, offset: { type: "integer" }, limit: { type: "integer" } },
    ["path"],
  ),
  fn(
    "write_file",
    "Create or overwrite a file with the given content. Parent folders are created.",
    { path: { type: "string" }, content: { type: "string" } },
    ["path", "content"],
  ),
  fn(
    "edit_file",
    "Replace old_string with new_string in a file. old_string must match exactly once unless replace_all is true.",
    {
      path: { type: "string" },
      old_string: { type: "string" },
      new_string: { type: "string" },
      replace_all: { type: "boolean" },
    },
    ["path", "old_string", "new_string"],
  ),
  fn(
    "list_files",
    "List files under a folder, skipping node_modules and .git. Optional glob such as src/**/*.ts.",
    { path: { type: "string" }, pattern: { type: "string" } },
    [],
  ),
  fn(
    "grep",
    "Search file contents with a regular expression. Returns file:line:text.",
    { pattern: { type: "string" }, path: { type: "string" }, ignore_case: { type: "boolean" } },
    ["pattern"],
  ),
  fn("bash", "Run a shell command in the current folder and return its output. 120 second timeout.", { command: { type: "string" } }, [
    "command",
  ]),
]

export type ToolArgs = Record<string, any>

const SKIP = new Set(["node_modules", ".git", "dist", ".next", "__pycache__", ".venv", "rapidcode-output"])
const MAX_OUT = 30000

export const needsApproval = (name: string) => ["write_file", "edit_file", "bash"].includes(name)

export function describeCall(name: string, a: ToolArgs): { summary: string; detail?: string } {
  switch (name) {
    case "bash":
      return { summary: `bash: ${trunc(String(a.command ?? ""), 120)}` }
    case "write_file":
      return { summary: `write ${a.path}`, detail: trunc(String(a.content ?? ""), 300) }
    case "edit_file":
      return {
        summary: `edit ${a.path}`,
        detail: `- ${trunc(String(a.old_string ?? ""), 150)}\n+ ${trunc(String(a.new_string ?? ""), 150)}`,
      }
    default: {
      const first = Object.values(a)[0]
      return { summary: `${name}(${trunc(String(first ?? ""), 80)})` }
    }
  }
}

function clip(s: string): string {
  return s.length > MAX_OUT ? s.slice(0, MAX_OUT) + `\n[truncated, ${s.length - MAX_OUT} more characters]` : s
}

function* walk(dir: string, root: string): Generator<string> {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (SKIP.has(e.name)) continue
    const full = path.join(dir, e.name)
    if (e.isDirectory()) yield* walk(full, root)
    else if (e.isFile()) yield path.relative(root, full).split(path.sep).join("/")
  }
}

function globToRegex(g: string): RegExp {
  let r = ""
  for (let i = 0; i < g.length; i++) {
    const ch = g[i]
    if (ch === "*" && g[i + 1] === "*") {
      r += ".*"
      i++
      if (g[i + 1] === "/") i++
    } else if (ch === "*") r += "[^/]*"
    else if (ch === "?") r += "[^/]"
    else r += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&")
  }
  return new RegExp("^" + r + "$")
}

function sh(cmd: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve) => {
    const win = process.platform === "win32"
    const child = win
      ? spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd])
      : spawn("/bin/sh", ["-c", cmd])
    let out = ""
    const add = (d: Buffer) => {
      if (out.length < 80000) out += d.toString()
    }
    child.stdout.on("data", add)
    child.stderr.on("data", add)
    child.stdin.end()
    const timer = setTimeout(() => {
      child.kill()
      out += "\n[timed out after 120s]"
    }, 120000)
    signal?.addEventListener("abort", () => child.kill())
    child.on("error", (e) => {
      clearTimeout(timer)
      resolve("Error: " + e.message)
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve(clip(out) + (code ? `\n[exit code ${code}]` : ""))
    })
  })
}

export async function runTool(name: string, a: ToolArgs, signal?: AbortSignal): Promise<string> {
  try {
    switch (name) {
      case "read_file": {
        const text = fs.readFileSync(path.resolve(a.path), "utf8")
        const lines = text.split("\n")
        const off = Math.max(0, (a.offset ?? 1) - 1)
        const lim = a.limit ?? 2000
        const body = lines
          .slice(off, off + lim)
          .map((l, i) => `${String(off + i + 1).padStart(6)}\t${l}`)
          .join("\n")
        return clip(body || "(empty file)")
      }
      case "write_file": {
        const p = path.resolve(a.path)
        fs.mkdirSync(path.dirname(p), { recursive: true })
        fs.writeFileSync(p, String(a.content ?? ""))
        return `Wrote ${Buffer.byteLength(String(a.content ?? ""))} bytes to ${a.path}`
      }
      case "edit_file": {
        const p = path.resolve(a.path)
        const text = fs.readFileSync(p, "utf8")
        const oldS = String(a.old_string)
        if (!oldS) return "Error: old_string is empty"
        const n = text.split(oldS).length - 1
        if (n === 0) return "Error: old_string not found in file"
        if (n > 1 && !a.replace_all) return `Error: old_string matches ${n} times; add context or set replace_all`
        fs.writeFileSync(p, text.split(oldS).join(String(a.new_string)))
        return `Edited ${a.path} (${n} replacement${n > 1 ? "s" : ""})`
      }
      case "list_files": {
        const root = path.resolve(a.path || ".")
        const re = a.pattern ? globToRegex(String(a.pattern)) : null
        const out: string[] = []
        for (const f of walk(root, root)) {
          if (re && !re.test(f)) continue
          out.push(f)
          if (out.length >= 500) {
            out.push("[stopped at 500 files]")
            break
          }
        }
        return out.join("\n") || "(no files)"
      }
      case "grep": {
        const re = new RegExp(String(a.pattern), a.ignore_case ? "i" : "")
        const root = path.resolve(a.path || ".")
        const single = fs.existsSync(root) && fs.statSync(root).isFile()
        const files = single ? [path.basename(root)] : [...walk(root, root)]
        const base = single ? path.dirname(root) : root
        const out: string[] = []
        for (const f of files) {
          const full = path.join(base, f)
          let buf: Buffer
          try {
            if (fs.statSync(full).size > 1_000_000) continue
            buf = fs.readFileSync(full)
          } catch {
            continue
          }
          if (buf.subarray(0, 1000).includes(0)) continue
          const lines = buf.toString("utf8").split("\n")
          for (let i = 0; i < lines.length; i++) {
            if (re.test(lines[i])) {
              out.push(`${f}:${i + 1}:${lines[i].slice(0, 300)}`)
              if (out.length >= 200) return out.join("\n") + "\n[stopped at 200 matches]"
            }
          }
        }
        return out.join("\n") || "(no matches)"
      }
      case "bash":
        return await sh(String(a.command), signal)
      default:
        return `Error: unknown tool ${name}`
    }
  } catch (e) {
    return "Error: " + (e instanceof Error ? e.message : String(e))
  }
}
