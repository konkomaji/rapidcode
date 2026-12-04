import crypto from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"

export interface LoginOptions {
  /** Rapid Router site, e.g. https://rapidrouter.ai (the approval page lives at /oauth/authorize). */
  site: string
  /** API base, e.g. https://rapidrouter.ai/api/v1 (the code is exchanged at /auth/keys). */
  base: string
  /** Opens the approval page; the URL is also printed in case no browser opens. */
  open: (url: string) => void
  /** Tells the user what is happening. */
  say: (line: string) => void
  /** How long to wait for the approval, in ms (default 5 minutes). */
  timeoutMs?: number
  signal?: AbortSignal
}

const b64url = (b: Buffer) => b.toString("base64url")

/** PKCE pair: a random verifier and its S256 challenge. */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = b64url(crypto.randomBytes(32))
  return { verifier, challenge: b64url(crypto.createHash("sha256").update(verifier).digest()) }
}

const PAGE = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui,sans-serif;background:#141615;color:#ECECEA;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><svg width="48" height="48" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#1F211F"/><path d="M7.5 10l6 6-6 6" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M16.5 10l6 6-6 6" fill="none" stroke="#42D392" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></svg><h1 style="font-size:20px">${title}</h1><p style="color:#9C9F9A">${body}</p></div>`

/**
 * "Sign in with Rapid Router": open the approval page, receive the code on a one-time loopback address,
 * exchange it with the PKCE verifier for a new API key on the user's account. Returns the key.
 * The callback path carries a random token, so another page cannot inject a code.
 */
export async function browserLogin(o: LoginOptions): Promise<string> {
  const { verifier, challenge } = pkce()
  const token = b64url(crypto.randomBytes(16))
  let settle!: (r: { code?: string; error?: string }) => void
  const got = new Promise<{ code?: string; error?: string }>((r) => (settle = r))

  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://localhost")
    if (u.pathname !== `/callback/${token}`) {
      res.writeHead(404).end()
      return
    }
    const code = u.searchParams.get("code")
    const error = u.searchParams.get("error") ?? (code ? undefined : "no code in the reply")
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
    res.end(code ? PAGE("Signed in to RapidCode", "You can close this tab and go back to the terminal.") : PAGE("Sign-in did not finish", "Go back to the terminal and run rapidcode login again."))
    settle(code ? { code } : { error })
  })
  // Rapid Router accepts http callbacks only on "localhost"; the browser may resolve that to 127.0.0.1 or ::1,
  // so listen on both loopback addresses with the same port (never on a public interface)
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  const port = (server.address() as AddressInfo).port
  const v6 = http.createServer(server.listeners("request")[0] as http.RequestListener)
  await new Promise<void>((r) => {
    v6.once("error", () => r())
    v6.listen(port, "::1", r)
  })
  const callback = `http://localhost:${port}/callback/${token}`
  const url = `${o.site.replace(/\/$/, "")}/oauth/authorize?${new URLSearchParams({ callback_url: callback, code_challenge: challenge, code_challenge_method: "S256", app_name: "RapidCode" })}`

  const timer = setTimeout(() => settle({ error: "timed out waiting for the approval" }), o.timeoutMs ?? 5 * 60_000)
  const onAbort = () => settle({ error: "cancelled" })
  o.signal?.addEventListener("abort", onAbort)
  try {
    o.say("Opening Rapid Router in your browser to approve RapidCode.")
    o.say(`If it does not open, visit:\n  ${url}`)
    o.open(url)
    const r = await got
    if (!r.code) throw new Error(`Sign-in failed: ${r.error}`)
    const resp = await fetch(`${o.base.replace(/\/$/, "")}/auth/keys`, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "rapidcode" },
      body: JSON.stringify({ code: r.code, code_verifier: verifier }),
    })
    const j = (await resp.json().catch(() => ({}))) as { data?: { key?: string }; key?: string; error?: { code?: string; message?: string } }
    const key = j.data?.key ?? j.key
    if (!resp.ok || typeof key !== "string" || !key.startsWith("sk-rr-")) {
      const why = j.error?.code ?? `HTTP ${resp.status}`
      const hint = { code_expired: "the code expired (10 minutes)", code_consumed: "the code was already used", verifier_mismatch: "the reply did not match this sign-in", bad_code: "the code was not recognised" }[why]
      throw new Error(`Sign-in failed: ${hint ?? j.error?.message ?? why}. Run rapidcode login again.`)
    }
    return key
  } finally {
    clearTimeout(timer)
    o.signal?.removeEventListener("abort", onAbort)
    server.close()
    v6.close()
  }
}
