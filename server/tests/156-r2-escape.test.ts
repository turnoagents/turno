import { describe, expect, it } from "bun:test";
import {
  escapeSkillPromptText,
  skillHintGuidance,
} from "../src/plugins/skill-bm25";
import { skillIndexGuidance } from "../src/plugins/skill-index";

describe("Sentinel r2 escape probe on #156", () => {
  it("does not double-escape an entity already written in the skill text", () => {
    expect(escapeSkillPromptText("&amp;")).toBe("&amp;");
    expect(escapeSkillPromptText("R&amp;D report")).toBe("R&amp;D report");
    expect(escapeSkillPromptText("R&D <report>")).toBe("R&D &lt;report&gt;");
  });

  it("does not produce &amp;amp; in a hint or in the skills index", () => {
    const skill = {
      slug: "r-and-d",
      title: "R&amp;D report",
      summary: "R&amp;D weekly report",
      instructions: "",
      triggers: ["report"],
    };
    const hints = skillHintGuidance([skill], "report", { agentId: "r2-amp" });
    expect(hints ?? "").not.toContain("&amp;amp;");
    const index = skillIndexGuidance([skill]) ?? "";
    expect(index).not.toContain("&amp;amp;");
  });
});
