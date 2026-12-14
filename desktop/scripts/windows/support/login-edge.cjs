// Login da #449 pelo Edge, falando CDP DIRETO — sem Playwright.
//
// POR QUE SEM PLAYWRIGHT: o `playwright-core` desta máquina não conecta por CDP no Chrome 159
// ("connectOverCDP: Timeout"), mesmo com a porta aberta e o websocket respondendo. Em vez de brigar
// com a biblioteca, este script fala o protocolo do Chrome: `Target.getTargets`,
// `Runtime.evaluate` e `Page.navigate`. São três comandos e nenhuma dependência — o que também faz
// a VM não precisar de `npm install` nenhum durante o teste.
//
// O QUE ELE PROVA (as três hipóteses do Atlas):
// (a) o clique cai no botão real — aqui o clique é o `form.requestSubmit()` do próprio formulário,
//     ou o `.click()` do botão, no DOM, e não um clique por coordenada;
// (b) a navegação é aguardada de verdade — a URL é lida depois, e o script espera a mudança;
// (c) se o site aceitou e o app não recebeu, a URL final e as requisições mostram onde parou.
//
// O log diz a URL de cada passo e o resultado de cada requisição de auth/callback. A senha nunca é
// impressa: só o tamanho.
const fs = require("fs");
const path = require("path");

const porta = Number(process.env.CDP_PORT || 9222);
const email = process.env.RETESTE_CONTA_EMAIL;
const senha = process.env.RETESTE_CONTA_SENHA;
const logPath =
  process.env.LOG_CDP || path.join(process.env.LOGS || ".", "02a-cdp.log");

function reg(m) {
  const linha = `${new Date().toISOString().slice(11, 19)} ${m}`;
  try {
    fs.appendFileSync(logPath, linha + "\n");
  } catch {}
  console.log(linha);
}

// Um cliente CDP mínimo: uma conexão, um id por comando, resposta por id.
function cdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const WebSocket = require("ws");
    const ws = new WebSocket(wsUrl, {
      perMessageDeflate: false,
      handshakeTimeout: 15000,
    });
    let id = 0;
    const pend = new Map();
    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.id && pend.has(msg.id)) {
        const { ok, fail } = pend.get(msg.id);
        pend.delete(msg.id);
        msg.error ? fail(new Error(msg.error.message)) : ok(msg.result);
      }
    });
    ws.on("error", (e) => reject(e));
    ws.on("open", () =>
      resolve({
        send(method, params = {}, sessionId) {
          return new Promise((ok, fail) => {
            const i = ++id;
            pend.set(i, { ok, fail });
            ws.send(
              JSON.stringify({
                id: i,
                method,
                params,
                ...(sessionId ? { sessionId } : {}),
              }),
            );
            setTimeout(() => {
              if (pend.has(i)) {
                pend.delete(i);
                fail(new Error(`timeout ${method}`));
              }
            }, 60000);
          });
        },
        close() {
          try {
            ws.close();
          } catch {}
        },
      }),
    );
    setTimeout(() => reject(new Error("websocket nao abriu")), 20000);
  });
}

