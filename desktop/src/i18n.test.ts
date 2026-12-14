import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { desktopLocale, translate } from "./i18n";
import { EXACT, FROM_RUST, IN_SECTIONS, REMOVE_WITH_CPK_OUT } from "./pt-BR";

/*
 * DESK-PT (#72): as janelas do Turno que abrem antes do app falam português do Brasil, sem
 * "CopilotKit" nem "OpenBot", e nenhuma frase escrita no código fica em inglês sem tradução.
 */

const SRC = import.meta.dir;

describe("as frases pedidas", () => {
  const said = (text: string) => translate(text);

  test("preparação", () => {
    expect(said("Set up Turno")).toBe("Preparar o Turno");
    expect(said("Install")).toBe("Instalar");
    expect(said("Get setup help")).toBe("Obter ajuda com a preparação");
    expect(said("Back")).toBe("Voltar");
    expect(said("Retry")).toBe("Tentar de novo");
  });

  test("encerramento", () => {
    expect(said("Shutting down Turno")).toBe("Encerrando o Turno");
    expect(said("Closing Turno's apps")).toBe(
      "Fechando os aplicativos do Turno",
    );
    expect(said("Stopping Turno")).toBe("Parando o Turno");
    expect(said("In progress")).toBe("Em andamento");
    expect(said("so far")).toBe("até agora");
    expect(said("Less than a minute left")).toBe("Falta menos de um minuto");
  });

  test("frases com número ou nome no meio", () => {
    expect(said("Step 2 of 4")).toBe("Passo 2 de 4");
    expect(said("About 3 minutes left.")).toBe("Faltam cerca de 3 minutos.");
    expect(said("Downloading… 42%")).toBe("Baixando… 42%");
    expect(said("Waiting for 1 conversation to finish")).toBe(
      "Esperando 1 conversa terminar",
    );
    expect(said("Waiting for 2 conversations to finish")).toBe(
      "Esperando 2 conversas terminarem",
    );
    expect(said("Sign in with ChatGPT")).toBe("Entrar com ChatGPT");
    expect(said("Step 2 of 4 · Waiting for you")).toBe(
      "Passo 2 de 4 · Esperando por você",
    );
    expect(
      said(
        "Docker Desktop isn't sharing your Turno folder, so Turno can't start. In Docker Desktop, open Settings › Resources › File sharing, add /Users/ana/Turno, and apply the change. Then try again.",
      ),
    ).toBe(
      "O Docker Desktop não está compartilhando a pasta do Turno, então o Turno não pode iniciar. No Docker Desktop, abra Configurações › Recursos › File sharing, adicione /Users/ana/Turno e aplique a mudança. Depois tente de novo.",
    );
    expect(
      said(
        "Docker Desktop isn't sharing your OpenBot folder, so OpenBot can't start. In Docker Desktop, open Settings › Resources › File sharing, add /Users/ana/OpenBot, and apply the change. Then try again.",
      ),
    ).toBe(
      "O Docker Desktop não está compartilhando a pasta do Turno, então o Turno não pode iniciar. No Docker Desktop, abra Configurações › Recursos › File sharing, adicione /Users/ana/OpenBot e aplique a mudança. Depois tente de novo.",
    );
  });

  test("a máquina do Turno e o watchdog falam português", () => {
    expect(said("Turno machine: running")).toBe("Máquina do Turno: ligada");
    expect(said("Turno machine: starting")).toBe("Máquina do Turno: iniciando");
    expect(said("Turno machine: stopped")).toBe("Máquina do Turno: desligada");
    expect(
      said(
        "Turno’s machine is almost out of disk space. Free space on this Mac and try again.",
      ),
    ).toBe(
      "A máquina do Turno está quase sem espaço em disco. Libere espaço neste Mac e tente de novo.",
    );
    expect(
      said(
        "Turno's virtual machine stopped four times and could not be recovered. Restart Turno.",
      ),
    ).toBe(
      "A máquina virtual do Turno parou quatro vezes e não pôde ser recuperada. Reinicie o Turno.",
    );
    expect(
      said(
        "The server in Turno's virtual machine is not compatible with this app. Update it before starting.",
      ),
    ).toBe(
      "O servidor na máquina virtual do Turno não é compatível com este aplicativo. Atualize-a antes de iniciar.",
    );
    expect(
      said(
        "The server in Turno's virtual machine does not report API compatibility (apiCompat). Update the machine before starting.",
      ),
    ).toBe(
      "O servidor na máquina virtual do Turno não informa a compatibilidade de API (apiCompat). Atualize a máquina antes de iniciar.",
    );
    expect(
      said(
        "Turno needs 2 GB free; this computer has 1.4 GB. Free up space, then try again.",
      ),
    ).toBe(
      "O Turno precisa de 2 GB livres; este computador tem 1,4 GB. Libere espaço e tente de novo.",
    );
    expect(
      said(
        "Some of Turno's files are missing on this computer. Install them again and try again.",
      ),
    ).toBe(
      "Faltam arquivos do Turno neste computador. Instale-os de novo e tente de novo.",
    );
    expect(
      said(
        "Turno's virtual machine needs at least 2 GB free on this Mac, and only 1.5 GB are free. Free up space and try again.",
      ),
    ).toBe(
      "A máquina virtual do Turno precisa de pelo menos 2 GB livres neste Mac, e só há 1,5 GB livres. Libere espaço e tente de novo.",
    );
    expect(
      said(
        "The server in Turno's virtual machine speaks API compatibility 2, and this app supports 1 to 1. Update the machine before starting.",
      ),
    ).toBe(
      "O servidor na máquina virtual do Turno fala a compatibilidade de API 2, e este aplicativo suporta 1 a 1. Atualize a máquina antes de iniciar.",
    );
  });

  test("espaços e quebras de linha do JSX não atrapalham", () => {
    expect(
      said(
        "\n   Sign in with your Turno account to open your\n   workspace.\n",
      ),
    ).toBe("\n   Entre com a sua conta Turno para abrir o seu workspace.\n");
  });

  test("a seção da barra de etapas não confunde com o botão", () => {
    expect(translate("Install", true)).toBe("Instalação");
    expect(translate("Install")).toBe("Instalar");
  });

  test("o nome antigo do produto não passa, nem numa frase que não conhecemos", () => {
    expect(translate("OpenBot did something we never wrote down.")).toBe(
      "Turno did something we never wrote down.",
    );
  });

  test("uma frase desconhecida volta como veio", () => {
    expect(translate("Something nobody wrote down.")).toBe(
      "Something nobody wrote down.",
    );
  });
});

