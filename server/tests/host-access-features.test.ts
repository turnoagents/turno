import { describe, expect, test } from "bun:test";
import { createHostAccessBroker } from "../src/host-access/broker";
import {
  asHostAccessFeatures,
  HOST_ACCESS_FEATURES,
} from "../src/host-access/schema";
import {
  hostAccessTools,
  runCommandDescription,
} from "../src/host-access/tools";

const GRANT = {
  grantId: "grant-1",
  botId: "bot-1",
  actorId: "actor-1",
  displayName: "Projects",
  root: "/tmp/projects",
};

function connected(features?: readonly string[]) {
  const broker = createHostAccessBroker(() => 1_000);
  broker.restoreHeldGrants([GRANT]);
  broker.nextDesktopOperation("actor-1", features as never);
  return broker;
}

function names(broker: ReturnType<typeof connected>) {
  return hostAccessTools({
    broker,
    botId: GRANT.botId,
    actorId: GRANT.actorId,
  }).map((tool) => tool.name);
}

describe("desktop feature announcement", () => {
  test("only the known feature names parse, once each", () => {
    expect(asHostAccessFeatures([...HOST_ACCESS_FEATURES])).toEqual([
      ...HOST_ACCESS_FEATURES,
    ]);
    expect(asHostAccessFeatures(["edit_file", "edit_file"])).toEqual([
      "edit_file",
    ]);
    expect(asHostAccessFeatures(["edit_file", "unknown"])).toEqual([
      "edit_file",
    ]);
    expect(asHostAccessFeatures(["host_engine.native"])).toEqual([
      "host_engine.native",
    ]);
    expect(asHostAccessFeatures("edit_file")).toBeNull();
  });

  test("a desktop that did not announce keeps the old tool list", () => {
    const broker = connected();
    expect(broker.featuresFor("actor-1")).toEqual([]);
    const list = names(broker);
    expect(list).toContain("host_run_command");
    expect(list).not.toContain("host_edit_file");
    expect(list).not.toContain("host_command_status");
    expect(list).not.toContain("host_command_stop");
  });

  test("the announced tools appear only for the announcing desktop", () => {
    const broker = connected(["edit_file", "command_status", "command_stop"]);
    expect(broker.featuresFor("actor-1")).toEqual([
      "edit_file",
      "command_status",
      "command_stop",
    ]);
    const list = names(broker);
    expect(list).toContain("host_edit_file");
    expect(list).toContain("host_command_status");
    expect(list).toContain("host_command_stop");
  });
});

describe("the command's description names the system and shell", () => {
  test("Windows in Git Bash is said; an old desktop keeps the old words", () => {
    const windows = runCommandDescription(
      new Set(["os.windows", "shell.bash"]),
    );
    expect(windows).toContain("Windows");
    expect(windows).toContain("Git Bash");
    expect(windows).not.toContain("sandbox has a home of its own");

    const mac = runCommandDescription(new Set(["os.macos", "shell.zsh"]));
    expect(mac).toContain("macOS");
    expect(mac).toContain("zsh");

    const powershell = runCommandDescription(
      new Set(["os.windows", "shell.powershell"]),
    );
    expect(powershell).toContain("PowerShell");

    const old = runCommandDescription(new Set());
    expect(old).toContain("sandbox");
    expect(old).toContain("/approved");
  });
});
