import { useCallback, useEffect, useState } from "react";
import { EXACT, FROM_RUST, IN_SECTIONS, REMOVE_WITH_CPK_OUT } from "./pt-BR";

/*
 * Português do Brasil nas janelas do Turno que abrem antes do app: preparação, login, atualização e
 * encerramento.
 *
 * ESCOLHA: pt-BR fixo, sem olhar o idioma do sistema. O produto abre em pt-BR (`default_locale` do
 * pacote) e a pessoa só escolhe outro idioma dentro do app, depois de instalado; estas janelas vêm
 * antes disso. Um Mac em inglês continua vendo português, como o app. O inglês fica no código só
 * como a chave das frases (a mesma convenção do app) e quando um teste pede (`?lang=en`).
 *
 * COMO: o texto das telas é escrito em inglês, e uma parte dele vem do lado Rust (`src-tauri`) já
 * montado. Trocar na origem pediria envolver cada frase em uma função, inclusive as que o código
 * compara por igualdade; aqui a troca é feita na saída, sobre o texto que a janela mostra. Uma frase
 * nova sem tradução aparece em inglês, e `tests/i18n.test.ts` falha quando isso acontece com
 * as frases escritas no código desta pasta.
 */

export type DesktopLocale = "pt-BR" | "en";

/**
 * O idioma da janela: pt-BR, a menos que a própria janela tenha outra escolha guardada, ou que o
 * endereço peça `?lang=en`/`?lang=pt` (testes e depuração).
 *
 * A CHAVE É DESTA ORIGEM (#445, revisão do Atlas). A preparação abre em `tauri://localhost` e o app
 * em `http://127.0.0.1:<porta>`; `localStorage` é por origem, por isso a escolha feita dentro do app
 * nunca chega aqui — e numa instalação nova nem existe. A janela guarda a sua, sob a mesma chave da
 * app por hábito, mas quem a lê e a escreve é o seletor PT | EN do cabeçalho (`LocaleSwitch`).
 *
 * O padrão continua pt-BR (CEO, #121): o produto abre em português.
 */
export const LOCALE_KEY = "openbot.locale";

export function desktopLocale(
  search: string = typeof window === "undefined" ? "" : window.location.search,
): DesktopLocale {
  const asked = new URLSearchParams(search).get("lang");
  if (asked === "en") return "en";
  if (asked === "pt") return "pt-BR";
  if (typeof window !== "undefined") {
    try {
      const stored = window.localStorage.getItem(LOCALE_KEY);
      if (stored === "en") return "en";
      if (stored === "pt-BR") return "pt-BR";
    } catch {
      // A private window can refuse storage; the window's own default is Portuguese, as before.
    }
  }
  return "pt-BR";
}

/*
 * THE DOCUMENT'S LANGUAGE, SET BEFORE THE FIRST RENDER (#445). `formatBytes` and the number
 * formatters read it, and an effect runs after the first paint — so a window opening in English drew
 * its first frame with "2,5 GB". Doing it here costs nothing and removes the ordering problem.
 */
if (typeof document !== "undefined")
  document.documentElement.lang = desktopLocale() === "en" ? "en" : "pt-BR";

/** Guarda a escolha desta janela e a aplica: a tradução é instalada ou desligada em `main.tsx`. */
export function setDesktopLocale(locale: DesktopLocale): void {
  try {
    window.localStorage.setItem(LOCALE_KEY, locale);
  } catch {
    // Sem armazenamento a escolha vale só até a janela fechar, que é melhor do que não valer.
  }
  document.documentElement.lang = locale === "pt-BR" ? "pt-BR" : "en";
}

/** O evento em que a janela anuncia a troca; `main.tsx` desliga e religa o observador com ele. */
export const LOCALE_CHANGED = "turno:locale";

/**
 * A escolha desta janela, para o componente que a mostra: lê-a na montagem e segue as trocas do
 * seletor (`LocaleSwitch`).
 */
