import { describe, expect, it } from "bun:test";
import { fitWindowsToViewport, fitWindowToViewport } from "../src/fit-window";

// Moved from app/tests/upstream-polish-427-350.test.ts: the app does not carry playwright types.
describe("806a8317f (#1543) — fitWindowToViewport fits the active tab on live screen attach and tab switches", () => {
  it("fits a single tab via CDP Browser.getWindowForTarget and Browser.setContentsSize and detaches", async () => {
    const sent: { method: string; params?: unknown }[] = [];
    let detached = false;

    const fakePage = {
      isClosed: () => false,
      context: () => ({
        newCDPSession: async () => ({
          send: async (method: string, params?: unknown) => {
            sent.push({ method, params });
            if (method === "Browser.getWindowForTarget") {
              return { windowId: 7 };
            }
            return {};
          },
          detach: async () => {
            detached = true;
          },
        }),
      }),
    };

    await fitWindowToViewport(
      fakePage as unknown as Parameters<typeof fitWindowToViewport>[0],
      { width: 1280, height: 800 },
      "bot-1",
    );

    expect(sent).toEqual([
      { method: "Browser.getWindowForTarget", params: undefined },
      {
        method: "Browser.setContentsSize",
        params: { windowId: 7, width: 1280, height: 800 },
      },
    ]);
    expect(detached).toBe(true);

    // Also verify fitWindowsToViewport fits all open pages and registers the page listener.
    let onPageHandler: ((page: unknown) => void) | undefined;
    const fakeContext = {
      on: (event: string, cb: (page: unknown) => void) => {
        if (event === "page") onPageHandler = cb;
      },
      pages: () => [fakePage],
    };
    sent.length = 0;
    await fitWindowsToViewport(
      fakeContext as unknown as Parameters<typeof fitWindowsToViewport>[0],
      { width: 1280, height: 800 },
      "bot-1",
    );
    expect(sent).toHaveLength(2);
    expect(typeof onPageHandler).toBe("function");
  });
});
