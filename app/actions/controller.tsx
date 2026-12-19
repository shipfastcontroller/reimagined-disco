import type { RemixNode } from "remix/component"
import { createController } from "remix/router"
import { redirect } from "remix/response/redirect"

import { assets } from "../assets.ts"
import {
  countRunsFor,
  deleteDiscordConnection,
  deleteLinkCodesFor,
  discordLinkFor,
  exportPersonalData,
  guestPeek,
  insertLinkCode,
  isOnboarded,
  markOnboarded,
  recordSignupIp,
  setUserPlan,
  signupIpAllowed,
} from "../lib/db.ts"
import { deleteAccount, deleteRunHistory } from "../lib/account-data.ts"
import { fetchGuildEntities } from "../lib/fastlane.ts"
import { discordConfigured, inviteUrl } from "../lib/discord.ts"
import { composioEnabled, composioScope } from "../lib/composio-config.ts"
import { SettingsPage, meta as settingsMeta } from "../pages/settings.tsx"
import { WelcomePage, meta as welcomeMeta } from "../pages/welcome.tsx"
import { mailConfigured, recentMailFailure } from "../lib/mail.ts"
import {
  AuthError,
  appUrl,
  authSecret,
  checkCredentials,
  consumeEmailLink,
  getSessionUser,
  requestEmailChange,
  requestPasswordReset,
  resetPassword,
  sendVerificationForUser,
  signIn,
  signOut,
  signUp,
} from "../lib/auth.ts"
import { canClaimTrial, effectivePlan, planKind } from "../lib/tier.ts"
import { routes } from "../routes.ts"
import { CONSOLE_PATH } from "../ui/paths.ts"
import { AboutPage, meta as aboutMeta } from "../pages/about.tsx"
import { AnnouncementsPage, meta as announcementsMeta } from "../pages/announcements.tsx"
import { DocsPage, meta as docsMeta } from "../pages/docs.tsx"
import { ForgotPage, meta as forgotMeta } from "../pages/forgot.tsx"
import { ConnectAppPage, meta as connectAppMeta } from "../pages/connect-app.tsx"
import { HomePage, meta as homeMeta } from "../pages/home.tsx"
import { LoginPage, meta as loginMeta } from "../pages/login.tsx"
import { NotFoundPage, meta as notFoundMeta } from "../pages/not-found.tsx"
import { PlanPage, meta as planMeta } from "../pages/plan.tsx"
import { PrivacyPage, meta as privacyMeta } from "../pages/privacy.tsx"
import { ResetPasswordPage, meta as resetPasswordMeta } from "../pages/reset-password.tsx"
import { SignupPage, meta as signupMeta } from "../pages/signup.tsx"
import { TermsPage, meta as termsMeta } from "../pages/terms.tsx"
import { VerifyPage, meta as verifyMeta } from "../pages/verify.tsx"
import { Document } from "./document.tsx"
import { handleDiscordInteraction } from "../lib/discord.ts"
import { ForgotForm, LoginForm, PlanForm, ResetPasswordForm, SignupForm, parseSafe, restoredText } from "../lib/forms.ts"
import { StatusCard } from "../ui/status-card.tsx"
import { clientIp, safeNextPath, windowLimiter } from "../lib/net.ts"
import { guestKey, guestVerdict, readGuestCookie } from "../lib/guest.ts"
import * as serverActions from "./server.tsx"

interface SessionUser {
  id: string
  email?: string
  emailVerified?: boolean
  plan?: string | null
  trialUsed?: boolean | null
  trialEndsAt?: string | Date | null
}

// Email verification is only enforced when mail is actually configured —
// otherwise users could never receive the link and would be locked out.
function verificationRequired() {
  return mailConfigured()
}

// Where a signed-in user belongs: email verification first, then plan. Verifying before the
// plan choice means the trial clock only starts once the person can actually use it.
function postAuthPath(user: SessionUser, fallback = CONSOLE_PATH) {
  if (verificationRequired() && !user.emailVerified) return "/verify"
  if (!effectivePlan(user)) return "/plan"
  return fallback
}

async function requireUser(request: Request): Promise<SessionUser | null> {
  try {
    return await getSessionUser(request)
  } catch {
    return null
  }
}

// How many free Search messages a guest has left, read without counting one — mirrors the keys guestChat counts on.
async function guestRemaining(request: Request): Promise<number | undefined> {
  try {
    const secret = authSecret()
    const ip = clientIp(request)
    const cookieId = readGuestCookie(request.headers.get("cookie"))
    const ownKey = cookieId ? guestKey(secret, "id", cookieId) : guestKey(secret, "rej", ip)
    const [own, network] = await Promise.all([guestPeek(ownKey), guestPeek(guestKey(secret, "net", ip))])
    return guestVerdict({ own, network }).remaining
  } catch {
    return undefined
  }
}

