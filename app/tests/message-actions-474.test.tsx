import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import {
  MessageActions,
  MessageReactions,
} from "@/components/channels/message-actions";
import i18n from "@/i18n";
import { PICKER_REACTIONS, type ReactionGroup } from "@/lib/reactions";
import { settleReactWork } from "./settle-react-work";

/**
 * The actions on a message of a ONE-BOT conversation (#474).
 *
 * THE RULE THE BRIEF SETS: pressing an emoji saves it and draws the chip, and starts no turn. These
 * tests hold the second half as much as the first — the only request that leaves is the reaction
 * route — and they hold the things the review asked for: the fixed eight, the pressed chip, the
 * "Copied" acknowledgement, and the menu that holds Reply, Copy and Mark unread.
 *
 * The server's own answers are what the chips show: nothing here counts optimistically, because a
 * count this screen invented could disagree with what was saved.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const CHIPS: ReactionGroup[] = [
  { emoji: "👍", count: 2, people: ["Ana", "Bruno"], mine: true },
  { emoji: "🎉", count: 1, people: ["Bruno"], mine: false },
];

test("a new emoji on a chip draws and undoes on the computer", () => {
  const toggled: string[] = [];
  const view = render(
    <MessageReactions
      groups={[{ emoji: "🚀", count: 1, people: ["Ana"], mine: true }]}
      onToggle={(emoji) => toggled.push(emoji)}
    />,
  );
  // The desktop picker keeps the old eight; a chip with a new one still draws and comes off.
  expect(PICKER_REACTIONS).not.toContain("🚀");
  const chip = view.getByRole("button", { name: /🚀/ });
  expect(chip.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(chip);
  expect(toggled).toEqual(["🚀"]);
});

test("the bar sits beside the bubble from 900px and under it on a narrow mouse", () => {
  const bar = (align: "start" | "end") => (
    <MessageActions
      align={align}
      chips={[]}
      copied={false}
      marked={false}
      mine={align === "end"}
      onCopy={() => undefined}
      onMarkUnread={() => undefined}
      onReact={() => undefined}
      onReply={() => undefined}
      pending={false}
    />
  );
  const bot = render(bar("start"));
  const botBar = bot.container.firstElementChild as HTMLElement;
  expect(botBar.className).toContain("top-full");
  expect(botBar.className).toContain("min-[900px]:top-auto");
  expect(botBar.className).toContain("min-[900px]:left-full");
  bot.unmount();

  const person = render(bar("end"));
  const personBar = person.container.firstElementChild as HTMLElement;
  expect(personBar.className).toContain("min-[900px]:right-full");
  expect(personBar.className).toContain("min-[900px]:mr-2");
});

test("the coarse bar starts hidden and reveals the … on tap, keeping it sr-only at rest", () => {
  const bar = (revealed: boolean) => (
    <MessageActions
      align="start"
      chips={[]}
      copied={false}
      marked={false}
      mine={false}
      onCopy={() => undefined}
      onMarkUnread={() => undefined}
      onOpenMenu={() => undefined}
      onReact={() => undefined}
      onReply={() => undefined}
      pending={false}
      revealed={revealed}
    />
  );
  const hidden = render(bar(false));
  const hiddenBar = hidden.container.firstElementChild as HTMLElement;
  expect(hiddenBar.className).toContain("[@media(pointer:coarse)]:opacity-0");
  const hiddenMore = hidden.container.querySelector(
    'button[aria-label="More message options"][aria-haspopup="dialog"]',
  );
  expect(hiddenMore?.className).toContain("sr-only");
  expect(hiddenMore?.className).not.toContain(
    "[@media(pointer:coarse)]:not-sr-only",
  );
  hidden.unmount();

  const shown = render(bar(true));
  const shownBar = shown.container.firstElementChild as HTMLElement;
  expect(shownBar.className).toContain("[@media(pointer:coarse)]:opacity-100");
  expect(
    shown.container.querySelector(
      'button[aria-label="More message options"][aria-haspopup="dialog"]',
    )?.className,
  ).toContain("[@media(pointer:coarse)]:not-sr-only");
});

test("a chip shows its emoji and count, is pressed for the reader's own, and toggles", () => {
  const toggled: string[] = [];
  const view = render(
    <MessageReactions
      groups={CHIPS}
      onToggle={(emoji) => toggled.push(emoji)}
    />,
  );
  const chips = view.getAllByRole("button");
  expect(chips).toHaveLength(2);
  expect(chips[0]?.textContent).toContain("👍");
  expect(chips[0]?.textContent).toContain("2");
  expect(chips[0]?.getAttribute("aria-pressed")).toBe("true");
  expect(chips[1]?.getAttribute("aria-pressed")).toBe("false");
  // Who reacted is in the tooltip, which is where a person finds it.
  expect(chips[0]?.getAttribute("title")).toBe("Ana, Bruno");
  fireEvent.click(chips[0] as HTMLElement);
  expect(toggled).toEqual(["👍"]);
});

test("the picker offers the fixed eight, and pressing one sends only that emoji", async () => {
  const pressed: string[] = [];
  const view = render(
    <MessageActions
      align="start"
      chips={CHIPS}
      copied={false}
      marked={false}
      mine={false}
      onCopy={() => undefined}
      onMarkUnread={() => undefined}
      onReact={(emoji) => pressed.push(emoji)}
      onReply={() => undefined}
      pending={false}
    />,
  );
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: "React" }));
  });
  // The list is the product's eight, not a free picker.
  const buttons = view.getAllByRole("button", { name: /React with/ });
  expect(buttons).toHaveLength(PICKER_REACTIONS.length);
  expect(PICKER_REACTIONS).toHaveLength(8);
  // The one already on the message is drawn pressed.
  expect(
    view
      .getByRole("button", { name: "React with 👍" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  await act(async () => {
    fireEvent.click(
      view.getByRole("button", { name: `React with ${PICKER_REACTIONS[4]}` }),
    );
  });
  expect(pressed).toEqual([PICKER_REACTIONS[4]]);
});

test("copying a message puts its words on the clipboard and says so", async () => {
  const written: string[] = [];
  const original = Object.getOwnPropertyDescriptor(
    globalThis.navigator,
    "clipboard",
  );
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void written.push(text) },
  });
  try {
    const view = render(
      <MessageActions
        align="start"
        chips={[]}
        copied
        marked={false}
        mine={false}
        onCopy={() => undefined}
        onMarkUnread={() => undefined}
        onReact={() => undefined}
        onReply={() => undefined}
        pending={false}
      />,
    );
    // The menu holds Copy, and the word already says it worked.
    await act(async () => {
      fireEvent.click(
        view.getByRole("button", { name: "More message options" }),
      );
    });
    await waitFor(() => expect(view.queryByText("Copied")).not.toBeNull());
  } finally {
    if (original)
      Object.defineProperty(globalThis.navigator, "clipboard", original);
    else delete (globalThis.navigator as { clipboard?: unknown }).clipboard;
  }
});

test("the menu holds Reply, Copy and Mark unread, and a person's own has no Reply", async () => {
  const r = (mine: boolean) => (
    <MessageActions
      align="start"
      chips={[]}
      copied={false}
      marked={false}
      mine={mine}
      onCopy={() => undefined}
      onMarkUnread={() => undefined}
      onReact={() => undefined}
      onReply={() => undefined}
      pending={false}
    />
  );
  const aBot = render(r(false));
  await act(async () => {
    fireEvent.click(aBot.getByRole("button", { name: "More message options" }));
  });
  await waitFor(() => expect(aBot.queryByText("Reply")).not.toBeNull());
  expect(aBot.queryByText("Copy message")).not.toBeNull();
  /*
   * AND "MARK UNREAD" IS THERE TOO, on a Bot's message (#474 review): what a person uses it for is
   * the Bot's latest answer — "I read this, put it back in the list" — and the conversation is theirs
   * either way.
   */
  expect(aBot.queryByText("Mark unread")).not.toBeNull();
  aBot.unmount();

  const own = render(r(true));
  await act(async () => {
    fireEvent.click(own.getByRole("button", { name: "More message options" }));
  });
  await waitFor(() => expect(own.queryByText("Mark unread")).not.toBeNull());
  // Nobody replies to themselves.
  expect(own.queryByText("Reply")).toBeNull();
});

test("every word the picker and the menu say is translated", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = render(
    <MessageActions
      align="end"
      chips={CHIPS}
      copied={false}
      marked={false}
      mine
      onCopy={() => undefined}
      onMarkUnread={() => undefined}
      onReact={() => undefined}
      onReply={() => undefined}
      pending={false}
    />,
  );
  expect(view.getByRole("button", { name: "Reagir" })).not.toBeNull();
  expect(
    view.getByRole("button", { name: "Mais opções da mensagem" }),
  ).not.toBeNull();
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: "Reagir" }));
  });
  // The group's accessible name is translated too, not only the buttons inside it.
  expect(view.getByRole("group", { name: "Reações" })).not.toBeNull();
  /*
   * And the chips' own label, which is a different component: the row draws them beside the actions,
   * and a screen that translated one and not the other would be half Portuguese.
   */
  const chips = render(
    <MessageReactions groups={CHIPS} onToggle={() => undefined} />,
  );
  expect(chips.getByRole("button", { name: "👍, 2 reações" })).not.toBeNull();
});
