import { expect, test } from "bun:test";
import { letGoHere } from "@/lib/copilot/let-go";

/**
 * #585: a run this browser stops hearing is joined again without stopping the server's run. Letting
 * go of it here aborts the browser's copy of the run, so the steps it asked of this page are not
 * taken a second time and no run of this browser's follows it. The server's half, the Stop, is not
 * touched.
 */

const agent = { detachActiveRun: async () => {} };

test("letting go of a run aborts the browser's copy of it", () => {
  const aborted: unknown[] = [];
  const copilotkit = {
    runHandler: { abortAgentRuns: (which: unknown) => aborted.push(which) },
  };
  letGoHere(copilotkit, agent);
  expect(aborted).toEqual([agent]);
});

test("a runtime without that half, or one that throws, is not a failure", () => {
  expect(() => letGoHere({}, agent)).not.toThrow();
  expect(() =>
    letGoHere(
      {
        runHandler: {
          abortAgentRuns: () => {
            throw new Error("The run is already over.");
          },
        },
      },
      agent,
    ),
  ).not.toThrow();
});
