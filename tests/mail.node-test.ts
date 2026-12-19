import assert from "node:assert/strict"
import { afterEach, beforeEach, describe, it, mock } from "node:test"

import { assertMailConfigured, escapeHtml, isMajorProviderDomain, mailConfigured, sendMail } from "../app/lib/mail.ts"

describe("escapeHtml", () => {
  it("neutralizes markup, quotes and ampersands", () => {
    assert.equal(escapeHtml(`<a href="x">&'</a>`), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;")
  })

  it("stops a malicious display name becoming a link in an email", () => {
    const name = '<a href="https://evil.example">Click to verify</a>'
    assert.doesNotMatch(escapeHtml(name), /<a /)
  })

  it("leaves ordinary text alone", () => {
    assert.equal(escapeHtml("Ada Lovelace"), "Ada Lovelace")
  })
})

describe("sending mail through Maileroo", () => {
  beforeEach(() => {
    process.env.MAILEROO_API_KEY = "key"
    process.env.MAILEROO_FROM = "Relink <hello@example.com>"
  })
  afterEach(() => {
    mock.restoreAll()
    for (const name of ["MAILEROO_API_KEY", "MAILEROO_FROM", "MAILEROO_BACKUP_API_KEY", "MAILEROO_BACKUP_FROM"]) delete process.env[name]
  })

  const capture = (res: Response) => {
    const calls: { url: string; init: RequestInit }[] = []
    mock.method(globalThis, "fetch", async (url: string | URL, init: RequestInit) => {
      calls.push({ url: String(url), init })
      return res
    })
    return calls
  }

  it("is only configured when both settings exist", () => {
    assert.equal(mailConfigured(), true)
    delete process.env.MAILEROO_FROM
    assert.equal(mailConfigured(), false)
  })

  it("sends the right request, splitting 'Name <address>'", async () => {
    const calls = capture(new Response("{}", { status: 200 }))
    assert.equal((await sendMail({ to: "a@b.test", subject: "Hi", html: "<p>Hello</p>" })).ok, true)
    assert.equal(calls[0].url, "https://smtp.maileroo.com/api/v2/emails")
    assert.equal((calls[0].init.headers as Record<string, string>)["X-Api-Key"], "key")
    const body = JSON.parse(String(calls[0].init.body))
    assert.deepEqual(body.from, { address: "hello@example.com", display_name: "Relink" })
    assert.deepEqual(body.to, { address: "a@b.test" })
    assert.equal(body.html, "<p>Hello</p>")
    assert.equal(body.plain, "Hello")
  })

  it("accepts a bare sender address", async () => {
    process.env.MAILEROO_FROM = "hello@example.com"
    const calls = capture(new Response("{}"))
    await sendMail({ to: "a@b.test", subject: "Hi", html: "x" })
    assert.deepEqual(JSON.parse(String(calls[0].init.body)).from, { address: "hello@example.com" })
  })

  it("reports failure instead of throwing", async () => {
    mock.method(console, "error", () => {})
    capture(new Response("bad key", { status: 401 }))
    const rejected = await sendMail({ to: "a@b.test", subject: "Hi", html: "x" })
    assert.equal(rejected.ok, false)
    assert.match(rejected.reason ?? "", /HTTP 401/)
    mock.restoreAll()
    mock.method(console, "error", () => {})
    mock.method(globalThis, "fetch", async () => {
      throw new Error("offline")
    })
    const unreachable = await sendMail({ to: "a@b.test", subject: "Hi", html: "x" })
    assert.equal(unreachable.ok, false)
    assert.match(unreachable.reason ?? "", /could not be reached/)
  })

  it("skips quietly (and says so) when not configured", async () => {
    delete process.env.MAILEROO_API_KEY
    const warn = mock.method(console, "warn", () => {})
    const calls = capture(new Response("{}"))
    assert.equal((await sendMail({ to: "a@b.test", subject: "Hi", html: "x" })).ok, false)
    assert.equal(calls.length, 0)
    assert.equal(warn.mock.callCount(), 1)
  })
})

describe("sender routing (main vs backup)", () => {
  beforeEach(() => {
    process.env.MAILEROO_API_KEY = "main-key"
    process.env.MAILEROO_FROM = "Main <m@freemail.test>"
    process.env.MAILEROO_BACKUP_API_KEY = "backup-key"
    process.env.MAILEROO_BACKUP_FROM = "Backup <b@custom.test>"
  })
  afterEach(() => {
    mock.restoreAll()
    for (const name of ["MAILEROO_API_KEY", "MAILEROO_FROM", "MAILEROO_BACKUP_API_KEY", "MAILEROO_BACKUP_FROM"]) delete process.env[name]
  })

  const senders = (calls: { init: RequestInit }[]) =>
    calls.map((c) => ({
      key: (c.init.headers as Record<string, string>)["X-Api-Key"],
      from: JSON.parse(String(c.init.body)).from.address,
    }))

  const captureSeq = (responses: Response[]) => {
    const calls: { init: RequestInit }[] = []
    let i = 0
    mock.method(globalThis, "fetch", async (_url: string | URL, init: RequestInit) => {
      calls.push({ init })
      return responses[Math.min(i++, responses.length - 1)]
    })
    return calls
  }

  it("knows the major providers", () => {
    for (const d of ["gmail.com", "outlook.co.uk", "proton.me", "yahoo.fr", "icloud.com", "gmx.net"]) {
      assert.equal(isMajorProviderDomain(d), true, d)
    }
    for (const d of ["company.com", "mail.example.org", "fastmail.com", "hey.com"]) {
      assert.equal(isMajorProviderDomain(d), false, d)
    }
  })

  it("sends major-provider mail through the main sender", async () => {
    const calls = captureSeq([new Response("{}")])
    const r = await sendMail({ to: "someone@gmail.com", subject: "Hi", html: "x" })
    assert.equal(r.ok, true)
    assert.deepEqual(senders(calls), [{ key: "main-key", from: "m@freemail.test" }])
  })

  it("sends custom-domain mail through the backup sender only", async () => {
    const calls = captureSeq([new Response("{}")])
    const r = await sendMail({ to: "someone@company.com", subject: "Hi", html: "x" })
    assert.equal(r.ok, true)
    assert.deepEqual(senders(calls), [{ key: "backup-key", from: "b@custom.test" }])
  })

  it("falls back to the backup when the main sender fails for a major provider", async () => {
    mock.method(console, "error", () => {})
    const calls = captureSeq([new Response("no", { status: 403 }), new Response("{}")])
    const r = await sendMail({ to: "someone@outlook.com", subject: "Hi", html: "x" })
    assert.equal(r.ok, true)
    assert.deepEqual(senders(calls), [
      { key: "main-key", from: "m@freemail.test" },
      { key: "backup-key", from: "b@custom.test" },
    ])
  })

  it("never retries the main sender when the backup fails for a custom domain", async () => {
    mock.method(console, "error", () => {})
    const calls = captureSeq([new Response("no", { status: 403 })])
    const r = await sendMail({ to: "someone@company.com", subject: "Hi", html: "x" })
    assert.equal(r.ok, false)
    assert.equal(calls.length, 1)
    assert.equal(senders(calls)[0].key, "backup-key")
  })

  it("uses the main sender for custom domains when no backup is configured", async () => {
    delete process.env.MAILEROO_BACKUP_API_KEY
    delete process.env.MAILEROO_BACKUP_FROM
    const calls = captureSeq([new Response("{}")])
    const r = await sendMail({ to: "someone@company.com", subject: "Hi", html: "x" })
    assert.equal(r.ok, true)
    assert.equal(senders(calls)[0].key, "main-key")
  })
})

describe("assertMailConfigured (startup check)", () => {
  afterEach(() => {
    delete process.env.MAILEROO_API_KEY
    delete process.env.MAILEROO_FROM
  })

  it("passes when both settings exist", () => {
    process.env.MAILEROO_API_KEY = "key"
    process.env.MAILEROO_FROM = "Relink <hello@example.com>"
    assert.doesNotThrow(() => assertMailConfigured())
  })

  it("throws naming every missing setting", () => {
    assert.throws(() => assertMailConfigured(), /MAILEROO_API_KEY and MAILEROO_FROM must be set/)
    process.env.MAILEROO_API_KEY = "key"
    assert.throws(() => assertMailConfigured(), /MAILEROO_FROM must be set/)
  })

  it("treats blank values as missing", () => {
    process.env.MAILEROO_API_KEY = "  "
    process.env.MAILEROO_FROM = "hello@example.com"
    assert.throws(() => assertMailConfigured(), /MAILEROO_API_KEY must be set/)
  })
})
