import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { type BotLook, BotLookProvider } from "@/components/agents/bot-look";
import { ChannelAvatar } from "@/components/channels/avatar";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { settleReactWork } from "./settle-react-work";

/*
 * Bots can be drawn as their orb or as the generated face. The app draws faces; the orb stays as a
 * look a test can ask for, so the drawing itself keeps its coverage.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function renderAs(look: BotLook, avatar: ReactNode) {
  const queryClient = new QueryClient();
  // The Bots these tests draw, and a duplicate of one: a new id, the source's seed.
  queryClient.setQueryData(agentListQueryOptions().queryKey, [
    { id: "knowledge", name: "Knowledge", avatarSeed: "knowledge" },
    { id: "risk-analyst", name: "Risk Analyst", avatarSeed: "risk-analyst" },
    { id: "release-notes", name: "Release Notes", avatarSeed: "release-notes" },
    { id: "knowledge-copy", name: "Knowledge", avatarSeed: "knowledge" },
  ] as never);
  return render(
    <QueryClientProvider client={queryClient}>
      <BotLookProvider value={look}>{avatar}</BotLookProvider>
    </QueryClientProvider>,
  );
}

const avatars = {
  "an agent's avatar": () => (
    <AbstractAvatar name="Knowledge" seed="knowledge" size={32} />
  ),
  "a conversation's avatar": () => (
    <ChannelAvatar participantIds={["knowledge"]} size={32} />
  ),
};

describe.each(Object.entries(avatars))("%s", (_, Avatar) => {
  test("is the Turno face in the orb colours where agents are orbs", () => {
    const view = renderAs("orb", <Avatar />);
    expect(view.container.querySelector("[data-face=turno]")).not.toBeNull();
    expect(view.container.querySelector("[data-variant]")).toBeNull();
  });

  test("is the Turno face in the face colours where they are not", () => {
    const view = renderAs("face", <Avatar />);
    expect(view.container.querySelector("[data-face=turno]")).not.toBeNull();
    expect(view.container.querySelector("[data-variant]")).toBeNull();
  });
});

test("the app draws faces, not orbs", () => {
  // No provider means the app's own default, which is what every screen outside a test gets.
  const view = renderAs(
    "face",
    <AbstractAvatar name="Ada" seed="ada" size={32} />,
  );
  expect(view.container.querySelector("[data-face=turno]")).not.toBeNull();
});

test("a group draws each agent's face at the group's small size", () => {
  const view = renderAs(
    "face",
    <ChannelAvatar participantIds={["knowledge", "risk-analyst"]} size={32} />,
  );
  const faces = view.container.querySelectorAll("[data-face=turno]");
  expect(faces).toHaveLength(2);
  // The two in the group are small: each is the reduced face, not the six-head family.
  for (const face of faces) {
    expect(face.getAttribute("data-size")).toBe("tiny");
  }
});

test("a group shows two orbs", () => {
  const view = renderAs(
    "orb",
    <ChannelAvatar
      participantIds={["knowledge", "risk-analyst", "release-notes"]}
      size={32}
    />,
  );
  expect(view.container.querySelectorAll("[data-variant]")).toHaveLength(2);
});

test("a conversation's orb is drawn from the agent's seed, as its own avatar is", () => {
  const color = (view: ReturnType<typeof render>) =>
    view.container
      .querySelector<HTMLElement>("[data-variant]")
      ?.style.getPropertyValue("--c1");
  const own = color(
    renderAs("orb", <AbstractAvatar name="Copy" seed="knowledge" size={20} />),
  );
  cleanup();
  const inSidebar = color(
    renderAs(
      "orb",
      <ChannelAvatar participantIds={["knowledge-copy"]} size={20} />,
    ),
  );
  expect(own).toBeTruthy();
  expect(inSidebar).toBe(own);
});

test("a busy conversation keeps its working badge as an orb", () => {
  const view = renderAs(
    "orb",
    <ChannelAvatar participantIds={["knowledge"]} size={32} typing />,
  );
  expect(view.getByText("Working…")).toBeTruthy();
});
