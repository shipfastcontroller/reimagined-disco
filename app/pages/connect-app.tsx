import type { Handle } from "remix/component"

import type { PageMeta } from "../lib/page.ts"

export const meta: PageMeta = {
  title: "Connect an app · Relink",
  robots: "noindex",
  styles: ["/site.css"],
}

export interface ConnectAppPageProps {
  app: string
  name: string
}

// Shown before /settings/apps/connect actually redirects to the provider's OAuth page: connecting
// leaves this site, so the person gets one explicit Continue instead of a silent bounce.
export function ConnectAppPage(handle: Handle<ConnectAppPageProps>) {
  return () => {
    const { app, name } = handle.props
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
          <p>{"Describe a goal in plain language. An agent audits it, plans it, and runs it — while you watch every step."}</p>
        </section>
        <section class="auth-card">
          <h2>{`Connect ${name}`}</h2>
          <p class="sub">
            {`You'll be sent to ${name}'s own sign-in page to authorize Relink. ${name} will ask what Relink may read or change in your account — you can disconnect any time in Settings.`}
          </p>
          <p>
            <a
              class="btn btn-primary"
              href={`/settings/apps/connect?app=${encodeURIComponent(app)}&confirm=1`}
              data-rmx-document
            >
              {`Continue to ${name} sign-in`}
            </a>
          </p>
          <p class="auth-alt">
            <a href="/settings#apps">{"Cancel — back to Settings"}</a>
          </p>
        </section>
      </main>
    )
  }
}
