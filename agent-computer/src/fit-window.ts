import type { BrowserContext, Page } from "playwright";

/**
 * Make a hosted browser's window hold exactly the page the live screen shows, as each tab opens.
 *
 * Settles once the tabs open now are fitted; each tab opened later is fitted as it opens.
 * https://chromedevtools.github.io/devtools-protocol/tot/Browser/#method-setContentsSize
 */
export async function fitWindowsToViewport(
  context: BrowserContext,
  viewport: { width: number; height: number },
  botId: string,
): Promise<void> {
  context.on("page", (page) => void fitWindowToViewport(page, viewport, botId));
  await Promise.all(
    context.pages().map((page) => fitWindowToViewport(page, viewport, botId)),
  );
}

/**
 * Make the window hold exactly this tab's page, now. Fitting is measured from the tab as it is laid
 * out at that moment, so fitting again corrects a window fitted for a tab laid out differently.
 *
 * Ported from CopilotKit/OpenBot, #1543 (MIT).
 */
export async function fitWindowToViewport(
  page: Page,
  viewport: { width: number; height: number },
  botId: string,
): Promise<void> {
  try {
    const session = await page.context().newCDPSession(page);
    try {
      const { windowId } = await session.send("Browser.getWindowForTarget");
      await session.send("Browser.setContentsSize", { windowId, ...viewport });
    } finally {
      await session.detach().catch(() => undefined);
    }
  } catch (error) {
    // A tab that closed while it was being fitted needs nothing; anything else is said, because
    // the live screen then shows less than the whole page.
    if (page.isClosed()) return;
    console.info(
      JSON.stringify({
        type: "computer-window-not-fitted",
        botId,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}