describe("o idioma", () => {
  test("é português do Brasil, a menos que o endereço peça inglês", () => {
    expect(desktopLocale("")).toBe("pt-BR");
    expect(desktopLocale("?foo=1")).toBe("pt-BR");
    expect(desktopLocale("?lang=en")).toBe("en");
  });

  test("a escolha feita dentro do app vale nestas janelas (#445)", () => {
    // `main.tsx` runs before the app, and the app stores the person's language under this key.
    // Without reading it, someone running Turno in English still met a Portuguese setup window.
    const previous = globalThis.window;
    const store = new Map<string, string>();
    const fake = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
      },
    };
    (globalThis as unknown as { window: unknown }).window = fake;
    try {
      store.set("openbot.locale", "en");
      expect(desktopLocale("")).toBe("en");
      store.set("openbot.locale", "pt-BR");
      expect(desktopLocale("")).toBe("pt-BR");
      // The address still wins: it is the test and debugging instrument.
      expect(desktopLocale("?lang=en")).toBe("en");
      expect(desktopLocale("?lang=pt")).toBe("pt-BR");
      // Nothing stored stays Portuguese, as the window always was.
      store.clear();
      expect(desktopLocale("")).toBe("pt-BR");
    } finally {
      (globalThis as unknown as { window: unknown }).window = previous;
    }
  });
});

describe("o dicionário", () => {
  const all = [...EXACT, ...REMOVE_WITH_CPK_OUT, ...FROM_RUST];
  const outsideCpk = [...EXACT, ...FROM_RUST];

  test("nenhuma frase em português diz CopilotKit ou OpenBot, fora do grupo da CPK-OUT", () => {
    const bad = outsideCpk
      .filter(([, pt]) => /CopilotKit|OpenBot/i.test(pt))
      .map(([en]) => en);
    expect(bad).toEqual([]);
  });

  test('o grupo da CPK-OUT diz a verdade: a conta é da CopilotKit, nunca "do Turno"', () => {
    for (const [en, pt] of REMOVE_WITH_CPK_OUT) {
      expect(en, en).toContain("CopilotKit");
      expect(pt, en).toContain("CopilotKit");
      expect(pt, en).not.toMatch(
        /conta do Turno|sua conta\.|a sua conta\b(?! da)/,
      );
    }
  });

  test("toda frase foi mesmo traduzida", () => {
    const same = all
      .filter(
        ([en, pt]) =>
          en === pt &&
          !/^(Turno|Docker Desktop|Claude Agent SDK|Intel VT-x|AMD-V|https?:.*)$/.test(
            en,
          ),
      )
      .map(([en]) => en);
    expect(same).toEqual([]);
  });

  test("nenhuma chave aparece duas vezes com traduções diferentes", () => {
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    for (const [en, pt] of all) {
      const key = en.replace(/\s+/g, " ").trim();
      if (seen.has(key) && seen.get(key) !== pt) clashes.push(key);
      seen.set(key, pt);
    }
    expect(clashes).toEqual([]);
  });
});

