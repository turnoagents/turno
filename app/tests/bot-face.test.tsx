import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { BotFace } from "@/components/agents/bot-face";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("the generated face is decorative and drawn at the size asked for", () => {
  const view = render(<BotFace seed="agent-1" size={40} />);
  const face = view.container.querySelector("svg");
  expect(face).not.toBeNull();
  expect(face?.getAttribute("aria-hidden")).toBe("true");
  expect(face?.getAttribute("height")).toBe("40");
  expect(face?.getAttribute("width")).toBe("40");
  // The name beside it is what a screen reader hears; the drawing itself has no role.
  expect(view.container.querySelector("[role='img']")).toBeNull();
});

test("a ready-made picture takes the drawing's place and a broken link falls back", async () => {
  const view = render(
    <BotFace
      imageUrl="https://example.test/face.png"
      seed="agent-1"
      size={40}
    />,
  );
  const image = view.container.querySelector("img");
  expect(image).not.toBeNull();
  expect(image?.getAttribute("alt")).toBe("");
  expect(image?.getAttribute("aria-hidden")).toBe("true");
  expect(view.container.querySelector("svg")).toBeNull();

  // A link that no longer resolves leaves the generated face, never a hole.
  if (!image) throw new Error("expected the image");
  fireEvent.error(image);
  await waitFor(() =>
    expect(view.container.querySelector("svg")).not.toBeNull(),
  );
});