function authRedirect(path: string, setCookie?: string) {
  const res = redirect(path, 303)
  if (setCookie) res.headers.append("set-cookie", setCookie)
  return res
}

function authError(error: unknown, fallback: string) {
  return error instanceof AuthError ? error.message : fallback
}

const safeNext = (raw: unknown) => safeNextPath(raw)

// The login and signup forms only carry a ?next= value when it isn't the default landing page.
const nextParam = (next: string) => (next === CONSOLE_PATH ? undefined : next)

// The form posts below call the auth module directly, so the throttling is done here. All of it is per process (run a single instance) and fails closed to a slower response,
// never to a different answer, so none of it can be used to find out which emails have accounts.
const LOGIN_WINDOW_MS = 10 * 60_000
const failedLoginsByIp = windowLimiter(LOGIN_WINDOW_MS)
const failedLoginsByEmail = windowLimiter(LOGIN_WINDOW_MS)
const LOGIN_IP_LIMIT = 30
const LOGIN_EMAIL_LIMIT = 8
const resetByIp = windowLimiter(60 * 60_000)
const resetByEmail = windowLimiter(60 * 60_000)
const RESET_IP_LIMIT = 5
const RESET_EMAIL_LIMIT = 3
const verifyMailByUser = windowLimiter(10 * 60_000)
const VERIFY_MAIL_LIMIT = 3
const appConnectByUser = windowLimiter(10 * 60_000)
const changeEmailByUser = windowLimiter(10 * 60_000)
const CHANGE_EMAIL_LIMIT = 3

// Counts the attempt and says whether it may go ahead.
function allowOnce(limiter: ReturnType<typeof windowLimiter>, key: string, limit: number) {
  if (limiter.count(key) >= limit) return false
  limiter.hit(key)
  return true
}

// Re-checking the password stops a borrowed or left-open session from changing the account, and it
// shares the login throttle so these forms can't be used to guess passwords.
async function checkAccountPassword(user: SessionUser, password: string): Promise<"ok" | "wrong" | "limited"> {
  const email = (user.email ?? "").toLowerCase()
  if (failedLoginsByEmail.count(email) >= LOGIN_EMAIL_LIMIT) return "limited"
  let valid = false
  try {
    valid = (await checkCredentials(email, password))?.id === user.id
  } catch {}
  if (!valid) {
    failedLoginsByEmail.hit(email)
    return "wrong"
  }
  failedLoginsByEmail.reset(email)
  return "ok"
}


// Flash messages travel as short codes in the URL (?n=linked), never as text, so a crafted link can't put its own
// words on the page.
const NOTICES: Record<string, string> = {
  linked: "Server connected. Controller will only act on that server.",
  unlinked: "Server disconnected.",
  "history-deleted": "Your run history was deleted.",
  "app-removed": "App disconnected.",
  "email-sent": "Check the new address for a verification link — the change applies once it's clicked.",
  "email-changed": "Your email address was updated.",
}
const noticeFor = (url: URL) => NOTICES[url.searchParams.get("n") ?? ""]

const exportLimiter = windowLimiter(10 * 60_000)

function accountPlan(user: SessionUser): "trial" | "free" {
  return planKind(user) === "trial" ? "trial" : "free"
}

type PageContext = { request: Request; render: (node: RemixNode, init?: ResponseInit) => Response }

async function renderWelcome(
  context: PageContext,
  user: SessionUser,
  extra: { notice?: string; error?: string; status?: number } = {},
) {
  const url = new URL(context.request.url)
  const link = await discordLinkFor(user.id).catch(() => null)
  return context.render(
    <Document meta={welcomeMeta}>
      <WelcomePage
        email={user.email ?? ""}
        guildName={link ? (link.guild_name ?? "your server") : null}
        discordConfigured={discordConfigured()}
        inviteUrl={discordConfigured() ? inviteUrl() : null}
        onboarded={await isOnboarded(user.id)}
        notice={extra.notice ?? noticeFor(url)}
        error={extra.error}
      />
    </Document>,
    extra.status ? { status: extra.status } : undefined,
  )
}

