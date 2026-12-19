// Live progress for agent runs.
//
// The runner publishes what it is doing (thinking, starting a tool, finishing it, waiting for an approval, done);
// the Console's event stream (`/api/relink/agent/stream/:id`) subscribes and forwards it as Server-Sent Events.
// Nothing here touches the database, so streaming costs no billed queries: the runs table stays the source of
// truth and a stream is only a faster way to hear about changes to it.
//
// This lives in this process's memory, like the approval wake-ups in runner.ts and the Steel gate. A run that
// executes on another instance, or a stream that reconnects after a restart, simply sees no live events; the
// Console keeps a slow poll of the status endpoint as its fallback, so nothing is lost, only delayed.
//
// Keep this file free of database and SDK imports so it stays cheap to unit test.

export type RunEvent =
  // The run is working on its next move (the model is choosing a tool or writing the answer).
  | { type: "thinking" }
  // A tool call began. `label` is the model's own description, shown for progress only (approval cards never use it).
  | { type: "step_start"; tool: string; label: string; index: number }
  | { type: "step_end"; tool: string; label: string; ok: boolean; index: number; error?: string }
  // The run is paused for a person. Same fields the status endpoint returns, so the Console can show the card at once.
  | { type: "approval"; approval_token: string; label: string; tool: string }
  // The run left the approval wait (approved, rejected, timed out) and is going again.
  | { type: "resumed" }
  // Terminal. The Console fetches the formatted result from the status endpoint after this.
  | { type: "done"; status: "completed" | "failed" | "cancelled" }

export interface StampedEvent {
  seq: number
  event: RunEvent
}

type Listener = (stamped: StampedEvent) => void

interface Feed {
  seq: number
  buffer: StampedEvent[]
  listeners: Set<Listener>
  finished: boolean
  cleanup?: ReturnType<typeof setTimeout>
}

// Enough to replay a reconnecting browser's recent past, small enough that a thousand idle runs cost nothing.
export const FEED_BUFFER = 60
// A finished feed stays around briefly so a stream that connects just after the end still hears "done".
export const FEED_LINGER_MS = 60_000

const feeds = new Map<string, Feed>()

function feedFor(runId: string): Feed {
  let feed = feeds.get(runId)
  if (!feed) {
    feed = { seq: 0, buffer: [], listeners: new Set(), finished: false }
    feeds.set(runId, feed)
  }
  return feed
}

export function emitRunEvent(runId: string, event: RunEvent): void {
  const feed = feedFor(runId)
  const stamped: StampedEvent = { seq: ++feed.seq, event }
  feed.buffer.push(stamped)
  if (feed.buffer.length > FEED_BUFFER) feed.buffer.splice(0, feed.buffer.length - FEED_BUFFER)
  for (const listener of [...feed.listeners]) {
    try {
      listener(stamped)
    } catch {
      feed.listeners.delete(listener) // a broken listener must never break the run that is publishing
    }
  }
  if (event.type === "done") {
    feed.finished = true
    clearTimeout(feed.cleanup)
    feed.cleanup = setTimeout(() => feeds.delete(runId), FEED_LINGER_MS)
    feed.cleanup.unref?.()
  }
}

export interface Subscription {
  // Events newer than `afterSeq` that happened before the subscription started (a reconnect's catch-up).
  replay: StampedEvent[]
  // True when the run already finished in this process: the replay ends with its "done".
  finished: boolean
  unsubscribe: () => void
}

export function subscribeRunEvents(runId: string, afterSeq: number, listener: Listener): Subscription {
  const feed = feedFor(runId)
  const replay = feed.buffer.filter((stamped) => stamped.seq > afterSeq)
  feed.listeners.add(listener)
  return {
    replay,
    finished: feed.finished,
    unsubscribe: () => {
      feed.listeners.delete(listener)
      // Nobody is listening and nothing is running: do not keep an empty feed alive for a run that never started here.
      if (!feed.listeners.size && feed.seq === 0) feeds.delete(runId)
    },
  }
}

// How many streams one person may hold open at once (each browser tab with a running request holds one).
export const MAX_STREAMS_PER_USER = 6
const openStreams = new Map<string, number>()

export function claimStream(userKey: string): boolean {
  const count = openStreams.get(userKey) ?? 0
  if (count >= MAX_STREAMS_PER_USER) return false
  openStreams.set(userKey, count + 1)
  return true
}

export function releaseStream(userKey: string): void {
  const count = (openStreams.get(userKey) ?? 1) - 1
  if (count <= 0) openStreams.delete(userKey)
  else openStreams.set(userKey, count)
}

// One Server-Sent Events frame. `id` is the sequence number, so a reconnecting EventSource sends it back as
// Last-Event-ID and the server can replay only what was missed. Newlines inside data would end the frame early,
// so the payload is always single-line JSON.
export function sseFrame(event: string, data: unknown, id?: number): string {
  return `${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

export const SSE_HEARTBEAT = ": ping\n\n"

// Test hook: forget everything.
export function resetRunEventsForTests(): void {
  for (const feed of feeds.values()) clearTimeout(feed.cleanup)
  feeds.clear()
  openStreams.clear()
}
