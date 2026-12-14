import { afterAll, afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TwoFactorSetup } from "@/components/settings/two-factor-setup";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * The Settings activation, from Iris's design (28/11).
 *
 * The one rule this file pins is the one a remount would break: `enroll` is not called again after
 * the QR is on screen, because every call replaces the secret. The key it shows is the `secret`
 * inside `otpauthUrl`, not a separate field.
 */

GlobalRegistrator.register({ url: "http://localhost/" });
await i18n.changeLanguage("pt-BR");
afterEach(cleanup);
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

function installFetch(options: { enabled?: boolean } = {}) {
  const calls: Array<{ url: string; body: unknown }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    if (url === "/api/account/2fa")
      return json({
        enabled: options.enabled === true,
        pending: false,
        recoveryCodesRemaining: options.enabled ? 7 : 0,
        lockedUntil: null,
      });
    if (url === "/api/account/2fa/enroll") {
      if (!body?.password && !body?.emailCode)
        return json({ code: "reauth_required", method: "password" }, 401);
      return json({
        secret: "JBSWY3DPEHPK3PXP",
        otpauthUrl:
          "otpauth://totp/Turno:person@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Turno",
      });
    }
    if (url === "/api/account/2fa/verify")
      return json({ recoveryCodes: ["abcde-fghij", "klmno-pqrst"] });
    return json({ error: "unexpected" }, 500);
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = original) };
}

test("proof, QR, code and recovery codes, without calling enroll twice after the QR", async () => {
  const mock = installFetch();
  try {
    const { getByLabelText, getByRole, getByText, rerender } = render(
      <TwoFactorSetup onDone={() => undefined} />,
    );

    // The boot asks for enrollment, is told a password is needed, and shows the proof.
    const password = await waitFor(() => getByLabelText("Senha"));
    expect(
      mock.calls.filter((call) => call.url.endsWith("/enroll")).length,
    ).toBe(1);

    await userEvent.type(password, "right-password");
    fireEvent.submit(password.closest("form") as HTMLFormElement);

    // The scan step shows the key from the URL, grouped for reading.
    await waitFor(() => getByText("JBSW Y3DP EHPK 3PXP"));
    const enrolls = mock.calls.filter((call) =>
      call.url.endsWith("/enroll"),
    ).length;
    expect(enrolls).toBe(2);

    // A remount (StrictMode, focus) must not replace the secret being scanned.
    rerender(<TwoFactorSetup onDone={() => undefined} />);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(
      mock.calls.filter((call) => call.url.endsWith("/enroll")).length,
    ).toBe(enrolls);

    const codeInput = getByLabelText("Código de 6 dígitos");
    await userEvent.type(codeInput, "123456");
    fireEvent.submit(codeInput.closest("form") as HTMLFormElement);

    await waitFor(() => getByText("abcde-fghij"));
    const finish = getByRole("button", { name: "Concluir" });
    expect(finish.hasAttribute("disabled")).toBe(true);
    fireEvent.click(getByRole("checkbox"));
    await waitFor(() =>
      expect(
        getByRole("button", { name: "Concluir" }).hasAttribute("disabled"),
      ).toBe(false),
    );
  } finally {
    mock.restore();
  }
});

test("an account that already has the factor sees the manage screen", async () => {
  const mock = installFetch({ enabled: true });
  try {
    const { getByText } = render(<TwoFactorSetup onDone={() => undefined} />);
    await waitFor(() => getByText("Verificação em 2 etapas ativada"));
    expect(getByText("Trocar o autenticador")).toBeTruthy();
    expect(
      getByText("7 códigos de recuperação ainda disponíveis."),
    ).toBeTruthy();
  } finally {
    mock.restore();
  }
});
