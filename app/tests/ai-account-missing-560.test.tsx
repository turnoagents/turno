import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { AiAccountNotice } from "@/components/accounts/ai-account-notice";
import { Composer } from "@/components/channels/composer/composer";
import i18n from "@/i18n";
import { accountKeys } from "@/lib/accounts/queries";
import { authKeys } from "@/lib/auth/queries";
import { modelKeys } from "@/lib/models/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * #560: without an AI account, the app must say so before a message is written.
 *
 * The four states the acceptance names: an administrator with nothing to use, a member in the same
 * deployment, a deployment that does have an account, and the composer, which cannot send.
 */

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  await i18n.changeLanguage("pt-BR");
});
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});
beforeEach(() => queryClient.clear());
afterEach(cleanup);

const draw = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);

function session(role: "admin" | "user", adminName: string | null = null) {
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "me",
    email: "me@empresa.com",
    name: "Ana",
    role,
    adminName,
  } as never);
}

function catalogue(usable: boolean) {
  queryClient.setQueryData(modelKeys.catalogue, {
    usable,
    models: [],
    choosable: false,
  } as never);
}

function personalAccounts(allowed: boolean) {
  queryClient.setQueryData(
    accountKeys.providers("me"),
    (allowed ? [{ vendor: "openai", available: true }] : []) as never,
  );
}

test("an administrator with no account is told to add the company's", () => {
  session("admin");
  catalogue(false);
  const view = draw(<AiAccountNotice variant="banner" />);
  expect(
    view.getByText(
      "Seus agentes não funcionam sem uma conta de IA. Conecte uma para começar.",
    ),
  ).toBeTruthy();
  const add = view.getByRole("button", { name: "Adicionar conta" });
  expect(add.getAttribute("href")).toBe("/settings/ai?add=company#empresa");
});

test("a member with no account is told who to ask and can add their own", () => {
  session("user", "Ana Admin");
  catalogue(false);
  personalAccounts(true);
  const view = draw(<AiAccountNotice variant="banner" />);
  expect(
    view.getByText(
      "Os agentes não funcionam sem uma conta de IA. Peça a Ana Admin para conectar a da empresa, ou adicione a sua.",
    ),
  ).toBeTruthy();
  const add = view.getByRole("button", { name: "Adicionar a minha" });
  expect(add.getAttribute("href")).toBe("/settings/ai?add=1");
});

test("a member whose administrator turned personal accounts off gets no button", () => {
  session("user", "Ana Admin");
  catalogue(false);
  personalAccounts(false);
  const view = draw(<AiAccountNotice variant="banner" />);
  expect(
    view.getByText(
      "Os agentes não funcionam sem uma conta de IA. Peça a Ana Admin para conectar a da empresa, ou adicione a sua.",
    ),
  ).toBeTruthy();
  expect(view.queryByRole("link", { name: "Adicionar a minha" })).toBeNull();
});

test("with an account that can run, no notice is drawn", () => {
  session("admin");
  catalogue(true);
  const view = draw(<AiAccountNotice variant="banner" />);
  expect(view.queryByText(/conta de IA/)).toBeNull();
  expect(
    view.container.querySelector("[data-slot=ai-account-notice]"),
  ).toBeNull();
});

test("the composer is a short disabled line, with no long sentence or button", () => {
  const view = draw(
    <Composer
      agents={[{ id: "a", name: "Agente", avatarSeed: "seed" }]}
      compact
      noModel
      onSubmit={() => {}}
    />,
  );
  expect(view.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(
    view.getByText("Conecte uma conta de IA para conversar."),
  ).toBeTruthy();
  expect(view.queryByText(/Seus agentes não funcionam/)).toBeNull();
  expect(view.queryByRole("button", { name: "Adicionar conta" })).toBeNull();
});

test("a connected account whose listing has not come back is not a missing account", () => {
  session("admin");
  const accounts = [
    {
      id: "a",
      label: "OpenCode Go",
      provider: "opencode-go",
      modelsListed: false,
    },
  ];
  queryClient.setQueryData(modelKeys.catalogue, {
    usable: false,
    models: [],
    choosable: false,
    accounts,
  } as never);
  const view = draw(<AiAccountNotice variant="banner" />);
  expect(view.queryByRole("status")).toBeNull();

  cleanup();
  queryClient.setQueryData(modelKeys.catalogue, {
    usable: false,
    models: [],
    choosable: false,
    accounts: [{ ...accounts[0], needsReconnect: true }],
  } as never);
  expect(
    draw(<AiAccountNotice variant="banner" />).getByRole("status"),
  ).toBeTruthy();
});
