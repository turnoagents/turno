import { expect, test } from "bun:test";
import {
  type ChatGateInput,
  chatGate,
  type LocalFailure,
  type LocalReason,
  type LocalReport,
  localFailures,
  type Shortfall,
} from "./localEvalCli";
import {
  engineBelowRecommendedSaid,
  engineTooSmallSaid,
  localReadiness,
  type ReadinessInput,
  resourcesShortSaid,
} from "./localReadiness";

const reasons: LocalReason[] = [
  "authentication-required",
  "eula-acceptance-required",
  "eula-unavailable",
  "eula-declined",
  "release-unavailable",
  "feature-disabled",
  "unsupported-platform",
  "unsupported-engine",
  "port-unavailable",
  "docker-unavailable",
  "update-recovery-required",
  "incompatible-release",
  "local-command-busy",
  "local-command-failed",
  "confirmation-required",
  "dashboard-unavailable",
  "browser-open-failed",
  "resources-short",
  "unrecognized",
];

function report(overrides: Partial<LocalReport> = {}): LocalReport {
  return {
    outcome: "completed",
    stack: null,
    reason: null,
    readiness: "unknown",
    licence: "unknown",
    licenceExpiresAt: null,
    checksPassed: false,
    ...overrides,
  };
}

function future(readiness: string, licence: string): LocalReport {
  return { ...report(), readiness, licence } as unknown as LocalReport;
}

const base: ReadinessInput = {
  runtime: "running",
  intelligence: report(),
  openBot: "connected",
  provider: "validated",
};

function hasText(said: string, slug: string): boolean {
  return said.toLowerCase().includes(slug);
}

test("every reason gives a plain, non-empty sentence without its own name or Intelligence's", () => {
  for (const reason of reasons) {
    const rows = localReadiness({
      ...base,
      intelligence: report({ outcome: "blocked", reason }),
    });
    for (const row of Object.values(rows)) {
      expect(row.said.length).toBeGreaterThan(0);
      expect(row.said).not.toContain("!");
      expect(row.said).not.toContain("Intelligence");
      expect(hasText(row.said, reason)).toBe(false);
    }
    expect(rows.intelligence.state).toBe("blocked");
  }
});

test("every failure gives a plain, non-empty sentence without its own name or Intelligence's", () => {
  for (const failure of localFailures) {
    const rows = localReadiness({ ...base, intelligence: failure });
    expect(rows.intelligence.said.length).toBeGreaterThan(0);
    expect(rows.intelligence.said).not.toContain("!");
    expect(rows.intelligence.said).not.toContain("Intelligence");
    expect(hasText(rows.intelligence.said, failure)).toBe(false);
    expect(rows.intelligence.state).toBe("blocked");
  }
});

test("the reason and failure lists in this test match the source", () => {
  expect(new Set(reasons).size).toBe(19);
  expect(localFailures.length).toBe(18);
});

test("Docker reasons block the runtime when the probe has no answer", () => {
  const rows = localReadiness({
    ...base,
    runtime: "unknown",
    intelligence: report({ outcome: "blocked", reason: "docker-unavailable" }),
  });
  expect(rows.runtime).toEqual({
    state: "blocked",
    said: "Turno can't reach the software it runs on. Retry to start it again.",
    action: "retry",
  });
  expect(rows.intelligence.state).toBe("blocked");
  const engine = localReadiness({
    ...base,
    runtime: "unknown",
    intelligence: report({ outcome: "blocked", reason: "unsupported-engine" }),
  });
  expect(engine.runtime.said).toBe(
    "Turno can't run on this computer as it's set up.",
  );
  expect(engine.runtime.action).toBeUndefined();
});

test("a running probe is not overridden by the CLI", () => {
  const rows = localReadiness({
    ...base,
    intelligence: report({ outcome: "blocked", reason: "docker-unavailable" }),
  });
  expect(rows.runtime.state).toBe("ready");
});

