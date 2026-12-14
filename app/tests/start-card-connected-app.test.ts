import { describe, expect, test } from "bun:test";
import { hasConnectedApp, type PluginConnection } from "@/lib/plugins/queries";

/*
 * #374, item 2. The start card drew "Connect your apps" over a list that already had apps, because
 * the apps step counted `personalConnections` alone — and a Shared app's row is the deployment's,
 * not the person's. The step asks whether an app answers, so every holder counts, and a row that
 * cannot be used does not.
 */

const person = (extra: Partial<PluginConnection> = {}): PluginConnection => ({
  serverId: "notion-mcp",
  scope: "",
  connectedAt: "2026-11-20T10:00:00.000Z",
  holder: "person",
  ...extra,
});

const shared = (extra: Partial<PluginConnection> = {}): PluginConnection => ({
  serverId: "linear-mcp",
  scope: "",
  connectedAt: "2026-11-20T10:00:00.000Z",
  holder: "deployment",
  connected: true,
  connectedBy: "admin@turno.local",
  displayName: "Turno",
  ...extra,
});

describe("a connected app, for the start card", () => {
  test("somebody with no connection at all has not done the step", () => {
    expect(hasConnectedApp([])).toBe(false);
  });

  test("a person's own account counts", () => {
    expect(hasConnectedApp([person()])).toBe(true);
  });

  test("the organisation's shared account counts too", () => {
    // The row belongs to the deployment and every screen asking "is this mine" must not read it as
    // yes; the start card is not asking that.
    expect(hasConnectedApp([shared()])).toBe(true);
  });

  test("a Shared app listed before anything is connected to it is not an app somebody has", () => {
    expect(hasConnectedApp([shared({ connected: false })])).toBe(false);
  });

  test("a withdrawn credential is not a connected app", () => {
    expect(hasConnectedApp([person({ revoked: true })])).toBe(false);
    // Until it is renewed: one working app is enough for the step.
    expect(hasConnectedApp([person({ revoked: true }), person()])).toBe(true);
  });

  test("a row written before `holder` existed reads as the person's, as it does everywhere", () => {
    expect(hasConnectedApp([person({ holder: undefined })])).toBe(true);
  });
});
