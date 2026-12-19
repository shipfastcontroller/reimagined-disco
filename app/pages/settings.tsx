import type { Handle } from "remix/component"

import type { PageMeta } from "../lib/page.ts"
import { Layout } from "../ui/chrome.tsx"
import { SubmitButton } from "../ui/submit-button.tsx"

export const meta: PageMeta = {
  title: "Settings · Relink",
  robots: "noindex",
  styles: ["/site.css"],
}

export interface SettingsPageProps {
  email: string
  plan: "trial" | "free"
  guildName: string | null
  runCount: number
  // Connected apps (Composio). null when the feature is off or could not be read; otherwise one row per offered app.
  apps: { toolkit: string; connected: boolean; noAuth?: boolean }[] | null
  // Open-access mode only: every toolkit Composio offers, for the connect picker's autocomplete.
  appCatalog?: { slug: string; name: string; noAuth?: boolean }[] | null
  // True only when the connector scope is open to any catalog app; user plans are normally list-scoped.
  appCatalogOpen?: boolean
  appsError?: boolean
  notice?: string
  error?: string
}

const APP_NAMES: Record<string, string> = {
  gmail: "Gmail",
  googlecalendar: "Google Calendar",
  googledrive: "Google Drive",
  github: "GitHub",
  slack: "Slack",
  notion: "Notion",
  linear: "Linear",
}
const appName = (toolkit: string) => APP_NAMES[toolkit] ?? toolkit
// Last-resort label for a slug nobody gave a name: "my_app" -> "My app".
const humanize = (slug: string) => {
  const words = slug.replace(/[_-]+/g, " ").trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : slug
}

// Section header inside a card: serif title on the left, faint mono index on the right.
function CardHead(handle: Handle<{ id: string; title: string; index: string }>) {
  return () => (
    <div class="st-head">
      <h2 id={handle.props.id}>{handle.props.title}</h2>
      <span class="st-num" aria-hidden="true">{handle.props.index}</span>
    </div>
  )
}

