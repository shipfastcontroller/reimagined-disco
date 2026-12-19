import {
  isRailwayInfraError,
  railwayConfigured,
  railwayCreateSandbox,
  railwayExec,
  railwayFindRunning,
  railwayTerminate,
  railwayWriteFile,
  type RailwayBox,
} from "./box-railway.ts"
import { addSandboxSeconds } from "./db.ts"
import { kvDel, kvGet, kvSet } from "./store.ts"
import { creditBalances, debitCredits } from "./credits.ts"
import type { PlanKind } from "./tier.ts"

const STEP_TIMEOUT_MS = 120_000
const BOX_KEY = (runId: string) => `box:${runId}`

export interface BoxRunResult {
  ok: boolean
  output: string
}

interface RunBox {
  id: string
  sandbox: RailwayBox
  // True when this run had a sandbox earlier that was taken away, so files from earlier commands are gone.
  reset: boolean
}

const hadBox = new Set<string>()

interface BoxOptions {
  // Reserved for plan-specific sandbox settings. Railway sandboxes cannot filter outbound traffic by domain, so the
  // Free plan's registry-only egress allowlist is not enforced (see AGENTS.md).
  restrictEgress?: boolean
}

const clip = (s: string, max = 6000) => (s.length > max ? s.slice(0, max) + "…" : s)

// True when the failure is the sandbox provider itself — capacity, its spend cap, or transport — rather than the
// person's credits or their command. Those get a distinct message so the model never tells the user their balance
// is the problem when it is not.
function boxInfraError(error: unknown): boolean {
  const msg = String((error as Error)?.message ?? error)
  if (isRailwayInfraError(error)) return true
  return /RAILWAY_TOKEN|Too many sandboxes|sandbox(es)? .*(limit|cap)|usage limit|spend limit|RESOURCE_EXHAUSTED|UNAVAILABLE|DEADLINE_EXCEEDED|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|fetch failed|network error/i.test(msg)
}

const BOX_UNAVAILABLE =
  "The sandbox computer is temporarily unavailable — the compute provider refused the request or could not be reached " +
  "(a capacity or spend limit on our side, NOT the person's compute credits; their balance is fine). " +
  "Tell the user the computer is temporarily unavailable and to try again later, and continue the task without the shell if you can."

// One persistent sandbox per run, used by the sandbox_exec tool. Railway assigns the sandbox id, so it is stored in
// Postgres (goal_kv): that is how a restarted process re-attaches to the run's box. When the id is stored but the box
// is gone (Railway's idle timeout destroyed it), a new one is created and the caller is told files were lost. The box
// holds no secrets and is created ISOLATED, with no route to this app's private network.
async function createOrAttachBox(runId: string): Promise<RunBox> {
  if (!railwayConfigured()) throw new Error("RAILWAY_TOKEN is not set")
  const stored = await kvGet<string>(BOX_KEY(runId))
  if (stored) {
    const existing = await railwayFindRunning(stored)
    if (existing) {
      hadBox.add(runId)
      return { id: existing.id, sandbox: existing, reset: false }
    }
  }

  const reset = Boolean(stored) || hadBox.has(runId)
  const sandbox = await railwayCreateSandbox()
  hadBox.add(runId)
  // Expiring the row is safe (a new box is made on the next command) and keeps goal_kv bounded.
  await kvSet(BOX_KEY(runId), sandbox.id, { ex: 7 * 24 * 60 * 60 })
  return { id: sandbox.id, sandbox, reset }
}

// Concurrent callers for one run (the eager warm-up and the first command) share one creation: without this each
// would create its own sandbox, since a Railway sandbox has no caller-chosen name to collide on.
const pending = new Map<string, Promise<RunBox>>()
function getOrCreateBox(runId: string, _opts?: BoxOptions): Promise<RunBox> {
  let inflight = pending.get(runId)
  if (!inflight) {
    inflight = createOrAttachBox(runId).finally(() => pending.delete(runId))
    pending.set(runId, inflight)
  }
  return inflight
}