test("runtime probe maps directly", () => {
  expect(localReadiness({ ...base, runtime: "running" }).runtime.state).toBe(
    "ready",
  );
  expect(localReadiness({ ...base, runtime: "not-running" }).runtime).toEqual({
    state: "blocked",
    said: "The software Turno runs on isn't running.",
    action: "retry",
  });
  expect(localReadiness({ ...base, runtime: "unknown" }).runtime.state).toBe(
    "unknown",
  );
});

test("specific wording and actions", () => {
  const said = (intelligence: ReadinessInput["intelligence"]) =>
    localReadiness({ ...base, intelligence }).intelligence;
  expect(
    said(report({ outcome: "blocked", reason: "port-unavailable" })),
  ).toEqual({
    state: "blocked",
    said: "Another app is using a network port Turno needs. Quit that app, then Retry.",
    action: "retry",
  });
  expect(
    said(report({ outcome: "blocked", reason: "authentication-required" })),
  ).toEqual({
    state: "blocked",
    said: "Sign in to CopilotKit.",
    action: "sign-in",
  });
  expect(said("cancelled").action).toBe("retry");
  expect(said("cancelled").said).toBe(
    "Stopped at your request before it finished.",
  );
  expect(
    said(report({ outcome: "blocked", reason: "local-command-busy" })).said,
  ).toBe("Turno is still busy with another step. Wait a moment, then Retry.");
  expect(said("timeout")).toEqual({
    state: "blocked",
    said: "Turno took too long to set up, so it stopped waiting. What it already downloaded is kept, so Retry picks up from there.",
    action: "restart-intelligence",
  });
  expect(said("unexpected-exit").said).toBe(
    "Part of Turno stopped without saying why. Retry. If it stops again, copy the logs below.",
  );
  // A setup the CLI itself failed says so, not only that the back end could not start.
  expect(
    said(report({ outcome: "failed", reason: "local-command-failed" })).said,
  ).toBe(
    "Setup stopped partway through with an error. Retry. If it stops again, copy the logs below.",
  );
  // The CLI's resource check: which resource is short and where to raise it, on each engine.
  const short = (shortfall: Partial<Shortfall>) =>
    said(
      report({
        outcome: "failed",
        reason: "resources-short",
        shortfall: {
          podman: false,
          cpu: false,
          memory: false,
          disk: false,
          ...shortfall,
        },
      }),
    );
  expect(short({ disk: true })).toEqual({
    state: "blocked",
    said: "Docker Desktop is out of disk space. Turno needs 40 GB free. Raise the disk limit in Docker Desktop > Settings > Resources, or free space in Docker, then Retry.",
    action: "retry",
  });
  expect(short({ cpu: true }).said).toBe(
    "Docker Desktop doesn't have enough CPUs. Turno needs 4 CPUs. Raise the CPU limit in Docker Desktop > Settings > Resources, then Retry.",
  );
  expect(short({ memory: true }).said).toBe(
    "Docker Desktop doesn't have enough memory. Turno needs 4 GB of free memory. Raise the memory limit in Docker Desktop > Settings > Resources, then Retry.",
  );
  expect(short({ cpu: true, memory: true, disk: true }).said).toBe(
    "Docker Desktop doesn't have enough CPUs, memory and disk space. Turno needs 4 CPUs, 4 GB of free memory and 40 GB free. Raise the limits in Docker Desktop > Settings > Resources, or free space in Docker, then Retry.",
  );
  expect(short({ podman: true, disk: true }).said).toBe(
    "Turno is out of disk space. It needs 40 GB free. Stop your Podman machine, run podman machine set --disk-size 160, start it again, then Retry.",
  );
  // With the CLI's own numbers, as `local_eval.rs` reads them from its error.
  expect(
    short({ disk: true, cpus: "9.8", memoryGb: "18.9", diskGb: "0" }).said,
  ).toBe(
    "Docker Desktop has 0 GB of free disk space. Turno needs 40 GB. Raise the disk limit in Docker Desktop > Settings > Resources, or free space in Docker, then Retry.",
  );
  expect(
    short({ cpu: true, cpus: "2", memoryGb: "5.2", diskGb: "51" }).said,
  ).toBe(
    "Docker Desktop has 2 CPUs. Turno needs 4. Raise the CPU limit in Docker Desktop > Settings > Resources, then Retry.",
  );
  expect(short({ memory: true, memoryGb: "2.9" }).said).toBe(
    "Docker Desktop has 2.9 GB of free memory. Turno needs 4 GB. Raise the memory limit in Docker Desktop > Settings > Resources, then Retry.",
  );
  expect(
    short({ cpu: true, disk: true, cpus: "2", memoryGb: "6", diskGb: "12" })
      .said,
  ).toBe(
    "Docker Desktop has 2 CPUs and 12 GB of free disk space. Turno needs 4 CPUs and 40 GB of free disk space. Raise the limits in Docker Desktop > Settings > Resources, or free space in Docker, then Retry.",
  );
  // Turno's own check after a start that failed (`local_eval::checked_call`), as it reports
  // each case. A nearly full disk is said as k3s's, beside the 40 GB only when it is below it.
  expect(
    short({
      podman: true,
      disk: true,
      diskGb: "30.5",
      nearlyFull: true,
      diskSizeGb: "1006.8",
      wsl: true,
      drive: "C:",
    }).said,
  ).toBe(
    "Turno is nearly out of disk space. It has 30.5 GB free of 1006.8 GB. It needs 40 GB. Free up space on drive C:, then Retry.",
  );
  expect(
    short({ podman: true, disk: true, diskGb: "30", wsl: true, drive: "C:" })
      .said,
  ).toBe(
    "Turno has 30 GB of free disk space. It needs 40 GB. Free up space on drive C:, then Retry.",
  );
  // On Windows, never `podman machine set --disk-size`: Podman refuses it for WSL machines, even
  // when WSL did not say which drive holds the disk.
  expect(short({ podman: true, disk: true, wsl: true }).said).toBe(
    "Turno is out of disk space. It needs 40 GB free. Free up space on the drive Turno is installed on, then Retry.",
  );
  expect(
    short({
      disk: true,
      diskGb: "160",
      nearlyFull: true,
      diskSizeGb: "1827.9",
    }).said,
  ).toBe(
    "Turno is nearly out of disk space. Docker Desktop has 160 GB free of 1827.9 GB. Raise the disk limit in Docker Desktop > Settings > Resources, or free space in Docker, then Retry.",
  );
  expect(
    short({
      podman: true,
      disk: true,
      diskGb: "8",
      nearlyFull: true,
      diskSizeGb: "60",
    }).said,
  ).toBe(
    "Turno is nearly out of disk space. It has 8 GB free of 60 GB. It needs 40 GB. Stop your Podman machine, run podman machine set --disk-size 160, start it again, then Retry.",
  );
  // Space was freed and k3s still says the disk is low: wait, rather than free more.
  expect(
    short({ podman: true, recovering: true, wsl: true, drive: "C:" }),
  ).toEqual({
    state: "blocked",
    said: "Turno is recovering from low disk space. Wait a few minutes, then Retry.",
    action: "retry",
  });
  // A back end that runs but does not answer, with Turno's check of its disk, and without.
  const degraded = (shortfall?: Partial<Shortfall>) =>
    said(
      report({
        readiness: "degraded",
        licence: "valid",
        ...(shortfall
          ? {
              shortfall: {
                podman: true,
                cpu: false,
                memory: false,
                disk: false,
                ...shortfall,
              },
            }
          : {}),
      }),
    );
  expect(degraded({ recovering: true, wsl: true, drive: "C:" })).toEqual({
    state: "blocked",
    said: "Turno is recovering from low disk space. Wait a few minutes, then Retry.",
    action: "restart-intelligence",
  });
  expect(
    degraded({
      disk: true,
      diskGb: "30.5",
      nearlyFull: true,
      diskSizeGb: "1006.8",
      wsl: true,
      drive: "C:",
    }).said,
  ).toBe(
    "Turno is nearly out of disk space. It has 30.5 GB free of 1006.8 GB. It needs 40 GB. Free up space on drive C:, then Retry.",
  );
  expect(degraded().said).toBe("Turno didn't answer in time. Start it again.");
  // The account step's check before a first setup, on Windows.
  expect(
    engineTooSmallSaid({
      podman: true,
      cpu: false,
      memory: false,
      disk: true,
      wsl: true,
      drive: "C:",
    }),
  ).toBe(
    "Turno is out of disk space. It needs 40 GB free. Free up space on drive C:, then Try again.",
  );
  // A report that does not say which is still about resources, never "partway through".
  expect(
    said(report({ outcome: "failed", reason: "resources-short" })).said,
  ).toBe(
    "Docker Desktop doesn't give Turno enough CPUs, memory or disk space. Raise them in Docker Desktop > Settings > Resources, then Retry.",
  );
  expect(said("unavailable").action).toBeUndefined();
  expect(said("unverified").action).toBe("repair");
  expect(said("invalid-json")).toEqual({
    state: "blocked",
    said: "Turno got an answer it couldn't read. Retry. If it happens again, copy the logs below.",
  });
});

