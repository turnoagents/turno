#!/usr/bin/env bun
/**
 * Capturas: one tool for the visual check the team kept rewriting (#412).
 *
 * From a short spec (YAML, JSON or TS) it opens each screen on the full grid — widths × light/dark ×
 * pt/en — takes the PNGs with fixed names (`tela-1440-claro-pt.png`), runs the automatic checks on
 * every capture and writes `relatorio.json` plus a few-line `resumo.md` that lists only the screens
 * with a problem. `--comparar <pasta-antes>` adds a pixel difference per screen that ignores the
 * parts that move by themselves (portraits, relative times).
 *
 *   capturas <spec> [--base <url>] [--saida <pasta>] [--comparar <pasta-antes>]
 *            [--so tela,tela] [--larguras 1440,390] [--temas claro,escuro] [--idiomas pt,en]
 *            [--paralelo 4] [--tolerancia 0] [--motor chromium|webkit] [--animacoes]
 *
 * The usage page is `e2e/README.md` ("Capturas"). Example spec: `e2e/tools/capturas.exemplo.yaml`.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
  webkit,
} from "playwright-core";

/* ------------------------------------------------------------------------------------------------
 * Types
 * ---------------------------------------------------------------------------------------------- */

type Localized = string | { pt: string; en: string };
type Theme = "claro" | "escuro";
type Lang = "pt" | "en";

type Step =
  | { clicar: Localized }
  | { passar: Localized }
  | { rolar: Localized }
  | { digitar: { em: Localized; texto: Localized } }
  | { tecla: string }
  | { esperar: string | number }
  | { ms: number }
  | { altura: number };

type MockValue = unknown | { status?: number; body?: unknown };

type Screen = {
  nome: string;
  rota: string;
  larguras?: number[];
  temas?: Theme[];
  idiomas?: Lang[];
  /** Viewport height per width, for a screen that needs a taller or shorter window. */
  alturas?: Record<string, number>;
  esperar?: string;
  passos?: Step[];
  mocks?: Record<string, MockValue>;
  /** Capture the whole scroll height instead of the viewport. */
  paginaInteira?: boolean;
};

type Spec = {
  base?: string;
  entrar?: { email?: string; senha?: string };
  grade?: { larguras?: number[]; temas?: Theme[]; idiomas?: Lang[] };
  mocks?: Record<string, MockValue>;
  /** `vazio` (default with mocks): an unmocked /api answers `{}`. `real`: it goes on to the server. */
  mocksResto?: "vazio" | "real";
  ignorar?: { texto?: string[]; seletores?: string[]; console?: string[] };
  /** Extra selectors whose boxes are left out of `--comparar` (besides the built-in portraits and times). */
  mascaras?: string[];
  limiarContraste?: number;
  telas: Screen[];
};

type Issue = {
  tipo:
    | "texto-cortado"
    | "fora-da-tela"
    | "rolagem-horizontal"
    | "contraste"
    | "sem-traducao"
    | "idioma-trocado"
    | "chave-crua"
    | "console"
    | "csp"
    | "rede"
    | "imagem-quebrada"
    | "quebra-de-linha";
  seletor?: string;
  texto?: string;
  detalhe: string;
};

type Box = { x: number; y: number; w: number; h: number };

type Capture = {
  tela: string;
  largura: number;
  altura: number;
  tema: Theme;
  idioma: Lang;
  arquivo: string;
  ms: number;
  problemas: Issue[];
  reticencias: number;
  mascaras: Box[];
  erro?: string;
};

type Cell = { screen: Screen; width: number; theme: Theme; lang: Lang };

/* ------------------------------------------------------------------------------------------------
 * Arguments
 * ---------------------------------------------------------------------------------------------- */

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
function option(name: string): string | undefined {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
}
const list = (value: string | undefined) =>
  value
    ?.split(",")
    .map((part) => part.trim())
    .filter(Boolean);

const specPath = args.find(
  (arg, index) => !arg.startsWith("--") && !args[index - 1]?.startsWith("--"),
);
if (!specPath || flag("ajuda") || flag("help")) {
  console.log(
    "uso: capturas <spec.yaml|json|ts> [--base <url>] [--saida <pasta>] [--comparar <pasta-antes>]\n" +
      "              [--so tela,tela] [--larguras 1440,390] [--temas claro,escuro] [--idiomas pt,en]\n" +
      "              [--paralelo 4] [--tolerancia 0] [--motor chromium|webkit] [--animacoes]\n" +
      "Veja e2e/README.md, seção Capturas.",
  );
  process.exit(specPath ? 0 : 2);
}

/* ------------------------------------------------------------------------------------------------
 * Spec
 * ---------------------------------------------------------------------------------------------- */

async function loadSpec(path: string): Promise<Spec> {
  const absolute = resolve(path);
  let spec: unknown;
  if (/\.(ya?ml)$/i.test(absolute))
    spec = Bun.YAML.parse(readFileSync(absolute, "utf8"));
  else if (/\.json$/i.test(absolute))
    spec = JSON.parse(readFileSync(absolute, "utf8"));
  else spec = (await import(absolute)).default;
  const checked = spec as Spec;
  if (!checked || !Array.isArray(checked.telas) || checked.telas.length === 0)
    throw new Error(
      `${path}: a spec precisa de "telas" com pelo menos uma tela (nome e rota).`,
    );
  for (const screen of checked.telas)
    if (!screen.nome || !screen.rota)
      throw new Error(`${path}: toda tela precisa de "nome" e "rota".`);
  return checked;
}

const spec = await loadSpec(specPath);
const base = (option("base") ?? spec.base ?? "").replace(/\/+$/, "");
if (!base)
  throw new Error(
    "Falta a URL do app: use --base <url> ou o campo base da spec.",
  );

