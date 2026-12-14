import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { NameAndRole } from "@/components/frame/bot-row-name";

/*
 * #376 D01 r2, in the DOM: what the row draws once the decision is made. The arithmetic itself is
 * in `bot-row-name.test.ts`; `happy-dom` has no layout, so measuring here would prove nothing.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

test("both whole: the name, one separator, the role", () => {
  const view = render(
    <NameAndRole decision={{ kind: "whole" }} name="Ana" title="RH" />,
  );
  expect(view.getByTestId("ws-bot-name").textContent).toBe("Ana");
  expect(view.getByTestId("ws-bot-role").textContent).toBe("· RH");
});

test("the name gives way for a short role: the name shrinks, the role does not", () => {
  const view = render(
    <NameAndRole decision={{ kind: "name-cut" }} name="Pedro" title="CFO" />,
  );
  expect(view.getByTestId("ws-bot-name").className).toContain("flex-1");
  expect(view.getByTestId("ws-bot-role").className).toContain("shrink-0");
  expect(view.getByTestId("ws-bot-role").textContent).toBe("· CFO");
});

test("a long role is the one that gives way, never the name", () => {
  const view = render(
    <NameAndRole
      decision={{ kind: "role-cut", maxRole: 102 }}
      name="Turno"
      title="Trabalho do dia a dia"
    />,
  );
  /*
   * The name takes the room it has and truncates only if the row is tighter than measured; the
   * role shrinks a hundred times faster, so the name always keeps the width it can.
   */
  expect(view.getByTestId("ws-bot-name").className).toContain("flex-1");
  expect(view.getByTestId("ws-bot-role").className).toContain("shrink-[100]");
});

test("both cut: the role has its own ceiling", () => {
  const view = render(
    <NameAndRole
      decision={{ kind: "both-cut", maxRole: 60 }}
      name="Pedro Henrique"
      title="Finance"
    />,
  );
  expect(view.getByTestId("ws-bot-role").getAttribute("style")).toContain(
    "max-width: 60px",
  );
});

test("no room, the name alone: no separator, no half role", () => {
  const view = render(
    <NameAndRole
      decision={{ kind: "none" }}
      name="Pedro Henrique de Albuquerque"
      title="Finance"
    />,
  );
  expect(view.getByTestId("ws-bot-name").textContent).toBe(
    "Pedro Henrique de Albuquerque",
  );
  expect(view.queryByTestId("ws-bot-role")).toBeNull();
  // No separator anywhere: the dot only ever comes with a role.
  expect(view.container.textContent).not.toContain("·");
});

test("a Bot with no role draws its name only", () => {
  const view = render(<NameAndRole decision={{ kind: "none" }} name="Turno" />);
  expect(view.getByTestId("ws-bot-name").textContent).toBe("Turno");
  expect(view.queryByTestId("ws-bot-role")).toBeNull();
});

test("the name is not repeated as a title inside the row", () => {
  // The row's own <a> carries "Brook — CTO"; a title on the span would duplicate the text.
  const view = render(
    <NameAndRole decision={{ kind: "none" }} name="Pedro Henrique" />,
  );
  expect(view.getByTestId("ws-bot-name").getAttribute("title")).toBeNull();
});

test("both whole: if the row turns out tighter, the role gives way before the name (CEO 14/12)", () => {
  const view = render(
    <NameAndRole
      decision={{ kind: "whole" }}
      name="Iris"
      title="Frontend & UI/UX"
    />,
  );
  expect(view.getByTestId("ws-bot-name").className).toContain("flex-1");
  expect(view.getByTestId("ws-bot-role").className).toContain("shrink-[100]");
});
