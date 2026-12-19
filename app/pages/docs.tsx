import type { PageMeta } from "../lib/page.ts"
import { Layout } from "../ui/chrome.tsx"
import { DocSpy } from "../ui/doc-spy.tsx"

export const meta: PageMeta = {
  title: "Docs · Relink",
  description:
    "How to use Relink: the Console (Search, Computer, Automations, Artifacts, Connectors and Sessions), plans, compute credits, request statuses, safety and how requests run under the hood.",
  styles: ["/site.css"],
}

const SECTIONS = [
  ["getting-started", "Getting started"],
  ["console", "The Console"],
  ["goals", "Writing good goals"],
  ["plans", "Plans"],
  ["tool-controls", "Tool controls and uploads"],
  ["statuses", "Request statuses"],
  ["how-it-runs", "How a request runs"],
  ["connected-apps", "Connected apps"],
  ["schedules", "Scheduled runs"],
  ["safety", "Safety"],
  ["support", "Support"],
] as const

export function DocsPage() {
  return () => (
    <Layout>
      <div class="page">
        <h1>Docs</h1>
        <p class="lead">How to use Relink, what your agent does with a goal, and what every status means.</p>
        <ul class="toc">
          {SECTIONS.map(([id, title]) => (
            <li key={id}>
              <a href={"#" + id}>{title}</a>
            </li>
          ))}
        </ul>
      </div>

      <DocSpy />
      <div class="prose">
        <h2 id="getting-started">Getting started</h2>
        <p>
          Your agent turns plain-language goals into work: research, code, files, browser tasks and your connected apps.
          Create an account, pick a plan, verify your email if asked, and open the Console (the "Open Console" button
          on any page, or Ctrl/⌘+K). Everything works right away; linking a Discord server is optional and only needed
          for tasks that should act on it — run <code>/link</code> in the server and enter the 6-letter code the bot
          sends you. Then describe what you want and the run starts straight away.
        </p>
        <p>To limit abuse, no more than three accounts may be created from the same network in any 24-hour period.</p>
        <p>If you need help, ask in Search. It can answer questions about Relink and your setup.</p>
        <p>
          You can try Search without an account: the Console opens as soon as you visit, asks you to accept or reject
          cookies, and then lets you send 5 messages. Guests can talk but not run tasks; create a free account to keep
          going.
        </p>

        <h2 id="console">The Console</h2>
        <p>
          The Console opens over any page. The sidebar holds Automations, Artifacts, Connectors and your recent
          Sessions; the main area is a conversation. Signed-in conversations are saved to your account under Sessions for
          30 days after their last message, so you can reopen them on another device.
        </p>
        <ul>
          <li>
            <b>Search.</b> A conversation that can also act. Ask a question and you get an answer; ask for work and a
            run starts right under the reply. While a run works you see its live steps, and when it finishes the
            answer arrives right in the conversation. You can switch tools off for a task, and press Stop at any
            time. Signed-out history stays in your browser; signed-in conversations are saved to your account.
          </li>
          <li>
            <b>Computer.</b> Switch the mode under the composer from Search to Computer and every message becomes a
            task for a sandboxed machine: shell commands, a headless browser, web research, HTTP requests and your
            connected apps. Attach up to five files per task. Each run is its own disposable sandbox — nothing
            persists between tasks, and the box holds no secrets.
          </li>
          <li>
            <b>Automations.</b> Tasks that run on a daily or weekly schedule. See Scheduled runs below.
          </li>
          <li>
            <b>Artifacts.</b> The files your runs have created and the files you attached, with search, filters and
            sorting.
          </li>
          <li>
            <b>Connectors.</b> A searchable catalogue of apps you can connect, with the popular ones first.
          </li>
          <li>
            <b>Sessions.</b> Saved conversations and every run are listed in the sidebar. Search them, reopen one, rename it or
            delete it.
          </li>
        </ul>

        <h2 id="goals">Writing good goals</h2>
        <p>Write the goal the way you would tell a person. A few habits get better plans:</p>
        <ul>
          <li>
            <b>Name the exact targets.</b> "Rename #general to #lobby" beats "tidy up my channels".
          </li>
          <li>
            <b>One outcome per request.</b> Several small requests are easier to review, track and cancel than one giant
            one.
          </li>
          <li>
            <b>Questions are free.</b> Ask "how many roles does my server have?" — questions get answers, not actions.
          </li>
        </ul>

        <h2 id="plans">Plans</h2>
        <ul>
          <li>
            <b>Trial.</b> Full access for 30 days: deep research, browser automation, 25 popular connected apps (with
            requests for others available in the Console), a longer shell timeout and an open sandbox network. It can be
            claimed once per account. When it ends, your plan resets and you choose again.
          </li>
          <li>
            <b>Free.</b> The core tools: Discord actions, web search, HTTP requests,
            connected apps (Gmail, Google Calendar, Google Drive and Notion), and Code in an isolated sandbox. Shell
            commands are limited to 30 seconds, and the sandbox can only reach package registries and code hosts (npm,
            PyPI, GitHub, Debian and Ubuntu mirrors). No browser automation or deep-research reports. Usage is metered
            in compute credits (see below).
          </li>
        </ul>
        <p>
          You can switch plans any time on the <a href="/plan">plan page</a>.
        </p>

        <h2 id="credits">Compute credits</h2>
        <p>
          Every plan includes a compute allowance denominated in dollars, capped two ways at once: a monthly amount and
          a smaller weekly amount, both tied to your signup anniversary. Trial allows up to $50 a month (max $12 a
          week); Free up to $10 a month (max $2.50 a week). Every priced action — a model call, a web search, a sandbox
          second, a browser minute — counts against both caps, and a run that would exceed what you have left is refused
          before it starts.
        </p>
        <p>
          The Usage panel in the Console (next to the menu) shows both balances and a ledger of recent debits, and the
          preview of a task shows an estimate before it runs. Guests and the site operator are not metered.
        </p>

        <h2 id="tool-controls">Tool controls and uploads</h2>
        <p>
          Use the Console's + menu to turn Web search, Code, Browser, Deep research or Subagents off for an individual
          request. Switched-off tools are omitted from the agent's tool guide and cannot be invoked for that run. Free
          accounts can use Web search and Code; Browser, Deep research and Subagents are Trial-only.
        </p>
        <p>
          Both plans can attach up to five text files per request. Free allows 1 MB per file and Trial allows 10 MB per
          file. Files are copied into the run's sandbox for Code to read and are treated as untrusted input. Keep Code
          enabled when you want the agent to read an attachment.
        </p>
        <p>
          A run can also return downloadable UTF-8 text files created in Code. Ask it to create a file and export it
          with <code>relink-export path/to/file</code>; each run can return up to five files, 1 MB each. Outputs
          are listed under Artifacts, stay with the request and are removed when you delete its history or after 30 days.
        </p>

        <h2 id="statuses">Request statuses</h2>
        <p>
          A run reads as a status line while it works and a result when it finishes: <b>Thinking…</b> while it plans,
          <b>Working…</b> with a tick for every finished step, then <b>Finished</b>, <b>Stopped</b> if you cancelled it,
          or <b>Stopped with a problem</b>. Sessions and Search label the same states like this:
        </p>
        <ul>
          <li>
            <b>Processing.</b> The agent is working on the request right now.
          </li>
          
          <li>
            <b>Completed.</b> The run finished. The result note shows the agent's answer and a short list of what it did.
          </li>
          <li>
            <b>Failed.</b> Something went wrong; the note says what. Nothing is retried on its own — run it again.
          </li>
          <li>
            <b>Cancelled.</b> You stopped it. Steps that already ran are not undone.
          </li>
          <li>
            <b>No response.</b> The Console stopped tracking a request that stayed unfinished for over a day.
          </li>
          <li>
            <b>Expired.</b> The server no longer has a record of the request, for example because it was deleted after
            30 days.
          </li>
        </ul>

        <h2 id="how-it-runs">How a request runs</h2>
        <p>
          When you ask for work, a durable run starts straight away. There is no separate review step and no Run button. The agent works one step at a time, reads each result,
          and chooses the next step, up to 12 steps per run. Every step is recorded so you can review exactly what
          happened. Progress is saved as it goes, so a run picks up where it left off if the server
          restarts. Simple requests — Discord actions and plain web searches — are often planned instantly by code, with no
          model call. Every answer is reviewed before the run finishes, and if the agent had to guess at something
          ambiguous, it ends with a clarifying question instead. While a run works, the Console shows its current step
          live and ticks each one off as it finishes.
        </p>
        <p>
          Besides Discord actions, the agent can search the web, make HTTP requests and run shell commands in an
          isolated sandbox that exists only for that request and is removed when the run ends. On the Trial plan the
          sandbox has open internet access and commands can run for up to 120 seconds, the agent can open pages in a
          headless browser, and it can hand a research question to a deep-research service that returns a cited report
          in a single step. On larger jobs it can also split read-only research across helper agents that report back
          one summary. Both plans can attach up to five text files per task: 1 MB per file on Free and 10 MB on Trial.
          Attachments are copied into the run's sandbox and treated as untrusted input. The agent can return up to five
          downloadable UTF-8 text files per task, with a 1 MB limit per output file.
        </p>

        <h2 id="connected-apps">Connected apps</h2>
        <p>
          In Settings you can connect your own accounts — Gmail, Google Calendar, Google Drive, Notion, GitHub, Slack and
          hundreds more — and the agent can read and act in them during a run, always on your account and never anyone
          else's. Trial plans can connect the whole catalogue; Free plans are limited to Gmail, Google Calendar, Google
          Drive and Notion.
        </p>
        <p>
          Runs act in your connected apps without pausing to ask, so word anything that writes (sending email, creating
          events, editing documents) precisely. Connect and disconnect apps any time in Settings.
        </p>

        <h2 id="schedules">Scheduled runs</h2>
        <p>
          Type a cadence into the goal box — "every day at 9am: check the #announcements channel for questions" or
          "every friday at 5pm: email me a summary of this week's signups" — and the Console saves it as a schedule
          instead of running once. Due schedules fire automatically and appear in your task history like any other run,
          subject to the same plan limits. You can have up to 20 schedules and manage them in the Console.
        </p>

        <h2 id="safety">Safety</h2>
        <ul>
          <li>
            <b>Runs act on what you ask.</b> Approval pauses are switched off, so deleting channels or roles, kicking,
            banning or unbanning members, changing roles or permissions, HTTP requests and connected-app actions all
            run without asking first. Word requests precisely, and stop a run if it heads somewhere you did not intend.
          </li>
          <li>
            <b>Your server only.</b> The Discord tools only act on the server you linked with /link, and their inputs are
            checked before anything is sent to Discord.
          </li>
          <li>
            <b>Capped.</b> A single run is limited to 12 steps, and every plan is limited by its compute-credit
            balance.
          </li>
          <li>
            <b>Cancel any time.</b> Stop a request from the Console. Steps that already ran are not undone.
          </li>
          <li>
            <b>Small footprint.</b> Finished requests, with their steps and outputs, are deleted automatically after 30
            days, and you can download or delete your data, or your whole account, at any time in Settings.
          </li>
        </ul>
        <p>
          The agent also reads outside content such as web pages and messages. It is told to treat that content as data,
          not instructions, but AI can still be fooled, so word your requests precisely and keep an eye on a run while it works.
        </p>

        <h2 id="support">Support</h2>
        <p>
          For product or account questions, ask in Search from the Console.
        </p>
      </div>

      <div class="faq">
        <details>
          <summary>What is the difference between Search and Automations?</summary>
          <div class="ans">
            <p>
              Search is a conversation that can also start a run the moment you ask for work. Automations are the
              same runs on a schedule — daily or weekly — with the results delivered automatically.
            </p>
          </div>
        </details>
        <details>
          <summary>Do I need to learn commands?</summary>
          <div class="ans">
            <p>No. Just describe what you want in plain language — it plans the work and starts the run for you.</p>
          </div>
        </details>
        <details>
          <summary>What happens when I cancel a request?</summary>
          <div class="ans">
            <p>
              The remaining steps never run. Steps that already finished are not undone — if a channel was already
              renamed, it stays renamed.
            </p>
          </div>
        </details>
        <details>
          <summary>Why did my request fail?</summary>
          <div class="ans">
            <p>
              The status message says what went wrong — usually a missing channel or a permission Discord refused. Fix
              the detail and run it again; nothing is retried on its own.
            </p>
          </div>
        </details>
        <details>
          <summary>Is Relink affiliated with Discord?</summary>
          <div class="ans">
            <p>No. Relink is an independent product and is not affiliated with or endorsed by Discord Inc.</p>
          </div>
        </details>
      </div>
    </Layout>
  )
}
