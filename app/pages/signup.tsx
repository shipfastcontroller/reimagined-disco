import type { Handle } from "remix/component"

import type { PageMeta } from "../lib/page.ts"
import { SubmitButton } from "../ui/submit-button.tsx"

export const meta: PageMeta = {
  title: "Create account · Relink",
  robots: "noindex",
  styles: ["/site.css"],
}

export interface SignupPageProps {
  error?: string
  email?: string
  next?: string
}

export function SignupPage(handle: Handle<SignupPageProps>) {
  return () => {
    const { error, email, next } = handle.props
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
          <h2>{"Create your account"}</h2>
          <p class="sub">{"Pick a plan next — takes ten seconds."}</p>
          {error ? <p class="auth-err">{error}</p> : null}
          <form method="post" action="/signup" autoComplete="on">
            {next ? <input type="hidden" name="next" value={next} /> : null}
            <label>
              {"Email"}
              <input name="email" type="email" required autoComplete="email" defaultValue={email} />
            </label>
            <label>
              {"Password"}
              <input name="password" type="password" required minLength={8} autoComplete="new-password" />
            </label>
            <SubmitButton buttonClass="btn btn-primary" label="Create account" pendingLabel="Creating account…" />
          </form>
          <p class="auth-alt">
            {"We'll email you a verification link after you pick a plan."}
          </p>
          <p class="auth-alt">
            {"Already have an account? "}
            <a href={next ? "/login?next=" + encodeURIComponent(next) : "/login"}>{"Sign in"}</a>
          </p>
        </section>
      </main>
    )
  }
}
