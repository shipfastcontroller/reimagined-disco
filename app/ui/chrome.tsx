import { Frame } from "remix/component"
import type { Handle, RemixNode } from "remix/component"

import { inviteHref, supportHref, supportMail } from "../lib/site-config.ts"
import { routes } from "../routes.ts"
import { Console, type ConsoleViewer } from "./console.tsx"
import { NavProgress } from "./nav-progress.tsx"
import { CONSOLE_PATH } from "./paths.ts"

export const PREFETCH = { "data-rmx-prefetch": "intent" } as const

/** Marks a link that opens the Console overlay. The href stays as the fallback when scripts are off. */
export const CONSOLE = { "data-open-console": "true" } as const

function FootLinks() {
  return () => (
    <>
      <nav class="foot-links" aria-label="Footer">
        <a href="/docs" {...PREFETCH}>Docs</a>
        <a href="/about" {...PREFETCH}>About</a>
        <a href="/announcements" {...PREFETCH}>Announcements</a>
        <a href="/privacy" {...PREFETCH}>Privacy</a>
        <a href="/terms" {...PREFETCH}>Terms</a>
        {inviteHref ? <a href={inviteHref}>Add to Discord</a> : null}
        {supportHref ? <a href={supportHref}>Discord server</a> : null}
        {supportMail ? <a href={"mailto:" + supportMail}>{supportMail}</a> : null}
      </nav>
      <p class="legal">© {String(new Date().getFullYear())} Relink. Not affiliated with or endorsed by Discord Inc.</p>
    </>
  )
}

/**
 * Live system status, loaded lazily: the page ships only the fallback, and the browser fetches the frame's HTML
 * once this footer is near the viewport. Each footer (rail on desktop, stage on small screens) names its own frame;
 * the one that is display:none never comes near the viewport, so it never loads.
 */
function StatusFrame(handle: Handle<{ name: string }>) {
  return () => (
    <Frame
      name={handle.props.name}
      src={routes.framesStatus.href()}
      loading="lazy"
      fallback={<div class="status-card pending">Checking status…</div>}
    />
  )
}

export interface LayoutProps {
  children?: RemixNode
  /** Replaces the default text in the left rail (the home page uses this for its headline). */
  rail?: RemixNode
  /** Set by the home page: who is visiting, so the Console can open on the first paint instead of after a round trip. */
  viewer?: ConsoleViewer
}

/** Left rail, tab nav, main content, and Console overlay, shared by every page. */
export function Layout(handle: Handle<LayoutProps>) {
  return () => {
    const { children, rail, viewer } = handle.props
    return (
      <>
        <a class="skip" href="#main">Skip to content</a>
        <div class="shell">
          <aside class={rail ? "rail rail-hero" : "rail"}>
            <div class="rail-main">{rail}</div>
            <div class="rail-foot">
              <StatusFrame name="status-rail" />
              <FootLinks />
            </div>
          </aside>
          <div class="stage">
            <main id="main" class="content">{children}</main>
            <div class="stage-foot">
              <StatusFrame name="status-stage" />
              <FootLinks />
            </div>
          </div>
        </div>
        {/* The way back to the Console now that the top nav is gone — a universal back arrow. data-open-console
            makes it open the overlay in place; without scripts the href still lands on the Console page. */}
        <a class="console-fab" href={CONSOLE_PATH} {...CONSOLE} aria-label="Back to Console" title="Back to Console (⌘K)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M19 12H5" />
            <path d="M12 19l-7-7 7-7" />
          </svg>
          <span>Console</span>
        </a>
        <NavProgress />
        <Console viewer={viewer} />
      </>
    )
  }
}
