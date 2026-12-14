import { describe, expect, test } from "bun:test";
import { ENGINE_MEMORY, serviceMemoryLimit } from "./engine-memory";
import spec from "./engine-memory.json";

/**
 * The one rule about memory, and the arithmetic behind it.
 *
 * These are the assertions that would have caught the 14/11 defect: a total of 4 GiB passing the
 * readiness screen and then failing the CLI's own check at Start, because the CLI measures FREE
 * memory with the stack up.
 */
describe("what the engine must give Turno", () => {
  test("the recommendation is the CLI's free memory plus the stack plus a margin", () => {
    expect(ENGINE_MEMORY.recommendedMemoryMib).toBe(
      ENGINE_MEMORY.cliFreeMib +
        ENGINE_MEMORY.idleStackMib +
        ENGINE_MEMORY.headroomMib,
    );
    // The old piso was exactly the CLI's free figure, and the stack takes its share before the CLI
    // is asked — so the recommendation must be above it.
    expect(ENGINE_MEMORY.recommendedMemoryMib).toBeGreaterThan(
      ENGINE_MEMORY.cliFreeMib,
    );
  });

  /*
   * THE BLOCKING BAR IS A TOTAL, AND IT INCLUDES THE STACK (Vértice, 16/11). The CLI asks for 4 GiB
   * FREE with the stack already running; an engine of exactly 4 GiB total leaves about 3.25 GiB
   * free, which is why the old bar passed machines that then failed Start. The bar is the top of
   * that measured band (4.00–4.75 GiB), and the recommendation adds the headroom above it. No
   * machine that works today is refused: 4.75–5.5 GiB runs, with the Status window's warning.
   */
  test("the blocking bar adds the running stack to the CLI's free figure", () => {
    expect(ENGINE_MEMORY.blockingMemoryMib).toBe(
      ENGINE_MEMORY.cliFreeMib + ENGINE_MEMORY.idleStackMib,
    );
    expect(ENGINE_MEMORY.blockingMemoryMib).toBeGreaterThan(
      ENGINE_MEMORY.cliFreeMib,
    );
    expect(
      ENGINE_MEMORY.recommendedMemoryMib - ENGINE_MEMORY.blockingMemoryMib,
    ).toBe(ENGINE_MEMORY.headroomMib);
  });

  test("the machine Turno creates can report an engine that passes", () => {
    // `podman machine init --memory 6144` reports 5922 MiB, the engine's own overhead taken off.
    const reported = Math.floor(ENGINE_MEMORY.machineMemoryMib * (5922 / 6144));
    expect(reported).toBeGreaterThanOrEqual(ENGINE_MEMORY.recommendedMemoryMib);
  });

  test("every service limit is above the peak it was measured at", () => {
    // The peaks from the issue's measurement, in MiB, kept here so the file cannot drift under them.
    const peaks: Record<string, number> = {
      server: 402,
      hermes: 339,
      postgres: 167,
      worker: 84,
      "agent-computer": 100,
    };
    for (const [service, peak] of Object.entries(peaks)) {
      const limit = ENGINE_MEMORY.serviceLimitsMib[service];
      expect(limit, service).toBeDefined();
      expect(limit as number).toBeGreaterThan(peak * 1.5);
    }
  });

  test("the limits are ceilings, and the peaks all at once still fit", () => {
    const limits = Object.values(ENGINE_MEMORY.serviceLimitsMib);
    // Every service growing to its ceiling at the same moment is pathological, but the machine must
    // not start killing services when it happens.
    expect(limits.reduce((sum, mib) => sum + mib, 0)).toBeLessThanOrEqual(
      ENGINE_MEMORY.machineMemoryMib,
    );
    // And the measured peaks together are what the minimum was built from.
    expect(ENGINE_MEMORY.peakStackMib).toBeLessThanOrEqual(
      ENGINE_MEMORY.idleStackMib + ENGINE_MEMORY.headroomMib,
    );
  });

  test("a limit is written the way Compose writes one", () => {
    expect(serviceMemoryLimit("server")).toBe("768m");
    expect(serviceMemoryLimit("nobody")).toBeUndefined();
  });

  test("the file's own numbers are whole and positive", () => {
    for (const [key, value] of Object.entries(spec)) {
      if (key.startsWith("_") || key === "service_limits_mib") continue;
      expect(Number.isInteger(value as number), key).toBe(true);
      expect(value as number).toBeGreaterThan(0);
    }
  });
});
