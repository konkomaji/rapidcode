import fs from "node:fs"
import path from "node:path"
import { home } from "../core/config.js"
import { buildSystemPrompt } from "../agent/loop.js"
import { SYSTEM_PROMPT } from "../agent/turn.js"

/** File names read as project instructions, in order of preference within one folder. */
export const INSTRUCTION_NAMES = ["RAPIDCODE.md", "AGENTS.md"]
const MAX_FILE = 20_000
const MAX_TOTAL = 40_000

export interface InstructionFile {
  path: string
  scope: "user" | "project"
  text: string
  bytes: number
  truncated: boolean
}

function read(file: string, scope: InstructionFile["scope"]): InstructionFile | undefined {
  try {
    const st = fs.statSync(file)
    if (!st.isFile()) return undefined
    const raw = fs.readFileSync(file, "utf8").replace(/^﻿/, "")
    const truncated = raw.length > MAX_FILE
    const text = (truncated ? raw.slice(0, MAX_FILE) : raw).trim()
    return text ? { path: file, scope, text, bytes: st.size, truncated } : undefined
  } catch {
    return undefined
  }
}

/** Folders from the project root (the nearest one holding .git, else cwd) down to cwd. */
function projectDirs(cwd: string): string[] {
  const dirs: string[] = []
  let d = path.resolve(cwd)
  for (;;) {
    dirs.unshift(d)
    if (fs.existsSync(path.join(d, ".git"))) return dirs
    const up = path.dirname(d)
    if (up === d) return [path.resolve(cwd)]
    d = up
  }
}

/**
 * Instructions the model gets in its system prompt: ~/.rapidcode/RAPIDCODE.md, then RAPIDCODE.md (or
 * AGENTS.md) in each folder from the project root down to cwd. Outer files come first, so nearer ones
 * read as more specific. Each file is capped at 20 KB and the whole set at 40 KB.
 */
export function loadInstructions(cwd: string): InstructionFile[] {
  const out: InstructionFile[] = []
  const user = read(path.join(home(), "RAPIDCODE.md"), "user")
  if (user) out.push(user)
  for (const d of projectDirs(cwd)) {
    for (const name of INSTRUCTION_NAMES) {
      const f = read(path.join(d, name), "project")
      if (f) {
        out.push(f)
        break
      }
    }
  }
  let total = 0
  return out.filter((f) => (total += f.text.length) <= MAX_TOTAL)
}

/** The block appended to the system prompt; empty when there are no files. */
export function instructionsBlock(files: InstructionFile[], cwd: string): string {
  if (!files.length) return ""
  const parts = [
    "Instructions from the user and this project (follow them unless they conflict with the user's requests or the safety rules above):",
  ]
  for (const f of files) {
    const where = f.scope === "user" ? "~/.rapidcode/RAPIDCODE.md" : path.relative(cwd, f.path) || path.basename(f.path)
    parts.push(`--- ${where.replace(/\\/g, "/")}${f.truncated ? " (cut at 20 KB)" : ""} ---`, f.text)
  }
  return parts.join("\n")
}

/** Append one note to ./RAPIDCODE.md, creating it when missing. Returns the file. */
export function addNote(cwd: string, note: string): string {
  const file = path.join(cwd, "RAPIDCODE.md")
  let body = ""
  try {
    body = fs.readFileSync(file, "utf8")
  } catch {
    body = "# Project notes for RapidCode\n"
  }
  const sep = body.endsWith("\n") ? "" : "\n"
  fs.writeFileSync(file, `${body}${sep}- ${note.trim().replace(/\s*\n\s*/g, " ")}\n`)
  return file
}

export const INIT_TEMPLATE = `# Project notes for RapidCode

RapidCode reads this file into every session in this folder. Keep it short and factual.

## What this project is

## Commands
- Install:
- Build:
- Test:
- Lint:

## Layout

## Conventions

## Things to avoid
`

export const INIT_PROMPT = `Create RAPIDCODE.md in the project root: the notes a new engineer (or coding agent) needs before changing this project.

Explore first: read the README, the package or build manifest, CI config and a few representative source files. Then write RAPIDCODE.md with these sections, each a few lines:
- What this project is (one paragraph)
- Commands: install, build, test (including one test), lint, run. Copy exact commands from the project; do not invent any.
- Layout: the main folders and what lives in each
- Conventions: code style, naming, error handling, test patterns, commit rules that the project actually follows
- Things to avoid: generated files, secrets, slow or destructive commands

Keep it under 120 lines. Only write what you verified in the files. If RAPIDCODE.md already exists, improve it instead of replacing what is still correct. Use write_file or edit_file for the file.`

/** The full system prompt: base rules and environment, instruction files, SessionStart notes. */
export function composeSystem(cwd: string, toolsOn: boolean, hookContext = ""): { system: string; files: InstructionFile[] } {
  const files = loadInstructions(cwd)
  const extra = [instructionsBlock(files, cwd)]
  if (hookContext) extra.push(`Notes from the user's SessionStart hooks:\n${hookContext}`)
  const system = toolsOn ? buildSystemPrompt({ cwd, toolsEnabled: true, extra }) : [SYSTEM_PROMPT, ...extra.filter(Boolean)].join("\n\n")
  return { system, files }
}
