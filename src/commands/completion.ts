/** Shell completion scripts: `rapidcode completion bash|zsh|fish|powershell`. Static lists, no network. */

export const SUBCOMMANDS = ["login", "logout", "keys", "analytics", "request", "export", "batch", "sessions", "completion"] as const

/** Options that take a value, with the values to offer (empty: free text). */
export const VALUE_OPTIONS: Record<string, string[]> = {
  "--model": [],
  "--print": [],
  "--permission-mode": ["default", "acceptEdits", "plan"],
  "--max-steps": [],
  "--max-cost": [],
  "--max-turn-cost": [],
  "--cost-tier": ["low", "medium", "high"],
  "--route": ["price", "throughput", "latency"],
  "--output-format": ["text", "json", "stream-json"],
  "--allow": [],
}
export const FLAG_OPTIONS = ["--continue", "--dangerously-skip-permissions", "--no-tools", "--no-open", "--plain", "--version", "--help"]
export const SHORT = ["-m", "-c", "-p", "-v", "-h"]

const SUB_WORDS: Record<string, string[]> = {
  keys: ["list", "create", "disable", "enable", "delete", "rotate", "help"],
  analytics: ["help"],
  batch: ["submit", "list", "status", "results", "cancel", "help"],
  sessions: ["list", "purge", "help"],
  completion: ["bash", "zsh", "fish", "powershell"],
}

const allOptions = () => [...Object.keys(VALUE_OPTIONS), ...FLAG_OPTIONS, ...SHORT]

function bash(): string {
  const valueCases = Object.entries(VALUE_OPTIONS)
    .map(([o, v]) => `    ${o}${o === "--model" ? "|-m" : o === "--print" ? "|-p" : ""}) COMPREPLY=($(compgen -W "${v.join(" ")}" -- "$cur")); return ;;`)
    .join("\n")
  const subCases = Object.entries(SUB_WORDS)
    .map(([s, w]) => `      ${s}) COMPREPLY=($(compgen -W "${w.join(" ")}" -- "$cur")); return ;;`)
    .join("\n")
  return `# rapidcode bash completion. Install: rapidcode completion bash > ~/.local/share/bash-completion/completions/rapidcode
_rapidcode() {
  local cur prev
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  case "$prev" in
${valueCases}
  esac
  if [ "$COMP_CWORD" -ge 2 ]; then
    case "\${COMP_WORDS[1]}" in
${subCases}
    esac
  fi
  if [ "$COMP_CWORD" -eq 1 ] && [[ "$cur" != -* ]]; then
    COMPREPLY=($(compgen -W "${SUBCOMMANDS.join(" ")}" -- "$cur")); return
  fi
  COMPREPLY=($(compgen -W "${allOptions().join(" ")}" -- "$cur"))
}
complete -F _rapidcode rapidcode rcode
`
}

function zsh(): string {
  const opt = (o: string) => {
    const v = VALUE_OPTIONS[o]
    if (!v) return `'${o}'`
    return v.length ? `'${o}=[${o.slice(2)}]:value:(${v.join(" ")})'` : `'${o}=[${o.slice(2)}]:value:'`
  }
  const subs = Object.entries(SUB_WORDS)
    .map(([s, w]) => `        ${s}) _values 'command' ${w.join(" ")} ;;`)
    .join("\n")
  return `#compdef rapidcode rcode
# rapidcode zsh completion. Install: rapidcode completion zsh > "\${fpath[1]}/_rapidcode"
_rapidcode() {
  if (( CURRENT == 2 )) && [[ "$words[2]" != -* ]]; then
    _values 'subcommand' ${SUBCOMMANDS.join(" ")}
    return
  fi
  if (( CURRENT > 2 )); then
    case "$words[2]" in
${subs}
    esac
  fi
  _arguments -s ${[...Object.keys(VALUE_OPTIONS), ...FLAG_OPTIONS].map(opt).join(" ")} '-m[model]:model:' '-c[continue]' '-p[print]:prompt:' '-v[version]' '-h[help]'
}
compdef _rapidcode rapidcode rcode
`
}

function fish(): string {
  const lines = ["# rapidcode fish completion. Install: rapidcode completion fish > ~/.config/fish/completions/rapidcode.fish"]
  for (const cmd of ["rapidcode", "rcode"]) {
    lines.push(`complete -c ${cmd} -f`)
    lines.push(`complete -c ${cmd} -n '__fish_use_subcommand' -a '${SUBCOMMANDS.join(" ")}'`)
    for (const [s, w] of Object.entries(SUB_WORDS)) lines.push(`complete -c ${cmd} -n '__fish_seen_subcommand_from ${s}' -a '${w.join(" ")}'`)
    for (const [o, v] of Object.entries(VALUE_OPTIONS)) lines.push(`complete -c ${cmd} -l ${o.slice(2)} -r${v.length ? ` -a '${v.join(" ")}'` : ""}`)
    for (const o of FLAG_OPTIONS) lines.push(`complete -c ${cmd} -l ${o.slice(2)}`)
  }
  return lines.join("\n") + "\n"
}

function powershell(): string {
  const values = Object.entries(VALUE_OPTIONS)
    .filter(([, v]) => v.length)
    .map(([o, v]) => `    '${o}' = @(${v.map((x) => `'${x}'`).join(", ")})`)
    .join("\n")
  const subs = Object.entries(SUB_WORDS)
    .map(([s, w]) => `    '${s}' = @(${w.map((x) => `'${x}'`).join(", ")})`)
    .join("\n")
  return `# rapidcode PowerShell completion. Install: add this line to $PROFILE: rapidcode completion powershell | Out-String | Invoke-Expression
foreach ($__cmd in 'rapidcode', 'rcode') {
  Register-ArgumentCompleter -Native -CommandName $__cmd -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)
    $__rapidcodeValues = @{
${values}
    }
    $__rapidcodeSubs = @{
${subs}
    }
    $words = @($commandAst.CommandElements | ForEach-Object { $_.ToString() })
    $prev = if ($wordToComplete) { $words[-2] } else { $words[-1] }
    $list = if ($__rapidcodeValues.ContainsKey($prev)) { $__rapidcodeValues[$prev] }
      elseif ($words.Count -ge 2 -and $__rapidcodeSubs.ContainsKey($words[1]) -and -not ($words.Count -eq 2 -and $wordToComplete)) { $__rapidcodeSubs[$words[1]] }
      elseif ($words.Count -le 2 -and -not $wordToComplete.StartsWith('-')) { @(${SUBCOMMANDS.map((s) => `'${s}'`).join(", ")}) }
      else { @(${allOptions().map((s) => `'${s}'`).join(", ")}) }
    $list | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_) }
  }
}
`
}

export const SHELLS = { bash, zsh, fish, powershell } as const

export function completionCommand(argv: string[], out: (s: string) => void, err: (s: string) => void): number {
  const shell = argv[0]
  if (!shell || !Object.hasOwn(SHELLS, shell)) {
    err("usage: rapidcode completion bash|zsh|fish|powershell")
    return shell === "--help" || shell === "-h" ? 0 : 2
  }
  out(SHELLS[shell as keyof typeof SHELLS]())
  return 0
}
