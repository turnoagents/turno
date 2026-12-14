import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { translate } from "./i18n";

/*
 * #143: TODA mensagem que o Rust manda para a tela de preparação tem tradução.
 *
 * O sintoma era uma frase em inglês na preparação: "Turno is missing a piece it needs to start its
 * software… If this comes back: Install Compose v2: `brew install docker-compose`…". A frase vem de
 * `src-tauri/src/acquire.rs` e é montada para a tela, não para o log; a tradução existia, mas a
 * chave guardava um lugar (`{install}`) que ninguém preenchia, então nunca casava.
 *
 * ESTE TESTE PERCORRE O LADO RUST, e não uma lista escrita à mão: ele lê os fontes e recolhe as
 * frases que a preparação entrega à tela — as de `Problem::plain(...)`, as do campo `said` e as que
 * uma função dessas monta por dentro —, ignora os módulos `#[cfg(test)]` (onde há frases sintéticas
 * que ninguém vê) e exige, para cada uma:
 *
 *   1. que a tradução MUDE o texto (uma frase sem tradução volta igual, e é isso que falha);
 *   2. que o resultado não diga "OpenBot" — o nome antigo não aparece em nenhuma tela;
 *   3. que, quando a frase nomeia o produto, o resultado o nomeie como "Turno".
 *
 * Uma frase nova na preparação sem tradução falha aqui, que é o ponto: com a mensagem do Compose
 * como estava, este ficheiro falhava.
 */

const RUST = join(import.meta.dir, "..", "src-tauri", "src");

/**
 * OS FICHEIROS DA PREPARAÇÃO. A janela de preparação instala o motor, o Docker Desktop, o Compose, a
 * máquina, o servidor e o banco, e é desses passos que vêm as frases aqui verificadas. Ficam de fora
 * os ficheiros de outras telas — apps (composio), avaliação local, cofre, telemetria, atualização —,
 * que têm as suas próprias frases e não aparecem na preparação. Incluir um ficheiro aqui é dizer que
 * ele fala com esta tela.
 */
const PREPARATION = new Set([
  "acquire.rs",
  "docker_desktop.rs",
  "engine.rs",
  "install.rs",
  "main.rs",
  "problem.rs",
  "stack.rs",
  "upgrade.rs",
  "windows.rs",
]);

/** Os fontes da preparação, sem os módulos de teste (as frases sintéticas não vão para a tela). */
function rustSources(): Array<{ file: string; source: string }> {
  return readdirSync(RUST)
    .filter((name) => name.endsWith(".rs") && PREPARATION.has(name))
    .sort()
    .map((file) => ({
      file,
      source: withoutTestModules(readFileSync(join(RUST, file), "utf8")),
    }));
}

/**
 * O fonte sem os `#[cfg(test)] mod ... { ... }`. Conta chaves em vez de procurar a próxima seção: um
 * módulo de teste pode ter chaves dentro de strings e de macros, e cortar na primeira fecharia o
 * arquivo a meio.
 */
