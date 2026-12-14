import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InviteSignUp } from "@/components/auth/invite-sign-up";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function serving(handlers: {
  invite: () => Response;
  signUp?: () => Response;
}) {
  const calls: { path: string; body?: string }[] = [];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      calls.push({
        path,
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      if (path === "/api/auth/invite") return handlers.invite();
      if (path === "/api/auth/invite/sign-up" && handlers.signUp)
        return handlers.signUp();
      return Response.json({ error: "not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  return calls;
}

function draw() {
  const signedIn = mock(() => {});
  const view = render(
    <InviteSignUp
      token="invite-token"
      onProvider={() => {}}
      onSignedIn={signedIn}
      opening={null}
      providers={[]}
    />,
  );
  return { view, signedIn };
}

test("a live invitation fixes the address and creates the account once", async () => {
  const calls = serving({
    invite: () =>
      Response.json({
        valid: true,
        email: "pessoa@empresa.test",
        expiresAt: "2026-11-25T12:00:00.000Z",
      }),
    signUp: () => Response.json({ user: { email: "pessoa@empresa.test" } }),
  });
  const { view, signedIn } = draw();
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });

  const email = (await view.findByLabelText("Email")) as HTMLInputElement;
  expect(email.value).toBe("pessoa@empresa.test");
  expect(email.readOnly).toBe(true);
  expect(email.getAttribute("aria-readonly")).toBe("true");
  expect(
    (view.getByLabelText("Password") as HTMLInputElement).placeholder,
  ).toBe("");

  await user.type(view.getByLabelText("Password"), "long-password-310");
  await user.click(view.getByRole("button", { name: "Create account" }));
  await waitFor(() => expect(signedIn).toHaveBeenCalledTimes(1));
  const post = calls.find((call) => call.path === "/api/auth/invite/sign-up");
  expect(JSON.parse(post?.body ?? "{}")).toMatchObject({
    token: "invite-token",
    email: "pessoa@empresa.test",
  });
});

test("a spent invitation explains itself and offers a new one", async () => {
  serving({
    invite: () =>
      Response.json(
        {
          valid: false,
          message: "Este convite venceu ou já foi usado. Peça um novo convite.",
          requestUrl: "https://turno.test/acesso",
        },
        { status: 410 },
      ),
  });
  const { view, signedIn } = draw();
  expect(
    await view.findByText(
      "Este convite venceu ou já foi usado. Peça um novo convite.",
    ),
  ).toBeTruthy();
  const request = view.getByRole("link", {
    name: "Request a new invitation",
  }) as HTMLAnchorElement;
  expect(request.href).toBe("https://turno.test/acesso");
  expect(
    view.getByRole("link", { name: "Already have an account? Sign in" }),
  ).toBeTruthy();
  expect(signedIn).not.toHaveBeenCalled();
});
