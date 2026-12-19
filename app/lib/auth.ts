import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto"

import { pool } from "./db.ts"
import { appUrl, assertAuthConfigured, authSecret } from "./app-config.ts"
import { clientIp } from "./net.ts"
import { escapeHtml, mailButton, mailLayout, sendMail } from "./mail.ts"

// Accounts are managed here, in the app's own Postgres. The tables ("user", "account", "session", "verification") keep
// the layout they had under the previous auth library, so existing accounts and their passwords keep working.
//
// - Passwords: scrypt (N=16384, r=16, p=1, 64-byte key), stored as "salt:key" in hex on the credential account row.
// - Sessions: a random 32-byte token in an HttpOnly cookie. Only its SHA-256 is stored, so a leaked table can't be replayed.
// - Email links (verify, reset, change email): a random token, only its SHA-256 stored in "verification", single use.

export { appUrl, assertAuthConfigured, authSecret }

export class AuthError extends Error {
  constructor(message: string, readonly code: string) {
    super(message)
    this.name = "AuthError"
  }
}

export interface AuthUser {
  id: string
  name: string
  email: string
  emailVerified: boolean
  plan: string | null
  trialUsed: boolean
  trialEndsAt: string | Date | null
}

// --- passwords -----------------------------------------------------------------------------------------------------

const SCRYPT = { N: 16384, r: 16, p: 1, dkLen: 64 }

function scryptKey(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize("NFKC"),
      salt,
      SCRYPT.dkLen,
      { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 128 * SCRYPT.N * SCRYPT.r * 2 },
      (error, key) => (error ? reject(error) : resolve(key)),
    )
  })
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex")
  return `${salt}:${(await scryptKey(password, salt)).toString("hex")}`
}

export async function verifyPasswordHash(hash: string, password: string): Promise<boolean> {
  const [salt, key] = hash.split(":")
  if (!salt || !key) return false
  const expected = Buffer.from(key, "hex")
  const actual = await scryptKey(password, salt)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

// Checked against when an email has no account, so "no such account" costs the same time as "wrong password".
let dummyHash: Promise<string> | undefined
const getDummyHash = () => (dummyHash ??= hashPassword(randomBytes(16).toString("hex")))

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex")
const newToken = () => randomBytes(32).toString("base64url")

export const normalizeEmail = (email: string) => email.trim().toLowerCase()

// --- sessions --------------------------------------------------------------------------------------------------------

export const SESSION_COOKIE = "ctl_session"
const SESSION_DAYS = 7
// A session in use is pushed out to a full week again, but at most once a day so reads stay reads.
const SESSION_REFRESH_AFTER_SECONDS = 24 * 60 * 60

export function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined
  for (const part of header.split(";")) {
    const index = part.indexOf("=")
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim() || undefined
  }
  return undefined
}

function secureCookies(request: Request): boolean {
  const base = appUrl()
  if (base) return base.startsWith("https://")
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0].trim()
  return (proto ?? new URL(request.url).protocol.replace(":", "")) === "https"
}

export function sessionCookie(request: Request, token: string, maxAgeSeconds: number): string {
  const parts = [`${SESSION_COOKIE}=${token}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAgeSeconds}`]
  if (secureCookies(request)) parts.push("Secure")
  return parts.join("; ")
}

async function createSession(userId: string, request: Request): Promise<string> {
  const token = newToken()
  await pool.query(
    `INSERT INTO "session" (id, token, "userId", "expiresAt", "ipAddress", "userAgent")
     VALUES ($1, $2, $3, now() + make_interval(days => $4), $5, $6)`,
    [randomUUID(), sha256(token), userId, SESSION_DAYS, clientIp(request), (request.headers.get("user-agent") ?? "").slice(0, 300) || null],
  )
  return sessionCookie(request, token, SESSION_DAYS * 24 * 60 * 60)
}

const USER_COLUMNS = `u.id, u.name, u.email, u."emailVerified", u.plan, u."trialUsed", u."trialEndsAt"`

function toUser(row: Record<string, unknown>): AuthUser {
  return {
    id: String(row.id),
    name: String(row.name ?? ""),
    email: String(row.email),
    emailVerified: row.emailVerified === true,
    plan: (row.plan as string | null) ?? null,
    trialUsed: row.trialUsed === true,
    trialEndsAt: (row.trialEndsAt as string | Date | null) ?? null,
  }
}

/** The signed-in person for this request, or null. Throws only if the database is unreachable. */
export async function getSessionUser(request: Request): Promise<AuthUser | null> {
  const token = readCookie(request.headers.get("cookie"), SESSION_COOKIE)
  if (!token || token.length > 200) return null
  const { rows } = await pool.query(
    `SELECT ${USER_COLUMNS}, s.id AS "sessionId", (s."updatedAt" < now() - make_interval(secs => $2)) AS stale
     FROM "session" s JOIN "user" u ON u.id = s."userId"
     WHERE s.token = $1 AND s."expiresAt" > now()`,
    [sha256(token), SESSION_REFRESH_AFTER_SECONDS],
  )
  const row = rows[0]
  if (!row) return null
  if (row.stale) {
    void pool
      .query(`UPDATE "session" SET "expiresAt" = now() + make_interval(days => $2), "updatedAt" = now() WHERE id = $1`, [row.sessionId, SESSION_DAYS])
      .catch((error) => console.error("[auth] session refresh failed:", error))
  }
  return toUser(row)
}

