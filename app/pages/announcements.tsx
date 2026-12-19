import type { PageMeta } from "../lib/page.ts"
import { Layout } from "../ui/chrome.tsx"

export const meta: PageMeta = {
  title: "Announcements · Relink",
  description: "What's new in Relink — shipped changes and how your data is handled.",
  styles: ["/site.css"],
}

export function AnnouncementsPage() {
  return () => (
    <Layout>
      <div class="page">
        <h1>Announcements</h1>
        <p class="lead">What changed, what shipped, and how your data is handled.</p>
      </div>

      <div class="prose">
        <h2>
          Introducing Computer and compute credits <span class="ann-tag">Live</span>
        </h2>
        <p class="updated">December 2026</p>
        <p>
          The Console's two modes are now <strong>Search</strong>, a conversation that can also start work, and{" "}
          <strong>Computer</strong>, where you give a task to a sandboxed machine: shell commands, a headless browser,
          research and connected apps. Every action is metered in <strong>compute credits</strong> denominated in
          dollars, and every plan includes a weekly and monthly allowance — Trial includes more — so you can see
          exactly what a task costs before it runs in the Usage panel. Teammates has been retired; Computer takes its
          place.
        </p>
        <p>
          Saved conversations: signed-in chats now sync to your account, so they reopen on any device next to your
          runs under Sessions.
        </p>

        <h2>
          A third-party AI provider now powers part of Relink <span class="ann-tag">Live</span>
        </h2>
        <p class="updated">December 2026</p>
        <p>
          Relink's own model has reached what a small self-hosted model can reliably do, so some agent requests are
          now processed by a third-party AI provider. Exactly what is sent, and to whom, is documented in the{" "}
          <a href="/privacy">Privacy Policy</a> under "Agent model".
        </p>

        <h2>
          Try Search without an account <span class="ann-tag">Live</span>
        </h2>
        <p class="updated">December 2026</p>
        <p>
          Visiting the site now opens the Console directly. After a cookie notice (accept or reject) you can send 5 Search
          messages as a guest; create a free account to keep going and to run tasks.
        </p>

        <h2>
          Runs start straight away <span class="ann-tag">Live</span>
        </h2>
        <p class="updated">December 2026</p>
        <p>
          A request that asks for work now starts a run immediately: there is no separate review step and no Run
          button, and approval pauses are switched off. Watch each step as it happens and press Stop at any time. Steps
          that already ran are not undone, so word requests precisely.
        </p>

        <h2>
          One look across the whole site <span class="ann-tag">Live</span>
        </h2>
        <p class="updated">December 2026</p>
        <p>
          The website now shares the Console's light, teal-ink theme: the same warm background, serif headings and soft
          rounded buttons on the home page, docs, sign-in, plans, settings and the welcome tour.
        </p>

        <h2>
          Teammates reply the way they work <span class="ann-tag ann-tag-old">Earlier</span>
        </h2>
        <p class="updated">December 2026</p>
        <p>
          A teammate's replies now use the same look as its runs: its icon, a status line (Thinking…, Working…,
          Finished), each step ticked off as it completes, then a short summary. Your teammate's name sits in a chip at
          the top of the conversation. <em>(Teammates was later retired — Computer replaced it.)</em>
        </p>

        <h2>
          Search and Teammates <span class="ann-tag ann-tag-old">Earlier</span>
        </h2>
        <p class="updated">December 2026</p>
        <p>
          The Console's two modes are now <strong>Search</strong>, a conversation that can also start work, and
          <strong>Teammates</strong>, where Trial plans create a named teammate with its own icon and hand it tasks. The
          sidebar brings Automations, Artifacts, Connectors and your recent Sessions together. Each run is saved as its
          own session, so you can reopen it, rename it or start a fresh one. <em>(Teammates was later replaced by
          Computer.)</em>
        </p>

        <h2>
          Subagents for big research tasks <span class="ann-tag">Live</span>
        </h2>
        <p class="updated">December 2026</p>
        <p>
          On the Trial plan, a run that needs several independent lookups — searching the web, reading channels,
          listing roles — can now hand them to <strong>subagents</strong>: parallel helpers with their own context
          that each do the research and report back one summary. You see them as a single step in the run, and
          every subagent is capped per run and per day so a big task can't run away with your limits.
        </p>
        <p>
          The same release made runs remember more: the agent's task list and working notes are now computed from
          what the run actually did — resolved channel and role IDs carry forward between steps instead of being
          looked up again — and consecutive read-only steps run in parallel, so multi-step tasks finish faster.
        </p>

        <h2>
          Relink is live <span class="ann-tag">Live</span>
        </h2>
        <p class="updated">December 2026</p>
        <p>
          The agent pipeline: a deterministic fast lane for everyday Discord actions and a general model for
          everything else.
        </p>

        <h2>
          A fast lane for everyday actions <span class="ann-tag">Live</span>
        </h2>
        <p class="updated">December 2026</p>
        <p>
          Common requests — sending messages, managing channels and roles, inspecting your server — are now planned by
          deterministic code instead of a model. That means faster responses, no invented IDs, and predictable behavior
          for the actions people request most.
        </p>

        <h2>
          One model, kept honest <span class="ann-tag">Live</span>
        </h2>
        <p class="updated">December 2026</p>
        <p>
          The separate Discord specialist model has been retired: everyday Discord work is planned by the deterministic
          fast lane, and everything else goes to the main model, which now carries its own task list, working notes and
          an end-of-run review on every task.
        </p>

        <h2>
          The Console <span class="ann-tag ann-tag-old">Earlier</span>
        </h2>
        <p class="updated">November 2026</p>
        <p>
          The Console is an overlay on every page — open it from any page or with Ctrl/⌘+K. Search is for
          questions and conversation that can start work; Computer is where you hand over tasks and watch them run.
        </p>

        <h2>
          Connect your Discord server <span class="ann-tag ann-tag-old">Earlier</span>
        </h2>
        <p class="updated">November 2026</p>
        <p>
          Linking is per-server and per-account: run <code>/link</code> inside your Discord server (needs Manage
          Server), get a 6-letter code, and enter it in the Console. One server per account, one account per server —
          the bot only ever acts where you connected it.
        </p>

        <h2>
          Plans and limits <span class="ann-tag ann-tag-old">Earlier</span>
        </h2>
        <p class="updated">November 2026</p>
        <p>
          Trial is full access for 30 days; Free keeps the core toolsets with a restricted sandbox. Every run is
          capped in steps, and usage is metered in compute credits — Free refills $2.50 a week and $10 a month, Trial
          refills more. See the Computer announcement above for details.
        </p>

        <h2>
          Sandboxes and account controls <span class="ann-tag ann-tag-old">Earlier</span>
        </h2>
        <p class="updated">November 2026</p>
        <p>
          Every run gets its own disposable sandbox — shell commands on all plans, a headless browser on Trial — with
          no shared state and no secrets inside. Accounts verify by email, support password reset, and can export
          their data, delete run history, or delete the account entirely from Settings.
        </p>
      </div>
    </Layout>
  )
}
