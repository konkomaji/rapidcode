/**
 * Compact line diff for approval prompts: common prefix and suffix are trimmed, the changed middle is
 * shown as - / + lines with a little context. Not a minimal diff, but exact about what changes.
 */
export function lineDiff(before: string, after: string, opts: { context?: number; maxLines?: number } = {}): string {
  if (before === after) return "  (no change)"
  const ctx = opts.context ?? 2
  const max = opts.maxLines ?? 40
  const lines = (s: string) => {
    if (s === "") return []
    const l = s.replace(/\r\n/g, "\n").split("\n")
    if (l[l.length - 1] === "") l.pop()
    return l
  }
  const a = lines(before)
  const b = lines(after)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const out: string[] = []
  if (start === endA && start === endB) return "  (only the final newline or line endings change)"
  const from = Math.max(0, start - ctx)
  if (from > 0) out.push(`  @@ line ${from + 1}`)
  for (let i = from; i < start; i++) out.push(`  ${a[i]}`)
  for (let i = start; i < endA; i++) out.push(`- ${a[i]}`)
  for (let i = start; i < endB; i++) out.push(`+ ${b[i]}`)
  for (let i = endA; i < Math.min(a.length, endA + ctx); i++) out.push(`  ${a[i]}`)
  if (out.length > max) {
    const hidden = out.length - max
    return [...out.slice(0, max), `  … ${hidden} more line${hidden === 1 ? "" : "s"}`].join("\n")
  }
  return out.join("\n")
}
