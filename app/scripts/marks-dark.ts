/**
 * Writes `shared/marks/<id>-dark.svg` for every fixed near-black one-colour mark (see
 * `src/lib/marks-dark.ts`), and removes a dark file whose light mark is no longer one.
 *   bun app/scripts/marks-dark.ts
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { darkSvgOf } from "../src/lib/marks-dark";

const dir = join(import.meta.dir, "../../shared/marks");
const files = readdirSync(dir).filter((file) => file.endsWith(".svg"));
const wrote: string[] = [];
for (const file of files.filter((name) => !name.endsWith("-dark.svg"))) {
  const dark = darkSvgOf(readFileSync(join(dir, file), "utf8"));
  const target = join(dir, file.replace(/\.svg$/, "-dark.svg"));
  if (dark) {
    writeFileSync(target, dark);
    wrote.push(file.slice(0, -4));
  } else if (files.includes(file.replace(/\.svg$/, "-dark.svg")))
    rmSync(target);
}
console.log(wrote.length, wrote.join(" "));
