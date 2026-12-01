const on = process.stdout.isTTY && !process.env.NO_COLOR
const w = (a: number, b: number) => (s: string) => (on ? `\x1b[${a}m${s}\x1b[${b}m` : s)
export const c = {
  bold: w(1, 22),
  dim: w(2, 22),
  red: w(31, 39),
  green: w(32, 39),
  yellow: w(33, 39),
  cyan: w(36, 39),
  magenta: w(35, 39),
}

const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
export function spinner(label: string): () => void {
  if (!process.stderr.isTTY) return () => {}
  let i = 0
  const t = setInterval(() => process.stderr.write(`\r${c.dim(frames[i++ % frames.length] + " " + label)}`), 90)
  return () => {
    clearInterval(t)
    process.stderr.write("\r\x1b[2K")
  }
}

export function trunc(s: string, n: number): string {
  const one = s.replace(/\s+/g, " ").trim()
  return one.length > n ? one.slice(0, n - 1) + "…" : one
}

export const usd = (n: number) => "$" + (n < 0.01 ? n.toFixed(5) : n.toFixed(4))
