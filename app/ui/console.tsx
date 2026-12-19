import { clientEntry, on, ref } from "remix/component"
import type { Handle } from "remix/component"

import { api, reason, store } from "./client.ts"
import { chatReply } from "../lib/replies.ts"
import { uploadLimitBytes } from "../lib/upload-limits.ts"
import { CONSOLE_PATH } from "./paths.ts"

const LABELS: Record<string, string> = {
  processing: "Running",
  running: "Running",
  awaiting_approval: "Approval required",
  cancelled: "Cancelled",
  completed: "Completed",
  failed: "Failed",
  stalled: "No response",
  unknown: "Expired",
}
// "stalled" and "unknown" are set by the Console itself: a request that stays unfinished for over a day,
// or one the server no longer has a record of.
const FINAL = new Set(["cancelled", "completed", "failed", "unknown", "stalled"])

const STORE_KEY = "console_history_v2"
const CHAT_KEY = "console_chat_v1"
// Which saved session the chat on this device belongs to, and whose it is.
const CHAT_ID_KEY = "console_chat_id_v1"
const CHAT_OWNER_KEY = "console_chat_owner_v1"
const CONSENT_KEY = "console_cookie_consent_v1"
// How many Search messages a signed-out visitor gets. The server enforces it (lib/guest.ts); this only words the UI.
const GUEST_FREE = 5
const TOOLS_KEY = "console_tools_off_v1"
// Removed with the Teammates feature; dropped from storage on load so nothing stale lingers.
const LEGACY_KEYS = ["console_mode_v1", "console_mate_chat_v1", "console_teammate_v1"]
const MAX_CHAT_ITEMS = 200
const MAX_ITEMS = 50
const POLL_MS = 1500
const SLOW_POLL_MS = 10_000
const SESSION_RETRY_MS = 30_000
const GIVE_UP_MS = 26 * 60 * 60 * 1000
const SLOW_API_MS = 45_000
// With a healthy event stream the status endpoint is only a safety net, so ask it rarely.
const STREAM_SAFETY_POLL_MS = 30_000
const STREAM_RETRY_MS = 5_000

interface RunStep {
  tool: string
  label: string
  index: number
  state: "done" | "active" | "failed" | "waiting"
  at?: number
  ms?: number
}

interface RunOutput {
  id: string
  name: string
  size: number
}

interface OpItem {
  chatId?: string
  id: string
  prompt: string
  ts: number
  status: string
  note: string
  approval?: { approval_token: string; label?: string; tool?: string }
  approvalPending?: boolean
  // Live progress from the event stream: what the run is doing right now, and how many steps have finished.
  // Never saved; it is only meaningful while the page is open.
  live?: string
  stepsDone?: number
  runSteps?: RunStep[]
  outputs?: RunOutput[]
  // Which conversation started this run, so it can be shown under that conversation.
  from?: "chat"
  // Search has already put this run's answer into the conversation.
  told?: boolean
}

const mergeRunStep = (steps: RunStep[] | undefined, next: RunStep): RunStep[] => {
  const list = [...(steps ?? [])]
  const i = list.findIndex((s) => s.index === next.index)
  if (i >= 0) list[i] = { ...list[i], ...next }
  else list.push(next)
  return list.sort((a, b) => a.index - b.index)
}