/**
 * Cada frase que o código desta pasta escreve para a tela (texto de JSX, rótulos e frases soltas)
 * tem tradução. Quando uma frase nova entra sem ela, este teste mostra qual.
 *
 * Fora da conta: as que já estão em português, as que são só uma marca ou um comando, e as que o
 * código só compara (não aparecem na tela como estão).
 */
const NOT_SHOWN = new Set<string>([
  // Nomes de produtos e de provedores, escritos como são.
  "Google",
  "Claude",
  "Escape",
  "Claude Agent SDK",
  "Docker Desktop",
  // Pedaços que o código junta em frases maiores, traduzidas por regra (`i18n.ts`).
  "It needs",
  "Turno needs",
  "This computer doesn't give Turno",
  "Docker Desktop doesn't give Turno",
  "Stop your Podman machine, raise them with podman machine set, start it again",
  "Raise them in Docker Desktop > Settings > Resources",
  'Stop your Podman machine, run podman machine set ${raised.map((resource) => podmanFlag[resource]).join(" ")}, start it again',
  'Raise the ${short.length === 1 ? `${limitName[short[0]]} limit` : "limits"} in Docker Desktop > Settings > Resources${shortfall.disk ? ", or free space in Docker" : ""}',
  "Turno is nearly out of disk space.${free}${needs40} ${fix}, then ${then}.",
  "Turno is recovering from low disk space. Wait a few minutes, then ${then}.",
  "About ${minutes} minutes left.",
  "About ${minutes} minutes left",
  "Step ${step.position.at} of ${step.position.of}",
  "Downloading… ${Math.min(100, Math.round((progress.downloaded / progress.total) * 100))}%",
  "Waiting for ${count} ${conversations} to finish",
  "Signed in to ${row.name}.",
  "A saved ${row.name} sign-in will be checked when you start.",
  "Approve the request in your browser. ${row.name} will finish this on its own.",
  "Sign in with ${row.name}",
  "Turno couldn't finish updating, so it runs the version it had.${where} Your data is kept, and Turno tries again the next time it starts.",
  "The server is slow to respond. Trying again in ${Math.max(1, retryInSecs)} s.",
  "Retrying every 30 s · last try ${Math.max(0, lastAttemptSecs)} s ago",
  "Set-VMProcessor -VMName &lt;name&gt; -ExposeVirtualizationExtensions $true",
  "https://…/v1",
  "http://ollama:11434/v1",
  // Um nome de pessoa num exemplo de formulário: não se traduz.
  "Ana Souza",
]);

const PORTUGUESE = /[ãçéêíóúâõà]|\b(O Turno|Não|você|para|com|em)\b/;

