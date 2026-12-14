import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { Composer } from "@/components/channels/composer/composer";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * #119: the file field behind the clip has a name.
 *
 * The composer hides a `type=file` input and lets the visible clip button press it. The button had
 * an accessible name and the field it opens had none — `aria-label: null`, no `id`, no label — so a
 * screen reader reached a file field called nothing. That is the `label` rule axe reports as
 * critical, and it was the only failing rule on the home, conversation and My AI accounts screens.
 *
 * Both inputs the composer can draw are covered: the one that uploads to a channel and the one used
 * before a channel exists.
 */

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  await i18n.changeLanguage("pt-BR");
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  /*
   * THE DOM GOES FIRST, THE LANGUAGE SECOND. Bun walks every test file into one process, so leaving
   * the shared i18n on pt-BR makes every later file that expects English fail for a reason outside
   * itself. But `changeLanguage` while the happy-dom window is still registered starts its own
   * asynchronous work, and `unregister` then aborts it: the run reported `AbortError: The operation
   * was aborted` from inside happy-dom and took six unrelated files in the shard down with it.
   * Dropping the window first makes the language change a plain object update.
   */
  GlobalRegistrator.unregister();
  await i18n.changeLanguage("en");
});

/** Every file field the composer drew, by its accessible name. */
function fileFields(container: HTMLElement): HTMLInputElement[] {
  return [
    ...container.querySelectorAll<HTMLInputElement>('input[type="file"]'),
  ];
}

test("the field behind the clip is named, in the same words as the button", () => {
  const { container, getAllByLabelText, getByRole } = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );
  const fields = fileFields(container);
  expect(fields).toHaveLength(1);
  /*
   * The button and the field share the name, which is the point: a screen reader announces the same
   * sentence on the control and on what it opens. So the name is asserted on both, and the button is
   * asked for by its role rather than through the now-ambiguous label.
   */
  expect(fields[0]?.getAttribute("aria-label")).toBe("Anexar um arquivo");
  const button = getByRole("button", { name: "Anexar um arquivo" });
  expect(button.getAttribute("aria-label")).toBe("Anexar um arquivo");
  expect(getAllByLabelText("Anexar um arquivo")).toHaveLength(2);
});

test("the composer with no channel names its field too", () => {
  /*
   * The second input is the one drawn when the screen has a first-file callback and no channel to
   * upload to. It is a separate element in the component, so it needs the name separately.
   */
  const { container } = render(
    <Composer compact onAttachFiles={async () => {}} onSubmit={() => {}} />,
  );
  const fields = fileFields(container);
  expect(fields).toHaveLength(1);
  expect(fields[0]?.getAttribute("aria-label")).toBe("Anexar um arquivo");
});
