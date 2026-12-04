# Spending and balance

RapidCode shows what every turn costs and can stop before a session costs more than you allow. Costs are in USD, as Rapid Router reports them per request (`usage.cost`). Your wallet balance is in rupees.

> **Still use a capped key.** RapidCode's caps run on your machine. The key's own limit, set in the Rapid Router dashboard, is the stop that holds even if RapidCode is not involved.

## What you see

- After every turn: tokens in and out, cached tokens, the turn's cost, cache savings and the session total.
- In the prompt line: the session total.
- `/cost`: the session's spend by model and kind.

## Spend caps

| Cap | Set with | Counts |
| --- | --- | --- |
| Session cap | `--max-cost <usd>`, `RAPIDCODE_MAX_COST_USD`, `"maxCost"` in `~/.rapidcode/config.json`, or `/cap <usd>` | everything this session spent, including earlier spend after `--continue` |
| Per-turn cap | `--max-turn-cost <usd>`, `RAPIDCODE_MAX_TURN_COST_USD`, `"maxTurnCost"`, or `/cap turn <usd>` | one message and every tool step it causes |

The flag beats the environment variable, which beats the config file. Project files cannot set caps.

How a cap works:

1. RapidCode checks the cap before every billable request: each step of the tool loop, an automatic summary, a media generation.
2. At 80 percent you get one warning.
3. At 100 percent the next request does not start. The turn stops with `stopped before the next request: session spend $2.0003 reached the cap of $2.00`.
4. A request that is already running finishes and is billed, so the final total can pass the cap by the cost of one request.
5. History stays valid: every tool call that ran has its result.

When the session cap stops a turn:

- Raise the cap with `/cap 5`, or remove it with `/cap off`.
- If you then type `continue`, the agent carries on.
- If the cap blocked a message before anything was sent, the line says `(your message was not sent)`; type it again after raising the cap.

The per-turn cap only stops the current turn, so your next message starts with a fresh turn budget.

Without a session cap, RapidCode tells you once when the session passes $1.

### When a cost is unknown

Some requests come back without a cost. If a cap is set, RapidCode then cannot know how close you are to it, so it asks "Continue anyway?" (Yes / No) before spending more. Without an answer, or with no, it stops (fail closed).

### `/cap`

| Command | Does |
| --- | --- |
| `/cap` | show both caps and the spend so far |
| `/cap 2` | session cap $2 |
| `/cap off` | remove the session cap |
| `/cap turn 0.5` | per-turn cap $0.50 |
| `/cap turn off` | remove the per-turn cap |

`/cap` changes apply to this session only. Put `maxCost` or `maxTurnCost` in the config file for a default.

### Exit code

If the last turn ended at a cap, RapidCode exits with code 4, so scripts that pipe input can detect it.

## Low-balance warning

RapidCode reads your balance in the background at start-up and again when the value is more than five minutes old. A turn never waits for it. If the balance is under ₹100, it warns before the turn:

```
  low balance: ₹62.40 left (warning below ₹100); /topup --wait to add credit
```

The warning repeats at most every 10 minutes, or sooner if the balance halves. Change the limit with `"lowBalanceInr"` in `~/.rapidcode/config.json`; `0` turns the warning off. If the balance cannot be read, there is no warning and no error.

## Topping up

There is no top-up API, so payment happens in the dashboard:

1. Run `/topup --wait`.
2. RapidCode shows your current balance and opens the dashboard (UPI or card in rupees, GST invoice per top-up).
3. Pay in the browser.
4. RapidCode checks the balance every 5 seconds for up to 15 minutes and prints `credit landed: ₹62.40 -> ₹562.40 (+₹500.00)` as soon as it rises.

Ctrl+C stops waiting; the payment itself is not affected. `/topup` without `--wait` only opens the dashboard.

## Account commands

| Command | Shows |
| --- | --- |
| `/balance` | rupee balance and recent ledger rows |
| `/usage [7\|30]` | this key's spend, requests and tokens |
| `/logs [n]` | recent requests with status and cost |
| `/key` | this key's limit, usage and remaining |
