/*
 * What a Hermes profile is allowed to claim about configuring the app.
 *
 * The profile used to carry the literal `["board_create"]` in `index.ts`: one tool out of the
 * several the platform door lists, and true only for as long as nobody renamed a Backlog or memory
 * tool. `configureToolsOffered` reads the door's own catalogue instead, and this file holds it to
 * that: the names must come from the listing, not a list of its own.
 */
import { describe, expect, test } from "bun:test";
import { configureGuidance } from "@openbot/shared/bot-prompt";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { configureToolsOffered } from "../src/mcp/apps";

const named = (name: string): GrantedTool =>
  ({
    name,
    ref: name,
    description: `${name} description`,
    parameters: undefined as never,
    execute: async () => "",
    searchable: true,
  }) satisfies GrantedTool;

/** The smallest options object `configureToolsOffered` reads: a catalogue and nothing else. */
const optionsWith = (catalogue: GrantedTool[]) =>
  ({
    database: {
      select: () => ({
        from: () => ({
          where: async () => [],
        }),
      }),
    },
    builtinCatalog: async () => catalogue,
  }) as never;

describe("the configure tools a Hermes profile claims", () => {
  test("are the names the door lists, not a list of its own", async () => {
    const catalogue = [
      named("board_list"),
      named("board_create"),
      named("remember_personal_fact"),
      named("skills_propose"),
    ];
    expect(await configureToolsOffered(optionsWith(catalogue))).toEqual([
      "board_list",
      "board_create",
      "remember_personal_fact",
      "skills_propose",
    ]);
  });

  test("include a tool renamed in the catalogue, which a literal would have missed", async () => {
    /*
     * The case the literal fails: the Backlog tools are renamed, and nothing in `index.ts` mentions
     * them any more. Reading the listing, the profile claims the new names; the guidance is written
     * for them as long as one is a name it knows.
     */
    const renamed = [named("backlog_list"), named("backlog_add")];
    const offered = await configureToolsOffered(optionsWith(renamed));
    expect(offered).toEqual(["backlog_list", "backlog_add"]);
    // Neither is a name `configureGuidance` knows, so the section is correctly not written.
    expect(configureGuidance(offered)).toEqual([]);
  });

  test("an empty listing claims nothing, so no configure guidance is written", async () => {
    const offered = await configureToolsOffered(optionsWith([]));
    expect(offered).toEqual([]);
    expect(configureGuidance(offered)).toEqual([]);
  });

  test("a known tool in the listing still asks for the guidance", async () => {
    const offered = await configureToolsOffered(
      optionsWith([named("create_routine")]),
    );
    expect(configureGuidance(offered).join("\n")).toContain("<configure>");
  });
});
