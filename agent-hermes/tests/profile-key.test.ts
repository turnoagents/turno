import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { profileApiKey } from "../src/profile-key";

function home(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "hermes-profiles-"));
  for (const [profile, contents] of Object.entries(files)) {
    const dir = join(root, "profiles", profile);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".env"), contents, { mode: 0o600 });
  }
  return root;
}

test("a profile's own API_SERVER_KEY is read from its .env", () => {
  const root = home({
    "bot-a":
      "OPENBOT_MODEL_API_KEY=model\nAPI_SERVER_KEY=profile-a-key-0123456789\n",
  });
  expect(profileApiKey(root, "bot-a")).toBe("profile-a-key-0123456789");
});

test("a missing profile, a missing key or a bad name gives no key", () => {
  const root = home({ "bot-b": "OPENBOT_MODEL_API_KEY=model\n" });
  expect(profileApiKey(root, "bot-b")).toBeUndefined();
  expect(profileApiKey(root, "bot-missing")).toBeUndefined();
  expect(profileApiKey(root, "../bot-b")).toBeUndefined();
});