function withoutTestModules(source: string): string {
  let said = "";
  let at = 0;
  while (at < source.length) {
    const start = source.slice(at).search(/#\[cfg\(test\)\]\s*mod\s+\w+\s*\{/);
    if (start < 0) {
      said += source.slice(at);
      break;
    }
    said += source.slice(at, at + start);
    let cursor = at + start;
    cursor = source.indexOf("{", cursor);
    let depth = 1;
    cursor += 1;
    while (cursor < source.length && depth > 0) {
      if (source[cursor] === "{") depth += 1;
      else if (source[cursor] === "}") depth -= 1;
      cursor += 1;
    }
    at = cursor;
  }
  return said;
}

/** Os literais de string de uma expressão, com as continuações `\`+quebra de linha já unidas. */
function literalsOf(expression: string): string[] {
  const found: string[] = [];
  let at = 0;
  while (at < expression.length) {
    const open = expression.indexOf('"', at);
    if (open < 0) break;
    let cursor = open + 1;
    let value = "";
    while (cursor < expression.length && expression[cursor] !== '"') {
      if (expression[cursor] === "\\") {
        const next = expression[cursor + 1];
        if (next === "\n") {
          // A continuação do Rust come a quebra e os espaços do início da linha seguinte.
          cursor += 2;
          while (expression[cursor] === " " || expression[cursor] === "\t")
            cursor += 1;
          continue;
        }
        // `\n` e `\t` são a quebra e a tabulação, não as letras.
        value +=
          next === "n"
            ? "\n"
            : next === "t"
              ? "\t"
              : next === "r"
                ? "\r"
                : (next ?? "");
        cursor += 2;
        continue;
      }
      value += expression[cursor];
      cursor += 1;
    }
    found.push(value);
    at = cursor + 1;
  }
  return found;
}

/** O texto entre parênteses de `needle(`, equilibrando parênteses. */
function callsTo(source: string, needle: string): string[] {
  const found: string[] = [];
  let at = 0;
  while (at < source.length) {
    const start = source.indexOf(needle, at);
    if (start < 0) break;
    let cursor = start + needle.length;
    let depth = 1;
    const body = cursor;
    while (cursor < source.length && depth > 0) {
      if (source[cursor] === "(") depth += 1;
      else if (source[cursor] === ")") depth -= 1;
      cursor += 1;
    }
    found.push(source.slice(body, cursor - 1));
    at = cursor;
  }
  return found;
}

/**
 * O valor de cada `said:` — o campo que a tela mostra. Aceita o literal e o `format!`, que é como a
 * maioria é montada; pára na vírgula que fecha o campo, e não numa chave dentro da string.
 */
function saidValues(source: string): string[] {
  const found: string[] = [];
  const marker = /said:\s*/g;
  let match = marker.exec(source);
  while (match) {
    let cursor = match.index + match[0].length;
    const start = cursor;
    let depth = 0;
    let inString = false;
    while (cursor < source.length) {
      const char = source[cursor];
      if (inString) {
        if (char === "\\") cursor += 1;
        else if (char === '"') inString = false;
      } else if (char === '"') {
        inString = true;
      } else if (char === "(" || char === "[") depth += 1;
      else if (char === ")" || char === "]") depth -= 1;
      else if ((char === "," || char === "}") && depth === 0) break;
      cursor += 1;
    }
    found.push(source.slice(start, cursor));
    match = marker.exec(source);
  }
  return found;
}

/** O corpo de `fn name(...) { ... }`. */
function functionBody(source: string, name: string): string | undefined {
  const start = source.search(new RegExp(`fn\\s+${name}\\s*\\(`));
  if (start < 0) return undefined;
  const open = source.indexOf("{", start);
  if (open < 0) return undefined;
  let depth = 1;
  let cursor = open + 1;
  while (cursor < source.length && depth > 0) {
    if (source[cursor] === "{") depth += 1;
    else if (source[cursor] === "}") depth -= 1;
    cursor += 1;
  }
  return source.slice(open + 1, cursor - 1);
}

/** Uma frase que a tela pode mostrar: tem palavras e não é só um identificador. */
function isSentence(text: string): boolean {
  const said = text.replace(/\s+/g, " ").trim();
  return (
    said.length >= 18 && /^[A-ZÀ-Ý]/.test(said) && said.split(" ").length >= 4
  );
}

/** A instrução que a mensagem do Compose carrega dentro de si (macOS, a plataforma dos testes). */
const INSTALL =
  "Install Compose v2: `brew install docker-compose`, or install Docker Desktop, and make sure `docker-compose` is on PATH.";

/** Um valor de `{}`/`{0}`/`{name}`, para a frase chegar como a tela a recebe. */
function filled(template: string): string {
  return template
    .replace(/\{\s*install\s*\}/g, INSTALL)
    .replace(/\{[a-zA-Z0-9_]*\}/g, "42")
    .replace(/\s+/g, " ")
    .trim();
}

/** As frases que a preparação entrega à tela. */
function prepScreenSentences(): Array<{ where: string; said: string }> {
  const sources = rustSources();
  /* As funções que montam a frase por dentro podem estar noutro ficheiro: o mapa é de todos. */
  const bodies = new Map<string, string>();
  for (const { source } of sources) {
    for (const [, name] of source.matchAll(/fn\s+(\w+)\s*\(/g)) {
      const body = functionBody(source, name);
      if (body) bodies.set(name, body);
    }
  }

  const found: Array<{ where: string; said: string }> = [];
  const add = (where: string, text: string) => {
    if (isSentence(text)) found.push({ where, said: text });
  };
  for (const { file, source } of sources) {
    for (const body of callsTo(source, "Problem::plain(")) {
      add(`${file} Problem::plain`, literalsOf(body).join(""));
      /*
       * A FRASE MONTADA NUMA FUNÇÃO. `Problem::plain(acquire::missing_compose(..))` não tem literal
       * nenhum no argumento: a frase nasce dentro da função, e é lá que se recolhe.
       */
      for (const [, name] of body.matchAll(/\b(\w+)\s*\(/g)) {
        const definition = bodies.get(name);
        if (!definition) continue;
        for (const literal of literalsOf(definition))
          add(`${file} ${name}()`, literal);
      }
    }
    for (const body of saidValues(source)) {
      add(`${file} said`, literalsOf(body).join(""));
    }
    for (const body of callsTo(source, ".went(")) {
      add(`${file} went`, literalsOf(body).join(""));
    }
  }
  return found;
}

const PORTUGUESE = /[ãçéêíóúâõà]|\b(O Turno|Não|você|para|com|em|não)\b/;

describe("#143 toda mensagem da preparação fala português", () => {
  const sentences = prepScreenSentences();

  test("o corpus existe: o teste não passa por não ter encontrado nada", () => {
    /*
     * Uma varredura que deixasse de encontrar as frases passaria em silêncio; estes números são a
     * garantia de que os fontes continuam a ser lidos, e de que a frase do sintoma está no corpus.
     */
    expect(sentences.length).toBeGreaterThan(30);
    expect(sentences.some((one) => one.said.includes("missing a piece"))).toBe(
      true,
    );
  });

  test("nenhuma frase da preparação fica em inglês", () => {
    const untranslated: string[] = [];
    for (const { where, said } of sentences) {
      const input = filled(said);
      // O que já está em português no fonte não é uma frase por traduzir.
      if (PORTUGUESE.test(input)) continue;
      const output = translate(input);
      if (output === input) untranslated.push(`${where}: ${input}`);
    }
    expect(untranslated).toEqual([]);
  });

  test("nenhuma frase da preparação diz OpenBot", () => {
    const old: string[] = [];
    for (const { where, said } of sentences) {
      const output = translate(filled(said));
      if (/OpenBot/.test(output)) old.push(`${where}: ${output}`);
    }
    expect(old).toEqual([]);
  });

  test("uma frase que nomeia o produto diz Turno", () => {
    const unnamed: string[] = [];
    for (const { where, said } of sentences) {
      const input = filled(said);
      if (!/OpenBot|Turno/.test(input)) continue;
      const output = translate(input);
      if (!/Turno/.test(output)) unnamed.push(`${where}: ${output}`);
    }
    expect(unnamed).toEqual([]);
  });

  test("a frase do Compose é a da tela, e traz a instrução traduzida", () => {
    /*
     * A frase do sintoma, inteira, como o Rust a monta: a chave antiga guardava `{install}` e por
     * isso não casava. Esta verificação falha no código anterior à correção.
     */
    const input = `OpenBot is missing a piece it needs to start its software. Quit OpenBot, open it again and try again. If this comes back: ${INSTALL}`;
    const output = translate(input);
    expect(output).not.toBe(input);
    expect(output).not.toContain("OpenBot");
    expect(output).toContain("Turno");
    expect(output).toContain("Instale o Compose v2");
    // A frase de fora, traduzida: não sobra inglês no começo.
    expect(output.startsWith("Falta ao Turno")).toBe(true);
  });

  test("a busca da tradução não depende da marca", () => {
    /*
     * O lado Rust emite o nome antigo, mas uma frase que chegue já com o nome atual tem de ser
     * encontrada do mesmo jeito: a chave é a mesma, a marca não é a chave.
     */
    const withOld =
      "OpenBot is already starting or finishing a cancelled startup. Wait for it to finish, then try again.";
    const withCurrent = withOld.replace(/OpenBot/g, "Turno");
    expect(translate(withCurrent)).toBe(translate(withOld));
    expect(translate(withCurrent)).not.toContain("OpenBot");
  });
});
