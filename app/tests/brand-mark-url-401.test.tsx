import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";

/*
 * #401: a mark now arrives as the URL of a file, not as its drawing, so BrandMark decides how to draw
 * it from the traits table. Same answers as when it read the drawing.
 */
mock.module("@/lib/marks", () => ({
  markFor: (id: string | null | undefined) =>
    id ? `/assets/${id}-abc123.svg` : null,
}));
const { BrandMark } = await import("@/components/marks/brand-mark");

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

test("a one-colour mark served as a file is still drawn as a mask in the text colour", () => {
  const { container } = render(<BrandMark id="openai" name="OpenAI" />);
  const mark = container.querySelector('[data-mark="OpenAI"]');
  expect(mark?.tagName).toBe("SPAN");
  expect(mark?.getAttribute("style")).toContain("/assets/openai-abc123.svg");
});

test("a coloured wordmark served as a file keeps its tile on the dark page", () => {
  const { container } = render(<BrandMark id="stripe" name="Stripe" />);
  const mark = container.querySelector('[data-mark="Stripe"]');
  expect(mark?.tagName).toBe("IMG");
  expect(mark?.getAttribute("src")).toBe("/assets/stripe-abc123.svg");
  expect(mark?.className).toContain("dark:bg-white");
});

test("a disc that fills its square takes no tile, served as a file too", () => {
  const { container } = render(<BrandMark id="whatsapp" name="WhatsApp" />);
  expect(container.querySelector("img")?.className).not.toContain(
    "dark:bg-white",
  );
});

test("an alias id reads its target's traits", () => {
  // `github-mcp` is the github file; github is a near-black mark with its own dark file elsewhere,
  // so what is checked here is only that the alias reaches the table without throwing.
  const { container } = render(<BrandMark id="github-mcp" name="GitHub" />);
  expect(container.querySelector('[data-mark="GitHub"]')).not.toBeNull();
});
