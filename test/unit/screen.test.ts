import { test } from "node:test"
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import { Screen, type ScreenOpts } from "../../src/tui/screen.js"
import { diffRows, spinner, strWidth, truncWidth, wrapWidth } from "../../src/tui/ui.js"

/** Just enough of a VT100 to check what the user would see: CSI A/B/C/G/H/J/K, CR, LF (no implied CR), scrolling. */
class VT {
  screen: string[][] = [[]]
  scrollback: string[] = []
  row = 0
  col = 0
  constructor(
    public cols: number,
    public rows: number,
  ) {}

  private line(): string[] {
    while (this.screen.length <= this.row) this.screen.push([])
    return this.screen[this.row]
  }

  feed(s: string): void {
    let i = 0
    while (i < s.length) {
      if (s[i] === "\x1b") {
        const m = /^\x1b\[([0-9;?]*)([A-Za-z~])/.exec(s.slice(i))
        if (!m) {
          i++
          continue
        }
        i += m[0].length
        const n = Number.parseInt(m[1] || "1", 10) || 1
        switch (m[2]) {
          case "A":
            this.row = Math.max(0, this.row - n)
            break
          case "B":
            this.row = Math.min(this.rows - 1, this.row + n)
            break
          case "C":
            this.col = Math.min(this.cols - 1, this.col + n)
            break
          case "G":
            this.col = n - 1
            break
          case "H":
            this.row = this.col = 0
            break
          case "J":
            if (m[1] === "2") this.screen = [[]]
            else {
              this.line().length = Math.min(this.line().length, this.col)
              this.screen.length = this.row + 1
            }
            break
          case "K":
            this.line().length = Math.min(this.line().length, this.col)
            break
        }
        continue
      }
      const ch = String.fromCodePoint(s.codePointAt(i)!)
      i += ch.length
      if (ch === "\r") this.col = 0
      else if (ch === "\n") {
        this.row++
        if (this.row >= this.rows) {
          this.scrollback.push(this.screen.shift()!.join("").trimEnd())
          this.row = this.rows - 1
        }
        this.line()
      } else {
        if (this.col >= this.cols) {
          this.col = 0
          this.feed("\n")
        }
        const l = this.line()
        while (l.length < this.col) l.push(" ")
        l[this.col++] = ch
      }
    }
  }

  text(): string {
    return [...this.scrollback, ...this.screen.map((l) => l.join("").trimEnd())].join("\n").replace(/\n+$/, "")
  }
}

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms))
const count = (hay: string, needle: string) => hay.split(needle).length - 1

function setup(extra: Partial<ScreenOpts> = {}) {
  const vt = new VT(60, 20)
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => input }) as unknown as NodeJS.ReadStream & PassThrough
  const output = Object.assign(new EventEmitter(), {
    columns: 61,
    rows: 20,
    isTTY: true,
    write: (s: string | Uint8Array) => {
      vt.feed(typeof s === "string" ? s : Buffer.from(s).toString())
      return true
    },
  }) as unknown as NodeJS.WriteStream
  let interrupts = 0
  let busy = false
  const screen = new Screen({
    input,
    output,
    status: () => "mock/a · ₹1,234.50 · $0.00",
    commands: () => [
      { name: "model", hint: "switch model" },
      { name: "models", hint: "list the catalog" },
      { name: "cost", hint: "session spend" },
    ],
    onInterrupt: () => interrupts++,
    busy: () => busy,
    ...extra,
  })
  screen.start()
  const keys = async (s: string) => {
    input.write(s)
    await tick()
  }
  return { vt, screen, input, output, keys, interrupts: () => interrupts, setBusy: (b: boolean) => (busy = b) }
}

test("width helpers: wide and combining characters, colour codes ignored", () => {
  assert.equal(strWidth("abc"), 3)
  assert.equal(strWidth("\x1b[36mabc\x1b[39m"), 3)
  assert.equal(strWidth("日本"), 4)
  assert.equal(strWidth("नमस्ते"), 4, "Devanagari vowel signs and virama take no column of their own")
  assert.equal(strWidth(truncWidth("abcdefghij", 5)), 5)
  assert.deepEqual(wrapWidth("abcdef", 4), ["abcd", "ef"])
  assert.deepEqual(wrapWidth("日本語", 4), ["日本", "語"])
})

test("streamed text: whole lines go to scrollback once, the unfinished line stays live, close clears the box", async () => {
  const { vt, screen, output } = setup()
  const orig = output.write
  await tick()
  assert.match(vt.text(), /─{20}[\s\S]*mock\/a · ₹1,234\.50/)
  screen.write("hello ")
  await tick()
  screen.write("world\nsecond line")
  await tick()
  screen.write(" partial")
  await tick()
  let t = vt.text()
  assert.equal(count(t, "hello world"), 1)
  assert.equal(count(t, "second line partial"), 1)
  assert.ok(t.indexOf("second line partial") < t.indexOf("────"), "the live line sits above the box")
  screen.write(" done\n")
  output.write("through stdout\n")
  process.stderr.write("through stderr\n")
  await tick()
  t = vt.text()
  assert.equal(count(t, "second line partial done"), 1)
  assert.equal(count(t, "through stdout"), 1)
  assert.equal(count(t, "through stderr"), 1)
  screen.close()
  t = vt.text()
  assert.equal(count(t, "────"), 0, "no box left behind")
  assert.equal(count(t, "₹1,234.50"), 0, "no status bar left behind")
  assert.equal(t.trim().split("\n").filter((l) => l).join("|"), "hello world|second line partial done|through stdout|through stderr")
  assert.notEqual(output.write, orig, "stdout is restored to its own writer")
})