async function runBoxCommand(box: RunBox, command: string, timeoutMs = STEP_TIMEOUT_MS): Promise<BoxRunResult> {
  try {
    const out = await railwayExec(box.sandbox, command, timeoutMs)
    return { ok: out.ok, output: clip(out.output || (out.ok ? "" : "Command failed.")) }
  } catch (error) {
    return { ok: false, output: boxInfraError(error) ? BOX_UNAVAILABLE : clip(String((error as Error)?.message ?? error), 2000) }
  }
}

async function deleteRunBox(runId: string) {
  const id = await kvGet<string>(BOX_KEY(runId))
  if (!id) return
  await kvDel(BOX_KEY(runId)).catch(() => {})
  await railwayTerminate(id)
}

// Runs one shell command for a run: refuses it when the person's compute credits are used up, runs the command
// in the run's own sandbox (created on first use), then charges the seconds it took (1¢/second, debited after
// the fact since the duration is only known then — the pre-check above is what keeps an empty balance from
// running commands). The operator's API key is not charged.
export async function execInRunBox(
  runId: string,
  userId: string,
  plan: PlanKind | "operator",
  command: string,
  timeoutMs: number,
): Promise<BoxRunResult> {
  if (plan !== "operator") {
    try {
      const balance = await creditBalances(userId, plan)
      if (balance.weekCents <= 0 || balance.monthCents <= 0) {
        return {
          ok: false,
          output: "Compute credits are used up for this cycle — they refill weekly and monthly. Continue without the shell, or give the user what you have.",
        }
      }
    } catch (error) {
      console.error("[box] credit check failed:", error) // fail open: a database blip should not stop a task
    }
  }
  const started = Date.now()
  try {
    const box = await getOrCreateBox(runId, { restrictEgress: plan === "free" })
    const result = await runBoxCommand(box, command, timeoutMs)
    return box.reset
      ? { ...result, output: `[A fresh sandbox was started because the previous one was reclaimed; files from earlier commands are gone.]\n${result.output}` }
      : result
  } catch (error) {
    if (boxInfraError(error)) return { ok: false, output: BOX_UNAVAILABLE }
    throw error
  } finally {
    if (plan !== "operator") {
      const seconds = Math.max(1, Math.ceil((Date.now() - started) / 1000))
      void addSandboxSeconds(userId, seconds).catch(() => {})
      // The balance can be drained between the pre-check and now (or by a manual adjustment): charge what is
      // left rather than letting the command run free. The window for that is a few seconds on a single instance.
      void debitCredits(userId, plan, seconds, "sandbox_exec", runId)
        .then(async (debit) => {
          if (debit.ok) return
          const cents = Math.min(debit.weekLeft, debit.monthLeft)
          if (cents > 0) await debitCredits(userId, plan, cents, "sandbox_exec", runId).catch(() => {})
        })
        .catch(() => {})
    }
  }
}

// Copies the person's attached text files into the run's sandbox (creating it if needed). Returns the paths that were
// written. The files live only as long as the box does.
export async function putFilesInBox(
  runId: string,
  files: { path: string; content: string }[],
  opts?: BoxOptions,
): Promise<string[]> {
  const box = await getOrCreateBox(runId, opts)
  const written: string[] = []
  for (const file of files) {
    if (await railwayWriteFile(box.sandbox, file.path, file.content).catch(() => false)) written.push(file.path)
  }
  return written
}

// The run is over: remove its sandbox.
export async function endRunBox(runId: string) {
  hadBox.delete(runId)
  await deleteRunBox(runId)
}

// Eagerly create the run's sandbox at run start so the first sandbox_exec finds a warm box instead of paying
// create latency. Railway destroys it after its idle timeout if the run never touches the shell.
export async function warmRunBox(runId: string, opts?: BoxOptions) {
  try {
    await getOrCreateBox(runId, opts)
  } catch (error) {
    console.warn("[box] warm-up failed:", error)
  }
}
