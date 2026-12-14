import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Desktop } from "../Desktop";
import { boundary, previewBoundary } from "../tauri-boundary";
import { ACCOUNT_REQUIRED_EVENT } from "./gate";
import { installNativePreview } from "./preview-native";
import { ACCOUNT_COMMANDS } from "./use-account-gate";

/**
 * O PORTÃO DA CONTA (#449), na janela inteira.
 *
 * A decisão do CEO é simples de provar: sem conta, NADA baixa. Estes testes montam o `Desktop` — a
 * janela real, com o portão no seu lugar — e olham para as chamadas que a instalação faria.
 */

type Call = { command: string; args?: unknown };

let calls: Call[] = [];
/** O que o `account` responde; trocado por teste. */
let account: { linked: boolean; identity?: object } = { linked: false };
/** O que o `link_account` devolve: um valor, ou um `Problem` a rejeitar. */
let linkOutcome: { ok: true } | { fail: unknown } = { ok: true };
let cancelAnswered = 0;
/** Quando verdade, o `link_account` fica à espera — é o estado em que o Cancelar existe. */
let holdLink = false;
/** As promessas do `link_account`, na ordem em que foram pedidas, para a corrida. */
let heldLinks: Array<() => void> = [];
/** A oferta de atualização que a fronteira responde; `null` desliga-a. */
let updateOffer: unknown = null;

let restoreBoundary: () => void = () => {};
let restoreNative: () => void = () => {};

async function answer(command: string): Promise<unknown> {
  switch (command) {
    case ACCOUNT_COMMANDS.account:
      return account;
    case ACCOUNT_COMMANDS.link: {
      if (holdLink)
        await new Promise<void>((resolve) => {
          heldLinks.push(resolve);
        });
      if ("fail" in linkOutcome) throw linkOutcome.fail;
      // A real link leaves the account linked the moment it returns.
      account = { linked: true, identity: { id: "u1", email: "a@b.c" } };
      return null;
    }
    case ACCOUNT_COMMANDS.cancel:
      cancelAnswered += 1;
      return null;
    case "app_update_offer":
      return updateOffer;
    /*
     * Com conta, o `App` pergunta onde o Turno corre. Uma conta ligada abre o Turno já ligado: é o
     * caminho real, e é leve o bastante para o teste provar que o portão se abriu sem montar a
     * preparação inteira.
     */
    case "connection":
      return {
        mode: "connected",
        address: "https://app.turno.test",
        organizationId: null,
        signedIn: true,
      };
    default:
      return null;
  }
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost:3020/" });
  restoreBoundary = previewBoundary({
    invoke: async (command: string, args?: unknown) => {
      calls.push({ command, args });
      return answer(command);
    },
  }).install();
  /*
   * O shell nativo, simulado: com conta o `App` monta, e o `App` chama `listen` do
   * `@tauri-apps/api/event` — que precisa dos internos do Tauri como a janela real os tem. É o mesmo
   * shim das prévias, e o `invoke` dele passa pela fronteira que este ficheiro instalou.
   */
  restoreNative = installNativePreview((command, args) =>
    boundary().invoke(command, args),
  );
});
beforeEach(() => {
  calls = [];
  account = { linked: false };
  linkOutcome = { ok: true };
  cancelAnswered = 0;
  holdLink = false;
  heldLinks = [];
  updateOffer = null;
});
afterEach(cleanup);
afterAll(async () => {
  restoreNative();
  restoreBoundary();
  await GlobalRegistrator.unregister();
});

/**
 * O CLIQUE NO DOCUMENTO CERTO.
 *
 * O `userEvent` sem opções prende o `document` que existia quando o módulo foi importado. Quando outro
 * ficheiro da suíte registra e desregistra o happy-dom, esse documento morre e os cliques deixam de
 * chegar à árvore — a mesma razão pela qual `App.test.tsx` e os outros passam `{ document }`.
 */
function user() {
  return userEvent.setup({ document: window.document });
}

/** As chamadas que só existem depois do login — a instalação inteira. */
const DOWNLOADS = [
  "plugin:openbot-desktop|install_postgres",
  "plugin:openbot-desktop|start_stack",
  "plugin:openbot-desktop|prepare_installation",
  "install_postgres",
  "start_stack",
  "prepare_installation",
];

function downloads(): string[] {
  return calls
    .map((call) => call.command)
    .filter((command) => DOWNLOADS.includes(command));
}

