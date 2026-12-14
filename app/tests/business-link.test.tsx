import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { BusinessLink } from "@/components/edition/business-link";
import { TeamFeaturesDialog } from "@/components/edition/team-features-dialog";
import { agentKeys } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { appConfig } from "@/lib/generated/application-config";

const PRODUCT = appConfig.brand.productName;
const TITLE = "The same agents, for the whole team";
const DISMISSED_UNTIL = "openbot:business-link-dismissed-until";

/**
 * The home page's card to Turno for Business: personal edition only, and "Not now" puts it away for
 * thirty days (#628), so it is not a setting and does not nag every window.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(cleanup);
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function draw(edition: "personal" | "team") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  // The card shows the roster's faces; none here, so it draws its mark and never fetches.
  client.setQueryData(agentKeys.list(false), []);
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: false,
    selfHostBanner: false,
    localEvaluation: false,
    edition,
    transcription: false,
    voice: false,
  });
  return render(
    <QueryClientProvider client={client}>
      <BusinessLink />
      <TeamFeaturesDialog />
    </QueryClientProvider>,
  );
}

test(`the personal edition's ${PRODUCT} for Business card opens the dialog`, async () => {
  const view = draw("personal");
  expect(view.getByText("Turno for Business")).toBeTruthy();
  expect(view.getByText(TITLE)).toBeTruthy();
  expect(
    view.getByText("Shared agents, team approvals, one bill"),
  ).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Learn more" }));
  expect(await view.findByRole("dialog")).toBeTruthy();
});

test("the team edition shows nothing", () => {
  const view = draw("team");
  expect(view.queryByText(TITLE)).toBeNull();
});

test("Not now puts it away for thirty days", () => {
  const first = draw("personal");
  fireEvent.click(first.getByRole("button", { name: "Not now" }));
  expect(first.queryByText(TITLE)).toBeNull();
  first.unmount();

  const until = Number(localStorage.getItem(DISMISSED_UNTIL));
  expect(until).toBeGreaterThan(Date.now() + 29 * 24 * 60 * 60 * 1000);
  expect(until).toBeLessThan(Date.now() + 31 * 24 * 60 * 60 * 1000);

  // Another window in the same browser: still closed.
  expect(draw("personal").queryByText(TITLE)).toBeNull();
  cleanup();

  // Thirty days later, the day has passed: back again.
  localStorage.setItem(
    DISMISSED_UNTIL,
    String(Date.now() - 24 * 60 * 60 * 1000),
  );
  expect(draw("personal").getByText(TITLE)).toBeTruthy();
});
