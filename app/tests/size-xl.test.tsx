import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { ExternalLink, Primary, Secondary } from "@/components/first-run/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

/*
 * One large size (#186, piece 4). The first-run steps used a 60px field and 58/52px buttons with a
 * 14px corner of their own, and the sign-in screens built a 40px button with `h-10` on top of
 * `size="lg"`, so three screens that ask one thing each had three sizes and none of them was the
 * app's. Design System v1.1: `xl` is 44px with the app's 8px corner; `lg` is 36.
 */
const classOf = (el: Element | null) =>
  (el?.getAttribute("class") ?? "") as string;

test("`xl` is 44px and keeps the app's corner", () => {
  const { getByRole } = render(<Button size="xl">Go</Button>);
  const cls = classOf(getByRole("button"));
  expect(cls).toContain("h-11");
  expect(cls).toContain("rounded-md");
  expect(cls).not.toContain("rounded-[14px]");
});

test("`lg` is 36", () => {
  const { getByRole } = render(<Button size="lg">Go</Button>);
  expect(classOf(getByRole("button"))).toContain("h-9");
});

test("the first-run buttons are the `xl` button, with no height or corner of their own", () => {
  const { getByText } = render(
    <>
      <Primary>Next</Primary>
      <Secondary>Back</Secondary>
      <ExternalLink href="https://example.test">Open</ExternalLink>
      <ExternalLink href="https://example.test" tone="secondary">
        Docs
      </ExternalLink>
    </>,
  );
  for (const label of ["Next", "Back", "Open", "Docs"]) {
    const cls = classOf(getByText(label).closest("button, a"));
    expect(cls).toContain("h-11");
    expect(cls).not.toMatch(/h-\[|rounded-\[14px\]|lg:h-1[24]/);
  }
});

test("the `xl` field is 44px, the default field is still 36px, and a number is still the DOM size", () => {
  const { getByLabelText } = render(
    <>
      <Input aria-label="Big" size="xl" />
      <Input aria-label="Small" />
      <Input aria-label="Wide" size={20} />
    </>,
  );
  const big = classOf(getByLabelText("Big"));
  expect(big).toContain("h-11");
  expect(big).toContain("rounded-lg");
  expect(classOf(getByLabelText("Small"))).toContain("h-9");
  expect(getByLabelText("Big").getAttribute("size")).toBeNull();
  expect(getByLabelText("Wide").getAttribute("size")).toBe("20");
});

const read = (path: string) =>
  readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("the first-run steps and the sign-in family do not draw their own sizes", () => {
  for (const file of [
    "components/first-run/welcome-step.tsx",
    "components/first-run/agent-step.tsx",
    "components/first-run/parts.tsx",
    "components/auth/password-sign-in.tsx",
    "routes/sign.tsx",
    "routes/forgot-password.tsx",
    "routes/reset-password.tsx",
    "routes/accept-invitation.tsx",
  ]) {
    const source = read(file);
    expect(source, file).not.toMatch(/rounded-\[14px\]|h-\[(52|56|58|60)px\]/);
    expect(source, file).not.toMatch(/size="lg"|\bh-10\b/);
  }
});