export function useDesktopLocale(): [
  DesktopLocale,
  (next: DesktopLocale) => void,
] {
  const [locale, setLocaleState] = useState<DesktopLocale>(() =>
    desktopLocale(),
  );
  useEffect(() => {
    const listen = (event: Event) => {
      const next = (event as CustomEvent<DesktopLocale>).detail;
      if (next === "en" || next === "pt-BR") setLocaleState(next);
    };
    window.addEventListener(LOCALE_CHANGED, listen);
    return () => window.removeEventListener(LOCALE_CHANGED, listen);
  }, []);
  const setLocale = useCallback((next: DesktopLocale) => {
    // Nothing is rebuilt: the window's observer restores the original text and installs again over
    // the same tree (`main.tsx`). This only writes the key and announces it, and the component
    // follows the event like everybody else.
    setDesktopLocale(next);
    window.dispatchEvent(new CustomEvent(LOCALE_CHANGED, { detail: next }));
    setLocaleState(next);
  }, []);
  return [locale, setLocale];
}

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

/** Tamanhos em português usam vírgula: "52,4 MB". */
const decimal = (size: string) => size.replace(".", ",");

const exact = new Map<string, string>([
  ...EXACT,
  ...REMOVE_WITH_CPK_OUT,
  ...FROM_RUST,
]);

type Rule = readonly [
  RegExp,
  (match: RegExpMatchArray, again: (text: string) => string) => string,
];

