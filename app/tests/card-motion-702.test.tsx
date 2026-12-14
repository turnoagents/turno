import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useState } from "react";

/*
 * #702 — the card the server moved. The Figma Motion board is the spec: 600 ms with
 * cubic-bezier(0.2, 0, 0, 1) and a 2° tilt for the card, 450 ms for the neighbours, one shot, and
 * nothing when the person drags the card themselves. `motion` is stood in here so the assertions
 * are about the values and the number of plays, not about a frame drawn by the browser.
 */

const plays: Array<{
  element: Element;
  keyframes: Record<string, unknown>;
  options: Record<string, unknown>;
}> = [];

mock.module("motion", () => ({
  animate: (
    element: Element,
    keyframes: Record<string, unknown>,
    options: Record<string, unknown>,
  ) => {
    plays.push({ element, keyframes, options });
    return { cancel: () => undefined, finished: Promise.resolve() };
  },
}));

const { useCardMotion } = await import("@/lib/board/use-card-motion");

function board(status: string) {
  return (
    <>
      <section data-column="todo">
        {status === "todo" ? (
          <div data-card-id="a">
            <span data-card-state="working">A</span>
          </div>
        ) : null}
        <div data-card-id="b">
          <span data-card-state="working">B</span>
        </div>
      </section>
      <section data-column="in_review">
        {status === "in_review" ? (
          <div data-card-id="a">
            <span data-card-state="waiting">A</span>
          </div>
        ) : null}
      </section>
    </>
  );
}

function Screen({ initial }: { initial: string }) {
  const [status, setStatus] = useState(initial);
  useCardMotion();
  return (
    <div>
      <button onClick={() => setStatus("in_review")} type="button">
        move
      </button>
      {board(status)}
    </div>
  );
}

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  plays.length = 0;
});
afterAll(() => GlobalRegistrator.unregister());

test("um movimento do servidor toca uma vez, com os valores do Figma", async () => {
  const { getByText } = render(<Screen initial="todo" />);
  fireEvent.click(getByText("move"));
  await waitFor(() => {
    expect(plays.length).toBeGreaterThan(0);
  });
  const card = plays.find(
    (play) => play.element.getAttribute("data-card-id") === "a",
  );
  expect(card).toBeDefined();
  expect(card?.keyframes).toMatchObject({
    x: [0, 0],
    y: [0, 0],
    rotate: [0, 2, 0],
  });
  expect(card?.options).toMatchObject({ duration: 0.6, ease: [0.2, 0, 0, 1] });
  // One play for the card (the ring is a second animation on the same element, not a second move).
  const movers = plays.filter(
    (play) =>
      play.element.getAttribute("data-card-id") === "a" &&
      play.options.duration === 0.6,
  );
  expect(movers).toHaveLength(1);
});

test("o arraste da pessoa não anima o cartão", async () => {
  const { getByText } = render(<Screen initial="todo" />);
  document.dispatchEvent(new Event("dragstart"));
  fireEvent.click(getByText("move"));
  await new Promise((resolve) => setTimeout(resolve, 80));
  document.dispatchEvent(new Event("dragend"));
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(plays.filter((play) => play.options.duration === 0.6)).toHaveLength(0);
});
