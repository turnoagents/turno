import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import { MAX_MATH_FORMULA_CHARS } from "@openbot/shared/interactive-chat";
import { A2UIMath } from "@/lib/copilot/a2ui-math";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

test("the standard A2UI `value` prop draws KaTeX", async () => {
  const { container } = render(<A2UIMath value="x^2 + 1" />);
  await waitFor(() => expect(container.querySelector(".katex")).toBeTruthy(), {
    timeout: 5_000,
  });
});

test("an oversized `value` shows the raw text and the translated warning, never KaTeX", async () => {
  const { container, getByRole } = render(
    <A2UIMath value={`x${"+1".repeat(MAX_MATH_FORMULA_CHARS)}`} />,
  );
  expect(getByRole("status")).toBeTruthy();
  expect(container.querySelector(".katex")).toBeNull();
  expect(container.textContent).toContain("x");
});
