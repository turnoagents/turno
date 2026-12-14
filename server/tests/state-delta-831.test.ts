import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * #831. CopilotKit 1.92.1 drops every STATE_DELTA operation whose `path` or `from` can reach a
 * prototype (CopilotKit #8073, fixing #8071). The fix lives in an internal module the package does
 * not export, so the test loads the artifact that actually ships: the same file the BuiltInAgent's
 * converter imports when it normalizes the model's state events.
 *
 * The property is on the DELTA that is forwarded, not on the tracked copy: the operation must never
 * leave the server, because the browser applies it next. `normalizeStateDelta` also applies it to
 * its own clone, but that clone is private, so the forwarded delta is what this test can see.
 */
const require = createRequire(import.meta.url);
const runtimeRoot = dirname(
  require.resolve("@copilotkit/runtime/package.json"),
);

type Operation = Record<string, unknown>;

type Normalizer = (event: Record<string, unknown>) => Record<string, unknown>[];

const { createStateEventNormalizer } = (await import(
  pathToFileURL(join(runtimeRoot, "dist/agent/state-delta.mjs")).href
)) as { createStateEventNormalizer: (state: unknown) => Normalizer };

/** The delta the normalizer would forward, after dropping forbidden operations. */
function forwarded(
  delta: Operation[],
  initialState: Record<string, unknown> = {},
): Operation[] {
  const events = createStateEventNormalizer(initialState)({
    type: "STATE_DELTA",
    delta,
  });
  const last = events.at(-1) as { delta: Operation[] };
  return last.delta;
}

const forbidden: { label: string; operation: Operation }[] = [
  {
    label: "a __proto__ at the root",
    operation: { op: "add", path: "/__proto__", value: { polluted: true } },
  },
  {
    label: "a __proto__ under an ordinary field",
    operation: { op: "replace", path: "/settings/__proto__", value: {} },
  },
  {
    label: "constructor/prototype on the state itself",
    operation: {
      op: "add",
      path: "/constructor/prototype/polluted",
      value: true,
    },
  },
  {
    label: "constructor/prototype under an ordinary field",
    operation: {
      op: "add",
      path: "/settings/constructor/prototype/polluted",
      value: true,
    },
  },
  {
    label: "a __proto__ in from on copy",
    operation: { op: "copy", from: "/__proto__", path: "/copied" },
  },
  {
    label: "constructor/prototype in from on move",
    operation: { op: "move", from: "/constructor/prototype", path: "/moved" },
  },
  {
    label: "a __proto__ in from on move",
    operation: { op: "move", from: "/settings/__proto__", path: "/moved" },
  },
  {
    label: "a remove through __proto__",
    operation: { op: "remove", path: "/__proto__/polluted" },
  },
];

test("drops every STATE_DELTA operation that could reach a prototype", () => {
  for (const { label, operation } of forbidden) {
    expect({ label, delta: forwarded([operation]) }).toEqual({
      label,
      delta: [],
    });
  }
  // A clean object still inherits from Object.prototype, and the attempt left no trace there.
  expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
});

test("keeps ordinary operations, including own constructor and prototype fields", () => {
  const delta: Operation[] = [
    { op: "add", path: "/answer", value: 42 },
    { op: "add", path: "/settings", value: {} },
    // A lone constructor or prototype is an ordinary own property on plain-object state; only the
    // pair can reach a function's prototype.
    { op: "add", path: "/settings/constructor", value: "own value" },
    { op: "add", path: "/settings/prototype", value: "own value" },
    { op: "add", path: "/list", value: [] },
    { op: "add", path: "/list/-", value: "first" },
    { op: "replace", path: "/answer", value: 43 },
    { op: "test", path: "/answer", value: 43 },
    { op: "copy", from: "/answer", path: "/copied" },
    { op: "move", from: "/copied", path: "/moved" },
    { op: "remove", path: "/moved" },
  ];
  expect(forwarded(delta)).toEqual(delta);
  expect(Object.getPrototypeOf({})).toBe(Object.prototype);
});

test("a forbidden operation does not stop the ones around it", () => {
  const safeBefore = { op: "add", path: "/before", value: 1 };
  const safeAfter = { op: "add", path: "/after", value: 2 };
  expect(
    forwarded([
      safeBefore,
      { op: "add", path: "/__proto__", value: {} },
      safeAfter,
    ]),
  ).toEqual([safeBefore, safeAfter]);
});
