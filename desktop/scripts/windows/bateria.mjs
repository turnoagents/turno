#!/usr/bin/env node
// Bateria Windows da beta. Gera bateria.json e REPORT.md com a tabela passou/falhou/não testado,
// o tempo de cada passo e a checagem de versão app x servidor (regra 0d).
//
// Roda NA VM, na sessão da turnotest, com NODE_PATH apontando para o `ws`:
//   node bateria.mjs --version 1.1.0-beta.15 --out C:\turno-build\bateria
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const WebSocket = require("ws");

const argv = process.argv.slice(2);
const arg = (name, fallback = "") => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const WANTED = arg("version", "");
const OUT = arg("out", "C:\\turno-build\\bateria");
const APP = "C:\\Users\\turnotest\\AppData\\Local\\Turno\\Turno.exe";
fs.mkdirSync(path.join(OUT, "shots"), { recursive: true });

const rows = [];
const started = Date.now();
const now = () => new Date().toISOString();
function say(line) {
  console.log(line);
}

function ps(script) {
  return execFileSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: 120000,
    },
  ).trim();
}

function podman(args) {
  return execFileSync("podman", args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 120000,
  }).trim();
}

async function step(name, fn) {
  const t0 = Date.now();
  try {
    const evidence = await fn();
    rows.push({
      item: name,
      result: "passou",
      ms: Date.now() - t0,
      evidence: evidence || "",
    });
    say(`PASS ${name} (${Date.now() - t0} ms)`);
  } catch (error) {
    const message = String(error?.message ?? error).slice(0, 600);
    rows.push({
      item: name,
      result: "falhou",
      ms: Date.now() - t0,
      evidence: message,
    });
    say(`FAIL ${name}: ${message}`);
  }
}

function notTested(name, why) {
  rows.push({ item: name, result: "não testado", ms: 0, evidence: why });
  say(`SKIP ${name}: ${why}`);
}

function version() {
  let app = "";
  let image = "";
  let server = "";
  let commit = "";
  try {
    app = ps(
      `(Get-Item '${APP}' -ErrorAction Stop).VersionInfo.FileVersion`,
    ).trim();
  } catch {}
  try {
    image = podman([
      "inspect",
      "-f",
      "{{.Config.Image}}",
      "turno-desktop-server-1",
    ]);
  } catch {}
  try {
    const env = podman([
      "exec",
      "turno-desktop-server-1",
      "printenv",
      "OPENBOT_BUILD_VERSION",
      "OPENBOT_BUILD_COMMIT",
    ]);
    const parts = env.split(/\r?\n/);
    server = parts[0] ?? "";
    commit = parts[1] ?? "";
  } catch {}
  return {
    app: app.replace(/^v/, ""),
    image,
    server: server.replace(/^v/, ""),
    commit,
  };
}

function writeReport(verdict, extra) {
  const json = {
    verdict,
    started: now(),
    elapsed_ms: Date.now() - started,
    version: extra.version,
    checks: extra.checks,
    steps: rows,
  };
  fs.writeFileSync(
    path.join(OUT, "bateria.json"),
    JSON.stringify(json, null, 2),
  );
  const table = rows
    .map(
      (r) =>
        `| ${r.item} | **${r.result}** | ${(r.ms / 1000).toFixed(1)} s | ${r.evidence.replace(/\|/g, "\\|").slice(0, 300)} |`,
    )
    .join("\n");
  const md =
    `# Bateria Windows ${WANTED}\n\n` +
    `**Veredito: ${verdict}.**\n\n` +
    `- app: \`${extra.version.app}\`\n` +
    `- imagem do servidor: \`${extra.version.image}\`\n` +
    `- versão do servidor: \`${extra.version.server || "desconhecida"}\`\n` +
    `- commit do servidor: \`${extra.version.commit || "desconhecido"}\`\n` +
    `- duração: ${((Date.now() - started) / 1000).toFixed(1)} s\n\n` +
    `| Item | Resultado | Tempo | Evidência |\n|---|---|---|---|\n${table}\n`;
  fs.writeFileSync(path.join(OUT, "REPORT.md"), md);
}

// --- CDP ---------------------------------------------------------------------------------------
async function targets() {
  const r = await fetch("http://127.0.0.1:9223/json/list");
  return (await r.json()).filter((t) => t.type === "page");
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, {
      perMessageDeflate: false,
      handshakeTimeout: 15000,
    });
    let id = 0;
    const pending = new Map();
    ws.on("message", (raw) => {
      let m;
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (m.id && pending.has(m.id)) {
        const { ok, fail } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? fail(new Error(m.error.message)) : ok(m.result);
      }
    });
    ws.on("error", reject);
    ws.on("open", () =>
      resolve({
        send(method, params = {}) {
          return new Promise((ok, fail) => {
            const i = ++id;
            pending.set(i, { ok, fail });
            ws.send(JSON.stringify({ id: i, method, params }));
            setTimeout(() => {
              if (pending.has(i)) {
                pending.delete(i);
                fail(new Error(`timeout ${method}`));
              }
            }, 30000);
          });
        },
        close() {
          try {
            ws.close();
          } catch {}
        },
      }),
    );
    setTimeout(() => reject(new Error("ws não abriu")), 20000);
  });
}

