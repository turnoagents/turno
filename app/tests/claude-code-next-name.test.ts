import { expect, test } from "bun:test";
import { nextClaudeName } from "@/components/accounts/claude-code-accounts";

// Choosing the Claude Plan makes the account itself (CEO, 14/11): it needs a free default name.
test("the first Claude account is called Claude, the next ones Claude 2, Claude 3", () => {
  expect(nextClaudeName([])).toBe("Claude");
  expect(nextClaudeName(["Claude"])).toBe("Claude 2");
  expect(nextClaudeName(["claude", "Claude 2", "Trabalho"])).toBe("Claude 3");
  expect(nextClaudeName(["Trabalho"])).toBe("Claude");
});
