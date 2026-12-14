import i18n from "@/i18n";
import { AREA_LABEL_KEYS } from "@/lib/first-run/areas";
import type { AgentProfile } from "./queries";

/**
 * The personal starter's copy, in the language the app is speaking.
 *
 * Older packages and installs stored the starter's name, subtitle and description in English
 * ("Personal Assistant", "Everyday life. Powered by OpenBot."). Those are ordinary editable
 * profile text, so a migration would overwrite somebody's edits; this localizes only the exact
 * strings the old packages wrote, on read, and leaves anything a person changed alone.
 *
 * It sits on the agent queries' `select`, so the home card, the sidebar, the roster and the
 * starter's first message all read the same localized profile.
 */

const STARTER_ID = "personal-assistant";

const OLD_NAME = "Personal Assistant";
const OLD_ROLE =
  "Help with email, your calendar, research, planning and everyday errands.";

/** "Everyday life", "Everyday Life.", or the harness form "Everyday life. Powered by X." */
const EVERYDAY = /^Everyday [Ll]ife\.?(?: Powered by (.+)\.)?$/;
/** The current package's Portuguese subtitle: "Roda no próprio Turno". */
const RODA = /^Roda no próprio (.+)$/;
/**
 * The demo package's Portuguese subtitle, "Trabalho do dia a dia" (#376, D15). The English screen
 * showed it as it was written, because the starter's title is a stored string, not a catalogue key.
 */
const DAILY_WORK = "Trabalho do dia a dia";

function starterTitle(title: string): string {
  const everyday = EVERYDAY.exec(title);
  if (everyday) {
    const powered = everyday[1];
    return powered
      ? i18n.t("Everyday life. Powered by {{name}}.", { name: powered })
      : i18n.t("Everyday life");
  }
  /*
   * BOTH DIRECTIONS (#545). The demo package writes "Trabalho do dia a dia"; the English screen
   * showed it as "Everyday work", and an install made while the app spoke English kept that
   * English title after the person switched to Portuguese. The catalogue key has both readings, so
   * the stored word follows the screen and nothing is renamed in the database.
   */
  if (title === DAILY_WORK || title === "Everyday work") {
    return i18n.t("Everyday work");
  }
  // The demo package also names its starter "Turno" with the same Portuguese subtitle; the row
  // that drew it in an English screen is the package's own Bot, so the same rule applies.
  if (
    title === "Assistant work" &&
    !i18n.language.toLowerCase().startsWith("pt")
  ) {
    return i18n.t("Everyday work");
  }
  const roda = RODA.exec(title);
  if (roda) {
    // The package's Portuguese title becomes the English "Powered by Turno"; in Portuguese it is
    // already the sentence the package opens with.
    return i18n.language.toLowerCase().startsWith("en")
      ? i18n.t("Powered by {{name}}", { name: roda[1] })
      : title;
  }
  return title;
}

/**
 * The label a first-run agent was given as its title, in either catalogue.
 *
 * The wizard sends `title: area.label` when the Bot is made (`agent-step.tsx`), so an agent created
 * while the app spoke English keeps "Research and reading" after the person switches to Portuguese.
 * The title is editable text, so this localizes the four exact labels on read and leaves anything
 * the person typed alone — the same rule the starter's copy follows.
 */
function areaTitle(title: string): string | null {
  for (const key of AREA_LABEL_KEYS) {
    if (title === key || title === i18n.getFixedT("pt-BR")(key)) {
      return i18n.t(key);
    }
  }
  return null;
}

export function localizeAgent(agent: AgentProfile): AgentProfile {
  /*
   * THE PACKAGE'S OWN BOT IS LOCALIZED TOO (#376, D15). The demo package's starter is not
   * `personal-assistant`; it is the package's `assistente`, with the same Portuguese subtitle. Its
   * row in an English sidebar read "Trabalho do dia a dia".
   */
  const fromPackage =
    agent.title === DAILY_WORK || agent.title === "Everyday work";
  const area = areaTitle(agent.title);
  if (agent.id !== STARTER_ID && agent.guide !== true && !fromPackage && !area)
    return agent;
  const name = agent.name === OLD_NAME ? i18n.t(OLD_NAME) : agent.name;
  const title = area ?? starterTitle(agent.title);
  const roleDescription =
    agent.roleDescription === OLD_ROLE
      ? i18n.t(OLD_ROLE)
      : agent.roleDescription;
  if (
    name === agent.name &&
    title === agent.title &&
    roleDescription === agent.roleDescription
  ) {
    return agent;
  }
  return { ...agent, name, title, roleDescription };
}

/** The channel the old package named after the starter; its label follows the same rule. */
export function localizeChannel<T extends { name: string; agentIds: string[] }>(
  channel: T,
): T {
  if (channel.name !== OLD_NAME || !channel.agentIds.includes(STARTER_ID)) {
    return channel;
  }
  return { ...channel, name: i18n.t(OLD_NAME) };
}
