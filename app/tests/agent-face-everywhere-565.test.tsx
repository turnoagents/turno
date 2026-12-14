import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { AgentFace } from "@/components/agents/agent-face";
import { ChannelAvatar } from "@/components/channels/avatar";
import { ConversationIntro } from "@/components/channels/conversation-intro";
import { OnboardingCelebration } from "@/components/onboarding/celebration";
import i18n from "@/i18n";
import { agentKeys } from "@/lib/agents/queries";
import { settleReactWork } from "./settle-react-work";

/*
 * #565: one face for an agent, everywhere. A photo is the agent's face wherever it is drawn; without
 * one, the Turno face of its own seed (chosen in "Change appearance" or generated), never the
 * abstract furry face. A participant that is not an agent keeps the abstract drawing.
 *
 * The assertions name the Turno face (`data-face="turno"`), so a screen that falls back to the old
 * abstract drawing fails here even though both are SVGs.
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});
afterEach(cleanup);
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const TEAM = [
  {
    id: "atlas",
    name: "Atlas",
    seed: "atlas-seed",
    imageUrl: "https://example.test/atlas.png",
  },
  { id: "iris", name: "Iris", seed: "iris-seed" },
  {
    id: "vega",
    name: "Vega",
    seed: "vega-seed",
    imageUrl: "https://example.test/vega.png",
  },
  { id: "ledger", name: "Ledger", seed: "ledger-seed" },
];

test("the celebration draws each agent's own face, and the photo where there is one", async () => {
  const view = render(
    <OnboardingCelebration
      agents={TEAM}
      name="Ana"
      onOpenChange={() => {}}
      onTour={() => {}}
      open
      phone={{ kind: "later" }}
      provider={null}
    />,
  );
  const panel = await view.findByTestId("onboarding-celebration");
  const photos = [...panel.querySelectorAll("img")].map((image) =>
    image.getAttribute("src"),
  );
  expect(photos).toEqual([
    "https://example.test/atlas.png",
    "https://example.test/vega.png",
  ]);
  // The other two are the Turno faces of their own seeds; none is the abstract drawing.
  expect(panel.querySelectorAll("[data-face=turno]")).toHaveLength(2);
});

function drawIntro(agent: Parameters<typeof ConversationIntro>[0]["agent"]) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ConversationIntro agent={agent} />
    </QueryClientProvider>,
  );
}

test("the conversation's opening face is the photo when the agent has one", () => {
  const view = drawIntro({
    ...TEAM[0],
    avatarSeed: "atlas-seed",
    avatarImageUrl: "https://example.test/atlas.png",
    roleDescription: "Keeps the plan.",
    title: "Planner",
    visibility: "private",
  });
  const photo = view.container.querySelector("img");
  expect(photo?.getAttribute("src")).toBe("https://example.test/atlas.png");
  expect(view.container.querySelector("[data-face=turno]")).toBeNull();
});

test("an agent with no photo is its Turno face in the opening, and a photo wins over the orb skin", () => {
  const view = drawIntro({
    ...TEAM[1],
    avatarSeed: "iris-seed",
    roleDescription: null,
    title: "Researcher",
    visibility: "public",
  });
  expect(
    view.container
      .querySelector("[data-face=turno]")
      ?.getAttribute("data-face"),
  ).toBe("turno");
  cleanup();

  const withPhoto = drawIntro({
    ...TEAM[0],
    avatarSeed: "atlas-seed",
    avatarImageUrl: "https://example.test/atlas.png",
    roleDescription: null,
    title: "Planner",
    visibility: "public",
  });
  expect(withPhoto.container.querySelector("img")).not.toBeNull();
});

test("an agent in a conversation is its Turno face; the abstract drawing is the explicit choice", () => {
  const client = new QueryClient();
  client.setQueryData(agentKeys.list(false), [
    { id: "atlas", name: "Atlas", avatarSeed: "atlas-seed" },
  ]);
  const view = render(
    <QueryClientProvider client={client}>
      <ChannelAvatar participantIds={["atlas"]} size={32} />
      <AbstractAvatar abstract name="" seed="computer-1" size={32} />
    </QueryClientProvider>,
  );
  // The conversation's agent draws the Turno face; only an explicit `abstract` asks for the other.
  expect(view.container.querySelectorAll("[data-face=turno]")).toHaveLength(1);
});

test("a photo that fails to load falls back to the Turno face, never to the abstract drawing", () => {
  const view = render(
    <AgentFace
      imageUrl="https://example.test/missing.png"
      name="Atlas"
      seed="atlas-seed"
      size={32}
    />,
  );
  const image = view.container.querySelector("img");
  if (!image) throw new Error("expected the photo to be attempted");
  fireEvent.error(image);
  expect(view.container.querySelector("img")).toBeNull();
  expect(view.container.querySelector("[data-face=turno]")).not.toBeNull();
});

test("with a photo, no screen draws the seed's face", () => {
  const view = render(
    <AgentFace
      imageUrl="https://example.test/atlas.png"
      name="Atlas"
      seed="atlas-seed"
      size={64}
    />,
  );
  expect(view.container.querySelector("img")).not.toBeNull();
  expect(view.container.querySelector("[data-face=turno]")).toBeNull();
});
