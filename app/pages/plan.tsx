import type { Handle } from "remix/component"

import type { PageMeta } from "../lib/page.ts"
import { SubmitButton } from "../ui/submit-button.tsx"

export const meta: PageMeta = {
  title: "Choose your plan · Relink",
  description: "Relink's plans: a 30-day full-access trial, then a free plan with core toolsets.",
  styles: ["/site.css"],
}

export interface PlanPageProps {
  error?: string
  guest?: boolean
  trialUsed?: boolean
  currentPlan?: string | null
  notice?: string
}

const TRIAL_BENEFITS = [
  "Full agent access for 30 days",
  "Computer — give tasks to a sandboxed machine: shell, browser, research, connected apps",
  "Up to $50 a month of compute credits (max $12 a week), refilled automatically",
  "See the price of every run before it starts, in the Usage panel",
  "Every toolset, including browser automation and an open sandbox network",
  "Web search — fresh results with page excerpts on every query",
  "Deep research — cited reports on complex questions",
  "Subagents — big research tasks fan out to parallel subagents that report back one summary",
  "Priority execution",
  "Full request history and step logs",
]

const FREE_BENEFITS = [
  "Search and Computer in the Console, plus Automations, Artifacts and Connectors",
  "Core agent toolsets, plus a restricted sandbox shell",
  "Up to $10 a month of compute credits (max $2.50 a week), refilled automatically",
  "See the price of every run before it starts, in the Usage panel",
  "Fast web search on every run",
  "Standard execution",
  "Community support",
  "Free for as long as the service exists",
]

export function PlanPage(handle: Handle<PlanPageProps>) {
  return () => {
    const { error, guest, trialUsed, currentPlan, notice } = handle.props
    return (
      <main class="tier-grid">
        <header class="tier-intro">
          <a class="auth-brand" href="/">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4.7 5H19.3Q21.5 5 20.35 6.876L13.15 18.624Q12 20.5 10.85 18.624L3.65 6.876Q2.5 5 4.7 5ZM12 7.8a2.4 2.4 0 1 0 0 4.8a2.4 2.4 0 1 0 0-4.8Z" fill="currentColor" fill-rule="evenodd" />
            </svg>
            Relink
          </a>
          <h1>{"Choose your plan"}</h1>
          <p class="lead">
            {"Every plan includes Computer — a sandboxed machine for tasks — billed in compute credits priced in dollars. Trial includes up to $50 a month of compute (max $12 a week); Free up to $10 a month (max $2.50 a week). The Console's Usage panel shows exactly what's left."}
          </p>
          {error ? <p class="auth-err" role="alert">{error}</p> : null}
          {notice ? <p class="auth-ok" role="status">{notice}</p> : null}
        </header>
        <section class={currentPlan === "trial" ? "tier tier-current" : "tier" + (trialUsed ? " disabled" : "")}>
          <div class="tier-head">
            <div>
              <h2>{"Trial"}</h2>
              <span class="price">{"30 days · full access"}</span>
            </div>
            {currentPlan === "trial" ? <span class="tier-badge">{"Current plan"}</span> : null}
          </div>
          <ul>
            {TRIAL_BENEFITS.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
          {guest ? null : trialUsed ? (
            <p class="warn">{"You've already used your trial — it can't be claimed again."}</p>
          ) : (
            <p class="warn">
              {"Full access for 30 days. When it ends, your plan resets and you choose again."}
            </p>
          )}
          {guest || trialUsed ? null : (
            <form method="post" action="/plan">
              <input type="hidden" name="plan" value="trial" />
              <SubmitButton
                buttonClass="btn btn-primary"
                label={currentPlan ? "Switch to trial" : "Start trial"}
                pendingLabel="Saving…"
              />
            </form>
          )}
        </section>
        <section class={currentPlan === "free" ? "tier tier-current" : "tier"}>
          <div class="tier-head">
            <div>
              <h2>{"Free"}</h2>
              <span class="price">{"forever · core toolsets"}</span>
            </div>
            {currentPlan === "free" ? <span class="tier-badge">{"Current plan"}</span> : null}
          </div>
          <ul>
            {FREE_BENEFITS.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
          {guest || currentPlan === "free" ? null : (
            <form method="post" action="/plan">
              <input type="hidden" name="plan" value="free" />
              <SubmitButton
                buttonClass="btn"
                label={currentPlan ? "Switch to free" : "Start free"}
                pendingLabel="Saving…"
              />
            </form>
          )}
        </section>
        {guest ? (
          <p class="tier-cta">
            <a class="btn btn-primary" href="/signup?next=/plan">{"Create a free account"}</a>
            <a class="btn" href="/login?next=/plan">{"Log in"}</a>
          </p>
        ) : null}
      </main>
    )
  }
}