/** Frases com um pedaço que muda (número, nome do provedor): a frase inteira, com o pedaço no lugar. */
const RULES: readonly Rule[] = [
  [
    /^([\d.]+ [KMGT]?B) of ([\d.]+ [KMGT]?B)$/,
    (m) => `${decimal(m[1])} de ${decimal(m[2])}`,
  ],
  [
    /^([\d.]+ [KMGT]?B) downloaded, total size not known yet$/,
    (m) => `${decimal(m[1])} baixados, tamanho total ainda desconhecido`,
  ],
  [
    /^([\d.]+ [KMGT]?B) downloaded(?: · Finishing (the last part|the last (\d+) parts))?$/,
    (m) =>
      `${decimal(m[1])} baixados${m[2] ? ` · Terminando ${m[3] ? `as últimas ${m[3]} partes` : "a última parte"}` : ""}`,
  ],
  [
    /^(\d+) of (\d+) (part|parts) left$/,
    (m) =>
      m[1] === "1"
        ? `falta 1 de ${m[2]} ${m[3] === "part" ? "parte" : "partes"}`
        : `faltam ${m[1]} de ${m[2]} partes`,
  ],
  [/^Step (\d+) of (\d+)$/, (m) => `Passo ${m[1]} de ${m[2]}`],
  [
    /^About (\d+) minutes left(\.?)$/,
    (m) => `Faltam cerca de ${m[1]} minutos${m[2]}`,
  ],
  [/^about (\d+) min$/, (m) => `cerca de ${m[1]} min`],
  [/^stopped at (\d+)%$/, (m) => `parou em ${m[1]}%`],
  [
    /^Version (.+)\. Your agents and chats stay where they are\.$/,
    (m) => `Versão ${m[1]}. Seus agentes e conversas continuam onde estão.`,
  ],
  [
    /^The server is slow to respond\. Trying again in (\d+) s\.$/,
    (m) =>
      `O servidor está demorando para responder. Tentando de novo em ${m[1]} s.`,
  ],
  [
    /^Retrying every 30 s · last try (\d+) s ago$/,
    (m) => `Tentando sozinho a cada 30 s · última tentativa há ${m[1]} s`,
  ],
  [
    /^([\d.,]+) of ([\d.,]+) (GB|MB)$/,
    (m) => `${decimal(m[1])} de ${decimal(m[2])} ${m[3]}`,
  ],
  [/^Downloading… (\d+)%$/, (m) => `Baixando… ${m[1]}%`],
  [
    /^Waiting for (\d+) conversations? to finish$/,
    (m) =>
      m[1] === "1"
        ? `Esperando 1 conversa terminar`
        : `Esperando ${m[1]} conversas terminarem`,
  ],
  /*
   * O `build` chega do Rust como uma frase inteira: "Built 2026-11-22 09:00 UTC, from 4cd7279". Duas
   * palavras soltas não a compõem ("from" aparece em frases a sério), por isso a regra pega na linha
   * toda e muda só as duas partes que são palavras de interface (#445, r4).
   */
  [
    /^Built (.+), from (.+)$/,
    (m) => `Compilado em ${m[1].replace(/ UTC$/, " UTC")}, de ${m[2]}`,
  ],
  [/^Signed in to (.+)\.$/, (m) => `Conectado a ${m[1]}.`],
  [
    /^A saved (.+) sign-in will be checked when you start\.$/,
    (m) => `Um login salvo do ${m[1]} será verificado quando você iniciar.`,
  ],
  [
    /^Approve the request in your browser\. (.+) will finish this on its own\.$/,
    (m) => `Aprove o pedido no navegador. O ${m[1]} termina o resto sozinho.`,
  ],
  [/^Sign in with (.+)$/, (m) => `Entrar com ${m[1]}`],
  [
    /^Turno couldn't finish updating, so it runs the version it had\.(.*?) Your data is kept, and Turno tries again the next time it starts\.$/,
    (m, again) =>
      `O Turno não conseguiu terminar a atualização, então continua na versão que tinha.${m[1] ? ` ${again(collapse(m[1]))}` : ""} Seus dados foram mantidos, e o Turno tenta de novo na próxima vez que iniciar.`,
  ],
  /*
   * Docker Desktop's File sharing, with the installation folder in the middle (#583). The Rust
   * sentence carries the Mac's path; the window must name the same folder in Portuguese.
   */
  [
    /^Docker Desktop isn't sharing your (?:OpenBot|Turno) folder, so (?:OpenBot|Turno) can't start\. In Docker Desktop, open Settings › Resources › File sharing, add (.+), and apply the change\. Then try again\.$/,
    (m) =>
      `O Docker Desktop não está compartilhando a pasta do Turno, então o Turno não pode iniciar. No Docker Desktop, abra Configurações › Recursos › File sharing, adicione ${m[1]} e aplique a mudança. Depois tente de novo.`,
  ],
  [/^It stopped while (.+)\.$/, (m, again) => `Parou enquanto ${again(m[1])}.`],
  /*
   * O SEGREDO DE INSTALAÇÃO (#551). As frases nascem de `format!("Turno could not {what}.")`, então
   * a peça que varia tem tradução própria e o teste do Rust vê o lugar `{what}` — o que ele cobra é
   * esta regra, e as quatro peças estão no dicionário.
   */
  [
    /^Turno could not (.+)\.$/,
    (m, again) => `O Turno não conseguiu ${again(collapse(m[1]))}.`,
  ],
  /*
   * A PEÇA QUE FALTA (acquire.rs, `missing_compose`). A frase chega com a instrução da plataforma
   * já montada dentro dela, e a chave do dicionário guardava o lugar `{install}` — que ninguém
   * preenchia, então a mensagem nunca era encontrada e saía em inglês. O que varia é a instrução,
   * e ela tem tradução própria: aqui só se traduz a frase de fora e se pede a tradução do resto.
   */
  [
    /^(?:OpenBot|Turno) is missing a piece it needs to start its software\. Quit (?:OpenBot|Turno), open it again and try again\. If this comes back: (.+)$/,
    (m, again) =>
      `Falta ao Turno uma peça de que ele precisa para iniciar o software. Feche o Turno, abra de novo e tente outra vez. Se voltar a acontecer: ${again(m[1])}`,
  ],
  [
    /^Turno is recovering from low disk space\. Wait a few minutes, then (.+)\.$/,
    (m, again) =>
      `O Turno está se recuperando da falta de espaço em disco. Espere alguns minutos e então ${again(m[1]).toLowerCase()}.`,
  ],
  /*
   * The VM's own start errors (#491 M3). They carry a number, so an exact pair cannot translate
   * them; the templates keep the number in place and the rest in Portuguese.
   */
  [
    /^Turno needs ([\d.]+) GB free; this computer has ([\d.]+) GB\. Free up space, then try again\.$/,
    (m) =>
      `O Turno precisa de ${decimal(m[1])} GB livres; este computador tem ${decimal(m[2])} GB. Libere espaço e tente de novo.`,
  ],
  [
    /^Turno's virtual machine needs at least 2 GB free on this Mac, and only ([\d.]+) GB are free\. Free up space and try again\.$/,
    (m) =>
      `A máquina virtual do Turno precisa de pelo menos 2 GB livres neste Mac, e só há ${decimal(m[1])} GB livres. Libere espaço e tente de novo.`,
  ],
  [
    /^The server in Turno's virtual machine speaks API compatibility (\d+), and this app supports (\d+) to (\d+)\. Update the machine before starting\.$/,
    (m) =>
      `O servidor na máquina virtual do Turno fala a compatibilidade de API ${m[1]}, e este aplicativo suporta ${m[2]} a ${m[3]}. Atualize a máquina antes de iniciar.`,
  ],
];