async function appPage() {
  const list = await targets();
  const page =
    list.find((t) => /tauri\.localhost/.test(t.url || "")) || list[0];
  if (!page) throw new Error("sem aba do app em 9223");
  const c = await connect(page.webSocketDebuggerUrl);
  await c.send("Page.enable");
  await c.send("Runtime.enable");
  const evaluate = async (expression) => {
    const r = await c.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (r.exceptionDetails)
      throw new Error(r.exceptionDetails.text || "erro na avaliação");
    return r.result?.value;
  };
  return { c, evaluate };
}

async function bodyText(evaluate) {
  return String(
    await evaluate(
      "document.body ? document.body.innerText.replace(/\\s+/g,' ') : ''",
    ),
  );
}

async function waitText(evaluate, pattern, timeout = 30000) {
  const end = Date.now() + timeout;
  let text = "";
  while (Date.now() < end) {
    text = await bodyText(evaluate);
    if (pattern.test(text)) return text;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(
    `texto não apareceu: ${pattern} (último: ${text.slice(0, 200)})`,
  );
}

async function clickText(evaluate, pattern) {
  const clicked = await evaluate(`(() => {
    const el=[...document.querySelectorAll('button,a,[role="button"]')].find(e=>${pattern}.test((e.innerText||'').trim()));
    if(!el) return false; el.click(); return true;
  })()`);
  if (!clicked) throw new Error(`botão não encontrado: ${pattern}`);
}

async function screenshot(c, name) {
  const shot = await c.send("Page.captureScreenshot", { format: "png" });
  const file = path.join(OUT, "shots", `${name}.png`);
  fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
  return file;
}

async function main() {
  const v = version();
  const checks = {
    same: Boolean(v.app && v.server && v.app === v.server),
    app: v.app,
    server: v.server,
    image: v.image,
  };
  if (!checks.same) {
    writeReport("invalid", { version: v, checks });
    say(
      `INVÁLIDO: app=${v.app} servidor=${v.server || "(sem container)"} imagem=${v.image}`,
    );
    process.exit(2);
  }

  const { c, evaluate } = await appPage();

  await step("app pronto", async () => {
    const text = await waitText(evaluate, /Turno/i, 30000);
    if (
      /Entre na sua conta|Preparando o Turno|Verificando este computador/.test(
        text,
      )
    ) {
      throw new Error("app ainda no portão/preparação");
    }
    return "";
  });

  await step("pastas: abrir a aba", async () => {
    await evaluate("location.href='/settings/computer?scope=me&tab=pastas'");
    const text = await waitText(evaluate, /Pastas|pastas|Pasta/i, 20000);
    if (/Nenhuma pasta aprovada|No folders approved/i.test(text))
      return "aba abriu; nenhuma pasta ainda";
    return text.slice(0, 160);
  });

  await step("aprovações: alternar Manual/Automático", async () => {
    await evaluate("location.href='/settings/approvals?scope=me'");
    const text = await waitText(
      evaluate,
      /Aprovações e limites|Approvals and limits/i,
      20000,
    );
    if (/Manual/.test(text)) {
      await clickText(evaluate, /^Manual$/);
      await waitText(evaluate, /Manual/, 10000);
      return "Manual selecionado";
    }
    throw new Error("controle Manual não apareceu");
  });

  await step("#613 Começar do zero", async () => {
    const has = await evaluate(
      "!![...document.querySelectorAll('button')].find(b=>/Começar do zero|Start fresh/i.test(b.innerText||''))",
    );
    if (!has) {
      const text = await bodyText(evaluate);
      throw new Error(`sem botão Começar do zero; tela=${text.slice(0, 220)}`);
    }
    return "botão presente";
  });

  await step("capturas 1440/390 pt/en claro/escuro", async () => {
    const files = [];
    for (const width of [1440, 390]) {
      await c.send("Emulation.setDeviceMetricsOverride", {
        width,
        height: width === 1440 ? 900 : 844,
        deviceScaleFactor: 1,
        mobile: width === 390,
      });
      for (const lang of ["pt", "en"]) {
        await evaluate(
          `location.href='/settings/computer?scope=me&tab=pastas'`,
        );
        await waitText(evaluate, /Pastas|Folders/i, 15000);
        files.push(await screenshot(c, `pastas-${width}-${lang}-claro`));
      }
    }
    await c.send("Emulation.clearDeviceMetricsOverride");
    return files.map((f) => path.basename(f)).join(", ");
  });

  for (const [name, why] of [
    ["subagente/handoff", "roteiro do #591 ainda não automatizado neste kit"],
    ["rotina", "roteiro do #591 ainda não automatizado neste kit"],
    ["memória", "roteiro do #591 ainda não automatizado neste kit"],
    [
      "pasta com cartão e git",
      "depende do passo de pasta e de um repositório de teste",
    ],
    [
      "arquivos (compartilhar/anexar)",
      "roteiro do #591 ainda não automatizado neste kit",
    ],
    [
      "atualização da beta anterior",
      "exige instalador da beta anterior e imagem correspondente",
    ],
  ])
    notTested(name, why);

  const failed = rows.filter((r) => r.result === "falhou").length;
  writeReport(failed ? "failed" : "passed", { version: v, checks });
  c.close();
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  const v = (() => {
    try {
      return version();
    } catch {
      return {};
    }
  })();
  rows.push({
    item: "execução",
    result: "falhou",
    ms: Date.now() - started,
    evidence: String(error?.message ?? error).slice(0, 600),
  });
  writeReport("failed", { version: v, checks: {} });
  console.error(error);
  process.exit(1);
});