test("a new installation downloads nothing before the sign-in", async () => {
  render(<Desktop />);
  await waitFor(() =>
    expect(document.body.textContent).toMatch(/Entrar|Sign in/),
  );
  expect(downloads()).toEqual([]);
  // Only the account was read: the gate asks that first, and nothing else runs.
  expect(calls.map((c) => c.command)).toContain(ACCOUNT_COMMANDS.account);
});

test("the door is the Turno account, with one button and no bypass", async () => {
  const view = render(<Desktop />);
  await waitFor(() =>
    expect(document.body.textContent).toMatch(/Entrar|Sign in/),
  );
  const text = view.container.textContent ?? "";
  // O caminho do convidado cria a conta no navegador; a janela não oferece atalhos.
  expect(text).not.toMatch(/sem conta|without an account/i);
  expect(text).not.toMatch(/servidor próprio|own server/i);
  expect(text).not.toContain("Microsoft");
  expect(text).not.toContain("Create account");
  expect(text).toMatch(/Pedir convite|Ask for an invitation/);
});

test("signing in reaches the app", async () => {
  const view = render(<Desktop />);
  const enter = await view.findByRole("button", { name: /^(Entrar|Sign in)$/ });
  await user().click(enter);
  // The gate asked, got an account, and the app is what is mounted now.
  await waitFor(() =>
    expect(
      calls.filter((c) => c.command === ACCOUNT_COMMANDS.link),
    ).toHaveLength(1),
  );
  expect(calls.map((c) => c.command)).toContain(ACCOUNT_COMMANDS.account);
});

test("while waiting, Cancel answers and the door comes back", async () => {
  // The browser is still open, so the sign-in has not returned: that is the state Cancel lives in.
  holdLink = true;
  const view = render(<Desktop />);
  await user().click(
    await view.findByRole("button", { name: /^(Entrar|Sign in)$/ }),
  );
  await waitFor(() =>
    expect(
      view.queryByRole("button", { name: /^(Cancelar|Cancel)$/ }),
    ).not.toBeNull(),
  );
  await user().click(view.getByRole("button", { name: /^(Cancelar|Cancel)$/ }));
  for (const release of heldLinks) release();
  expect(cancelAnswered).toBe(1);
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: /^(Entrar|Sign in)$/ }),
    ).toBeTruthy(),
  );
});

/**
 * A CORRIDA CANCELAR → ENTRAR (#449, revisão 1, ponto 3).
 *
 * A promessa da primeira tentativa chega depois de a pessoa ter cancelado e pedido para entrar outra
 * vez. A resposta antiga não pode tirar a segunda de "esperando": com isso o Cancelar desaparecia e
 * o navegador ficava aberto sem forma de o parar.
 */
test("a late answer from a cancelled attempt does not cancel the next one", async () => {
  holdLink = true;
  const view = render(<Desktop />);
  const enter = await view.findByRole("button", {
    name: /^(Entrar|Sign in)$/,
  });
  await user().click(enter);
  await waitFor(() => expect(heldLinks).toHaveLength(1));
  await user().click(view.getByRole("button", { name: /^(Cancelar|Cancel)$/ }));
  // Entrar outra vez: uma segunda tentativa, com o navegador aberto.
  await user().click(view.getByRole("button", { name: /^(Entrar|Sign in)$/ }));
  await waitFor(() => expect(heldLinks).toHaveLength(2));
  // A primeira promessa resolve como cancelada, já fora de validade.
  linkOutcome = { fail: { said: "x", kind: "sign-in-cancelled" } };
  heldLinks[0]();
  await new Promise((resolve) => setTimeout(resolve, 20));
  // A segunda tentativa continua à espera, e o Cancelar continua à vista.
  expect(
    view.queryByRole("button", { name: /^(Cancelar|Cancel)$/ }),
  ).not.toBeNull();
  heldLinks[1]();
});

/**
 * OS DESFECHOS, INCLUINDO OS QUE A TELA NÃO CONHECE (#449, revisão 1, ponto 2).
 *
 * Um `kind` fora dos quatro (`too-old`, `credential-store`, `session-ended`, `not-openbot`), uma
 * string em vez de um `Problem`, e uma falha sem `kind`: todos têm de dizer alguma coisa. Antes, o
 * clique em Entrar não fazia nada — o navegador nem abria e a janela ficava calada.
 */
