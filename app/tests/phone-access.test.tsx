import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import i18n from "@/i18n";
import * as clientModule from "@/lib/client";
import { deploymentKeys } from "@/lib/deployment/queries";
import * as desktopQueries from "@/lib/desktop/queries";
import * as desktopShellModule from "@/lib/desktop/shell";
import { settleReactWork } from "./settle-react-work";

/**
 * "Acesso pelo celular", as Iris drew it (27/11): the switch, the request waiting for an answer, and
 * the phones that already have one.
 *
 * The three pictures she made are the three states this file renders: on with a pending request and
 * three authorized devices; off, with the two-step card and nobody connected; and on with the
 * Windows firewall notice. A fourth state exists in code and not in the pictures — a build whose
 * supervisor cannot be asked — and it is here because "off" would be a guess about a real machine.
 */

type Answered = {
  pending: {
    id: string;
    name: string;
    system: string;
    city?: string;
    /** A known phone that came back with another key, as the server now marks it. */
    keyChanged?: boolean;
    expiresAt: string;
  } | null;
  devices: {
    id: string;
    name: string;
    system: string;
    lastSeenAt: string;
    route: "direct" | "relay" | "paused";
  }[];
};
const emptyList = (): Promise<Answered> =>
  Promise.resolve({ pending: null, devices: [] });
const list = mock<() => Promise<Answered>>(emptyList);
const status = mock((_command?: string) => Promise.resolve({ state: "off" }));

/*
 * SPIES, NOT PERMANENT MODULE MOCKS. `mock.module` replaces a module for the whole bun process
 * and cannot be unregistered, so a file that patched `@/lib/client` here made every later test
 * read this screen's phone list instead of its own answer. Spies on the namespaces restore
 * themselves in `afterAll` (the pattern `composer-queue-attachments.test.tsx` documents).
 */
const clientSpy = spyOn(clientModule, "client").mockImplementation(
  // The route answers `{pending, devices}` at the top level and `client` hands back the Response.
  (async () =>
    new Response(JSON.stringify(await list()), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as never,
);
const invokeDesktopSpy = spyOn(
  desktopQueries,
  "invokeDesktop",
).mockImplementation(((...args: unknown[]) =>
  status(...(args as []))) as never);
const desktopShellSpy = spyOn(
  desktopShellModule,
  "desktopShell",
).mockImplementation((() => true) as never);

const { PhoneAccessPanel } = await import("@/components/settings/phone-access");

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  await i18n.changeLanguage("pt-BR");
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  await i18n.changeLanguage("en");
  await GlobalRegistrator.unregister();
  clientSpy.mockRestore();
  invokeDesktopSpy.mockRestore();
  desktopShellSpy.mockRestore();
  mock.restore();
});

function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  // The routes the panel reads are mounted only where the server has their services; this screen
  // is drawn where it has them.
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    phones: true,
    twoFactor: true,
  });
  return render(
    <QueryClientProvider client={client}>
      <PhoneAccessPanel />
    </QueryClientProvider>,
  );
}

const DEVICES = [
  {
    id: "phone-1",
    name: "iPhone de Ana",
    system: "iOS 19",
    lastSeenAt: "agora",
    route: "direct" as const,
  },
  {
    id: "phone-2",
    name: "Pixel 9 de Ana",
    system: "Android 16",
    lastSeenAt: "há 3 h",
    route: "relay" as const,
  },
  {
    id: "phone-3",
    name: "iPad de Ana",
    system: "iPadOS 19",
    lastSeenAt: "ontem",
    route: "paused" as const,
  },
];

test("with remote access off: the two-step card, and nobody connected", async () => {
  status.mockImplementation(() => Promise.resolve({ state: "off" }));
  list.mockImplementation(() =>
    Promise.resolve({ pending: null, devices: [] }),
  );
  const view = draw();

  expect(await view.findByText("Acesso pelo celular")).toBeTruthy();
  expect(view.getByText("Desligado")).toBeTruthy();
  // The card and its button say the same thing; both are meant to be there.
  expect(view.getAllByText("Ative a verificação em 2 etapas")).toHaveLength(2);
  expect(view.getByText("Nenhum celular conectado")).toBeTruthy();
});

test("the switch turns on without a code and starts the supervisor", async () => {
  status.mockImplementation((command?: string) =>
    Promise.resolve(
      command === "connector_start"
        ? { state: "connecting" }
        : { state: "off" },
    ),
  );
  list.mockImplementation(() =>
    Promise.resolve({ pending: null, devices: [] }),
  );
  const view = draw();
  await view.findByText("Acesso pelo celular");
  const toggle = view.getByRole("switch");
  expect(toggle.getAttribute("aria-disabled")).not.toBe("true");
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(
      status.mock.calls.some(([command]) => command === "connector_start"),
    ).toBe(true),
  );
});