async function renderSettings(
  context: PageContext,
  user: SessionUser,
  extra: { error?: string; status?: number } = {},
) {
  const url = new URL(context.request.url)
  const link = await discordLinkFor(user.id).catch(() => null)
  let notice = noticeFor(url)
  const count = Number(url.searchParams.get("c"))
  if (url.searchParams.get("n") === "history-deleted" && Number.isInteger(count) && count >= 0 && count < 1e7) {
    notice = `Deleted ${count} run${count === 1 ? "" : "s"}.`
  }
  // Composio adds ?status=success or ?status=failed when it sends the person back after signing in to an app. Only
  // fixed sentences are ever shown, and the list below is read from Composio, so a crafted link proves nothing.
  const returned = url.searchParams.get("status")
  if (returned === "success" && !notice) notice = "App connected."
  if (returned === "failed" && !extra.error) extra = { ...extra, error: "That app could not be connected. Try again." }
  let apps: { toolkit: string; connected: boolean; noAuth?: boolean }[] | null = null
  let appsError = false
  // Trial and Free get rows limited to their respective connector allowlists; the operator may use the full catalog.
  const appActor = accountPlan(user)
  const appScope = composioScope(appActor)
  let appCatalog: { slug: string; name: string }[] | null = null
  if (composioEnabled()) {
    try {
      const composio = await import("../lib/composio.ts")
      // The Composio SDK has no request timeout: a slow or hung API call would otherwise hold the
      // whole Settings page blank. Bound it — on timeout the catch below renders the page anyway
      // with the appsError note, and the in-flight call still warms the caches for the next load.
      const bounded = <T,>(promise: Promise<T>) =>
        Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Composio timed out")), 8_000))])
      const status = await bounded(composio.appStatus(user.id, appActor))
      apps = status.map((entry) => ({
        toolkit: entry.toolkit,
        connected: entry.connectionId !== null || entry.noAuth === true,
        ...(entry.noAuth ? { noAuth: true } : {}),
      }))
      // The catalog doubles as the display-name source for every plan (cached ~10 min in composio.ts);
      // list-scoped plans just don't get the connect picker.
      appCatalog = await bounded(composio.toolkitCatalog()).catch(() => null)
    } catch (error) {
      console.error("connected apps lookup failed:", error)
      appsError = true
      apps = (appScope ?? []).map((toolkit) => ({ toolkit, connected: false }))
    }
  }
  return context.render(
    <Document meta={settingsMeta}>
      <SettingsPage
        email={user.email ?? ""}
        plan={accountPlan(user)}
        guildName={link ? (link.guild_name ?? "your server") : null}
        runCount={await countRunsFor(user.id).catch(() => 0)}
        apps={apps}
        appsError={appsError}
        appCatalog={appCatalog}
        appCatalogOpen={appScope === null}
        notice={notice}
        error={extra.error}
      />
    </Document>,
    extra.status ? { status: extra.status } : undefined,
  )
}

// Signed-in, with a plan chosen, for the account pages. Email verification is not required to read or delete your
// own data.
async function accountUser(request: Request, path: string): Promise<SessionUser | Response> {
  const user = await requireUser(request)
  if (!user) return redirect(`/login?next=${path}`, 303)
  if (!effectivePlan(user)) return redirect("/plan", 303)
  return user
}