/** Ends this request's session and returns the Set-Cookie value that clears it. */
export async function signOut(request: Request): Promise<string> {
  const token = readCookie(request.headers.get("cookie"), SESSION_COOKIE)
  if (token) await pool.query(`DELETE FROM "session" WHERE token = $1`, [sha256(token)]).catch((error) => console.error("[auth] sign-out failed:", error))
  return sessionCookie(request, "", 0)
}

// --- sign up / sign in -----------------------------------------------------------------------------------------------

export const MIN_PASSWORD = 8
export const MAX_PASSWORD = 128

async function userById(id: string): Promise<AuthUser | null> {
  const { rows } = await pool.query(`SELECT ${USER_COLUMNS} FROM "user" u WHERE u.id = $1`, [id])
  return rows[0] ? toUser(rows[0]) : null
}

export async function signUp(input: { name: string; email: string; password: string }, request: Request) {
  const email = normalizeEmail(input.email)
  if (input.password.length < MIN_PASSWORD || input.password.length > MAX_PASSWORD) {
    throw new AuthError(`Password must be ${MIN_PASSWORD}-${MAX_PASSWORD} characters.`, "INVALID_PASSWORD")
  }
  const hash = await hashPassword(input.password)
  const id = randomUUID()
  const client = await pool.connect()
  try {
    await client.query("BEGIN")
    const inserted = await client.query(
      `INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING RETURNING id`,
      [id, input.name.slice(0, 100), email],
    )
    if (!inserted.rows[0]) throw new AuthError("An account with that email already exists.", "USER_EXISTS")
    await client.query(
      `INSERT INTO "account" (id, "accountId", "providerId", "userId", password) VALUES ($1, $2, 'credential', $2, $3)`,
      [randomUUID(), id, hash],
    )
    await client.query("COMMIT")
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {})
    throw error
  } finally {
    client.release()
  }
  const user = (await userById(id)) as AuthUser
  return { user, setCookie: await createSession(id, request) }
}

/** The user for this email and password, or null. Takes the same time whether or not the account exists. */
export async function checkCredentials(emailInput: string, password: string): Promise<AuthUser | null> {
  const email = normalizeEmail(emailInput)
  if (!email || !password || password.length > 1024) return null
  const { rows } = await pool.query(
    `SELECT ${USER_COLUMNS}, a.password AS hash FROM "user" u
     JOIN "account" a ON a."userId" = u.id AND a."providerId" = 'credential'
     WHERE u.email = $1`,
    [email],
  )
  const row = rows[0]
  const ok = await verifyPasswordHash(row?.hash ?? (await getDummyHash()), password)
  return row && row.hash && ok ? toUser(row) : null
}

export async function signIn(input: { email: string; password: string }, request: Request) {
  const user = await checkCredentials(input.email, input.password)
  if (!user) throw new AuthError("Invalid email or password.", "INVALID_CREDENTIALS")
  return { user, setCookie: await createSession(user.id, request) }
}

// --- emailed links ---------------------------------------------------------------------------------------------------

type LinkKind = "verify-email" | "reset-password" | "change-email"
const LINK_TTL_SECONDS: Record<LinkKind, number> = {
  "verify-email": 24 * 60 * 60,
  "reset-password": 60 * 60,
  "change-email": 24 * 60 * 60,
}

async function issueLink(kind: LinkKind, userId: string, extra: Record<string, string> = {}): Promise<string> {
  const token = newToken()
  // One outstanding link of a kind per person: asking again replaces the earlier link.
  await pool.query(`DELETE FROM "verification" WHERE identifier LIKE $1`, [`${kind}:${userId}:%`])
  await pool.query(
    `INSERT INTO "verification" (id, identifier, value, "expiresAt") VALUES ($1, $2, $3, now() + make_interval(secs => $4))`,
    [randomUUID(), `${kind}:${userId}:${sha256(token)}`, JSON.stringify({ userId, ...extra }), LINK_TTL_SECONDS[kind]],
  )
  return token
}

// Reads and deletes the link in one statement, so it works once even if clicked twice at the same moment.
async function consumeLink(kind: LinkKind, token: string): Promise<Record<string, string> | null> {
  if (!token || token.length > 200) return null
  const { rows } = await pool.query(
    `DELETE FROM "verification" WHERE identifier LIKE $1 AND "expiresAt" > now() RETURNING value`,
    [`${kind}:%:${sha256(token)}`],
  )
  if (!rows[0]) return null
  try {
    return JSON.parse(rows[0].value) as Record<string, string>
  } catch {
    return null
  }
}

function linkUrl(request: Request | undefined, path: string, token: string): string {
  const base = appUrl() ?? (request ? new URL(request.url).origin : "")
  return `${base}${path}?token=${encodeURIComponent(token)}`
}

