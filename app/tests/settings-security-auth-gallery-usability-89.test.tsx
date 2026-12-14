import { afterAll, afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActivityReportCard } from "@/components/gallery/activity";
import { FailedCard, UNREADABLE } from "@/components/gallery/failed";
import { GalleryPreview } from "@/components/gallery/preview";
import { GalleryDecidedContext } from "@/components/gallery/streaming";
import { LimitsPage } from "@/components/settings/limits-page";
import { SavedSecrets } from "@/components/settings/saved-secrets";
import { TwoFactorSetup } from "@/components/settings/two-factor-setup";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

GlobalRegistrator.register({ url: "http://localhost/" });
await i18n.changeLanguage("pt-BR");

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await settleReactWork();
  await i18n.changeLanguage("en");
  await GlobalRegistrator.unregister();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

test("TwoFactorSetup: initial load error shows alert and recovers on retry", async () => {
  let attempts = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/account/2fa") {
      attempts += 1;
      if (attempts === 1) return json({ error: "Falha temporária" }, 500);
      return json({
        enabled: true,
        pending: false,
        recoveryCodesRemaining: 5,
        lockedUntil: null,
      });
    }
    return json({ error: "unexpected" }, 500);
  }) as typeof fetch;

  try {
    const { getByRole, getByText } = render(
      <TwoFactorSetup onDone={() => undefined} />,
    );

    const alert = await waitFor(() => getByRole("alert"));
    expect(alert.textContent).toContain("Não deu para ativar agora.");

    fireEvent.click(getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => getByText("Verificação em 2 etapas ativada"));
    expect(attempts).toBe(2);
  } finally {
    globalThis.fetch = original;
  }
});

test("TwoFactorSetup: email_code failure shows error alert and offers Send new code", async () => {
  let emailCalls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/account/2fa") {
      return json({
        enabled: false,
        pending: false,
        recoveryCodesRemaining: 0,
        lockedUntil: null,
      });
    }
    if (url === "/api/account/2fa/enroll") {
      return json({ code: "reauth_required", method: "email_code" }, 401);
    }
    if (url === "/api/account/2fa/email-code") {
      emailCalls += 1;
      if (emailCalls === 1) {
        return json({ error: "Serviço de e-mail fora" }, 503);
      }
      return json({ ok: true });
    }
    return json({ error: "unexpected" }, 500);
  }) as typeof fetch;

  try {
    const { getByRole, queryByRole } = render(
      <TwoFactorSetup onDone={() => undefined} />,
    );

    const alert = await waitFor(() => getByRole("alert"));
    expect(alert.textContent).toContain(
      "Não foi possível enviar o código por e-mail. Tente novamente.",
    );

    const resend = getByRole("button", { name: "Enviar novo código" });
    fireEvent.click(resend);

    await waitFor(() => expect(emailCalls).toBe(2));
    await waitFor(() => expect(queryByRole("alert")).toBeNull());
  } finally {
    globalThis.fetch = original;
  }
});

