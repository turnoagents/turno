import { describe, expect, test } from "bun:test";
import { readOpenBotManifest } from "../src/import/bundle";

/*
 * #563: the OpenBot package can carry a memory id. The old import stored `openbot:<uuid>`; the
 * reader has to keep that id instead of inventing `agent:memory-N`, or every re-import duplicates
 * the row. A package without ids still gets the positional fallback for the planner to match.
 */
describe("OpenBot memory ids (#563)", () => {
  function read(memories: unknown[]) {
    const manifest = {
      format: "openbot-instance-transfer",
      version: 1,
      source: { app: "openbot" },
      agents: [
        {
          key: "agent_563_reader",
          name: "Pixel",
          title: "Frontend Dev",
          description: "d",
          instructions: "i",
          memories,
        },
      ],
      channels: [],
      sharedSkills: [],
    };
    return readOpenBotManifest(
      new Map([
        [
          "openbot-transfer.json",
          new TextEncoder().encode(JSON.stringify(manifest)),
        ],
      ]),
    );
  }

  test("a source id is the stable key, with or without the openbot: prefix", () => {
    const bundle = read([
      { id: "openbot:d25371ac-82c6-4a36-9741-297daabea986", text: "A" },
      { external_id: "15a0d0a3-cdf4-4292-b008-e17c5f177697", text: "B" },
    ]);
    expect(bundle.agents[0]?.memories.map((memory) => memory.key)).toEqual([
      "d25371ac-82c6-4a36-9741-297daabea986",
      "15a0d0a3-cdf4-4292-b008-e17c5f177697",
    ]);
    expect(bundle.agents[0]?.memories[0]?.sourceId).toBe(
      "d25371ac-82c6-4a36-9741-297daabea986",
    );
  });

  test("without an id, the positional key is kept for the planner", () => {
    const bundle = read([{ text: "A" }, { content: "B" }]);
    expect(bundle.agents[0]?.memories.map((memory) => memory.key)).toEqual([
      "agent_563_reader:memory-1",
      "agent_563_reader:memory-2",
    ]);
    expect(bundle.agents[0]!.memories[0]).not.toHaveProperty("sourceId");
  });
});
