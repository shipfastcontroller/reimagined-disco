// Compute credits: every paid tool and model call debits the person's ledger (credit_ledger, one negative
// 'debit' row per charge). Grants are NOT ledger rows — they are computed constants per plan per cycle, anchored
// per user in credit_anchor, so crossing a weekly or monthly boundary simply resets the sums. Manual corrections
// can be written as 'adjust' rows (either sign); 'grant' rows are accepted by the schema but nothing writes them.
//
// The operator's bearer key and guests are exempt: debitCredits returns ok immediately for them.
//
// db.ts is imported on demand inside each function so a test (or a tool path) that never touches credits does
// not pull the pg pool in at module load.
import { sql } from "remix/data-table"

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_MS = 7 * DAY_MS

// What each plan is granted per cycle, in cents. Free: $2.50/week + $10/month; Trial: $12/week + $50/month.
export function creditGrants(plan: string | null | undefined): { weekly: number; monthly: number } {
  return plan === "trial" ? { weekly: 1200, monthly: 5000 } : { weekly: 250, monthly: 1000 }
}

// The operator's API key has no person behind it and guests have no account: neither is ever charged.
export function creditExempt(userId: string | null | undefined, plan: string | null | undefined) {
  return !userId || plan === "operator"
}

// Adds whole months the way Postgres' `interval '1 month'` does: the day clamps to the target month's last day
// (Jan 31 + 1 month = Feb 28/29), so cycles never skip or double a month.
function addMonths(date: Date, months: number) {
  const day = date.getDate()
  const out = new Date(date.getTime())
  out.setDate(1)
  out.setMonth(out.getMonth() + months)
  const lastDay = new Date(out.getFullYear(), out.getMonth() + 1, 0).getDate()
  out.setDate(Math.min(day, lastDay))
  return out
}

// The start of the current weekly and monthly credit cycles for an anchor. Pure date math (no DB) so the cycle
// boundaries are unit-testable; both windows always contain `now`.
export function creditCycle(anchor: Date, now: Date = new Date()): { weekStart: Date; monthStart: Date } {
  const weekIndex = Math.floor((now.getTime() - anchor.getTime()) / WEEK_MS)
  let monthIndex = (now.getFullYear() - anchor.getFullYear()) * 12 + (now.getMonth() - anchor.getMonth())
  if (addMonths(anchor, monthIndex).getTime() > now.getTime()) monthIndex -= 1
  return {
    weekStart: new Date(anchor.getTime() + Math.max(0, weekIndex) * WEEK_MS),
    monthStart: addMonths(anchor, Math.max(0, monthIndex)),
  }
}

// Balance shown to people never goes below zero; the spend check in debitCredits uses the raw sums instead.
export function remainingCents(grantCents: number, usedCents: number) {
  return Math.max(0, grantCents - usedCents)
}

async function db() {
  return import("./db.ts")
}

// Sets the person's cycle anchor on first use (first debit or first balance read). Idempotent.
export async function ensureCreditAnchor(userId: string) {
  const { db: database } = await db()
  await database.exec(sql`
    INSERT INTO credit_anchor (user_id) VALUES (${userId}) ON CONFLICT (user_id) DO NOTHING
  `)
}

type Exec = (statement: ReturnType<typeof sql>) => Promise<unknown>

async function anchorFor(exec: Exec, userId: string) {
  const result = (await exec(sql`SELECT anchored_at FROM credit_anchor WHERE user_id = ${userId}`)) as {
    rows?: { anchored_at: string | Date }[]
  }
  const anchored = result.rows?.[0]?.anchored_at
  if (!anchored) throw new Error("credit anchor missing")
  return new Date(anchored)
}

interface SpendRow {
  week_used: number
  month_used: number
}

// Cents already spent inside each cycle window. 'debit' rows are always negative deltas; 'adjust' rows count too
// (a negative adjust is a manual charge, a positive one a manual grant), while 'grant' rows never appear here.
function spendQuery(userId: string, weekStart: Date, monthStart: Date) {
  return sql`
    SELECT
      COALESCE(SUM(-delta_cents) FILTER (WHERE created_at >= ${weekStart.toISOString()}::timestamptz), 0)::int AS week_used,
      COALESCE(SUM(-delta_cents) FILTER (WHERE created_at >= ${monthStart.toISOString()}::timestamptz), 0)::int AS month_used
    FROM credit_ledger
    WHERE user_id = ${userId} AND kind IN ('debit', 'adjust')
  `
}

async function readSpend(
  exec: (statement: ReturnType<typeof sql>) => Promise<unknown>,
  userId: string,
  weekStart: Date,
  monthStart: Date,
): Promise<SpendRow> {
  const result = (await exec(spendQuery(userId, weekStart, monthStart))) as { rows?: SpendRow[] }
  return result.rows?.[0] ?? { week_used: 0, month_used: 0 }
}

export interface CreditBalances {
  weekCents: number
  monthCents: number
  weeklyGrantCents: number
  monthlyGrantCents: number
}

