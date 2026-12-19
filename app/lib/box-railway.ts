import {
  RailwayAuthError,
  RailwayConnectionError,
  RailwayRateLimitError,
  Sandbox,
  SandboxFailedError,
  SandboxNotFoundError,
  SandboxTimeoutError,
} from "railway"

// Thin wrapper over the Railway sandbox SDK for per-run sandboxes. All policy (usage caps, credits, the stored
// sandbox id) stays in box.ts; this file only talks to Railway. Auth is a project token in RAILWAY_TOKEN (scoped to
// this service's environment, which is where the SDK creates sandboxes); the SDK reads it itself.
//
// Sandboxes are created ISOLATED (the SDK default): outbound internet only, no route to the environment's private
// network, so a command can never reach this app's Postgres. Never pass networkIsolation: "PRIVATE" here.

export type RailwayBox = Sandbox

const IDLE_DESTROY_MINUTES = 10 // Railway deletes the sandbox after this long unused, so a crashed process cannot leak one
const MAX_STREAM_CHARS = 200_000 // per stream; a command that prints more is cut here instead of filling memory

export const railwayConfigured = () => Boolean(process.env.RAILWAY_TOKEN || process.env.RAILWAY_API_TOKEN)

// A still-usable sandbox with this id, or null when it is gone (idle timeout destroyed it, or the run never had one).
export async function railwayFindRunning(id: string): Promise<RailwayBox | null> {
  try {
    const sandbox = await Sandbox.connect(id)
    return sandbox.status === "RUNNING" || sandbox.status === "SLEEPING" || sandbox.status === "CREATING" ? sandbox : null
  } catch (error) {
    if (error instanceof SandboxNotFoundError) return null
    if (isRailwayInfraError(error)) throw error // not "gone": the lookup itself failed, so do not start a second box
    return null
  }
}

export async function railwayCreateSandbox(): Promise<RailwayBox> {
  return Sandbox.create({
    destroyAfterIdleMinutes: IDLE_DESTROY_MINUTES,
    resources: { cpu: 1, memoryGB: 1 },
    networkIsolation: "ISOLATED",
  })
}

// Runs one shell command (bash when the image has it, which the standard image does). The output is capped as it
// streams, so `yes` or a runaway log cannot grow this process's memory while the command runs.
export async function railwayExec(
  sandbox: RailwayBox,
  command: string,
  timeoutMs: number,
): Promise<{ ok: boolean; output: string }> {
  const result = await sandbox.exec(command, {
    timeoutSec: Math.max(1, Math.ceil(timeoutMs / 1000)),
    maxOutputBytes: MAX_STREAM_CHARS,
    ephemeral: true,
  })
  const output = [result.stdout, result.stderr].filter(Boolean).join("\n")
  if (result.timedOut) {
    return { ok: false, output: `${output}${output ? "\n" : ""}Command timed out after ${Math.ceil(timeoutMs / 1000)}s.` }
  }
  return { ok: result.exitCode === 0, output }
}

export async function railwayTerminate(id: string) {
  try {
    const sandbox = await Sandbox.connect(id)
    await sandbox.destroy()
  } catch {
    // already gone, or the idle timeout will remove it
  }
}

// Writes one text file into a running sandbox; parent directories are created.
export async function railwayWriteFile(sandbox: RailwayBox, path: string, content: string): Promise<boolean> {
  try {
    await sandbox.files.write(path, content)
    return true
  } catch {
    return false
  }
}

// True when the failure is Railway itself (auth, capacity, rate limit, transport), not the person's command.
export function isRailwayInfraError(error: unknown): boolean {
  return (
    error instanceof RailwayAuthError ||
    error instanceof RailwayConnectionError ||
    error instanceof RailwayRateLimitError ||
    error instanceof SandboxTimeoutError ||
    error instanceof SandboxFailedError
  )
}
