/**
 * The tool's one command.
 *
 *   bun scripts/design/check.ts
 *
 * Fails when there is a NEW divergence between Figma and the app, when a component of the screen has
 * no entry in the map, or when a generated file is stale. A known divergence lives in
 * `known-divergences.json` with a reason and an owner, so it does not fail every run — and a known
 * one that no longer exists shows up as stale, to be removed from the list.
 *
 * Nothing here writes: `--write` on the generators is a separate, explicit step.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Comparison, readComparison } from "./lib/comparison";

const here = import.meta.dir;
const repo = join(here, "..", "..");

type Divergence = { id: string; motivo: string; dono: string };

const known = JSON.parse(
  readFileSync(join(here, "known-divergences.json"), "utf8"),
) as Divergence[];
const knownIds = new Set(known.map((entry) => entry.id));
const failures: string[] = [];
const notes: string[] = [];

function run(args: string[]): { code: number; out: string; err: string } {
  const result = Bun.spawnSync(args, { cwd: repo });
  return {
    code: result.exitCode ?? 1,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
  };
}

/* ---------------------------------------------------------------------------------------------
 * 1. Tokens, name by name, against the app's CSS.
 * ------------------------------------------------------------------------------------------- */

const outcome = readComparison({
  spawn: (outDir) =>
    run([
      process.execPath,
      "scripts/design/compare-tokens.ts",
      "--out",
      outDir,
    ]),
});

let comparison: Comparison | null = null;
const divergenceIds: string[] = [];
if (!outcome.ok) {
  failures.push(`tokens: ${outcome.failure}`);
} else {
  comparison = outcome.comparison;
  for (const row of comparison.rows) {
    if (row.light.state !== "igual" || row.dark.state !== "igual") {
      divergenceIds.push(`cor:${row.token}`);
    }
  }
  for (const measure of comparison.measures) {
    if (measure.state !== "igual")
      divergenceIds.push(`medida:${measure.token}`);
  }
}

const fresh = divergenceIds.filter((id) => !knownIds.has(id));
const resolved = [...knownIds].filter((id) => !divergenceIds.includes(id));

if (comparison !== null && fresh.length) {
  failures.push(
    `${fresh.length} divergência(s) nova(s) sem entrada em known-divergences.json:`,
    ...fresh.map((id) => `  ${id}`),
  );
}
if (comparison !== null && resolved.length) {
  notes.push(
    `entrada(s) conhecida(s) que não divergem mais — podem sair da lista: ${resolved.join(", ")}`,
  );
}

/* ---------------------------------------------------------------------------------------------
 * 2. The map, against the frame it draws.
 * ------------------------------------------------------------------------------------------- */

type Node = { n: string; t: string; set?: string; c?: Node[] };
type Piece = {
  kind: string;
  status: string;
  import?: unknown;
  diffs?: string[];
};

const tree = JSON.parse(
  readFileSync(join(here, "screens", "tarefas-390.tree.json"), "utf8"),
) as { tree: Node };
const map = JSON.parse(
  readFileSync(join(here, "components.map.json"), "utf8"),
) as {
  pieces: Record<string, Piece>;
  icons: Record<string, string>;
};

const usedSets = new Set<string>();
const usedIcons = new Set<string>();
const walk = (node: Node) => {
  if (node.t === "INSTANCE" && node.set) {
    if (node.set.startsWith("ícone/")) usedIcons.add(node.set);
    else usedSets.add(node.set);
  }
  for (const child of node.c ?? []) walk(child);
};
walk(tree.tree);

for (const set of usedSets) {
  if (!map.pieces[set])
    failures.push(`componente do quadro sem entrada no mapa: ${set}`);
}
for (const icon of usedIcons) {
  if (!map.icons[icon])
    failures.push(`ícone do quadro sem nome Tabler no mapa: ${icon}`);
}
for (const [name, piece] of Object.entries(map.pieces)) {
  if (!["component", "container", "inline", "plain"].includes(piece.kind)) {
    failures.push(`mapa: ${name} tem kind inválido (${piece.kind})`);
  }
  if (!["piloto", "provisorio"].includes(piece.status)) {
    failures.push(`mapa: ${name} tem status inválido (${piece.status})`);
  }
  if (piece.status === "piloto" && !piece.import) {
    failures.push(`mapa: ${name} é piloto e não tem import`);
  }
}

/* ---------------------------------------------------------------------------------------------
 * 3. The generated files, against their sources.
 * ------------------------------------------------------------------------------------------- */

for (const script of ["gen-tokens.ts", "gen-screen.ts"]) {
  const result = run([process.execPath, `scripts/design/${script}`, "--check"]);
  if (result.code !== 0)
    failures.push(
      `${script} --check: ${result.err.trim() || result.out.trim()}`,
    );
}

/* ---------------------------------------------------------------------------------------------
 * Report.
 * ------------------------------------------------------------------------------------------- */

if (comparison !== null) {
  console.log(
    `tokens: ${comparison.rows.length} cores e ${comparison.measures.length} medidas conferidas; ` +
      `${divergenceIds.length} divergem (${knownIds.size} na lista de conhecidas)`,
  );
}
console.log(
  `mapa: ${usedSets.size} componentes e ${usedIcons.size} ícones na tela`,
);
for (const note of notes) console.log(`nota: ${note}`);

if (failures.length) {
  console.error(`\n${failures.length} problema(s):`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log("ok");
