import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/*
 * #399: switching the model or the effort is already visible in the picker, so no success toast
 * says it again ("This agent now runs on your Claude plan."). Errors keep theirs.
 */
const FILES = [
  "../src/components/channels/channel-chat.tsx",
  "../src/lib/models/run-model.ts",
  "../src/components/agents/agent-profile.tsx",
  "../src/components/channels/composer/model-picker.tsx",
  "../src/components/channels/conversation-model-menu.tsx",
];

test("no success toast is raised when the model or effort is switched", () => {
  for (const file of FILES) {
    const code = readFileSync(new URL(file, import.meta.url), "utf8");
    expect({ file, success: /type:\s*["']success["']/.test(code) }).toEqual({
      file,
      success: false,
    });
  }
});

test("the Claude plan switch keeps its error toast and loses the success one", () => {
  const code = readFileSync(
    new URL("../src/components/channels/channel-chat.tsx", import.meta.url),
    "utf8",
  );
  expect(code).not.toContain("This agent now runs on your Claude plan.");
  expect(code).toContain("Couldn't switch this agent to your Claude plan.");
});
