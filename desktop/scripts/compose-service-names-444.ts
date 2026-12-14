#!/usr/bin/env bun
/**
 * Smoke test for the names the Rust desktop asks Compose for (#444, Sentinel's idea).
 *
 * WHAT IT CATCHES. The Windows P0 of #443 was one hard-coded service name (`hermes`) that the
 * release's Compose file no longer declared. Nothing in CI looked at the pair, so it shipped. This
 * reads every service name the Rust source passes to `compose exec`, `compose ps`, `compose stop`
 * and `compose restart`, and checks each one against `deploy/desktop/docker-compose.yml` — the file
 * the desktop installation actually runs.
 *
 * THE WHOLE FILE, NOT ONE LINE. `rustfmt` breaks a long `.args([...])` over several lines, and the
 * first version of this check read line by line: the #443 defect written that way — `"exec",` and
 * `"hermes",` on lines of their own — walked straight past it. So the source is read as one string,
 * its comments are blanked out (keeping every newline, so a report still names the line a person
 * opens), and each `.args([...])` is taken as a span by matching brackets. A name is read at the
 * position Compose reads it, not as any quoted word in the file.
 *
 * A NAME THAT IS INTENTIONALLY ALLOWED BY A RUNTIME CHECK is listed in `EXEMPT` with the reason: a
 * service that only exists in multi-Bot deployments. A new name that nobody declared fails the
 * test, which is the point.
 *
 * Run: `bun desktop/scripts/compose-service-names-444.ts`
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");

/** The services a Compose file declares, from its `services:` block. */
export function declaredServices(text: string): string[] {
  const names: string[] = [];
  let inServices = false;
  for (const line of text.split("\n")) {
    if (!line.startsWith(" ") && line.trim().endsWith(":")) {
      inServices = line.trim() === "services:";
      continue;
    }
    if (!inServices) continue;
    const match = /^ {2}([a-z][a-z0-9-]*):\s*$/.exec(line);
    if (match?.[1]) names.push(match[1]);
  }
  return names;
}

export type Call = "exec" | "ps" | "stop" | "restart" | "up";

/**
 * Names the Rust code asks Compose for that are NOT in the release Compose file, each with the
 * reason it is safe. Empty is the goal; every entry is a decision somebody made on purpose.
 */
const EXEMPT: Record<string, Partial<Record<Call, string>>> = {
  supervisor: {
    stop: "Only in multi-Bot installations; `stop_computers` returns before `compose stop` when the file has no supervisor (#439).",
  },
  "agent-computer": {
    ps: "Only in the multi-Bot installation; `shared_computer_volumes` needs `Computers::Scoped`, which needs the supervisor.",
    up: "Only a test raises it directly; the app raises what `services_on_disk` lists.",
  },
};

/**
 * The source with its comments blanked, newlines kept so a line number still means something.
 *
 * Comments have to go before the brackets are matched: the prose around these calls contains
 * apostrophes and parentheses, and a `//` inside a string would otherwise truncate a call. String
 * literals are kept as they are, because they are what is being read.
 */
