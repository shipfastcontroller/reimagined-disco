// Transactional email via Maileroo (https://maileroo.com). Two sending identities:
//   MAILEROO_API_KEY + MAILEROO_FROM      — the main sender (Maileroo's default/free domain,
//                                         which the big consumer providers accept)
//   MAILEROO_BACKUP_API_KEY + MAILEROO_BACKUP_FROM — the backup sender (a verified custom
//                                         domain, which reaches addresses the free tier can't)
// Routing: recipients at major consumer providers try the main sender first and fall back to
// the backup on failure; every other recipient goes straight to the backup (the free sender
// can't reach custom domains) and is never retried through the main sender. Both main vars
// are REQUIRED at boot (assertMailConfigured); the backup pair is optional — without it,
// non-major recipients simply use the main sender as before.

const API = "https://smtp.maileroo.com/api/v2/emails"

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string)
}

// Branded shell for transactional mail: inline styles only (email clients strip <style>), a
// recognizable header, one clear button, and a footer that says why the person got the email —
// the details spam filters look for that a bare "click here" paragraph lacks.
export function mailLayout(opts: { heading: string; bodyHtml: string; footer?: string }) {
  const footer =
    opts.footer ??
    "If you didn't request this, you can ignore this email — nothing happens without the link."
  return `<!DOCTYPE html>
<html><body style="margin:0;padding:0;background:#f4f4f2;font-family:Arial,Helvetica,sans-serif;">
  <div style="max-width:520px;margin:0 auto;padding:32px 16px;">
    <div style="font-size:20px;font-weight:bold;color:#111;padding:0 4px 20px;">Relink</div>
    <div style="background:#ffffff;border:1px solid #e4e4e0;border-radius:10px;padding:28px 24px;">
      <h1 style="margin:0 0 14px;font-size:19px;color:#111;">${opts.heading}</h1>
      ${opts.bodyHtml}
    </div>
    <p style="margin:18px 4px 0;font-size:12px;line-height:1.5;color:#8a8a85;">
      ${escapeHtml(footer)}<br>Relink · you're receiving this because you have a Relink account.
    </p>
  </div>
</body></html>`
}

