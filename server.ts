import { serve } from "remix/node-fetch-server"

import { assertAuthConfigured } from "./app/lib/auth.ts"
import { registerDiscordCommands } from "./app/lib/discord.ts"
import { assertMailConfigured } from "./app/lib/mail.ts"
import { expireTrials, initDb, pool, purgeStale, discordLinkFor, getPlanInfo, OPERATOR_USER_ID } from "./app/lib/db.ts"
import { planKind } from "./app/lib/tier.ts"
import { resumeRuns } from "./app/lib/runner.ts"
import { resumeDagRuns } from "./app/lib/dag-runner.ts"
import { sweepSchedules } from "./app/lib/scheduler.ts"
import { assets } from "./app/assets.ts"
import { router } from "./app/router.ts"

// Maileroo is required: fail before booting anything else if it is not configured.
assertMailConfigured()
assertAuthConfigured()

const port = Number.parseInt(process.env.PORT ?? "", 10) || 5173
const PURGE_EVERY_MS = 60 * 60 * 1000

const purge = () =>
  Promise.all([purgeStale(), expireTrials()]).catch((error) =>
    console.error("[purge] failed:", error),
  )

// Scheduled Cowork runs: checked every minute. Each due schedule is claimed
// atomically before it fires, so this is safe to run on every instance.
const SCHEDULE_EVERY_MS = 60 * 1000
const sweep = () => sweepSchedules().catch((error) => console.error("[schedules] sweep failed:", error))

// Postgres can lag behind the web service on cold starts; retry init so auth
// and runs recover without a manual restart.
async function boot() {
  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      await initDb()
      await purge()
      await resumeRuns()
      await resumeDagRuns(async (userId) => {
        const [link, planInfo] = await Promise.all([
          discordLinkFor(userId).catch(() => null),
          getPlanInfo(userId).catch(() => null),
        ])
        const kind = userId === OPERATOR_USER_ID ? "operator" : (planKind(planInfo) ?? "free")
        return {
          userId,
          runId: "",
          guildId: link?.guild_id ?? null,
          plan: kind,
          free: kind === "free",
        }
      })
      void sweep()
      return
    } catch (error) {
      console.error(`[boot] init attempt ${attempt} failed:`, error)
      await new Promise((r) => setTimeout(r, 5000))
    }
  }
  console.error("[boot] giving up on database init; auth and runs will fail until restart")
}
void boot()
if (process.env.NODE_ENV === "production") {
  const operatorKey = process.env.AGENT_API_KEY
  if (operatorKey && operatorKey.length < 24) console.warn("[security] AGENT_API_KEY is short; use at least 24 random characters.")
}
void registerDiscordCommands().catch((error) => console.error("[discord] command registration failed:", error))
setInterval(purge, PURGE_EVERY_MS).unref()
setInterval(sweep, SCHEDULE_EVERY_MS).unref()

// serve() resolves once the server is listening (rejecting on a bind error, like
// the old server.on("error") -> exit(1) path).
const server = await serve({
  port,
  fetch: (request) => router.fetch(request),
}).catch((error) => {
  console.error(error)
  process.exit(1)
})

server.server.on("error", (error) => {
  console.error(error)
  process.exit(1)
})

console.log(`Server listening on http://localhost:${port}`)

let shuttingDown = false

function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  // server.stop() drops idle and speculative connections immediately and drains
  // requests in flight; after 8s escalate to stop(true) to cut whatever is left,
  // and don't hang forever on stuck connections.
  setTimeout(() => void server.stop(true), 8_000).unref()
  setTimeout(() => process.exit(1), 10_000).unref()
  server
    .stop()
    .catch((error) => console.error("[shutdown] server stop failed:", error))
    .finally(() =>
      Promise.allSettled([assets.close(), pool.end()]).finally(() => process.exit(0)),
    )
}

process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)
