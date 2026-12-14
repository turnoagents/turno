import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { Composer } from "@/components/channels/composer/composer";
import { CONNECTION_TRIGGER } from "@/components/channels/composer/draft";
import { settleReactWork } from "./settle-react-work";

/**
 * The connection chip: what an app's page puts in the box when a person picks an example.
 *
 * It is the same chip the composer already draws for a Bot and a skill — one segment, deleted with
 * Backspace like any other — so what is worth pinning here is the three things that are only true
 * of a connection: it reads as the app's name, it is said in words on send, and it is gone when the
 * person takes it away.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const connection = { key: "google-sheets", name: "Google Sheets" };

test("the app's page hands the composer a chip that reads as the app's name", async () => {
  const view = render(
    <Composer
      compact
      initialConnection={connection}
      initialValue="Resuma os números da minha planilha de orçamento."
      onSubmit={mock(() => {})}
    />,
  );

  const box = view.getByRole("textbox", { name: "Message" });
  // One chip, with the app's own name, sitting before the words the example wrote.
  const chip = await waitFor(() => {
    const found = box.querySelector<HTMLElement>(
      `.prompt-area-chip[data-chip-trigger="${CONNECTION_TRIGGER}"]`,
    );
    if (!found) throw new Error("no connection chip");
    return found;
  });
  expect(chip.dataset.chipDisplay).toBe("Google Sheets");
  expect(chip.dataset.chipValue).toBe("google-sheets");
  await waitFor(() =>
    expect(chip.getAttribute("aria-label")).toBe("Google Sheets"),
  );
  expect(box.textContent).toContain("Resuma os números da minha planilha");
});

test("sending turns the chip into the sentence the agent reads", async () => {
  const submit = mock(
    (_draft: { text: string; connectionKeys: string[] }) => {},
  );
  const view = render(
    <Composer
      compact
      initialConnection={connection}
      initialValue="Resuma os números da minha planilha de orçamento."
      onSubmit={submit}
    />,
  );

  fireEvent.click(view.getByLabelText("Send message"));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  const draft = submit.mock.calls[0]?.[0];
  expect(draft?.text).toBe(
    "Use the Google Sheets app. Resuma os números da minha planilha de orçamento.",
  );
  expect(draft?.connectionKeys).toEqual(["google-sheets"]);
});

test("a chip left without words still says which app, and nothing else", async () => {
  /*
   * The person deleted every word but kept the chip — the same state a lone skill chip leaves. What
   * goes out is the sentence and nothing more; deleting the chip is what removes the sentence, and
   * that contract is `toDraft`'s (see `draft.test.ts`), since the chip is the package's own segment.
   */
  const submit = mock((_draft: { text: string }) => {});
  const view = render(
    <Composer compact initialConnection={connection} onSubmit={submit} />,
  );
  fireEvent.click(view.getByLabelText("Send message"));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(submit.mock.calls[0]?.[0].text).toBe("Use the Google Sheets app.");
});
