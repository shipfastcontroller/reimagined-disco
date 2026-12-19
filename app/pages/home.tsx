import type { Handle } from "remix/component"
import type { PageMeta } from "../lib/page.ts"
import { Console, type ConsoleViewer } from "../ui/console.tsx"

export const meta: PageMeta = {
  title: "Relink · Agents that research, build and deliver",
  description:
    "Describe a goal in plain language and an AI agent researches the web, runs code in a sandbox, drives a browser and uses your apps, step by step, while you watch.",
}

// There is no home page any more: the address opens the Console, which is the product. Guests get Search for a few
// free messages; everyone else lands in their workspace. The server says who is looking so the first paint is right.
export function HomePage(handle: Handle<{ viewer?: ConsoleViewer }>) {
  return () => <Console viewer={handle.props.viewer} />
}
