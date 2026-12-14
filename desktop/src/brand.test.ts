import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DETAIL_LABELS, detailText } from "./PostgresSetup";

/*
 * BRAND-PT (#67), part 2: nothing the setup window says in its own words names the upstream
 * product. The keys of `DETAIL_LABELS` are the English lines the Rust side sends (they keep the old
 * name until `src-tauri` changes); what the person reads is the value.
 */
test("every line the setup window shows under the progress bar says Turno in Portuguese, not OpenBot", () => {
  // The keys are what the Rust side sends, and they keep the old name until `src-tauri` changes; what
  // a person reads comes from the catalogue, and that one never says OpenBot (#445).
  for (const line of Object.keys(DETAIL_LABELS)) {
    expect(detailText(line), line).not.toContain("OpenBot");
  }
});

test("the install that is already there is said as this app's own", () => {
  expect(detailText("OpenBot is already installed.")).toBe(
    "O Turno já está instalado neste Mac.",
  );
});

test("the window's title is the product's", () => {
  const html = readFileSync(join(import.meta.dir, "../index.html"), "utf8");
  expect(html).toContain("<title>Turno</title>");
  expect(html).not.toMatch(/<title>[^<]*OpenBot/);
});
