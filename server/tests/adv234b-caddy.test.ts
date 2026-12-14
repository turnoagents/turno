import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

/**
 * The template's `/internal` block, in the two shapes the installer writes.
 *
 * This is the generator the VPS uses; the running server's Caddyfile has to be regenerated
 * for the block to take effect. The test pins the template, not the live server.
 */
const root = join(import.meta.dir, "..", "..");
const caddyfile = (env: Record<string, string>) =>
  execFileSync("bash", [join(root, "scripts", "vps-caddyfile.sh")], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", ...env },
  });

test("the domain Caddyfile blocks /internal before the proxy", () => {
  const text = caddyfile({
    MODE: "domain",
    DOMAIN: "app.turnoagents.com",
    ALT_DOMAIN: "159-69-3-21.sslip.io",
  });
  expect(text).toContain("@internal path /internal/*");
  expect(text).toContain("respond @internal 404");
  expect(text.indexOf("@internal")).toBeLessThan(text.indexOf("reverse_proxy"));
});

test("the plain HTTP Caddyfile blocks /internal too", () => {
  const text = caddyfile({ MODE: "http" });
  expect(text).toContain("@internal path /internal/*");
  expect(text).toContain("respond @internal 404");
  expect(text.indexOf("@internal")).toBeLessThan(text.indexOf("reverse_proxy"));
});
