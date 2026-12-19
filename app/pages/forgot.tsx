import type { Handle } from "remix/component"

import type { PageMeta } from "../lib/page.ts"
import { SubmitButton } from "../ui/submit-button.tsx"

export const meta: PageMeta = {
  title: "Forgot password · Relink",
  robots: "noindex",
  styles: ["/site.css"],
}

export interface ForgotPageProps {
  error?: string
  sent?: boolean
}

export function ForgotPage(handle: Handle<ForgotPageProps>) {
  return () => {
    const { error, sent } = handle.props
    return (
      <main class="auth-wrap">
        <section class="auth-hero">
          <a class="auth-brand" href="/">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4.7 5H19.3Q21.5 5 20.35 6.876L13.15 18.624Q12 20.5 10.85 18.624L3.65 6.876Q2.5 5 4.7 5ZM12 7.8a2.4 2.4 0 1 0 0 4.8a2.4 2.4 0 1 0 0-4.8Z" fill="currentColor" fill-rule="evenodd" />
            </svg>
            Relink
          </a>
          <h1>
            {"THE FUTURE"}
            <br />
            {"OF AGENTS"}
          </h1>
          <p>
            {"Describe a goal in plain language. An agent audits it, plans it, and runs it — while you watch every step."}
          </p>
        </section>
        <section class="auth-card">
          <h2>{"Reset your password"}</h2>
          <p class="sub">{"Enter your account email — we'll send you a reset link."}</p>
          {error ? <p class="auth-err">{error}</p> : null}
          {sent ? (
            <>
              <p class="auth-ok">{"If that email has an account, a reset link is on its way. Check your inbox."}</p>
              <p class="auth-alt">{"Can't find it? Check your spam or junk folder."}</p>
              <p class="auth-alt">
                <a href="/login">{"Back to sign in"}</a>
              </p>
            </>
          ) : (
            <form method="post" action="/forgot" autoComplete="on">
              <label>
                {"Email"}
                <input name="email" type="email" required autoComplete="email" />
              </label>
              <SubmitButton buttonClass="btn btn-primary" label="Send reset link" pendingLabel="Sending…" />
            </form>
          )}
          <p class="auth-alt">
            <a href="/login">{"Back to sign in"}</a>
          </p>
        </section>
      </main>
    )
  }
}
