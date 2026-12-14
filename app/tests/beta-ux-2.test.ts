import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import i18n from "@/i18n";
import * as segments from "@/lib/connections/segments";
import * as form from "@/lib/routines/form";
import * as theme from "@/lib/theme";

/**
 * The BETA-UX-2 findings (issue #70): the medium ones from the first-run walkthrough that are not
 * about a single screen's text. Each test names the finding it holds, so a regression says which
 * one came back.
 *
 * Every one of these fails on the tree before the change: the personal Connections list began at
 * "Development and hosting", the theme had only light and dark with light as the unset default, a
 * routine nobody named was headed by its schedule, and the form's time came from the browser's
 * clock, which is 12-hour on a Mac set to the United States inside a Portuguese screen.
 */

const ptBR = JSON.parse(
  readFileSync(join(import.meta.dir, "../src/i18n/locales/pt-BR.json"), "utf8"),
) as Record<string, string>;

/** A source file of the app, read as text: these findings live in sentences and class names. */
const read = (path: string) =>
  readFileSync(join(import.meta.dir, "../src", path), "utf8");

beforeAll(async () => {
  i18n.addResourceBundle("pt-BR", "translation", ptBR, true, true);
});
afterAll(async () => {
  await i18n.changeLanguage("en");
});

describe("#8 Connections, personal order", () => {
  test("mail, calendar and documents come before development", () => {
    const apps = [
      { key: "hostinger", category: "Development and hosting" },
      { key: "vercel", category: "Development and hosting" },
      { key: "cloudflare", category: "Development and hosting" },
      { key: "gmail", category: "Email, calendar and meetings" },
      { key: "drive", category: "Documents and knowledge" },
    ];
    const order = segments
      .groupBySegment(
        apps,
        segments.PERSONAL_FIRST_SEGMENTS as readonly string[],
      )
      .map((segment) => segment.key);
    expect(order.slice(0, 2)).toEqual([
      "Email, calendar and meetings",
      "Documents and knowledge",
    ]);
    // The biggest shelf is no longer first; it keeps its place among the rest.
    expect(order.at(-1)).toBe("Development and hosting");
  });

  test("without the personal list the busiest shelf is first, as before", () => {
    const apps = [
      { key: "hostinger", category: "Development and hosting" },
      { key: "vercel", category: "Development and hosting" },
      { key: "gmail", category: "Email, calendar and meetings" },
    ];
    expect(segments.groupBySegment(apps)[0]?.key).toBe(
      "Development and hosting",
    );
  });

  test("the personal edition is the one that asks for that order", () => {
    const source = read("routes/_authed/_app/connections.index.tsx");
    expect(source).toContain("personal ? PERSONAL_FIRST_SEGMENTS : []");
  });
});

describe("#12 Theme follows the system by default", () => {
  test("nothing stored, or an unknown value, means 'system'", () => {
    expect(theme.parseThemePreference(null)).toBe("system");
    expect(theme.parseThemePreference("system")).toBe("system");
    expect(theme.parseThemePreference("nonsense")).toBe("system");
  });

  test("a stored light or dark stays the person's choice", () => {
    expect(theme.parseThemePreference("light")).toBe("light");
    expect(theme.parseThemePreference("dark")).toBe("dark");
  });

  test("system resolves to whatever the computer asks for, and only then", () => {
    expect(theme.resolveDark("system", true)).toBe(true);
    expect(theme.resolveDark("system", false)).toBe(false);
    expect(theme.resolveDark("dark", false)).toBe(true);
    expect(theme.resolveDark("light", true)).toBe(false);
  });

  test("the choice is stored and painted, system included", () => {
    const stored: Array<[string, string]> = [];
    const darks: boolean[] = [];
    theme.applyTheme("system", true, {
      setStoredValue: (key, value) => stored.push([key, value]),
      toggleRootClass: (_name, force) => darks.push(force),
      setRootColorScheme: () => {},
    });
    expect(stored).toEqual([[theme.THEME_STORAGE_KEY, "system"]]);
    expect(darks).toEqual([true]);
  });

  test("the first paint reads the stored choice before React runs", () => {
    const html = readFileSync(join(import.meta.dir, "../index.html"), "utf8");
    expect(html).toContain("prefers-color-scheme: dark");
    expect(html).toContain('stored !== "light"');
  });
});

describe("#14 A routine nobody named is headed by what it does", () => {
  test("the first sentence, cut at a word and capitalised", () => {
    expect(
      form.suggestedRoutineName(
        "resuma meus e-mails de ontem e me mande as três coisas mais importantes",
      ),
    ).toBe("Resuma meus e-mails de ontem e me mande…");
  });

  test("a short request keeps every word", () => {
    expect(form.suggestedRoutineName("Conferir o caixa.")).toBe(
      "Conferir o caixa",
    );
  });

  test("nothing to say is an empty name, not a crash", () => {
    expect(form.suggestedRoutineName("   ")).toBe("");
  });
});

