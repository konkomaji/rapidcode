/** Tool contract (docs/blueprint/03-agent-loop-and-tools.md). The permission gate decides; tools only declare risk. */

export type Risk = "read" | "write" | "exec" | "network"

export interface JsonSchema {
  type?: "object" | "string" | "integer" | "number" | "boolean" | "array"
  description?: string
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  enum?: unknown[]
}

export interface ToolContext {
  cwd: string
  signal: AbortSignal
  /** Ask the user a question (ask_user). Undefined in headless runs. */
  ask?: (question: string) => Promise<string | null>
  /** Show the model's task list (todo). */
  showTodos?: (items: TodoItem[]) => void
}

export interface TodoItem {
  text: string
  status: "pending" | "in_progress" | "done"
}

export interface ToolResult {
  content: string
  isError?: boolean
  /** Short line for the terminal; content goes to the model. */
  display?: string
  /** For file changes: the diff (lineDiff format), shown in the terminal after the change; never sent to the model. */
  diff?: string
}

export interface Tool {
  name: string
  description: string
  schema: JsonSchema
  /** JSON Schema sent to the model as is (MCP tools); `schema` then only checks the basics. */
  rawSchema?: Record<string, unknown>
  risk: Risk
  /** Files this call would touch, for workspace and rule checks. */
  paths?(args: Record<string, unknown>, cwd: string): string[]
  /** One-line summary and optional diff shown in the approval prompt. */
  describe?(args: Record<string, unknown>, cwd: string): { summary: string; detail?: string }
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>
}

export const MAX_TOOL_OUTPUT = 30_000

export function clip(s: string, max = MAX_TOOL_OUTPUT): string {
  return s.length > max ? s.slice(0, max) + `\n[truncated: ${s.length - max} more characters. Ask for a narrower range to see more.]` : s
}

export function errorResult(msg: string): ToolResult {
  return { content: "Error: " + msg, isError: true }
}

/** Parse the model's argument string. Empty means {}. */
export function parseToolArgs(raw: string): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  const s = raw.trim()
  if (!s) return { ok: true, args: {} }
  try {
    const v = JSON.parse(s)
    if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, error: "arguments must be a JSON object" }
    return { ok: true, args: v as Record<string, unknown> }
  } catch (e) {
    return { ok: false, error: `arguments are not valid JSON (${(e as Error).message})` }
  }
}

function typeOk(t: JsonSchema["type"], v: unknown): boolean {
  switch (t) {
    case undefined:
      return true
    case "string":
      return typeof v === "string"
    case "integer":
      return typeof v === "number" && Number.isInteger(v)
    case "number":
      return typeof v === "number" && Number.isFinite(v)
    case "boolean":
      return typeof v === "boolean"
    case "array":
      return Array.isArray(v)
    case "object":
      return !!v && typeof v === "object" && !Array.isArray(v)
  }
}

/** Small JSON-schema subset: type, required, properties, items, enum. Returns model-readable errors. */
export function validate(schema: JsonSchema, value: unknown, at = "arguments"): string[] {
  const errs: string[] = []
  if (!typeOk(schema.type, value)) {
    errs.push(`${at} must be ${schema.type === "integer" ? "an integer" : `a ${schema.type}`}`)
    return errs
  }
  if (schema.enum && !schema.enum.includes(value)) errs.push(`${at} must be one of ${schema.enum.map((x) => JSON.stringify(x)).join(", ")}`)
  if (schema.type === "object" && value && typeof value === "object") {
    const obj = value as Record<string, unknown>
    for (const r of schema.required ?? []) if (obj[r] === undefined || obj[r] === null) errs.push(`missing required "${r}"`)
    for (const [k, sub] of Object.entries(schema.properties ?? {})) {
      if (obj[k] !== undefined && obj[k] !== null) errs.push(...validate(sub, obj[k], `"${k}"`))
    }
  }
  if (schema.type === "array" && schema.items && Array.isArray(value)) value.forEach((v, i) => errs.push(...validate(schema.items!, v, `${at}[${i}]`)))
  return errs
}

/** OpenAI-style tool definitions, sorted by name so the request prefix never changes between turns. */
export function toolDefinitions(tools: Tool[]): unknown[] {
  return [...tools]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.rawSchema ?? t.schema } }))
}
