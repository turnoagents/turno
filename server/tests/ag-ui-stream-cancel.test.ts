import { expect, test } from "bun:test";
import { runHttpRequest, transformHttpEventStream } from "@ag-ui/client";

/*
 * #698 — leaving a conversation must cancel the response the browser is reading.
 *
 * `transformHttpEventStream` used to subscribe to the HTTP observable eagerly and return a
 * detached Subject. Unsubscribing from that Subject never reached the HTTP subscription, so the
 * fetch's reader was never cancelled and the connection stayed open. This is the primitive the
 * conversation's `detachActiveRun` relies on.
 */
test("unsubscribing the transformed stream cancels the HTTP body", async () => {
  const encoder = new TextEncoder();
  let cancelled = false;
  let reads = 0;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          'data: {"type":"RUN_STARTED","threadId":"thread","runId":"run"}\n\n',
        ),
      );
      // Deliberately never closes: a live run's stream, not a finished response.
    },
    pull() {
      reads++;
    },
    cancel() {
      cancelled = true;
    },
  });
  const source = transformHttpEventStream(
    runHttpRequest(async () =>
      Promise.resolve(
        new Response(body, {
          headers: { "content-type": "text/event-stream" },
        }),
      ),
    ),
  );

  let subscription: { unsubscribe: () => void } | undefined;
  let received = 0;
  const firstEvent = new Promise<void>((resolve) => {
    subscription = source.subscribe({
      next: () => {
        received += 1;
        resolve();
      },
    });
  });

  await Promise.race([
    firstEvent,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("no event from the stream")), 2_000),
    ),
  ]);
  expect(received).toBeGreaterThan(0);
  subscription?.unsubscribe();

  for (let waited = 0; waited < 1_000 && !cancelled; waited += 10)
    await Bun.sleep(10);
  expect(cancelled).toBe(true);
  expect(reads).toBeGreaterThanOrEqual(0);
});