test("a blocked or failed report with no reason still blocks", () => {
  for (const outcome of ["blocked", "failed"] as const) {
    const row = localReadiness({
      ...base,
      intelligence: report({ outcome, reason: null }),
    }).intelligence;
    expect(row.state).toBe("blocked");
    expect(row.action).toBe("restart-intelligence");
  }
});

test("a v1 report is unknown, never ready", () => {
  const row = localReadiness(base).intelligence;
  expect(row).toEqual({
    state: "unknown",
    said: "Turno started, and hasn't said yet whether it's ready.",
  });
  expect(
    localReadiness({ ...base, intelligence: null }).intelligence.state,
  ).toBe("unknown");
});

test("no v1 input ever gives an Intelligence row of ready", () => {
  const inputs: ReadinessInput["intelligence"][] = [
    null,
    ...localFailures,
    ...reasons.map((reason) => report({ outcome: "blocked", reason })),
    ...reasons.map((reason) => report({ outcome: "completed", reason })),
    report(),
    report({ outcome: "failed" }),
    report({ outcome: "blocked" }),
  ];
  for (const intelligence of inputs) {
    expect(
      localReadiness({ ...base, intelligence }).intelligence.state,
    ).not.toBe("ready");
  }
});

test("only exactly ready and valid on a completed report is ready", () => {
  expect(
    localReadiness({ ...base, intelligence: future("ready", "valid") })
      .intelligence.state,
  ).toBe("ready");
  for (const [readiness, licence] of [
    ["not-ready", "valid"],
    ["ready", "expired"],
    ["ready", "unknown"],
    ["unknown", "valid"],
    ["Ready", "valid"],
  ]) {
    expect(
      localReadiness({ ...base, intelligence: future(readiness, licence) })
        .intelligence.state,
    ).not.toBe("ready");
  }
  const failed = {
    ...future("ready", "valid"),
    outcome: "failed",
  } as LocalReport;
  expect(
    localReadiness({ ...base, intelligence: failed }).intelligence.state,
  ).not.toBe("ready");
});