export default createController(routes, {
  actions: {
    async assets(context) {
      return (await assets.fetch(context.request)) ?? new Response("Not Found", { status: 404 })
    },
    async agentPreview(context) {
      return serverActions.agentPreview(context)
    },
    async agentExecute(context) {
      return serverActions.agentExecute(context)
    },
    async agentStatus(context) {
      return serverActions.getStatus(context)
    },
    async agentOutput(context) {
      return serverActions.downloadRunOutput(context)
    },
    async agentStream(context) {
      return serverActions.streamRun(context)
    },
    async agentCancel(context) {
      return serverActions.cancelRun(context)
    },
    async agentApprove(context) {
      return serverActions.approveRun(context)
    },
    async consoleChat(context) {
      return serverActions.consoleChat(context)
    },
    async credits(context) {
      return serverActions.credits(context)
    },
    async chatGet(context) {
      return serverActions.chatGet(context)
    },
    async chatSave(context) {
      return serverActions.chatSave(context)
    },
    async sessionsList(context) {
      return serverActions.sessionsList(context)
    },
    async sessionsRename(context) {
      return serverActions.sessionsRename(context)
    },
    async sessionsDelete(context) {
      return serverActions.sessionsDelete(context)
    },
    async schedulesList(context) {
      return serverActions.schedulesList(context)
    },
    async schedulesDelete(context) {
      return serverActions.schedulesDelete(context)
    },
    async runBridge(context) {
      return serverActions.runBridgeTool(context)
    },
    async runExport(context) {
      return serverActions.runBridgeExport(context)
    },
    async connectorsList(context) {
      return serverActions.connectorsList(context)
    },
    async connectorRequest(context) {
      return serverActions.connectorRequest(context)
    },
    async dagBlueprints(context) {
      return serverActions.dagBlueprints(context)
    },
    async dagBlueprintCreate(context) {
      return serverActions.dagBlueprintCreate(context)
    },
    async dagBlueprintRetire(context) {
      return serverActions.dagBlueprintRetire(context)
    },
    async dagRunsTrigger(context) {
      return serverActions.dagRunsTrigger(context)
    },
    async dagRunsList(context) {
      return serverActions.dagRunsList(context)
    },
    async dagRunStatus(context) {
      return serverActions.dagRunStatus(context)
    },
    async dagRunReplay(context) {
      return serverActions.dagRunReplay(context)
    },
    async dagRunCancel(context) {
      return serverActions.dagRunCancel(context)
    },
    async uploadsCreate(context) {
      return serverActions.uploadsCreate(context)
    },
    async uploadsDelete(context) {
      return serverActions.uploadsDelete(context)
    },
    async discordStatus(context) {
      return serverActions.discordStatus(context)
    },
    async verificationStatus(context) {
      const user = await requireUser(context.request)
      if (!user) {
        return Response.json(
          { detail: "Authentication required." },
          { status: 401, headers: { "cache-control": "no-store" } },
        )
      }
      return Response.json(
        { verified: !verificationRequired() || user.emailVerified === true },
        { headers: { "cache-control": "no-store" } },
      )
    },
    // Who is signed in, for the Console overlay: the user, or null for a guest.
    async session(context) {
      const user = await requireUser(context.request)
      return Response.json(
        user ? { user: { id: user.id, name: (user as { name?: string }).name ?? "", email: user.email, plan: user.plan ?? null } } : null,
        { headers: { "cache-control": "no-store" } },
      )
    },
    async verifyEmail(context) {
      const token = new URL(context.request.url).searchParams.get("token") ?? ""
      let outcome: Awaited<ReturnType<typeof consumeEmailLink>> = null
      try {
        outcome = await consumeEmailLink(token)
      } catch (error) {
        console.error("[auth] email link failed:", error)
      }
      // The link works in any browser: it only needs the token, not a session. /verify then sends a signed-in
      // person on to the plan page, and anyone else to log in.
      if (outcome === "email-changed") return redirect("/settings?n=email-changed", 303)
      return redirect(outcome === "verified" ? "/verify" : "/verify?link=invalid", 303)
    },
    async discordLink(context) {
      return serverActions.discordLink(context)
    },
    async discordUnlink(context) {
      return serverActions.discordUnlink(context)
    },
    async discordInteractions(context) {
      return handleDiscordInteraction(context.request, { deleteLinkCodesFor, insertLinkCode })
    },
    async healthz() {
      // Liveness only: Render calls this often and each database query is billed, so it must not touch Postgres.
      return new Response("ok", { headers: { "cache-control": "no-store" } })
    },
    async publicStatus() {
      return serverActions.publicStatus()
    },
    // Fragments for <Frame>: no Document shell, just the region the frame swaps in.
    async framesStatus(context) {
      return context.render(<StatusCard status={await serverActions.systemStatus()} />)
    },
    async loginView(context) {
      const user = await requireUser(context.request)
      if (user) return redirect(postAuthPath(user), 303)
      const next = safeNext(new URL(context.request.url).searchParams.get("next"))
      return context.render(
        <Document meta={loginMeta}>
          <LoginPage next={nextParam(next)} />
        </Document>,
      )
    },
    async loginSubmit(context) {
      const form = await context.request.formData()
      const parsed = parseSafe(LoginForm, form)
      const next = safeNext(form.get("next"))
      if (!parsed.success) {
        return context.render(
          <Document meta={loginMeta}>
            <LoginPage error={"Enter your email and password."} email={restoredText(parsed, "email")} next={nextParam(next)} />
          </Document>,
          { status: 400 },
        )
      }
      const { email, password } = parsed.value
      const ip = clientIp(context.request)
      if (failedLoginsByIp.count(ip) >= LOGIN_IP_LIMIT || failedLoginsByEmail.count(email) >= LOGIN_EMAIL_LIMIT) {
        return context.render(
          <Document meta={loginMeta}>
            <LoginPage error={"Too many failed attempts. Wait a few minutes and try again."} email={email} next={nextParam(next)} />
          </Document>,
          { status: 429 },
        )
      }
      try {
        const result = await signIn({ email, password }, context.request)
        failedLoginsByEmail.reset(email)
        return authRedirect(next === CONSOLE_PATH ? postAuthPath(result.user) : next, result.setCookie)
      } catch (error) {
        failedLoginsByIp.hit(ip)
        failedLoginsByEmail.hit(email)
        console.error("[auth] login failed:", error)
        return context.render(
          <Document meta={loginMeta}>
            <LoginPage error={authError(error, "Invalid email or password.")} email={email} next={nextParam(next)} />
          </Document>,
          { status: 401 },
        )
      }
    },
    async signupView(context) {
      const user = await requireUser(context.request)
      if (user) return redirect(postAuthPath(user), 303)
      const next = safeNext(new URL(context.request.url).searchParams.get("next"))
      return context.render(
        <Document meta={signupMeta}>
          <SignupPage next={nextParam(next)} />
        </Document>,
      )
    },
    async signupSubmit(context) {
      const form = await context.request.formData()
      const parsed = parseSafe(SignupForm, form)
      const next = safeNext(form.get("next"))
      if (!parsed.success) {
        return context.render(
          <Document meta={signupMeta}>
            <SignupPage error={"Enter a valid email and an 8+ character password."} email={restoredText(parsed, "email")} next={nextParam(next)} />
          </Document>,
          { status: 400 },
        )
      }
      const { email, password } = parsed.value
      const ip = clientIp(context.request)
      try {
        if (!(await signupIpAllowed(ip))) {
          return context.render(
            <Document meta={signupMeta}>
              <SignupPage error={"Too many accounts were created from this network. Try again later."} next={nextParam(next)} />
            </Document>,
            { status: 429 },
          )
        }
      } catch (error) {
        console.error("[auth] signup IP check failed:", error)
      }
      try {
        const result = await signUp({ name: email.split("@")[0], email, password }, context.request)
        try {
          await recordSignupIp(ip)
        } catch (error) {
          console.error("[auth] signup IP record failed:", error)
        }
        // Verify-first: the verification email goes out at signup and plan selection waits
        // until the address is confirmed, so the trial clock starts when the plan is picked.
        if (verificationRequired()) await sendVerificationForUser(result.user.id, context.request)
        // Carry the session cookie forward; verification, then plan selection, happens next.
        return authRedirect(verificationRequired() ? "/verify" : "/plan", result.setCookie)
      } catch (error) {
        console.error("[auth] signup failed:", error)
        return context.render(
          <Document meta={signupMeta}>
            <SignupPage error={"Could not create that account. If you already have one, log in instead."} next={nextParam(next)} />
          </Document>,
          { status: 400 },
        )
      }
    },
    async planView(context) {
      const user = await requireUser(context.request)
      if (user && verificationRequired() && !user.emailVerified) return redirect("/verify", 303)
      return context.render(
        <Document meta={planMeta}>
          <PlanPage
            guest={!user}
            trialUsed={user ? canClaimTrial(user) === false : false}
            currentPlan={user ? effectivePlan(user) : null}
          />
        </Document>,
      )
    },
    async planSubmit(context) {
      const user = await requireUser(context.request)
      if (!user) return redirect("/login?next=/plan", 303)
      // Verify-first: no plan (and no trial clock) until the email is confirmed.
      if (verificationRequired() && !user.emailVerified) return redirect("/verify", 303)
      const parsed = parseSafe(PlanForm, await context.request.formData())
      const current = effectivePlan(user)
      const renderError = (error: string, status = 400) =>
        context.render(
          <Document meta={planMeta}>
            <PlanPage error={error} trialUsed={canClaimTrial(user) === false} currentPlan={current} />
          </Document>,
          { status },
        )
      if (!parsed.success) {
        return renderError("That plan is not available yet.")
      }
      const plan = parsed.value.plan
      if (plan === "trial" && !canClaimTrial(user)) {
        return renderError("Your trial has already been used — the Free plan is still available.")
      }
      if (current === plan) {
        return redirect(CONSOLE_PATH, 303)
      }
      try {
        const ok = await setUserPlan(user.id, plan)
        if (!ok) {
          return renderError("Your trial has already been used — the Free plan is still available.")
        }
      } catch (error) {
        console.error("[auth] plan update failed:", error)
        return renderError("Could not save your plan. Please try again.", 500)
      }
      return redirect(CONSOLE_PATH, 303)
    },
    async verifyView(context) {
      const user = await requireUser(context.request)
      if (!user) return redirect("/login", 303)
      if (!verificationRequired() || user.emailVerified) return redirect(postAuthPath(user), 303)
      return context.render(
        <Document meta={verifyMeta}>
          <VerifyPage
            email={user.email}
            error={new URL(context.request.url).searchParams.get("link") === "invalid" ? "That verification link is invalid or has expired. Send a new one below." : undefined}
          />
        </Document>,
      )
    },
    async verifySubmit(context) {
      const user = await requireUser(context.request)
      if (!user) return redirect("/login", 303)
      if (user.email && !user.emailVerified && allowOnce(verifyMailByUser, user.id, VERIFY_MAIL_LIMIT)) {
        await sendVerificationForUser(user.id, context.request)
      }
      const mailError = recentMailFailure()
      return context.render(
        <Document meta={verifyMeta}>
          <VerifyPage email={user.email} sent error={mailError ? `We couldn't send the verification email: ${mailError}` : undefined} />
        </Document>,
      )
    },
    async forgotView(context) {
      return context.render(
        <Document meta={forgotMeta}>
          <ForgotPage />
        </Document>,
      )
    },
    async forgotSubmit(context) {
      const parsed = parseSafe(ForgotForm, await context.request.formData())
      const withinLimits =
        parsed.success &&
        allowOnce(resetByIp, clientIp(context.request), RESET_IP_LIMIT) &&
        allowOnce(resetByEmail, parsed.value.email, RESET_EMAIL_LIMIT)
      let mailError: string | null = null
      if (parsed.success && withinLimits) {
        try {
          await requestPasswordReset(parsed.value.email, context.request)
          mailError = recentMailFailure()
        } catch (error) {
          console.error("[auth] password reset request failed:", error)
        }
      }
      // Always show the same response so the endpoint can't probe accounts — except that a real
      // mail-service failure is shown with its reason so the person knows to retry or contact us.
      return context.render(
        <Document meta={forgotMeta}>
          <ForgotPage
            sent={!mailError}
            error={mailError ? `We couldn't send the reset email: ${mailError}` : undefined}
          />
        </Document>,
      )
    },
    async resetPasswordView(context) {
      const token = new URL(context.request.url).searchParams.get("token") ?? ""
      return context.render(
        <Document meta={resetPasswordMeta}>
          <ResetPasswordPage token={token || undefined} />
        </Document>,
      )
    },
    async resetPasswordSubmit(context) {
      const form = await context.request.formData()
      const parsed = parseSafe(ResetPasswordForm, form)
      const token = String(form.get("token") ?? "")
      const fail = (error: string) =>
        context.render(
          <Document meta={resetPasswordMeta}>
            <ResetPasswordPage token={token} error={error} />
          </Document>,
          { status: 400 },
        )
      if (!parsed.success) {
        return fail("This reset link is invalid. Request a new one.")
      }
      try {
        await resetPassword(parsed.value.token, parsed.value.password)
        return context.render(
          <Document meta={resetPasswordMeta}>
            <ResetPasswordPage token={token} done />
          </Document>,
        )
      } catch (error) {
        console.error("[auth] password reset failed:", error)
        return fail("This reset link is invalid or has expired. Request a new one.")
      }
    },
    async logout(context) {
      try {
        return authRedirect("/", await signOut(context.request))
      } catch {
        return redirect("/", 303)
      }
    },
    async welcomeView(context) {
      const user = await accountUser(context.request, "/welcome")
      if (user instanceof Response) return user
      return renderWelcome(context, user)
    },
    async welcomeAction(context) {
      const user = await accountUser(context.request, "/welcome")
      if (user instanceof Response) return user
      // "Finish setup" and "Skip for now" both mean the guide has been seen; it stays reachable from the Console.
      await markOnboarded(user.id).catch((error) => console.error("onboarding flag failed:", error))
      return redirect(CONSOLE_PATH, 303)
    },
    async welcomeLink(context) {
      const user = await accountUser(context.request, "/welcome")
      if (user instanceof Response) return user
      const form = await context.request.formData().catch(() => null)
      const outcome = await serverActions.linkServerWithCode(user.id, form?.get("code"))
      if (outcome.ok) return redirect("/welcome?n=linked#connect", 303)
      return renderWelcome(context, user, { error: outcome.detail, status: outcome.status })
    },
    async settingsView(context) {
      const user = await accountUser(context.request, "/settings")
      if (user instanceof Response) return user
      return renderSettings(context, user)
    },
    async settingsExport(context) {
      const user = await accountUser(context.request, "/settings")
      if (user instanceof Response) return user
      if (!allowOnce(exportLimiter, user.id, 5)) {
        return renderSettings(context, user, { error: "You've downloaded your data a few times just now. Try again in a few minutes.", status: 429 })
      }
      const data = await exportPersonalData(user.id)
      // The sign-ins themselves live with Composio; this lists which apps are connected.
      const connectedApps = composioEnabled()
        ? await import("../lib/composio.ts").then((m) => m.connectedToolkits(user.id)).catch(() => null)
        : null
      return new Response(JSON.stringify({ exportedAt: new Date().toISOString(), ...data, ...(connectedApps ? { connectedApps } : {}) }, null, 2), {
        headers: {
          "content-type": "application/json; charset=utf-8",
          "content-disposition": 'attachment; filename="controller-data.json"',
          "cache-control": "no-store",
        },
      })
    },
    async settingsUnlink(context) {
      const user = await accountUser(context.request, "/settings")
      if (user instanceof Response) return user
      await deleteDiscordConnection(user.id)
      return redirect("/settings?n=unlinked", 303)
    },
    // A plain link rather than a form post: the sign-in is on Composio's site, and the page's form-action policy
    // would not let a form's redirect leave this site. Because a link can be triggered from anywhere, the request
    // must have started on this site.
    async settingsAppConnect(context) {
      const user = await accountUser(context.request, "/settings")
      if (user instanceof Response) return user
      const site = context.request.headers.get("sec-fetch-site")
      if (site && site !== "same-origin" && site !== "none") {
        return renderSettings(context, user, { error: "That link did not start on this site.", status: 403 })
      }
      if (!composioEnabled()) {
        return renderSettings(context, user, { error: "Connectors are not available right now.", status: 403 })
      }
      const params = new URL(context.request.url).searchParams
      const app = params.get("app") ?? ""
      // One explicit step before leaving for the provider's OAuth page: the first visit shows a
      // confirmation card; only ?confirm=1 (same-origin link from that card) performs the redirect.
      if (app && params.get("confirm") !== "1") {
        let name = app
        try {
          const composio = await import("../lib/composio.ts")
          name = (await composio.toolkitCatalog()).find((entry) => entry.slug === app.toLowerCase())?.name ?? app
        } catch {
          // catalog lookup is cosmetic — the slug still identifies the app
        }
        return context.render(
          <Document meta={connectAppMeta}>
            <ConnectAppPage app={app} name={name} />
          </Document>,
        )
      }
      // Only a real sign-in start counts against the limit; viewing the confirmation card is free.
      if (app && !allowOnce(appConnectByUser, user.id, 10)) {
        return renderSettings(context, user, { error: "Too many attempts. Try again in a few minutes.", status: 429 })
      }
      console.info(`[settings] app connect start: ${app} (user ${user.id})`)
      try {
        const base = appUrl() ?? new URL(context.request.url).origin
        // No #fragment in the callback: Composio appends ?status=... and a fragment would
        // swallow it into the hash, so the "App connected" notice would never show.
        const target = await (await import("../lib/composio.ts")).startConnection(user.id, app, `${base}/settings?apps=1`, accountPlan(user))
        console.info(`[settings] app connect redirect: ${app} -> ${new URL(target).host}`)
        return redirect(target, 303)
      } catch (error) {
        console.error("app connect failed:", error)
        const message = error instanceof Error && error.message === "That app is not available on your plan."
          ? "That app is not included in your plan."
          : "Could not start that sign-in right now. Try again in a moment."
        return renderSettings(context, user, { error: message, status: 503 })
      }
    },
    async settingsAppDisconnect(context) {
      const user = await accountUser(context.request, "/settings")
      if (user instanceof Response) return user
      const form = await context.request.formData().catch(() => null)
      const app = typeof form?.get("toolkit") === "string" ? String(form.get("toolkit")).toLowerCase() : ""
      if (!composioEnabled() || !app) return redirect("/settings", 303)
      try {
        const composio = await import("../lib/composio.ts")
        const connection = (await composio.listConnections(user.id)).find((entry) => entry.toolkit === app)
        if (connection) await composio.disconnect(user.id, connection.id)
        return redirect("/settings?n=app-removed#apps", 303)
      } catch (error) {
        console.error("app disconnect failed:", error)
        return renderSettings(context, user, { error: "Could not disconnect that app right now. Try again.", status: 503 })
      }
    },
    async settingsDeleteRuns(context) {
      const user = await accountUser(context.request, "/settings")
      if (user instanceof Response) return user
      const form = await context.request.formData().catch(() => null)
      if (form?.get("confirm") !== "yes") {
        return renderSettings(context, user, { error: "Tick the box to confirm.", status: 400 })
      }
      const removed = await deleteRunHistory(user.id)
      return redirect(`/settings?n=history-deleted&c=${removed}`, 303)
    },
    async settingsDeleteAccount(context) {
      const user = await accountUser(context.request, "/settings")
      if (user instanceof Response) return user
      const form = await context.request.formData().catch(() => null)
      const password = form?.get("password")
      const email = (user.email ?? "").toLowerCase()
      if (form?.get("confirm") !== "DELETE" || typeof password !== "string" || !password) {
        return renderSettings(context, user, { error: "Enter your password and type DELETE to confirm.", status: 400 })
      }
      const check = await checkAccountPassword(user, password)
      if (check === "limited") {
        return renderSettings(context, user, { error: "Too many wrong attempts. Wait a few minutes and try again.", status: 429 })
      }
      if (check === "wrong") {
        return renderSettings(context, user, { error: "That password isn't right.", status: 400 })
      }
      try {
        await deleteAccount(user.id, email)
      } catch (error) {
        console.error("account deletion failed:", error)
        return renderSettings(context, user, { error: "Could not delete the account right now. Nothing was removed; try again.", status: 503 })
      }
      try {
        return authRedirect("/", await signOut(context.request))
      } catch {
        return redirect("/", 303)
      }
    },
    async settingsChangeEmail(context) {
      const user = await accountUser(context.request, "/settings")
      if (user instanceof Response) return user
      const form = await context.request.formData().catch(() => null)
      const rawEmail = form?.get("email")
      const newEmail = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : ""
      const password = form?.get("password")
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail) || newEmail === (user.email ?? "").toLowerCase()) {
        return renderSettings(context, user, { error: "Enter a valid new email address.", status: 400 })
      }
      if (typeof password !== "string" || !password) {
        return renderSettings(context, user, { error: "Enter your password to confirm the change.", status: 400 })
      }
      if (!allowOnce(changeEmailByUser, user.id, CHANGE_EMAIL_LIMIT)) {
        return renderSettings(context, user, { error: "Too many attempts. Try again in a few minutes.", status: 429 })
      }
      const check = await checkAccountPassword(user, password)
      if (check === "limited") {
        return renderSettings(context, user, { error: "Too many wrong attempts. Wait a few minutes and try again.", status: 429 })
      }
      if (check === "wrong") {
        return renderSettings(context, user, { error: "That password isn't right.", status: 400 })
      }
      try {
        // A confirmation link goes to the NEW address; the change applies only once it is clicked,
        // so a taken-over session still can't move the account.
        await requestEmailChange(user as Parameters<typeof requestEmailChange>[0], newEmail, context.request)
      } catch (error) {
        return renderSettings(context, user, { error: authError(error, "Could not start the email change. Try again."), status: 400 })
      }
      const mailError = recentMailFailure()
      if (mailError) {
        return renderSettings(context, user, { error: `We couldn't send the verification email to ${newEmail}: ${mailError}`, status: 502 })
      }
      return redirect("/settings?n=email-sent", 303)
    },
    async dashboard() {
      // The dashboard page is gone; the Console overlay replaced it. Keep old links and bookmarks working.
      return redirect(CONSOLE_PATH, 303)
    },
    async home(context) {
      // Everything opens in the Console, which the home page shows on load. Guests are welcome (they get a few free
      // Search messages); a signed-in person goes through the same gates as any signed-in area.
      const user = await requireUser(context.request)
      if (user) {
        const path = postAuthPath(user)
        if (path !== CONSOLE_PATH) return redirect(path, 303)
        // First time here: the walkthrough comes before the Console. Finishing or skipping it ends the redirect.
        if (!(await isOnboarded(user.id))) return redirect("/welcome", 303)
      }
      // The Console opens on this page at once, so it is told who is looking and the first paint is already right.
      const viewer = user
        ? {
            guest: false,
            id: user.id,
            name: String((user as { name?: unknown }).name || user.email?.split("@")[0] || "").trim(),
            plan: effectivePlan(user) ?? undefined,
          }
        : { guest: true, guestLeft: await guestRemaining(context.request) }
      return context.render(<Document meta={homeMeta}><HomePage viewer={viewer} /></Document>)
    },
    privacy(context) {
      return context.render(<Document meta={privacyMeta}><PrivacyPage /></Document>)
    },
    terms(context) {
      return context.render(<Document meta={termsMeta}><TermsPage /></Document>)
    },
    docs(context) {
      return context.render(<Document meta={docsMeta}><DocsPage /></Document>)
    },
    about(context) {
      return context.render(<Document meta={aboutMeta}><AboutPage /></Document>)
    },
    announcements(context) {
      return context.render(<Document meta={announcementsMeta}><AnnouncementsPage /></Document>)
    },
    notFound(context) {
      return context.render(<Document meta={notFoundMeta}><NotFoundPage /></Document>, { status: 404 })
    },
  },
})
