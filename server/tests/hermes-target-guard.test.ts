import { expect, test } from "bun:test";
import { assertManagedHermesTarget } from "../src/agents/hermes-target-guard";

const target = {
  installation: "company-a",
  containerId: "a".repeat(64),
  name: "openbot-hermes-company-a",
  labels: {
    "org.openbot.installation": "company-a",
    "org.openbot.component": "hermes-gateway",
  },
  running: true,
  pid: 123,
  networkMode: "bridge",
  publishedPorts: [3910],
};

test("allows only an explicitly labeled installation gateway", () => {
  expect(() => assertManagedHermesTarget(target)).not.toThrow();
});

test("refuses demo and other application targets, protected ports and ambiguous identities", () => {
  for (const name of [
    "plataforma-hermes",
    "other-project-hermes",
    "other-project-waha",
    "another-project-waha",
  ]) {
    expect(() => assertManagedHermesTarget({ ...target, name })).toThrow();
  }
  for (const port of [3905, 3906, 4310, 47820, 47821, 47823, 8642, 8652]) {
    expect(() =>
      assertManagedHermesTarget({ ...target, publishedPorts: [port] }),
    ).toThrow();
  }
  for (const invalid of [
    { installation: "../demo" },
    { containerId: "abc" },
    { labels: {} },
    { running: false },
    { pid: 1 },
    { networkMode: "host" },
    { publishedPorts: [0] },
  ]) {
    expect(() =>
      assertManagedHermesTarget({ ...target, ...invalid }),
    ).toThrow();
  }
});
