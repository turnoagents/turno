import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { render } from "@testing-library/react";
import { markdownComponents } from "@/lib/markdown";

/**
 * A relative path a Bot wrote never becomes a link inside the app.
 *
 * A model writes `[relatório](relatorio.pdf)` because that is how a link to a file looks in a chat,
 * but nothing was attached: the relative href resolves against this deployment's own address and
 * lands on a page that does not exist, taking the person out of the conversation. The name stays
 * readable, a quiet "(not attached)" says why it is not pressable, and nothing navigates.
 *
 * The same reader also refuses the schemes a model-written link must never hand the browser.
 */

const Link = markdownComponents.a as (props: {
  href?: string;
  children?: React.ReactNode;
}) => React.ReactElement;

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

function draw(href: string) {
  return render(<Link href={href}>relatório</Link>);
}

test("a relative path is drawn as a name with a quiet note, never as a link", () => {
  for (const href of [
    "relatorio.pdf",
    "./relatorio.pdf",
    "../fora/relatorio.pdf",
    "/relatorio.pdf",
    "pasta/relatorio.pdf",
  ]) {
    const { container, unmount } = draw(href);
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toContain("relatório");
    expect(container.textContent).toContain("(not attached)");
    unmount();
  }
});

test("a scheme a model must not hand the browser is refused the same way", () => {
  for (const href of [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "vbscript:msgbox(1)",
  ]) {
    const { container, unmount } = draw(href);
    expect(container.querySelector("a")).toBeNull();
    unmount();
  }
});

test("an ordinary web link still opens in a new tab, with no referrer", () => {
  for (const href of [
    "https://example.com/relatorio.pdf",
    "http://example.com/relatorio.pdf",
    "mailto:alguem@example.com",
  ]) {
    const { container, unmount } = draw(href);
    const anchor = container.querySelector("a");
    expect(anchor?.getAttribute("href")).toBe(href);
    expect(anchor?.getAttribute("target")).toBe("_blank");
    expect(anchor?.getAttribute("rel")).toContain("noreferrer");
    expect(container.textContent).not.toContain("(not attached)");
    unmount();
  }
});

test("an empty href is not a link either", () => {
  const { container } = draw("");
  expect(container.querySelector("a")).toBeNull();
});