export function withoutComments(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const two = source.slice(i, i + 2);
    if (two === "//") {
      while (i < source.length && source[i] !== "\n") {
        out += " ";
        i++;
      }
      continue;
    }
    if (two === "/*") {
      out += "  ";
      i += 2;
      while (i < source.length && source.slice(i, i + 2) !== "*/") {
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      out += "  ";
      i += 2;
      continue;
    }
    // A raw string (`r"…"`, `r#"…"#`) holds no escapes, and a `//` inside it is not a comment.
    const raw = /^r(#*)"/.exec(source.slice(i, i + 8));
    if (source[i] === "r" && raw) {
      const fence = `"${raw[1]}`;
      const start = i;
      i += raw[0].length;
      const end = source.indexOf(fence, i);
      i = end === -1 ? source.length : end + fence.length;
      out += source.slice(start, i);
      continue;
    }
    if (source[i] === '"') {
      out += '"';
      i++;
      while (i < source.length) {
        out += source[i];
        if (source[i] === "\\") {
          out += source[i + 1] ?? "";
          i += 2;
          continue;
        }
        if (source[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    out += source[i];
    i++;
  }
  return out;
}

/** The index of the `]` that closes the `[` at `open`, skipping over string literals. */
function closingBracket(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\") i++;
        i++;
      }
      continue;
    }
    if (char === "[" || char === "(" || char === "{") depth++;
    if (char === "]" || char === ")" || char === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Every element of one `.args([...])` array, in order; `null` where it is not a bare literal. */
export function elementsOf(array: string): Array<string | null> {
  const parts: string[] = [];
  let current = "";
  let i = 0;
  while (i < array.length) {
    const char = array[i];
    if (char === '"') {
      const start = i;
      i++;
      while (i < array.length && array[i] !== '"') {
        if (array[i] === "\\") i++;
        i++;
      }
      i++;
      current += array.slice(start, i);
      continue;
    }
    if (char === "(" || char === "{" || char === "[") {
      const close = closingBracket(array, i);
      const end = close === -1 ? array.length : close + 1;
      current += array.slice(i, end);
      i = end;
      continue;
    }
    if (char === ",") {
      parts.push(current);
      current = "";
      i++;
      continue;
    }
    current += char;
    i++;
  }
  parts.push(current);
  return parts
    .map((part) => part.trim())
    .map((part) => /^&?\s*"((?:[^"\\]|\\.)*)"$/.exec(part)?.[1] ?? null);
}

/** Flags that take the next element as their value, so it is not a service name. */
const VALUED_FLAGS = new Set([
  "-f",
  "--file",
  "-p",
  "--project-name",
  "--profile",
  "--env-file",
  "--project-directory",
  "--ansi",
  "--progress",
  "-H",
  "--host",
  "--format",
  "--filter",
  "--time",
  "--timeout",
  "-t",
  "--scale",
  "--index",
  "-e",
  "--env",
  "-u",
  "--user",
  "-w",
  "--workdir",
]);

/** The positionals of one Compose argument list: the subcommand first, then its operands. */
function positionals(elements: Array<string | null>): string[] {
  const out: string[] = [];
  for (let i = 0; i < elements.length; i++) {
    const element = elements[i];
    if (element === null) continue;
    if (element.startsWith("-")) {
      if (VALUED_FLAGS.has(element)) i++;
      continue;
    }
    out.push(element);
  }
  return out;
}

/**
 * What service, if any, one `.args([...])` hands Compose, read at the position Compose reads it.
 *
 * `exec` names it right after `-T` (or as its first operand); `ps` after its flags; `stop` and
 * `restart` take a list. `up` names services too, but the app computes that list from the file
 * itself (`services_on_disk`), so a literal there is a test or an older shape and is not checked.
 */
export function serviceOf(array: string): { name: string; call: Call } | null {
  const elements = elementsOf(array);
  const words = positionals(elements);
  const command = words[0];
  if (!command) return null;
  if (command === "exec") {
    // `-T` is a flag of `exec` with no value, so its next element is the service.
    const at = elements.indexOf("-T");
    const name = at === -1 ? words[1] : elements[at + 1];
    if (!name || name.startsWith("-")) return null;
    return { name, call: "exec" };
  }
  if (command === "ps") {
    const operands = words.slice(1);
    const name = operands.at(-1);
    return name ? { name, call: "ps" } : null;
  }
  if (command === "stop" || command === "restart") {
    const operands = words.slice(1);
    const name = operands[0];
    if (!name) return null;
    return { name, call: command };
  }
  return null;
}

/** Every service name a Rust source hands Compose, with the line it is written on. */
export function namesAskedFor(source: string): Array<{
  name: string;
  line: number;
  call: Call;
}> {
  const text = withoutComments(source);
  const found: Array<{ name: string; line: number; call: Call }> = [];
  const lineAt = (index: number) => text.slice(0, index).split("\n").length;
  // Only Compose, never the engine's own `exec` into a container: `local_images` and `local_update`
  // run `docker exec <node> kubectl …`, whose first operand is a container, not a Compose service.
  const composeVars = new Set(
    [
      ...text.matchAll(
        /let\s+(?:mut\s+)?(\w+)\s*=\s*compose_(?:start_)?command\(/g,
      ),
    ]
      .map((match) => match[1])
      .filter((name): name is string => !!name),
  );
  for (const match of text.matchAll(/\.args\(\s*&?\s*\[/g)) {
    const open = (match.index ?? 0) + match[0].length - 1;
    const close = closingBracket(text, open);
    if (close === -1) continue;
    const statementStart = Math.max(
      text.lastIndexOf(";", open),
      text.lastIndexOf("{", open),
      text.lastIndexOf("}", open),
    );
    const receiver = /(\w+)\s*$/.exec(text.slice(statementStart + 1, open));
    const statement = text.slice(statementStart + 1, open);
    const isCompose =
      /compose_(?:start_)?command\(/.test(statement) ||
      (receiver !== null && composeVars.has(receiver[1] as string));
    if (!isCompose) continue;
    const service = serviceOf(text.slice(open + 1, close));
    if (service) found.push({ ...service, line: lineAt(open) });
  }
  return found;
}

/** The files under a directory, recursively, that end in `.rs`. */
function rustFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...rustFiles(path));
    else if (entry.name.endsWith(".rs")) found.push(path);
  }
  return found;
}

/** Every name in `source` that `declared` does not have and that no exemption covers. */
export function problemsIn(
  source: string,
  declared: Set<string>,
  file = "source.rs",
): string[] {
  const problems: string[] = [];
  for (const { name, line, call } of namesAskedFor(source)) {
    if (declared.has(name)) continue;
    if (EXEMPT[name]?.[call]) continue;
    problems.push(
      `${file}:${line} does compose ${call} on "${name}", which deploy/desktop/docker-compose.yml does not declare and this call is not exempt for`,
    );
  }
  return problems;
}

if (import.meta.main) {
  const compose = readFileSync(
    join(root, "deploy", "desktop", "docker-compose.yml"),
    "utf8",
  );
  const declared = new Set(declaredServices(compose));
  const problems = rustFiles(join(root, "desktop", "src-tauri", "src")).flatMap(
    (path) =>
      problemsIn(
        readFileSync(path, "utf8"),
        declared,
        path.slice(join(root, "desktop", "src-tauri").length + 1),
      ),
  );
  if (problems.length > 0) {
    console.error(
      `Compose service names that the release file does not declare:\n${problems.join("\n")}`,
    );
    process.exit(1);
  }
  console.log(
    `Every Compose service name in the Rust desktop exists in deploy/desktop/docker-compose.yml (${[...declared].join(", ")}) or is exempt with a reason.`,
  );
}