/**
 * Os avisos de pouco CPU, memória ou disco montam a frase a partir de pedaços. Em vez de uma regra
 * por combinação, estas trocas valem só para um texto que fala de recursos do computador.
 */
const SHORTFALL_GATE =
  /out of (?:disk space|memory)|nearly out of|doesn't have enough|free (?:CPUs|memory|disk)|Raise the (?:CPU|memory|disk) limit|needs \d/;
const SHORTFALL_PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /Turno is nearly out of disk space\./g,
    "O Turno está quase sem espaço em disco.",
  ],
  [
    /(Docker Desktop|It) is out of disk space\./g,
    "$1 está sem espaço em disco.",
  ],
  [/(Docker Desktop|It) has (.+?)\. /g, "$1 tem $2. "],
  [/(?:Turno|It) needs ([^.]+)\./g, "O Turno precisa de $1."],
  [
    /Docker Desktop doesn't have enough (.+?)\./g,
    "O Docker Desktop não tem $1 suficientes.",
  ],
  [/(\d+(?:\.\d+)?) free CPUs/g, "$1 CPUs livres"],
  [/(\d+(?:\.\d+)?) GB of free memory/g, "$1 GB de memória livre"],
  [/(\d+(?:\.\d+)?) GB of free disk/g, "$1 GB de disco livre"],
  [/(\d+(?:\.\d+)?) GB free/g, "$1 GB livres"],
  [/(\d+(?:\.\d+)?) GB of memory/g, "$1 GB de memória"],
  [/Raise the (?:CPU|memory|disk) limit in/g, "Aumente o limite em"],
  [/Raise the limits in/g, "Aumente os limites em"],
  [/, or free space in Docker/g, " ou libere espaço no Docker"],
  [
    /Stop your Podman machine, run (podman machine set [^,]*), start it again/g,
    "Pare a máquina do Podman, execute $1 e inicie-a de novo",
  ],
  [
    /Stop your Podman machine, raise them with podman machine set, start it again/g,
    "Pare a máquina do Podman, aumente os recursos com podman machine set e inicie-a de novo",
  ],
  [/Raise them in Docker Desktop/g, "Aumente os recursos no Docker Desktop"],
  [/free up space on drive ([A-Z]:)/g, "libere espaço no disco $1"],
  [
    /free up space on the drive Turno is installed on/g,
    "libere espaço no disco em que o Turno está instalado",
  ],
  [/, and /g, " e "],
  [/, then Retry\./g, " e tente de novo."],
  [/, then Try again\./g, " e tente de novo."],
  [/\bCPUs, memory or disk space\b/g, "CPUs, memória ou espaço em disco"],
  [/\bmemory\b(?= and| e)/g, "memória"],
  [/\bdisk space\b/g, "espaço em disco"],
  [/ and (\d)/g, " e $1"],
];

/** A palavra do botão ou da frase solta, na hora de entrar no meio de outra. */
const LOWER_FRAGMENTS = new Map<string, string>([
  ["retry", "tente de novo"],
  ["try again", "tente de novo"],
]);