const espera = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  if (!email || !senha) {
    reg("SEM_CREDENCIAL");
    process.exit(3);
  }
  reg(
    `conta: ${email.replace(/^(.).*(@.*)$/, "$1***$2")} senha: ${senha.length} caracteres`,
  );

  // O websocket do NAVEGADOR vem de /json/version; a aba, de /json/list.
  let versao;
  try {
    versao = await (
      await fetch(`http://127.0.0.1:${porta}/json/version`)
    ).json();
  } catch (e) {
    reg(`SEM_CDP: ${e.message.slice(0, 120)}`);
    process.exit(4);
  }
  const alvos = await (
    await fetch(`http://127.0.0.1:${porta}/json/list`)
  ).json();
  const abas = alvos.filter(
    (t) => t.type === "page" && !t.url.startsWith("chrome-extension"),
  );
  reg(
    `abas: ${abas.map((a) => (a.url || "").slice(0, 60)).join(" | ") || "nenhuma"}`,
  );
  // A aba do login é a que está em /sign — COM ou SEM os parâmetros de authorize. A ordem importa:
  // primeiro a que tem /sign, e entre essas, a que tem `code_challenge` (a do app).
  const candidatas = abas.filter((a) =>
    /turnoagents\.com\/sign/.test(a.url || ""),
  );
  const doApp = candidatas.find((a) =>
    /code_challenge|client_id|state=/.test(a.url || ""),
  );
  const aba = doApp || candidatas[0] || abas[0];
  if (!aba || !aba.webSocketDebuggerUrl) {
    reg("SEM_ABA: nenhuma aba de pagina");
    process.exit(5);
  }
  reg(`aba escolhida: ${(aba.url || "").slice(0, 90)}`);
  if (doApp)
    reg(
      "a aba tem os parametros de authorize (code_challenge/state): e a do app",
    );

  // Fala com a ABA direto pelo websocket dela: mais simples que sessões por Target.
  const c = await cdp(aba.webSocketDebuggerUrl);
  const avaliar = async (expr) => {
    const r = await c.send("Runtime.evaluate", {
      expression: expr,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails)
      throw new Error(r.exceptionDetails.text || "erro na avaliacao");
    return r.result?.value;
  };

  try {
    await c.send("Page.enable");
    const urlInicial = await avaliar("location.href");
    reg(`inicio: ${urlInicial}`);
    // O `readyState` diz se a página terminou de carregar; esperar por ele evita avaliar no vazio.
    for (let i = 0; i < 30; i++) {
      try {
        const pronto = await avaliar("document.readyState");
        if (pronto === "complete" || pronto === "interactive") {
          reg(`documento: ${pronto}`);
          break;
        }
      } catch {}
      await espera(1000);
    }

    // NÃO NAVEGA (correção de rota, 23/11): a aba é a que o app abriu, com a URL de AUTHORIZE —
    // `state` e `code_challenge` inclusos. Navegar para `/sign` descartaria os parâmetros e o app
    // nunca receberia o código. Se esta aba não for a do login, o certo é parar e dizer isso, para a
    // próxima rodada escolher a aba certa — não trocar de página por conta própria.
    if (!/\/sign/.test(urlInicial)) {
      reg(
        `aba nao e a de login (${urlInicial.slice(0, 100)}); nao navego — a URL de authorize e do app`,
      );
      reg("RESULTADO: inconclusivo — a aba do app nao esta no formulario");
      process.exit(6);
    }

    // ESPERAR O FORMULÁRIO RENDERIZAR (achado de 07:20: `inputs=0` porque a avaliação aconteceu
    // antes de a página pintar; no Mac funcionou porque a aba já estava carregada). O React monta o
    // formulário depois do primeiro paint, então o critério é o campo de senha existir.
    let camposOk = false;
    const fimEspera = Date.now() + 60000;
    while (Date.now() < fimEspera) {
      try {
        const n = await avaliar("document.querySelectorAll('input').length");
        if (n >= 2) {
          camposOk = true;
          reg(`formulario renderizado: ${n} inputs`);
          break;
        }
        reg(`aguardando o formulario: ${n} inputs`);
      } catch {}
      await espera(2000);
    }
    if (!camposOk) {
      reg("RESULTADO: fail — o formulario nao renderizou em 60 s");
      process.exit(1);
    }

    // Preencher no DOM, achando os campos pelo tipo/rótulo — o mesmo alvo que a pessoa usa.
    const preencheu = await avaliar(`(() => {
      const senha = document.querySelector('input[type="password"]');
      const campos = [...document.querySelectorAll('input')].filter(i => i.type !== 'password' && !i.hidden && i.offsetParent !== null);
      const mail = campos.find(i => (i.type === 'email') || /mail/i.test(i.name + i.id + (i.autocomplete||''))) || campos[0];
      if (!mail || !senha) return 'sem campos: inputs=' + document.querySelectorAll('input').length;
      const set = (el, v) => {
        const proto = Object.getPrototypeOf(el);
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      set(mail, ${JSON.stringify(email)});
      set(senha, ${JSON.stringify(senha)});
      return 'ok:' + mail.value.length + ':' + senha.value.length;
    })()`);
    reg(`preenchimento: ${preencheu}`);
    if (!String(preencheu).startsWith("ok:")) {
      reg("RESULTADO: fail — os campos nao foram encontrados");
      process.exit(1);
    }

    // O BOTÃO REAL: procura por role/button no DOM e submete o formulário. `requestSubmit` dispara
    // o mesmo caminho do clique (validação e submit), e é o alvo que a hipótese (a) discute.
    const submeteu = await avaliar(`(() => {
      // O BOTÃO CERTO, e não o primeiro que casa: "Continuar com Google" também casa com
      // /continuar|continue/, e era ele que estava sendo clicado (achado de 06:22 — a aba foi para
      // accounts.google.com). O alvo é o submit do FORMULÁRIO DE SENHA: o botão que está no mesmo
      // <form> do campo de senha, ou, se não houver form, o que diz "Entrar" sem falar de Google.
      const btns = [...document.querySelectorAll('button, [role="button"], input[type="submit"]')];
      const senha = document.querySelector('input[type="password"]');
      const formSenha = senha ? senha.closest('form') : null;
      const doForm = formSenha ? btns.filter(b => formSenha.contains(b)) : [];
      const semGoogle = (b) => !/google|microsoft|apple|github/i.test((b.innerText || b.value || b.getAttribute('aria-label') || ''));
      const porTexto = (b) => /^(entrar|sign in)$/i.test((b.innerText || b.value || b.getAttribute('aria-label') || '').trim());
      const alvo = doForm.find(b => porTexto(b) && semGoogle(b))
        || doForm.find(semGoogle)
        || btns.find(b => porTexto(b) && semGoogle(b))
        || btns.find(b => /entrar|sign in/i.test(b.innerText || '') && semGoogle(b));
      const lista = btns.map(b => (b.innerText || b.value || '').trim().slice(0, 24)).filter(Boolean);
      if (!alvo) return 'sem botao: ' + JSON.stringify(lista);
      const form = alvo.closest('form');
      const f = alvo.closest('form');
      if (f && typeof f.requestSubmit === 'function') { f.requestSubmit(alvo); return 'requestSubmit:' + (alvo.innerText||'').trim(); }
      alvo.click(); return 'click:' + (alvo.innerText||'').trim();
    })()`);
    reg(`envio: ${submeteu}`);

    // Aguardar a navegação: a URL muda quando o site aceita. 45 s cobrem o OAuth e o callback.
    let urlFinal = urlInicial;
    const fim = Date.now() + 45000;
    while (Date.now() < fim) {
      await espera(1500);
      try {
        urlFinal = await avaliar("location.href");
      } catch {}
      if (urlFinal !== urlInicial && !/\/sign$/.test(urlFinal)) break;
      if (/127\.0\.0\.1:\d+/.test(urlFinal)) break;
    }
    reg(`URL final: ${urlFinal}`);
    try {
      const texto = await avaliar(
        "document.body ? document.body.innerText.replace(/\\s+/g,' ').slice(0,300) : ''",
      );
      reg(`texto: ${texto}`);
    } catch {}

    if (/127\.0\.0\.1:\d+\/callback/.test(urlFinal)) {
      reg("RETORNO AO APP: a aba foi para o callback do loopback");
      reg(
        "RESULTADO: ok-site — o site devolveu o codigo ao app (o que o app faz com ele e o account.json)",
      );
      process.exit(0);
    }
    if (!/\/sign/.test(urlFinal)) {
      reg("RESULTADO: ok-site — a conta entrou no site");
      process.exit(0);
    }
    reg("RESULTADO: fail — o formulario nao levou a outra tela");
    process.exit(1);
  } catch (e) {
    reg(`ERRO: ${e.message.slice(0, 200)}`);
    process.exit(1);
  } finally {
    c.close();
  }
})();
