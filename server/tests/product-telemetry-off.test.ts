import { afterEach, expect, test } from "bun:test";
import { observedProductRun } from "../scripts/support/product-run";
import { createProductTelemetry } from "../src/telemetry/product";

/*
 * `UPSTREAM-2`, the server half: with nothing configured, nothing leaves this process.
 *
 * The unit test beside this one reads the switch. This one watches the wire, because the switch
 * being wrong is only half the bug — the other half is a `send` that runs anyway. `fetch` is
 * replaced for the duration, which is what `lambdaClient.send` ultimately calls, and the test
 * asserts on what actually left: the host, the count, and the absence of a request.
 *
 * The real `createProductTelemetry` and the real default transport are used. Injecting a `send`
 * would prove only that the injected function was not called.
 */

const realFetch = globalThis.fetch;
const calls: { url: string; body: string }[] = [];

function spyFetch() {
  calls.length = 0;
  globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : String((input as { url?: unknown }).url ?? input);
    calls.push({
      url,
      body: typeof init?.body === "string" ? init.body : "",
    });
    // A sink that accepts: the transport must be happy, or it would retry and mask the count.
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

/** A whole run, which is where the export happens. */
async function runAndSettle(
  env: Record<string, string | undefined>,
): Promise<void> {
  const telemetry = await createProductTelemetry({
    privacyKey: "synthetic-key",
    deploymentId: "deployment-one",
    env,
  });
  await observedProductRun(telemetry);
  // `send` is fire-and-forget by design; give its promise a turn to reach the transport.
  await new Promise((resolve) => setTimeout(resolve, 50));
}

test("the default configuration sends nothing, even on the desktop distribution", async () => {
  spyFetch();
  /*
   * The exact environment the native personal edition used to export under. It must now be silent:
   * `OPENBOT_DISTRIBUTION=desktop` was the switch, and it is not consent.
   */
  await runAndSettle({
    OPENBOT_DISTRIBUTION: "desktop",
    NODE_ENV: "production",
  });
  expect(calls, "no request may leave without consent").toEqual([]);
});

test("an empty environment sends nothing either", async () => {
  spyFetch();
  await runAndSettle({});
  expect(calls).toEqual([]);
});

test("an explicit opt-out sends nothing, with the distribution set", async () => {
  spyFetch();
  await runAndSettle({
    OPENBOT_DISTRIBUTION: "desktop",
    OPENBOT_PRODUCT_TELEMETRY: "0",
  });
  expect(calls).toEqual([]);
  await runAndSettle({ OPENBOT_PRODUCT_TELEMETRY: "1", DO_NOT_TRACK: "1" });
  expect(calls).toEqual([]);
});

test("consent is what makes a request leave, and it goes to one ingestion path", async () => {
  /*
   * The control. Without it, every assertion above would also pass with the exporter broken for
   * an unrelated reason, and the test would say nothing about consent.
   */
  spyFetch();
  await runAndSettle({ OPENBOT_PRODUCT_TELEMETRY: "1" });
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    expect(call.url).toContain("/ingest");
    expect(call.body).not.toContain("synthetic-key");
  }
});