describe("#16 New routine, plain words and a 24-hour clock", () => {
  test("the time picker is 24 hours in every locale", () => {
    expect(form.HOURS).toHaveLength(24);
    expect(form.HOURS[0]).toBe("00");
    expect(form.HOURS[9]).toBe("09");
    expect(form.HOURS[23]).toBe("23");
    expect(form.MINUTES).toContain("15");
    expect(form.MINUTES).not.toContain("07");
  });

  test("the two lists join into the value the form and the server hold", () => {
    expect(form.timeOfHourAndMinute("09", "30")).toBe("09:30");
    expect(form.timeOfHourAndMinute("18", "00")).toBe("18:00");
  });

  test("the page draws the lists, not the browser's time field", () => {
    const source = readFileSync(
      join(
        import.meta.dir,
        "../src/components/routines/routine-form-fields.tsx",
      ),
      "utf8",
    );
    expect(source).not.toContain('type="time"');
    expect(source).toContain("TIME_SLOTS");
  });

  test("the help sentences are simple and translated", () => {
    const source = readFileSync(
      join(
        import.meta.dir,
        "../src/components/routines/routine-form-fields.tsx",
      ),
      "utf8",
    );
    expect(source).not.toContain("one run of the work");
    // Nothing Portuguese left hard-coded in a source file: every sentence goes through t().
    expect(source).not.toContain("no seu horário");
    for (const key of [
      "Say what the agent should do. The time it runs is set below.",
      "In your time zone ({{timeZone}}). Your agent can create custom routines too: just ask it.",
      "Choose an agent first: it posts in a conversation of its own.",
      "A conversation starts for this routine, named after it.",
      "Hour",
      "Minute",
    ]) {
      expect(ptBR[key]).toBeTruthy();
    }
  });
});

describe("#9 Settings in a few groups", () => {
  test("three groups, and the gallery only for a developer", () => {
    const source = read("components/settings/settings-sidebar.tsx");
    expect(source).toContain('label: "You"');
    expect(source).toContain('label: "AI and agents"');
    expect(source).toContain('label: "Computer and keys"');
    // The gallery stays behind the developer flag; it is not offered to everybody.
    expect(source).toContain("devOnly: true");
    expect(source).toContain("!option.devOnly || development");
    // A group with nothing in it draws no empty heading.
    expect(source).toContain("group.items.length > 0");
  });
});

describe("#10 One truth about the AI in the personal edition", () => {
  test("the company's AI is not said to somebody who has none", () => {
    const source = read("components/accounts/accounts-panel.tsx");
    // The company sentence is inside the branch for a company; Solo has its own words.
    expect(source).toContain(
      "Your agents already answer with the AI set up on this computer.",
    );
    expect(source).toContain('row.id === "model"');
    // Both screens read the same checklist row, so they cannot disagree.
    expect(source).toContain("setupChecklistQueryOptions");
  });
});

describe("#11 agent names in the sidebar", () => {
  test("a long name wraps to two lines and says itself in full on hover", () => {
    const source = read("components/app-sidebar/channel-item-content.tsx");
    expect(source).toContain("line-clamp-2");
    expect(source).toContain("break-words");
    expect(source).toContain("title={name}");
  });
});

describe("#13 The routines warning carries the action", () => {
  test("a Restart button in the desktop app, and the sentence only where there is none", () => {
    const source = read("components/routines/routines-list.tsx");
    expect(source).toContain("canRestart");
    expect(source).toContain("RestartDialog");
    // "Close and open it again" stays only for a browser, which has no Restart to offer.
    expect(source).toContain("Close and open Turno again.");
  });
});

describe("#14 and #15 The routines list", () => {
  test("the card is headed by a name, and the agent's own face is beside it", () => {
    const source = read("components/routines/routine-row.tsx");
    expect(source).toContain("suggestedRoutineName(routine.instruction)");
    // The card draws the agent's own face (AgentFace since #376), not an abstract avatar.
    expect(source).toContain("<AgentFace");
    expect(source).toContain("seed={bot.avatarSeed}");
    // The conversation chip stops growing instead of cutting mid-word.
    expect(source).toContain("max-w-56");
  });

  test("one New routine on a screen that has one in its header", () => {
    const source = read("components/routines/routines-list.tsx");
    expect(source).not.toContain("NewRoutineButton agentId={agentId}");
    expect(source).toContain(
      "Use New routine, at the top, to set a task and a time.",
    );
  });
});
