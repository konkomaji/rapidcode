import fs from "node:fs"
import path from "node:path"
import { home } from "../core/config.js"

/** A slash command written as a Markdown prompt template. */
export interface CustomCommand {
  name: string
  description: string
  template: string
  file: string
  scope: "project" | "user"
}

const NAME = /^[a-z0-9][a-z0-9_-]*(:[a-z0-9][a-z0-9_-]*)*$/
const MAX_FILE = 32_000

/** Split optional `---` frontmatter (simple `key: value` lines) from the body. */
export function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const text = raw.replace(/^﻿/, "").replace(/\r\n/g, "\n")
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(text)
  if (!m) return { meta: {}, body: text }
  const meta: Record<string, string> = {}
  for (const line of m[1].split("\n")) {
    const kv = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line.trim())
    if (kv) meta[kv[1].toLowerCase()] = kv[2].replace(/^["']|["']$/g, "")
  }
  return { meta, body: text.slice(m[0].length) }
}

function scan(dir: string, scope: CustomCommand["scope"], out: Map<string, CustomCommand>, prefix = "", depth = 0): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, e.name)
    if (e.isDirectory() && depth < 3) scan(full, scope, out, `${prefix}${e.name.toLowerCase()}:`, depth + 1)
    if (!e.isFile() || !e.name.toLowerCase().endsWith(".md")) continue
    const name = prefix + e.name.slice(0, -3).toLowerCase()
    if (!NAME.test(name)) continue
    let raw: string
    try {
      if (fs.statSync(full).size > MAX_FILE) continue
      raw = fs.readFileSync(full, "utf8")
    } catch {
      continue
    }
    const { meta, body } = parseFrontmatter(raw)
    if (!body.trim()) continue
    const first = body.split("\n").find((l) => l.trim())?.replace(/^#+\s*/, "").trim() ?? ""
    const description = meta.description || (first.length > 60 ? first.slice(0, 59) + "…" : first)
    out.set(name, { name, description, template: body.trim(), file: full, scope })
  }
}

/** Commands from ~/.rapidcode/commands and ./.rapidcode/commands; a project command wins over a user one of the same name. */
export function loadCustomCommands(cwd: string): CustomCommand[] {
  const out = new Map<string, CustomCommand>()
  scan(path.join(home(), "commands"), "user", out)
  scan(path.join(cwd, ".rapidcode", "commands"), "project", out)
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** Split arguments on spaces, keeping "double" or 'single' quoted groups together. */
export function splitArgs(s: string): string[] {
  const out: string[] = []
  for (const m of s.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

/** Fill $ARGUMENTS and $1..$9. Arguments are appended when the template uses neither. */
export function expandTemplate(template: string, args: string): string {
  const list = splitArgs(args)
  const uses = /\$ARGUMENTS|\$[1-9]/.test(template)
  const text = template.replace(/\$ARGUMENTS/g, args.trim()).replace(/\$([1-9])/g, (_, n) => list[Number(n) - 1] ?? "")
  return !uses && args.trim() ? `${text}\n\n${args.trim()}` : text
}