test("Turno and provider rows", () => {
  expect(localReadiness({ ...base, openBot: "connected" }).openBot.state).toBe(
    "ready",
  );
  expect(
    localReadiness({ ...base, openBot: "not-connected" }).openBot,
  ).toMatchObject({ state: "blocked", action: "restart-openbot" });
  expect(localReadiness({ ...base, openBot: "unknown" }).openBot.state).toBe(
    "unknown",
  );
  expect(
    localReadiness({ ...base, provider: "validated" }).provider.state,
  ).toBe("ready");
  expect(
    localReadiness({ ...base, provider: "invalid" }).provider,
  ).toMatchObject({
    state: "blocked",
    said: "The AI provider rejected the key.",
  });
  expect(
    localReadiness({ ...base, provider: "unvalidated" }).provider.state,
  ).toBe("unknown");
});

test("rows are independent", () => {
  const before = localReadiness(base);
  const changed = (input: ReadinessInput) => {
    const after = localReadiness(input);
    return (Object.keys(after) as (keyof typeof after)[]).filter(
      (key) => JSON.stringify(after[key]) !== JSON.stringify(before[key]),
    );
  };
  // A base that is down also settles the services line, which then only waits for it (Atlas,
  // 27/11): one cause, one sentence, not two rows saying the same thing.
  expect(changed({ ...base, runtime: "not-running" })).toEqual([
    "runtime",
    "intelligence",
  ]);
  expect(
    localReadiness({ ...base, runtime: "not-running" }).intelligence.said,
  ).toBe("Waiting for Base.");
  expect(changed({ ...base, openBot: "not-connected" })).toEqual(["openBot"]);
  expect(changed({ ...base, provider: "invalid" })).toEqual(["provider"]);
  expect(changed({ ...base, intelligence: "timeout" })).toEqual([
    "intelligence",
  ]);
  expect(
    changed({
      ...base,
      intelligence: report({ outcome: "blocked", reason: "port-unavailable" }),
    }),
  ).toEqual(["intelligence"]);
});