const mailBody = (name: string, text: string, url: string, label: string) =>
  `<p style="margin:0 0 6px;font-size:15px;color:#333;">Hi ${escapeHtml(name || "there")},</p>
   <p style="margin:0 0 4px;font-size:15px;color:#333;">${text}</p>
   ${mailButton(url, label)}
   <p style="margin:14px 0 0;font-size:13px;color:#777;">Button not working? Paste this into your browser:<br><a href="${escapeHtml(url)}" style="color:#1b7f87;word-break:break-all;">${escapeHtml(url)}</a></p>`

/** Emails the person a link that confirms their address. Never throws: a mail failure is logged and shown via recentMailFailure(). */
export async function sendVerificationForUser(userId: string, request?: Request) {
  try {
    const user = await userById(userId)
    if (!user || user.emailVerified) return
    const url = linkUrl(request, "/verify-email", await issueLink("verify-email", user.id, { email: user.email }))
    await sendMail({
      to: user.email,
      subject: "Verify your Controller email",
      html: mailLayout({
        heading: "Verify your email",
        bodyHtml: mailBody(user.name, "Confirm this address to unlock your Controller Console — agents that research, build and deliver.", url, "Verify email"),
        footer: "If you didn't create a Controller account, ignore this email.",
      }),
    })
  } catch (error) {
    console.error("[auth] sendVerificationEmail failed:", error)
  }
}

/** Emails a reset link when the address has an account; returns the same either way. */
export async function requestPasswordReset(emailInput: string, request?: Request) {
  const { rows } = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [normalizeEmail(emailInput)])
  const user = rows[0] ? await userById(rows[0].id) : null
  if (!user) return
  const url = linkUrl(request, "/reset-password", await issueLink("reset-password", user.id))
  await sendMail({
    to: user.email,
    subject: "Reset your Controller password",
    html: mailLayout({
      heading: "Reset your password",
      bodyHtml: mailBody(user.name, "We got a request to reset the password on your Controller account. The link works once and expires in 1 hour.", url, "Reset password"),
      footer: "If you didn't request a reset, ignore this email — your password stays the same.",
    }),
  })
}

/** Sets a new password from an emailed link and signs the account out everywhere. */
export async function resetPassword(token: string, newPassword: string) {
  if (newPassword.length < MIN_PASSWORD || newPassword.length > MAX_PASSWORD) {
    throw new AuthError(`Password must be ${MIN_PASSWORD}-${MAX_PASSWORD} characters.`, "INVALID_PASSWORD")
  }
  const link = await consumeLink("reset-password", token)
  if (!link?.userId) throw new AuthError("Invalid or expired token.", "INVALID_TOKEN")
  const hash = await hashPassword(newPassword)
  const updated = await pool.query(
    `UPDATE "account" SET password = $2, "updatedAt" = now() WHERE "userId" = $1 AND "providerId" = 'credential'`,
    [link.userId, hash],
  )
  if (!updated.rowCount) {
    await pool.query(
      `INSERT INTO "account" (id, "accountId", "providerId", "userId", password) VALUES ($1, $2, 'credential', $2, $3)`,
      [randomUUID(), link.userId, hash],
    )
  }
  // A reset is what people do after a break-in, so every existing session ends here.
  await pool.query(`DELETE FROM "session" WHERE "userId" = $1`, [link.userId])
}

/** Emails a confirmation link to the NEW address; the change only applies once it is clicked. */
export async function requestEmailChange(user: AuthUser, newEmailInput: string, request?: Request) {
  const newEmail = normalizeEmail(newEmailInput)
  const taken = await pool.query(`SELECT 1 FROM "user" WHERE email = $1`, [newEmail])
  if (taken.rows[0]) throw new AuthError("That email is already in use.", "EMAIL_TAKEN")
  const url = linkUrl(request, "/verify-email", await issueLink("change-email", user.id, { newEmail }))
  await sendMail({
    to: newEmail,
    subject: "Confirm your new Controller email",
    html: mailLayout({
      heading: "Confirm your new email",
      bodyHtml: mailBody(user.name, "Confirm this address to make it the email on your Controller account.", url, "Confirm email"),
      footer: "If you didn't ask to change your Controller email, ignore this message.",
    }),
  })
}

/** Uses a link from /verify-email: "verified" confirms the address, "email-changed" moves the account to the new one. */
export async function consumeEmailLink(token: string): Promise<"verified" | "email-changed" | null> {
  const change = await consumeLink("change-email", token)
  if (change?.userId && change.newEmail) {
    try {
      await pool.query(`UPDATE "user" SET email = $2, "emailVerified" = true, "updatedAt" = now() WHERE id = $1`, [change.userId, change.newEmail])
      return "email-changed"
    } catch {
      return null // the address was taken in the meantime (UNIQUE violation)
    }
  }
  const verify = await consumeLink("verify-email", token)
  if (verify?.userId) {
    // Only if the account still has the address the link was sent to.
    const updated = await pool.query(
      `UPDATE "user" SET "emailVerified" = true, "updatedAt" = now() WHERE id = $1 AND email = $2`,
      [verify.userId, verify.email],
    )
    return updated.rowCount ? "verified" : null
  }
  return null
}
