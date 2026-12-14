import { expect, test } from "bun:test";
import type { SkillRecord } from "../src/plugins/plugin-store/model";
import { skillReadTools } from "../src/plugins/skill-read-tools";

test("skill reads use the signed person's visibility and refuse missing skills", async () => {
  const calls: unknown[] = [];
  const record: SkillRecord = {
    id: "one",
    slug: "one",
    title: "One",
    summary: "Summary",
    instructions: "Do it",
    readable: true,
    origin: "yours",
    installedBy: null,
    ownerUserId: "person",
    grantedTo: [],
    tools: [],
  };
  const store = {
    async listSkills(actor: unknown) {
      calls.push(actor);
      return [record];
    },
  };
  const tools = skillReadTools({ store, actorId: "person" });
  expect(JSON.parse(await tools[0]!.execute({}))[0].slug).toBe("one");
  expect(
    JSON.parse(await tools[1]!.execute({ slug: "one" })).instructions,
  ).toBe("Do it");
  expect(await tools[1]!.execute({ slug: "missing" })).toStartWith("Refused.");
  expect(calls).toEqual(Array(3).fill({ id: "person", isAdmin: false }));
});
