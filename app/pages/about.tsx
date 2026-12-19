import type { PageMeta } from "../lib/page.ts"
import { CONSOLE, Layout, PREFETCH } from "../ui/chrome.tsx"
import { CONSOLE_PATH } from "../ui/paths.ts"

export const meta: PageMeta = {
  title: "About · Relink",
  description: "Why I built Relink, what I put first, and what comes next.",
  styles: ["/site.css"],
}

export function AboutPage() {
  return () => (
    <Layout>
      <div class="page">
        <h1>About</h1>
        <p class="lead">Why I built Relink, what I put first, and what comes next.</p>
        <div class="cta">
          <a class="btn btn-primary" href={CONSOLE_PATH} {...CONSOLE}>Open Console</a>
          <a class="btn" href="/docs" {...PREFETCH}>Read the docs</a>
        </div>
      </div>

      <div class="prose">
        <h2>Why it exists</h2>
        <p>
          Most AI tools answer questions. I wanted agents that take a goal end to end — research it on the web, work
          through your connected apps, run code in a sandbox, drive a browser — all described in plain language, with
          the steps shown as they happen.
        </p>
        <p>
          Relink is that. <strong>Computer</strong> is the heart of it: a sandboxed machine you give tasks to,
          metered in compute credits so you always see what a task costs. Search covers questions and quick actions,
          Automations run work on a schedule, and connected apps — including Discord, for the servers you link — are
          tools the agent can use along the way.
        </p>

        <h2>Safety comes first</h2>
        <p>
          It can change real things — channels, files, connected apps — so the limits live in the code that runs each
          step, not just in the AI's instructions.
        </p>
        <ul>
          <li>
            <b>You stay in control.</b> Every step is shown as it happens and you can stop a run at any time. Runs act on
            what you ask without pausing, so request exactly what you mean.
          </li>
          <li>
            <b>Checked and capped.</b> Tool inputs are validated before they are sent, connected services only act on
            what you linked, and a run is limited to 12 steps plus its compute-credit balance.
          </li>
          <li>
            <b>Isolated by default.</b> Shell commands run in a sandbox made for one request and removed when it ends.
          </li>
        </ul>
        <p>
          Outside content such as web pages and messages is treated as data rather than instructions, but AI can still
          be fooled, which is why precise requests and the Stop button matter. The full list is in the <a href="/docs#safety">Docs</a>.
        </p>

        <h2>What’s next</h2>
        <p>
          Relink is live, including Computer, Automations, Artifacts, connected apps, research tools and scheduled
          runs. The ongoing focus is reliability: making the agent safer, clearer and more predictable as it works.
        </p>
      </div>
    </Layout>
  )
}