for (const [name, fail] of [
  ["unreachable", { said: "Sem conexão. Tente de novo.", kind: "unreachable" }],
  [
    "access-refused",
    {
      said: "Esta conta não tem acesso. Entre com o e‑mail do convite.",
      kind: "access-refused",
    },
  ],
  [
    "sign-in-failed",
    { said: "Não foi possível entrar. Tente de novo.", kind: "sign-in-failed" },
  ],
  // O servidor ainda não foi atualizado: o caso que ficava mudo.
  ["too-old", { said: "too old", kind: "too-old" }],
  ["credential-store", { said: "keychain", kind: "credential-store" }],
  ["session-ended", { said: "gone", kind: "session-ended" }],
  ["not-openbot", { said: "not turno", kind: "not-openbot" }],
  // Uma string, como uma shell antiga a lança.
  ["a plain string", "the door refused"],
  // Um `Problem` sem `kind`.
  ["a problem with no kind", { said: "nothing said" }],
] as const) {
  test(`${name} says something and keeps the door`, async () => {
    linkOutcome = { fail };
    const view = render(<Desktop />);
    await user().click(
      await view.findByRole("button", { name: /^(Entrar|Sign in)$/ }),
    );
    // Uma frase, e não um ecrã parado: o primeiro dos que a tela não conhece é "não foi possível
    // entrar", que é a verdade — não houve conta.
    await waitFor(() => expect(view.getByRole("alert")).toBeTruthy());
    const said = view.getByRole("alert").textContent ?? "";
    expect(said.trim().length).toBeGreaterThan(0);
    expect(said).toMatch(/Tente de novo|Entre com o e.mail/u);
    // A failure is not a way in: the door is still the only thing on screen.
    expect(downloads()).toEqual([]);
    expect(
      view.getByRole("button", { name: /^(Entrar|Sign in)$/ }),
    ).toBeTruthy();
  });
}

/** O que a tela diz a quem chega: cada um dos seus desfechos, palavra por palavra. */
for (const [kind, said] of [
  ["unreachable", "Sem conexão. Tente de novo."],
  [
    "access-refused",
    "Esta conta não tem acesso. Entre com o e‑mail do convite.",
  ],
  ["sign-in-failed", "Não foi possível entrar. Tente de novo."],
] as const) {
  test(`${kind} says its own sentence`, async () => {
    linkOutcome = { fail: { said, kind } };
    const view = render(<Desktop />);
    await user().click(
      await view.findByRole("button", { name: /^(Entrar|Sign in)$/ }),
    );
    await waitFor(() => expect(view.getByText(said)).toBeTruthy());
  });
}

test("a cancelled sign-in says nothing: it is a choice, not an error", async () => {
  linkOutcome = { fail: { said: "x", kind: "sign-in-cancelled" } };
  const view = render(<Desktop />);
  await user().click(
    await view.findByRole("button", { name: /^(Entrar|Sign in)$/ }),
  );
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: /^(Entrar|Sign in)$/ }),
    ).toBeTruthy(),
  );
  expect(view.queryByRole("alert")).toBeNull();
});

test("an existing account opens without the network being asked", async () => {
  account = { linked: true, identity: { id: "u1", email: "a@b.c" } };
  render(<Desktop />);
  // The gate read the account and stood aside; nothing tried to link again.
  await waitFor(() =>
    expect(
      calls.filter((c) => c.command === ACCOUNT_COMMANDS.link),
    ).toHaveLength(0),
  );
  // Asked once, and no sign-in was attempted: an existing account opens without the network.
  expect(
    calls.filter((c) => c.command === ACCOUNT_COMMANDS.account),
  ).toHaveLength(1);
  expect(calls.filter((c) => c.command === ACCOUNT_COMMANDS.link)).toHaveLength(
    0,
  );
});

/**
 * O `account-required` DE OUTRA CHAMADA VOLTA À ENTRADA (#449, revisão 1, ponto 6).
 *
 * O Rust responde `account-required` quando uma das três navegações encontra a janela sem conta. O
 * `App` diz isso ao portão, e o portão tem de fechar outra vez — senão a janela fica aberta com uma
 * conta que o shell já não reconhece.
 */
test("a call that lost the account sends the window back to the door", async () => {
  account = { linked: true, identity: { id: "u1", email: "a@b.c" } };
  const view = render(<Desktop />);
  await waitFor(() =>
    expect(calls.map((c) => c.command)).toContain(ACCOUNT_COMMANDS.account),
  );
  expect(view.queryByRole("button", { name: /^(Entrar|Sign in)$/ })).toBeNull();
  // A chamada perdeu a conta: o evento que o `App` emite.
  window.dispatchEvent(new CustomEvent(ACCOUNT_REQUIRED_EVENT));
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: /^(Entrar|Sign in)$/ }),
    ).toBeTruthy(),
  );
});

