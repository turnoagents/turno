import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  classifyHostCommand,
  classifyOutboundCommand,
  gitWriteRefusal,
  hostGuardFor,
  quotesBalanced,
  simpleRmTargets,
} from "../src/host-access/destructive";

/**
 * #147 — the destructive-command floor.
 *
 * The classifier is pure: these tests name no real folder and run no command. The `workspaceRoot`
 * below is only a string for the inside/outside decision.
 */
const workspace = "/tmp/nexus-147-workspace";

function destructive(command: string, root?: string): string {
  const found = classifyHostCommand(command, root);
  expect(found).not.toBeNull();
  return found?.reason ?? "";
}

describe("destructive host commands", () => {
  test("the incident of 15/11 asks, with the root glob named", () => {
    expect(destructive("rm -rf /tmp/chain2 /tmp/ac /*/")).toContain(
      "fora da pasta de trabalho",
    );
    expect(destructive("rm -rf /tmp/a /*/")).toContain(
      "fora da pasta de trabalho",
    );
    expect(destructive("rm -rf /*")).toContain("glob na raiz");
    expect(destructive("rm -rf /*/")).toContain("glob na raiz");
  });

  test("a variable in a path asks, because its value on the desktop is unknown", () => {
    expect(destructive('rm -rf "$X/"')).toContain("variável");
    const before = process.env.VAR;
    try {
      process.env.VAR = "";
      expect(destructive('rm -rf "$VAR/"')).toContain("variável");
      // The server's own environment is not the desktop's: a value here is not proof.
      process.env.VAR = "build";
      expect(destructive('rm -rf "$VAR/"')).toContain("variável");
    } finally {
      if (before === undefined) delete process.env.VAR;
      else process.env.VAR = before;
    }
    expect(destructive("rm -rf $" + "{VAR:-/}")).toContain("variável");
    expect(destructive("rm -rf $" + "{VAR#prefix}")).toContain("variável");
    expect(destructive('rm -rf "$1"')).toContain("variável");
    expect(destructive("rm -rf $HOME")).toContain("fora da pasta");
    expect(destructive('rm -rf "$' + '{DIR}/"')).toContain("variável");
    expect(destructive("rm -rf ~root")).toContain("variável");
  });

  test("quotes close by the shell's rules, not by counting each kind", () => {
    const pixel = String.raw`cd /private/tmp/turno-aceite-642/turno && grep -n "share_file\|share-file\|^test(\|^  test(\|test(\"" app/tests/channel-history-refresh.test.tsx | head -40`;
    expect(quotesBalanced(pixel)).toBe(true);
    expect(classifyHostCommand(pixel, workspace)).toBeNull();
    expect(quotesBalanced(`echo "it's ok"`)).toBe(true);
    expect(quotesBalanced(`grep 'a"b' f`)).toBe(true);
    expect(quotesBalanced(String.raw`echo \"`)).toBe(true);
    expect(classifyHostCommand('echo "abc', workspace)).not.toBeNull();
    expect(classifyHostCommand("echo 'abc", workspace)).not.toBeNull();
    expect(destructive('rm -rf "x')).toContain("aspas");
  });

  test("an absolute path inside the real grant is inside, with /tmp and /private/tmp alike", () => {
    const command = "rm -f /private/tmp/turno-aceite-642/turno/app/tests/x.tsx";
    const found = classifyHostCommand(
      command,
      "/tmp/turno-aceite-642/turno",
      ".",
    );
    expect(found).not.toBeNull();
    expect(found?.reason).not.toContain("fora da pasta");
    expect(hostGuardFor(command, found!).outsideGranted).toBe(false);
  });

  test("only a simple rm is a Trash operation; a compound delete is a command", () => {
    const simple = classifyHostCommand("rm notas.txt", workspace);
    expect(simple).not.toBeNull();
    expect(hostGuardFor("rm notas.txt", simple!).toTrash).toBe("all");

    const compound = classifyHostCommand(
      "rm -rf build && echo done",
      workspace,
    );
    expect(compound).not.toBeNull();
    expect(hostGuardFor("rm -rf build && echo done", compound!).toTrash).toBe(
      "none",
    );
  });

  test("a path that climbs above the workspace asks", () => {
    expect(destructive("rm -rf ../../..")).toContain("fora da pasta");
    expect(destructive("rm -rf ./sub/../../other")).toContain("fora da pasta");
    expect(destructive("find ../../.. -delete")).toContain("fora da pasta");
    expect(destructive("cd ./sub && rm -rf ../..")).toContain("fora da pasta");
    expect(destructive("rm -rf ../other", workspace)).toContain(
      "fora da pasta",
    );
    // A sibling reached from a subfolder is inside the workspace; rm still asks (#600).
    expect(
      classifyHostCommand("cd ./sub && rm -rf ../other", workspace),
    ).not.toBeNull();
  });

  test("find -exec is read as the command it runs", () => {
    expect(destructive("find . -exec rm -rf /Users \\;", workspace)).toContain(
      "protegida",
    );
    expect(
      classifyHostCommand("find . -exec echo {} \\;", workspace),
    ).toBeNull();
  });

  test("a remove inside the workspace asks (#600)", () => {
    expect(classifyHostCommand("rm -rf ./build", workspace)).not.toBeNull();
    expect(classifyHostCommand("rm -rf build", workspace)).not.toBeNull();
    expect(
      classifyHostCommand(`rm -rf ${workspace}/build`, workspace),
    ).not.toBeNull();
    expect(
      classifyHostCommand("rm -rf node_modules", workspace),
    ).not.toBeNull();
    expect(
      classifyHostCommand(`sudo rm -rf ${workspace}/build`, workspace),
    ).not.toBeNull();
    expect(classifyHostCommand("find ./build -delete", workspace)).toBeNull();
  });

  test("an absolute remove outside asks", () => {
    expect(destructive("rm -rf /tmp/other")).toContain("fora da pasta");
    expect(destructive(`rm -rf ${workspace}/../other`, workspace)).toContain(
      "fora da pasta",
    );
    expect(destructive("rm /Applications/Foo.app")).toContain("aplicativo");
    expect(destructive("find /Users -name '*.app' -delete")).toContain(
      "protegida",
    );
    expect(destructive("mv ./a /Applications/")).toContain("aplicativo");
  });

  test("no path at all is not a free remove", () => {
    expect(destructive("rm -rf")).toContain("sem dizer um caminho");
    expect(destructive("rm")).toContain("sem dizer um caminho");
  });

  test("shell shapes do not hide the command", () => {
    expect(destructive("sh -c 'rm -rf /*'")).toContain("glob na raiz");
    expect(destructive('bash -lc "rm -rf /"')).toContain("raiz");
    expect(destructive("echo ok && rm -rf /")).toContain("raiz");
    expect(destructive("true || rm -rf /tmp/other")).toContain("fora da pasta");
    expect(destructive("ls | xargs rm -rf")).toContain("sem dizer um caminho");
    expect(destructive("sudo -u root rm -rf /")).toContain("raiz");
    expect(destructive("nohup rm -rf /Applications/Foo.app")).toContain(
      "aplicativo",
    );
  });

  test("uninstallers and disks", () => {
    expect(destructive("brew uninstall docker")).toContain("Homebrew");
    expect(destructive("winget uninstall Docker")).toContain("winget");
    expect(destructive("apt-get purge postgresql")).toContain("pacote");
    expect(destructive("diskutil eraseDisk APFS Disk /dev/disk2")).toContain(
      "disco",
    );
    expect(destructive("mkfs.ext4 /dev/sda1")).toContain("formata");
    expect(destructive("dd if=/dev/zero of=/dev/disk2")).toContain("dd");
    expect(destructive("docker system prune -af")).toContain("Docker");
    expect(destructive("docker volume prune")).toContain("volumes");
    expect(destructive("Clear-Disk -Number 1")).toContain("disco");
  });

  test("Windows commands", () => {
    expect(destructive("del C:\\Windows")).toContain("fora da pasta");
    expect(destructive("Remove-Item -Recurse -Force C:\\")).toContain("raiz");
    expect(
      destructive('powershell -Command "Remove-Item -Recurse C:\\"'),
    ).toContain("inline");
    expect(destructive('cmd /c "rmdir /s /q C:\\"')).toContain("raiz");
  });

  test("ordinary text and ordinary commands are free", () => {
    expect(classifyHostCommand("git status", workspace)).toBeNull();
    expect(classifyHostCommand("npm test", workspace)).toBeNull();
    expect(classifyHostCommand("echo hi > /dev/null", workspace)).toBeNull();
    expect(
      classifyHostCommand("rm -rf ./node_modules && npm install", workspace),
    ).not.toBeNull();
    expect(
      classifyHostCommand("/tide-report lighthouses", workspace),
    ).toBeNull();
  });

  test("the cases the review found are not free", () => {
    expect(destructive("echo ok; rm -fr /Users", workspace)).toContain(
      "protegida",
    );
    expect(destructive("cd / && rm -rf *", workspace)).toContain(
      "fora da pasta",
    );
    expect(destructive("sudo rm -rf /opt", workspace)).toContain("protegida");
    expect(
      destructive("rsync -a --delete /tmp/empty/ ~/", workspace),
    ).toContain("fora da pasta");
    expect(destructive("truncate -s0 ~/notes.txt", workspace)).toContain(
      "fora da pasta",
    );
    expect(destructive("git clean -fdx", workspace)).toContain("git");
    expect(
      destructive(
        `osascript -e 'tell app "Finder" to delete POSIX file "/Users/x"'`,
        workspace,
      ),
    ).toContain("inline");
    expect(
      destructive("Remove-Item -Recurse -Force C:\\Users", workspace),
    ).toContain("fora da pasta");
  });

  test("a cd inside the workspace keeps relative work free; a cd outside does not", () => {
    expect(
      classifyHostCommand("cd ./sub && rm -rf *", workspace),
    ).not.toBeNull();
    expect(classifyHostCommand("cd / && rm -rf *", workspace)).not.toBeNull();
  });

  /*
   * #623: the commander of the beta.14 test read a released folder by its real path
   * (`/private/tmp/x` for `/tmp/x`) and the whole read-only line was shown as a delete. A `cd`
   * changes the base for the paths after it; it does not delete anything itself.
   */
  test("a cd is not destructive; the next verb is judged from the new base", () => {
    const realRead = [
      "cd /private/tmp/turno-b14-teste",
      "pwd",
      "git status --short",
      "git log --oneline 2>&1 | head -5",
      "cat notas-velhas.txt",
    ].join(" && ");
    expect(classifyHostCommand(realRead)).toBeNull();
    expect(classifyHostCommand("cd /fora && git status")).toBeNull();
    expect(classifyHostCommand("cd /fora && ls -la")).toBeNull();

    const removed = classifyHostCommand("cd /fora && rm x");
    expect(removed?.kind).toBe("delete");
    expect(removed?.path).toBe("/fora/x");
    expect(removed?.reason).toContain("fora da pasta");
    expect(
      classifyHostCommand("cd /fora && pwd && cat x && rm y"),
    ).toMatchObject({ kind: "delete", path: "/fora/y" });
    // A `..` leaves the base somewhere this side cannot prove, so relative work after it asks.
    expect(classifyHostCommand("cd .. && rm x", workspace)).toMatchObject({
      kind: "delete",
    });
    expect(classifyHostCommand("cd .. && git status", workspace)).toBeNull();
    expect(classifyHostCommand("pushd /fora && rm x")).toMatchObject({
      kind: "delete",
    });
    expect(classifyHostCommand("pushd /fora && git status")).toBeNull();
  });

  test("a cd into the granted folder by its real path stays inside and a write is a write", () => {
    const root = mkdtempSync(join(tmpdir(), "qa623-"));
    writeFileSync(join(root, "a.txt"), "old");
    // With the real root the cd is proved inside; the overwrite is a write, not a delete.
    expect(
      classifyHostCommand(`cd ${root} && echo x > a.txt`, root),
    ).toMatchObject({
      kind: "write",
      outsideGranted: false,
      path: join(root, "a.txt"),
    });
    // Without the root the server resolves the same path, so the desktop can recheck it against
    // the canonical grant (`/tmp` vs `/private/tmp`) instead of repeating a guess.
    expect(classifyHostCommand(`cd ${root} && echo x > a.txt`)).toMatchObject({
      kind: "write",
      outsideGranted: true,
      path: join(root, "a.txt"),
    });
  });

  test("the grant root frees only redirections and cd, never an absolute delete or move (#637)", () => {
    const root = mkdtempSync(join(tmpdir(), "qa637-"));
    // A redirection inside the granted folder is not "outside"; the desktop still asks for the
    // write through its own write rule.
    expect(classifyHostCommand("echo x > a.txt", root)).toBeNull();
    expect(
      classifyHostCommand("cd sub && echo x > a.txt", root, "sub"),
    ).toBeNull();
    // The #574 case: the command names the folder by its real absolute path, which the server now
    // knows is the granted root. Before #637 it had no root and called the write "outside".
    expect(classifyHostCommand(`echo x > ${root}/a.txt`, root)).toBeNull();
    expect(
      classifyHostCommand(`cd ${root}/sub && mv a.txt b.txt`, root),
    ).toBeNull();
    // An absolute remove inside still asks (rm always asks); a move/copy inside is inside once the
    // real root is known (#645), the same as its relative form.
    expect(classifyHostCommand(`rm -rf ${root}/a.txt`, root)).not.toBeNull();
    expect(
      classifyHostCommand(`mv ${root}/a.txt ${root}/b.txt`, root),
    ).toBeNull();
    expect(
      classifyHostCommand(`cp ${root}/a.txt ${root}/b.txt`, root),
    ).toBeNull();
    // A relative move/copy inside stays free, as today.
    expect(classifyHostCommand("mv a.txt b.txt", root)).toBeNull();
  });

  test("git -C changes the base and still names the destructive subcommand", () => {
    expect(classifyHostCommand("git -C /fora status")).toBeNull();
    expect(classifyHostCommand("git -C /fora log --oneline")).toBeNull();
    expect(classifyHostCommand("git -C /fora clean -fdx")).toMatchObject({
      kind: "git",
    });
    expect(classifyHostCommand("git -C /fora push --force")).toMatchObject({
      kind: "git",
    });
  });

  test("hooks stay refused after a cd", () => {
    expect(gitWriteRefusal("cd .git/hooks && echo > pre-commit")).toContain(
      "hooks",
    );
    expect(gitWriteRefusal("cd .git/hooks && touch pre-commit")).toContain(
      "hooks",
    );
  });

  test("substitutions, eval and git reset are read", () => {
    expect(destructive("echo $(rm -rf /)", workspace)).toContain("protegida");
    expect(destructive("echo `rm -rf /`", workspace)).toContain("protegida");
    expect(destructive('eval "rm -rf /"', workspace)).toContain("protegida");
    expect(destructive("git reset --hard", workspace)).toContain("git");
  });

  test("a force push or a deleted branch always asks; a normal push is a write", () => {
    expect(classifyHostCommand("git clean -fdx", workspace)?.kind).toBe("git");
    expect(classifyHostCommand("git push --force", workspace)?.kind).toBe(
      "git",
    );
    expect(classifyHostCommand("git push", workspace)).toBeNull();
    expect(classifyHostCommand("git push origin main", workspace)).toBeNull();
    expect(destructive("git push --force", workspace)).toContain("Força");
    expect(destructive("git push -f origin main", workspace)).toContain(
      "Força",
    );
    expect(destructive("git push --force-with-lease", workspace)).toContain(
      "Força",
    );
    expect(destructive("git push origin +main", workspace)).toContain("Força");
    expect(destructive("git push --delete old", workspace)).toContain("branch");
    expect(destructive("git push -d origin old", workspace)).toContain(
      "branch",
    );
    expect(destructive("git branch -d old", workspace)).toContain("branch");
    expect(destructive("git branch -D old", workspace)).toContain("branch");
    expect(destructive("git branch --delete old", workspace)).toContain(
      "branch",
    );
  });

  test("cp and redirection are free only when they do not overwrite", () => {
    const root = mkdtempSync(join(tmpdir(), "nexus-147-"));
    writeFileSync(join(root, "source.txt"), "one");
    writeFileSync(join(root, "dest.txt"), "two");
    expect(classifyHostCommand("cp source.txt new.txt", root)).toBeNull();
    expect(classifyHostCommand("cp source.txt dest.txt", root)).not.toBeNull();
    expect(classifyHostCommand("echo hi > new.txt", root)).toBeNull();
    expect(classifyHostCommand("echo hi > dest.txt", root)).not.toBeNull();
  });

  test("inline interpreter code that deletes is destructive; print(1) is free", () => {
    expect(
      destructive(`python3 -c 'import shutil; shutil.rmtree("/Users")'`),
    ).toContain("inline");
    expect(
      destructive(`node -e 'require("fs").rmSync("/Users",{recursive:true})'`),
    ).toContain("inline");
    expect(destructive(`perl -e 'unlink glob q{~/*}'`)).toContain("inline");
    expect(destructive(`ruby -e 'FileUtils.rm_rf(Dir.home)'`)).toContain(
      "inline",
    );
    expect(destructive(`ruby -e 'File.delete("/Users/x")'`)).toContain(
      "inline",
    );
    expect(classifyHostCommand(`ruby -e 'puts 1'`, workspace)).toBeNull();
    expect(destructive(`bash -c "$(echo cm0gLXJmIC8= | base64 -d)"`)).toContain(
      "dinâmico",
    );
    expect(classifyHostCommand(`bash -c 'echo ok'`, workspace)).toBeNull();
  });

  test("a heredoc is read as code, not as a script file", () => {
    const command = `python3 - <<'PY'
import shutil
shutil.rmtree("/Users")
PY`;
    expect(destructive(command)).toContain("inline");
  });

  test("the card block carries kind, severity, where and the Portuguese summary", () => {
    const command = "rm -rf /tmp/chain2 /tmp/ac /*/";
    const found = classifyHostCommand(command);
    expect(found).not.toBeNull();
    const guard = hostGuardFor(command, found!);
    expect(guard).toMatchObject({
      kind: "delete",
      severity: "danger",
      where: "/tmp/chain2",
      targetName: "chain2",
      targetParent: "/tmp",
      targetKind: "folder",
      outsideGranted: false,
      itemCount: null,
      command,
      blockedBy: null,
    });
    expect(guard.summary).toContain("Apagar");
    expect(guard.scope).toBe("O computador inteiro");

    const uninstall = classifyHostCommand("brew uninstall docker");
    expect(hostGuardFor("brew uninstall docker", uninstall!)).toMatchObject({
      kind: "uninstall",
      severity: "danger",
      summary: "Desinstalar docker",
      scope: "Aplicativos instalados",
      targetName: "docker",
      targetKind: "app",
      outsideGranted: false,
    });
    const prune = classifyHostCommand("docker volume prune");
    expect(hostGuardFor("docker volume prune", prune!)).toMatchObject({
      kind: "prune",
      severity: "danger",
      summary: "Remover volumes do Docker",
      scope: "Containers e volumes do Docker",
    });
    const normal = classifyHostCommand("rm -rf /tmp/other");
    expect(hostGuardFor("rm -rf /tmp/other", normal!)).toMatchObject({
      kind: "delete",
      severity: "normal",
      scope: "Fora da pasta de trabalho",
      targetName: "other",
      targetParent: "/tmp",
      targetKind: "folder",
      outsideGranted: true,
    });
    // A single file keeps the file words on the card instead of "a folder".
    expect(hostGuardFor("rm notas.txt", { reason: "test" })).toMatchObject({
      targetName: "notas.txt",
      targetKind: "file",
    });
  });

  test("a verdict without a kind reads as running a command, and a cd path is named (#623)", () => {
    const chmod = classifyHostCommand("chmod -R 777 /");
    const guard = hostGuardFor("chmod -R 777 /", chmod!);
    expect(guard.kind).toBe("run");
    expect(guard.summary).toBe("Rodar um comando");
    expect(guard.where).toBeUndefined();
    expect(guard.toTrash).toBe("none");

    const command = "cd /fora && rm x";
    const removed = classifyHostCommand(command)!;
    expect(hostGuardFor(command, removed)).toMatchObject({
      kind: "delete",
      where: "/fora/x",
      targetName: "x",
      targetParent: "/fora",
      outsideGranted: true,
    });
  });

  test("toTrash agrees with the desktop's simple rm", () => {
    /*
     * The same two strings as `a_plain_rm_names_its_targets` in
     * `desktop/src-tauri/src/trash_guard.rs`: if one side changes, this test and that one must
     * change together.
     */
    expect(simpleRmTargets("rm -rf build notas.txt")).toEqual([
      "build",
      "notas.txt",
    ]);
    expect(simpleRmTargets("  rm   --  'com espaco.txt'  ")).toEqual([
      "com espaco.txt",
    ]);
    expect(
      hostGuardFor("rm -rf build notas.txt", { reason: "test" }),
    ).toMatchObject({ toTrash: "all" });
    expect(
      hostGuardFor("rm -- 'com espaco.txt'", { reason: "test" }),
    ).toMatchObject({ toTrash: "all" });

    for (const command of [
      "rm -rf /tmp/x",
      'rm -rf "$VAR/"',
      "rm -rf /*",
      "rm -rf a && rm -rf b",
      "find . -delete",
      "brew uninstall --cask docker",
    ]) {
      expect(simpleRmTargets(command)).toBeNull();
      expect(hostGuardFor(command, { reason: "test" })).toMatchObject({
        toTrash: "none",
      });
    }
  });

  test("a permission change on a protected root asks", () => {
    expect(destructive("chmod -R 777 /")).toContain("permissões");
    expect(destructive("chown -R root /System")).toContain("permissões");
  });
});