const outDir = resolve(
  option("saida") ?? join(process.cwd(), "capturas-saida"),
);
mkdirSync(outDir, { recursive: true });

const grid = {
  larguras: list(option("larguras"))?.map(Number) ??
    spec.grade?.larguras ?? [1440, 390],
  temas: (list(option("temas")) as Theme[] | undefined) ??
    spec.grade?.temas ?? ["claro", "escuro"],
  idiomas: (list(option("idiomas")) as Lang[] | undefined) ??
    spec.grade?.idiomas ?? ["pt", "en"],
};
const only = list(option("so"));
const concurrency = Math.max(1, Number(option("paralelo") ?? 4));
const tolerance = Number(option("tolerancia") ?? 0);
const keepAnimations = flag("animacoes");

/* ------------------------------------------------------------------------------------------------
 * Translation catalogue: the English keys the pt-BR file already translates. A pt screen that still
 * shows one of them as text is missing a `t()`.
 * ---------------------------------------------------------------------------------------------- */

function findRepoRoot(from: string): string {
  let at = from;
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(at, "app", "src", "i18n", "locales", "pt-BR.json")))
      return at;
    at = dirname(at);
  }
  return resolve(from, "..", "..");
}
const repoRoot = findRepoRoot(import.meta.dir);
function untranslatedKeys(): string[] {
  const file = join(repoRoot, "app", "src", "i18n", "locales", "pt-BR.json");
  if (!existsSync(file)) return [];
  const catalogue = JSON.parse(readFileSync(file, "utf8")) as Record<
    string,
    string
  >;
  return Object.entries(catalogue)
    .filter(
      ([key, value]) =>
        typeof value === "string" && key !== value && key.length >= 4,
    )
    .map(([key]) => key);
}
const englishKeys = untranslatedKeys();

/* ------------------------------------------------------------------------------------------------
 * Names, selectors, steps, mocks
 * ---------------------------------------------------------------------------------------------- */

const themeTag = (theme: Theme) => theme;
const fileName = (cell: Cell) =>
  `${cell.screen.nome}-${cell.width}-${themeTag(cell.theme)}-${cell.lang}.png`;
const say = (value: Localized, lang: Lang) =>
  typeof value === "string" ? value : value[lang];

/** `texto=…`, `rotulo=…`, `papel=button|Nome`, `css=…`; a bare value is CSS when it looks like CSS, else text. */
function locate(page: Page, raw: string) {
  const at = raw.indexOf("=");
  const kind = at > 0 ? raw.slice(0, at) : "";
  const value = at > 0 ? raw.slice(at + 1) : raw;
  if (kind === "texto") return page.getByText(value, { exact: true }).first();
  if (kind === "rotulo") return page.getByLabel(value).first();
  if (kind === "css") return page.locator(value).first();
  if (kind === "papel") {
    const [role, name] = value.split("|");
    return page
      .getByRole(role as Parameters<Page["getByRole"]>[0], name ? { name } : {})
      .first();
  }
  if (/^[.#[]/.test(raw) || raw.includes("[data-"))
    return page.locator(raw).first();
  return page.getByText(raw, { exact: true }).first();
}

async function runStep(page: Page, step: Step, lang: Lang) {
  if ("clicar" in step)
    await locate(page, say(step.clicar, lang)).click({ timeout: 8000 });
  else if ("passar" in step)
    await locate(page, say(step.passar, lang)).hover({ timeout: 8000 });
  else if ("rolar" in step)
    await locate(page, say(step.rolar, lang)).scrollIntoViewIfNeeded({
      timeout: 8000,
    });
  else if ("digitar" in step)
    await locate(page, say(step.digitar.em, lang)).fill(
      say(step.digitar.texto, lang),
      { timeout: 8000 },
    );
  else if ("tecla" in step) await page.keyboard.press(step.tecla);
  else if ("esperar" in step) {
    if (typeof step.esperar === "number")
      await page.waitForTimeout(step.esperar);
    else await locate(page, step.esperar).waitFor({ timeout: 15000 });
  } else if ("ms" in step) await page.waitForTimeout(step.ms);
  else if ("altura" in step) {
    const size = page.viewportSize();
    if (size)
      await page.setViewportSize({ width: size.width, height: step.altura });
  }
  await page.waitForTimeout(250);
}

function mockEntries(mocks: Record<string, MockValue> | undefined) {
  return Object.entries(mocks ?? {}).map(([key, value]) => {
    const match = /^(GET|POST|PUT|PATCH|DELETE)\s+(.+)$/.exec(key);
    return {
      method: match?.[1],
      path: match ? (match[2] as string) : key,
      value,
    };
  });
}

async function installMocks(page: Page, screen: Screen) {
  const entries = [...mockEntries(spec.mocks), ...mockEntries(screen.mocks)];
  if (entries.length === 0) return;
  const rest = spec.mocksResto ?? "vazio";
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    // The screen's own mocks win over the spec's: they come last, so search from the end.
    const hit = [...entries].reverse().find((entry) => {
      if (entry.method && entry.method !== request.method()) return false;
      return entry.path.endsWith("*")
        ? path.startsWith(entry.path.slice(0, -1))
        : path === entry.path || path.endsWith(entry.path);
    });
    if (!hit) {
      if (rest === "real") return route.continue();
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: "{}",
      });
    }
    const value = hit.value as { status?: number; body?: unknown } | undefined;
    const wrapped =
      value &&
      typeof value === "object" &&
      ("status" in value || "body" in value) &&
      Object.keys(value).every((k) => k === "status" || k === "body");
    const status = wrapped ? (value?.status ?? 200) : 200;
    const body = wrapped ? value?.body : value;
    return route.fulfill({
      status,
      contentType: "application/json",
      body: status === 204 ? "" : JSON.stringify(body ?? {}),
    });
  });
}