// chatGate does not take the runtime. So the direction that holds is: if every row is ready, chat
// is open; and if chat is open, the Intelligence, Turno and provider rows are ready (the runtime
// row may still be unknown or blocked).
test("agrees with chatGate", () => {
  const intelligences: ChatGateInput["intelligence"][] = [
    null,
    "timeout",
    report(),
    report({ outcome: "blocked", reason: "authentication-required" }),
    future("ready", "valid"),
    future("ready", "expired"),
  ];
  const runtimes: ReadinessInput["runtime"][] = [
    "running",
    "not-running",
    "unknown",
  ];
  const openBots: ChatGateInput["openBot"][] = [
    "connected",
    "not-connected",
    "unknown",
  ];
  const providers: ChatGateInput["provider"][] = [
    "validated",
    "invalid",
    "unvalidated",
  ];
  let allReady = 0;
  for (const intelligence of intelligences)
    for (const runtime of runtimes)
      for (const openBot of openBots)
        for (const provider of providers) {
          const rows = localReadiness({
            runtime,
            intelligence,
            openBot,
            provider,
          });
          const open = chatGate({ intelligence, openBot, provider }).open;
          const every = Object.values(rows).every((r) => r.state === "ready");
          const three = [rows.intelligence, rows.openBot, rows.provider].every(
            (r) => r.state === "ready",
          );
          if (every) {
            allReady += 1;
            expect(open).toBe(true);
          }
          // A base known to be down makes the services row wait, by design: the gate speaks about
          // the services themselves, so the comparison only holds while the base is up.
          if (runtime !== "not-running") expect(three).toBe(open);
        }
  expect(allReady).toBe(1);
});

test("types: the failure and reason inputs are the upstream ones", () => {
  const failure: LocalFailure = "spawn";
  expect(
    localReadiness({ ...base, intelligence: failure }).intelligence.said,
  ).toBe("Turno couldn't run part of its own software. Retry.");
});

test("each readiness state of a valid licence has its own row", () => {
  const row = (readiness: LocalReport["readiness"]) =>
    localReadiness({
      ...base,
      intelligence: report({ readiness, licence: "valid" }),
    }).intelligence;
  expect(row("ready")).toEqual({
    state: "ready",
    said: "Turno is ready.",
  });
  expect(row("starting")).toEqual({
    state: "unknown",
    said: "Turno is starting.",
  });
  expect(row("stopped")).toEqual({
    state: "blocked",
    said: "Turno's services are stopped.",
    action: "start-intelligence",
  });
  expect(row("degraded")).toEqual({
    state: "blocked",
    said: "Turno didn't answer in time. Start it again.",
    action: "restart-intelligence",
  });
  expect(row("unknown")).toEqual({
    state: "unknown",
    said: "Turno started, and hasn't said yet whether it's ready.",
  });
});

