import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  classifyHostCommand,
  gitWriteRefusal,
  hostGuardFor,
} from "../src/host-access/destructive";

describe("#600 — write is not delete", () => {
  test("an overwrite inside the granted folder is a write, not a delete", () => {
    const root = mkdtempSync(join(tmpdir(), "qa600-"));
    const target = join(root, "nativo.txt");
    writeFileSync(target, "old");
    const found = classifyHostCommand(`echo ok > ${target}`, root);
    expect(found?.kind).toBe("write");
    expect(found?.outsideGranted).toBe(false);
    const guard = hostGuardFor(`echo ok > ${target}`, found!);
    expect(guard.kind).toBe("write");
    expect(guard.summary).toStartWith("Gravar");
    expect(guard.outsideGranted).toBe(false);
  });

  test("a write outside the granted folder is a write with outsideGranted", () => {
    const root = mkdtempSync(join(tmpdir(), "qa600-"));
    const found = classifyHostCommand("echo ok > /etc/turno-qa-600.txt", root);
    expect(found?.kind).toBe("write");
    expect(found?.outsideGranted).toBe(true);
    expect(
      hostGuardFor("echo ok > /etc/turno-qa-600.txt", found!).outsideGranted,
    ).toBe(true);
  });

  test("2>&1 is a file descriptor, not a path", () => {
    expect(
      classifyHostCommand(
        "git add README.md 2>&1; git commit -m 'Commit inicial' 2>&1",
      ),
    ).toBeNull();
  });
});

describe("#600 — rm asks always; git admin writes are refused", () => {
  test("rm and rmdir inside the folder ask", () => {
    const root = mkdtempSync(join(tmpdir(), "qa600-"));
    for (const command of [
      "rm -rf ./build",
      "rmdir ./empty",
      "unlink ./a.txt",
    ]) {
      const found = classifyHostCommand(command, root);
      expect(found, command).not.toBeNull();
      expect(found?.kind ?? "delete", command).toBe("delete");
    }
  });

  test("hooks, config and core.hooksPath are refused without a card", () => {
    const reason = "O agente não pode gravar hooks nem a config do git";
    expect(gitWriteRefusal("printf x > .git/hooks/pre-commit")).toStartWith(
      reason,
    );
    expect(gitWriteRefusal("cd .git/hooks && tee pre-commit")).toStartWith(
      reason,
    );
    expect(gitWriteRefusal("cp evil .git/config")).toStartWith(reason);
    expect(gitWriteRefusal("git config core.hooksPath .hooks")).toContain(
      "core.hooksPath",
    );
    expect(gitWriteRefusal("cat .git/config")).toBeNull();
    expect(gitWriteRefusal("git status")).toBeNull();
  });
});
