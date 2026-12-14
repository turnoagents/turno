import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { AgentFace } from "@/components/agents/agent-face";
import { settleReactWork } from "./settle-react-work";

/*
 * A picture the person chose in "Change appearance" shows wherever an agent's face is drawn from its
 * list entry: the sidebar rows (24 and 28 px), the persona, the calendar, the memory pickers (#367).
 * Without one, the Turno face, as before.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

for (const size of [24, 28, 64]) {
  test(`the chosen picture is drawn round at ${size} px, in place of the generated face`, () => {
    const view = render(
      <AgentFace
        imageUrl="https://example.test/atlas.png"
        name="Atlas"
        seed="atlas"
        size={size}
      />,
    );
    const photo = view.container.querySelector("img");
    expect(photo?.getAttribute("src")).toBe("https://example.test/atlas.png");
    const box = photo?.closest("span") as HTMLElement | null;
    expect(box?.className).toContain("rounded-full");
    expect(box?.style.width).toBe(`${size}px`);
    expect(box?.style.height).toBe(`${size}px`);
    expect(view.container.querySelector("svg")).toBeNull();
  });
}

test("with no picture, it is the Turno face, with the state", () => {
  for (const imageUrl of [null, undefined, ""]) {
    const view = render(
      <AgentFace
        imageUrl={imageUrl}
        name="Atlas"
        seed="atlas"
        size={28}
        state="working"
      />,
    );
    expect(view.container.querySelector("img")).toBeNull();
    expect(view.container.querySelector("svg")).not.toBeNull();
    view.unmount();
  }
});