/**
 * O texto na tela, em português. Devolve o mesmo texto quando não conhece a frase, só trocando o
 * nome antigo do produto (`OpenBot`) pelo atual: nenhuma tela do Turno diz o outro.
 */
export function translate(text: string, section = false): string {
  const key = collapse(text);
  if (!key) return text;
  if (section && IN_SECTIONS[key]) {
    return `${text.slice(0, text.length - text.trimStart().length)}${IN_SECTIONS[key]}${text.slice(text.trimEnd().length)}`;
  }
  const lead = text.slice(0, text.length - text.trimStart().length);
  const trail = text.slice(text.trimEnd().length);
  const found = lookup(key);
  return found === key ? text : `${lead}${found}${trail}`;
}

function lookup(key: string): string {
  const direct = exact.get(key);
  if (direct !== undefined) return direct;
  /*
   * A CHAVE NÃO DEPENDE DA MARCA. As frases deste dicionário são escritas com o nome antigo, porque
   * é ele que o lado Rust emite; mas uma frase que chegue já com o nome atual ("Turno") não pode
   * deixar de ser encontrada só por isso. Aqui a busca tenta a forma antiga antes de desistir — sem
   * duplicar cada entrada com os dois nomes.
   */
  // Nos dois sentidos (#69): o dicionário passou a ser escrito com "Turno", mas um script ou uma
  // instalação antiga ainda emite "OpenBot".
  if (key.includes("Turno")) {
    const original = exact.get(key.replace(/Turno/g, "OpenBot"));
    if (original !== undefined) return original;
  }
  if (key.includes("OpenBot")) {
    const current = exact.get(key.replace(/OpenBot/g, "Turno"));
    if (current !== undefined) return current;
  }
  const fragment = LOWER_FRAGMENTS.get(key.toLowerCase());
  if (fragment !== undefined) return fragment;
  for (const [pattern, build] of RULES) {
    const match = key.match(pattern);
    if (match) return build(match, lookup);
  }
  if (SHORTFALL_GATE.test(key)) {
    const said = SHORTFALL_PHRASES.reduce(
      (current, [from, to]) => current.replace(from, to),
      key,
    );
    if (said !== key) return said;
  }
  // "Passo 2 de 4 · Esperando por você": cada parte na sua vez.
  const parts = key.split(" · ");
  if (parts.length > 1) {
    const each = parts.map((part) => lookup(part));
    if (each.some((part, at) => part !== parts[at])) return each.join(" · ");
  }
  // Uma frase composta de várias, como o lado Rust costuma mandar: cada frase na sua vez.
  const sentences = key.split(/(?<=[.!?])\s+(?=[A-Z])/);
  if (sentences.length > 1) {
    const each = sentences.map((sentence) => lookup(sentence));
    if (each.some((sentence, at) => sentence !== sentences[at]))
      return each.join(" ");
  }
  return key.includes("OpenBot") ? key.replace(/OpenBot/g, "Turno") : key;
}

const SPOKEN = [
  "title",
  "aria-label",
  "placeholder",
  "alt",
  "aria-description",
];
const SKIP = /^(SCRIPT|STYLE|CODE|PRE|TEXTAREA|NOSCRIPT)$/;

/**
 * O TEXTO ORIGINAL DE CADA NÓ, PARA PODER VOLTAR ATRÁS (#445, revisão do Atlas).
 *
 * Sem isto, trocar de idioma só tinha um caminho: desmontar e montar a árvore de novo para o React
 * escrever outra vez o texto de origem — e isso mata o estado de uma preparação a correr (a fase, o
 * erro, o `busy`), deixa "Iniciar o Turno" à vista a meio de uma instalação e permite um segundo
 * `install_postgres` em paralelo.
 *
 * Aqui cada nó de texto e cada atributo falado guarda o seu original antes de ser traduzido, e
 * desligar o observador devolve-os. Trocar de idioma passa a ser desligar e ligar de novo, sem tocar
 * no React e sem perder estado nenhum.
 */
