import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, within } from "@testing-library/react";
import { AttachmentStrip } from "@/components/channels/composer/attachment-strip";
import { Composer } from "@/components/channels/composer/composer";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * THE COMPOSER'S STATES AS THE DESIGN SYSTEM DRAWS THEM (v1.1, 20/11, #342): controls of 32, Stop
 * beside Send while an agent works, the working line with its queue, the placeholder with no model,
 * and attachments as chips.
 *
 * THE HARNESS IS THIS REPOSITORY'S, as `composer-attachment-strip.test.tsx` explains.
 */

const originalFetch = global.fetch;

beforeAll(async () => {
  await i18n.changeLanguage("en");
  GlobalRegistrator.register({ url: "http://localhost/" });
  // The composer's own queries (approvals, dictation) are not what is under test: answer them empty.
  global.fetch = (async () =>
    new Response("{}", {
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  global.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const ana = [{ id: "ana", name: "Ana", avatarSeed: "ana" }];

test("every control in the row is 32: no 28 at any width", () => {
  const view = render(
    <Composer
      agents={ana}
      compact
      onAttachFiles={async () => {}}
      onSubmit={() => {}}
    />,
  );
  const attach = view.getByRole("button", { name: "Attach a file" });
  expect(attach.className).toContain("size-8");
  expect(attach.className).not.toContain("size-7");
  const send = view.getByRole("button", { name: "Send message" });
  expect(send.className).toContain("size-8");
  expect(send.className).not.toContain("size-7");
  // Nothing typed: the disc is shut, as the skin's pale grey.
  expect((send as HTMLButtonElement).disabled).toBe(true);
});

test("while an agent works, Stop sits before Send, and the pill holds no working line", () => {
  const view = render(
    <Composer
      agents={ana}
      compact
      onQueue={() => {}}
      onStop={() => {}}
      onSubmit={() => {}}
      pending
    />,
  );
  const stop = view.getByRole("button", { name: "Stop the agent" });
  const send = view.getByRole("button", { name: "Send message" });
  // Stop first in the row, Send after it; both 32.
  expect(
    stop.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(stop.className).toContain("size-8");
  expect((send as HTMLButtonElement).disabled).toBe(true);
  // #454 part B: the working line and the queue are no longer inside the pill.
  expect(view.queryByRole("status")).toBeNull();
  expect(view.container.innerHTML).not.toContain("composer-working");
});

test("a message typed mid-answer is offered to the queue, with Stop still there", () => {
  const view = render(
    <Composer
      agents={ana}
      compact
      initialValue="and then the totals"
      onQueue={() => {}}
      onStop={() => {}}
      onSubmit={() => {}}
      pending
    />,
  );
  expect(view.getByRole("button", { name: "Stop the agent" })).toBeTruthy();
  const send = view.getByRole("button", { name: "Queue message" });
  expect((send as HTMLButtonElement).disabled).toBe(false);
  expect(send.getAttribute("title")).toBe("Send to the queue");
});

test("the pill draws no working line in any state", () => {
  const idle = render(<Composer agents={ana} compact onSubmit={() => {}} />);
  expect(idle.queryByRole("status")).toBeNull();
  idle.unmount();
  const working = render(
    <Composer agents={ana} compact onSubmit={() => {}} pending />,
  );
  expect(working.queryByRole("status")).toBeNull();
});

test("with no model that can run, the box is replaced and nothing can be typed", () => {
  const view = render(
    <Composer agents={ana} compact noModel onSubmit={() => {}} />,
  );
  expect(view.container.innerHTML).toContain("Connect an AI account to chat.");
  expect(view.queryByRole("textbox", { name: "Message" })).toBeNull();
});

test("attachments are chips: one line high, the name, the size, and an × inside the chip", () => {
  const removed = mock((_id: string) => {});
  const view = render(
    <AttachmentStrip
      files={[{ id: "f1", name: "plano.pdf", size: 2048, loading: false }]}
      images={[]}
      onRemove={removed}
    />,
  );
  const list = view.getByRole("list", { name: "Attachments" });
  const chip = within(list).getAllByRole("listitem")[0] as HTMLElement;
  expect(chip.className).toContain("h-8");
  expect(chip.className).toContain("rounded-md");
  expect(chip.textContent).toContain("plano.pdf");
  expect(chip.textContent).toContain("2KB");
  const remove = within(chip).getByRole("button", { name: "Remove plano.pdf" });
  // Inside the chip, not hanging off its corner.
  expect(remove.className).not.toContain("absolute");
  remove.click();
  expect(removed).toHaveBeenCalledWith("f1");
});
