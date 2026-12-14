import { describe, expect, test } from "bun:test";
import { HermesEventMapper } from "../src/agui";

/*
 * A `MEDIA:` marker in a streamed answer, through the mapper the bridge actually uses.
 *
 * The filter has its own unit tests; this checks the WIRING — that the mapper applies it to deltas,
 * that the held tail is flushed when the run completes, and that the paths come out where the bridge
 * looks for them. Each of those is a way the feature silently stops working while its parts pass.
 */

const mapper = () =>
  new HermesEventMapper(
    { threadId: "t1", runId: "r1" },
    1_000_000,
    (value) => value,
  );

function textOf(events: { type: string; delta?: string }[]): string {
  return events
    .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
    .map((event) => event.delta ?? "")
    .join("");
}

describe("a marker in a streamed answer", () => {
  test("never reaches the person and is recorded for delivery", () => {
    const m = mapper();
    let visible = "";
    for (const delta of [
      "Here it is: ",
      "MEDIA:/tmp/",
      "chart.png",
      " — enjoy.",
    ])
      visible += textOf(m.push({ event: "message.delta", delta }).events);
    const finished = m.push({ event: "run.completed", output: "" }).events;
    visible += textOf(finished);

    expect(visible).not.toContain("MEDIA:");
    expect(visible).not.toContain("chart.png");
    expect(visible).toContain("Here it is:");
    expect(visible).toContain("enjoy.");
    expect(m.mediaPaths).toEqual(["/tmp/chart.png"]);
  });

  test("a marker at the very end of the answer is still delivered", () => {
    /*
     * No trailing whitespace ever arrives, so the filter is still holding the marker when the run
     * completes. Without the flush on completion this file would be stripped from the text and never
     * delivered: the person sees a clean answer and no file at all.
     */
    const m = mapper();
    m.push({ event: "message.delta", delta: "Saved: MEDIA:/tmp/final.pdf" });
    const finished = m.push({ event: "run.completed", output: "" }).events;
    expect(textOf(finished)).not.toContain("MEDIA:");
    expect(m.mediaPaths).toEqual(["/tmp/final.pdf"]);
  });

  test("an answer with no marker is unchanged", () => {
    const m = mapper();
    let visible = "";
    visible += textOf(
      m.push({ event: "message.delta", delta: "All done." }).events,
    );
    visible += textOf(m.push({ event: "run.completed", output: "" }).events);
    expect(visible).toBe("All done.");
    expect(m.mediaPaths).toEqual([]);
  });

  test("an answer delivered whole at completion is filtered too", () => {
    /*
     * A model that streamed no deltas leaves its whole answer on the completion event. That text
     * goes through the same filter, or this path would put a raw marker in front of the person.
     */
    const m = mapper();
    const events = m.push({
      event: "run.completed",
      output: "Done. MEDIA:/tmp/whole.pdf",
    }).events;
    expect(textOf(events)).not.toContain("MEDIA:");
    expect(m.mediaPaths).toEqual(["/tmp/whole.pdf"]);
  });
});
