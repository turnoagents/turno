import { createHash } from "node:crypto";

/*
 * The Hermes profile a Bot runs in. The same rule as the server's `profileNameFor`
 * (server/src/agents/hermes-profiles.ts); a parity test keeps the two from drifting.
 */
const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function profileNameFor(botId: string): string {
  const slug = botId
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const name = `bot-${slug || "bot"}`;
  if (PROFILE_NAME.test(name)) return name;
  return `bot-${createHash("sha1").update(botId).digest("hex").slice(0, 12)}`;
}