/* ------------------------------------------------------------------------------------------------
 * Browser and login
 * ---------------------------------------------------------------------------------------------- */

async function launchBrowser(): Promise<Browser> {
  const engine = option("motor") ?? "chromium";
  const cache = join(homedir(), "Library", "Caches", "ms-playwright");
  if (engine === "webkit") {
    const dir = existsSync(cache)
      ? readdirSync(cache)
          .filter((n) => n.startsWith("webkit-"))
          .sort()
          .at(-1)
      : undefined;
    return webkit.launch({
      headless: true,
      ...(dir ? { executablePath: join(cache, dir, "pw_run.sh") } : {}),
    });
  }
  try {
    return await chromium.launch({ headless: true });
  } catch (error) {
    const dirs = existsSync(cache)
      ? readdirSync(cache)
          .filter((n) => n.startsWith("chromium_headless_shell-"))
          .sort()
      : [];
    const newest = dirs.at(-1);
    if (!newest) throw error;
    const executablePath = join(
      cache,
      newest,
      "chrome-headless-shell-mac-arm64",
      "chrome-headless-shell",
    );
    return chromium.launch({ headless: true, executablePath });
  }
}

type Cookie = { name: string; value: string; url: string };
async function signIn(): Promise<Cookie[]> {
  const email = spec.entrar?.email ?? process.env.CAPTURAS_EMAIL;
  const password = spec.entrar?.senha ?? process.env.CAPTURAS_SENHA;
  if (!email || !password) return [];
  const response = await fetch(`${base}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { origin: base, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok)
    throw new Error(
      `Login de teste falhou (${response.status}). Confira entrar.email/senha ou CAPTURAS_EMAIL/CAPTURAS_SENHA.`,
    );
  return (response.headers.getSetCookie?.() ?? []).map((line) => {
    const [pair = ""] = line.split(";");
    const cut = pair.indexOf("=");
    return {
      name: pair.slice(0, cut).trim(),
      value: pair.slice(cut + 1).trim(),
      url: base,
    };
  });
}

/* ------------------------------------------------------------------------------------------------
 * The checks that run in the page. Self-contained: Playwright serialises the function.
 * ---------------------------------------------------------------------------------------------- */

type CheckInput = {
  lang: Lang;
  theme: Theme;
  fullPage: boolean;
  contrast: number;
  keys: string[];
  ignoreText: string[];
  ignoreSelectors: string[];
  maskSelectors: string[];
};
type CheckOutput = { issues: Issue[]; ellipsis: number; masks: Box[] };

function pageChecks(input: CheckInput): CheckOutput {
  const issues: Issue[] = [];
  const seen = new Set<string>();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const area = input.fullPage
    ? { top: 0, bottom: document.documentElement.scrollHeight }
    : { top: 0, bottom: vh };

  const pathOf = (element: Element): string => {
    const parts: string[] = [];
    let node: Element | null = element;
    while (node && node !== document.body && parts.length < 4) {
      const testId = node.getAttribute("data-testid");
      const slot = node.getAttribute("data-slot");
      parts.unshift(
        testId
          ? `[data-testid=${testId}]`
          : slot
            ? `${node.tagName.toLowerCase()}[data-slot=${slot}]`
            : node.tagName.toLowerCase() +
              (typeof node.className === "string" && node.className.trim()
                ? `.${node.className.trim().split(/\s+/)[0]}`
                : ""),
      );
      if (testId) break;
      node = node.parentElement;
    }
    return parts.join(" > ");
  };
  const clip = (value: string | null | undefined, max = 70) =>
    (value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const add = (
    tipo: Issue["tipo"],
    element: Element | null,
    detalhe: string,
    texto?: string,
  ) => {
    const seletor = element ? pathOf(element) : undefined;
    const key = `${tipo}|${seletor}|${detalhe}`;
    if (seen.has(key)) return;
    seen.add(key);
    issues.push({
      tipo,
      ...(seletor ? { seletor } : {}),
      ...(texto ? { texto: clip(texto) } : {}),
      detalhe,
    });
  };
  const ignoredBySelector = (element: Element) =>
    input.ignoreSelectors.some(
      (selector) => element.closest(selector) !== null,
    ) || element.closest("[data-capturas-ignorar]") !== null;
  const ignoredByText = (text: string) =>
    input.ignoreText.some((part) => text.includes(part));

  const visible = (element: Element) => {
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    return (
      rect.bottom > area.top &&
      rect.top < area.bottom &&
      rect.right > 0 &&
      rect.left < vw
    );
  };
  const effectiveOpacity = (element: Element) => {
    let value = 1;
    let node: Element | null = element;
    while (node) {
      value *= Number.parseFloat(getComputedStyle(node).opacity || "1");
      node = node.parentElement;
    }
    return value;
  };

  /* ---- colours: the canvas turns any CSS colour (oklch, color-mix…) into sRGB ---- */
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  type Rgba = [number, number, number, number];
  const parse = (css: string): Rgba => {
    if (!context) return [0, 0, 0, 1];
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = "#000";
    context.fillStyle = css;
    context.fillRect(0, 0, 1, 1);
    const data = context.getImageData(0, 0, 1, 1).data;
    const alpha = (data[3] ?? 255) / 255;
    // getImageData is premultiplied on some engines: undo it so the channels are the colour itself.
    const un = (v: number) =>
      alpha > 0 ? Math.min(255, Math.round(v / alpha)) : 0;
    return [un(data[0] ?? 0), un(data[1] ?? 0), un(data[2] ?? 0), alpha];
  };
  const over = (
    top: Rgba,
    under: [number, number, number],
  ): [number, number, number] => [
    top[0] * top[3] + under[0] * (1 - top[3]),
    top[1] * top[3] + under[1] * (1 - top[3]),
    top[2] * top[3] + under[2] * (1 - top[3]),
  ];
  const luminance = ([r, g, b]: [number, number, number]) => {
    const lin = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const backdrop = (
    element: Element,
  ): { rgb: [number, number, number]; known: boolean } => {
    const layers: Rgba[] = [];
    let known = true;
    let node: Element | null = element;
    let solid = false;
    while (node && !solid) {
      const style = getComputedStyle(node);
      if (style.backgroundImage && style.backgroundImage !== "none")
        known = false;
      const color = parse(style.backgroundColor);
      if (color[3] > 0) {
        layers.push(color);
        if (color[3] >= 0.999) solid = true;
      }
      node = node.parentElement;
    }
    let rgb: [number, number, number] = solid
      ? [0, 0, 0]
      : input.theme === "escuro"
        ? [0, 0, 0]
        : [255, 255, 255];
    for (const layer of layers.reverse()) rgb = over(layer, rgb);
    return { rgb, known };
  };

  /* ---- walk the text ---- */
  const englishWords =
    /\b(the|and|with|your|you|to|of|for|is|are|this|that|please|from|have|will|can|not|was|been|into|about|already|after|before)\b/gi;
  const portugueseWords =
    /\b(de|da|do|das|dos|para|com|uma|não|você|que|em|seu|sua|os|as|um|por|mais|já|ainda|ou|ao|na|no)\b/gi;
  const rawKey = /^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+){1,}$/;
  const keySet = new Set(input.keys);
  let ellipsis = 0;

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const textElements = new Set<Element>();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    const parent = node.parentElement;
    if (!text || !parent) continue;
    if (/^(script|style|noscript|textarea)$/i.test(parent.tagName)) continue;
    if (!visible(parent) || ignoredBySelector(parent) || ignoredByText(text))
      continue;
    textElements.add(parent);

    // Raw keys, broken values.
    if (
      rawKey.test(text) &&
      !/\.(com|org|net|io|br|app|dev|ai|md|json|ts|tsx|js|png|svg|pdf|txt)$/i.test(
        text,
      )
    )
      add("chave-crua", parent, "texto com cara de chave de tradução", text);
    else if (
      /\{\{.*\}\}|^undefined$|^null$|^NaN$|\[object Object\]|%s\b/.test(text)
    )
      add("chave-crua", parent, "valor sem preencher", text);

    // Language.
    if (input.lang === "pt") {
      if (keySet.has(text))
        add(
          "sem-traducao",
          parent,
          "a tela está em português e este texto é uma chave inglesa que o catálogo já traduz",
          text,
        );
      else {
        const words = text.split(" ").length;
        const en = (text.match(englishWords) ?? []).length;
        const pt = (text.match(portugueseWords) ?? []).length;
        if (words >= 3 && en >= 2 && pt === 0 && !/[ãõçáéíóúâêô]/i.test(text))
          add(
            "sem-traducao",
            parent,
            "provável frase em inglês numa tela em português",
            text,
          );
      }
    } else {
      const pt = (text.match(portugueseWords) ?? []).length;
      const en = (text.match(englishWords) ?? []).length;
      if (
        text.split(" ").length >= 2 &&
        ((pt >= 2 && en === 0) || (/[ãõç]/i.test(text) && en === 0 && pt >= 1))
      )
        add(
          "idioma-trocado",
          parent,
          "provável frase em português numa tela em inglês",
          text,
        );
    }
  }

  /* ---- text clipped, and ellipsis that was meant ---- */
  for (const element of document.querySelectorAll<HTMLElement>("body *")) {
    if (!visible(element) || ignoredBySelector(element)) continue;
    const style = getComputedStyle(element);
    const hasText = Array.from(element.childNodes).some(
      (n) => n.nodeType === 3 && (n.textContent ?? "").trim(),
    );
    if (!hasText) continue;
    const clamp =
      style.webkitLineClamp !== undefined &&
      style.webkitLineClamp !== "none" &&
      style.webkitLineClamp !== "";
    const clipsX = ["hidden", "clip"].includes(style.overflowX);
    const clipsY = ["hidden", "clip"].includes(style.overflowY);
    // sr-only text is clipped on purpose (a 1px box).
    if (element.clientWidth <= 1 && element.clientHeight <= 1) continue;
    if (clipsX && element.scrollWidth > element.clientWidth + 1) {
      if (style.textOverflow === "ellipsis") ellipsis += 1;
      else
        add(
          "texto-cortado",
          element,
          `scrollWidth ${element.scrollWidth} > clientWidth ${element.clientWidth}, sem reticências`,
          element.textContent ?? "",
        );
    }
    if (clipsY && element.scrollHeight > element.clientHeight + 1) {
      if (clamp) ellipsis += 1;
      else
        add(
          "texto-cortado",
          element,
          `scrollHeight ${element.scrollHeight} > clientHeight ${element.clientHeight}`,
          element.textContent ?? "",
        );
    }
  }

  /* ---- off screen ---- */
  const root = document.documentElement;
  if (root.scrollWidth > vw + 1)
    add(
      "rolagem-horizontal",
      null,
      `a página mede ${root.scrollWidth}px em ${vw}px`,
    );
  const inScroller = (element: Element) => {
    let node = element.parentElement;
    while (node && node !== document.body) {
      const style = getComputedStyle(node);
      if (
        ["auto", "scroll", "hidden", "clip"].includes(style.overflowX) &&
        node.scrollWidth > node.clientWidth
      )
        return true;
      if (style.position === "fixed") return true;
      node = node.parentElement;
    }
    return false;
  };
  let offscreen = 0;
  for (const element of document.querySelectorAll<HTMLElement>("body *")) {
    if (offscreen >= 8) break;
    const rect = element.getBoundingClientRect();
    if (
      rect.width === 0 ||
      rect.height === 0 ||
      !visible(element) ||
      ignoredBySelector(element)
    )
      continue;
    if (getComputedStyle(element).position === "fixed") continue;
    if ((rect.right > vw + 1 || rect.left < -1) && !inScroller(element)) {
      const own =
        Array.from(element.childNodes).some(
          (n) => n.nodeType === 3 && (n.textContent ?? "").trim(),
        ) || /^(button|a|img|input|svg)$/i.test(element.tagName);
      if (!own) continue;
      offscreen += 1;
      add(
        "fora-da-tela",
        element,
        `caixa de ${Math.round(rect.left)} a ${Math.round(rect.right)}px, a tela tem ${vw}px`,
        element.textContent ?? "",
      );
    }
  }

  /* ---- a flex row that wraps: the item that fell to the next line ---- */
  for (const element of document.querySelectorAll<HTMLElement>("body *")) {
    const style = getComputedStyle(element);
    if (
      style.display !== "flex" ||
      style.flexWrap === "nowrap" ||
      style.flexDirection.startsWith("column")
    )
      continue;
    if (!visible(element) || ignoredBySelector(element)) continue;
    const children = Array.from(element.children).filter((child) => {
      const box = child.getBoundingClientRect();
      return (
        box.width > 0 &&
        box.height > 0 &&
        getComputedStyle(child).position !== "absolute"
      );
    });
    if (children.length < 2) continue;
    // Same line = the boxes overlap vertically (a centred avatar and a two-line name still do). A box that
    // starts below where the line's tallest box ends has dropped to the next line.
    const boxes = children
      .map((child) => child.getBoundingClientRect())
      .sort((x, y) => x.top - y.top);
    let lineBottom = (boxes[0] as DOMRect).bottom;
    let lines = 1;
    for (const box of boxes.slice(1)) {
      if (box.top >= lineBottom - 2) {
        lines += 1;
        lineBottom = box.bottom;
      } else lineBottom = Math.max(lineBottom, box.bottom);
    }
    if (lines > 1)
      add(
        "quebra-de-linha",
        element,
        `os ${children.length} itens da linha ficaram em ${lines} linhas (flex-wrap)`,
        element.textContent ?? "",
      );
  }

  /* ---- contrast ---- */
  for (const element of textElements) {
    const style = getComputedStyle(element);
    const opacity = effectiveOpacity(element);
    if (opacity === 0) continue;
    const fg = parse(style.color);
    const back = backdrop(element);
    const blended = over([fg[0], fg[1], fg[2], fg[3] * opacity], back.rgb);
    const l1 = luminance(blended);
    const l2 = luminance(back.rgb);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const size = Number.parseFloat(style.fontSize);
    const bold = Number.parseInt(style.fontWeight, 10) >= 700;
    const need = size >= 24 || (size >= 18.66 && bold) ? 3 : input.contrast;
    if (ratio < need - 0.01) {
      const disabled =
        element.closest(
          '[aria-disabled="true"], [data-disabled], :disabled',
        ) !== null;
      add(
        "contraste",
        element,
        `${ratio.toFixed(2)}:1 (mínimo ${need}:1)${opacity < 0.999 ? `, opacidade efetiva ${opacity.toFixed(2)}` : ""}${disabled ? ", controle desativado" : ""}${back.known ? "" : ", fundo com imagem ou gradiente (estimado)"}`,
        element.textContent ?? "",
      );
    }
  }

  /* ---- images ---- */
  for (const image of Array.from(document.images)) {
    if (!image.currentSrc && !image.getAttribute("src")) continue;
    if (!visible(image) || ignoredBySelector(image)) continue;
    if (image.complete && image.naturalWidth === 0)
      add(
        "imagem-quebrada",
        image,
        `não carregou: ${clip(image.currentSrc || image.src, 90)}`,
      );
  }

  /* ---- boxes that move by themselves, for --comparar ---- */
  const masks: Box[] = [];
  const maskSelector = [
    '[data-slot="avatar"]',
    "[data-avatar]",
    'img[src*="/avatar"]',
    "time",
    "[data-relative-time]",
    ...input.maskSelectors,
  ].join(",");
  const relative =
    /^(agora|now|\d+\s?(s|seg|min|m|h|d|dia|dias|sem|w|mo|mes|meses|y|a)|há \d+.*|\d+.*ago)$/i;
  const maskElements = new Set<Element>(
    document.querySelectorAll(maskSelector),
  );
  for (const element of document.querySelectorAll("body *")) {
    if (
      element.children.length === 0 &&
      relative.test((element.textContent ?? "").trim())
    )
      maskElements.add(element);
  }
  for (const element of maskElements) {
    const rect = element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0)
      masks.push({
        x: Math.max(0, Math.floor(rect.left - 2)),
        y: Math.max(0, Math.floor(rect.top - 2)),
        w: Math.ceil(rect.width + 4),
        h: Math.ceil(rect.height + 4),
      });
  }
  return { issues, ellipsis, masks };
}

/* ------------------------------------------------------------------------------------------------
 * One capture
 * ---------------------------------------------------------------------------------------------- */

const NOISE = [
  /favicon/i,
  /ERR_ABORTED/i,
  /Download the React DevTools/i,
  /\[vite\]/i,
  /WebSocket connection to .*(failed|closed)/i,
];

async function captureCell(
  browser: Browser,
  cell: Cell,
  cookies: Cookie[],
): Promise<Capture> {
  const started = Date.now();
  const { screen, width, theme, lang } = cell;
  const height = screen.alturas?.[String(width)] ?? (width <= 500 ? 844 : 900);
  const file = fileName(cell);
  const result: Capture = {
    tela: screen.nome,
    largura: width,
    altura: height,
    tema: theme,
    idioma: lang,
    arquivo: file,
    ms: 0,
    problemas: [],
    reticencias: 0,
    mascaras: [],
  };
  const context: BrowserContext = await browser.newContext({
    viewport: { width, height },
    colorScheme: theme === "escuro" ? "dark" : "light",
    locale: lang === "pt" ? "pt-BR" : "en-US",
    deviceScaleFactor: 1,
  });
  try {
    if (cookies.length) await context.addCookies(cookies);
    await context.addInitScript(
      ({ language, dark }) => {
        localStorage.setItem("openbot.locale", language);
        localStorage.setItem("openbot.theme", dark ? "dark" : "light");
        (window as unknown as { __csp: string[] }).__csp = [];
        document.addEventListener("securitypolicyviolation", (event) => {
          (window as unknown as { __csp: string[] }).__csp.push(
            `${event.violatedDirective} ${event.blockedURI}`.slice(0, 160),
          );
        });
      },
      { language: lang === "pt" ? "pt-BR" : "en", dark: theme === "escuro" },
    );
    const page = await context.newPage();
    const problems: Issue[] = [];
    const ignoreConsole = [
      ...NOISE,
      ...(spec.ignorar?.console ?? []).map(
        (part) => new RegExp(part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"),
      ),
    ];
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const text = message.text();
      if (ignoreConsole.some((pattern) => pattern.test(text))) return;
      problems.push({
        tipo: /content security policy/i.test(text) ? "csp" : "console",
        detalhe: text.replace(/\s+/g, " ").slice(0, 200),
      });
    });
    page.on("pageerror", (error) =>
      problems.push({
        tipo: "console",
        detalhe: `erro de página: ${String(error.message).slice(0, 200)}`,
      }),
    );
    page.on("response", (response) => {
      const url = response.url();
      if (
        response.status() >= 400 &&
        url.startsWith(base) &&
        !/favicon/.test(url)
      )
        problems.push({
          tipo: "rede",
          detalhe: `${response.status()} ${response.request().method()} ${url.replace(base, "").slice(0, 120)}`,
        });
    });
    page.on("requestfailed", (request) => {
      const reason = request.failure()?.errorText ?? "";
      if (!/ERR_ABORTED|cancelled/i.test(reason))
        problems.push({
          tipo: "rede",
          detalhe: `falhou ${request.method()} ${request.url().replace(base, "").slice(0, 120)} ${reason}`,
        });
    });
    await installMocks(page, screen);

    const route = screen.rota
      .replaceAll("{tema}", theme === "escuro" ? "dark" : "light")
      .replaceAll("{theme}", theme === "escuro" ? "dark" : "light")
      .replaceAll("{lang}", lang)
      .replaceAll("{idioma}", lang);
    await page.goto(
      /^[a-z][a-z0-9+.-]*:/i.test(route)
        ? route
        : `${base}${route.startsWith("/") ? "" : "/"}${route}`,
      { waitUntil: "domcontentloaded", timeout: 45000 },
    );
    if (!keepAnimations)
      await page.addStyleTag({
        content:
          "*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition-duration:0s!important;transition-delay:0s!important;caret-color:transparent!important}",
      });
    if (screen.esperar)
      await locate(page, screen.esperar).waitFor({ timeout: 20000 });
    await page
      .waitForLoadState("networkidle", { timeout: 6000 })
      .catch(() => undefined);
    await page.evaluate(() => document.fonts?.ready).catch(() => undefined);
    await page.waitForTimeout(400);
    for (const step of screen.passos ?? []) await runStep(page, step, lang);
    await page.waitForTimeout(300);

    const checked = await page.evaluate(pageChecks, {
      lang,
      theme,
      fullPage: screen.paginaInteira === true,
      contrast: spec.limiarContraste ?? 4.5,
      keys: lang === "pt" ? englishKeys : [],
      ignoreText: spec.ignorar?.texto ?? [],
      ignoreSelectors: spec.ignorar?.seletores ?? [],
      maskSelectors: spec.mascaras ?? [],
    });
    const csp = await page.evaluate(
      () => (window as unknown as { __csp?: string[] }).__csp ?? [],
    );
    for (const violation of csp)
      problems.push({ tipo: "csp", detalhe: violation });
    result.problemas = [...checked.issues, ...dedupe(problems)];
    result.reticencias = checked.ellipsis;
    result.mascaras = checked.masks;
    const final = page.viewportSize();
    if (final) result.altura = final.height;
    await page.screenshot({
      path: join(outDir, file),
      fullPage: screen.paginaInteira === true,
    });
  } catch (error) {
    result.erro = String((error as Error).message ?? error).slice(0, 300);
    result.problemas.push({
      tipo: "console",
      detalhe: `a captura falhou: ${result.erro}`,
    });
  } finally {
    await context.close();
    result.ms = Date.now() - started;
  }
  return result;
}

function dedupe(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = `${issue.tipo}|${issue.detalhe}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/* ------------------------------------------------------------------------------------------------
 * PNG: decode (what Chromium writes) and encode (for the difference image)
 * ---------------------------------------------------------------------------------------------- */

type Image = { width: number; height: number; data: Uint8Array };

function decodePng(path: string): Image {
  const bytes = readFileSync(path);
  let offset = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = 0;
  const chunks: Uint8Array[] = [];
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8] ?? 0;
      colorType = body[9] ?? 0;
    } else if (type === "IDAT") chunks.push(body);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (depth !== 8 || !channels)
    throw new Error(
      `${basename(path)}: PNG não suportado (profundidade ${depth}, tipo ${colorType})`,
    );
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  const out = new Uint8Array(width * height * 4);
  let previous = new Uint8Array(stride);
  let source = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[source++] ?? 0;
    const line = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const value = raw[source++] ?? 0;
      const left = x >= channels ? (line[x - channels] ?? 0) : 0;
      const up = previous[x] ?? 0;
      const upLeft = x >= channels ? (previous[x - channels] ?? 0) : 0;
      let result: number;
      if (filter === 0) result = value;
      else if (filter === 1) result = value + left;
      else if (filter === 2) result = value + up;
      else if (filter === 3) result = value + Math.floor((left + up) / 2);
      else {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        result = value + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
      }
      line[x] = result & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const target = (y * width + x) * 4;
      const at = x * channels;
      out[target] = line[at] ?? 0;
      out[target + 1] = line[at + 1] ?? 0;
      out[target + 2] = line[at + 2] ?? 0;
      out[target + 3] = channels === 4 ? (line[at + 3] ?? 0) : 255;
    }
    previous = line;
  }
  return { width, height, data: out };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buffer: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of buffer)
    c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function encodePng(image: Image): Uint8Array {
  const chunk = (type: string, body: Uint8Array) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, "ascii");
    out.set(body, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(image.width, 0);
  header.writeUInt32BE(image.height, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = image.width * 4;
  const raw = Buffer.alloc((stride + 1) * image.height);
  for (let y = 0; y < image.height; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(
      image.data.subarray(y * stride, (y + 1) * stride),
      y * (stride + 1) + 1,
    );
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array()),
  ]);
}

