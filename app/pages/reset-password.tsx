import type { Handle } from "remix/component"

import type { PageMeta } from "../lib/page.ts"
import { SubmitButton } from "../ui/submit-button.tsx"

export const meta: PageMeta = {
  title: "Choose a new password · Relink",
  robots: "noindex",
  styles: ["/site.css"],
}

export interface ResetPasswordPageProps {
  token?: string
  error?: string
  done?: boolean
}

export function ResetPasswordPage(handle: Handle<ResetPasswordPageProps>) {
  return () => {
    const { token, error, done } = handle.props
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
          <h2>{"Choose a new password"}</h2>
          {error ? <p class="auth-err">{error}</p> : null}
          {done ? (
            <>
              <p class="auth-ok">{"Password updated. You can sign in now."}</p>
              <p class="auth-alt">
                <a href="/login">{"Back to sign in"}</a>
              </p>
            </>
          ) : token ? (
            <form method="post" action="/reset-password" autoComplete="off">
              <input type="hidden" name="token" value={token} />
              <label>
                {"New password"}
                <input name="password" type="password" required minLength={8} autoComplete="new-password" />
              </label>
              <SubmitButton buttonClass="btn btn-primary" label="Update password" pendingLabel="Updating…" />
            </form>
          ) : (
            <>
              <p class="auth-err">{"This reset link is invalid or has expired. Request a new one."}</p>
              <p class="auth-alt">
                <a href="/forgot">{"Request a new reset link"}</a>
              </p>
            </>
          )}
          <p class="auth-alt">
            <a href="/login">{"Back to sign in"}</a>
          </p>
        </section>
      </main>
    )
  }
}
