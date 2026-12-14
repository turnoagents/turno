import { afterEach, describe, expect, test } from "bun:test";
import i18n from "@/i18n";
import { parsePlace } from "@/lib/place";

/**
 * The breadcrumb: the section a page sits in, then the page. A page that is the section
 * itself shows only its name, so the trail never repeats it ("Projects / Projects").
 */

const trail = (pathname: string, name?: string, search = {}) => {
  const place = parsePlace(pathname, search);
  const label =
    typeof place.label === "string" ? place.label : place.label(name);
  return [place.crumb, label, place.detail].filter(Boolean).join(" / ");
};

afterEach(() => i18n.changeLanguage("en"));

describe("in English", () => {
  test.each([
    ["/", undefined, "Agents / New chat"],
    ["/channel/new", undefined, "Agents / New chat"],
    ["/channel/new", "Ada", "Agents / Ada"],
    ["/channel/c1", undefined, "Agents / Conversation"],
    ["/channel/c1", "Ada", "Agents / Ada"],
    ["/bots", undefined, "Agents"],
    ["/bots/ada", "Ada", "Agents / Ada"],
    ["/bots/ada/routines", "Ada", "Agents / Ada / Routines"],
    ["/projects", undefined, "Projects"],
    ["/projects/p1", undefined, "Projects / Project"],
    ["/projects/p1", "Launch", "Projects / Launch"],
    ["/routines", undefined, "Routines"],
    ["/s/routines", undefined, "Routines"],
    ["/s/memories", undefined, "Memories"],
    ["/skills", undefined, "Skills"],
    ["/capabilities", undefined, "Skills"],
    ["/knowledge", undefined, "Knowledge"],
    ["/connections", undefined, "Connections"],
    ["/admin", undefined, "Settings"],
    ["/admin/people", undefined, "Settings"],
    ["/settings", undefined, "Settings"],
    ["/settings/browsers", undefined, "Settings"],
  ])("%s (%s) reads %s", (pathname, name, expected) => {
    expect(trail(pathname, name)).toBe(expected);
  });

  test("a trailing slash makes no difference", () => {
    expect(trail("/projects/")).toBe("Projects");
  });

  test("a project name with a space or accent comes back as written in the URL", () => {
    const place = parsePlace("/projects/a%20b", {});
    expect(place.projectFromUrl).toBe("a b");
  });
});

describe("in Portuguese", () => {
  test.each([
    ["/channel/new", "Ada", "Agentes / Ada"],
    ["/bots", undefined, "Agentes"],
    ["/bots/ada/routines", "Ada", "Agentes / Ada / Rotinas"],
    ["/projects", undefined, "Projetos"],
    ["/projects/p1", "Lançamento", "Projetos / Lançamento"],
    ["/routines", undefined, "Rotinas"],
    ["/s/memories", undefined, "Memórias"],
    ["/skills", undefined, "Habilidades"],
    ["/knowledge", undefined, "Conhecimento"],
    ["/connections", undefined, "Conexões"],
    ["/admin", undefined, "Configurações"],
    ["/settings", undefined, "Configurações"],
  ])("%s (%s) reads %s", async (pathname, name, expected) => {
    await i18n.changeLanguage("pt-BR");
    expect(trail(pathname, name)).toBe(expected);
  });
});