test("a licence that is not valid blocks a ready Intelligence", () => {
  const row = (licence: LocalReport["licence"]) =>
    localReadiness({
      ...base,
      intelligence: report({ readiness: "ready", licence }),
    }).intelligence;
  expect(row("expired")).toEqual({
    state: "blocked",
    said: "The evaluation licence has expired.",
  });
  expect(row("missing")).toEqual({
    state: "blocked",
    said: "Turno has no evaluation licence on this computer.",
  });
  expect(row("invalid")).toEqual({
    state: "blocked",
    said: "The evaluation licence is not valid.",
  });
  expect(row("organization-mismatch")).toEqual({
    state: "blocked",
    said: "The licence belongs to a different organization.",
  });
  expect(row("unknown").state).toBe("unknown");
});

test("a licence expiring in four days is ready with a warning", () => {
  const now = Date.parse("2026-10-21T18:00:00Z");
  const expiring = (licenceExpiresAt: string) =>
    localReadiness({
      ...base,
      now,
      intelligence: report({
        readiness: "ready",
        licence: "valid",
        licenceExpiresAt,
      }),
    }).intelligence;
  expect(expiring("2026-10-25T18:00:00.000Z")).toEqual({
    state: "ready",
    said: "Turno is ready. Its evaluation licence expires within 5 days.",
  });
  expect(expiring("2026-10-27T18:00:00.000Z")).toEqual({
    state: "ready",
    said: "Turno is ready.",
  });
});

/*
 * Every way the back end's setup, start or update can stop, as a person reads it. A tester could
 * not tell what "The back end's disk is nearly full. Podman has 30.5 GB free…" wanted of them. The
 * rule: what happened, then what to do, in plain words. The CLI's words, the engine and the back
 * end are for the log and the logs a person copies from the same card. A product is named only
 * where the person has to act in it: Docker Desktop's settings, or a Podman command they run.
 */
const TECHNICAL = [
  /Podman/i,
  /\bWSL\b/,
  /Windows Subsystem for Linux/i,
  /\bengines?\b/i,
  /back ?end/i,
  /\bk3[sd]\b/i,
  /\bHelm\b/,
  /kubectl/i,
  /\bCLI\b/,
  /\bCompose\b/,
  /\bcontainers?\b/i,
  /\brootful\b/i,
  /\bcluster\b/i,
  /Intelligence/,
];

/** The instructions a person follows inside Podman: the one place its name stays. */
const ACTS_IN_PODMAN =
  /Stop your Podman machine|run podman machine set(?: --[a-z-]+(?: \d+)?)+|raise them with podman machine set|your Podman machine/g;

function plain(said: string): string[] {
  const left = said.replace(ACTS_IN_PODMAN, "");
  return TECHNICAL.filter((word) => word.test(left)).map(
    (word) => `${left.match(word)?.[0]} in: ${said}`,
  );
}