/**
 * A OFERTA DE ATUALIZAÇÃO APARECE NO PORTÃO **E** COM CONTA (#449, revisão 1, ponto 1 e aceite).
 *
 * Era um prop que o portão desenhava só ao lado da entrada: quem já tinha entrado nunca mais via uma
 * atualização. Agora vive fora do portão e é montada uma vez, e um `dismiss` no cartão não a volta a
 * pôr.
 */
test("the update offer shows over the door and over the app", async () => {
  updateOffer = {
    version: "1.1.0-beta.8",
    current: "1.1.0-beta.7",
    installing: null,
    updatesItself: true,
    notes: null,
  };
  const view = render(<Desktop />);
  await waitFor(() =>
    expect(view.container.textContent).toMatch(/1\.1\.0-beta\.8/),
  );
  expect(view.getByRole("button", { name: /^(Entrar|Sign in)$/ })).toBeTruthy();

  // Com conta, a oferta continua lá, e só há um cartão.
  account = { linked: true, identity: { id: "u1", email: "a@b.c" } };
  view.unmount();
  const app = render(<Desktop />);
  await waitFor(() =>
    expect(app.container.textContent).toMatch(/1\.1\.0-beta\.8/),
  );
  expect(app.container.querySelectorAll(".update-card")).toHaveLength(1);
});

/**
 * OS NOMES EXATOS DO PLUGIN (#449, adendo do Atlas).
 *
 * O contrato lista os comandos curtos, e a prévia responde a qualquer string: com o nome curto a tela
 * passaria aqui e falharia no app real, onde só o plugin tem os comandos. Este teste confere a string
 * que vai no `invoke`, palavra por palavra.
 */
test("the gate calls the plugin's commands by their exact names", async () => {
  expect(ACCOUNT_COMMANDS.account).toBe("plugin:openbot-desktop|account");
  expect(ACCOUNT_COMMANDS.link).toBe("plugin:openbot-desktop|link_account");
  expect(ACCOUNT_COMMANDS.cancel).toBe(
    "plugin:openbot-desktop|cancel_link_account",
  );
  expect(ACCOUNT_COMMANDS.signOut).toBe(
    "plugin:openbot-desktop|sign_out_account",
  );
  const view = render(<Desktop />);
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: /^(Entrar|Sign in)$/ }),
    ).toBeTruthy(),
  );
  // A janela chamou o comando com prefixo, e nenhum nome curto foi usado.
  expect(calls.map((c) => c.command)).toContain(
    "plugin:openbot-desktop|account",
  );
  expect(calls.map((c) => c.command)).not.toContain("account");
});

/**
 * O "PEDIR CONVITE" ABRE PELO OPENER, NA LISTA (#449, revisão 1, ponto 4).
 *
 * A versão anterior apontava para a página de entrada fechada por convite, e uma âncora `target=_blank`
 * não abre nada na janela do Mac. O teste confere o endereço e que o clique chega ao plugin.
 */
test("ask for an invitation opens the site's list through the opener", async () => {
  const view = render(<Desktop />);
  const link = await view.findByRole("link", {
    name: /Pedir convite|Ask for an invitation/,
  });
  const href = link.getAttribute("href") ?? "";
  expect(href).toContain("turnoagents.com");
  expect(href).toContain("#lista");
  expect(href).not.toContain("mode=signup");
  await user().click(link);
  await waitFor(() =>
    expect(
      calls.filter((c) => c.command === "plugin:opener|open_url"),
    ).toHaveLength(1),
  );
});

/**
 * A PRÉVIA É INERTE FORA DE DESENVOLVIMENTO (#449).
 *
 * `import.meta.env.DEV` é substituído por `false` no `vite build`, e o empacotador descarta o ramo: no
 * bundle de produção não fica o mecanismo, e um endereço `?preview=account` não instala fronteira
 * nenhuma. Conferido também no `dist` do build, onde `accountPreviewState` não aparece.
 */
test("no preview outside a development build", async () => {
  const previous = (import.meta as { env?: { DEV?: boolean } }).env;
  const results: Array<unknown> = [];
  for (const dev of [false, undefined]) {
    (import.meta as unknown as { env?: { DEV?: boolean } }).env = dev
      ? { DEV: true }
      : undefined;
    // Recarregado com o env trocado: o módulo lê-o a cada chamada.
    const { accountPreviewState } = await import("./account-preview");
    results.push(accountPreviewState());
  }
  (import.meta as unknown as { env?: unknown }).env = previous;
  expect(results).toEqual([null, null]);
});