export function SettingsPage(handle: Handle<SettingsPageProps>) {
  return () => {
    const p = handle.props
    return (
      <Layout>
        <div class="page st">
          <h1>{"Settings"}</h1>
          <p class="lead">{"Your account, your connected server, and your data."}</p>
          {p.notice ? <p class="auth-ok" role="status">{p.notice}</p> : null}
          {p.error ? <p class="auth-err" role="alert">{p.error}</p> : null}

          <div class="st-grid">
            <section class="wl-card" aria-labelledby="st-account">
              <CardHead id="st-account" title="Account" index="01" />
              <div class="st-meta">
                <code>{p.email}</code>
                <span class="tier-badge">{p.plan === "trial" ? "Trial" : "Free"} plan</span>
              </div>
              <p>
                <a href="/plan">{"Change plan"}</a>
                {" · "}
                <a href="/welcome">{"Replay onboarding"}</a>
              </p>
              <form method="post" action="/settings/change-email" class="wl-inline">
                <label class="wl-label">
                  {"New email"}
                  <input type="email" name="email" autoComplete="email" required />
                </label>
                <label class="wl-label">
                  {"Password"}
                  <input type="password" name="password" autoComplete="current-password" required />
                </label>
                <SubmitButton buttonClass="btn btn-sm" label="Change email" pendingLabel="Sending…" />
              </form>
            </section>

            <section class="wl-card" aria-labelledby="st-server">
              <CardHead id="st-server" title="Connected server" index="02" />
              {p.guildName ? (
                <div class="st-split">
                  <div class="st-server-info">
                    <p class="st-guild">{p.guildName}</p>
                    <p class="wl-note">{"Disconnecting stops it acting there; the bot stays in your server until you remove it in Discord."}</p>
                  </div>
                  <form method="post" action="/settings/unlink">
                    <SubmitButton buttonClass="btn btn-sm" label="Disconnect server" pendingLabel="Disconnecting…" />
                  </form>
                </div>
              ) : (
                <>
                  <p class="wl-note">{"No server connected yet."}</p>
                  <p>
                    <a class="btn btn-sm" href="/welcome#connect">{"Connect a server"}</a>
                  </p>
                </>
              )}
            </section>

            {p.apps ? (
              <section class="wl-card st-wide" id="apps" aria-labelledby="st-apps">
                <CardHead id="st-apps" title="Connectors" index="03" />
                <p>
                  {"Connectors let Relink read and act in your own accounts. It always asks before anything that could change something, such as sending, creating or deleting. Disconnecting removes the sign-in from Composio, the service that holds it."}
                </p>
                {p.plan === "free" ? <p class="wl-note">{"Free includes a few connectors. Trial includes 25 popular connectors and can request others from the Console."}</p> : null}
                {p.appsError ? <p class="auth-err">{"Could not load your apps right now."}</p> : null}
                <ul class="wl-app-grid">
                  {p.apps.map((app) => {
                    const name =
                      p.appCatalog?.find((entry) => entry.slug === app.toolkit)?.name ?? appName(app.toolkit)
                    const label = name === app.toolkit ? humanize(app.toolkit) : name
                    return (
                      <li key={app.toolkit} class="wl-app">
                        <span class="wl-app-name" title={app.toolkit}>{label}</span>
                        <span class="st-app-act">
                          {app.noAuth ? <span class="st-state st-state-dim">{"No sign-in needed"}</span> : null}
                          {!app.noAuth && app.connected ? <span class="st-state">{"Connected"}</span> : null}
                          {!app.noAuth && app.connected ? (
                            <form method="post" action="/settings/apps/disconnect">
                              <input type="hidden" name="toolkit" value={app.toolkit} />
                              <SubmitButton buttonClass="btn btn-sm" label="Disconnect" pendingLabel="Disconnecting…" />
                            </form>
                          ) : !app.noAuth ? (
                            // Every unconnected row here is one the plan may use (Free sees only its allowed
                            // apps), so Connect always applies. A link, not a form: the sign-in happens on
                            // another site, which a form post's redirect may not reach.
                            <a class="btn btn-sm" href={`/settings/apps/connect?app=${encodeURIComponent(app.toolkit)}`}>
                              {"Connect"}
                            </a>
                          ) : null}
                        </span>
                      </li>
                    )
                  })}
                </ul>
                {p.appCatalog?.length && p.appCatalogOpen ? (
                  // Open access: pick any Composio app by name. The datalist gives autocomplete without JS;
                  // the connect route is a GET link, so a plain get-form reaches it same-origin.
                  <div class="st-more">
                    <h3 class="st-h3">{"Connect another app"}</h3>
                    <form method="get" action="/settings/apps/connect" class="st-search">
                      <label class="wl-label">
                        {"Search apps"}
                        <input type="text" name="app" list="app-catalog" placeholder="app name or slug" autoComplete="off" required />
                        <datalist id="app-catalog">
                          {p.appCatalog.map((entry) => (
                            <option key={entry.slug} value={entry.name}>
                              {entry.noAuth ? "No sign-in needed" : ""}
                            </option>
                          ))}
                        </datalist>
                      </label>
                      <button class="btn btn-sm" type="submit">
                        {"Connect"}
                      </button>
                    </form>
                  </div>
                ) : null}
              </section>
            ) : null}

            <section class="wl-card" aria-labelledby="st-export">
              <CardHead id="st-export" title="Download your data" index="04" />
              <p>
                {"A JSON file with your account details, your connected server, and every run we still hold (prompts, plans, steps and results)."}
              </p>
              <p>
                <a class="btn btn-sm" href="/settings/export" download="relink-data.json">{"Download my data"}</a>
              </p>
            </section>

            <section class="wl-card" aria-labelledby="st-runs">
              <CardHead id="st-runs" title="Delete run history" index="05" />
              <p>
                {`You have ${p.runCount} stored run${p.runCount === 1 ? "" : "s"}. Deleting removes your saved conversations, prompts, plans, step logs and results. A run that is still going is cancelled first. This can't be undone, and it doesn't change anything already done in Discord.`}
              </p>
              <form method="post" action="/settings/delete-runs" class="wl-inline">
                <label class="wl-check">
                  <input type="checkbox" name="confirm" value="yes" required />
                  {"Delete all my run history"}
                </label>
                <SubmitButton buttonClass="btn btn-sm wl-danger" label="Delete history" pendingLabel="Deleting…" />
              </form>
            </section>

            <section class="wl-card wl-danger-zone st-wide" aria-labelledby="st-delete">
              <CardHead id="st-delete" title="Delete account" index="06" />
              <p>
                {"Permanently deletes your account, run history, server connection and sign-in sessions. Running work is cancelled. It can't be undone."}
              </p>
              <form method="post" action="/settings/delete-account" class="wl-stack">
                <label class="wl-label">
                  {"Password"}
                  <input type="password" name="password" autoComplete="current-password" required />
                </label>
                <label class="wl-label">
                  {"Type DELETE to confirm"}
                  <input name="confirm" autoComplete="off" spellcheck={false} placeholder="DELETE" required />
                </label>
                <div>
                  <SubmitButton buttonClass="btn btn-sm wl-danger" label="Delete my account" pendingLabel="Deleting…" />
                </div>
              </form>
            </section>
          </div>

          <div class="st-foot">
            <p class="wl-note">{`Signed in as `}<code>{p.email}</code></p>
            <form method="post" action="/logout">
              <SubmitButton buttonClass="btn btn-sm" label="Sign out" pendingLabel="Signing out…" />
            </form>
          </div>
        </div>
      </Layout>
    )
  }
}
