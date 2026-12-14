/**
 * Windows names OpenBot's publisher as CopilotKit, as the rest of the bundle does.
 *
 * v0.3.3's installer listed the publisher as "copilotkit" in Settings > Apps and in Programs and
 * Features. tauri.conf.json set no `bundle.publisher`, so Tauri fell back to the identifier's second
 * segment, both for the NSIS installer's `Publisher` uninstall value (its `MANUFACTURER`) and for
 * the app's `CompanyName` version resource (tauri-build).
 *
 * CopilotKit is the name the bundle already gives as its copyright: the installer's branding text,
 * the `LegalCopyright` version resource and the Mac app's copyright. The installer also keeps the
 * install folder under `Software\<publisher>\OpenBot` and reads it back on every update. Windows
 * registry keys ignore case, so CopilotKit is the same key v0.3.3 wrote under "copilotkit", and a
 * different name would lose the folder an update installs into.
 *
 * Plain file reads only, so it runs on any runner.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const tauri = join(import.meta.dir, "..", "src-tauri");
const readJson = (file: string) =>
  JSON.parse(readFileSync(join(tauri, file), "utf8"));

type Json = Record<string, unknown>;
type Config = {
  identifier: string;
  bundle: { publisher?: string; copyright?: string };
};

/** RFC 7396 merge, as `tauri build --config` lays an overlay on tauri.conf.json. */
function merge(base: unknown, patch: unknown): unknown {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch))
    return patch;
  const out: Json =
    typeof base === "object" && base !== null && !Array.isArray(base)
      ? { ...(base as Json) }
      : {};
  for (const [key, value] of Object.entries(patch as Json)) {
    if (value === null) delete out[key];
    else out[key] = merge(out[key], value);
  }
  return out;
}

/** What Tauri writes as the publisher: `bundle.publisher`, else the identifier's second segment. */
const publisherOf = (config: Config) =>
  config.bundle.publisher ??
  config.identifier.split(".")[1] ??
  config.identifier;

const base = readJson("tauri.conf.json");
const builds: Record<string, Config> = {
  "desktop CI": base,
  "Windows signing": merge(
    base,
    readJson("tauri.windows-signing.conf.json"),
  ) as Config,
  "Mac signing": merge(
    base,
    readJson("tauri.macos-signing.conf.json"),
  ) as Config,
};

for (const [build, config] of Object.entries(builds)) {
  test(`the ${build} build names CopilotKit as the publisher`, () => {
    expect(publisherOf(config)).toBe("CopilotKit");
  });

  test(`the ${build} build's publisher matches its copyright`, () => {
    expect(publisherOf(config)).toBe(config.bundle.copyright as string);
  });

  test(`the ${build} build keeps the identifier and the registry key an update reads`, () => {
    /*
     * THE BETA IS A FRESH INSTALL. The identifier moved to `app.turno.desktop` when the product was
     * renamed, and Atlas decided (14/11) not to migrate: the only installation that exists is the
     * CEO's Mac, already on the new identifier. A person coming from an OpenBot build installs Turno
     * from the installer rather than being updated in place — see `docs/windows-beta.md` and
     * `docs/desktop-install.md`.
     */
    expect(config.identifier).toBe("app.turno.desktop");
    // v0.3.3 kept its install folder under Software\copilotkit\OpenBot. Registry keys ignore case,
    // and the publisher is unchanged: only the identifier moved.
    expect(publisherOf(config).toLowerCase()).toBe("copilotkit");
  });
}
