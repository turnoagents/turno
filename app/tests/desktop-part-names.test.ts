import { expect, test } from "bun:test";
import { partLabel } from "@/lib/desktop/part-names";
import { appConfig } from "@/lib/generated/application-config";
import { partLabel as statusWindowLabel } from "../../desktop/src/partNames";

const PRODUCT = appConfig.brand.productName;

/**
 * The name a person reads for each container This computer and the desktop app's Status window
 * list. Real names, as Compose and k3d give them on an installation, mapped to the part of OpenBot
 * each is. The two screens keep a copy each, so both are held to this one table.
 */
const NAMES: [string, "bots" | "back-end", string][] = [
  // The desktop app's own processes: no project and no number, and each says which part it is.
  ["server", "bots", "Front end and Bots"],
  ["app", "bots", "App"],
  ["worker", "bots", "Background jobs"],
  ["browser", "bots", "Agent browser"],
  ["openbot-desktop-server-1", "bots", "Front end and Bots"],
  ["openbot-desktop-worker-1", "bots", "Background jobs"],
  ["openbot-desktop-postgres-1", "bots", "Database"],
  ["openbot-desktop-migrate-1", "bots", "Database setup"],
  ["openbot-desktop-agent-computer-1", "bots", "Bot computer"],
  // An earlier team install: its project was `openbot`, with a supervisor and a computer per Bot.
  ["openbot-postgres-1", "bots", "Database"],
  ["openbot-supervisor-1", "bots", "Bot computer manager"],
  ["openbot-computer-person-me", "bots", "Bot computer"],
  ["openbot-agent-langgraph-1", "bots", "Bot"],
  ["openbot-spire-server-1", "bots", "Bot computer identity"],
  // The local Intelligence, as `docker ps` lists a running one: its one node and k3d's tools.
  [
    "k3d-local-e0cf90debea88453ad454b93-server-0",
    "back-end",
    "Conversations and learning",
  ],
  ["k3d-local-e0cf90debea88453ad454b93-tools", "back-end", "Setup helper"],
];

/** Containers the table doesn't know: each still says which side of OpenBot it's on. */
const UNKNOWN: [string, "bots" | "back-end", string][] = [
  ["something-new-1", "bots", `${PRODUCT} service`],
  ["k3d-local-abc123-serverlb", "back-end", "Back-end service"],
];

test.each([...NAMES, ...UNKNOWN])(
  "%s under %s reads %s",
  (name, group, label) => {
    expect(partLabel(name, group)).toBe(label);
    // The desktop app's Status window keeps its own copy of the table, and it says Turno too
    // since "Desktop is Turno" (2695b945): the same words, not the upstream name.
    expect(statusWindowLabel(name, group)).toBe(label);
  },
);

test(`every container ${PRODUCT} and its back end run has its own name`, () => {
  const fallbacks = new Set(UNKNOWN.map(([, , label]) => label));
  for (const [name, group] of NAMES) {
    expect(fallbacks.has(partLabel(name, group))).toBe(false);
    expect(partLabel(name, group)).not.toBe("Other part");
  }
});

test("no name a person reads is Docker's or Intelligence's", () => {
  for (const [name, group] of [...NAMES, ...UNKNOWN]) {
    const label = partLabel(name, group);
    expect(label).not.toMatch(/openbot-|k3d|cpki|Intelligence|Other part/);
    expect(label).not.toBe(name);
  }
});

test("a running installation never draws the same part name twice", () => {
  // What a current installation reports with Turno running: its containers.
  const containers: [string, "bots"][] = [
    ["openbot-desktop-server-1", "bots"],
    ["openbot-desktop-worker-1", "bots"],
    ["openbot-desktop-postgres-1", "bots"],
    ["openbot-desktop-agent-computer-1", "bots"],
  ];
  // And an installation from before the containers: the four processes on the host.
  const hostProcesses: [string, "bots"][] = [
    ["server", "bots"],
    ["app", "bots"],
    ["worker", "bots"],
    ["browser", "bots"],
  ];
  for (const list of [containers, hostProcesses]) {
    const labels = list.map(([name, group]) => partLabel(name, group));
    expect(new Set(labels).size).toBe(labels.length);
  }
});
