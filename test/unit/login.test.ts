import { test } from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { browserLogin, pkce } from "../../src/auth/login.js"
import { siteOf } from "../../src/commands/login.js"

/** A stand-in Rapid Router: /auth/keys checks the PKCE verifier against the challenge the browser saw. */
async function fakeRouter(seen: { challenge?: string }) {
  const bodies: any[] = []
  const server = http.createServer((req, res) => {
    let raw = ""
    req.on("data", (d) => (raw += d))
    req.on("end", () => {
      const body = JSON.parse(raw || "{}")
      bodies.push(body)
      const ok = body.code === "good" && crypto.createHash("sha256").update(body.code_verifier).digest("base64url") === seen.challenge
      res.writeHead(ok ? 200 : 400, { "content-type": "application/json" })
      res.end(JSON.stringify(ok ? { ok: true, data: { key: "sk-rr-v1-fromoauth" }, key: "sk-rr-v1-fromoauth" } : { ok: false, error: { code: body.code === "good" ? "verifier_mismatch" : "bad_code", message: "no" } }))
    })
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`, bodies, close: () => server.close() }
}

test("pkce: the challenge is base64url SHA-256 of the verifier", () => {
  const { verifier, challenge } = pkce()
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(challenge, crypto.createHash("sha256").update(verifier).digest("base64url"))
  assert.equal(siteOf("https://rapidrouter.ai/api/v1"), "https://rapidrouter.ai")
})

test("browser login: approval page gets a loopback callback and S256 challenge; the code is exchanged for a key", async () => {
  const seen: { challenge?: string } = {}
  const rr = await fakeRouter(seen)
  try {
    const key = await browserLogin({
      site: "https://rapidrouter.example",
      base: rr.base,
      say: () => {},
      open: (url) => {
        const u = new URL(url)
        assert.equal(u.origin + u.pathname, "https://rapidrouter.example/oauth/authorize")
        assert.equal(u.searchParams.get("code_challenge_method"), "S256")
        seen.challenge = u.searchParams.get("code_challenge")!
        const cb = new URL(u.searchParams.get("callback_url")!)
        assert.equal(cb.hostname, "localhost", "Rapid Router accepts http callbacks only on localhost")
        assert.equal(u.searchParams.get("app_name"), "RapidCode")
        // a request without the random callback token is ignored
        void fetch(`${cb.origin}/callback/wrong?code=evil`).then(() => fetch(`${cb.href}?code=good`))
      },
    })
    assert.equal(key, "sk-rr-v1-fromoauth")
    assert.equal(rr.bodies.length, 1, "only the real callback reached the exchange")
  } finally {
    rr.close()
  }
})

test("browser login: a denied approval and a bad code give readable errors", async () => {
  const seen: { challenge?: string } = {}
  const rr = await fakeRouter(seen)
  try {
    await assert.rejects(
      browserLogin({ site: "https://x", base: rr.base, say: () => {}, open: (url) => void fetch(`${new URL(url).searchParams.get("callback_url")}?error=access_denied`) }),
      /Sign-in failed: access_denied/,
    )
    await assert.rejects(
      browserLogin({
        site: "https://x",
        base: rr.base,
        say: () => {},
        open: (url) => {
          seen.challenge = new URL(url).searchParams.get("code_challenge")!
          void fetch(`${new URL(url).searchParams.get("callback_url")}?code=stale`)
        },
      }),
      /the code was not recognised/,
    )
    await assert.rejects(browserLogin({ site: "https://x", base: rr.base, say: () => {}, open: () => {}, timeoutMs: 50 }), /timed out/)
  } finally {
    rr.close()
  }
})
