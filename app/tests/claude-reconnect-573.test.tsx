import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ClaudeCodeAccounts } from "@/components/accounts/claude-code-accounts";
import i18n from "@/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * #573: the reconnect sheet answers the click at once.
 *
 * The Claude sign-in is a POST that may take a while, and the screen used to keep the button
 * saying "Send code" with the field open: the person could not tell whether the press had landed.
 * This holds the three states the review named — connecting (and still connecting), refused, and
 * connected — on the component the Accounts sheet actually mounts.
 */

const ACCOUNT = {
  id: "1",
  label: "Claude 2",
  email: "ana@example.test",
  organization: null,
  authMethod: null,
  plan: null,
  connected: false,
  needsReconnect: true,
  reconnectReason: "not_signed_in",
};

const LOGIN = {
  id: "l1",
  accountId: "1",
  url: "https://claude.ai/authorize",
  status: "authorize",
  expiresAt: "2026-11-29T23:00:00.000Z",
  error: null,
};

let codeReply: Promise<Response>;
let answerCode: (response: Response) => void;
let loginStatus: "authorize" | "done";
const originalFetch = global.fetch;

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  await i18n.changeLanguage("pt-BR");
});
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});
beforeEach(() => {
  queryClient.clear();
  loginStatus = "authorize";
  codeReply = new Promise<Response>((resolve) => {
    answerCode = resolve;
  });
  let accountConnected = false;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request =
        input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(request.url, "http://localhost");
      if (url.pathname === "/api/me/claude-code" && request.method === "GET")
        return Response.json({
          accounts: [{ ...ACCOUNT, connected: accountConnected }],
          installed: true,
          executable: "claude",
        });
      if (
        url.pathname === "/api/me/claude-code/1/login" &&
        request.method === "POST"
      ) {
        return Response.json({ login: LOGIN });
      }
      if (
        url.pathname === "/api/me/claude-code/1/login/l1/code" &&
        request.method === "POST"
      ) {
        const response = await codeReply;
        if (response.status === 202) accountConnected = true;
        return response;
      }
      if (
        url.pathname === "/api/me/claude-code/1/login/l1" &&
        request.method === "GET"
      )
        return Response.json({
          login: {
            ...LOGIN,
            status: loginStatus,
          },
        });
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
  queryClient.clear();
});

async function openCode() {
  const added = mock((_label: string) => {});
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClaudeCodeAccounts
        accountId="claude-code:1"
        onAdded={added}
        slowAfterMs={10}
      />
    </QueryClientProvider>,
  );
  const input = await view.findByLabelText("Cole o código que apareceu");
  await waitFor(() => expect(input).toBeTruthy());
  await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(false));
  await userEvent
    .setup({ document: view.baseElement.ownerDocument })
    .type(input, "abc-123");
  await waitFor(() =>
    expect(
      (view.getByRole("button", { name: "Enviar código" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  return { view, added, input };
}

test("the click shows Conectando…, locks the field and Cancel, and says it is still connecting", async () => {
  const { view, input } = await openCode();
  fireEvent.click(view.getByRole("button", { name: "Enviar código" }));

  const button = await view.findByRole("button", { name: /Conectando…/ });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  expect((input as HTMLInputElement).disabled).toBe(true);
  expect(
    (view.getByRole("button", { name: "Cancelar" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(await view.findByText("Ainda conectando…")).toBeTruthy();
});

test("a refused code says what to do, and the field comes back", async () => {
  const { view, input } = await openCode();
  fireEvent.click(view.getByRole("button", { name: "Enviar código" }));
  answerCode(Response.json({ error: "invalid_code" }, { status: 409 }));

  await waitFor(() =>
    expect(
      view.getByText(
        "O código não foi aceito. Gere um novo no Claude e cole de novo.",
      ),
    ).toBeTruthy(),
  );
  await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(false));
  expect(view.getByRole("button", { name: "Enviar código" })).toBeTruthy();
});

test("an accepted code connects the account and hands it back to the sheet", async () => {
  loginStatus = "done";
  const { view, added } = await openCode();
  fireEvent.click(view.getByRole("button", { name: "Enviar código" }));
  answerCode(Response.json({ submitted: true }, { status: 202 }));

  await waitFor(() => expect(added).toHaveBeenCalledWith("Claude 2"), {
    timeout: 5_000,
  });
  expect(view.queryByLabelText("Cole o código que apareceu")).toBeNull();
});