// Capability toggles in the "+" menu. Everything is on until the person turns it off; the list of switched-off ids
// travels with each preview request and the server keeps those tools out of the plan. Browser, deep research and
// subagents are Trial-only; Code maps to sandbox_exec, which is available on Free with server-enforced limits.
type ToolId = "browser" | "web_search" | "research" | "code" | "subagents"
const TOOL_ITEMS: { id: ToolId; label: string; trialOnly: boolean; icon: string[] }[] = [
  { id: "browser", label: "Browser", trialOnly: true, icon: ["M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z", "M3 9.5h18", "M6.5 7.25h.01", "M9 7.25h.01"] },
  { id: "web_search", label: "Web search", trialOnly: false, icon: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M3 12h18", "M12 3c2.6 2.4 4 5.5 4 9s-1.4 6.6-4 9c-2.6-2.4-4-5.5-4-9s1.4-6.6 4-9z"] },
  { id: "research", label: "Deep research", trialOnly: true, icon: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M15.8 8.2l-1.9 5.7-5.7 1.9 1.9-5.7z"] },
  { id: "code", label: "Code", trialOnly: false, icon: ["M8 8l-4 4 4 4", "M16 8l4 4-4 4", "M13.5 6l-3 12"] },
  { id: "subagents", label: "Subagents", trialOnly: true, icon: ["M12 12v7", "M6 7v2a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7", "M6 4.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z", "M18 4.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z", "M12 17.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z"] },
]

interface ConnectorItem {
  slug: string
  name: string
  connected: boolean
  common: boolean
  noAuth: boolean
  available: boolean
}
interface RunSession {
  id: string
  prompt: string
  title?: string
  status: string
  kind: string
  ts: number
}
interface Attachment {
  id: string
  name: string
  size: number
}
const MAX_ATTACH = 5
const fmtSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${Math.round(n / (1024 * 1024))} MB`
const TOOL_IDS = new Set<string>(TOOL_ITEMS.map((t) => t.id))

interface ChatMsg {
  role: "user" | "assistant"
  text: string
  started?: boolean
  ts?: number
  runId?: string
  answerFor?: string
}

interface DiscordStatus {
  connected: boolean
  configured: boolean
  guild?: { id: string; name: string } | null
  invite_url?: string | null
}

interface PreviewData {
  complete?: boolean
  incomplete?: boolean
  question?: string
  summary?: string
  agent_plan?: Record<string, unknown>
  scheduled?: ScheduleItem
  estimate_cents?: number
}

interface CreditInfo {
  weekCents: number
  monthCents: number
  weeklyGrantCents: number
  monthlyGrantCents: number
  debits: { delta_cents: number; reason: string; created_at: string | Date }[]
}

const DEBIT_LABELS: Record<string, string> = {
  model_plan: "Plan",
  model_turn: "Model step",
  model_critic: "Review",
  model_chat: "Chat",
  sandbox_exec: "Computer time",
  sandbox_browse: "Browser",
  sandbox_research: "Deep research",
  web_search_you: "Web search",
  web_search_parallel: "Web search", // older ledger rows
  web_search_exa: "Web search",
  http_request: "Web request",
  composio_write: "App change",
}
const centsMoney = (cents: number) => `$${(Math.max(0, cents) / 100).toFixed(2)}`

interface ScheduleItem {
  id: string
  prompt: string
  kind: string
  run_at: string
  weekday: number | null
  tz: string
  next_run_at: string
  last_run_at?: string | null
}

const DAY_LABELS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

const scheduleWhen = (s: { kind: string; run_at: string; weekday: number | null }) =>
  `${s.kind === "weekly" && s.weekday !== null ? `Every ${DAY_LABELS[s.weekday]}` : "Every day"} at ${s.run_at}`

// Poll fast while a request is fresh, then back off. A long-running request does not need a call every 1.5s.
const pollDelay = (item: OpItem, now: number) => {
  const age = now - item.ts
  return age < 30_000 ? 0 : age < 5 * 60_000 ? 5000 : SLOW_POLL_MS
}

const stamp = (ts: number) => {
  const date = new Date(ts)
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  return date.toDateString() === new Date().toDateString()
    ? time
    : date.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + time
}

// Sidebar views. "home" is the conversation; the rest are full pages in the main area.
// To add a view (e.g. "computer"): extend this union, add a nav button in the sidebar,
// a branch in the cx-body switch at the bottom, and a goView() call site.
type View = "home" | "automations" | "artifacts" | "plugins"
// The main screen works in one of two modes: Search (conversations + light tasks) or Computer
// (sandboxed compute tasks). Persisted so it survives reloads, like the old Teammates mode did.
type Mode = "search" | "computer"
const MODE_KEY = "console_mode_v2"
const MODE_HINT_KEY = "console_mode_hint_v1"
type Popup = "" | "menu" | "usage"

const SIDE_KEY = "console_side_v1"
const SESSIONS_SHOWN = 6

const ICON = {
  plus: ["M12 5v14M5 12h14"],
  search: ["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "M20 20l-4-4"],
  bell: ["M6 9a6 6 0 0 1 12 0c0 5 2 6 2 7H4c0-1 2-2 2-7z", "M10 20a2 2 0 0 0 4 0"],
  sidebar: ["M4 5h16v14H4z", "M9 5v14"],
  bolt: ["M13 3L5 13h6l-1 8 8-10h-6z"],
  shapes: ["M12 3l3.5 6h-7z", "M4 14h6v6H4z", "M17 14.5a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"],
  laptop: ["M5 6a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v9H5z", "M2.5 18.5h19", "M10 8.5v2", "M14 8.5v2"],
  plug: ["M9 3v5M15 3v5M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0V8zM12 17v4"],
  monitor: ["M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z", "M8 21h8", "M12 17v4", "M9.5 10.5h.01", "M14.5 10.5h.01"],
  down: ["M6 9l6 6 6-6"],
  right: ["M9 6l6 6-6 6"],
  back: ["M15 6l-6 6 6 6"],
  external: ["M7 17L17 7M8 7h9v9"],
  mic: ["M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z", "M5 11a7 7 0 0 0 14 0", "M12 18v3"],
  up: ["M12 19V5", "M5 12l7-7 7 7"],
  hash: ["M5 9h14M5 15h14M10 4L8 20M16 4l-2 16"],
  shuffle: ["M16 3h5v5", "M4 20L21 3", "M21 16v5h-5", "M15 15l6 6", "M4 4l5 5"],
  clock: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 7v5l3 2"],
  checklist: ["M9 6h11M9 12h11M9 18h11", "M3.5 6l1.5 1.5L7 5M3.5 12l1.5 1.5L7 11M3.5 18l1.5 1.5L7 17"],
  calendar: ["M4 6h16v14H4z", "M4 10h16", "M8 3v4M16 3v4"],
  code: ["M8 8l-4 4 4 4", "M16 8l4 4-4 4", "M13.5 6l-3 12"],
  doc: ["M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z", "M14 3v5h5"],
  grid: ["M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"],
  rows: ["M4 5h16v5H4zM4 14h16v5H4z"],
  filter: ["M4 7h16M7 12h10M10 17h4"],
  x: ["M6 6l12 12M18 6L6 18"],
  check: ["M5 12.5l4.5 4.5L19 7.5"],
  menu: ["M4 7h16M4 12h16M4 17h16"],
  folder: ["M3 6a1 1 0 0 1 1-1h5l2 2h8a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"],
  paperclip: ["M20 11.5l-8.2 8.2a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8"],
  globe: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M3 12h18", "M12 3c2.6 2.4 4 5.5 4 9s-1.4 6.6-4 9c-2.6-2.4-4-5.5-4-9s1.4-6.6 4-9z"],
  pencil: ["M4 20h4L19 9l-4-4L4 16z", "M13.5 6.5l4 4"],
  trash: ["M4 7h16", "M9 7V4h6v3", "M6 7l1 13h10l1-13", "M10 11v6M14 11v6"],
  sparkle: ["M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"],
}

const ic = (paths: string[], cls?: string) => (
  <svg class={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    {paths.map((d) => (
      <path d={d} />
    ))}
  </svg>
)

const IDEAS_ASK = [
  "What can you do?",
  "Summarise today's top tech news",
  "Tell me what you can do for me",
  "Help me plan a product launch",
  "Draft a polite follow-up email",
  "Compare two ways to cache an API",
]
const IDEAS_TASK = [
  "Research a topic and summarise it",
  "Analyse a CSV I attach",
  "Run a Python script in the sandbox",
  "every day at 9am: summarise tech news",
]
const IDEAS_DISCORD = ["List the channels in my server", "Create a text channel called news"]
const AUTO_IDEAS: { icon: string[]; title: string; text: string; prompt: string }[] = [
  { icon: ICON.code, title: "Dependency version tracker", text: "Monitor the latest stable versions of the tools your project uses.", prompt: "every Monday at 9am: check the latest stable versions of Node.js, TypeScript and React and tell me what changed" },
  { icon: ICON.doc, title: "Tech news digest", text: "Get a short summary of the day's most important tech news.", prompt: "every day at 9am: search the web for the top tech news and summarise it in five bullets" },
  { icon: ICON.checklist, title: "Weekly planning brief", text: "Start the week with a prioritised plan and open questions.", prompt: "every Monday at 8am: write a short plan for my week with three priorities and open questions" },
  { icon: ICON.globe, title: "Competitor watch", text: "Track what a competitor published or changed this week.", prompt: "every Friday at 4pm: search the web for new announcements from my main competitors and summarise them" },
  { icon: ICON.sparkle, title: "Morning briefing", text: "A quick brief on the weather, news and your day.", prompt: "every day at 7am: give me a short morning briefing with the top news and one idea to try today" },
  { icon: ICON.clock, title: "End-of-day recap", text: "Wrap up what happened and what is still open.", prompt: "every day at 6pm: write a short end-of-day recap template I can fill in" },
]
const connectorBlurb = (item: ConnectorItem) =>
  item.connected
    ? "Connected. Controller can use it in your tasks."
    : item.noAuth
      ? "Works without signing in. Controller can use it in any task."
      : item.available
        ? "Connect it so Controller can read and act in this app for you."
        : "Available on the Trial plan, or request it."

/** Who is looking, as the server knows it. The home page passes it so the Console is already open and correct on the first paint. */
export interface ConsoleViewer {
  guest: boolean
  id?: string
  name?: string
  plan?: string
  guestLeft?: number
}

const GUEST_IDEAS = ["What can Controller do?", "What is Computer?", "What does the Trial include?", "Is my data safe?"]

export const Console = clientEntry(import.meta.url, function Console(handle: Handle<{ viewer?: ConsoleViewer }>) {
  // Opened straight away on the home page: the server says who is there, so nothing waits on a round trip.
  const boot = handle.props.viewer
  let items: OpItem[] = []
  let loaded = false
  let hint = ""
  let hintIsError = false
  let chatDraft = ""
  let messages: ChatMsg[] = []
  let chatBusy = false
  let busy = false
  let input: HTMLTextAreaElement | undefined
  let codeInput: HTMLInputElement | undefined
  let listEl: HTMLElement | undefined
  let polling = false
  let pausedUntil = 0
  let isOpen = Boolean(boot)
  let opening = false
  let panel: HTMLElement | undefined
  let returnTo: HTMLElement | null = null
  let discord: DiscordStatus = { connected: false, configured: true }
  let discordLoaded = false
  let discordFailed = false
  let schedules: ScheduleItem[] = []
  let automationsOpen = false
  const cancellingSchedules = new Set<string>()
  let runSessions: RunSession[] = []
  let sessionsState: "idle" | "loading" | "ready" | "error" = "idle"
  let selectedSessionId = ""
  // The saved session the open conversation belongs to ("" until its first message).
  let chatId = ""
  // True once the server has confirmed it holds this conversation.
  let chatSynced = false
  let chatSaves: Promise<unknown> = Promise.resolve()
  let lastRunId = ""
  let drawerOpen = false
  let drawerSearch = ""
  let view: View = "home"
  let mode: Mode = "search"
  // One-time nudge toward Computer; cleared the first time the person switches to it.
  let computerHint = true
  let userId = boot?.id ?? ""
  // A visitor who is not signed in: Search only, a few free messages, nothing stored on the server but a counter.
  let isGuest = boot?.guest === true
  let guestLeft = boot?.guestLeft ?? GUEST_FREE
  let guestOver = (boot?.guestLeft ?? GUEST_FREE) <= 0
  let consent: "" | "accepted" | "rejected" = ""
  let sessionMenuId = ""
  let renamingId = ""
  let renameValue = ""
  let popup: Popup = ""
  // Artifact preview: created files open in a viewer (they are text, up to 1 MB) with a download button.
  const ART_PREVIEW_CAP = 200_000
  let artPreview: { name: string; href: string; text: string; loading: boolean } | null = null
  let sideCollapsed = false
  let sideOpenMobile = false
  let sideSearch = false
  let sessionsExpanded = false
  let userName = boot?.name ?? ""
  let ideaSeed = 0

  let artLayout: "grid" | "list" = "grid"
  let artSearch = ""
  let artNewest = true
  let pluginTab: "plugins" | "skills" = "plugins"
  let pluginScope: "discover" | "installed" = "discover"
  let pluginCat: "all" | "common" | "more" = "all"
  let pluginSearch = ""
  let listening = false
  let recognition: { stop: () => void } | undefined
  // The signed-in user's plan, captured from the session check when the Console opens. The local
  // template tier needs it for plan-aware replies; until it is known the server path answers instead.
  let userPlan: string | null = boot && !boot.guest ? (boot.plan ?? null) : null
  let menuOpen = false
  let plusBtn: HTMLButtonElement | undefined
  let toolsOff = new Set<ToolId>()
  let menuView: "main" | "connectors" = "main"
  let connectors: { state: "idle" | "loading" | "ready" | "error"; enabled: boolean; canRequest: boolean; items: ConnectorItem[] } = {
    state: "idle",
    enabled: true,
    canRequest: false,
    items: [],
  }
  let connectorRequestPending = ""
  let connectorRequestMessage = ""
  let connectorRequestIsError = false
  const requestedConnectors = new Set<string>()
  let attachments: Attachment[] = []
  let uploading = 0
  // Compute-credit balances for the Usage pill; refetched while runs are live so the numbers tick down.
  let credits: CreditInfo | null = null
  let creditsAt = 0
  let fileInput: HTMLInputElement | undefined
  let codeDraft = ""
  let codeError = ""
  let linking = false
  const cancelling = new Set<string>()
  const polledAt = new Map<string, number>()
  // One live stream per unfinished request (Server-Sent Events). If it cannot connect or drops, the request falls
  // back to polling and the stream is retried a few seconds later; nothing depends on it being up.
  const streams = new Map<string, EventSource>()
  const streamRetryAt = new Map<string, number>()
  const autosize = () => {
    if (!input?.isConnected) return
    input.style.height = "auto"
    input.style.height = Math.min(input.scrollHeight, 220) + "px"
  }
  const refresh = () => {
    handle.update()
    handle.queueTask(autosize)
  }
  const draft = () => chatDraft
  // The task input and the code input replace each other, so a saved reference can be a removed node.
  const focusInput = () => {
    if (input?.isConnected) input.focus()
    else if (codeInput?.isConnected) codeInput.focus()
  }
  const say = (message = "", isError = false) => {
    hint = message
    hintIsError = isError
  }
  const setDraft = (value: string) => {
    chatDraft = value
    if (input?.isConnected) input.value = value
  }
  const save = () =>
    store.save(
      STORE_KEY,
      items.map(({ approval: _approval, approvalPending: _pending, live: _live, stepsDone: _done, ...item }) => item),
      MAX_ITEMS,
    )
  const saveChat = () => {
    // A guest who rejected cookies keeps nothing on this device.
    if (isGuest && consent !== "accepted") return
    store.save(CHAT_KEY, messages, MAX_CHAT_ITEMS)
    rememberChat()
  }
  const rememberChat = () => {
    try {
      localStorage.setItem(CHAT_ID_KEY, JSON.stringify({ id: chatId, synced: chatSynced }))
      if (userId) localStorage.setItem(CHAT_OWNER_KEY, userId)
    } catch {}
  }
  const ensureChatId = () => {
    if (!chatId && !isGuest) {
      chatId = "chat_" + crypto.randomUUID()
      chatSynced = false
    }
    return chatId
  }
  // Saves the conversation to the account. Saves are queued so an older one can never land after a newer one.
  const syncChat = () => {
    if (isGuest || !messages.length) return
    const id = ensureChatId()
    const snapshot = messages
    saveChat()
    const known = runSessions.find((session) => session.id === id)
    runSessions = [
      { id, prompt: snapshot[0]?.text.slice(0, 200) ?? "Conversation", title: known?.title, status: "completed", kind: "chat", ts: Date.now() },
      ...runSessions.filter((session) => session.id !== id),
    ]
    chatSaves = chatSaves.then(async () => {
      try {
        const r = await api("/api/controller/chats/save", { method: "POST", body: { id, messages: snapshot }, signal: handle.signal })
        if (!r.ok) return say(reason(r, "This session could not be saved to your account."), true)
        if (chatId === id) {
          chatSynced = true
          rememberChat()
        }
      } catch {
        if (!handle.signal.aborted) say("This session could not be saved to your account.", true)
      }
    })
  }
  // Shows a saved conversation. A run that started in it but has no answer yet is picked up again.
  const showChat = (id: string, saved: ChatMsg[]) => {
    chatId = id
    chatSynced = true
    messages = saved
    let prompt = ""
    for (const m of saved) {
      if (m.role === "user") prompt = m.text
      const runId = m.runId
      if (!runId || saved.some((other) => other.answerFor === runId)) continue
      if (items.some((item) => item.id === runId)) patch(runId, { told: false, from: "chat", chatId: id })
      else items = [...items, { id: runId, prompt, ts: Date.now(), status: "processing", note: "", from: "chat" as const, chatId: id }].slice(-MAX_ITEMS)
    }
    saveChat()
    save()
  }
  const fetchChat = (id: string) => api<{ messages?: ChatMsg[] }>("/api/controller/chats?id=" + encodeURIComponent(id), { signal: handle.signal })
  // On opening the Console: drop another account's local chat, and pick up the latest saved copy of this one.
  const restoreChat = async () => {
    if (isGuest || !userId) return
    let owner = ""
    try {
      owner = localStorage.getItem(CHAT_OWNER_KEY) ?? ""
    } catch {}
    if (owner && owner !== userId) {
      chatId = ""
      chatSynced = false
      messages = []
      items = []
      save()
    }
    saveChat()
    if (!chatId) {
      if (messages.length) syncChat() // a chat from before sessions were saved
      return
    }
    const id = chatId
    try {
      await chatSaves
      const r = await fetchChat(id)
      if (chatId !== id || chatBusy || busy) return
      if (r.ok && r.data.messages && r.data.messages.length >= messages.length) showChat(id, r.data.messages)
      else if (r.status === 404 && chatSynced) {
        // Deleted elsewhere (or expired): do not bring it back from this device.
        chatId = ""
        chatSynced = false
        messages = []
        saveChat()
      }
    } catch {
      // Keep the copy on this device; the next reply saves it.
    }
    if (!handle.signal.aborted) {
      refresh()
      void poll()
    }
  }
  const patch = (id: string, change: Partial<OpItem>) => {
    items = items.map((item) => (item.id === id ? { ...item, ...change } : item))
  }
  const networkError = () => {
    if (!handle.signal.aborted) say("Network error. Please try again.", true)
  }
  const scrollDown = () =>
    handle.queueTask(() => {
      if (listEl) listEl.scrollTop = listEl.scrollHeight
    })
  const pushAssistant = (text: string, started = false, runId?: string) => {
    messages = [...messages, { role: "assistant" as const, text, started, ts: Date.now(), ...(runId ? { runId } : {}) }].slice(-MAX_CHAT_ITEMS)
    saveChat()
    syncChat()
  }

  const loadConnectors = async (force = false) => {
    if (connectors.state === "loading" || (!force && connectors.state === "ready")) return
    // With a list already on screen, refresh it in the background instead of swapping it for "Loading".
    if (!connectors.items.length) {
      connectors = { ...connectors, state: "loading" }
      refresh()
    }
    try {
      const r = await api<{ enabled?: boolean; canRequest?: boolean; items?: ConnectorItem[] }>("/api/controller/connectors", { signal: handle.signal })
      connectors = r.ok
        ? { state: "ready", enabled: r.data.enabled !== false, canRequest: r.data.canRequest === true, items: r.data.items ?? [] }
        : { ...connectors, state: "error" }
    } catch {
      connectors = { ...connectors, state: "error" }
    }
    refresh()
  }
  const openConnectors = () => {
    menuView = "connectors"
    void loadConnectors()
    refresh()
  }
  const connectorRequestKey = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase()
  const requestConnector = async (value: string) => {
    const name = value.trim().replace(/\s+/g, " ")
    const key = connectorRequestKey(name)
    if (!connectors.canRequest || !name || connectorRequestPending || requestedConnectors.has(key)) return
    connectorRequestPending = key
    connectorRequestMessage = ""
    connectorRequestIsError = false
    refresh()
    try {
      const result = await api("/api/controller/connectors/request", {
        method: "POST",
        body: { name },
        signal: handle.signal,
      })
      if (!result.ok) {
        connectorRequestMessage = reason(result, "Could not send the connector request.")
        connectorRequestIsError = true
      } else {
        requestedConnectors.add(key)
        connectorRequestMessage = `Request sent for ${name}.`
      }
    } catch {
      connectorRequestMessage = "Network error. Please try again."
      connectorRequestIsError = true
    } finally {
      connectorRequestPending = ""
      refresh()
    }
  }

  const attachFiles = async (list: FileList | null) => {
    const picked = list ? [...list] : []
    if (fileInput) fileInput.value = ""
    if (!picked.length) return
    menuOpen = false
    const room = MAX_ATTACH - attachments.length - uploading
    if (room <= 0) {
      say(`You can attach up to ${MAX_ATTACH} files.`, true)
      return
    }
    const maxFileBytes = uploadLimitBytes(userPlan === "trial" ? "trial" : "free")
    for (const file of picked.slice(0, room)) {
      if (file.size > maxFileBytes) {
        say(`${file.name} is over ${fmtSize(maxFileBytes)}.`, true)
        continue
      }
      uploading++
      refresh()
      try {
        const form = new FormData()
        form.append("file", file)
        const r = await api<{ id?: string; name?: string; size?: number }>("/api/controller/uploads", {
          body: form,
          timeout: SLOW_API_MS,
          signal: handle.signal,
        })
        if (r.ok && r.data.id) attachments = [...attachments, { id: r.data.id, name: r.data.name || file.name, size: r.data.size ?? file.size }]
        else say(reason(r, `Could not attach ${file.name}.`), true)
      } catch {
        say(`Could not attach ${file.name}.`, true)
      }
      uploading--
    }
    refresh()
  }
  const removeAttachment = (id: string) => {
    attachments = attachments.filter((file) => file.id !== id)
    refresh()
    void api("/api/controller/uploads/delete", { method: "POST", body: { id }, signal: handle.signal }).catch(() => {})
  }

  const closeMenu = (restoreFocus = false) => {
    if (!menuOpen) return
    menuOpen = false
    menuView = "main"
    refresh()
    if (restoreFocus) plusBtn?.focus()
  }

  const loadDiscord = async () => {
    try {
      const r = await api<DiscordStatus>("/api/controller/discord", { signal: handle.signal })
      if (r.ok) {
        discord = { ...r.data, connected: Boolean(r.data.connected), configured: r.data.configured !== false }
        discordFailed = false
      } else {
        discordFailed = true
      }
    } catch {
      discordFailed = !handle.signal.aborted
    } finally {
      discordLoaded = true
      if (!handle.signal.aborted) refresh()
    }
  }

  const loadSchedules = async () => {
    try {
      const r = await api<{ schedules?: ScheduleItem[] }>("/api/controller/schedules", { signal: handle.signal })
      if (r.ok && r.data.schedules) schedules = r.data.schedules
    } catch {
      // Schedules are auxiliary; a failed load just leaves the last known list.
    } finally {
      if (!handle.signal.aborted) refresh()
    }
  }

  const loadRunSessions = async (force = false) => {
    if (sessionsState === "loading" || (!force && sessionsState === "ready")) return
    sessionsState = "loading"
    refresh()
    try {
      const r = await api<{ sessions?: RunSession[] }>("/api/controller/sessions", { signal: handle.signal })
      if (!r.ok) {
        sessionsState = "error"
      } else {
        runSessions = r.data.sessions ?? []
        sessionsState = "ready"
      }
    } catch {
      sessionsState = "error"
    } finally {
      if (!handle.signal.aborted) refresh()
    }
  }

  const loadCredits = async () => {
    if (isGuest) return
    try {
      const r = await api<CreditInfo>("/api/controller/credits", { signal: handle.signal })
      if (r.ok && r.data) {
        credits = r.data
        creditsAt = Date.now()
        refresh()
      }
    } catch {
      // Balances are auxiliary; keep the last known numbers on a failed refresh.
    }
  }

  const openDrawer = () => {
    if (!drawerOpen) {
      drawerOpen = true
      refresh()
    }
    void loadConnectors()
    void loadSchedules()
    void loadRunSessions()
  }

  const closeDrawer = () => {
    if (!drawerOpen) return
    drawerOpen = false
    refresh()
  }

  const deleteSchedule = async (id: string) => {
    if (cancellingSchedules.has(id)) return
    cancellingSchedules.add(id)
    try {
      await api("/api/controller/schedules/delete", { method: "POST", body: { id }, signal: handle.signal })
      schedules = schedules.filter((s) => s.id !== id)
    } catch {
      networkError()
    } finally {
      cancellingSchedules.delete(id)
      refresh()
    }
  }

  // Everything that happens once the Console is showing and the visitor is known.
  const begin = () => {
    returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null
    document.documentElement.style.overflow = "hidden"
    if (isGuest) {
      userPlan = null
      userId = ""
      userName = ""
      view = "home"
      refresh()
      scrollDown()
      setTimeout(focusInput, 30)
      return
    }
    refresh()
    scrollDown()
    loadDiscord()
    loadSchedules()
    void loadRunSessions()
    void restoreChat()
    void loadConnectors()
    void loadCredits()
    setTimeout(focusInput, 30)
  }

  // The Console is an overlay on whatever page the person is on. It stays mounted while closed,
  // so requests keep being tracked and the latest status is there when it opens again.
  const open = () => {
    if (isOpen || opening) return
    opening = true
    // Signed-out visitors are guests: they get Search for a few free messages and are asked to sign up for the rest.
    fetch("/api/controller/session", { credentials: "same-origin", cache: "no-store" })
      .then((r) => (r.ok ? r.json() : undefined))
      .then(async (data) => {
        opening = false
        // Only a definitive "no session" response makes a guest; errors fall through
        // and the API's own 401 handling takes over.
        isGuest = data === null
        if (!isGuest) {
          // Signed in but not verified yet: send them to /verify, which polls until the
          // emailed link is clicked — it works no matter which browser the link opens in.
          try {
            const v = await fetch("/api/controller/verification-status", {
              credentials: "same-origin",
              cache: "no-store",
              headers: { Accept: "application/json" },
            })
            if (v.ok) {
              const status = (await v.json()) as { verified?: unknown }
              if (status.verified === false) {
                window.location.assign("/verify")
                return
              }
            }
          } catch {}
          const account = (data as { user?: { id?: unknown; name?: unknown; email?: unknown; plan?: unknown } } | undefined)?.user
          userPlan = typeof account?.plan === "string" ? account.plan : null
          userId = typeof account?.id === "string" ? account.id : ""
          userName =
            typeof account?.name === "string" && account.name.trim()
              ? account.name.trim()
              : typeof account?.email === "string"
                ? account.email.split("@")[0]
                : ""
        }
        isOpen = true
        begin()
      })
      .catch(() => {
        opening = false
      })
  }

  const close = () => {
    if (!isOpen) return
    isOpen = false
    menuOpen = false
    popup = ""
    sideOpenMobile = false
    document.documentElement.style.overflow = ""
    refresh()
    if (returnTo?.isConnected) returnTo.focus()
    returnTo = null
  }

  const startNewSession = () => {
    if (busy || chatBusy || uploading) return
    selectedSessionId = ""
    drawerOpen = false
    view = "home"
    // A new session is a fresh conversation.
    messages = []
    chatId = ""
    chatSynced = false
    saveChat()
    setDraft("")
    say("")
    if (!isOpen) open()
    else {
      refresh()
      setTimeout(focusInput, 30)
    }
  }

  const createAutomation = () => {
    if (busy || chatBusy || uploading) return
    selectedSessionId = ""
    sideOpenMobile = false
    if (!isOpen) open()
    goView("automations")
    setDraft("every day at 9am: ")
    say('Start with “every day at 9am:” or “every Monday at 9am:”, then say what the task should do.')
    refresh()
    setTimeout(focusInput, 30)
  }

  // Starts a goal's run. There is no review step and no approval: the plan is drafted and the run begins at once.
  // Returns null on success, otherwise the text to show the person (an error or a question).
  const executePlan = async (data: PreviewData, prompt: string, origin: "task" | "chat" | "computer"): Promise<string | null> => {
    try {
      const r = await api<{ command_id?: string; status?: string }>("/api/controller/agent/execute", {
        body: { agent_plan: data.agent_plan },
        timeout: SLOW_API_MS,
        signal: handle.signal,
      })
      const id = r.data.command_id
      if (!r.ok || !id) return reason(r, "Could not start that request.")
      const ts = Date.now()
      items = [...items, { id, prompt, ts, status: r.data.status || "processing", note: "", from: origin === "task" ? undefined : ("chat" as const), chatId: origin === "task" ? undefined : chatId }].slice(-MAX_ITEMS)
      lastRunId = id
      if (origin === "task") selectedSessionId = id
      // A run started from a conversation is listed as that conversation, not on its own.
      if (origin === "task" || isGuest) runSessions = [
        { id, prompt, status: r.data.status || "processing", kind: "agent", ts },
        ...runSessions.filter((session) => session.id !== id),
      ].slice(0, MAX_ITEMS)
      sessionsState = "ready"
      save()
      attachments = [] // the run now owns them
      const started = items.find((entry) => entry.id === id)
      if (started) watch(started)
      if (origin === "task") setDraft("")
      return null
    } catch {
      networkError()
      return "Network error. Please try again."
    }
  }

  // origin "computer" is the conversational compute mode: the run is marked from:"chat" so its
  // answer lands back in the thread, but the plan keeps the shell and drops browser/research/helpers.
  const startGoal = async (prompt: string, origin: "task" | "chat" | "computer"): Promise<string | null> => {
    busy = true
    if (origin === "task") say("Starting…")
    refresh()
    let problem: string | null = null
    let plan: PreviewData | undefined
    try {
      const r = await api<PreviewData>("/api/controller/agent/preview", {
        body: {
          prompt,
          tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
          off: origin === "computer" ? ["browser", "research", "subagents"] : [],
          files: attachments.map((file) => file.id),
          // Search works in a limited sandbox: artifact files only, no shell commands.
          ...(origin === "chat" ? { scope: "search" } : {}),
        },
        timeout: SLOW_API_MS,
        signal: handle.signal,
      })
      if (!r.ok) {
        problem = reason(r, "Could not start that.")
      } else if (r.data.scheduled) {
        const when = scheduleWhen(r.data.scheduled)
        if (origin !== "task") pushAssistant(`Scheduled — ${when}: "${r.data.scheduled.prompt}". You can cancel it under Automations.`)
        else say(`Scheduled — ${when}.`)
        setDraft("")
        void loadSchedules()
      } else if (r.data.incomplete || !r.data.complete || !r.data.agent_plan) {
        problem = r.data.question || "I need a bit more detail before I can start that."
      } else {
        plan = r.data
      }
    } catch {
      problem = "Network error. Please try again."
    }
    if (plan && !problem) problem = await executePlan(plan, prompt, origin)
    busy = false
    if (!handle.signal.aborted) {
      const estimate = plan?.estimate_cents ? ` — about ${centsMoney(plan.estimate_cents)} of compute credits` : ""
      // Computer answers in the thread, so only Automations (has no thread) reports under the box; chat and
      // Computer runs get the estimate as a thread note instead.
      if (origin === "task" && (problem || plan)) say(problem ?? `Started${estimate}.`, Boolean(problem))
      else if (!problem && plan?.estimate_cents && origin !== "task") pushAssistant(`Started — about ${centsMoney(plan.estimate_cents)} of compute credits.`)
      refresh()
      if (origin === "task" && problem) focusInput()
    }
    return problem
  }

  const sendChat = async (text: string) => {
    const history = messages.slice(-8).map(({ role, text: t }) => ({ role, text: t }))
    messages = [...messages, { role: "user" as const, text, ts: Date.now() }].slice(-MAX_CHAT_ITEMS)
    selectedSessionId = ""
    saveChat()
    setDraft("")
    say("")
    chatBusy = true
    refresh()
    scrollDown()
    // A message that never got an answer goes back into the box, so it can be sent again without retyping.
    const unsend = () => {
      messages = messages.slice(0, -1)
      saveChat()
      chatDraft = text
      if (input?.isConnected) input.value = text
    }
    try {
      // Tier 1: the deterministic template layer, same one the server runs first — instant and free.
      // It needs the live Discord/plan context, so it only answers once both are known.
      if (discordLoaded && userPlan !== null) {
        const canned = chatReply(text, {
          discord: discord.connected ? `connected (${discord.guild?.name ?? "Discord server"})` : "not connected",
          plan: userPlan === "trial" ? "Trial" : userPlan === "free" ? "Free" : "none",
        })
        if (canned) {
          pushAssistant(canned)
          return
        }
      }
      const r = await api<{ reply?: string; task?: string | null; code?: string; guest?: { remaining?: number } }>("/api/controller/chat", {
        body: {
          message: text,
          history,
          ...(isGuest ? { consent: consent === "accepted" ? "accepted" : "rejected" } : {}),
        },
        timeout: SLOW_API_MS,
        signal: handle.signal,
      })
      if (isGuest && r.status === 429 && r.data.code === "GUEST_LIMIT") {
        guestOver = true
        guestLeft = 0
        unsend()
      } else if (!r.ok || !r.data.reply) {
        say(reason(r, "Could not get a reply."), true)
        unsend()
      } else if (r.data.task && !isGuest) {
        // The conversation acts on what it is asked: the run starts right away and shows up under the reply.
        ensureChatId()
        lastRunId = ""
        const problem = await startGoal(r.data.task, "chat")
        pushAssistant(problem ?? r.data.reply, !problem, lastRunId)
      } else {
        pushAssistant(r.data.reply)
        if (isGuest && typeof r.data.guest?.remaining === "number") {
          guestLeft = r.data.guest.remaining
          guestOver = guestLeft <= 0
        }
      }
    } catch {
      networkError()
      if (!handle.signal.aborted) unsend()
    } finally {
      chatBusy = false
      if (!handle.signal.aborted) {
        refresh()
        scrollDown()
        focusInput()
      }
    }
  }

  // Computer mode: the message goes straight into a compute run (no chat-model preamble — the run's
  // own answer arrives in the thread when it finishes, same as Search-spawned runs).
  const sendComputer = async (text: string) => {
    messages = [...messages, { role: "user" as const, text, ts: Date.now() }].slice(-MAX_CHAT_ITEMS)
    selectedSessionId = ""
    saveChat()
    setDraft("")
    say("")
    chatBusy = true
    refresh()
    scrollDown()
    ensureChatId()
    lastRunId = ""
    const problem = await startGoal(text, "computer")
    pushAssistant(problem ?? "On it — I'll work on that in your computer and report back.", !problem, lastRunId)
    chatBusy = false
    if (!handle.signal.aborted) {
      refresh()
      scrollDown()
      focusInput()
    }
  }

  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    const text = draft().trim()
    if (!text || chatBusy || busy) return
    // Automations writes schedules and tasks directly; on the main screen Computer runs sandboxed
    // compute tasks conversationally and Search is a conversation.
    if (view === "automations") void startGoal(text, "task")
    else if (view === "home" && mode === "computer") void sendComputer(text)
    else void sendChat(text)
  }

  const linkServer = async () => {
    if (linking) return
    const code = codeDraft.replace(/[^A-Za-z]/g, "").toUpperCase()
    if (code.length !== 6) {
      codeError = "Enter the 6-letter code from /link, like DGF-GFJ."
      refresh()
      return
    }
    linking = true
    codeError = ""
    refresh()
    try {
      const r = await api<{ connected?: boolean; guild?: { id: string; name: string } }>("/api/controller/discord/link", {
        body: { code },
        signal: handle.signal,
      })
      if (!r.ok) {
        codeError = reason(r, "Could not link that code.")
      } else {
        discord = { ...discord, connected: true, guild: r.data.guild ?? null }
        codeDraft = ""
        say("")
      }
    } catch {
      codeError = "Network error. Please try again."
    } finally {
      linking = false
      if (!handle.signal.aborted) {
        refresh()
        if (discord.connected) setTimeout(focusInput, 30)
      }
    }
  }

  const unlinkServer = async () => {
    if (!window.confirm("Disconnect this server? Your runs will lose access to it until you link it again.")) return
    try {
      const r = await api("/api/controller/discord/unlink", { method: "POST", body: {}, signal: handle.signal })
      if (!r.ok) {
        say(reason(r, "Could not disconnect."), true)
      } else {
        discord = { ...discord, connected: false, guild: null }
        say("")
      }
    } catch {
      networkError()
    }
    refresh()
  }

  const approveOp = async (item: OpItem, approved: boolean) => {
    if (!item.approval || item.approvalPending) return
    patch(item.id, { approvalPending: true })
    refresh()
    try {
      const r = await api("/api/controller/agent/approve/" + encodeURIComponent(item.id), {
        method: "POST",
        body: { approval_token: item.approval.approval_token, approved },
        signal: handle.signal,
      })
      if (!r.ok) {
        say(reason(r, "Could not submit that decision."), true)
        patch(item.id, { approvalPending: false })
      } else {
        patch(item.id, { status: "processing", approval: undefined, approvalPending: false })
        say("")
      }
      save()
    } catch {
      networkError()
      patch(item.id, { approvalPending: false })
    }
    refresh()
  }

  const cancelOp = async (item: OpItem) => {
    cancelling.add(item.id)
    refresh()
    try {
      const r = await api("/api/controller/agent/cancel/" + encodeURIComponent(item.id), { method: "POST", signal: handle.signal })
      if (r.ok) {
        patch(item.id, { status: "cancelled", note: "" })
        save()
      } else {
        say(reason(r, "Could not cancel."), true)
      }
    } catch {
      networkError()
    }
    cancelling.delete(item.id)
    refresh()
  }

  const closeStream = (id: string) => {
    streams.get(id)?.close()
    streams.delete(id)
  }

  // Opens the live stream for a request that has not finished. Safe to call repeatedly.
  const watch = (item: OpItem) => {
    if (typeof EventSource === "undefined" || FINAL.has(item.status) || streams.has(item.id)) return
    if (Date.now() < (streamRetryAt.get(item.id) ?? 0)) return
    const id = item.id
    const source = new EventSource("/api/controller/agent/stream/" + encodeURIComponent(id))
    streams.set(id, source)

    const change = (next: Partial<OpItem>) => {
      patch(id, next)
      if (!handle.signal.aborted) refresh()
    }
    const parse = (event: Event) => {
      try {
        return JSON.parse((event as MessageEvent<string>).data) as Record<string, unknown>
      } catch {
        return {}
      }
    }
    const text = (value: unknown, max = 120) => (typeof value === "string" ? value.slice(0, max) : "")

    source.addEventListener("snapshot", (event) => {
      const data = parse(event)
      const approval = data.approval as { approval_token?: string; label?: string; tool?: string } | undefined
      change({
        ...(typeof data.status === "string" && !FINAL.has(data.status) ? { status: data.status } : {}),
        ...(approval?.approval_token ? { approval: { approval_token: approval.approval_token, label: approval.label, tool: approval.tool } } : {}),
        stepsDone: typeof data.steps_done === "number" ? data.steps_done : 0,
      })
    })
    source.addEventListener("thinking", () => change({ live: "Thinking…" }))
    source.addEventListener("step_start", (event) => {
      const data = parse(event)
      change({ live: text(data.label) || "Working…" })
      if (typeof data.index === "number") {
        const tool = text(data.tool, 60)
        const prevSteps = items.find((entry) => entry.id === id)?.runSteps
        // A rejected/timed-out approval never gets a step_end — the next real step_start retires its "waiting" row.
        const settled = (prevSteps ?? []).map((s) =>
          s.state === "waiting" && s.index !== data.index ? { ...s, state: "failed" as const } : s,
        )
        patch(id, {
          runSteps: mergeRunStep(settled, {
            tool,
            label: text(data.label, 160),
            index: data.index,
            state: "active",
            at: Date.now(),
          }),
        })
      }
    })
    source.addEventListener("step_end", (event) => {
      const data = parse(event)
      const done = (items.find((entry) => entry.id === id)?.stepsDone ?? 0) + 1
      change({ stepsDone: done, live: data.ok === false ? `Step failed: ${text(data.error, 80) || text(data.label)}` : "" })
      if (typeof data.index === "number") {
        const prev = items.find((entry) => entry.id === id)?.runSteps?.find((s) => s.index === data.index)
        patch(id, {
          runSteps: mergeRunStep(items.find((entry) => entry.id === id)?.runSteps, {
            tool: text(data.tool, 60) || prev?.tool || "",
            label: text(data.label, 160) || prev?.label || "",
            index: data.index,
            state: data.ok === false ? "failed" : "done",
            ms: prev?.at ? Date.now() - prev.at : undefined,
          }),
        })
      }
    })
    source.addEventListener("approval", (event) => {
      const data = parse(event)
      if (typeof data.approval_token !== "string") return
      const prev = items.find((entry) => entry.id === id)
      const nextIndex = (prev?.runSteps ?? []).reduce((m, s) => Math.max(m, s.index), -1) + 1
      patch(id, {
        runSteps: mergeRunStep(prev?.runSteps, {
          tool: text(data.tool, 60),
          label: text(data.label, 160),
          index: nextIndex,
          state: "waiting",
        }),
      })
      change({
        status: "awaiting_approval",
        live: "",
        approval: { approval_token: data.approval_token, label: text(data.label, 600), tool: text(data.tool, 60) },
        approvalPending: false,
      })
    })
    source.addEventListener("resumed", () => change({ status: "processing", approval: undefined, approvalPending: false }))
    source.addEventListener("done", () => {
      // The final text lives behind the status endpoint; ask for it right away instead of waiting for the next tick.
      closeStream(id)
      change({ live: "" })
      polledAt.set(id, 0)
      void poll()
    })
    source.onerror = () => {
      // The browser would retry on its own, but a stream that keeps failing should hand over to polling cleanly.
      closeStream(id)
      streamRetryAt.set(id, Date.now() + STREAM_RETRY_MS)
    }
  }

  // Search does not show a run's steps. When the run it started finishes, the answer arrives as ordinary text.
  const announceFinished = () => {
    let changed = false
    for (const item of items) {
      if (item.from !== "chat" || item.told || !FINAL.has(item.status) || item.outputs === undefined) continue
      // An answer belongs to the conversation that asked. If another one is open, it waits until that one is reopened.
      if (item.chatId && item.chatId !== chatId) continue
      item.told = true
      changed = true
      if (item.status === "unknown" || messages.some((m) => m.answerFor === item.id)) continue
      const files = item.outputs.length ? `\n\nSaved to your Artifacts: ${item.outputs.map((o) => o.name).join(", ")}.` : ""
      const text =
        item.status === "completed"
          ? (item.note || "Done.") + files
          : item.status === "cancelled"
            ? "That was cancelled."
            : item.note || "That did not work out. Try asking again."
      const entry: ChatMsg = { role: "assistant", text, ts: Date.now(), answerFor: item.id }
      messages = [...messages, entry].slice(-MAX_CHAT_ITEMS)
      saveChat()
      syncChat()
    }
    if (changed) {
      save()
      refresh()
      scrollDown()
    }
  }

  const sessionName = (session: RunSession) => session.title || session.prompt

  const startRename = (session: RunSession) => {
    sessionMenuId = ""
    renamingId = session.id
    renameValue = sessionName(session)
    refresh()
  }

  const commitRename = async (session: RunSession) => {
    if (renamingId !== session.id) return
    renamingId = ""
    const title = renameValue.trim().slice(0, 120)
    if (title === sessionName(session) || (!title && !session.title)) {
      refresh()
      return
    }
    const before = runSessions
    runSessions = runSessions.map((entry) => (entry.id === session.id ? { ...entry, title: title || undefined } : entry))
    refresh()
    try {
      const r = await api("/api/controller/sessions/rename", { method: "POST", body: { id: session.id, title }, signal: handle.signal })
      if (!r.ok) {
        runSessions = before
        say(reason(r, "Could not rename that session."), true)
      }
    } catch {
      runSessions = before
      networkError()
    } finally {
      if (!handle.signal.aborted) refresh()
    }
  }

  const deleteSession = async (session: RunSession) => {
    sessionMenuId = ""
    refresh()
    const label = sessionName(session)
    if (!window.confirm(`Delete "${label.length > 60 ? label.slice(0, 57) + "…" : label}"? Its steps and files are removed for good.`)) return
    try {
      const r = await api("/api/controller/sessions/delete", { method: "POST", body: { id: session.id }, signal: handle.signal })
      if (!r.ok) {
        say(reason(r, "Could not delete that session."), true)
      } else {
        runSessions = runSessions.filter((entry) => entry.id !== session.id)
        items = items.filter((entry) => entry.id !== session.id)
        if (selectedSessionId === session.id) selectedSessionId = ""
        if (chatId === session.id) {
          chatId = ""
          chatSynced = false
          messages = []
          saveChat()
        }
        closeStream(session.id)
        save()
        say("")
      }
    } catch {
      networkError()
    } finally {
      if (!handle.signal.aborted) refresh()
    }
  }

  const poll = async () => {
    if (polling || Date.now() < pausedUntil) return
    polling = true
    const now = Date.now()
    const due = items.filter(
      (item) =>
        (!FINAL.has(item.status) || item.outputs === undefined) &&
        now - (polledAt.get(item.id) ?? 0) >= (streams.has(item.id) ? STREAM_SAFETY_POLL_MS : pollDelay(item, now)),
    )
    try {
      await Promise.all(
        due.map(async (item) => {
          polledAt.set(item.id, now)
          if (!FINAL.has(item.status) && now - item.ts > GIVE_UP_MS) return patch(item.id, { status: "stalled" })
          try {
            const r = await api<{
              status?: string
              error?: string
              result?: string
              outputs?: RunOutput[]
              approval?: { approval_token?: string; label?: string; tool?: string }
            }>("/api/controller/agent/status/" + encodeURIComponent(item.id), { signal: handle.signal })
            if (r.status === 401) {
              pausedUntil = Date.now() + SESSION_RETRY_MS
              return say(reason(r, ""), true)
            }
            if (r.status === 404) return patch(item.id, { status: "unknown", note: "", outputs: [] })
            if (!r.ok || !r.data.status) return
            const note = r.data.error || r.data.result || ""
            const outputs = Array.isArray(r.data.outputs) ? r.data.outputs : []
            const outputsChanged = item.outputs === undefined || JSON.stringify(outputs) !== JSON.stringify(item.outputs)
            const approval =
              r.data.status === "awaiting_approval" && typeof r.data.approval?.approval_token === "string"
                ? {
                    approval_token: r.data.approval.approval_token,
                    label: r.data.approval.label,
                    tool: r.data.approval.tool,
                  }
                : undefined
            if (
              r.data.status !== item.status ||
              note !== item.note ||
              outputsChanged ||
              approval?.approval_token !== item.approval?.approval_token
            ) {
              patch(item.id, {
                status: r.data.status,
                note,
                outputs,
                approval,
                approvalPending: false,
                ...(FINAL.has(r.data.status) ? { live: "" } : {}),
              })
              if (FINAL.has(r.data.status)) closeStream(item.id)
            }
          } catch {}
        }),
      )
      // Debits land in real time during a run — refresh the Usage numbers while anything is live.
      if (!isGuest && items.some((item) => !FINAL.has(item.status)) && Date.now() - creditsAt > 8000) void loadCredits()
    } finally {
      polling = false
    }
    if (due.length && !handle.signal.aborted) {
      save()
      refresh()
    }
    announceFinished()
  }

  const scrollToSession = (id: string, attempt = 0) => {
    const row = document.getElementById("run-session-" + id)
    if (row) {
      row.scrollIntoView({ block: "nearest" })
      return
    }
    if (attempt < 20 && !handle.signal.aborted) setTimeout(() => scrollToSession(id, attempt + 1), 50)
  }

  const openChatSession = async (session: RunSession) => {
    if (busy || chatBusy) return
    chatBusy = true
    refresh()
    try {
      await chatSaves
      const r = await fetchChat(session.id)
      if (!r.ok || !r.data.messages) {
        say(reason(r, "Could not open that session."), true)
      } else {
        selectedSessionId = ""
        drawerOpen = false
        sideOpenMobile = false
        view = "home"
        say("")
        showChat(session.id, r.data.messages)
        if (!isOpen) open()
      }
    } catch {
      networkError()
    }
    chatBusy = false
    if (!handle.signal.aborted) {
      refresh()
      scrollDown()
      void poll()
    }
  }

  const openRunSession = (session: RunSession) => {
    if (session.kind === "chat") return void openChatSession(session)
    if (busy) return
    const existing = items.find((item) => item.id === session.id)
    const item = existing
      ? { ...existing, prompt: session.prompt, ts: session.ts, status: session.status }
      : {
          id: session.id,
          prompt: session.prompt,
          ts: session.ts,
          status: session.status,
          note: "",
        }
    items = [...items.filter((entry) => entry.id !== session.id), item].sort((a, b) => a.ts - b.ts).slice(-MAX_ITEMS)
    selectedSessionId = session.id
    drawerOpen = false
    view = "home"
    save()
    refresh()
    if (!isOpen) open()
    setTimeout(() => scrollToSession(session.id), 40)
    watch(item)
    void poll()
  }

  handle.queueTask(() => {
    items = store.load<OpItem>(STORE_KEY).filter((item) => item && typeof item.id === "string" && typeof item.prompt === "string")
    const loadLog = (key: string) =>
      store
        .load<ChatMsg>(key)
        .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string")
        .map((m) => ({ ...m, ts: typeof m.ts === "number" ? m.ts : undefined }))
    messages = loadLog(CHAT_KEY)
    try {
      const saved = JSON.parse(localStorage.getItem(CHAT_ID_KEY) ?? "null") as { id?: unknown; synced?: unknown } | null
      chatId = typeof saved?.id === "string" ? saved.id : ""
      chatSynced = saved?.synced === true
    } catch {}
    try {
      const saved = localStorage.getItem(CONSENT_KEY)
      consent = saved === "accepted" || saved === "rejected" ? saved : ""
    } catch {}
    try {
      sideCollapsed = localStorage.getItem(SIDE_KEY) === "collapsed"
      const savedMode = localStorage.getItem(MODE_KEY)
      if (savedMode === "computer" || savedMode === "search") mode = savedMode
      computerHint = localStorage.getItem(MODE_HINT_KEY) !== "1"
      // Capability toggles no longer exist; drop any choice saved by an earlier version so nothing stays switched off unseen.
      localStorage.removeItem(TOOLS_KEY)
      // Teammates are gone; drop their saved conversation, name and icon picks.
      for (const key of LEGACY_KEYS) localStorage.removeItem(key)
    } catch {}
    loaded = true
    refresh()
    // Everything opens in the Console: the home page shows it straight away.
    if (boot) begin()
    else if (location.pathname === "/") open()

    const tick = setInterval(() => {
      if (document.hidden) return
      for (const item of items) watch(item)
      poll()
    }, POLL_MS)
    handle.signal.addEventListener("abort", () => {
      clearInterval(tick)
      for (const id of [...streams.keys()]) closeStream(id)
      document.documentElement.style.overflow = ""
    })

    // Every "Open Console" link opens the overlay. Capture phase, so it wins over any link handling.
    document.addEventListener(
      "click",
      (event) => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        if (!(event.target instanceof Element) || !event.target.closest("[data-open-console]")) return
        event.preventDefault()
        event.stopImmediatePropagation()
        open()
      },
      { capture: true, signal: handle.signal },
    )

    // A real navigation leaves the Console behind — the overlay belongs to the page it was opened on.
    // Links that keep it (data-open-console, ⌘K) never navigate, so they never reach this.
    window.addEventListener(
      "rmx:navigation",
      () => {
        if (isOpen) close()
      },
      { capture: true, signal: handle.signal },
    )

    document.addEventListener(
      "keydown",
      (event) => {
        if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
          event.preventDefault()
          if (isOpen) close()
          else open()
          return
        }
        if (event.key === "Escape") {
          if (renamingId) {
            renamingId = ""
            refresh()
          } else if (sessionMenuId) {
            sessionMenuId = ""
            refresh()
          } else if (popup) {
            popup = ""
            refresh()
          } else if (sideOpenMobile) {
            sideOpenMobile = false
            refresh()
          } else if (drawerOpen) closeDrawer()
          else if (isOpen && menuOpen) closeMenu(true)
          else if (isOpen) close()
          return
        }
        if (event.key === "Tab" && isOpen && panel) {
          const nodes = [...panel.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select, [href]")]
          const first = nodes[0]
          const last = nodes[nodes.length - 1]
          if (!first || !last) return
          const active = document.activeElement
          if (!panel.contains(active) || (event.shiftKey && active === first)) {
            event.preventDefault()
            ;(event.shiftKey ? last : first).focus()
          } else if (!event.shiftKey && active === last) {
            event.preventDefault()
            first.focus()
          }
        }
      },
      { signal: handle.signal },
    )

    poll()

    // Arriving at the Console's address (after signing in or finishing the walkthrough) opens it right away.
    if (new URLSearchParams(window.location.search).has("console")) open()
  })

  const stepClass = (s: RunStep) => (s.state === "done" ? "done" : s.state === "failed" ? "fail" : "wait")
  const stepTime = (s: RunStep) =>
    s.ms !== undefined ? `${(s.ms / 1000).toFixed(s.ms < 10000 ? 1 : 0)}s` : s.state === "active" ? "running" : "paused"

  const rows = (list: OpItem[] = items) =>
    [...list].reverse().map((item) => {
      const live = !FINAL.has(item.status)
      const inlineApproval = live && item.status === "awaiting_approval" && !!item.runSteps?.some((s) => s.state === "waiting")
      return (
      <article
        key={item.id}
        id={"run-session-" + item.id}
        aria-current={selectedSessionId === item.id ? "true" : undefined}
        class={(FINAL.has(item.status) ? "cp-row" : "cp-row is-live") + (selectedSessionId === item.id ? " selected" : "")}
      >
        <div>
          {live ? (
            <div class="run-trace cp-trace">
              <div class="rt-head">
                <code class="rt-id">{item.id.slice(0, 8)}</code>
                <span class="rt-goal" title={item.prompt}>{item.prompt}</span>
                <span class="rt-state">
                  <i />
                  {LABELS[item.status] || item.status}
                </span>
              </div>
              <ol class="rt-steps">
                {(item.runSteps ?? []).map((s) => (
                  <li key={s.index} class={stepClass(s)}>
                    <i />
                    <code>{s.tool || "…"}</code>
                    <span>{s.label || s.tool}</span>
                    {s.state === "waiting" && item.approval ? (
                      <div class="rt-actions">
                        <u class={item.approvalPending ? "off" : ""} mix={on("click", () => approveOp(item, false))}>Reject</u>
                        <b class={item.approvalPending ? "off" : ""} mix={on("click", () => approveOp(item, true))}>Approve</b>
                      </div>
                    ) : (
                      <em>{stepTime(s)}</em>
                    )}
                  </li>
                ))}
                {item.live === "Thinking…" ? (
                  <li class="wait">
                    <i />
                    <code>thinking</code>
                    <span>choosing the next step</span>
                    <em>…</em>
                  </li>
                ) : null}
                {!item.runSteps?.length ? (
                  <li class="wait">
                    <i />
                    <code>queued</code>
                    <span>waiting for the first step</span>
                    <em>…</em>
                  </li>
                ) : null}
              </ol>
              <div class="rt-log">
                <span>›</span>
                {item.live || (item.status === "awaiting_approval" ? "paused — waiting for your approval" : "working…")} ·{" "}
                {item.stepsDone ?? 0} of 12 done
                <s />
              </div>
              <div class="rt-track" role="progressbar" aria-label="Steps finished" aria-valuemin={0} aria-valuemax={12} aria-valuenow={item.stepsDone ?? 0}>
                {Array.from({ length: 12 }, (_, i) => (
                  <b key={i} class={i < (item.stepsDone ?? 0) ? "on" : i === (item.stepsDone ?? 0) && item.status !== "awaiting_approval" ? "now" : i === (item.stepsDone ?? 0) ? "wait" : ""} />
                ))}
              </div>
            </div>
          ) : (
            <>
              <div class="cp-prompt">{item.prompt}</div>
              <div class="cp-meta">
                <time class="op-time" datetime={new Date(item.ts).toISOString()}>
                  {stamp(item.ts)}
                </time>
              </div>
            </>
          )}
          {item.note ? <div class="cp-note">{item.note}</div> : null}
          {item.outputs?.length ? (
            <div class="cp-output-files" aria-label="Downloadable files">
              {item.outputs.map((file) => (
                <a
                  class="cp-output-file"
                  href={`/api/controller/agent/output/${encodeURIComponent(item.id)}/${encodeURIComponent(file.id)}`}
                  download={file.name}
                >
                  {file.name} <span>{fmtSize(file.size)}</span>
                </a>
              ))}
            </div>
          ) : null}
        </div>
        <div class="cp-side">
          <span class={"badge s-" + (item.status === "running" ? "processing" : item.status)}>
            <i />
            {LABELS[item.status] || item.status}
          </span>
          {item.status === "processing" || item.status === "awaiting_approval" ? (
            <button
              class="op-cancel"
              type="button"
              disabled={cancelling.has(item.id)}
              title="Cancel this request. Steps that already ran are not undone."
              mix={on("click", () => cancelOp(item))}
            >
              Cancel
            </button>
          ) : null}
          {item.status === "awaiting_approval" && item.approval && !inlineApproval ? (
            <>
              <span class="cp-approval-label">
                {item.approval.label || item.approval.tool || "An action needs your approval"}
              </span>
              <button
                class="op-cancel"
                type="button"
                disabled={item.approvalPending}
                mix={on("click", () => approveOp(item, false))}
              >
                Reject
              </button>
              <button
                class="op-cancel op-approve"
                type="button"
                disabled={item.approvalPending}
                mix={on("click", () => approveOp(item, true))}
              >
                Approve
              </button>
            </>
          ) : null}
        </div>
      </article>
      )
    })

  // Starting points for an empty list. Picking one only fills the box; nothing is sent until the person sends it.
  const emptyView = (title: string, ideas: string[]) => (
    <div class="cp-empty">
      <p class="cp-empty-title">{title}</p>
      <div class="cp-ideas">
        {ideas.map((idea) => (
          <button
            key={idea}
            class="cp-idea"
            type="button"
            mix={on("click", () => {
              setDraft(idea)
              refresh()
              focusInput()
            })}
          >
            {idea}
          </button>
        ))}
      </div>
    </div>
  )

  // The conversation: an ordinary chat. When a message asks for work, the run starts and appears right under it.
  const chatView = () => (
    <div class="cp-chat">
      {messages.map((m, index) => (
        <div key={index} class={m.role === "user" ? "cp-msg user" : "cp-msg bot"}>
          {m.text}
        </div>
      ))}
      {chatBusy ? <div class="cp-msg bot typing">…</div> : null}
    </div>
  )

  const connectView = () => (
    <div class="cp-connect">
      <h3>Discord is optional</h3>
      <p>Use Web Search, Code, and file uploads without connecting a server. Link Discord only for Discord tasks.</p>
      {discord.configured ? (
        <>
          <p>
            To connect, run <code>/link</code> in your server and enter the code the bot gives you.
          </p>
          <form
            class="cp-code-form"
            autoComplete="off"
            mix={on("submit", (event) => {
              event.preventDefault()
              linkServer()
            })}
          >
            <input
              class="cp-code"
              type="text"
              placeholder="ABC-DEF"
              maxLength={7}
              aria-label="Link code"
              disabled={linking}
              mix={[
                on("input", (event) => {
                  const letters = event.currentTarget.value.replace(/[^A-Za-z]/g, "").toUpperCase().slice(0, 6)
                  const formatted = letters.length > 3 ? letters.slice(0, 3) + "-" + letters.slice(3) : letters
                  event.currentTarget.value = formatted
                  codeDraft = formatted
                  if (codeError) {
                    codeError = ""
                    refresh()
                  }
                }),
                ref((node) => {
                  codeInput = node
                  node.spellcheck = false
                }),
              ]}
            />
            <button class="cp-code-go" type="submit" disabled={linking}>
              {linking ? "Connecting…" : "Connect"}
            </button>
          </form>
          {codeError ? (
            <p class="cp-code-err" role="alert">
              {codeError}
            </p>
          ) : null}
          {discord.invite_url ? (
            <p class="cp-sub">
              Bot not in your server yet?{" "}
              <a href={discord.invite_url} target="_blank" rel="noopener noreferrer">
                Add it
              </a>
            </p>
          ) : null}
        </>
      ) : (
        <p>Server linking isn't set up on this deployment yet.</p>
      )}
    </div>
  )

  const taskView = () => {
    if (!discordLoaded) return <p class="cp-empty">Loading…</p>
    if (discordFailed) {
      return (
        <div class="cp-connect">
          <h3>Couldn't load your server</h3>
          <p>Check your connection and try again.</p>
          <form class="cp-code-form" mix={on("submit", (event) => { event.preventDefault(); discordFailed = false; discordLoaded = false; refresh(); loadDiscord() })}>
            <button class="cp-code-go" type="submit" style={{ padding: "11px 18px" }}>Retry</button>
          </form>
        </div>
      )
    }
    return (
      <>
        {discord.connected ? (
          <div class="cp-server">
            <i class="cp-dot" aria-hidden="true" />
            <span>Connected to</span>
            <b>{discord.guild?.name || "your server"}</b>
            <button type="button" mix={on("click", unlinkServer)}>
              Disconnect
            </button>
          </div>
        ) : (
          connectView()
        )}
      </>
    )
  }

  const connectorRow = (item: ConnectorItem, inDrawer = false) => {
    const requestKey = connectorRequestKey(item.name)
    return (
      <div key={item.slug} class={inDrawer ? "cp-conn cp-drawer-connector" : "cp-conn"}>
        <span class="cp-conn-ic" aria-hidden="true">{item.name.slice(0, 1)}</span>
        <span class="cp-conn-name">{item.name}</span>
        {item.connected ? (
          <span class="cp-conn-on">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
            Connected
          </span>
        ) : !item.available ? (
          connectors.canRequest ? (
            <button
              class="cp-conn-btn"
              type="button"
              disabled={Boolean(connectorRequestPending) || requestedConnectors.has(requestKey)}
              aria-label={"Request connector: " + item.name}
              mix={on("click", () => void requestConnector(item.name))}
            >
              {requestedConnectors.has(requestKey) ? "Requested" : connectorRequestPending === requestKey ? "Sending…" : "Request"}
            </button>
          ) : (
            <span class="cp-conn-lock">Trial</span>
          )
        ) : item.noAuth ? (
          <span class="cp-conn-lock">No sign-in</span>
        ) : (
          <a
            class="cp-conn-btn"
            href={"/settings/apps/connect?app=" + encodeURIComponent(item.slug)}
            mix={on("click", closeDrawer)}
          >
            Connect
          </a>
        )}
      </div>
    )
  }

  const connectorDirectory = (inDrawer = false) => {
    const query = connectorRequestKey(drawerSearch)
    const matches = connectors.items.filter((item) => !query || item.name.toLowerCase().includes(query) || item.slug.includes(query))
    const common = matches.filter((item) => item.common)
    const more = matches.filter((item) => !item.common)
    return (
      <>
        {connectors.state === "loading" && !connectors.items.length ? <p class={inDrawer ? "cp-drawer-status" : "cp-menu-note"}>Loading connectors…</p> : null}
        {connectors.state === "error" ? <p class={inDrawer ? "cp-drawer-status" : "cp-menu-note"}>Could not load connectors. Try again in a moment.</p> : null}
        {connectors.state === "ready" && !connectors.enabled ? <p class={inDrawer ? "cp-drawer-status" : "cp-menu-note"}>Connectors are not available right now.</p> : null}
        {connectors.enabled ? (
          <>
            {common.length ? (
              <>
                <p class={inDrawer ? "cp-drawer-group" : "cp-conn-group"}>Common</p>
                {common.map((item) => connectorRow(item, inDrawer))}
              </>
            ) : null}
            {more.length ? (
              <>
                <p class={inDrawer ? "cp-drawer-group" : "cp-conn-group"}>More connectors</p>
                {more.map((item) => connectorRow(item, inDrawer))}
              </>
            ) : null}
            {!matches.length && connectors.state === "ready" ? (
              <>
                <p class={inDrawer ? "cp-drawer-empty" : "cp-conn-empty"}>{query ? "No matching connectors." : "No connectors available."}</p>
                {connectors.canRequest && query.length <= 80 ? (
                  <button
                    class="cp-conn-btn"
                    type="button"
                    disabled={Boolean(connectorRequestPending) || requestedConnectors.has(query)}
                    mix={on("click", () => void requestConnector(drawerSearch))}
                  >
                    {requestedConnectors.has(query) ? "Requested" : connectorRequestPending === query ? "Sending…" : `Request “${drawerSearch.trim()}”`}
                  </button>
                ) : null}
                {connectors.canRequest && query.length > 80 ? (
                  <p class={inDrawer ? "cp-drawer-empty" : "cp-conn-empty"}>Connector names must be 80 characters or fewer.</p>
                ) : null}
              </>
            ) : null}
            {connectorRequestMessage ? (
              <p class={inDrawer ? "cp-drawer-status" : "cp-menu-note"} role={connectorRequestIsError ? "alert" : "status"}>
                {connectorRequestMessage}
              </p>
            ) : null}
          </>
        ) : null}
      </>
    )
  }

  const goView = (next: View) => {
    view = next
    sideOpenMobile = false
    popup = ""
    menuOpen = false
    drawerSearch = ""
    if (next === "automations") void loadSchedules()
    if (next === "plugins") void loadConnectors()
    refresh()
    if (next === "home") setTimeout(focusInput, 30)
  }

  const togglePopup = (next: Popup) => {
    popup = popup === next ? "" : next
    menuOpen = false
    refresh()
  }

  const toggleSide = () => {
    if (window.matchMedia("(max-width: 900px)").matches) sideOpenMobile = !sideOpenMobile
    else {
      sideCollapsed = !sideCollapsed
      try {
        localStorage.setItem(SIDE_KEY, sideCollapsed ? "collapsed" : "open")
      } catch {}
    }
    refresh()
  }

  const fillDraft = (text: string) => {
    if (view !== "home" && view !== "automations") view = "home"
    setDraft(text)
    refresh()
    focusInput()
  }

  const speechCtor = () => {
    if (typeof window === "undefined") return undefined
    const w = window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any }
    return w.SpeechRecognition || w.webkitSpeechRecognition
  }

  const toggleDictation = () => {
    const Ctor = speechCtor()
    if (!Ctor) return
    if (listening) {
      recognition?.stop()
      return
    }
    const r = new Ctor()
    recognition = r
    const base = draft().trim()
    r.lang = navigator.language || "en-US"
    r.interimResults = false
    r.continuous = false
    r.onresult = (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => {
      const spoken = Array.from(event.results)
        .map((result) => result[0]?.transcript ?? "")
        .join(" ")
        .trim()
      if (spoken) setDraft(((base ? base + " " : "") + spoken).slice(0, 2000))
    }
    r.onerror = () => say("Voice input is not available right now.", true)
    r.onend = () => {
      listening = false
      if (!handle.signal.aborted) refresh()
    }
    try {
      r.start()
      listening = true
    } catch {
      listening = false
    }
    refresh()
  }

  const attentionItem = () => items.find((item) => item.status === "awaiting_approval")
  const openAttention = () => {
    const target = attentionItem()
    view = "home"
    popup = ""
    sideOpenMobile = false
    refresh()
    if (target) {
      selectedSessionId = target.id
      setTimeout(() => scrollToSession(target.id), 40)
    }
  }

  const initial = () => (userName.trim()[0] ?? "?").toUpperCase()

  const pick = (pool: string[]) => [0, 1, 2].map((i) => pool[(ideaSeed * 3 + i) % pool.length]).filter((v, i, all) => all.indexOf(v) === i)

  // ---- Guests -------------------------------------------------------------------------------------------------------
  const chooseConsent = (choice: "accepted" | "rejected") => {
    consent = choice
    try {
      localStorage.setItem(CONSENT_KEY, choice)
      // Rejecting means nothing stays on this device, so drop any chat saved earlier.
      if (choice === "rejected") localStorage.removeItem(CHAT_KEY)
    } catch {}
    if (choice === "rejected") {
      messages = []
    }
    refresh()
    setTimeout(focusInput, 30)
  }
  const consentCard = () => (
    <section class="cx-guest-card" aria-labelledby="cx-consent-h">
      <h2 id="cx-consent-h">Cookies, before you start</h2>
      <p>
        Essential storage keeps the site working. If you accept, we also set one small cookie (a random id, nothing about
        you) so your {GUEST_FREE} free messages are counted for this browser, and your chat stays on this device. If you
        reject, we set no cookie, keep nothing on your device, and count your messages by network address instead.
      </p>
      <p class="cx-guest-fine">
        Details are in the <a href="/privacy#cookies" target="_blank" rel="noopener">cookie policy</a>.
      </p>
      <div class="cx-guest-actions">
        <button class="cx-btn-dark" type="button" mix={on("click", () => chooseConsent("accepted"))}>Accept</button>
        <button class="cx-btn-line" type="button" mix={on("click", () => chooseConsent("rejected"))}>Reject</button>
      </div>
    </section>
  )
  const limitCard = () => (
    <section class="cx-guest-card" aria-labelledby="cx-limit-h">
      <h2 id="cx-limit-h">You have used your {GUEST_FREE} free messages</h2>
      <p>Create a free account to keep going. You also get runs, connectors, automations and a 30-day Trial with everything.</p>
      <div class="cx-guest-actions">
        <a class="cx-btn-dark" href="/signup">Create a free account</a>
        <a class="cx-btn-line" href="/login">Log in</a>
      </div>
    </section>
  )
  // What a guest sees besides the message box: the cookie choice (until made) or, when the free messages are gone,
  // the sign-up card in place of the message box.
  const guestBlock = () => (isGuest && guestOver ? limitCard() : null)
  const guestConsent = () => (isGuest && loaded && !consent && !guestOver ? consentCard() : null)
  const guestNote = () =>
    isGuest && consent && !guestOver ? (
      <p class="cx-guest-note">
        {guestLeft} of {GUEST_FREE} free messages left · <a href="/signup">Create a free account</a> ·{" "}
        <button type="button" mix={on("click", () => { consent = ""; try { localStorage.removeItem(CONSENT_KEY) } catch {} refresh() })}>
          Cookie choice
        </button>
      </p>
    ) : null

  // Search / Computer pill in the bottom left of the message box. The white thumb slides to the chosen side.
  // Switching can rebuild the message box (each mode has its own layout), so the slide is started from here
  // after the next render rather than left to a CSS transition on an element that may be brand new.
  let modeThumb: HTMLElement | null = null
  const setMode = (next: Mode) => {
    if (next === mode) return
    const from = next === "computer" ? "translateX(0)" : "translateX(100%)"
    const to = next === "computer" ? "translateX(100%)" : "translateX(0)"
    mode = next
    if (next === "computer") {
      computerHint = false
      try {
        localStorage.setItem(MODE_HINT_KEY, "1")
      } catch {}
    }
    try {
      localStorage.setItem(MODE_KEY, next)
    } catch {}
    refresh()
    handle.queueTask(() => {
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
      modeThumb?.animate([{ transform: from }, { transform: to }], { duration: 280, easing: "cubic-bezier(.3,.7,.2,1)" })
    })
    setTimeout(focusInput, 30)
  }

  const modeSwitch = () => (
    <div class={mode === "computer" ? "cx-modes computer" : "cx-modes"} role="tablist" aria-label="Mode">
      <span class="cx-modes-thumb" aria-hidden="true" mix={ref((node) => { modeThumb = node as HTMLElement })} />
      {([["search", "Search", ICON.search], ["computer", "Computer", ICON.laptop]] as const).map(([m, label, icon]) => (
        <button key={m} type="button" role="tab" aria-selected={mode === m ? "true" : "false"} title={m === "search" ? "Search — ask questions or start work" : "Computer — give tasks to a sandboxed machine"} mix={on("click", () => setMode(m))}>
          {ic(icon)}
          {label}
        </button>
      ))}
    </div>
  )

  // The message box, shared by the home page and the Automations page.
  const composer = (o: { dock?: boolean; auto?: boolean } = {}) => {
    // A guest chooses about cookies first (the choice decides how their free messages are counted).
    const guestLocked = isGuest && loaded && !consent
    const inputDisabled = chatBusy || busy || guestLocked
    const value = draft().trim()
    // Search has no shell to open files with; attaching is for tasks that can use files
    // (Automations, and the Computer mode on the main screen).
    const canAttach = (userPlan === "trial" || userPlan === "free") && (view === "automations" || (view === "home" && mode === "computer"))
    const dir = o.dock ? "up" : "down"
    const placeholder = guestLocked
      ? "Choose a cookie option below to start"
      : isGuest
        ? "Ask anything about Controller…"
        : view === "home" && mode === "computer"
          ? "Describe a computing task — run code, work with files, build something…"
          : o.auto
            ? "Or type what you want your automation to do"
            : "Ask or do anything…"
    const mic = speechCtor() !== undefined
    return (
      <div class="cx-composer">
        <div class="cx-tray">
          <form class={value ? "cp-head cx-box ready" : "cp-head cx-box"} autoComplete="off" mix={on("submit", (event) => submit(event))}>
            {attachments.length || uploading ? (
              <div class="cx-files" aria-label="Attached files">
                {attachments.map((file) => (
                  <span class="cp-file">
                    {ic(ICON.doc)}
                    <span class="cp-file-name" title={file.name}>{file.name}</span>
                    <span class="cp-file-size">{fmtSize(file.size)}</span>
                    <button class="cp-file-x" type="button" aria-label={"Remove " + file.name} mix={on("click", () => removeAttachment(file.id))}>
                      {ic(ICON.x)}
                    </button>
                  </span>
                ))}
                {uploading ? <span class="cp-file busy">{"Attaching…"}</span> : null}
              </div>
            ) : null}
            <textarea
              class="cx-ta"
              rows={1}
              maxLength={2000}
              placeholder={placeholder}
              aria-label="Message"
              disabled={inputDisabled}
              mix={[
                on("input", (event) => {
                  chatDraft = event.currentTarget.value
                  refresh()
                }),
                on("keydown", (event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
                    event.preventDefault()
                    event.currentTarget.form?.requestSubmit()
                  }
                }),
                ref((node) => {
                  input = node
                  node.value = draft()
                  handle.queueTask(autosize)
                }),
              ]}
            />
            <div class="cx-tools">
              {isGuest ? null : (
              <div class="cx-plus-wrap">
                <button
                  class="cx-plus"
                  type="button"
                  aria-label="Tools and connectors"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen ? "true" : "false"}
                  mix={[
                    ref((node) => {
                      plusBtn = node
                    }),
                    on("click", () => {
                      menuOpen = !menuOpen
                      menuView = "main"
                      popup = ""
                      // Reloaded each time the menu opens so a connection made meanwhile shows as connected.
                      if (menuOpen) void loadConnectors(true)
                      refresh()
                    }),
                  ]}
                >
                  {ic(ICON.plus)}
                </button>
                {menuOpen ? (
                  <div class={"cx-menu " + dir + (menuView === "connectors" ? " wide" : "")} role="menu" aria-label="Tools and connectors">
                    {menuView === "connectors" ? (
                      <>
                        <button class="cx-item" type="button" mix={on("click", () => { menuView = "main"; refresh() })}>
                          {ic(ICON.back)}
                          <span>Connectors</span>
                        </button>
                        <hr />
                        <input
                          class="cx-conn-search"
                          type="search"
                          placeholder="Search connectors"
                          aria-label="Search connectors"
                          value={drawerSearch}
                          mix={on("input", (event) => {
                            drawerSearch = event.currentTarget.value
                            refresh()
                          })}
                        />
                        <div class="cx-conn-list">{connectorDirectory()}</div>
                        <hr />
                        <a class="cx-item" role="menuitem" href="/settings?apps=1">
                          <span>Manage connectors</span>
                          {ic(ICON.right, "cx-chev-r")}
                        </a>
                      </>
                    ) : (
                      <>
                        <button class="cx-item" type="button" role="menuitem" mix={on("click", openConnectors)}>
                          {ic(ICON.plug)}
                          <span>Connectors</span>
                          {ic(ICON.right, "cx-chev-r")}
                        </button>
                        {canAttach ? (
                          <button class="cx-item" type="button" role="menuitem" mix={on("click", () => fileInput?.click())}>
                            {ic(ICON.paperclip)}
                            <span>Add files</span>
                          </button>
                        ) : null}
                      </>
                    )}
                  </div>
                ) : null}
                <input
                  class="cx-file-input"
                  type="file"
                  multiple
                  tabindex={-1}
                  aria-hidden="true"
                  accept="text/*,.csv,.tsv,.json,.md,.log,.yaml,.yml,.xml,.sql,.py,.js,.ts,.tsx,.jsx,.html,.css,.sh,.toml,.ini,.txt"
                  mix={[
                    ref((node) => {
                      fileInput = node
                    }),
                    on("change", (event) => {
                      void attachFiles((event.currentTarget as HTMLInputElement).files)
                    }),
                  ]}
                />
              </div>
              )}
              <div class="cx-tools-r">
                {mic ? (
                  <button class={listening ? "cx-mic on" : "cx-mic"} type="button" aria-label={listening ? "Stop voice input" : "Voice input"} aria-pressed={listening ? "true" : "false"} mix={on("click", toggleDictation)}>
                    {ic(ICON.mic)}
                  </button>
                ) : null}
                <button class="cx-send" type="submit" aria-label="Send message" title="Send" disabled={inputDisabled || !value}>
                  {ic(ICON.up)}
                </button>
              </div>
            </div>
          </form>
          {!isGuest && view === "home" ? (
            <div class="cx-under">
              {modeSwitch()}
              {mode === "search" && computerHint ? (
                <button type="button" class="cx-mode-hint" title="Computer runs tasks on a sandboxed machine" mix={on("click", () => setMode("computer"))}>
                  Try Computer
                </button>
              ) : null}
              {!o.dock && !o.auto ? (
                <button type="button" mix={on("click", () => goView("plugins"))}>
                  {ic(ICON.plug)}
                  Connectors
                </button>
              ) : null}
            </div>
          ) : !o.dock && !o.auto && !isGuest ? (
            <div class="cx-under">
              <button type="button" mix={on("click", () => goView("plugins"))}>
                {ic(ICON.plug)}
                Connectors
              </button>
            </div>
          ) : (
            <div class="cx-under-gap" />
          )}
        </div>
        <p class={hint ? (hintIsError ? "cp-hint on err" : "cp-hint on") : "cp-hint"} role="status">
          {hint}
        </p>
      </div>
    )
  }

  const chips = () => {
    const pool = isGuest ? GUEST_IDEAS : [...IDEAS_ASK, ...IDEAS_TASK, ...(discord.connected ? IDEAS_DISCORD : [])]
    const icons = [ICON.sparkle, ICON.globe, ICON.doc]
    return (
      <div class="cx-chips">
        {pick(pool).map((idea, i) => (
          <button key={idea} class="cx-chip" type="button" title={idea} mix={on("click", () => fillDraft(idea))}>
            {ic(icons[i % icons.length])}
            <span>{idea}</span>
          </button>
        ))}
        <button class="cx-shuffle" type="button" aria-label="Show other ideas" mix={on("click", () => { ideaSeed++; refresh() })}>
          {ic(ICON.shuffle)}
        </button>
      </div>
    )
  }

  const setupCard = () => {
    if (!loaded || connectors.state !== "ready") return null
    const steps = [
      { label: "Connect your apps", done: connectors.items.some((c) => c.connected), go: () => goView("plugins") },
      { label: "Start your first task", done: items.length > 0 || runSessions.length > 0, go: () => focusInput() },
      { label: "Schedule a task", done: schedules.length > 0, go: () => goView("automations") },
    ]
    const done = steps.filter((s) => s.done).length
    if (done === steps.length) return null
    const faces = connectors.items.filter((c) => c.common).slice(0, 3)
    const circ = 2 * Math.PI * 8
    return (
      <section class="cx-setup" aria-label="Set up Controller">
        <div class="cx-setup-head">
          <span>Set up Controller</span>
          <span class="cx-ring">
            {done} / {steps.length}
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="10" cy="10" r="8" fill="none" stroke="#dfe3e3" stroke-width="3" />
              <circle cx="10" cy="10" r="8" fill="none" stroke="#1b7f87" stroke-width="3" stroke-linecap="round" stroke-dasharray={`${(circ * done) / steps.length} ${circ}`} />
            </svg>
          </span>
        </div>
        <ul>
          {steps.map((step, index) => (
            <li key={step.label} class={step.done ? "cx-done" : undefined}>
              <button type="button" mix={on("click", step.go)}>
                <span class="cx-tick">{ic(ICON.check)}</span>
                <span>{step.label}</span>
                {index === 0 && faces.length ? (
                  <span class="cx-faces" aria-hidden="true">
                    {faces.map((c) => (
                      <i>{c.name.slice(0, 1)}</i>
                    ))}
                  </span>
                ) : (
                  ic(ICON.right, "cx-go")
                )}
              </button>
            </li>
          ))}
        </ul>
      </section>
    )
  }

  const homeView = () => {
    // Picking a run in the sidebar brings the overview back so the run is in view.
    const chatThread = (messages.length > 0 || chatBusy) && !selectedSessionId
    if (chatThread) {
      return (
        <div class="cx-thread">
          <section
            class="cx-list cp-list"
            aria-live="polite"
            aria-label="Conversation"
            mix={ref((node) => {
              listEl = node
            })}
          >
            {chatView()}
          </section>
          <div class="cx-dock">
            {guestBlock() ?? composer({ dock: true })}
            {guestConsent()}
            {guestNote()}
          </div>
        </div>
      )
    }
    if (isGuest) {
      return (
        <div class="cx-hero">
          <div class="cx-mark">{ic(ICON.search)}</div>
          <h1 class="cx-h1">What do you want to know?</h1>
          {guestBlock() ?? composer()}
          {guestConsent()}
          {guestNote()}
          {guestOver ? null : chips()}
        </div>
      )
    }
    const computer = mode === "computer"
    return (
      <div class="cx-hero">
        <div class="cx-mark">{ic(computer ? ICON.code : ICON.monitor)}</div>
        <h1 class="cx-h1">{computer ? "What should your computer do?" : "What should we work on?"}</h1>
        {computer ? <p class="cx-lede">Runs code and works with files in a sandboxed computer — metered in compute credits.</p> : null}
        {composer()}
        {computer ? computerChips() : chips()}
        {setupCard()}
        <section class="cx-task cp-list" aria-live="polite" aria-label="Sessions">
          {taskView()}
        </section>
      </div>
    )
  }

  const COMPUTER_IDEAS = [
    { title: "Crunch some data", text: "Summarise a CSV or JSON file you attach", prompt: "Summarise the attached file: totals, averages and anything notable.", icon: ICON.doc },
    { title: "Run some code", text: "Write and run a script in the sandbox", prompt: "Write a Python script that solves the following and show me the output.", icon: ICON.code },
    { title: "Build a small tool", text: "A script or page you can download afterwards", prompt: "Build me a small command-line tool that ", icon: ICON.monitor },
  ]

  const computerChips = () => (
    <div class="cx-sugg">
      {COMPUTER_IDEAS.map((idea) => (
        <button key={idea.title} type="button" mix={on("click", () => fillDraft(idea.prompt))}>
          {ic(idea.icon)}
          <b>{idea.title}</b>
          <span>{idea.text}</span>
        </button>
      ))}
    </div>
  )

  const automationsView = () => {
    const picks = [0, 1, 2].map((i) => AUTO_IDEAS[(ideaSeed * 3 + i) % AUTO_IDEAS.length])
    return (
      <>
        <div class="cx-auto">
          <div class="cx-tiles" aria-hidden="true">
            <span class="cx-tile">{ic(ICON.clock)}</span>
            <span class="cx-tile">{ic(ICON.checklist)}</span>
            <span class="cx-tile">{ic(ICON.calendar)}</span>
          </div>
          <h1 class="cx-serif">Automate anything with Controller</h1>
          <p class="cx-lede">Run tasks on a daily or weekly schedule and get the results delivered automatically.</p>
          <div class="cx-center">
            <button class="cx-btn-dark" type="button" disabled={busy || chatBusy || uploading > 0} mix={on("click", createAutomation)}>
              {ic(ICON.plus)}
              Create
            </button>
          </div>
          {schedules.length ? (
            <div class="cx-auto-list" aria-label="Your automations">
              <p class="cp-label">Your automations</p>
              {schedules.map((s) => (
                <div class="cx-auto-row" key={s.id}>
                  <div>
                    <p title={s.prompt}>{s.prompt}</p>
                    <small>
                      {scheduleWhen(s)} · next {new Date(s.next_run_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </small>
                  </div>
                  <button class="op-cancel" type="button" disabled={cancellingSchedules.has(s.id)} aria-label={"Cancel automation: " + s.prompt} mix={on("click", () => deleteSchedule(s.id))}>
                    Cancel
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          <div class="cx-sugg-h">
            <span>Suggested for you</span>
            <button type="button" aria-label="Show other suggestions" mix={on("click", () => { ideaSeed++; refresh() })}>
              {ic(ICON.shuffle)}
            </button>
          </div>
          <div class="cx-sugg">
            {picks.map((idea) => (
              <button key={idea.title} type="button" mix={on("click", () => fillDraft(idea.prompt))}>
                {ic(idea.icon)}
                <b>{idea.title}</b>
                <span>{idea.text}</span>
              </button>
            ))}
          </div>
        </div>
        <div class="cx-auto-dock">{composer({ dock: true, auto: true })}</div>
      </>
    )
  }

  const artifactList = () => {
    const created = items.flatMap((item) =>
      (item.outputs ?? []).map((file) => ({
        kind: "created" as const,
        id: item.id + "/" + file.id,
        name: file.name,
        size: file.size,
        ts: item.ts,
        href: `/api/controller/agent/output/${encodeURIComponent(item.id)}/${encodeURIComponent(file.id)}`,
        from: item.prompt,
      })),
    )
    const query = artSearch.trim().toLowerCase()
    return created
      .filter((a) => !query || a.name.toLowerCase().includes(query))
      .sort((a, b) => (artNewest ? b.ts - a.ts : a.ts - b.ts))
  }

  const openArtifact = (a: { name: string; href: string }) => {
    artPreview = { name: a.name, href: a.href, text: "", loading: true }
    refresh()
    fetch(a.href)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((text) => {
        if (artPreview?.href === a.href) {
          artPreview = { ...artPreview, text, loading: false }
          refresh()
        }
      })
      .catch(() => {
        if (artPreview?.href === a.href) {
          artPreview = { ...artPreview, text: "", loading: false }
          refresh()
        }
      })
  }

  const artifactsView = () => {
    const list = artifactList()
    return (
      <div class="cx-page">
        <h1 class="cx-page-h">Artifacts</h1>
        <p class="cx-page-sub">Files Controller creates for you.</p>
        <div class="cx-field" style={{ marginTop: "22px" }}>
          {ic(ICON.search)}
          <input type="search" placeholder="Search artifacts" aria-label="Search artifacts" value={artSearch} mix={on("input", (event) => { artSearch = event.currentTarget.value; refresh() })} />
        </div>
        <div class="cx-tools-bar">
          <span class="grow" />
          <button class="cx-iconpill" type="button" aria-label={artNewest ? "Sorted newest first. Switch to oldest first." : "Sorted oldest first. Switch to newest first."} title={artNewest ? "Newest first" : "Oldest first"} mix={on("click", () => { artNewest = !artNewest; refresh() })}>
            {ic(ICON.filter)}
          </button>
          <div class="cx-viewtog" role="group" aria-label="Layout">
            <button type="button" aria-label="Grid" aria-pressed={artLayout === "grid" ? "true" : "false"} mix={on("click", () => { artLayout = "grid"; refresh() })}>{ic(ICON.grid)}</button>
            <button type="button" aria-label="List" aria-pressed={artLayout === "list" ? "true" : "false"} mix={on("click", () => { artLayout = "list"; refresh() })}>{ic(ICON.rows)}</button>
          </div>
        </div>
        {list.length ? (
          <div class={artLayout === "list" ? "cx-art-grid list" : "cx-art-grid"}>
            {list.map((a) => {
              const body = (
                <>
                  <span class="cx-art-ic">{ic(ICON.doc)}</span>
                  <div>
                    <b title={a.name}>{a.name}</b>
                    <small title={a.from}>{fmtSize(a.size)} · {a.kind === "created" ? stamp(a.ts) : a.from}</small>
                  </div>
                </>
              )
              return a.href ? (
                <button key={a.id} class="cx-art" type="button" mix={on("click", () => openArtifact(a))}>
                  {body}
                </button>
              ) : (
                <div key={a.id} class="cx-art">
                  {body}
                </div>
              )
            })}
          </div>
        ) : (
          <div class="cx-empty-big">
            {ic(ICON.shapes)}
            <h3>No artifacts</h3>
            <p>Reports, files and other artifacts you create or upload will appear here</p>
            <button class="cx-btn-dark" type="button" disabled={busy || chatBusy || uploading > 0} mix={on("click", startNewSession)}>
              Create an artifact
            </button>
          </div>
        )}
      </div>
    )
  }

  const pluginsView = () => {
    const query = connectorRequestKey(pluginSearch)
    const matches = connectors.items
      .filter((c) => !query || c.name.toLowerCase().includes(query) || c.slug.includes(query))
      .filter((c) => pluginScope === "discover" || c.connected)
      .filter((c) => pluginCat === "all" || (pluginCat === "common" ? c.common : !c.common))
    const common = matches.filter((c) => c.common)
    const more = matches.filter((c) => !c.common)
    const card = (item: ConnectorItem) => {
      const requestKey = connectorRequestKey(item.name)
      return (
        <article class="cx-card" key={item.slug}>
          <span class="cx-card-ic" aria-hidden="true">{item.name.slice(0, 1)}</span>
          <div>
            <b>{item.name}{item.connected ? ic(ICON.check) : null}</b>
            <p>{connectorBlurb(item)}</p>
            {item.common && !item.connected ? <span class="cx-tag">Popular {ic(ICON.external)}</span> : null}
          </div>
          {item.connected ? (
            <span class="cx-card-act ok text" title="Connected">{ic(ICON.check)}</span>
          ) : !item.available ? (
            connectors.canRequest ? (
              <button class="cx-card-act text" type="button" disabled={Boolean(connectorRequestPending) || requestedConnectors.has(requestKey)} aria-label={"Request connector: " + item.name} mix={on("click", () => void requestConnector(item.name))}>
                {requestedConnectors.has(requestKey) ? "Requested" : connectorRequestPending === requestKey ? "Sending…" : "Request"}
              </button>
            ) : (
              <span class="cx-card-act text">Trial</span>
            )
          ) : item.noAuth ? (
            <span class="cx-card-act text">No sign-in</span>
          ) : (
            <a class="cx-card-act" href={"/settings/apps/connect?app=" + encodeURIComponent(item.slug)} aria-label={"Connect " + item.name}>
              {ic(ICON.plus)}
            </a>
          )}
        </article>
      )
    }
    return (
      <div class="cx-page">
        <div class="cx-page-head">
          <div>
            <h1 class="cx-page-h">Connectors</h1>
            <p class="cx-page-sub">Extend what Controller can do with connected apps</p>
          </div>
          <a class="cx-btn-dark" href="/settings?apps=1">
            {ic(ICON.plug)}
            Manage connectors
          </a>
        </div>
        <div class="cx-field">
          {ic(ICON.search)}
          <input type="search" placeholder="Search connectors and skills" aria-label="Search connectors and skills" value={pluginSearch} mix={on("input", (event) => { pluginSearch = event.currentTarget.value; refresh() })} />
        </div>
        <div class="cx-chiprow">
          <div class="cx-tabs" role="tablist" aria-label="Type">
            <button type="button" role="tab" aria-selected={pluginTab === "plugins" ? "true" : "false"} mix={on("click", () => { pluginTab = "plugins"; refresh() })}>Connectors</button>
            <button type="button" role="tab" aria-selected={pluginTab === "skills" ? "true" : "false"} mix={on("click", () => { pluginTab = "skills"; refresh() })}>Skills</button>
          </div>
          <span class="cx-sep" />
          <div class="cx-tabs" role="tablist" aria-label="Scope">
            <button type="button" role="tab" aria-selected={pluginScope === "discover" ? "true" : "false"} mix={on("click", () => { pluginScope = "discover"; refresh() })}>Discover</button>
            <button type="button" role="tab" aria-selected={pluginScope === "installed" ? "true" : "false"} mix={on("click", () => { pluginScope = "installed"; refresh() })}>Installed</button>
          </div>
          <label class="cx-select">
            <select aria-label="Category" mix={on("change", (event) => { pluginCat = event.currentTarget.value as typeof pluginCat; refresh() })}>
              <option value="all" selected={pluginCat === "all"}>All categories</option>
              <option value="common" selected={pluginCat === "common"}>Popular</option>
              <option value="more" selected={pluginCat === "more"}>More connectors</option>
            </select>
            {ic(ICON.down)}
          </label>
        </div>
        {pluginTab === "skills" ? (
          <div class="cx-empty-big">
            {ic(ICON.sparkle)}
            <h3>Skills are not available yet</h3>
            <p>Connectors and the Code tool are available in every task.</p>
          </div>
        ) : (
          <>
            {connectors.state === "loading" && !connectors.items.length ? <p class="cp-empty">Loading connectors…</p> : null}
            {connectors.state === "error" ? <p class="cp-empty">Could not load connectors. Try again in a moment.</p> : null}
            {connectors.state === "ready" && !connectors.enabled ? <p class="cp-empty">Connectors are not available right now.</p> : null}
            {common.length ? (
              <>
                <h2 class="cx-cat">Popular</h2>
                <p class="cx-cat-sub">Apps most people connect first.</p>
                <div class="cx-cards">{common.map(card)}</div>
              </>
            ) : null}
            {more.length ? (
              <>
                <h2 class="cx-cat">More connectors</h2>
                <p class="cx-cat-sub">Everything else Controller can connect to.</p>
                <div class="cx-cards">{more.map(card)}</div>
              </>
            ) : null}
            {connectors.state === "ready" && connectors.enabled && !matches.length ? (
              <div class="cx-empty-big">
                {ic(ICON.plug)}
                <h3>{pluginScope === "installed" ? "Nothing connected yet" : "No matching connectors"}</h3>
                <p>{pluginScope === "installed" ? "Connect an app from Discover and it will show up here." : "Try a different search."}</p>
                {connectors.canRequest && pluginScope === "discover" && query && query.length <= 80 ? (
                  <button class="cx-btn-dark" type="button" disabled={Boolean(connectorRequestPending) || requestedConnectors.has(query)} mix={on("click", () => void requestConnector(pluginSearch))}>
                    {requestedConnectors.has(query) ? "Requested" : `Request “${pluginSearch.trim()}”`}
                  </button>
                ) : null}
              </div>
            ) : null}
            {connectorRequestMessage ? (
              <p class="cp-empty" role={connectorRequestIsError ? "alert" : "status"}>
                {connectorRequestMessage}
              </p>
            ) : null}
          </>
        )}
      </div>
    )
  }

  return () => {
    const needsAttention = items.some((item) => item.status === "awaiting_approval")
    const trial = userPlan === "trial"
    const search = drawerSearch.trim().toLowerCase()
    const visibleSessions = runSessions.filter((session) => !search || sessionName(session).toLowerCase().includes(search))
    const shownSessions = sessionsExpanded || search ? visibleSessions : visibleSessions.slice(0, SESSIONS_SHOWN)
    const rootClass = "cx" + (loaded ? " ready" : "") + (isOpen ? " open" : "") + (sideCollapsed ? " collapsed" : "") + (sideOpenMobile ? " side-open" : "")
    return (
      <div
        class={rootClass}
        role="dialog"
        aria-modal="true"
        aria-label="Console"
        aria-hidden={isOpen ? undefined : "true"}
        mix={[
          ref((node) => {
            panel = node
          }),
          on("click", (event) => {
            const target = event.target
            if (!(target instanceof Element)) return
            if (menuOpen && !target.closest(".cx-plus-wrap")) closeMenu()
            if (sessionMenuId && !target.closest("[data-sess]")) {
              sessionMenuId = ""
              refresh()
            }
            if (popup && !target.closest("[data-pop]")) {
              popup = ""
              refresh()
            }
          }),
        ]}
      >
        <aside class="cx-side" aria-label="Workspace">
          <div class="cx-side-head">
            <a class="cx-brand" href="/" mix={on("click", (event) => { event.preventDefault(); close() })} title="Back to the site">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M2.5 5h19L12 20.5z" fill="currentColor" />
              </svg>
              Controller
            </a>
            {isGuest ? null : (
              <>
            <button class="cx-ib" type="button" aria-label={needsAttention ? "Approval needed. Open it." : "Notifications"} title={needsAttention ? "A run needs your approval" : "Nothing needs your attention"} mix={on("click", openAttention)}>
              {ic(ICON.bell)}
              {needsAttention ? <i class="cx-dot" /> : null}
            </button>
            <button class="cx-ib" type="button" aria-label="Search sessions" aria-pressed={sideSearch ? "true" : "false"} mix={on("click", () => { sideSearch = !sideSearch; if (!sideSearch) drawerSearch = ""; refresh() })}>
              {ic(ICON.search)}
            </button>
              </>
            )}
            <button class="cx-ib cx-collapse" type="button" aria-label="Collapse sidebar" mix={on("click", toggleSide)}>
              {ic(ICON.sidebar)}
            </button>
          </div>
          <div class="cx-side-scroll">
            {sideSearch ? (
              <input
                class="cx-search"
                type="search"
                placeholder="Search sessions"
                aria-label="Search sessions"
                value={drawerSearch}
                mix={[
                  on("input", (event) => {
                    drawerSearch = event.currentTarget.value
                    refresh()
                  }),
                  ref((node) => {
                    setTimeout(() => node.focus(), 0)
                  }),
                ]}
              />
            ) : null}
            <nav class="cx-nav" aria-label="Primary">
              <button class="cx-nav-item" type="button" disabled={busy || chatBusy || uploading > 0} mix={on("click", startNewSession)}>
                {ic(ICON.plus)}
                New session
              </button>
              {isGuest ? null : (
                <>
              <button class="cx-nav-item" type="button" aria-current={view === "automations" ? "page" : undefined} mix={on("click", () => goView("automations"))}>
                {ic(ICON.bolt)}
                Automations
                {schedules.length ? <span class="cx-n">{schedules.length}</span> : null}
              </button>
              <button class="cx-nav-item" type="button" aria-current={view === "artifacts" ? "page" : undefined} mix={on("click", () => goView("artifacts"))}>
                {ic(ICON.shapes)}
                Artifacts
              </button>
              <button class="cx-nav-item" type="button" aria-current={view === "plugins" ? "page" : undefined} mix={on("click", () => goView("plugins"))}>
                {ic(ICON.plug)}
                Connectors
              </button>
                </>
              )}
            </nav>

            {isGuest ? (
              <div class="cx-guest-side">
                <b>Try Controller free</b>
                <p>Search is free for {GUEST_FREE} messages. An account adds runs, automations, connectors and a 30-day Trial.</p>
                <a class="cx-btn-dark" href="/signup">Create a free account</a>
                <a class="cx-btn-line" href="/login">Log in</a>
              </div>
            ) : (
              <>
            <div class="cx-sec-head">
              <span>Sessions</span>
            </div>
            {sessionsState === "loading" && !runSessions.length ? <p class="cx-side-note">Loading sessions…</p> : null}
            {sessionsState === "error" ? (
              <p class="cx-side-note">
                Could not load sessions.{" "}
                <button type="button" style={{ textDecoration: "underline" }} mix={on("click", () => { sessionsState = "idle"; void loadRunSessions(true) })}>Retry</button>
              </p>
            ) : null}
            {sessionsState === "ready" && !visibleSessions.length ? <p class="cx-side-note">{search ? "No matching sessions." : "Your runs will appear here."}</p> : null}
            {shownSessions.map((session) =>
              renamingId === session.id ? (
                <input
                  key={session.id}
                  class="cx-rename"
                  type="text"
                  maxLength={120}
                  aria-label="Session name"
                  value={renameValue}
                  mix={[
                    on("input", (event) => {
                      renameValue = event.currentTarget.value
                    }),
                    on("keydown", (event) => {
                      if (event.key === "Enter") {
                        event.preventDefault()
                        void commitRename(session)
                      } else if (event.key === "Escape") {
                        event.stopPropagation()
                        renamingId = ""
                        refresh()
                      }
                    }),
                    on("blur", () => void commitRename(session)),
                    ref((node) => {
                      setTimeout(() => {
                        node.focus()
                        node.select()
                      }, 0)
                    }),
                  ]}
                />
              ) : (
                <div key={session.id} class={sessionMenuId === session.id ? "cx-sess-row open" : "cx-sess-row"} data-sess="">
                  <button
                    class={(selectedSessionId || chatId) === session.id && view === "home" ? "cx-sess selected" : "cx-sess"}
                    type="button"
                    title={sessionName(session)}
                    disabled={busy || chatBusy}
                    aria-current={(selectedSessionId || chatId) === session.id ? "true" : undefined}
                    mix={on("click", () => openRunSession(session))}
                  >
                    {sessionName(session)}
                  </button>
                  <button
                    class="cx-sess-opt"
                    type="button"
                    aria-label={"Options for " + sessionName(session)}
                    aria-haspopup="menu"
                    aria-expanded={sessionMenuId === session.id ? "true" : "false"}
                    mix={on("click", () => {
                      sessionMenuId = sessionMenuId === session.id ? "" : session.id
                      refresh()
                    })}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <circle cx="5" cy="12" r="1.7" fill="currentColor" />
                      <circle cx="12" cy="12" r="1.7" fill="currentColor" />
                      <circle cx="19" cy="12" r="1.7" fill="currentColor" />
                    </svg>
                  </button>
                  {sessionMenuId === session.id ? (
                    <div class="cx-pop sess-menu" role="menu">
                      <button class="cx-pop-item" type="button" role="menuitem" mix={on("click", () => startRename(session))}>
                        {ic(ICON.pencil)}
                        Rename
                      </button>
                      <button class="cx-pop-item danger" type="button" role="menuitem" mix={on("click", () => void deleteSession(session))}>
                        {ic(ICON.trash)}
                        Delete
                      </button>
                    </div>
                  ) : null}
                </div>
              ),
            )}
            {!search && visibleSessions.length > SESSIONS_SHOWN ? (
              <button class="cx-sess-more" type="button" mix={on("click", () => { sessionsExpanded = !sessionsExpanded; refresh() })}>
                {sessionsExpanded ? "Show fewer sessions" : "See all sessions"}
              </button>
            ) : null}
              </>
            )}
          </div>
          <div class="cx-side-foot">
            {isGuest ? (
              <a class="cx-user" href="/login" title="Log in">
                <span class="cx-avatar" aria-hidden="true">?</span>
                <span>Guest · Log in</span>
              </a>
            ) : (
              <a class="cx-user" href="/settings" title="Settings">
                <span class="cx-avatar" aria-hidden="true">{initial()}</span>
                <span>{userName || "Account"}</span>
              </a>
            )}
          </div>
        </aside>
        <div class="cx-scrim" mix={on("click", () => { sideOpenMobile = false; refresh() })} />

        <div class="cx-main">
          <header class={view === "automations" ? "cx-top bar" : "cx-top"}>
            <button class="cx-ib cx-topside" type="button" aria-label="Open sidebar" mix={on("click", toggleSide)}>
              {ic(ICON.sidebar)}
            </button>
            {view === "automations" ? (
              <span class="cx-top-title">Automations</span>
            ) : null}
            <span class="cx-top-spacer" />
            {isGuest ? (
              <>
                <a class="cx-toplink" href="/login">Log in</a>
                <a class="cx-top-cta" href="/signup">Sign up</a>
              </>
            ) : null}
            {isGuest ? null : (
              <div data-pop="" style={{ position: "relative" }}>
                <button class="cx-usage" type="button" aria-haspopup="true" aria-expanded={popup === "usage" ? "true" : "false"} title="Usage" mix={on("click", () => togglePopup("usage"))}>
                  Usage
                </button>
              </div>
            )}
            <div data-pop="" style={{ position: "relative" }}>
              <button class="cx-ib" type="button" aria-label="Menu" aria-haspopup="true" aria-expanded={popup === "menu" ? "true" : "false"} mix={on("click", () => togglePopup("menu"))}>
                {ic(ICON.menu)}
              </button>
              {popup === "menu" ? (
                <div class="cx-pop top-right" data-pop="" role="menu">
                  {isGuest ? (
                    <>
                      <a href="/signup" role="menuitem">Create a free account</a>
                      <a href="/login" role="menuitem">Log in</a>
                    </>
                  ) : (
                    <>
                      <a href="/settings" role="menuitem">Settings</a>
                      <a href="/settings?apps=1" role="menuitem">Manage connectors</a>
                      <a href="/plan" role="menuitem">Plans</a>
                    </>
                  )}
                  <hr />
                  <a href="/docs" role="menuitem">Docs</a>
                  <a href="/about" role="menuitem">About</a>
                  <a href="/announcements" role="menuitem">Announcements</a>
                  <a href="/privacy" role="menuitem">Privacy</a>
                  <a href="/terms" role="menuitem">Terms</a>
                </div>
              ) : null}
            </div>
            {popup === "usage" ? (
              <div class="cx-pop top-right" data-pop="" role="dialog" aria-label="Usage">
                <h4>Compute credits</h4>
                <p class="cx-pop-note">Every action counts against both caps — you can spend at most the weekly amount in a week and the monthly amount in a month.</p>
                {credits ? (
                  <>
                    <div class="cx-pop-row"><span>This week</span><b>{centsMoney(credits.weekCents)} left</b></div>
                    <div class="cx-pop-row"><span>This month</span><b>{centsMoney(credits.monthCents)} left</b></div>
                    <div class="cx-pop-row"><span>Weekly grant</span><span>{centsMoney(credits.weeklyGrantCents)}</span></div>
                    <div class="cx-pop-row"><span>Monthly grant</span><span>{centsMoney(credits.monthlyGrantCents)}</span></div>
                    {credits.debits.length ? (
                      <>
                        <hr />
                        <h4>Recent</h4>
                        {credits.debits.slice(0, 6).map((d) => (
                          <div class="cx-pop-row" key={String(d.created_at) + d.reason}>
                            <span>{DEBIT_LABELS[d.reason] ?? d.reason}</span>
                            <span>−{centsMoney(-d.delta_cents)} · {stamp(typeof d.created_at === "string" ? Date.parse(d.created_at) : d.created_at.getTime())}</span>
                          </div>
                        ))}
                      </>
                    ) : null}
                  </>
                ) : (
                  <p>Loading balances…</p>
                )}
                <hr />
                <a href="/plan" role="menuitem">Plans &amp; more compute</a>
              </div>
            ) : null}
          </header>
          <div class="cx-body">
            {view === "automations" ? automationsView() : view === "artifacts" ? artifactsView() : view === "plugins" ? pluginsView() : homeView() /* new views branch in here */}
          </div>
        </div>
        {artPreview ? (
          <div class="cx-modal" role="dialog" aria-modal="true" aria-label={artPreview.name} mix={on("click", (event) => { if (event.target === event.currentTarget) { artPreview = null; refresh() } })}>
            <div class="cx-artview">
              <header>
                <b title={artPreview.name}>{artPreview.name}</b>
                <span>
                  <a class="cx-btn-dark" href={artPreview.href} download={artPreview.name}>Download</a>
                  <button class="cx-ib" type="button" aria-label="Close" mix={on("click", () => { artPreview = null; refresh() })}>{ic(ICON.x)}</button>
                </span>
              </header>
              {artPreview.loading ? <p class="cx-artview-loading">Loading…</p> : (
                <pre>{artPreview.text.length > ART_PREVIEW_CAP
                  ? artPreview.text.slice(0, ART_PREVIEW_CAP) + `\n\n… preview truncated — use Download for the full file (${artPreview.text.length.toLocaleString()} characters)`
                  : artPreview.text}</pre>
              )}
            </div>
          </div>
        ) : null}
      </div>
    )
  }
})
