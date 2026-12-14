import { expect, test } from "bun:test";
import { join } from "node:path";

const script = join(import.meta.dir, "release-download-names.sh");

function downloadName(installer: string) {
  const result = Bun.spawnSync(["bash", script, installer], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    name: result.stdout.toString().trim(),
    err: result.stderr.toString(),
  };
}

test("each installer Tauri names gets its fixed download name", () => {
  expect(downloadName("OpenBot_0.3.0_aarch64.dmg").name).toBe(
    "Turno-mac-arm64.dmg",
  );
  expect(downloadName("OpenBot_0.3.0_x64.dmg").name).toBe("Turno-mac-x64.dmg");
  expect(downloadName("OpenBot_0.3.0_x64-setup.exe").name).toBe(
    "Turno-windows-x64-setup.exe",
  );
});

// The product was renamed to `Turno` and Tauri names the installer after it: `Turno_…_x64-setup.exe`
// (#444). The pattern accepted only `OpenBot_`, so the real file was refused and the fixed Windows
// name was never created. Both spellings are on releases and both must map.
test("the installed product's own name maps to the fixed names", () => {
  expect(downloadName("Turno_1.1.0-beta.7_x64-setup.exe").name).toBe(
    "Turno-windows-x64-setup.exe",
  );
  expect(downloadName("Turno_1.1.0_aarch64.dmg").name).toBe(
    "Turno-mac-arm64.dmg",
  );
  expect(downloadName("Turno_1.1.0_x64.dmg").name).toBe("Turno-mac-x64.dmg");
});

test("a candidate or beta maps to the same fixed names", () => {
  expect(downloadName("OpenBot_0.3.0-rc.2_aarch64.dmg").name).toBe(
    "Turno-mac-arm64.dmg",
  );
  expect(downloadName("OpenBot_0.3.0-beta.1_x64-setup.exe").name).toBe(
    "Turno-windows-x64-setup.exe",
  );
});

test("a path is read by its file name", () => {
  expect(
    downloadName("installers/openbot-desktop-macos/dmg/OpenBot_0.3.0_x64.dmg")
      .name,
  ).toBe("Turno-mac-x64.dmg");
});

test("any other file has no fixed name, and fails", () => {
  for (const name of [
    // A fixed name is not an installer: it is what one is attached as.
    "Turno-mac-arm64.dmg",
    "Turno-windows-x64-setup.exe",
    "OpenBot_0.3.0_x64.msi",
    "OpenBot_0.3.0_amd64.AppImage",
    "OpenBot_0.3.0_aarch64.dmg.sig",
    "Other_0.3.0_aarch64.dmg",
    "openbot-desktop.exe",
    // A prefix that merely ends in the product name is not the product's.
    "MyTurno_1.1.0_x64-setup.exe",
    "Turno_1.1.0_x64-setup.msi",
  ]) {
    const result = downloadName(name);
    expect(result.code).toBe(1);
    expect(result.name).toBe("");
    expect(result.err).toContain(
      "is not an installer with a fixed download name",
    );
  }
});

// A stable release waits for every one of these to be signed before it becomes Latest, so the list
// must be exactly the names the installers map to.
test("--all lists every fixed name an installer maps to", () => {
  const all = Bun.spawnSync(["bash", script, "--all"]).stdout.toString();
  expect(all.trim().split("\n")).toEqual(
    [
      "OpenBot_0.3.0_aarch64.dmg",
      "OpenBot_0.3.0_x64.dmg",
      "OpenBot_0.3.0_x64-setup.exe",
    ].map((installer) => downloadName(installer).name),
  );
});

// The fixed names are this product's (#444). `OpenBot-…` are the upstream project's addresses and
// were never published on turnoagents/releases, so a release must not be made to wait for them.
test("the fixed names are Turno-…, not the upstream project's OpenBot-…", () => {
  const all = Bun.spawnSync(["bash", script, "--all"]).stdout.toString();
  expect(all.trim().split("\n")).toEqual([
    "Turno-mac-arm64.dmg",
    "Turno-mac-x64.dmg",
    "Turno-windows-x64-setup.exe",
  ]);
});
