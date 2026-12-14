import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { toVisibleChatItems } from "@/components/channels/chat-messages";
import { SourcesRow } from "@/components/channels/reasoning-row";
import {
  SourceCards,
  SourceFavicon,
} from "@/components/channels/research-results";
import i18n from "@/i18n";
import { siteMarkId } from "@/lib/sources/site-marks";

/*
 * #457, on the screen: which mark a source asks for, and which sites get none.
 *
 * NO MODULE IS REPLACED HERE, and that is deliberate. `mock.module` replaces a module for the whole
 * process and `mock.restore()` does not put the real one back, so a file that stubbed `@/lib/marks`
 * broke every later test that draws a mark, and one that stubbed `BrandMark` broke
 * `brand-mark-url-401`. Both were tried and both cost the suite. Instead:
 *
 *   - the DOMAIN → MARK ID decision is asserted directly on `siteMarkId`, the unit #457 added and the
 *     one thing every row depends on;
 *   - what the components draw is asserted on structure that holds whatever `markFor` answers in this
 *     process: the world when there is no mark, no `<img>` pointing at a network address, and the
 *     same number of marks as sites the row decided to show.
 *
 * The privacy rule (#381 N5) is asserted in every block: no element may ask the network for a
 * picture.
 */
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const source = (site: string, title = `Page on ${site}`, n = 1) => ({
  url: `https://${site}/page-${n}`,
  site,
  title,
});

