import { expect, test } from "bun:test";
import { profileNameFor as bridgeProfileNameFor } from "../../agent-hermes/src/profile-name";
import { profileNameFor as serverProfileNameFor } from "../src/agents/hermes-profiles";

// The bridge routes a run to `/p/<profile>` with its own copy of the server's rule. These ids cover
// the slug path, the hash fallback and the empty-slug path, so a drift fails here, not in production.
const BOT_IDS = [
  "agent-7",
  "Revenda Follow-up",
  "research_desk",
  "---",
  "",
  "x".repeat(120),
  "Ação Ø ß",
];

test("the bridge and the server name a Bot's Hermes profile the same way", () => {
  for (const botId of BOT_IDS) {
    expect(bridgeProfileNameFor(botId)).toBe(serverProfileNameFor(botId));
  }
});
