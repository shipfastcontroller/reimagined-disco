// The two settings every auth-adjacent module shares. No imports, so anything (tests included) can read them.

// Development falls back to a throwaway secret so the server still boots without env vars.
// Production must set AUTH_SECRET: hashing IPs and guest ids with a published default would make them guessable.
const FALLBACK_SECRET = "dev-only-insecure-secret-do-not-use-in-prod"

/** The app's hashing secret: AUTH_SECRET, or the older BETTER_AUTH_SECRET so an existing deployment keeps working. */
export function authSecret(): string {
  return process.env.AUTH_SECRET?.trim() || process.env.BETTER_AUTH_SECRET?.trim() || FALLBACK_SECRET
}

/** The app's public base URL without a trailing slash: APP_URL, or the older BETTER_AUTH_URL; undefined when unset. */
export function appUrl(): string | undefined {
  const raw = process.env.APP_URL?.trim() || process.env.BETTER_AUTH_URL?.trim()
  return raw ? raw.replace(/\/+$/, "") : undefined
}

export function assertAuthConfigured() {
  if (process.env.NODE_ENV === "production" && authSecret() === FALLBACK_SECRET) {
    throw new Error("AUTH_SECRET must be set when NODE_ENV=production")
  }
}
