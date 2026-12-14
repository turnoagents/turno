import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "bun";

// The beta release script must sign the Mac app with the stable identity, refuse an ad-hoc result,
// and stop before any upload when BUILD_ONLY is set (test builds must never reach the feed). These
// checks read the script as text, because running it would build and publish.
const script = join(import.meta.dir, "beta-release.sh");
const source = readFileSync(script, "utf8");

describe("beta-release.sh signing (#368)", () => {
  test("the script is valid bash", () => {
    const result = spawnSync(["bash", "-n", script]);
    expect(result.exitCode).toBe(0);
  });

  test("it signs with the stable identity by default", () => {
    const line =
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal shell text the script must contain
      'export APPLE_SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:-Turno Beta Signing}"';
    expect(source).toContain(line);
  });

  test("it stops when the identity is not in the Keychain, rather than signing ad-hoc", () => {
    expect(source).toContain("security find-identity -v -p codesigning");
    expect(source).toContain("identidade de assinatura não encontrada");
  });

  test("it refuses an ad-hoc signed app", () => {
    expect(source).toContain('codesign -dv "$APP"');
    expect(source).toContain("'^Signature=adhoc'");
  });

  test("it refuses a designated requirement that pins the cdhash (#604)", () => {
    expect(source).toContain('codesign -d -r- "$APP"');
    expect(source).toContain("grep -qi 'cdhash'");
    expect(source).toContain("grep -q 'certificate root'");
  });

  test("BUILD_ONLY exits before the first upload", () => {
    const buildOnly = source.indexOf("BUILD_ONLY:-");
    const firstUpload = source.indexOf(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal shell array expansion the script uses
      '"${SCP[@]}"',
    );
    expect(buildOnly).toBeGreaterThan(0);
    expect(firstUpload).toBeGreaterThan(buildOnly);
    const exitAfterBuildOnly = source.indexOf("exit 0", buildOnly);
    expect(exitAfterBuildOnly).toBeGreaterThan(buildOnly);
    expect(exitAfterBuildOnly).toBeLessThan(firstUpload);
  });
});
