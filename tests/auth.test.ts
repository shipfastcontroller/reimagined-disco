import * as assert from "remix/assert"
import { describe, it } from "remix/test"

import { appUrl, authSecret } from "../app/lib/app-config.ts"
import { hashPassword, normalizeEmail, readCookie, sessionCookie, sha256, verifyPasswordHash } from "../app/lib/auth.ts"

describe("passwords", () => {
  it("round-trips and rejects a wrong password", async () => {
    const hash = await hashPassword("correct horse battery")
    assert.equal(await verifyPasswordHash(hash, "correct horse battery"), true)
    assert.equal(await verifyPasswordHash(hash, "correct horse batterz"), false)
  })

  it("salts every hash", async () => {
    assert.notEqual(await hashPassword("same password"), await hashPassword("same password"))
  })

  it("accepts a hash written by the previous auth library, so old accounts still log in", async () => {
    const legacy =
      "620a5a857eb679edf5b3c3c48c22e1e5:5da663673d8ef137d35aa168d16effd965828e348a8f01b48d2f56cf7fd9c8b76224c58ef72a8158bf50efe2d8ea9e708e2122dcaa0afc9828ac9e2f8d0afdb8"
    assert.equal(await verifyPasswordHash(legacy, "correct horse battery"), true)
    assert.equal(await verifyPasswordHash(legacy, "wrong"), false)
  })

  it("treats malformed hashes as a mismatch", async () => {
    assert.equal(await verifyPasswordHash("", "x"), false)
    assert.equal(await verifyPasswordHash("nocolon", "x"), false)
    assert.equal(await verifyPasswordHash("salt:", "x"), false)
  })
})

describe("cookies", () => {
  it("reads one cookie out of a header", () => {
    assert.equal(readCookie("a=1; ctl_session=abc; b=2", "ctl_session"), "abc")
    assert.equal(readCookie("a=1", "ctl_session"), undefined)
    assert.equal(readCookie(null, "ctl_session"), undefined)
    assert.equal(readCookie("xctl_session=evil", "ctl_session"), undefined)
  })

  it("sets HttpOnly and SameSite, and Secure on https only", () => {
    const https = sessionCookie(new Request("https://app.test/"), "tok", 60)
    assert.ok(https.includes("HttpOnly") && https.includes("SameSite=Lax") && https.includes("Secure"))
    const http = sessionCookie(new Request("http://localhost/"), "tok", 60)
    assert.ok(http.includes("HttpOnly") && !http.includes("Secure"))
  })

  it("clears with Max-Age=0", () => {
    assert.ok(sessionCookie(new Request("http://localhost/"), "", 0).includes("Max-Age=0"))
  })
})

describe("helpers", () => {
  it("normalizes email and hashes tokens", () => {
    assert.equal(normalizeEmail("  A@B.Com "), "a@b.com")
    assert.equal(sha256("x").length, 64)
  })

  it("prefers the new setting names and still reads the old ones", () => {
    const keep = { s: process.env.AUTH_SECRET, o: process.env.BETTER_AUTH_SECRET, u: process.env.APP_URL, v: process.env.BETTER_AUTH_URL }
    try {
      delete process.env.AUTH_SECRET
      delete process.env.APP_URL
      process.env.BETTER_AUTH_SECRET = "old-secret"
      process.env.BETTER_AUTH_URL = "https://old.example/"
      assert.equal(authSecret(), "old-secret")
      assert.equal(appUrl(), "https://old.example")
      process.env.AUTH_SECRET = "new-secret"
      process.env.APP_URL = "https://new.example"
      assert.equal(authSecret(), "new-secret")
      assert.equal(appUrl(), "https://new.example")
    } finally {
      for (const [key, value] of [["AUTH_SECRET", keep.s], ["BETTER_AUTH_SECRET", keep.o], ["APP_URL", keep.u], ["BETTER_AUTH_URL", keep.v]] as const) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
})
