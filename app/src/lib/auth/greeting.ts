import i18n from "@/i18n";
import type { AuthenticatedUser } from "./queries";

/** Keep the welcome out of message history, and never guess a first name. */
export function firstConversationGreeting(
  user: AuthenticatedUser | null | undefined,
  noConversations: boolean,
): string {
  const name = user?.name?.trim();
  if (!noConversations || !name || user?.needsName || name === user?.email)
    return i18n.t("Start a conversation");
  return i18n.t("Hi {{name}}, what would you like to work on?", { name });
}

/**
 * The Home's clock greeting (#498): Bom dia/Boa tarde/Boa noite by the browser's local hour, with
 * the short fixed phrase under it. The name is used only when the account carries one that is not
 * the email; the same rule as the first conversation greeting, extended to every open.
 */
export function homeGreeting(date: Date = new Date()): string {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return i18n.t("Good morning");
  if (hour >= 12 && hour < 18) return i18n.t("Good afternoon");
  return i18n.t("Good evening");
}

export function homeGreetingLine(
  user: AuthenticatedUser | null | undefined,
  date: Date = new Date(),
): string {
  const greeting = homeGreeting(date);
  const name = user?.name?.trim();
  if (!name || user?.needsName || name === user?.email) return greeting;
  return `${greeting}, ${name}`;
}

export function homeGreetingPhrase(): string {
  return i18n.t("Ask for something or pick an agent.");
}