/**
 * #562 item 5 — sends. The agent marks `writable` itself, so the server cannot trust it: a push,
 * a GitHub write, a request with a body or a publish is a write for approval even when the folder
 * is mounted read-only. Plain reads stay direct.
 */
describe("outbound host commands", () => {
  test("git push asks; fetch and dry-run do not", () => {
    expect(classifyOutboundCommand("git push")).not.toBeNull();
    expect(classifyOutboundCommand("git push origin main")).not.toBeNull();
    expect(
      classifyOutboundCommand("git -C repo push origin main"),
    ).not.toBeNull();
    expect(classifyOutboundCommand("git status && git push")).not.toBeNull();
    expect(classifyOutboundCommand("git push --dry-run")).toBeNull();
    expect(classifyOutboundCommand("git fetch")).toBeNull();
    expect(
      classifyOutboundCommand("git status && git log --oneline"),
    ).toBeNull();
  });

  test("gh reads are direct and gh writes ask", () => {
    expect(
      classifyOutboundCommand("gh issue list -R turnoagents/turno -L 3"),
    ).toBeNull();
    expect(classifyOutboundCommand("gh issue view 12")).toBeNull();
    expect(classifyOutboundCommand("gh pr checks 12")).toBeNull();
    expect(classifyOutboundCommand("gh search issues 'bug'")).toBeNull();
    expect(
      classifyOutboundCommand("gh api repos/turnoagents/turno"),
    ).toBeNull();
    expect(
      classifyOutboundCommand("gh issue create --title 'x' --body 'y'"),
    ).not.toBeNull();
    expect(
      classifyOutboundCommand("gh issue comment 12 --body 'ok'"),
    ).not.toBeNull();
    expect(classifyOutboundCommand("gh pr merge 12 --squash")).not.toBeNull();
    expect(classifyOutboundCommand("gh release create v1.2.3")).not.toBeNull();
    expect(
      classifyOutboundCommand("gh api -X POST repos/x/issues -f title=y"),
    ).not.toBeNull();
  });

  test("curl and wget ask only when they send something", () => {
    expect(
      classifyOutboundCommand("curl https://example.com/issues"),
    ).toBeNull();
    expect(classifyOutboundCommand("curl -I https://example.com")).toBeNull();
    expect(
      classifyOutboundCommand("curl -G -d q=bug https://example.com/search"),
    ).toBeNull();
    expect(
      classifyOutboundCommand("curl -X POST https://example.com/issues"),
    ).not.toBeNull();
    expect(
      classifyOutboundCommand("curl -XPOST https://example.com/issues"),
    ).not.toBeNull();
    expect(
      classifyOutboundCommand("curl -d 'title=x' https://example.com/issues"),
    ).not.toBeNull();
    expect(
      classifyOutboundCommand("curl -F file=@a.txt https://example.com/upload"),
    ).not.toBeNull();
    expect(classifyOutboundCommand("wget https://example.com/file")).toBeNull();
    expect(
      classifyOutboundCommand("wget --post-data 'a=b' https://example.com"),
    ).not.toBeNull();
  });

  test("publishers ask", () => {
    expect(classifyOutboundCommand("npm publish")).not.toBeNull();
    expect(classifyOutboundCommand("bun publish")).not.toBeNull();
    expect(classifyOutboundCommand("npm publish --dry-run")).toBeNull();
    expect(classifyOutboundCommand("cargo publish")).not.toBeNull();
    expect(classifyOutboundCommand("docker push registry/x:1")).not.toBeNull();
    expect(classifyOutboundCommand("scp file user@host:/tmp/")).not.toBeNull();
  });

  test("wrappers and shells are read through", () => {
    expect(classifyOutboundCommand("sudo -u me git push")).not.toBeNull();
    expect(
      classifyOutboundCommand('sh -c "gh issue create --title x"'),
    ).not.toBeNull();
    expect(classifyOutboundCommand('sh -c "gh issue list"')).toBeNull();
  });
});
