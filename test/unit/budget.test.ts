import { test } from "node:test"
import assert from "node:assert/strict"
import { BalanceWatch, balanceInr, BudgetGuard, parseUsd } from "../../src/core/budget.js"
import { resolveLimits, resolveLowBalance } from "../../src/core/config.js"
import { parseArgs } from "../../src/args.js"

const spent = (session: number, turn = 0, unpriced = 0) => ({ session, turn, unpriced })

test("session cap: exactly 100 percent stops before the next request, just under does not", () => {
  const g = new BudgetGuard({ maxCost: 1 })
  assert.equal(g.check(spent(0.5)).action, "ok")
  assert.equal(g.check(spent(1)).action, "stop")
  // float sums like 0.1 * 10 land a hair under 1
  assert.equal(g.check(spent(0.1 + 0.2 + 0.3 + 0.4 - 1e-12)).action, "stop")
  const v = g.check(spent(1.2))
  assert.equal(v.action === "stop" && v.reason, "session_cap")
  assert.match(v.action === "stop" ? v.message : "", /\$1\.20 reached the cap of \$1\.00/)
})

test("80 percent warning appears once, and again after the cap is changed", () => {
  const g = new BudgetGuard({ maxCost: 1 })
  const first = g.check(spent(0.8))
  assert.equal(first.action === "ok" && first.notices.length, 1)
  assert.match(first.action === "ok" ? first.notices[0] : "", /over 80% of the \$1\.00 cap/)
  const again = g.check(spent(0.9))
  assert.deepEqual(again.action === "ok" && again.notices, [])
  g.set({ maxCost: 1.1 })
  const raised = g.check(spent(0.9))
  assert.equal(raised.action === "ok" && raised.notices.length, 1)
})

test("per-turn cap counts only this turn and re-arms its warning per turn", () => {
  const g = new BudgetGuard({ maxTurnCost: 0.1 })
  assert.equal(g.check(spent(5, 0.05)).action, "ok")
  const w = g.check(spent(5, 0.085))
  assert.equal(w.action === "ok" && w.notices.length, 1)
  const v = g.check(spent(5, 0.1))
  assert.equal(v.action === "stop" && v.reason, "turn_cap")
  g.startTurn()
  assert.equal(g.check(spent(5.1, 0)).action, "ok")
  const w2 = g.check(spent(5.2, 0.09))
  assert.equal(w2.action === "ok" && w2.notices.length, 1)
})

test("fails closed: an unpriced request with a cap asks; accepting covers only those requests", () => {
  const g = new BudgetGuard({ maxCost: 1 })
  assert.equal(g.check(spent(0.1, 0, 1)).action, "ask")
  g.acceptUnpriced(1)
  assert.equal(g.check(spent(0.1, 0, 1)).action, "ok")
  assert.equal(g.check(spent(0.1, 0, 2)).action, "ask")
  // no cap: nothing to check, so no question
  assert.equal(new BudgetGuard().check(spent(0.1, 0, 3)).action, "ok")
})

test("without a cap, one notice when the session passes $1", () => {
  const g = new BudgetGuard()
  assert.deepEqual(g.check(spent(0.99)), { action: "ok", notices: [] })
  const v = g.check(spent(1.01))
  assert.match(v.action === "ok" ? v.notices[0] : "", /passed \$1\.00; set a cap with \/cap/)
  assert.deepEqual(g.check(spent(2)), { action: "ok", notices: [] })
})

test("USD parsing for caps, flags and config precedence", () => {
  assert.equal(parseUsd("2"), 2)
  assert.equal(parseUsd("$0.5"), 0.5)
  assert.equal(parseUsd(""), undefined)
  assert.equal(parseUsd("0"), "invalid")
  assert.equal(parseUsd("abc"), "invalid")
  assert.equal(parseArgs(["--max-cost", "2"]).maxCost, "2")
  assert.equal(parseArgs(["--max-turn-cost=0.25"]).maxTurnCost, "0.25")
  assert.match(parseArgs(["--max-cost", "-1"]).error ?? "", /positive amount in USD/)
  assert.deepEqual(resolveLimits({ maxCost: "3" }, { maxCost: 1 }, { RAPIDCODE_MAX_COST_USD: "2" }), { maxCost: 3, maxTurnCost: undefined, error: undefined })
  assert.equal(resolveLimits({}, { maxCost: 1 }, { RAPIDCODE_MAX_COST_USD: "2" }).maxCost, 2)
  assert.equal(resolveLimits({}, { maxCost: 1, maxTurnCost: 0.2 }, {}).maxTurnCost, 0.2)
  assert.match(resolveLimits({}, {}, { RAPIDCODE_MAX_COST_USD: "lots" }).error ?? "", /RAPIDCODE_MAX_COST_USD/)
  assert.equal(resolveLowBalance({}), 100)
  assert.equal(resolveLowBalance({ lowBalanceInr: 0 }), 0)
})

test("low-balance warning: threshold, no repeat within the window, repeat when the balance halves", async () => {
  let t = 0
  let bal: number | Error = 80
  const w = new BalanceWatch(async () => {
    if (bal instanceof Error) throw bal
    return bal
  }, 100, { now: () => t, maxAgeMs: 1000, rewarnMs: 10_000 })
  assert.equal(w.warning(), undefined) // nothing known yet; starts a refresh
  await w.refresh()
  assert.match(w.warning() ?? "", /low balance: ₹80\.00 left \(warning below ₹100\)/)
  assert.equal(w.warning(), undefined)
  bal = 30
  t = 2000 // stale: refresh starts in the background
  assert.equal(w.warning(), undefined)
  await w.refresh()
  assert.match(w.warning() ?? "", /₹30\.00/)
  bal = new Error("offline")
  t = 20_000
  w.warning()
  await w.refresh()
  assert.equal(w.last?.inr, 30) // a failed fetch keeps the last value
  bal = 500
  t = 40_000
  w.warning()
  await w.refresh()
  assert.equal(w.warning(), undefined)
  const off = new BalanceWatch(async () => 1, 0)
  await off.refresh()
  assert.equal(off.warning(), undefined)
  assert.equal(balanceInr({ balance_inr: "12.5" }), 12.5)
  assert.equal(balanceInr({}), undefined)
})