// Bulletproof button: table-based so Outlook doesn't eat it; the URL is escaped for the href.
export function mailButton(url: string, label: string) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:18px 0 6px;"><tr>
    <td style="background:#111;border-radius:8px;">
      <a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;">${escapeHtml(label)}</a>
    </td></tr></table>`
}

export function mailConfigured() {
  return Boolean(process.env.MAILEROO_API_KEY?.trim() && process.env.MAILEROO_FROM?.trim())
}

// Called once at startup: crash early rather than run with verification and password reset silently broken.
export function assertMailConfigured() {
  const missing = ["MAILEROO_API_KEY", "MAILEROO_FROM"].filter((name) => !process.env[name]?.trim())
  if (missing.length) {
    throw new Error(`${missing.join(" and ")} must be set: Relink sends verification and password-reset email through Maileroo and will not start without it.`)
  }
  if (!process.env.MAILEROO_BACKUP_API_KEY?.trim() || !process.env.MAILEROO_BACKUP_FROM?.trim()) {
    console.warn("[mail] MAILEROO_BACKUP_API_KEY/MAILEROO_BACKUP_FROM not set — recipients outside the major providers will use the main sender.")
  }
}

export interface MailResult {
  ok: boolean
  /** Why the send failed, safe to show the person who asked for the email. */
  reason?: string
}

// The reason the most recent sendMail call failed (or null). Read right after triggering a
// send — verification, password reset — so the page can say why nothing arrived instead of
// silently claiming it was sent.
let lastMailFailure: { reason: string; at: number } | null = null

export function recentMailFailure(maxAgeMs = 60_000): string | null {
  return lastMailFailure && Date.now() - lastMailFailure.at < maxAgeMs ? lastMailFailure.reason : null
}

function fail(reason: string): MailResult {
  lastMailFailure = { reason, at: Date.now() }
  return { ok: false, reason }
}

// Accepts "Name <addr@host>" or a bare "addr@host".
function parseFrom(value: string): { address: string; display_name?: string } {
  const m = value.match(/^\s*(.*?)\s*<([^>]+)>\s*$/)
  if (m) {
    const name = m[1].replace(/^"|"$/g, "").trim()
    return { address: m[2].trim(), ...(name ? { display_name: name } : {}) }
  }
  return { address: value.trim() }
}

interface MailTransport {
  key: string
  from: string
}

function mailTransport(envPrefix: string): MailTransport | null {
  const key = process.env[`${envPrefix}API_KEY`]?.trim()
  const from = process.env[`${envPrefix}FROM`]?.trim()
  return key && from ? { key, from } : null
}

// Major consumer mail providers: exact domains plus prefix rules so regional variants
// (outlook.co.uk, yahoo.fr, hotmail.com.br…) are covered without listing every suffix.
// A false positive only costs one extra API call — the backup sender still gets its try.
const MAJOR_PROVIDER_EXACT = new Set([
  "gmail.com", "googlemail.com",
  "proton.me", "protonmail.com", "protonmail.ch", "pm.me",
  "icloud.com", "me.com", "mac.com",
  "yahoo.com", "ymail.com", "rocketmail.com", "aol.com",
  "zoho.com", "zohomail.com",
  "gmx.com", "gmx.net", "mail.com",
  "tuta.com", "tuta.io", "tutanota.com", "tutanota.de",
])
const MAJOR_PROVIDER_PREFIX = [
  "outlook.", "hotmail.", "live.", "msn.",
  "yahoo.", "ymail.", "rocketmail.",
  "gmx.", "protonmail.", "tuta.", "tutanota.",
]

export function isMajorProviderDomain(domain: string): boolean {
  const d = domain.trim().toLowerCase()
  return MAJOR_PROVIDER_EXACT.has(d) || MAJOR_PROVIDER_PREFIX.some((p) => d.startsWith(p))
}

async function sendViaMaileroo(t: MailTransport, opts: { to: string; subject: string; html: string; text?: string }): Promise<MailResult> {
  try {
    const res = await fetch(API, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "X-Api-Key": t.key,
      },
      body: JSON.stringify({
        from: parseFrom(t.from),
        to: { address: opts.to },
        subject: opts.subject,
        html: opts.html,
        plain: opts.text ?? opts.html.replace(/<[^>]+>/g, ""),
      }),
    })
    if (!res.ok) {
      const detail = await res.text().catch(() => "")
      console.error(`[mail] maileroo ${res.status} via ${parseFrom(t.from).address}: ${detail}`)
      // Maileroo errors are JSON like {"message":"..."} — surface its message when there is one.
      let reason = `The mail service rejected the email (HTTP ${res.status}).`
      try {
        const message = (JSON.parse(detail) as { message?: unknown })?.message
        if (typeof message === "string" && message.trim()) reason += ` ${message.trim().slice(0, 200)}`
      } catch {}
      return fail(reason)
    }
    lastMailFailure = null
    return { ok: true }
  } catch (error) {
    console.error("[mail] send failed:", error)
    return fail("The mail service could not be reached.")
  }
}

export async function sendMail(opts: { to: string; subject: string; html: string; text?: string }): Promise<MailResult> {
  const domain = opts.to.split("@").pop()?.trim() ?? ""
  const main = mailTransport("MAILEROO_")
  const backup = mailTransport("MAILEROO_BACKUP_")
  if (!main && !backup) {
    console.warn(`[mail] MAILEROO_API_KEY/MAILEROO_FROM not set — skipping "${opts.subject}" to ${opts.to}`)
    return fail("The mail service is not configured on the server.")
  }

  if (isMajorProviderDomain(domain)) {
    // Big consumer providers: the free sender has the reputation — try it first, then the
    // custom-domain backup if it refuses or fails.
    let mainFailure: MailResult | null = null
    if (main) {
      const r = await sendViaMaileroo(main, opts)
      if (r.ok) return r
      mainFailure = r
    }
    if (backup) return sendViaMaileroo(backup, opts)
    return mainFailure ?? fail("No mail sender is configured for this recipient.")
  }

  // Custom/other domains: straight to the backup sender — the free tier can't reach them,
  // and a backup failure is final (no retry through the main sender).
  if (backup) return sendViaMaileroo(backup, opts)
  if (main) return sendViaMaileroo(main, opts)
  return fail("The mail service is not configured for this recipient.")
}
