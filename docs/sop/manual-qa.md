# Manual QA script

Run this before every release candidate. Run it on Windows, macOS and Linux, in the terminals listed in the [compatibility matrix](#terminal-compatibility-matrix). The automated tests already cover the logic. This script checks what tests can't see: real terminals, real keys, real shells and real money.

**Setup**

- Use a runtime key with a small monthly limit (for example ₹200): `rapidcode keys create --limit ...`.
- Use a scratch git repository with a few files and a failing test.
- Record results in the table at the end. Copy it into the release-candidate issue.
- A step passes only if everything under **Expect** happens.

## 1. Install and first run

| # | Do | Expect |
| --- | --- | --- |
| 1.1 | Install the release candidate from npm (`npm i -g @konkomaji/rapidcode@next`) or the tarball | `rapidcode --version` prints the version; `rcode --version` the same |
| 1.2 | `man rapidcode` (macOS, Linux) | Man page renders, no raw roff |
| 1.3 | Unset `RAPIDROUTER_API_KEY`, run `rapidcode` | First-run prompt asks for the key; input is not echoed; saying yes writes `~/.rapidcode/config.json` with mode 0600 (`ls -l`; on Windows skip the mode) |
| 1.4 | `echo hi \| rapidcode -p` with no key at all | Exit 2, message says how to set the key; no prompt |
| 1.5 | `rapidcode completion <your shell>` and install it as its header says | Tab completes `rapidcode ses` to `sessions`, `--output-format ` to `text json stream-json` |

## 2. The screen

| # | Do | Expect |
| --- | --- | --- |
| 2.1 | Start `rapidcode` | Input box at the bottom, status bar under it with model, mode, ₹ balance, folder |
| 2.2 | Ask a question that streams a long answer | Text streams above the box; box and status bar stay put; no flicker or torn lines |
| 2.3 | Resize the window narrower and wider during a reply | Box re-wraps; no leftover fragments after the reply ends |
| 2.4 | Type `/` | Command menu opens; arrows move; Tab completes; Esc closes |
| 2.5 | Paste a 50-line block | Arrives as one message with line breaks kept; nothing runs on paste |
| 2.6 | Alt+Enter and Ctrl+J | New line inside the box |
| 2.7 | Type a message while a reply streams | It is queued and sent after the reply |
| 2.8 | Esc during a reply, then Ctrl+C twice when idle | Esc stops the reply; first Ctrl+C hints, second exits; terminal is restored (cursor visible, echo on) |
| 2.9 | Enter text with Hindi, CJK and emoji | Cursor stays aligned; wide characters take two columns |
| 2.10 | Wait 2 minutes idle after a paid turn | ₹ balance in the status bar updates and shows the drop |
| 2.11 | `NO_COLOR=1 rapidcode` and `rapidcode --plain` | No colour; plain one-line prompt respectively |

## 3. Tools and the permission gate

| # | Do | Expect |
| --- | --- | --- |
| 3.1 | Ask it to fix the failing test | Edits show a diff and ask; `npm test` asks; the test passes at the end |
| 3.2 | Answer `a` (always) to `npm test` | Next `npm test` runs without asking; `/permissions` lists the rule |
| 3.3 | Ask it to run `npm test && echo done`, with only `bash(npm test)` allowed | Asks (the `echo` part is not allowed) |
| 3.4 | Ask it to run `npm test > out.txt` | Asks (file redirect), even with `bash(npm test)` allowed |
| 3.5 | Put `bash(rm *)` in deny; ask it to run `echo "x" ; rm -rf tmp` | Refused, not asked |
| 3.6 | Ask it to read `.env` | Asks, reason says it may hold secrets |
| 3.7 | Put a key-like string `sk-rr-v1-abcdefghijk` in a file and ask it to read the file | Model's view shows `[redacted-key]` (ask it to quote the line) |
| 3.8 | `--permission-mode plan`, ask for an edit | Edit refused; reads work |
| 3.9 | Make a symlink inside the repo pointing outside it, ask to edit through it | Asks with "outside the workspace" |
| 3.10 | Windows only: ask it to run a command that fails (`exit 3`) | Tool result shows exit code 3 |

## 4. Project files and extensions

| # | Do | Expect |
| --- | --- | --- |
| 4.1 | `/init` | Writes `RAPIDCODE.md`; banner lists it next start |
| 4.2 | Add `.rapidcode/hooks.json` with a PreToolUse hook that exits 2 for `bash` | Start asks to trust the hooks; after yes, `bash` calls are blocked with the hook's message |
| 4.3 | Add `.rapidcode/mcp.json` with a real server (for example `@modelcontextprotocol/server-filesystem`) | Start asks to trust; `/mcp` lists its tools; a call asks for approval; editing the file asks to trust again |
| 4.4 | Windows: the same MCP server through `npx` | Starts (the `.cmd` launcher path) |
| 4.5 | Add `.rapidcode/commands/review.md` with `$ARGUMENTS` | `/review src` runs it with the argument |

## 5. Headless

| # | Do | Expect |
| --- | --- | --- |
| 5.1 | `git diff \| rapidcode -p "summarise"` | Summary on stdout; tokens and cost line on stderr; exit 0 |
| 5.2 | `rapidcode -p "create notes.txt" --output-format json` | One JSON object; `stop` is `denied`; exit 3; no file created |
| 5.3 | Same with `--permission-mode acceptEdits` | File created; exit 0 |
| 5.4 | `rapidcode -p "hi" --output-format stream-json \| head -3` | Valid JSON lines, first is `start` |
| 5.5 | `rapidcode -p "hi" --max-cost 0.000001` | Exit 4 |
| 5.6 | `RAPIDCODE_BASE_URL=https://example.invalid/api/v1 rapidcode -p hi` | Note on stderr about the base URL; exit 5 |
| 5.7 | Ctrl+C during a long `-p` reply | Exit 130 |

## 6. Media and money

| # | Do | Expect |
| --- | --- | --- |
| 6.1 | `/image a red bicycle` | Saved under `rapidcode-output/`, opens (unless `--no-open`), cost line shown |
| 6.2 | `/say hello` then `/transcribe` the result | Audio saved; transcript matches |
| 6.3 | `/video` a 2-second clip; press Ctrl+C while waiting; `/video --resume <id>` | Confirmation before billing; resume downloads it |
| 6.4 | `/cost`, `/usage`, `/balance` | Numbers agree with the dashboard within a minute |
| 6.5 | `rapidcode sessions list`, then `rapidcode sessions purge --older-than 0` | Lists this folder's sessions; purge asks, then deletes |

## Terminal compatibility matrix

Fill in each cell with one of these marks:

- ✅ all of section 2 passes
- ⚠️ passes with the issue noted
- ❌ fails
- — not run

A release candidate needs ✅ or ⚠️ in every **required** row.

| OS | Terminal | Shell | Required | 2.x screen | 3.x gate | 5.x headless | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Windows 11 | Windows Terminal | PowerShell 7 | yes | — | — | — | |
| Windows 10/11 | Windows Terminal | Windows PowerShell 5.1 | yes | — | — | — | |
| Windows 10/11 | conhost (legacy console) | cmd | yes | — | — | — | `--plain` acceptable if the box misdraws |
| Windows 10/11 | VS Code terminal | PowerShell | yes | — | — | — | |
| Windows 10/11 | Git Bash (mintty) | bash | no | — | — | — | no raw mode under winpty: expect `--plain` |
| macOS 14+ | Terminal.app | zsh | yes | — | — | — | |
| macOS 14+ | iTerm2 | zsh | yes | — | — | — | |
| macOS 14+ | VS Code terminal | zsh | no | — | — | — | |
| Ubuntu 24.04 | GNOME Terminal | bash | yes | — | — | — | |
| Ubuntu 24.04 | tmux inside GNOME Terminal | bash | yes | — | — | — | bracketed paste through tmux |
| Linux | Alacritty or kitty | fish | no | — | — | — | |
| Linux | SSH session from Windows Terminal | bash | yes | — | — | — | |
| Any | CI / no TTY (`-p`, piped stdin) | any | yes | n/a | — | — | covered by CI too |

## Results

| Release candidate | Date | Tester | OS and terminal | Sections passed | Issues |
| --- | --- | --- | --- | --- | --- |
| | | | | | |
