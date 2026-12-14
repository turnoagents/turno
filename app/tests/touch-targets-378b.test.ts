import { afterAll, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

/*
 * #378b, D12 from the night E2E: targets smaller than 24px at 390. The two that the report measured on
 * every Settings and Admin screen were the breadcrumb (22px tall) and the documentation link (20px),
 * and the tab strip's close button was 20x20.
 *
 * A CSS class is not a measurement, so this test reads what the components actually render and pins
 * the contract: a phone-sized minimum (`min-h-11`, 44px) on the breadcrumb's levels and on the
 * documentation link, and 24px on the close button, each removed again at `md` where a pointer can
 * hit it. The real measurement is in `medir-alvos-378b.mjs` (0 targets under 24px at 390).
 */

beforeEach(() => {
  if (!GlobalRegistrator.isRegistered)
    GlobalRegistrator.register({ url: "http://localhost/" });
});
afterAll(async () => {
  const { settleReactWork } = await import("./settle-react-work");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const read = (path: string) =>
  readFileSync(join(import.meta.dir, "..", path), "utf8");

test("the breadcrumb's link and its current level carry a phone-sized box", () => {
  const source = read("src/components/layout/page-trail.tsx");
  // Both levels: the link somebody presses, and the name of where they are (so the row stays level).
  const boxes = source.match(/min-h-11/g) ?? [];
  expect(boxes.length).toBeGreaterThanOrEqual(2);
  // And the pointer screen is untouched: the taller box is undone at md.
  expect((source.match(/md:min-h-0/g) ?? []).length).toBeGreaterThanOrEqual(2);
});

test("the documentation link on an app's page is a finger target on a phone", () => {
  const source = read("src/routes/_authed/_app/connections.$key.tsx");
  const link = source.slice(source.indexOf("function InfoLink"));
  expect(link).toContain("min-h-11");
  expect(link).toContain("md:min-h-0");
});

test("the tab strip's close button is at least 24x24", () => {
  const source = read("src/components/frame/tabs-bar.tsx");
  const close = source.slice(source.indexOf('aria-label={t("Close tab")}'));
  expect(close).toContain("min-h-6");
  expect(close).toContain("min-w-6");
});

test("the app page states its description once and its state once", () => {
  /*
   * The two repetitions the review found: the summary in the header and again under "Information",
   * and "Not connected" on the badge and again as the card's title. Pinned on the source because the
   * layout is what changed; the picture is `capturas/`.
   */
  const source = read("src/routes/_authed/_app/connections.$key.tsx");
  const information = source.slice(source.indexOf('title={t("Information")}'));
  const section = information.slice(0, information.indexOf("</PageSection>"));
  expect(section).not.toContain("entry.description");
  expect(section).not.toContain("entry.summary");
  // The card no longer repeats the badge's words.
  expect(source).not.toContain(
    '{connection ? t("Your account") : t("Not connected")}',
  );
});