test("every way setup, start or update can stop is said in plain words, with what to do", () => {
  const said: string[] = [];
  const row = (intelligence: ReadinessInput["intelligence"]) =>
    said.push(localReadiness({ ...base, intelligence }).intelligence.said);
  for (const reason of reasons)
    row(report({ outcome: "blocked", reason, stack: null }));
  for (const failure of localFailures) row(failure);
  for (const licence of [
    "expired",
    "missing",
    "invalid",
    "organization-mismatch",
  ])
    row(future("ready", licence));
  for (const readiness of [
    "ready",
    "starting",
    "stopped",
    "degraded",
    "unknown",
  ])
    row(future(readiness, "valid"));
  row(null);
  // Short of something, on Docker Desktop, on Turno's own Podman machine, and in WSL.
  const resources = [
    { cpu: true },
    { memory: true },
    { disk: true },
    { cpu: true, memory: true, disk: true },
    {},
  ];
  for (const engine of [
    { podman: false },
    { podman: true },
    { podman: true, wsl: true, drive: "C:" },
  ])
    for (const short of resources)
      for (const extra of [
        {},
        { cpus: "3.7", memoryGb: "2.9", diskGb: "12" },
        { nearlyFull: true, diskGb: "30.5", diskSizeGb: "1006.8" },
        { recovering: true },
      ]) {
        const shortfall = {
          cpu: false,
          memory: false,
          disk: false,
          ...engine,
          ...short,
          ...extra,
        };
        said.push(resourcesShortSaid(shortfall), engineTooSmallSaid(shortfall));
      }
  const rows = localReadiness({
    runtime: "not-running",
    intelligence: report({ reason: "unsupported-engine", outcome: "blocked" }),
    openBot: "not-connected",
    provider: "invalid",
  });
  said.push(rows.runtime.said, rows.openBot.said);
  said.push(
    localReadiness({ ...base, runtime: "unknown", intelligence: null }).runtime
      .said,
  );

  expect(said.flatMap(plain)).toEqual([]);
  // Each stop that the person can do something about says what: a Retry, a setting, a command.
  for (const sentence of said) expect(sentence).toMatch(/^[A-Z][^—]*[.]$/);
});

/*
 * RAM (#94): the engine check and the CLI's check must ask for the same amount of memory.
 *
 * The CLI wants 4 GB *free* with OpenBot's stack already running, and the stack takes about
 * 0.75 GB first. So an engine of 4 GB totals — the number this screen used to name — passed here
 * and then failed Start with "not enough resources": the person raised the limit to exactly what
 * the screen asked for and the next screen still refused. The gate blocks below 4.75 GB of total
 * (4,866 MiB: 4 free plus the measured stack), and 5 GB is allowed with the advice sentence instead
 * of being refused.
 */
test("the blocked sentence names the memory that leaves the stack room, not the bare floor", () => {
  const short = engineTooSmallSaid({
    podman: false,
    cpu: false,
    memory: true,
    disk: false,
    memoryGb: "3.9",
  });
  /*
   * THE BAR THAT BLOCKS IS THE CLI'S FREE FIGURE PLUS THE STACK (Vértice, 16/11), not the 5.5 GB
   * recommendation: an engine of 4 GB cannot leave the CLI its 4 free, so it is refused, and a 5 GB
   * one can, so it runs and is warned about. The sentence still names 5.5 because that is the figure
   * that leaves the engine and the stack room: 4.29 GiB measured 3.3 GiB available at setup.
   */
  expect(short).toBe(
    "Docker Desktop has 3.9 GB of free memory. Turno needs 5.5 GB. Raise the memory limit in Docker Desktop > Settings > Resources, then Try again.",
  );
  // And the figure the CLI itself names, at Start, is unchanged: that check really does want 4.
  expect(
    resourcesShortSaid({
      podman: false,
      cpu: false,
      memory: true,
      disk: false,
      memoryGb: "3.9",
    }),
  ).toBe(
    "Docker Desktop has 3.9 GB of free memory. Turno needs 4 GB. Raise the memory limit in Docker Desktop > Settings > Resources, then Retry.",
  );
});

/*
 * NO MACHINE THAT WORKS TODAY MAY BECOME REFUSED (Atlas, 16/11). The engine between the blocking
 * bar and the recommended figure works and is warned about; the sentence has to name both numbers
 * and where to raise it. Above the recommendation there is nothing to say.
 */
test("an engine below the recommendation is warned about, never blocked", () => {
  expect(engineBelowRecommendedSaid(4096)).not.toBeNull();
  expect(engineBelowRecommendedSaid(4608)).toContain(
    "less memory than recommended",
  );
  expect(engineBelowRecommendedSaid(4608)).toContain("Settings › Resources");
  expect(engineBelowRecommendedSaid(5632)).toBeNull();
  expect(engineBelowRecommendedSaid(8192)).toBeNull();
});
