import { expect, test } from "bun:test";
import { runsOnHermes } from "../src/agents/hermes-engine";
import { engineMarkerFor } from "../src/agents/profile-store";

const BRIDGE = "http://127.0.0.1:47821/ag-ui";

test("an explicit engine marker wins over the endpoint", () => {
  expect(runsOnHermes({ engine: "hermes", endpoint: "http://x" }, BRIDGE)).toBe(
    true,
  );
  expect(runsOnHermes({ engine: "langgraph", endpoint: BRIDGE }, BRIDGE)).toBe(
    false,
  );
});

test("without a marker, only the managed bridge endpoint is Hermes", () => {
  expect(runsOnHermes({ endpoint: BRIDGE }, BRIDGE)).toBe(true);
  expect(
    runsOnHermes({ endpoint: "https://other.example/ag-ui" }, BRIDGE),
  ).toBe(false);
  expect(runsOnHermes({ endpoint: BRIDGE }, undefined)).toBe(false);
});

test("a built-in or empty configuration is not Hermes", () => {
  expect(runsOnHermes(null, BRIDGE)).toBe(false);
  expect(runsOnHermes({}, BRIDGE)).toBe(false);
});

test("a new Bot on our endpoint is Hermes when the deployment runs Hermes", () => {
  expect(engineMarkerFor(false, "hermes")).toEqual({ engine: "hermes" });
  expect(engineMarkerFor(false, undefined)).toEqual({});
  // A Bot given its own endpoint is not ours, whatever the deployment runs.
  expect(engineMarkerFor(true, "hermes")).toEqual({});
});
