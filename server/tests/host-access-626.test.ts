import { describe, expect, test } from "bun:test";
import {
  createHostAccessBroker,
  HostAccessRefusedError,
} from "../src/host-access/broker";
import { gitWritePathRefusal } from "../src/host-access/destructive";
import { hostAccessTools } from "../src/host-access/tools";

const grant = {
  id: "grant-626",
  botId: "bot-626",
  actorId: "owner-626",
  displayName: "Project",
  revoked: false,
};

describe("#626 — a write into .git/hooks or .git/config is refused before it runs", () => {
  test("the path refusal covers hooks, config and their files, and nothing else", () => {
    for (const path of [
      ".git/hooks/pre-commit",
      "./.git/hooks/pre-commit",
      ".git//hooks/pre-commit",
      ".git/./hooks/pre-commit",
      "sub/.git/hooks/pre-commit",
      ".git\\hooks\\pre-commit",
      ".git/config",
      "./.git/config",
      ".git/config/worktree",
    ])
      expect(gitWritePathRefusal(path)).toContain("hooks nem a config");
    for (const path of [
      "notas.txt",
      ".git/index",
      ".git/HEAD",
      ".github/hooks/pre-commit",
      ".git/hooks-sample",
      ".git/config2",
    ])
      expect(gitWritePathRefusal(path)).toBeNull();
  });

  test("the broker refuses the write before the gate and the desktop", async () => {
    let gateCalls = 0;
    const broker = createHostAccessBroker(Date.now, {
      approvalGate: async () => {
        gateCalls += 1;
        return undefined;
      },
    });
    broker.rememberGrant(grant);
    for (const relativePath of [".git/hooks/pre-commit", "./.git/config"]) {
      const call = broker.callHost({
        kind: "write_file",
        botId: grant.botId,
        actorId: grant.actorId,
        grantId: grant.id,
        relativePath,
        content: "#!/bin/sh\nexit 0\n",
      });
      await expect(call).rejects.toBeInstanceOf(HostAccessRefusedError);
      await expect(call).rejects.toThrow("hooks nem a config");
    }
    expect(gateCalls).toBe(0);
    expect(broker.nextDesktopOperation(grant.actorId)).toBeNull();
  });

  test("the write tool answers with the same refusal marker as a command", async () => {
    const broker = createHostAccessBroker(Date.now, {
      approvalGate: async () => undefined,
    });
    broker.rememberGrant(grant);
    broker.nextDesktopOperation(grant.actorId);
    const tool = hostAccessTools({
      broker,
      botId: grant.botId,
      actorId: grant.actorId,
    }).find((entry) => entry.name === "host_write_file");
    if (!tool) throw new Error("missing host_write_file");
    const answer = await tool.execute({
      path: ".git/hooks/pre-commit",
      content: "#!/bin/sh\nexit 0\n",
    });
    expect(answer).toStartWith("Refused.");
    expect(answer).toContain("hooks nem a config");
  });

  test("a normal file still reaches the gate and the desktop", async () => {
    let gateCalls = 0;
    const broker = createHostAccessBroker(Date.now, {
      approvalGate: async () => {
        gateCalls += 1;
        return undefined;
      },
    });
    broker.rememberGrant(grant);
    const call = broker.callHost({
      kind: "write_file",
      botId: grant.botId,
      actorId: grant.actorId,
      grantId: grant.id,
      relativePath: "notas.txt",
      content: "ok\n",
    });
    const operation = await (async () => {
      for (let attempt = 0; attempt < 50; attempt++) {
        const found = broker.nextDesktopOperation(grant.actorId)?.operations[0];
        if (found) return found;
        await Bun.sleep(1);
      }
      return undefined;
    })();
    if (!operation) throw new Error("missing operation");
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: "Saved file.",
    });
    await expect(call).resolves.toBe("Saved file.");
    expect(gateCalls).toBe(1);
  });
});