// What the person has left in each cycle right now, clamped at zero for display. The first call anchors the
// cycles, so balances are stable from then on.
export async function creditBalances(userId: string, plan: string | null | undefined): Promise<CreditBalances> {
  if (creditExempt(userId, plan)) return { weekCents: 0, monthCents: 0, weeklyGrantCents: 0, monthlyGrantCents: 0 }
  const grants = creditGrants(plan)
  const { db: database, select } = await db()
  await ensureCreditAnchor(userId)
  const anchor = await anchorFor((s) => database.exec(s), userId)
  const { weekStart, monthStart } = creditCycle(anchor)
  const rows = await select<SpendRow>(spendQuery(userId, weekStart, monthStart))
  const spent = rows[0] ?? { week_used: 0, month_used: 0 }
  return {
    weekCents: remainingCents(grants.weekly, spent.week_used),
    monthCents: remainingCents(grants.monthly, spent.month_used),
    weeklyGrantCents: grants.weekly,
    monthlyGrantCents: grants.monthly,
  }
}

export interface DebitResult {
  ok: boolean
  // Raw cents left in each cycle after the attempt (clamped at 0 when refused).
  weekLeft: number
  monthLeft: number
  detail?: string
}

const OUT_OF_CREDITS = "compute credits are used up for this cycle"

// Charges `cents` against both the weekly and the monthly allowance. The check and the insert happen in one
// transaction under a per-person advisory lock, so two concurrent calls cannot both spend the last cents.
// Nothing is written when either cycle would go below zero — the caller gets ok:false and refuses the tool.
export async function debitCredits(
  userId: string,
  plan: string | null | undefined,
  cents: number,
  reason: string,
  runId?: string,
): Promise<DebitResult> {
  if (creditExempt(userId, plan)) return { ok: true, weekLeft: 0, monthLeft: 0 }
  const amount = Math.floor(cents)
  if (!Number.isFinite(amount) || amount <= 0) {
    const balances = await creditBalances(userId, plan)
    return { ok: true, weekLeft: balances.weekCents, monthLeft: balances.monthCents }
  }
  const grants = creditGrants(plan)
  const { db: database } = await db()
  return database.transaction(async (tx) => {
    await tx.exec(sql`SELECT pg_advisory_xact_lock(hashtext(${"credits:" + userId}))`)
    await tx.exec(sql`INSERT INTO credit_anchor (user_id) VALUES (${userId}) ON CONFLICT (user_id) DO NOTHING`)
    const anchor = await anchorFor((s) => tx.exec(s), userId)
    const { weekStart, monthStart } = creditCycle(anchor)
    const spent = await readSpend((s) => tx.exec(s), userId, weekStart, monthStart)
    const weekLeft = grants.weekly - spent.week_used
    const monthLeft = grants.monthly - spent.month_used
    if (weekLeft < amount || monthLeft < amount) {
      return {
        ok: false,
        weekLeft: Math.max(0, weekLeft),
        monthLeft: Math.max(0, monthLeft),
        detail: `${OUT_OF_CREDITS} (${Math.max(0, weekLeft)}¢ left this week, ${Math.max(0, monthLeft)}¢ this month on the ${plan} plan)`,
      }
    }
    await tx.exec(sql`
      INSERT INTO credit_ledger (user_id, delta_cents, kind, reason, run_id)
      VALUES (${userId}, ${-amount}, 'debit', ${reason}, ${runId ?? null})
    `)
    return { ok: true, weekLeft: weekLeft - amount, monthLeft: monthLeft - amount }
  })
}

// Rough pre-run cost shown at preview (informational only — real debits are per call). Mirrors the debit
// prices in agent-tools.ts/agent.ts: 2¢ plan call, ~2¢ of turn calls per step, 1¢ critic, plus per-tool prices.
const ESTIMATE_TOOL_CENTS: Record<string, number> = {
  sandbox_web_search: 4, // 3¢ per You.com query, plus margin
  sandbox_research: 50,
  sandbox_browse: 30, // ~3 minutes at 10¢/min
  sandbox_exec: 15, // ~15 seconds at 1¢/sec
  http_request: 1,
  composio_execute: 1,
  composio_write: 1,
}
export function estimatePlanCents(steps: { tool: string }[], plan?: string | null): number {
  const tools = steps.reduce((sum, step) => sum + (ESTIMATE_TOOL_CENTS[step.tool] ?? 0), 0)
  // Plan call (2¢) + one turn per step + critic (1¢), plus slack for extra turns and parse resamples.
  return 2 + steps.length * 3 + 1 + tools
}

export interface CreditLedgerRow {
  id: number
  delta_cents: number
  kind: string
  reason: string
  run_id: string | null
  created_at: string | Date
}

// The person's most recent ledger rows, for the Usage popover.
export async function recentDebits(userId: string, limit = 10): Promise<CreditLedgerRow[]> {
  if (!userId) return []
  const { select } = await db()
  return select<CreditLedgerRow>(sql`
    SELECT id, delta_cents, kind, reason, run_id, created_at
    FROM credit_ledger WHERE user_id = ${userId}
    ORDER BY created_at DESC, id DESC LIMIT ${Math.max(1, Math.min(50, Math.floor(limit)))}
  `)
}
