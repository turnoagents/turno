import { expect, test } from "bun:test";
import { redact, redactedPreview } from "../src/redact";

test("a known secret is removed wherever it appears", () => {
  const secret = "local-api-key-0123456789";
  expect(redact(`curl -H 'x: ${secret}'`, [secret])).toBe(
    "curl -H 'x: [private]'",
  );
});

test("provider keys, bearer values and labelled tokens are removed", () => {
  const value = [
    "sk-live-abcdefghijklmnop",
    "Bearer abcdefghijklmnop",
    "api_key=abcdef123456",
    "password: hunter22",
    "ghp_abcdefghijklmnopqrstuvwxyz012345",
  ].join(" ");
  const safe = redact(value);
  expect(safe).not.toContain("sk-live");
  expect(safe).not.toContain("abcdefghijklmnop");
  expect(safe).not.toContain("hunter22");
  expect(safe).not.toContain("ghp_");
});

test("ordinary prose is left alone", () => {
  expect(redact("The tool finished and the answer is 42.")).toBe(
    "The tool finished and the answer is 42.",
  );
});

test("a preview is redacted before it is cut", () => {
  // Fake value, built at runtime so secret scanners do not flag the fixture.
  const secret = `key-${"0123456789abcdef".repeat(2)}`;
  const preview = redactedPreview(`token=${secret} ${"x".repeat(100)}`, 20, [
    secret,
  ]);
  expect(preview).not.toContain(secret);
  expect(preview.length).toBeLessThanOrEqual(20);
});
