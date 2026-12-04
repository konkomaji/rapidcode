# Quick start

Assumes RapidCode is [installed](installation.md) and `RAPIDROUTER_API_KEY` is set.

## 1. Start in your project folder

```bash
cd path/to/your/project
rapidcode
```

The banner shows the model, the folder and the permission mode. The prompt line always shows the current model, the session spend and the folder:

```
rapidrouter/auto  $0.00000  ~/project >
```

The default model is `rapidrouter/auto`, which picks a model per prompt. Start with a specific one using `rapidcode -m <model-id>`.

## 2. Ask something

```
> what does src/index.ts do?
```

The reply streams in. With tools on, the agent reads files itself; you see each step:

```
  ● read src/index.ts
    ⎿ 126 lines
```

After every reply a line shows tokens, cost and the session total:

```
  2,431 in (1,980 cached) · 212 out · $0.0009 · 2 steps, 1 tool calls · session $0.0123 · via anthropic
```

## 3. Approve a change

When the agent wants to edit a file or run a command, it asks first:

```
    12   const timeout = 5000
    13 - const retries = 1
    13 + const retries = 3
╭─ Make this change? ─────────────────────────────╮
│ › 1. Yes                                        │
│   2. Yes, and don't ask again  edit(src/api.ts) │
│   3. No                                         │
╰─────────────────────────────────────────────────╯
```

Use the arrow keys and Enter, or press 1, 2 or 3. The selection starts on yes for edits and on no for shell commands; Esc means no. Option 2 allows the same narrow rule for the rest of the session and offers to save it. See [Tools and permissions](tools-and-permissions.md).

## 4. Switch model without losing the conversation

```
> /model sonnet
switched to anthropic/claude-sonnet-5 [chat]
  history kept: 6 messages (~2,140 tokens) carry over to anthropic/claude-sonnet-5
```

The next reply comes from the new model with the whole conversation. See [Models and memory](models-and-memory.md).

## 5. Leave and come back

```
> /exit
session saved ($0.0123). Continue later with: rapidcode --continue
```

```bash
rapidcode --continue
```

History, model and spend come back.

## Useful first commands

| Command | Does |
| --- | --- |
| `/help` | list commands |
| `/models image` | list image models |
| `/context` | how full the context window is |
| `/cost` | spend by model |
| `/balance` | rupee balance |
| `/permissions plan` | read-only mode while you explore |