/** Any element that would ask the network for a picture: none may be in the tree. */
function externalImages(root: ParentNode): string[] {
  return [...root.querySelectorAll("img")]
    .map((img) => img.getAttribute("src") ?? "")
    .filter((src) => /^(https?:)?\/\//.test(src));
}

/**
 * The sites whose logo the row decided to draw. Read from the slot itself, not from the mark: what a
 * row asks for is the decision #457 made, and whether `markFor` resolves in this process is another
 * question (`brand-mark-*.test.tsx`).
 */
function stackSites(root: ParentNode): string[] {
  return [
    ...root.querySelectorAll("[data-testid=sources-logos] [data-logo]"),
  ].map((slot) => slot.getAttribute("data-logo") ?? "");
}

/** Whether an element is the world the row draws when it has no site's mark. */
function isWorld(element: Element | null): boolean {
  return element?.tagName.toLowerCase() === "svg";
}

describe("the site → mark decision", () => {
  test("each site in the CEO's reference has its own mark", () => {
    expect(siteMarkId("web.dev")).toBe("google");
    expect(siteMarkId("developer.mozilla.org")).toBe("mdnwebdocs");
    expect(siteMarkId("1password.com")).toBe("1password");
    expect(siteMarkId("developer.apple.com")).toBe("apple");
    expect(siteMarkId("auth0.com")).toBe("auth0");
    expect(siteMarkId("docs.github.com")).toBe("github");
    expect(siteMarkId("help.okta.com")).toBe("okta");
    expect(siteMarkId("en.wikipedia.org")).toBe("wikipedia");
  });

  test("a subdomain asks for the mark of the site it belongs to", () => {
    for (const [site, id] of [
      ["docs.github.com", "github"],
      ["help.okta.com", "okta"],
      ["developer.apple.com", "apple"],
      ["en.wikipedia.org", "wikipedia"],
      ["www.google.com", "google-color"],
      ["developer.mozilla.org", "mdnwebdocs"],
      ["web.dev", "google"],
      ["1password.com", "1password"],
      ["auth0.com", "auth0"],
    ] as const)
      expect(siteMarkId(site), site).toBe(id);
  });

  test("a site nobody vendored has no mark", () => {
    for (const site of [
      "example.com",
      "some-blog.dev",
      "localhost",
      "127.0.0.1",
      "[::1]",
      "intranet",
      "notgoogle.com",
    ])
      expect(siteMarkId(site), site).toBeNull();
  });
});

describe("the mark beside a source", () => {
  test("a site with no mark keeps the world, and asks nothing", () => {
    const view = render(<SourceFavicon site="example.com" />);
    expect(isWorld(view.container.firstElementChild)).toBe(true);
    expect(view.container.querySelector("img")).toBeNull();
    expect(externalImages(view.container)).toEqual([]);
  });

  test("a local address keeps the world and asks nothing", () => {
    for (const site of ["localhost", "127.0.0.1", "[::1]", "intranet"]) {
      const view = render(<SourceFavicon site={site} />);
      expect(isWorld(view.container.firstElementChild), site).toBe(true);
      expect(externalImages(view.container), site).toEqual([]);
      cleanup();
    }
  });

  test("the mark is decorative: the site's name is the text", () => {
    const view = render(<SourceFavicon site="example.com" />);
    expect(view.container.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(view.container.textContent).toBe("");
  });
});

describe("the sources row", () => {
  test("one source says '1 source' and asks nothing from the network", () => {
    const view = render(
      <SourcesRow sources={[source("google.com", "Google")]} />,
    );
    expect(view.getByText("1 source")).toBeTruthy();
    expect(externalImages(view.container)).toEqual([]);
    // One slot in the stack, whatever this process' marks answer.
    expect(stackSites(view.container)).toEqual(["google.com"]);
  });

  test("eight sources say '8 sources'", () => {
    const many = Array.from({ length: 8 }, (_, index) =>
      source(
        index % 2 ? "web.dev" : "docs.github.com",
        `Result ${index}`,
        index,
      ),
    );
    const view = render(<SourcesRow sources={many} />);
    expect(view.getByText("8 sources")).toBeTruthy();
  });

  /*
   * THE STACK IS OF SITES, NOT OF CITATIONS. Eight sources from two sites used to draw the same two
   * logos four times each, which reads as eight different places. The reference the CEO sent shows
   * one logo per site, four at most: six sites draw four marks.
   */
  test("the stack shows one logo per site, four at most", () => {
    const repeated = [
      source("web.dev", "A", 1),
      source("web.dev", "B", 2),
      source("docs.github.com", "C", 3),
      source("auth0.com", "D", 4),
      source("okta.com", "E", 5),
      source("wikipedia.org", "F", 6),
    ];
    const view = render(<SourcesRow sources={repeated} />);
    expect(stackSites(view.container)).toEqual([
      "web.dev",
      "docs.github.com",
      "auth0.com",
      "okta.com",
    ]);
  });

  test("two citations of one site are one logo", () => {
    const twice = [source("web.dev", "A", 1), source("web.dev", "B", 2)];
    const view = render(<SourcesRow sources={twice} />);
    expect(view.getByText("2 sources")).toBeTruthy();
    expect(stackSites(view.container)).toEqual(["web.dev"]);
  });

  test("opening it draws every source, including the ones not in the stack", () => {
    const five = [
      source("web.dev", "A", 1),
      source("docs.github.com", "B", 2),
      source("auth0.com", "C", 3),
      source("okta.com", "D", 4),
      source("example.com", "E", 5),
    ];
    const view = render(<SourcesRow sources={five} />);
    fireEvent.click(view.getByText("5 sources"));
    expect(
      view.container.querySelectorAll("[data-testid=source-card]"),
    ).toHaveLength(5);
  });
});

describe("the source card", () => {
  test("says the domain, the title and the number", () => {
    const view = render(
      <SourceCards sources={[source("docs.github.com", "About passkeys")]} />,
    );
    const card = view.container.querySelector("[data-testid=source-card]");
    expect(card?.textContent).toContain("docs.github.com");
    expect(card?.textContent).toContain("About passkeys");
    expect(card?.textContent).toContain("1");
    expect(externalImages(view.container)).toEqual([]);
  });

  test("a card for a site with no mark keeps the world and still says the domain", () => {
    const view = render(
      <SourceCards sources={[source("example.com", "Unknown")]} />,
    );
    const card = view.container.querySelector("[data-testid=source-card]");
    expect(card?.querySelector("img")).toBeNull();
    expect(card?.textContent).toContain("example.com");
  });

  test("a page with no title is still a card", () => {
    const view = render(
      <SourceCards
        sources={[{ url: "https://example.com/x", site: "example.com" }]}
      />,
    );
    expect(
      view.container.querySelector("[data-testid=source-card]"),
    ).not.toBeNull();
  });
});

describe("the transcript draws them the same way", () => {
  test("a research answer becomes a sources row of the sites it cites", () => {
    const messages = [
      {
        id: "result-1",
        role: "tool",
        toolCallId: "call-1",
        content: JSON.stringify({
          results: [
            {
              url: "https://docs.github.com/passkeys",
              title: "About passkeys",
            },
            { url: "https://example.com/x", title: "Elsewhere" },
          ],
        }),
      },
      { id: "answer-1", role: "assistant", content: "See [1] [2]." },
    ];
    const items = toVisibleChatItems(messages as never);
    const found = items.find((item) => item.kind === "sources");
    if (found?.kind !== "sources") throw new Error("no sources row");
    const view = render(<SourcesRow sources={found.sources} />);
    expect(view.getByText("2 sources")).toBeTruthy();
    // Two sites, two slots; the unknown one is the world.
    expect(stackSites(view.container)).toEqual([
      "docs.github.com",
      "example.com",
    ]);
    expect(externalImages(view.container)).toEqual([]);
  });
});
