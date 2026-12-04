<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg">
    <img src="assets/banner.svg" alt="RapidCode: every model on Rapid Router, in your terminal" width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/konkomaji/rapidcode/actions/workflows/ci.yml"><img src="https://github.com/konkomaji/rapidcode/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-42D392" alt="MIT licence"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A5%2022-42D392" alt="Node.js 22 or newer">
  <img src="https://img.shields.io/badge/runtime%20dependencies-0-42D392" alt="Zero runtime dependencies">
  <a href="https://github.com/konkomaji/rapidcode/stargazers"><img src="https://img.shields.io/github/stars/konkomaji/rapidcode?style=flat&color=42D392" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="#install-in-3-steps">Install</a> ·
  <a href="#your-first-session">First session</a> ·
  <a href="#what-you-can-do">Features</a> ·
  <a href="#commands-at-a-glance">Commands</a> ·
  <a href="docs/guide/README.md">User guide</a> ·
  <a href="#faq">FAQ</a>
</p>

---

**RapidCode** is a coding assistant that lives in your terminal. It works with every model on [Rapid Router](https://rapidrouter.ai): one key, one rupee balance, hundreds of models. Ask a question, let it read and edit your code, switch model halfway through a conversation, make an image, and see what each step costs, without leaving the shell.

> [!NOTE]
> **Unofficial.** RapidCode is an independent open-source project. It is not made, endorsed or supported by Rapid Router. See the [disclaimer](#disclaimer).

<p align="center">
  <img src="assets/screen.svg" alt="A RapidCode session: the agent reads src/api.ts, updates one line, shows the numbered diff and the cost" width="100%">
</p>

## Why people use it

| | |
| --- | --- |
| **Any model, any time** | `/model` searches the live catalog and switches mid-conversation. Your history comes with you. |
| **It does the work** | The agent reads files, edits them and runs commands. It asks first, shows a diff, and you pick **Yes** or **No** with the arrow keys. |
| **Money in view** | Your ₹ balance sits in the status bar. Every reply shows its cost. Spend caps stop a runaway session. |
| **More than chat** | Images, speech, transcription, translation and video from the same prompt. |
| **Cheap by design** | Requests are shaped for prompt caching, long chats are summarised, and the auto router picks a fitting model. |
| **Small and open** | MIT licence. Zero runtime dependencies. No telemetry. |

## Install in 3 steps

You need **Node.js 22 or newer** ([download](https://nodejs.org)) and **git**. Check with `node --version`.

**1. Get the code and build it**

```bash
git clone https://github.com/konkomaji/rapidcode.git
cd rapidcode
npm ci
npm run build
```

**2. Install the `rapidcode` command**

```bash
npm install -g .
```

This links the command to the folder you cloned, so **keep that folder**. To update later: `git pull`, then `npm ci` and `npm run build` again.

**3. Add your Rapid Router key**

Create a key in the [Rapid Router dashboard](https://rapidrouter.ai/dashboard). It starts with `sk-rr-v1-`.

<details open>
<summary><b>Windows (PowerShell or cmd)</b></summary>

```powershell
setx RAPIDROUTER_API_KEY "sk-rr-v1-..."
```

Close the window and open a new one, then run `rapidcode`.
</details>

<details>
<summary><b>macOS and Linux</b></summary>

```bash
echo 'export RAPIDROUTER_API_KEY="sk-rr-v1-..."' >> ~/.zshrc   # or ~/.bashrc
source ~/.zshrc
```
</details>

If you skip this step, RapidCode asks for the key the first time it starts. Tip: give the key a monthly limit in the dashboard.

> [!TIP]
> **Windows says `'rapidcode' is not recognized`?** npm's command folder is not on your PATH. Run `npm config get prefix`, add the folder it prints to your user PATH (Settings › System › About › Advanced system settings › Environment Variables), then open a new window. More fixes in [Troubleshooting](docs/guide/troubleshooting.md).

## Your first session

```bash
cd your-project
rapidcode
```

1. **Type what you want**, for example `explain what src/api.ts does` or `add a test for the login form`.
2. **Approve changes.** Before it edits a file or runs a command, RapidCode opens a box with the diff. Use ↑ ↓ and Enter, or press `1`, `2` or `3`.
   ```
   ╭─ Make this change? ───────────────────────────────╮
   │ › 1. Yes                                          │
   │   2. Yes, and don't ask again  edit(src/api.ts)   │
   │   3. No                                           │
   ╰───────────────────────────────────────────────────╯
   ```
3. **Switch model** whenever you like: `/model gemini` or `/model claude`. The conversation carries over.
4. **Leave** with `/exit`. The session is saved; `rapidcode --continue` picks it up again.

Handy keys: **Esc** stops a reply, **↑** brings back earlier messages, **/** opens the command menu, **Alt+Enter** adds a new line, **Ctrl+C twice** quits.

## What you can do

<table>
<tr>
<td width="50%" valign="top">

**Code with an agent**

```text
› the date filter on /orders is off by one, fix it
● Search(created_at)
● Update(src/orders/filter.ts)
  ⎿  Updated src/orders/filter.ts with 1 addition and 1 removal
```

Read, edit, write, search and run commands. Permission modes: ask first, accept edits, or plan (read-only).

</td>
<td width="50%" valign="top">

**Switch models mid-conversation**

```text
› /model gemini
  (pick one of the Gemini models)
› now read the whole spec and list the gaps
```

Start with one model, continue with another. Use free models, the auto router, or compare answers side by side with `/compare`.

</td>
</tr>
<tr>
<td valign="top">

**Make images, speech and video**

```text
› /image a lighthouse at dawn, flat style
› /say Welcome to the team
› /transcribe meeting.m4a
```

Also `/transcribe`, `/translate`, `/video` and `/voice`.

</td>
<td valign="top">

**Keep an eye on spending**

```text
› /cap 2
› /balance
› /usage
```

Per-turn and session caps, usage, logs, request details and top-up, all in the terminal.

</td>
</tr>
</table>

**Make it yours:** a `RAPIDCODE.md` file with project notes (`/init` writes one), custom slash commands in `.rapidcode/commands`, hooks, [MCP servers](docs/guide/extending.md), and a headless mode for scripts and CI:

```bash
rapidcode -p "summarise the changes in this branch" --output-format json
```

## Commands at a glance

| Command | What it does |
| --- | --- |
| `/model [search]` | find and switch model; the conversation is kept |
| `/models` | list the catalog |
| `/permissions` | show rules; switch between ask first, accept edits and plan |
| `/cost`, `/context`, `/compact` | spend by model, context use, summarise older turns |
| `/cap [usd\|off]` | session spend cap |
| `/image`, `/say`, `/transcribe`, `/translate`, `/video`, `/voice` | media in one line |
| `/balance`, `/usage`, `/logs`, `/topup` | your Rapid Router account |
| `/init`, `/memory`, `/mcp` | project notes, memory file, MCP servers |
| `/resume`, `/clear` | earlier sessions, start fresh |
| `/help`, `/exit` | everything else |

Every command, flag and key: [Using the session](docs/guide/usage.md).

## FAQ

<details>
<summary><b>Is this made by Rapid Router?</b></summary>

No. RapidCode is an independent project built on Rapid Router's public API. For problems with RapidCode, [open an issue here](https://github.com/konkomaji/rapidcode/issues), not with Rapid Router support.
</details>

<details>
<summary><b>What does it cost?</b></summary>

RapidCode is free. You pay Rapid Router for the model calls, from your balance, at their prices. Each reply shows its cost, and `/cost` shows the session total.
</details>

<details>
<summary><b>Can it break my code?</b></summary>

It asks before every edit and every command, and shows you the diff first. Use `--permission-mode plan` for read-only exploration. Deny rules in `.rapidcode/permissions.json` block commands you never want, for example `bash(rm -rf *)`.
</details>

<details>
<summary><b>Does it send my data anywhere else?</b></summary>

Only to Rapid Router, which forwards it to the model you picked. There is no telemetry. Sessions are stored on your computer in `~/.rapidcode`. The goodbye screen fetches the project's GitHub star count at most once a day; `RAPIDCODE_NO_STARS=1` turns that off.
</details>

<details>
<summary><b>Arrow keys or Esc do nothing in my terminal.</b></summary>

See [Troubleshooting](docs/guide/troubleshooting.md#arrow-keys-or-esc-do-nothing). Windows Terminal gives the best result on Windows; `--plain` gives a simple one-line prompt anywhere.
</details>

## Project status

| Milestone | State |
| --- | --- |
| M1–M2 · chat, model switching, sessions, agent and permissions | done |
| M3 · spend caps and balance | done |
| M4 · images, speech, video, voice | done |
| M5 · compare, batch, auto router, response cache | done |
| M6 · project memory, custom commands, hooks, presets | done |
| M7 · headless mode, MCP, extensions | done |
| M8 · features that need new Rapid Router APIs | waiting on Rapid Router |
| M9 · hardening and 1.0 | in progress |

The full plan: [docs/SOP.md](docs/SOP.md). Changes: [CHANGELOG.md](CHANGELOG.md).

## Documentation

| Read this | When you want to |
| --- | --- |
| [User guide](docs/guide/README.md) | learn everything RapidCode does, step by step |
| [Installation](docs/guide/installation.md) | install, update or remove it |
| [Tools and permissions](docs/guide/tools-and-permissions.md) | control what the agent may do |
| [Spending and balance](docs/guide/spending.md) | set caps and watch costs |
| [Troubleshooting](docs/guide/troubleshooting.md) | fix an error |
| [Blueprint](docs/blueprint/) and [ADRs](docs/adr/) | understand how it is built |

## Contributing

Ideas, bug reports and pull requests are welcome.

1. Open an [issue](https://github.com/konkomaji/rapidcode/issues) to describe the bug or claim an item from the [SOP](docs/SOP.md).
2. Develop with `npm ci`, `npm run dev` and `npm run check`. The tests run offline against a mock Rapid Router.
3. Send a pull request. The rules are short: no runtime dependencies, no telemetry, never log secrets, tests with every change.

Details: [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md). Community: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

**If RapidCode helps you, a ⭐ on GitHub helps other people find it.**

## Credits

RapidCode exists because of [Rapid Router](https://rapidrouter.ai), an AI model gateway built in Indore, India. Everything RapidCode does with models, billing and account data goes through their [public API](https://rapidrouter.ai/docs). Sources and acknowledgements: [docs/REFERENCES.md](docs/REFERENCES.md).

## Disclaimer

RapidCode is not affiliated with, endorsed by or sponsored by Rapid Router or any model provider. Product and company names belong to their owners and are used only to describe compatibility. RapidCode is built from scratch against Rapid Router's public documentation and OpenAPI specification and contains no code from any proprietary coding agent.

## License

[MIT](LICENSE). The RapidCode logo in `assets/` is part of this project.
