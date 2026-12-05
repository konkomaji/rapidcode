# Installation

Install RapidCode from npm. The package is `@konkomaji/rapidcode`; the command it installs is `rapidcode` (and the short alias `rcode`).

## Requirements

| Need | Version | Check |
| --- | --- | --- |
| Node.js | 22 or newer | `node -v` |
| npm | 10 or newer (comes with Node) | `npm -v` |
| Git | only to install from a clone | `git --version` |
| Rapid Router runtime key | starts with `sk-rr-v1-` | create one in the [Rapid Router dashboard](https://rapidrouter.ai/dashboard) under Keys |

RapidCode has no runtime dependencies. Windows (PowerShell, Windows Terminal), macOS and Linux are supported and tested in CI.

> **Use a capped key.** Give the key a monthly limit in the dashboard. RapidCode's own caps (`--max-cost`, see [Spending](spending.md)) run on your machine; the key limit is the stop that always holds.

## Install from npm

```bash
npm install -g @konkomaji/rapidcode@next
rapidcode --version
```

`@next` installs the current release candidate (1.0.0-rc.1). Once 1.0.0 is out, drop `@next`.

Update: run the same command again. Remove: `npm uninstall -g @konkomaji/rapidcode`.

The unscoped npm package called `rapidcode` is a different project; install the scoped name above.

## Install from a clone

```bash
git clone https://github.com/konkomaji/rapidcode.git
cd rapidcode
npm ci
npm run build
npm install -g .
rapidcode --version
```

`npm install -g .` puts two commands on your `PATH`, `rapidcode` and the short alias `rcode`, linked to this folder. Keep the folder: the commands run from it.

Update: `git pull`, then `npm ci` and `npm run build`. Remove: `npm uninstall -g @konkomaji/rapidcode`.

> **Why not `npm install -g github:konkomaji/rapidcode`?** With npm 11 that fails with "tsc is not recognized": npm builds the package in a temporary copy without its dev tools. Install from npm, or use the clone steps above.

## For development

```bash
git clone https://github.com/konkomaji/rapidcode.git
cd rapidcode
npm ci             # installs dev tools
npm run build      # builds dist/
npm run check      # optional: typecheck and tests
```

Then choose how to run it:

| Command | What it does |
| --- | --- |
| `npm run dev` | run from the TypeScript source (no build step) |
| `npm start` | run the built `dist/index.js` |
| `npm link` | put `rapidcode` and `rcode` on your `PATH`, pointing at this clone; `npm unlink -g rapidcode` removes it |

After `git pull`, run `npm ci` again so `dist/` is rebuilt.

## Sign in

The easiest way:

```bash
rapidcode login
```

Your browser opens Rapid Router's approval page. Sign in if needed, approve RapidCode, and go back to the terminal. RapidCode receives a new key on your account and saves it to `~/.rapidcode/config.json` (file mode 0600). In the dashboard the key is named "OAuth: RapidCode"; revoking it there signs RapidCode out everywhere. `rapidcode logout` removes the saved key from this computer.

The first time you start `rapidcode` without a key, it shows the same choice as a menu: **Sign in with Rapid Router** or **Paste an API key**. Inside a session, `/login` and `/logout` do the same.

How it works: RapidCode uses Rapid Router's "Sign in with Rapid Router" flow (OAuth with PKCE). It listens on a one-time `http://localhost` address for the approval, and exchanges the returned code for the key. No password passes through RapidCode.

## Or set an API key yourself

RapidCode also reads a key from the `RAPIDROUTER_API_KEY` environment variable, which wins over the saved key.

PowerShell (current window):

```powershell
$env:RAPIDROUTER_API_KEY = "sk-rr-v1-..."
```

PowerShell (permanent, for your user):

```powershell
[Environment]::SetEnvironmentVariable("RAPIDROUTER_API_KEY", "sk-rr-v1-...", "User")
```

macOS or Linux (add to `~/.bashrc` or `~/.zshrc` to keep it):

```bash
export RAPIDROUTER_API_KEY="sk-rr-v1-..."
```

If you choose **Paste an API key** on first start, RapidCode reads it with input hidden and asks whether to save it to `~/.rapidcode/config.json` (file mode 0600). The environment variable always wins over the saved key.

Never use a management key (`sk-rr-mgmt-...`) here; RapidCode refuses it for chat.

## Verify

```bash
rapidcode --version
rapidcode            # opens a session; type /help, then /exit
```

The first start downloads the model catalog (one request) and caches it in `~/.rapidcode/catalog.json`; later starts read the cache and take well under a second.

## Shell completion and man page

`rapidcode completion <shell>` prints a completion script for subcommands, options and their values:

| Shell | Install |
| --- | --- |
| bash | `rapidcode completion bash > ~/.local/share/bash-completion/completions/rapidcode` |
| zsh | `rapidcode completion zsh > "${fpath[1]}/_rapidcode"`, then start a new shell |
| fish | `rapidcode completion fish > ~/.config/fish/completions/rapidcode.fish` |
| PowerShell | add `rapidcode completion powershell \| Out-String \| Invoke-Expression` to `$PROFILE` |

The package ships a man page: `man rapidcode` works after a global npm install on macOS and Linux.

## Verify a release download

Releases on GitHub carry the npm tarball, a CycloneDX SBOM (`rapidcode.cdx.json`), `SHA256SUMS` and a build attestation. To check a tarball came from this repository's release workflow:

```bash
sha256sum -c SHA256SUMS
gh attestation verify konkomaji-rapidcode-X.Y.Z.tgz --repo konkomaji/rapidcode
npm audit signatures        # after npm install: checks the npm provenance
```

Next: [Quick start](quick-start.md).
