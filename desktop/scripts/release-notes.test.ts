import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "bun";

// release-notes.sh turns the titles of the issues closed since the last release into the `notes`
// JSON of the update feed (#363). The tests feed it a fixture (the shape `gh issue list --json
// number,title,closedAt` prints) so no run touches GitHub, and a fake `gh` proves the query the
// script sends when it does ask.
const script = join(import.meta.dir, "release-notes.sh");
const directories: string[] = [];

function workdir() {
  const root = mkdtempSync(join(tmpdir(), "turno-release-notes-"));
  directories.push(root);
  return root;
}

function fixture(issues: unknown): string {
  const path = join(workdir(), "issues.json");
  writeFileSync(path, JSON.stringify(issues));
  return path;
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function run(args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(["bash", script, ...args], {
    env: { ...process.env, ...env },
  });
  return {
    code: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

const three = [
  {
    number: 101,
    title: "Cartão de atualização com novidades",
    closedAt: "2026-11-18T12:00:00Z",
  },
  {
    number: 102,
    title: "Model picker: troca otimista",
    closedAt: "2026-11-20T18:00:00Z",
  },
  {
    number: 103,
    title: "Corrige foco do diálogo",
    closedAt: "2026-11-19T09:30:00Z",
  },
];

describe("release-notes.sh", () => {
  test("the script is valid bash", () => {
    expect(spawnSync(["bash", "-n", script]).exitCode).toBe(0);
  });

  test("it lists the closed issue titles, newest first, and repeats them in both languages", () => {
    const result = run(["2026-11-17"], {
      RELEASE_NOTES_FIXTURE: fixture(three),
    });

    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      pt: [
        "Model picker: troca otimista",
        "Corrige foco do diálogo",
        "Cartão de atualização com novidades",
      ],
      en: [
        "Model picker: troca otimista",
        "Corrige foco do diálogo",
        "Cartão de atualização com novidades",
      ],
      needsReview: true,
    });
  });

  test("every line is an issue title, nothing is written by the script", () => {
    const titles = three.map((issue) => issue.title);
    const notes = JSON.parse(
      run(["2026-11-17"], { RELEASE_NOTES_FIXTURE: fixture(three) }).stdout,
    );

    for (const line of [...notes.pt, ...notes.en]) {
      expect(titles).toContain(line);
    }
  });

  test("it prints no list when no issue is closed", () => {
    const result = run(["2026-11-17"], { RELEASE_NOTES_FIXTURE: fixture([]) });

    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("null");
  });

  test("a blank title is not an item, and the list still prints nothing when it is all there is", () => {
    const blank = run(["2026-11-17"], {
      RELEASE_NOTES_FIXTURE: fixture([
        { number: 1, title: "   ", closedAt: "2026-11-20T10:00:00Z" },
      ]),
    });
    expect(blank.stdout.trim()).toBe("null");

    const mixed = JSON.parse(
      run(["2026-11-17"], {
        RELEASE_NOTES_FIXTURE: fixture([
          { number: 1, title: "  ", closedAt: "2026-11-20T10:00:00Z" },
          {
            number: 2,
            title: "Corrige foco",
            closedAt: "2026-11-19T10:00:00Z",
          },
        ]),
      }).stdout,
    );
    expect(mixed.pt).toEqual(["Corrige foco"]);
  });

  test("an issue without closedAt goes last instead of breaking the order", () => {
    const notes = JSON.parse(
      run(["2026-11-17"], {
        RELEASE_NOTES_FIXTURE: fixture([
          { number: 1, title: "Sem data" },
          { number: 2, title: "Com data", closedAt: "2026-11-19T10:00:00Z" },
        ]),
      }).stdout,
    );
    expect(notes.pt).toEqual(["Com data", "Sem data"]);
  });

  test("MAX caps the list and the default is 5", () => {
    const many = Array.from({ length: 7 }, (_, index) => ({
      number: index + 1,
      title: `Item ${index + 1}`,
      closedAt: `2026-11-${String(20 - index).padStart(2, "0")}T10:00:00Z`,
    }));

    const capped = JSON.parse(
      run(["2026-11-01", "3"], { RELEASE_NOTES_FIXTURE: fixture(many) }).stdout,
    );
    expect(capped.pt).toEqual(["Item 1", "Item 2", "Item 3"]);

    const byDefault = JSON.parse(
      run(["2026-11-01"], { RELEASE_NOTES_FIXTURE: fixture(many) }).stdout,
    );
    expect(byDefault.pt).toHaveLength(5);
  });

  test("the output is an object the release script accepts as NOTES_FILE when there are items", () => {
    const notes = run(["2026-11-17"], {
      RELEASE_NOTES_FIXTURE: fixture(three),
    }).stdout;
    const checked = spawnSync(["jq", "-e", 'type == "object"'], {
      stdin: Buffer.from(notes),
    });

    expect(checked.exitCode).toBe(0);
  });

  test("it refuses a SINCE that is not a day", () => {
    for (const since of [
      "17-11-2026",
      "2026-11",
      "today",
      "2026-13-01",
      "2026-02-30",
    ]) {
      const result = run([since], { RELEASE_NOTES_FIXTURE: fixture(three) });
      expect(result.code).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toMatch(/SINCE must be/);
    }
  });

  test("a tag stands for the day of its commit, so the release names the tag it just shipped", () => {
    const root = workdir();
    const repository = join(root, "repository");
    mkdirSync(repository);
    const git = (...args: string[]) =>
      spawnSync(["git", "-C", repository, ...args], {
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Turno",
          GIT_AUTHOR_EMAIL: "turno@example.com",
          GIT_COMMITTER_NAME: "Turno",
          GIT_COMMITTER_EMAIL: "turno@example.com",
          GIT_AUTHOR_DATE: "2026-11-14T10:00:00Z",
          GIT_COMMITTER_DATE: "2026-11-14T10:00:00Z",
        },
      });
    expect(git("init", "-q").exitCode).toBe(0);
    writeFileSync(join(repository, "released.txt"), "v1.0.3");
    expect(git("add", "released.txt").exitCode).toBe(0);
    expect(git("commit", "-q", "-m", "Release v1.0.3").exitCode).toBe(0);
    expect(git("tag", "v1.0.3").exitCode).toBe(0);

    const result = spawnSync(
      ["bash", "-c", 'cd "$1" && bash "$2" v1.0.3', "bash", repository, script],
      { env: { ...process.env, RELEASE_NOTES_FIXTURE: fixture(three) } },
    );

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString()).pt[0]).toBe(
      "Model picker: troca otimista",
    );
  });

  test("a name that is neither a day nor a tag in this repository is refused", () => {
    const result = run(["nao-existe"], {
      RELEASE_NOTES_FIXTURE: fixture(three),
    });

    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("SINCE must be YYYY-MM-DD or a tag");
  });

  test("a missing or empty SINCE stops with the usage line", () => {
    for (const args of [[], [""]]) {
      const result = run(args, { RELEASE_NOTES_FIXTURE: fixture(three) });
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("usage: release-notes.sh SINCE [MAX]");
    }
  });

  test("it refuses a MAX that is not a positive number", () => {
    for (const max of ["0", "-1", "five", "1.5"]) {
      const result = run(["2026-11-17", max], {
        RELEASE_NOTES_FIXTURE: fixture(three),
      });
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("MAX must be a positive number");
    }
  });

  test("it fails, and prints no JSON, when the fixture file is missing", () => {
    const result = run(["2026-11-17"], {
      RELEASE_NOTES_FIXTURE: join(workdir(), "missing.json"),
    });

    expect(result.code).not.toBe(0);
    expect(result.stdout).toBe("");
  });

  test("it exits nonzero when the issue list is not JSON", () => {
    const path = join(workdir(), "broken.json");
    writeFileSync(path, "not json");
    const result = run(["2026-11-17"], { RELEASE_NOTES_FIXTURE: path });

    expect(result.code).not.toBe(0);
    expect(result.stdout).toBe("");
  });

  test("without a fixture it asks gh for the closed issues since SINCE in turnoagents/turno", () => {
    const root = workdir();
    const argsFile = join(root, "args.txt");
    mkdirSync(join(root, "bin"));
    writeFileSync(
      join(root, "bin", "gh"),
      [
        "#!/usr/bin/env bash",
        'printf "%s\\n" "$@" > "$GH_ARGS_FILE"',
        'cat "$GH_FIXTURE"',
        "",
      ].join("\n"),
    );
    chmodSync(join(root, "bin", "gh"), 0o755);

    const result = run(["2026-11-17"], {
      PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
      GH_ARGS_FILE: argsFile,
      GH_FIXTURE: fixture(three),
    });

    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).pt[0]).toBe(
      "Model picker: troca otimista",
    );

    const args = readFileSync(argsFile, "utf8").trim().split("\n");
    expect(args.slice(0, 4)).toEqual([
      "issue",
      "list",
      "-R",
      "turnoagents/turno",
    ]);
    expect(args).toContain("closed");
    expect(args).toContain("closed:>=2026-11-17 sort:updated-desc");
    expect(args).toContain("number,title,closedAt");
  });

  test("it names the repository only from RELEASE_NOTES_REPO", () => {
    const source = readFileSync(script, "utf8");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal shell text the script must contain
    expect(source).toContain('REPO="${RELEASE_NOTES_REPO:-turnoagents/turno}"');
  });
});
