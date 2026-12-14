import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { HomeTour } from "@/components/onboarding/home-tour";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/** #504: the tour is seven stops, skips cleanly, and never points at a missing target. */

let media: ((query: string) => MediaQueryList) | undefined;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  media = window.matchMedia;
  // Reduced motion makes every stop settle at once; the visual walk is the e2e's job.
  window.matchMedia = ((query: string) => ({
    addEventListener: () => undefined,
    addListener: () => undefined,
    dispatchEvent: () => false,
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    removeEventListener: () => undefined,
    removeListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
});

afterEach(cleanup);

afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  if (media) window.matchMedia = media;
  GlobalRegistrator.unregister();
});

function drawn(onClose: () => void) {
  return render(
    <>
      {[
        "compose",
        "agents",
        "approvals",
        "tasks",
        "routines",
        "connections",
        "business",
        "menu",
      ].map((name) => (
        <div data-tour={name} key={name} />
      ))}
      <HomeTour agents={["Atlas", "Iris", "Vega"]} onClose={onClose} open />
    </>,
  );
}

test("walks from the composer to the team, and Skip closes", async () => {
  await i18n.changeLanguage("en");
  let closed = 0;
  const view = drawn(() => closed++);
  await view.findByRole("dialog");
  expect(view.getByText("Step 1 of 7")).toBeTruthy();
  expect(view.getByText("Ask Turno")).toBeTruthy();
  expect(
    view.getByText(
      "Write what you need, the way you would tell a person. Turno understands and hands it to the right agent, or handles it itself if it is about the app.",
    ),
  ).toBeTruthy();

  fireEvent.click(view.getByRole("button", { name: "Next" }));
  await view.findByText("Your team");
  expect(view.getByText("Step 2 of 7")).toBeTruthy();
  expect(
    view.getByText("“Atlas, create the launch post for Instagram.”"),
  ).toBeTruthy();

  fireEvent.click(view.getByRole("button", { name: "Skip tour" }));
  expect(closed).toBe(1);
});

test("the last stop says Start using it and finishes the tour", async () => {
  await i18n.changeLanguage("pt-BR");
  let closed = 0;
  const view = drawn(() => closed++);
  await view.findByRole("dialog");
  for (let step = 0; step < 6; step += 1) {
    fireEvent.click(view.getByRole("button", { name: "Próximo" }));
    await settleReactWork();
  }
  await view.findByText("Passo 7 de 7");
  fireEvent.click(view.getByRole("button", { name: "Começar a usar" }));
  expect(closed).toBe(1);
});

test("with nothing waiting, the approval stop points at the bell instead of being lost", async () => {
  await i18n.changeLanguage("en");
  const view = render(
    <>
      {["compose", "agents", "bell", "tasks"].map((name) => (
        <div data-tour={name} key={name} />
      ))}
      <HomeTour agents={["Atlas"]} onClose={() => undefined} open />
    </>,
  );
  await view.findByText("Step 1 of 4");
  fireEvent.click(view.getByRole("button", { name: "Next" }));
  fireEvent.click(view.getByRole("button", { name: "Next" }));
  await view.findByText("You approve");
  expect(view.getByText("Step 3 of 4")).toBeTruthy();
});