test("with remote access on: the waiting request and the three routes", async () => {
  status.mockImplementation(() => Promise.resolve({ state: "direct" }));
  list.mockImplementation(() =>
    Promise.resolve({
      pending: {
        id: "req-1",
        name: "iPhone de Ana",
        system: "iOS 19",
        city: "Perto de São Paulo, SP (aproximado)",
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
      devices: DEVICES,
    }),
  );
  const view = draw();

  expect(
    await view.findByText("iPhone de Ana quer acessar seu Turno"),
  ).toBeTruthy();
  expect(view.getByText("Permitir")).toBeTruthy();
  expect(view.getByText("Recusar")).toBeTruthy();
  expect(view.getByText("Perto de São Paulo, SP (aproximado)")).toBeTruthy();
  // The three routes, each with its own word: the colour is not the only difference.
  expect(view.getByText("Direto")).toBeTruthy();
  expect(view.getByText("Pela ponte")).toBeTruthy();
  expect(view.getByText("Pausado")).toBeTruthy();
  // Paused offers "Retomar" where the others offer "Pausar".
  expect(view.getByText("Retomar")).toBeTruthy();
  expect(view.getAllByText("Revogar")).toHaveLength(3);
});

test("a known phone that came back with another key: attention badge, sentence and Revoke", async () => {
  status.mockImplementation(() => Promise.resolve({ state: "direct" }));
  list.mockImplementation(() =>
    Promise.resolve({
      pending: {
        id: "req-key-changed",
        name: "iPhone de Ana",
        system: "iOS 19",
        keyChanged: true,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
      devices: DEVICES,
    }),
  );
  const view = draw();

  expect(
    await view.findByText("iPhone de Ana quer acessar seu Turno"),
  ).toBeTruthy();
  // The pending request wears the phone's own system mark, as the authorized list does.
  const card = view
    .getByText("iPhone de Ana quer acessar seu Turno")
    .closest("section");
  expect(card?.querySelector('[data-system="ios"]')).not.toBeNull();

  const badge = view.getByText("Chave nova");
  // Attention tone, not the neutral "Novo" of a first request.
  expect(badge.className).toContain("amber");
  expect(view.queryByText("Novo")).toBeNull();
  expect(
    view.getByText(
      "Este aparelho já tinha acesso e voltou com outra chave. Aprove só se foi você.",
    ),
  ).toBeTruthy();
  // Revoke is on the pending card itself, beside Refuse and Allow, and it revokes the device.
  expect(view.getAllByText("Revogar")).toHaveLength(4);
  expect(view.getByText("Recusar")).toBeTruthy();
  expect(view.getByText("Permitir")).toBeTruthy();
  fireEvent.click(
    view.getAllByRole("button", { name: "Revogar" })[0] as HTMLElement,
  );
  await waitFor(() =>
    expect(clientSpy).toHaveBeenCalledWith(
      "/api/computers/phones/req-key-changed",
      { method: "DELETE" },
    ),
  );
});

test("the server's pending shape renders, with every device field it sends", async () => {
  status.mockImplementation(() => Promise.resolve({ state: "direct" }));
  // Exactly what GET /api/computers/phones answers (server/src/remote/phones.ts, 04bd3d305):
  // pending with an ISO expiry, devices with both `route` and `state`.
  list.mockImplementation(() =>
    Promise.resolve({
      pending: {
        id: "req-1",
        name: "iPhone de Ana",
        system: "iOS 19",
        city: "Perto de São Paulo, SP (aproximado)",
        expiresAt: new Date(Date.now() + 540_000).toISOString(),
      },
      devices: [
        {
          id: "phone-1",
          name: "iPhone de Ana",
          system: "iOS 19",
          lastSeenAt: "2026-11-27T12:00:00.000Z",
          route: "direct" as const,
          state: "approved" as const,
        },
        {
          id: "phone-3",
          name: "iPad de Ana",
          system: "",
          lastSeenAt: "2026-11-26T18:00:00.000Z",
          route: "paused" as const,
          state: "paused" as const,
        },
      ],
    }),
  );
  const view = draw();
  expect(
    await view.findByText("iPhone de Ana quer acessar seu Turno"),
  ).toBeTruthy();
  // An empty system is read as Unknown, not as an empty line.
  expect(view.getByText(/Desconhecido|Unknown/)).toBeTruthy();
  /*
   * A phone already approved approves the next one, so the sentence under the list says so
   * (#545). "Only this computer can approve a new phone." contradicted the rule the server
   * enforces, and a person reading it would go back to their desk for nothing.
   */
  expect(
    view.getByText(
      "Este computador ou um aparelho já autorizado aprova cada celular novo.",
    ),
  ).toBeTruthy();
});

test("a build with no supervisor says so, instead of pretending it is off", async () => {
  status.mockImplementation(() => Promise.reject(new Error("no command")));
  list.mockImplementation(() =>
    Promise.resolve({ pending: null, devices: [] }),
  );
  const view = draw();

  expect(await view.findByText("Indisponível")).toBeTruthy();
  expect(view.getByText("Esta versão ainda não sabe responder.")).toBeTruthy();
  const toggle = view.getByRole("switch");
  // Base UI's switch is not a native input: it says it is disabled the way it says everything else.
  expect(toggle.getAttribute("aria-disabled")).toBe("true");
  expect(toggle.getAttribute("data-disabled")).not.toBeNull();
});