test("editing: cursor moves, history, Ctrl+W, backslash continuation, echo into the transcript", async () => {
  const { vt, screen, keys } = setup()
  let p = screen.next("ignored > ", true)
  await keys("helo\x1b[Dl\r")
  assert.equal(await p, "hello")
  assert.match(vt.text(), /› hello/)

  p = screen.next("", true)
  await keys("\x1b[A")
  await keys("\r")
  assert.equal(await p, "hello", "up arrow recalls the last line")

  p = screen.next("", true)
  await keys("one two\x17three\r")
  assert.equal(await p, "one three")

  p = screen.next("", true)
  await keys("first\\\r")
  await keys("second\r")
  assert.equal(await p, "first\nsecond")
  screen.close()
})

test("slash menu: filters, arrows select, Enter runs the selection, Tab completes", async () => {
  const { vt, screen, keys } = setup()
  let p = screen.next("", true)
  await keys("/mo")
  assert.match(vt.text(), /› \/model +switch model/)
  assert.match(vt.text(), /\/models +list the catalog/)
  assert.doesNotMatch(vt.text(), /\/cost/)
  await keys("\x1b[B\r")
  assert.equal(await p, "/models")

  p = screen.next("", true)
  await keys("/co\t")
  await keys("x\r")
  assert.equal(await p, "/cost x")
  screen.close()
})

test("paste keeps newlines in one message; questions show their label; type-ahead is queued", async () => {
  const { vt, screen, keys } = setup()
  let p = screen.next("", true)
  await keys("\x1b[200~line a\rline b\x1b[201~\r")
  assert.equal(await p, "line a\nline b")

  p = screen.next("  allow? [Y]es / [n]o: ")
  await tick()
  assert.match(vt.text(), /allow\? \[Y\]es \/ \[n\]o:\n[╭┌]─/)
  await keys("y\r")
  assert.equal(await p, "y")
  assert.match(vt.text(), /allow\? \[Y\]es \/ \[n\]o: y/)

  await keys("later\r")
  assert.match(vt.text(), /queued: later/)
  assert.equal(await screen.next("", true), "later")
  screen.close()
})

test("Ctrl+C and Esc while busy interrupt; Ctrl+D on an empty line ends input; spinners use the activity line", async () => {
  const s = setup()
  await s.keys("\x03")
  assert.equal(s.interrupts(), 1)
  s.setBusy(true)
  await s.keys("\x1b")
  await tick(600)
  assert.equal(s.interrupts(), 2)
  s.setBusy(false)

  const stop = spinner("thinking")
  await tick(120)
  assert.match(s.vt.text(), /thinking… \(\ds · esc to interrupt\)/)
  stop()
  await tick()
  assert.doesNotMatch(s.vt.text(), /thinking/)

  const p = s.screen.next("", true)
  await s.keys("\x04")
  assert.equal(await p, null)
  assert.equal(s.screen.closed, true)
})

test("dialog: arrows and Enter pick, numbers and letters pick, Esc gives the esc key; the answer is echoed", async () => {
  const { vt, screen, keys } = setup()
  const spec = { title: "Run this command?", lines: ["npm test"], choices: [{ key: "y", label: "Yes" }, { key: "a", label: "Yes, and don't ask again", hint: "bash(npm test)" }, { key: "n", label: "No" }], def: 0, escKey: "n" }
  let p = screen.choose(spec)
  await tick()
  const t = vt.text()
  assert.match(t, /Run this command\?/)
  assert.match(t, /[›>] 1\. Yes +│/)
  assert.match(t, /2\. Yes, and don't ask again {2}bash\(npm test\)/)
  assert.match(t, /esc no/)
  await keys("\x1b[B\x1b[B\x1b[A\r")
  assert.equal(await p, "a")
  assert.match(vt.text(), /Run this command\? Yes, and don't ask again/)

  p = screen.choose(spec)
  await keys("3")
  assert.equal(await p, "n")
  p = screen.choose(spec)
  await keys("A")
  assert.equal(await p, "a")
  p = screen.choose(spec)
  await keys("\x1b")
  await tick(120)
  assert.equal(await p, "n")
  // typing during a dialog does not leak into the input box
  p = screen.choose(spec)
  await keys("zz\r")
  assert.equal(await p, "y")
  assert.equal(screen.hasText(), false)
  screen.close()
})

test("diff rows: line numbers follow the hunk header; removed and added lines are marked", () => {
  const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").trimEnd()
  const rows = diffRows("  @@ line 11\n  a\n- b\n+ B\n+ C\n  d", 30).map(strip)
  assert.deepEqual(rows, ["   @@ line 11", "11   a", "12 - b", "12 + B", "13 + C", "14   d"])
})