function sentencesIn(file: string): string[] {
  const source = readFileSync(join(SRC, file), "utf8");
  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: string[] = [];
  const add = (text: string) => {
    const said = text.replace(/\s+/g, " ").trim();
    if (said && /[A-Za-z]{3,}/.test(said)) found.push(said);
  };
  const SKIP_ATTRIBUTES =
    /^(className|href|key|id|type|role|src|srcSet|media|name|value|htmlFor|data-.*|style|autoComplete|rel|target|inputMode|spellCheck|width|height|viewBox|d|fill|stroke.*|cx|cy|r|x|y|points|transform)$/;
  const SPOKEN = new Set([
    "title",
    "aria-label",
    "placeholder",
    "alt",
    "aria-description",
  ]);
  const visit = (node: ts.Node) => {
    if (
      ts.isImportDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node)
    )
      return;
    if (ts.isJsxText(node)) add(node.getText());
    else if (
      ts.isJsxAttribute(node) &&
      node.initializer &&
      ts.isStringLiteral(node.initializer) &&
      !SKIP_ATTRIBUTES.test(node.name.getText()) &&
      (SPOKEN.has(node.name.getText()) ||
        /[A-Z][a-z]+( [a-zA-Z]+|…)/.test(node.initializer.text))
    )
      add(node.initializer.text);
    else if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      !ts.isJsxAttribute(node.parent) &&
      !ts.isImportDeclaration(node.parent) &&
      !ts.isExternalModuleReference(node.parent) &&
      !ts.isLiteralTypeNode(node.parent) &&
      !ts.isElementAccessExpression(node.parent) &&
      !(
        ts.isCallExpression(node.parent) &&
        /^(invoke|listen|emit|querySelector|getElementById|setAttribute|getItem|setItem|addEventListener|removeEventListener)/.test(
          node.parent.expression.getText().split(".").pop() ?? "",
        )
      )
    ) {
      const text = node.text.trim();
      if (
        (/\s/.test(text) || /^[A-Z][a-z]{3,}$/.test(text)) &&
        /^[A-ZÀ-Ý“"‘'(]/.test(text)
      )
        add(node.text);
    } else if (
      ts.isTemplateExpression(node) &&
      !ts.isJsxAttribute(node.parent)
    ) {
      const text = node.getText().slice(1, -1);
      if (/\s/.test(text) && /^[A-Z]/.test(text)) add(text);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

const cpkOut = new Set(REMOVE_WITH_CPK_OUT.map(([en]) => en));

describe("o que o código escreve para a tela", () => {
  const files = readdirSync(SRC).filter(
    (file) =>
      /\.tsx?$/.test(file) &&
      !/\.test\./.test(file) &&
      ![
        "i18n.ts",
        "pt-BR.ts",
        "siteFaces.ts",
        // Os previews de desenvolvimento (`?preview=setup`, `?preview=status`), que não vão no
        // app empacotado: são a máquina e o momento de uma captura, não texto do produto.
        "setup-preview.ts",
        "status-preview.ts",
        // Já escritas em português (as frases em inglês que o Rust manda estão em `pt-BR.ts`).
        "PostgresSetup.tsx",
        "PostgresWindowsGate.tsx",
        "StatusWindow.tsx",
      ].includes(file),
  );

  test("tem tradução, sem CopilotKit nem OpenBot", () => {
    const untranslated: string[] = [];
    const branded: string[] = [];
    for (const file of files) {
      for (const sentence of sentencesIn(file)) {
        if (PORTUGUESE.test(sentence) || NOT_SHOWN.has(sentence)) continue;
        if (/^M[\d.-]|\(prefers-/.test(sentence)) continue;
        // Marca e nome técnico escritos como são; e o nome das seções, traduzido por contexto.
        if (
          /^(Turno|beta|Intel VT-x|AMD-V)$/.test(sentence) ||
          sentence in IN_SECTIONS
        )
          continue;
        const said = translate(sentence);
        if (said === sentence)
          untranslated.push(`${file}: ${sentence.slice(0, 110)}`);
        else if (/CopilotKit|OpenBot/i.test(said) && !cpkOut.has(sentence))
          branded.push(`${file}: ${said.slice(0, 110)}`);
      }
    }
    expect(branded).toEqual([]);
    expect(untranslated).toEqual([]);
  });
});

/*
 * DESK-PT / WIN-ERR-PT (#97): a frase que o Rust manda para a tela também precisa de tradução.
 *
 * O teste acima varre os arquivos desta pasta. As frases das telas de preparação e de encerramento,
 * porém, nascem no lado Rust (`Problem::plain` e `Problem::with` em `src-tauri`) e chegam prontas
 * para a janela trocar. Nada conferia essas frases, e o custo apareceu no Windows: "OpenBot could
 * not download what it needs to run. Check the internet connection and try again." ficou em inglês
 * numa tela em pt-BR, porque a tradução existente era de OUTRA frase do Rust ("the software it
 * needs", em `install.rs`) e a de `main.rs` nunca foi escrita.
 *
 * Este teste lê o Rust e cobra uma tradução para cada frase em inglês que ele pode mostrar.
 */
describe("as frases que vêm do Rust", () => {
  /**
   * Every first-argument string of `Problem::plain(...)` and `Problem::with(...)`, with Rust's
   * backslash-continued lines joined the way the compiler joins them.
   */
  function rustPhrases(): Map<string, string[]> {
    const root = join(SRC, "../src-tauri/src");
    const found = new Map<string, string[]>();
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const at = join(dir, entry.name);
        if (entry.isDirectory()) walk(at);
        else if (entry.name.endsWith(".rs"))
          scan(productionHalf(readFileSync(at, "utf8")), at, found);
      }
    };
    walk(root);
    return found;
  }

  /**
   * The half of a Rust file that runs in the app.
   *
   * Test modules sit in their own `#[cfg(test)]` block, and their strings never reach a window. The
   * FIRST such marker in a file is not always that block — `main.rs` has attribute-only ones near
   * the top — so the split is at the last marker that starts a module: the one followed by `mod`.
   */
  function productionHalf(source: string): string {
    /*
     * The block is the inline `mod tests { ... }` at the end of a file. `#[cfg(test)] mod
     * test_support;` near the top of `main.rs` is a DECLARATION of a sibling file, not that block,
     * and cutting there dropped every sentence after line 388 — including the 404 this test exists
     * for. So the marker requires an opening brace.
     */
    const marker = /#\[cfg\(test\)\]\s*\n?\s*mod\s+tests\s*\{/;
    const match = marker.exec(source);
    return match ? source.slice(0, match.index) : source;
  }

  function scan(
    source: string,
    file: string,
    into: Map<string, string[]>,
  ): void {
    const marker = /Problem::(?:plain|with)\(/g;
    for (let match = marker.exec(source); match; match = marker.exec(source)) {
      // Walk to the matching close paren, so a nested call does not cut the argument short.
      let depth = 1;
      let at = marker.lastIndex;
      let argument = "";
      let inString = false;
      while (at < source.length && depth > 0) {
        const character = source[at];
        if (inString) {
          if (character === "\\") {
            argument += source.slice(at, at + 2);
            at += 2;
            continue;
          }
          if (character === '"') inString = false;
          argument += character;
        } else if (character === '"') {
          inString = true;
          argument += character;
        } else if (character === "(") {
          depth += 1;
        } else if (character === ")") {
          depth -= 1;
        } else if (depth === 1) {
          argument += character;
        }
        at += 1;
      }
      const literals = argument.match(/"(?:[^"\\]|\\.)*"/g) ?? [];
      const first = literals[0];
      if (!first) continue;
      const text = first
        .slice(1, -1)
        // Rust's `\` at the end of a line swallows the newline and the indentation after it.
        .replace(/\\\s*\n\s*/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (text) into.set(text, [...(into.get(text) ?? []), file]);
    }
  }

  /** The marks of a sentence already written in Portuguese rather than translated into it. */
  const WHOLE_PHRASE_IN_PORTUGUESE =
    /[ãõçáéíóúâêôà]|\b(não|Não|para|você|Tente|tente|Confira|confira|Feche|O Turno)\b/;

  /**
   * A phrase the person can read: a sentence, not a log token, a placeholder or a key.
   *
   * `Problem::plain`/`with` also carry short internal results ("refused", "pull failed") that never
   * become a headline; the window's headline is the sentence, and a sentence here starts with a
   * capital and has more than one word.
   */
  const shown = (text: string) =>
    /^[A-ZÀ-Ú]/.test(text) &&
    /\s/.test(text) &&
    /[a-z]{3,}/.test(text) &&
    !/^\{[^}]*\}$/.test(text) &&
    // Already Portuguese: these need no key, and their absence is not a defect.
    !WHOLE_PHRASE_IN_PORTUGUESE.test(text) &&
    // A debug build's own warning, guarded by an environment variable that never exists in a
    // release; it is not a window's sentence.
    !text.includes("{RECORDER_HOST_TEST_HOME}");

  test("nenhuma frase em inglês do Rust fica sem tradução", () => {
    const missing: string[] = [];
    for (const [text, files] of rustPhrases()) {
      if (!shown(text)) continue;
      if (translate(text) === text)
        missing.push(`${files[0]?.split("/").pop()}: ${text.slice(0, 120)}`);
    }
    expect(missing).toEqual([]);
  });

  test("nenhuma frase que a pessoa lê no Rust diz OpenBot (#69)", () => {
    const offenders: string[] = [];
    for (const [text, files] of rustPhrases()) {
      if (!shown(text)) continue;
      if (/\bOpenBot\b/.test(text))
        offenders.push(`${files[0]?.split("/").pop()}: ${text.slice(0, 120)}`);
    }
    expect(offenders).toEqual([]);
  });

  test("a frase do 404 do Windows, que apareceu em inglês, é traduzida", () => {
    // The exact sentence from the Sentinel's capture, and the one beside it that did have a key.
    expect(
      translate(
        "OpenBot could not download what it needs to run. Check the internet connection and try again.",
      ),
    ).toBe(
      "O Turno não conseguiu baixar o que precisa para funcionar. Confira a conexão com a internet e tente de novo.",
    );
    expect(
      translate(
        "OpenBot could not download the software it needs to run. Check the internet connection and try again.",
      ),
    ).toBe(
      "O Turno não conseguiu baixar o software de que precisa para funcionar. Confira a conexão com a internet e tente de novo.",
    );
  });
});
