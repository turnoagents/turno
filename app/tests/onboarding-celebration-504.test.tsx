import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { OnboardingCelebration } from "@/components/onboarding/celebration";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/** #504: the one-time celebration says only what the session knows, and its two ways out work. */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(cleanup);

afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const AGENTS = [
  { id: "a1", name: "Atlas", seed: "atlas-seed" },
  { id: "a2", name: "Iris", seed: "iris-seed" },
  { id: "a3", name: "Vega", seed: "vega-seed" },
  { id: "a4", name: "Ledger", seed: "ledger-seed" },
];

function drawn(
  phone: { kind: "connected"; deviceName?: string } | { kind: "later" } = {
    kind: "later",
  },
) {
  let closed = 0;
  let toured = 0;
  const view = render(
    <OnboardingCelebration
      agents={AGENTS}
      name="Ana"
      onOpenChange={(open) => {
        if (!open) closed += 1;
      }}
      onTour={() => {
        toured += 1;
      }}
      open
      phone={phone}
      provider={{ mark: "anthropic", name: "Claude", tone: "text-[#d97757]" }}
    />,
  );
  return {
    view,
    closed: () => closed,
    toured: () => toured,
  };
}

test("states the team, the AI and the phone, with the later choice honest", async () => {
  await i18n.changeLanguage("pt-BR");
  const { view } = drawn();
  const panel = await view.findByTestId("onboarding-celebration");
  expect(panel.textContent).toContain("Tudo pronto, Ana!");
  expect(panel.textContent).toContain("Sua equipe");
  expect(panel.textContent).toContain("Atlas, Iris, Vega e Ledger");
  expect(panel.textContent).toContain("IA conectada");
  expect(panel.textContent).toContain("Claude");
  expect(panel.textContent).toContain("Celular");
  expect(panel.textContent).toContain("Depois, em Ajustes");
  // The dashed circle is the "later" state, not a check.
  expect(panel.querySelectorAll(".bg-status-online")).toHaveLength(2);
});

test("a connected phone names the device and gets the third check", async () => {
  await i18n.changeLanguage("pt-BR");
  const { view } = drawn({
    kind: "connected",
    deviceName: "iPhone de Ana",
  });
  const panel = await view.findByTestId("onboarding-celebration");
  expect(panel.textContent).toContain("iPhone de Ana");
  expect(panel.textContent).not.toContain("Depois, em Ajustes");
  expect(panel.querySelectorAll(".bg-status-online")).toHaveLength(3);
});

test("Explore closes it, and Show me closes it before starting the tour", async () => {
  await i18n.changeLanguage("en");
  const explore = drawn();
  const explorePanel = await explore.view.findByTestId(
    "onboarding-celebration",
  );
  const exploreButton = [...explorePanel.querySelectorAll("button")].find(
    (button) => button.textContent?.includes("Explore on my own"),
  );
  expect(exploreButton).toBeTruthy();
  if (!exploreButton) throw new Error("no explore button");
  fireEvent.click(exploreButton);
  expect(explore.closed()).toBeGreaterThan(0);

  cleanup();
  const tour = drawn();
  const tourPanel = await tour.view.findByTestId("onboarding-celebration");
  const buttons = [...tourPanel.querySelectorAll("button")];
  const show = buttons.find((button) =>
    button.textContent?.includes("Show me how it works"),
  );
  expect(show).toBeTruthy();
  if (!show) throw new Error("no tour button");
  fireEvent.click(show);
  expect(tour.closed()).toBeGreaterThan(0);
  expect(tour.toured()).toBe(1);
});
