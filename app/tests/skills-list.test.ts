import { expect, test } from "bun:test";
import type { PluginSkill } from "@/lib/plugins/queries";
import {
  arrangeSkills,
  type ListedSkill,
  skillGroup,
  skillMarkId,
} from "@/lib/skills/list";

const base = {
  id: "",
  instructions: "",
  installedBy: null,
  grantedTo: [] as string[],
  tools: [] as string[],
};
function skill(
  slug: string,
  title: string,
  extra: Partial<ListedSkill> = {},
): ListedSkill {
  return {
    ...base,
    id: slug,
    slug,
    title,
    summary: `About ${title}`,
    ownerUserId: null,
    origin: "catalogue",
    category: null,
    ...extra,
  } as ListedSkill;
}
const SKILLS = [
  skill("zeta", "Zeta", { category: "Dados" }),
  skill("alfa", "Alfa", { category: "Dados", grantedTo: ["b"] }),
  skill("beta", "Beta", { category: "Web" }),
  skill("mine", "Minha", {
    ownerUserId: "me",
    origin: "yours",
    updatedAt: "2026-11-10T10:00:00Z",
  }),
  skill("mine2", "Outra minha", {
    ownerUserId: "me",
    origin: "yours",
    updatedAt: "2026-11-12T10:00:00Z",
  }),
  skill("corp", "Da empresa", { origin: "company" }),
];
const installed = (s: PluginSkill) => s.grantedTo.length > 0;
const arrange = (q: Partial<Parameters<typeof arrangeSkills>[1]> = {}) =>
  arrangeSkills(SKILLS, { tab: "mine", meId: "me", installed, ...q });
const titles = (r: ReturnType<typeof arrange>) =>
  r.map((g) => [g.group, g.skills.map((s) => s.slug)]);

test("each skill is in the group of where it comes from", () => {
  expect(skillGroup(SKILLS[3] as PluginSkill, "me")).toBe("created");
  expect(skillGroup(SKILLS[5] as PluginSkill, "me")).toBe("company");
  expect(skillGroup(SKILLS[0] as PluginSkill, "me")).toBe("catalogue");
});

test("another person's private skill is its own group, and Mine only", () => {
  /*
   * THE ROW AN ADMINISTRATOR SEES AND THE BODY THEY DO NOT (`SCRUM`, CEO 14/11). It is listed so
   * which Bots carry it can be governed, and it is not the catalogue's: nobody at Turno wrote it.
   * Without the `elsewhere` group it fell into "From Turno and partners", and with no Bot carrying
   * it out of "Mine" as well. Reverting `skillGroup` makes both lines below fail.
   */
  const bobs = skill("resumo", "Resumo do cliente", {
    ownerUserId: "bruno",
    origin: "yours",
    readable: false,
  });
  expect(skillGroup(bobs, "me")).toBe("elsewhere");
  expect(
    titles(arrangeSkills([bobs], { tab: "mine", meId: "me", installed })),
  ).toEqual([["elsewhere", ["resumo"]]]);
  expect(
    titles(arrangeSkills([bobs], { tab: "discover", meId: "me", installed })),
  ).toEqual([]);
});

test("Mine holds written, company and carried skills; Discover holds the rest of the catalogue", () => {
  expect(titles(arrange())).toEqual([
    ["created", ["mine", "mine2"]],
    ["company", ["corp"]],
    ["catalogue", ["alfa"]],
  ]);
  expect(titles(arrange({ tab: "discover" }))).toEqual([
    ["catalogue", ["beta", "zeta"]],
  ]);
});

test("search matches title, summary and slug, and ignores case", () => {
  expect(titles(arrange({ tab: "discover", search: "ZET" }))).toEqual([
    ["catalogue", ["zeta"]],
  ]);
  expect(titles(arrange({ tab: "discover", search: "about beta" }))).toEqual([
    ["catalogue", ["beta"]],
  ]);
  expect(arrange({ search: "nada disso" })).toEqual([]);
});

test("the category and origin filters narrow the list", () => {
  expect(titles(arrange({ tab: "discover", tag: "Web" }))).toEqual([
    ["catalogue", ["beta"]],
  ]);
  expect(titles(arrange({ origin: "created" }))).toEqual([
    ["created", ["mine", "mine2"]],
  ]);
  expect(arrange({ origin: "company", tag: "Web" })).toEqual([]);
});

test("sorting by name is A to Z; by recent puts the newest first and undated last", () => {
  expect(arrange({ sort: "name" })[0]?.skills.map((s) => s.slug)).toEqual([
    "mine",
    "mine2",
  ]);
  expect(arrange({ sort: "recent" })[0]?.skills.map((s) => s.slug)).toEqual([
    "mine2",
    "mine",
  ]);
  const undated = arrangeSkills(
    [skill("a", "A"), skill("b", "B", { updatedAt: "2026-01-01T00:00:00Z" })],
    { tab: "discover", meId: "me", installed, sort: "recent" },
  );
  expect(undated[0]?.skills.map((s) => s.slug)).toEqual(["b", "a"]);
});

test("a skill linked to a service resolves the official mark; one without a provider gets none", () => {
  expect(skillMarkId(skill("notion-meeting-notes", "Notas de reunião"))).toBe(
    "notion",
  );
  expect(skillMarkId(skill("resumo", "Notion: resumo"))).toBe("notion");
  expect(
    skillMarkId(skill("x", "Qualquer", { tools: ["composio-slack/send"] })),
  ).toBe("slack");
  expect(skillMarkId(skill("close-the-books", "Close the books"))).toBeNull();
  expect(skillMarkId(skill("triagem-de-email", "Triagem de email"))).toBeNull();
});