test("TwoFactorSetup: invalid_code sets aria-invalid and copy failure shows alert on recovery codes", async () => {
  let verifyCalls = 0;
  const original = globalThis.fetch;
  const originalClipboard = navigator.clipboard;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url === "/api/account/2fa") {
      return json({
        enabled: false,
        pending: false,
        recoveryCodesRemaining: 0,
        lockedUntil: null,
      });
    }
    if (url === "/api/account/2fa/enroll") {
      if (!body?.password) {
        return json({ code: "reauth_required", method: "password" }, 401);
      }
      return json({
        secret: "JBSWY3DPEHPK3PXP",
        otpauthUrl:
          "otpauth://totp/Turno:person@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Turno",
      });
    }
    if (url === "/api/account/2fa/verify") {
      verifyCalls += 1;
      if (verifyCalls === 1) {
        return json({ code: "invalid_code", error: "Código incorreto" }, 400);
      }
      return json({ recoveryCodes: ["abcde-fghij", "klmno-pqrst"] });
    }
    return json({ error: "unexpected" }, 500);
  }) as typeof fetch;

  let shouldFailCopy = true;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async () => {
        if (shouldFailCopy) throw new Error("denied");
      },
    },
  });

  try {
    const { getByLabelText, getByRole, getByText } = render(
      <TwoFactorSetup onDone={() => undefined} />,
    );

    const password = await waitFor(() => getByLabelText("Senha"));
    await userEvent.type(password, "right-password");
    fireEvent.submit(password.closest("form") as HTMLFormElement);

    const codeInput = await waitFor(() =>
      getByLabelText("Código de 6 dígitos"),
    );
    await userEvent.type(codeInput, "000000");
    fireEvent.submit(codeInput.closest("form") as HTMLFormElement);

    await waitFor(() =>
      expect(codeInput.getAttribute("aria-invalid")).toBe("true"),
    );

    await userEvent.type(codeInput, "{selectall}{backspace}123456");
    fireEvent.submit(codeInput.closest("form") as HTMLFormElement);

    await waitFor(() => getByText("abcde-fghij"));

    fireEvent.click(getByRole("button", { name: "Copiar" }));
    const alert = await waitFor(() => getByRole("alert"));
    expect(alert.textContent).toContain(
      "Não foi possível copiar. Copie manualmente.",
    );

    shouldFailCopy = false;
    fireEvent.click(getByRole("button", { name: "Copiar" }));
    await waitFor(() => getByRole("button", { name: "Copiado" }));
  } finally {
    globalThis.fetch = original;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: originalClipboard,
    });
  }
});

test("SavedSecrets: shows LoadError on failure and recovers on retry", async () => {
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/secrets")) {
      calls += 1;
      if (calls === 1) return json({ error: "boom" }, 500);
      return json({ secrets: [] });
    }
    return json({ error: "unexpected" }, 500);
  }) as typeof fetch;

  try {
    const qc = makeQueryClient();
    const { getByTestId, getByRole, getByText } = render(
      <QueryClientProvider client={qc}>
        <SavedSecrets />
      </QueryClientProvider>,
    );

    await waitFor(() => getByTestId("load-state-error"));
    fireEvent.click(getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => getByText("Nenhum segredo salvo ainda"));
    expect(calls).toBe(2);
  } finally {
    globalThis.fetch = original;
  }
});

test("Gallery components localize in pt-BR with Turno branding and no OpenBot leaks", async () => {
  const { container, rerender } = render(
    <FailedCard reason={UNREADABLE} title="Relatório de atividade" />,
  );
  expect(container.textContent).toContain(
    "Não foi possível exibir relatório de atividade.",
  );
  expect(container.textContent).toContain(
    "O agente enviou dados que o Turno não conseguiu ler. Peça para ele tentar novamente.",
  );
  expect(container.textContent).not.toContain("OpenBot");

  rerender(<GalleryPreview available={undefined} />);
  expect(container.textContent).toContain(
    "Carregando o que ele pode desenhar…",
  );
  expect(container.textContent).not.toContain("OpenBot");

  rerender(<GalleryPreview available={[]} />);
  expect(container.textContent).toContain(
    "Este agente ainda não pode usar nenhum componente. Ele responde em texto.",
  );

  rerender(
    <GalleryDecidedContext.Provider value={false}>
      <ActivityReportCard report="activity" />
    </GalleryDecidedContext.Provider>,
  );
  expect(container.textContent).toContain("Lendo do Turno");
  expect(container.textContent).toContain("Lendo…");
  expect(container.textContent).not.toContain("OpenBot");
});

test("LimitsPage: uses Turno branding and shows LoadError with retry on failure", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    json({ error: "failed" }, 500)) as unknown as typeof fetch;

  try {
    const qc = makeQueryClient();
    const { container, getByTestId } = render(
      <QueryClientProvider client={qc}>
        <LimitsPage />
      </QueryClientProvider>,
    );

    await waitFor(() => getByTestId("load-state-error"));
    expect(container.textContent).toContain("Turno");
    expect(container.textContent).not.toContain("OpenBot");
  } finally {
    globalThis.fetch = original;
  }
});