/* ------------------------------------------------------------------------------------------------
 * --comparar
 * ---------------------------------------------------------------------------------------------- */

type Difference = {
  arquivo: string;
  tela: string;
  resultado: "igual" | "diferente" | "tamanho" | "sem-antes";
  pixels?: number;
  percentual?: number;
  maiorCanal?: number;
  caixa?: Box;
  diff?: string;
  detalhe?: string;
};

function compareFolders(before: string, captures: Capture[]): Difference[] {
  const beforeReport = existsSync(join(before, "relatorio.json"))
    ? (JSON.parse(readFileSync(join(before, "relatorio.json"), "utf8")) as {
        capturas?: Capture[];
      })
    : undefined;
  const beforeMasks = new Map(
    (beforeReport?.capturas ?? []).map((capture) => [
      capture.arquivo,
      capture.mascaras ?? [],
    ]),
  );
  const diffDir = join(outDir, "diff");
  const rows: Difference[] = [];
  for (const capture of captures) {
    const row: Difference = {
      arquivo: capture.arquivo,
      tela: capture.tela,
      resultado: "igual",
    };
    const oldFile = join(before, capture.arquivo);
    if (!existsSync(oldFile) || capture.erro) {
      row.resultado = "sem-antes";
      rows.push(row);
      continue;
    }
    const a = decodePng(oldFile);
    const b = decodePng(join(outDir, capture.arquivo));
    if (a.width !== b.width || a.height !== b.height) {
      row.resultado = "tamanho";
      row.detalhe = `${a.width}x${a.height} → ${b.width}x${b.height}`;
      rows.push(row);
      continue;
    }
    const masks = [
      ...capture.mascaras,
      ...(beforeMasks.get(capture.arquivo) ?? []),
    ];
    const masked = (x: number, y: number) =>
      masks.some((m) => x >= m.x && x < m.x + m.w && y >= m.y && y < m.y + m.h);
    const diff = new Uint8Array(a.width * a.height * 4);
    let pixels = 0;
    let worst = 0;
    let minX = a.width;
    let minY = a.height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < a.height; y++) {
      for (let x = 0; x < a.width; x++) {
        const i = (y * a.width + x) * 4;
        // The "after" capture, faded, so the red marks sit on something readable.
        diff[i] = Math.round(((b.data[i] ?? 0) + 765) / 4);
        diff[i + 1] = Math.round(((b.data[i + 1] ?? 0) + 765) / 4);
        diff[i + 2] = Math.round(((b.data[i + 2] ?? 0) + 765) / 4);
        diff[i + 3] = 255;
        if (masked(x, y)) continue;
        let delta = 0;
        for (let c = 0; c < 3; c++)
          delta = Math.max(
            delta,
            Math.abs((a.data[i + c] ?? 0) - (b.data[i + c] ?? 0)),
          );
        if (delta > tolerance) {
          pixels += 1;
          worst = Math.max(worst, delta);
          diff[i] = 230;
          diff[i + 1] = 30;
          diff[i + 2] = 60;
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
      }
    }
    if (pixels > 0) {
      mkdirSync(diffDir, { recursive: true });
      const name = `diff-${capture.arquivo}`;
      writeFileSync(
        join(diffDir, name),
        encodePng({ width: a.width, height: a.height, data: diff }),
      );
      row.resultado = "diferente";
      row.pixels = pixels;
      row.percentual = Number(
        ((pixels / (a.width * a.height)) * 100).toFixed(3),
      );
      row.maiorCanal = worst;
      row.caixa = { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
      row.diff = `diff/${name}`;
    }
    rows.push(row);
  }
  return rows;
}

/* ------------------------------------------------------------------------------------------------
 * Summary
 * ---------------------------------------------------------------------------------------------- */

function summarise(
  captures: Capture[],
  comparison: Difference[] | undefined,
  elapsed: number,
): string {
  const withProblems = captures.filter(
    (capture) => capture.problemas.length > 0,
  );
  const byScreen = new Map<string, Capture[]>();
  for (const capture of withProblems)
    byScreen.set(capture.tela, [
      ...(byScreen.get(capture.tela) ?? []),
      capture,
    ]);
  const lines: string[] = [];
  lines.push(
    `# Capturas — ${captures.length} imagens em ${(elapsed / 1000).toFixed(1)}s, ${withProblems.length} com problema`,
  );
  if (withProblems.length === 0)
    lines.push("", "Nenhum problema nas conferências automáticas.");
  const RANK = [
    "quebra-de-linha",
    "texto-cortado",
    "fora-da-tela",
    "rolagem-horizontal",
    "imagem-quebrada",
    "sem-traducao",
    "idioma-trocado",
    "chave-crua",
    "contraste",
    "csp",
    "console",
    "rede",
  ];
  for (const [screen, group] of byScreen) {
    lines.push(
      "",
      `## ${screen} — ${group.length} de ${captures.filter((c) => c.tela === screen).length} capturas`,
    );
    const kinds = new Map<string, Capture[]>();
    for (const capture of group)
      for (const issue of new Set(capture.problemas.map((p) => p.tipo)))
        kinds.set(issue, [...(kinds.get(issue) ?? []), capture]);
    const ordered = [...kinds].sort(
      (x, y) => RANK.indexOf(x[0]) - RANK.indexOf(y[0]),
    );
    for (const [kind, where] of ordered.slice(0, 4)) {
      const first = where[0] as Capture;
      const candidates = where.flatMap((c) =>
        c.problemas.filter((p) => p.tipo === kind),
      );
      // The worst contrast and the first of anything else: that is the one worth opening.
      const sample = (
        kind === "contraste"
          ? candidates.sort(
              (x, y) =>
                Number.parseFloat(x.detalhe) - Number.parseFloat(y.detalhe),
            )[0]
          : candidates[0]
      ) as Issue;
      void first;
      const combos = where.map((c) => `${c.largura}-${c.tema}-${c.idioma}`);
      lines.push(
        `- **${kind}** em ${where.length}: ${combos.slice(0, 4).join(", ")}${combos.length > 4 ? "…" : ""} · ${sample.texto ? `«${sample.texto}» ` : ""}${sample.detalhe}${sample.seletor ? ` · ${sample.seletor}` : ""}`,
      );
    }
    if (ordered.length > 4)
      lines.push(
        `- e mais: ${ordered
          .slice(4)
          .map(([kind]) => kind)
          .join(", ")} (veja relatorio.json)`,
      );
    lines.push(
      `- abrir: ${group
        .slice(0, 2)
        .map((c) => c.arquivo)
        .join(", ")}`,
    );
  }
  const clean = captures.filter((capture) => capture.problemas.length === 0);
  const samples = [
    clean.find((c) => c.largura <= 500 && c.tema === "escuro") ?? clean[0],
    clean.find((c) => c.largura > 500 && c.tema === "claro") ?? clean.at(-1),
  ].filter(
    (value, index, all): value is Capture =>
      Boolean(value) && all.indexOf(value) === index,
  );
  if (samples.length)
    lines.push(
      "",
      `Amostras sem problema para abrir: ${samples.map((c) => c.arquivo).join(", ")}`,
    );
  if (comparison) {
    const changed = comparison.filter(
      (row) => row.resultado === "diferente" || row.resultado === "tamanho",
    );
    lines.push(
      "",
      `## Comparação — ${changed.length} de ${comparison.length} diferentes (fora retratos e horários)`,
    );
    if (changed.length === 0) lines.push("- idênticas.");
    for (const row of changed.slice(0, 12))
      lines.push(
        row.resultado === "tamanho"
          ? `- ${row.arquivo}: tamanho ${row.detalhe}`
          : `- ${row.arquivo}: ${row.pixels} px (${row.percentual}%), maior canal ${row.maiorCanal}, ${row.diff}`,
      );
    if (changed.length > 12)
      lines.push(`- … e mais ${changed.length - 12} (veja relatorio.json)`);
  }
  return `${lines.join("\n")}\n`;
}

/* ------------------------------------------------------------------------------------------------
 * Main
 * ---------------------------------------------------------------------------------------------- */

const cells: Cell[] = [];
for (const screen of spec.telas) {
  if (only && !only.includes(screen.nome)) continue;
  for (const width of option("larguras")
    ? grid.larguras
    : (screen.larguras ?? grid.larguras))
    for (const theme of option("temas")
      ? grid.temas
      : (screen.temas ?? grid.temas))
      for (const lang of option("idiomas")
        ? grid.idiomas
        : (screen.idiomas ?? grid.idiomas))
        cells.push({ screen, width, theme, lang });
}
if (cells.length === 0)
  throw new Error(
    "Nenhuma captura a fazer: confira --so e os nomes das telas.",
  );

const startedAll = Date.now();
const browser = await launchBrowser();
const cookies = await signIn();
const captures: Capture[] = new Array(cells.length);
let next = 0;
await Promise.all(
  Array.from({ length: Math.min(concurrency, cells.length) }, async () => {
    while (next < cells.length) {
      const at = next++;
      captures[at] = await captureCell(browser, cells[at] as Cell, cookies);
    }
  }),
);
await browser.close();
const elapsed = Date.now() - startedAll;

const compareDir = option("comparar");
const comparison = compareDir
  ? compareFolders(resolve(compareDir), captures)
  : undefined;

const byType: Record<string, number> = {};
for (const capture of captures)
  for (const issue of capture.problemas)
    byType[issue.tipo] = (byType[issue.tipo] ?? 0) + 1;
writeFileSync(
  join(outDir, "relatorio.json"),
  JSON.stringify(
    {
      base,
      spec: resolve(specPath),
      gerado: new Date().toISOString(),
      duracaoMs: elapsed,
      grade: grid,
      resumo: {
        capturas: captures.length,
        comProblema: captures.filter((c) => c.problemas.length > 0).length,
        problemasPorTipo: byType,
      },
      capturas: captures,
      ...(comparison ? { comparacao: comparison } : {}),
    },
    null,
    2,
  ),
);
const summary = summarise(captures, comparison, elapsed);
writeFileSync(join(outDir, "resumo.md"), summary);
console.log(summary);
console.log(`Saída: ${outDir}`);
const failed = captures.some((capture) => capture.erro);
process.exit(failed ? 1 : 0);