/**
 * O QUE EU ESCREVI E DE ONDE VEM (#445, revisão do Atlas, r3).
 *
 * Guardar só o original não chega, e o erro foi grave: `ORIGINAL_TEXT` era gravado **uma vez**, por
 * isso quando o React mudava o nó — a percentagem de 12% para 47%, "Stopped" para "Running" — o
 * observador traduzia outra vez o PRIMEIRO texto e escrevia-o de volta. A tela congelava no primeiro
 * valor. Vale igual para atributos falados (`aria-valuetext`).
 *
 * Agora guarda-se o par: o texto de origem e o texto que EU escrevi.
 *
 *   - se o valor atual é o que eu escrevi, o nó está como o deixei e a origem é a guardada;
 *   - se é diferente, foi o React que o mudou, e ESSE passa a ser a origem.
 *
 * Ao desligar, só se restaura quando o valor atual ainda é o que eu escrevi: um nó que o React mudou
 * depois já não é meu para desfazer.
 */
type Kept = { source: string; written: string };
const KEPT_TEXT = new WeakMap<Text, Kept>();
const KEPT_ATTR = new WeakMap<Element, Map<string, Kept>>();

function translateNode(node: Node): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node as Text;
    const parent = text.parentElement;
    if (parent && SKIP.test(parent.tagName)) return;
    const now = text.nodeValue ?? "";
    const kept = KEPT_TEXT.get(text);
    // Igual ao que escrevi: a origem é a de antes. Diferente: o React mudou o nó, e o valor novo é a
    // origem nova.
    const source = kept && kept.written === now ? kept.source : now;
    const said = translate(source, Boolean(parent?.closest(".sections")));
    KEPT_TEXT.set(text, { source, written: said });
    if (said !== now) text.nodeValue = said;
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const element = node as Element;
  if (SKIP.test(element.tagName)) return;
  for (const name of SPOKEN) {
    const now = element.getAttribute(name);
    if (now === null) continue;
    let kept = KEPT_ATTR.get(element);
    if (!kept) {
      kept = new Map();
      KEPT_ATTR.set(element, kept);
    }
    const before = kept.get(name);
    const source = before && before.written === now ? before.source : now;
    const said = translate(source);
    kept.set(name, { source, written: said });
    if (said !== now) element.setAttribute(name, said);
  }
  for (const child of Array.from(element.childNodes)) translateNode(child);
}

/**
 * Traduz o que já está na tela e tudo o que o React escrever depois. O observador roda como
 * microtarefa, antes da próxima pintura, então o inglês não chega a aparecer.
 *
 * O que devolve **restaura o inglês ao desligar**, que é como o seletor PT | EN troca de idioma sem
 * remontar a árvore.
 */
export function installTranslation(root: Node = document.body): () => void {
  const texts = new Set<Text>();
  const attrs = new Map<Element, Set<string>>();
  const collect = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) texts.add(node as Text);
    else if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element;
      const names = attrs.get(element) ?? new Set<string>();
      for (const name of SPOKEN)
        if (element.hasAttribute(name)) names.add(name);
      attrs.set(element, names);
    }
  };
  const walk = (node: Node) => {
    collect(node);
    for (const child of Array.from(node.childNodes)) walk(child);
  };
  walk(root);
  translateNode(root);
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "characterData") {
        collect(record.target);
        translateNode(record.target);
      } else if (record.type === "attributes") {
        collect(record.target);
        translateNode(record.target);
      } else {
        for (const node of Array.from(record.addedNodes)) {
          walk(node);
          translateNode(node);
        }
      }
    }
  });
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: SPOKEN,
  });
  return () => {
    observer.disconnect();
    /*
     * Only what is still mine: a node the React changed after I wrote it belongs to the React now, and
     * restoring the first source there would undo a value nobody asked me to undo.
     */
    for (const text of texts) {
      const kept = KEPT_TEXT.get(text);
      if (kept && text.nodeValue === kept.written) text.nodeValue = kept.source;
    }
    for (const [element, names] of attrs)
      for (const name of names) {
        const kept = KEPT_ATTR.get(element)?.get(name);
        if (kept && element.getAttribute(name) === kept.written)
          element.setAttribute(name, kept.source);
      }
  };
}
