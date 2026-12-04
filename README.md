<p align="center">
  <a href="https://rapidrouter.ai">
    <img src="https://rapidrouter.ai/logo-512.png" alt="Rapid Router" width="96" height="96">
  </a>
</p>

<h1 align="center">RapidCode</h1>

<p align="center">
  An open-source terminal companion for <a href="https://rapidrouter.ai"><b>Rapid Router</b></a>.<br>
  <sub>Built on <a href="https://rapidrouter.ai/docs">Rapid Router's public API</a>. Not an official Rapid Router product.</sub>
</p>

<p align="center">
  <a href="https://rapidrouter.ai">Website</a> ·
  <a href="https://rapidrouter.ai/docs">Docs</a> ·
  <a href="https://rapidrouter.ai/models">Model catalogue</a> ·
  <a href="https://rapidrouter.ai/pricing">Pricing</a> ·
  <a href="https://rapidrouter.ai/status">Status</a>
</p>

---

RapidCode is a coding agent and control plane that lives in your terminal and speaks Rapid Router natively. Start a session in Claude, switch to Gemini for a long PDF, generate an image, speak the answer, render a video, check your rupee balance and top up, without leaving the shell.

> **Unofficial.** RapidCode is an independent community project. It is not made, endorsed or supported by Rapid Router. See the [disclaimer](#disclaimer).

> **Status: early.** Milestones M1 and M2 work: streaming chat, live model switching with the conversation kept, compaction, saved sessions, and an agent that reads, edits and runs commands behind a permission gate. Money controls (M3) come next; see [docs/SOP.md](docs/SOP.md). Contributions are welcome.

## Why RapidCode

Rapid Router gives one key, one balance and 800+ models, billed in rupees with UPI and GST invoices. The terminal tools people already use were built around a fixed provider list, so using Rapid Router through them means workarounds. RapidCode is built the other way round: Rapid Router is the only backend, so everything it offers can be a first-class command.

- **Any model, any time.** `/model` searches the live catalog, chat and media alike, and switches mid-session with history intact.
- **Every modality.** Chat, image, text-to-speech, transcription, translation and video behind one prompt.
- **Money in view.** Per-turn cost, session spend caps, balance, usage and logs, and a top-up flow, all in the terminal.
- **Cheap by design.** Requests are shaped for prompt caching, long chats are compacted, and the auto router and free models are one command away.
- **Open and small.** MIT licence, zero runtime dependencies, no telemetry.

## Feature map

| Area | What it does |
| --- | --- |
| Model switching | search 700+ chat models and 100+ media models, switch any time |
| Agent tools | read, edit, write, list, grep and bash with a permission gate and abortable loop |
| Modalities | image, speech, transcription, translation, video, voice chat |
| Money | live balance, per-turn cost, session cap, usage, logs, top-up |
| Control plane | keys, limits and rotation with a management key; more as Rapid Router exposes it |
| Efficiency | cache-friendly requests, compaction, auto router, free-tier aware |
| Extensibility | project memory file, custom slash commands, hooks, MCP servers, headless `-p` for scripts and CI |

What can be done from a terminal today, and what depends on Rapid Router, is tracked in [docs/blueprint/11-terminal-parity.md](docs/blueprint/11-terminal-parity.md).

## Installation

Requires Node.js 22 or newer and a Rapid Router runtime key (`sk-rr-v1-...`, from the [dashboard](https://rapidrouter.ai/dashboard)). RapidCode is not on the npm registry yet; install it from GitHub:

```bash
npm install -g github:konkomaji/rapidcode
rapidcode --version
```

This builds the package and adds two commands, `rapidcode` and the short `rcode`. Update with the same command; remove with `npm uninstall -g rapidcode`.

From a clone instead (for development or to pin a commit):

```bash
git clone https://github.com/konkomaji/rapidcode.git
cd rapidcode
npm ci            # installs dev tools and builds dist/
npm link          # optional: puts rapidcode and rcode on your PATH
```

Set your key (recommended over saving it in a file):

```bash
export RAPIDROUTER_API_KEY="sk-rr-v1-..."              # macOS, Linux
```

```powershell
$env:RAPIDROUTER_API_KEY = "sk-rr-v1-..."              # Windows PowerShell, this window
[Environment]::SetEnvironmentVariable("RAPIDROUTER_API_KEY", "sk-rr-v1-...", "User")   # permanent
```

Without the variable, RapidCode asks for the key on first start and offers to save it to `~/.rapidcode/config.json`. Give the key a monthly limit in the dashboard: session spend caps arrive in milestone M3. Full details: [docs/guide/installation.md](docs/guide/installation.md).

## Quick start

```bash
cd your-project
rapidcode                              # interactive session, default model rapidrouter/auto
rapidcode -m anthropic/claude-sonnet-5 # start with a specific model
rapidcode --continue                   # resume the last session in this folder
rapidcode --permission-mode plan       # read-only while you explore
```

Type a request. The agent reads files on its own and asks before it edits a file (with a diff) or runs a command. Switch model at any time with `/model`; the conversation carries over. `/exit` saves the session.

| Command | Does |
| --- | --- |
| `/model [query]` | search and switch model, chat or media; the conversation is kept |
| `/models [kind\|query] [--refresh]` | list the catalog |
| `/chat` | back to the last chat model |
| `/context`, `/compact [focus]` | context meter; summarise older turns (also automatic at 80% of the model window) |
| `/cost` | spend by model, cache hit rate |
| `/init`, `/memory`, `/preset`, `/<your command>` | project instructions (`RAPIDCODE.md`), Rapid Router presets, custom commands from `.rapidcode/commands` |
| `/compare`, `/tier`, `/route`, `/cache`, `/batch` | side-by-side answers, auto-router tier, provider order, response cache, bulk jobs |
| `/resume`, `/clear [--purge]` | earlier sessions; start fresh |
| `/permissions [mode]` | show rules; switch `default`, `acceptEdits` or `plan` |
| `/cap [usd\|off]`, `/cap turn [usd\|off]` | session and per-turn spend caps |
| `/image`, `/say`, `/transcribe`, `/translate`, `/video`, `/voice` | one media request; the current model stays |
| `/balance`, `/usage`, `/logs`, `/key`, `/request <id>`, `/export`, `/topup [--wait]` | account |
| `/help`, `/exit` | |

Options: `-m/--model`, `-c/--continue`, `--permission-mode`, `--dangerously-skip-permissions`, `--max-steps`, `--max-cost`, `--max-turn-cost`, `--no-tools`, `--no-open`, `--cost-tier`, `--route`, `--plain`, `-v`, `-h`. In a terminal, input sits in a box pinned to the bottom, with a live status bar: model, ₹ balance, session spend, context use. Alt+Enter or a trailing `\` adds a line, `/` opens the command menu, Esc or Ctrl+C stops a reply, Ctrl+C twice or Ctrl+D exits. `--plain` gives the classic one-line prompt.

From the shell, with a management key: `rapidcode keys list|create|edit|limit|disable|enable|rotate|delete` and `rapidcode analytics`. `rapidcode request <id>` shows one request's cost, `rapidcode export` saves a usage CSV, and `rapidcode batch` queues bulk jobs. See [Keys, analytics, request details and usage export](docs/guide/account.md).

Permission rules go in `.rapidcode/permissions.json`, for example `{ "allow": ["bash(npm test)"], "deny": ["bash(rm -rf *)"] }`.

## User guide

| Page | Covers |
| --- | --- |
| [Installation](docs/guide/installation.md) | requirements, install, update, remove, API key |
| [Quick start](docs/guide/quick-start.md) | a first session step by step |
| [Using the session](docs/guide/usage.md) | every command, flag, key and exit code |
| [Models and memory](docs/guide/models-and-memory.md) | model switching, compaction, saved sessions |
| [Images, speech, video and voice](docs/guide/media.md) | one-shot media commands, image edit, video resume, voice chat |
| [Tools and permissions](docs/guide/tools-and-permissions.md) | agent tools, modes, approvals, rule files, project trust |
| [Project memory, custom commands, hooks, presets](docs/guide/project.md) | `RAPIDCODE.md`, `/init`, `/memory`, `.rapidcode/commands`, hooks, `/preset` |
| [Saving tokens, time and money](docs/guide/efficiency.md) | prompt caching, auto router, `/compare`, response cache, batches |
| [Spending and balance](docs/guide/spending.md) | spend caps, low-balance warning, top-up from the terminal |
| [Keys, analytics, requests, export](docs/guide/account.md) | managing runtime keys, reading account analytics and exporting usage from the shell |
| [Configuration](docs/guide/configuration.md) | environment variables, config files, where state lives |
| [Troubleshooting](docs/guide/troubleshooting.md) | errors and fixes |

## Development

```bash
npm ci
npm run dev        # run from source
npm run check      # typecheck and tests (offline, against a mock Rapid Router)
npm run build      # compile to dist/
```

See [docs/sop/dev-setup.md](docs/sop/dev-setup.md) and [CONTRIBUTING.md](CONTRIBUTING.md).
## Documentation

- [docs/guide/](docs/guide/): user guide (install, usage, configuration, troubleshooting), kept current with `main`
- [docs/SOP.md](docs/SOP.md): the build plan, milestone by milestone, with acceptance criteria
- [docs/blueprint/](docs/blueprint/): technical blueprint covering architecture, the Rapid Router contract, the agent loop, security, testing, performance and roadmap
- [docs/sop/](docs/sop/): operating procedures for releases, adding tools and modalities, triage and dependencies
- [docs/adr/](docs/adr/): architecture decision records
- [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)

## Credits and references

RapidCode exists because of [Rapid Router](https://rapidrouter.ai), an AI model gateway built and run from Indore, India. Everything RapidCode does with models, billing and account data goes through their API, and the design follows their public documentation.

- Rapid Router docs: <https://rapidrouter.ai/docs>
- Machine-readable docs: [llms.txt](https://rapidrouter.ai/llms.txt), [llms-full.txt](https://rapidrouter.ai/llms-full.txt)
- OpenAPI 3.1 spec: <https://rapidrouter.ai/api/openapi.json>
- Rapid Router's own MCP server: <https://rapidrouter.ai/docs/mcp>
- Support for Rapid Router itself: support@rapidrouter.ai (please do not send RapidCode bugs there)

The Rapid Router name and logo belong to Rapid Router. The logo above is loaded from their site to identify the service this tool works with; it is not part of this repository and is not covered by the MIT licence. Full list of references and acknowledgements: [docs/REFERENCES.md](docs/REFERENCES.md).

## Contributing

Pick an item from the SOP, open an issue to claim it, and send a pull request. The rules are short: no runtime dependencies, no telemetry, never log secrets, tests with every change.

## Disclaimer

RapidCode is not affiliated with, endorsed by or sponsored by Rapid Router or any model provider. Product and company names belong to their owners and are used only to describe compatibility. RapidCode is built from scratch against Rapid Router's public documentation and OpenAPI specification and contains no code from any proprietary coding agent.

## License

[MIT](LICENSE)
