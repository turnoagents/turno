import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SignInForm } from "@/components/passwords/sign-in-form";
import type { SignInRequest } from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";

/**
 * Sentinel 95, item 5 (#3341/#3344): os becos sem saída do login privado.
 *
 * O que se ataca: código errado repetido, link expirado/reusado, cancelar no meio, trocar de método
 * (código -> assumir -> terminar) e o que fica no DOM/cache depois de enviar um segredo.
 */

beforeAll(() => {
  GlobalRegistrator.register();
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

mock.module("@tanstack/react-router", () => ({
  Link: ({ children, ...props }: { children?: ReactNode }) => (
    <a {...props}>{children}</a>
  ),
}));

const originalFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});

function makeRequest(overrides: Partial<SignInRequest> = {}): SignInRequest {
  return {
    id: "req-1",
    botId: "bot-1",
    origin: "https://www.example.com",
    reason: null,
    status: "pending",
    method: null,
    outcome: null,
    challenge: null,
    toolCallId: null,
    controlRequestId: null,
    createdAt: "2026-12-11T10:00:00.000Z",
    expiresAt: "2026-12-11T10:15:00.000Z",
    resolvedAt: null,
    passwordManager: false,
    savedLogins: [],
    ...overrides,
  };
}

function renderForm() {
  return render(
    <QueryClientProvider client={queryClient}>
      <SignInForm requestId="req-1" />
    </QueryClientProvider>,
  );
}

/** A server that answers GET with `current` and every POST through `onPost`. */
function serve(
  initial: SignInRequest,
  onPost: (
    action: string,
    body: unknown,
  ) => { status?: number; body: unknown; next?: SignInRequest },
) {
  let current = initial;
  const posts: { action: string; body: unknown }[] = [];

  globalThis.fetch = mock(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        const action = url.split("/").pop() ?? "";
        const body = init.body ? JSON.parse(String(init.body)) : null;
        posts.push({ action, body });
        const answer = onPost(action, body);
        if (answer.next) current = answer.next;
        return Response.json(answer.body, { status: answer.status ?? 200 });
      }
      return Response.json(current);
    },
  ) as unknown as typeof fetch;

  return { posts };
}

const codeStep = makeRequest({
  status: "code_required",
  challenge: { kind: "code", channel: "email" },
});

describe("Sentinel 95: login privado nunca prende a pessoa (#3341/#3344)", () => {
  test("código errado duas vezes mostra uma recusa por tentativa e deixa tentar de novo", async () => {
    const { posts } = serve(codeStep, () => ({
      status: 400,
      body: { error: "That code is wrong. Check it and try again." },
      next: makeRequest({
        status: "code_required",
        challenge: { kind: "code", channel: "email" },
        outcome: "That code is wrong. Check it and try again.",
      }),
    }));

    const view = renderForm();
    await waitFor(() => {
      expect(view.getByLabelText("Verification code")).toBeTruthy();
    });

    const user = userEvent.setup({ document });
    for (const code of ["000000", "111111"]) {
      await user.type(view.getByLabelText("Verification code"), code);
      fireEvent.click(view.getByRole("button", { name: /Finish signing in/i }));
      await waitFor(() => {
        expect(posts.length).toBe(code === "000000" ? 1 : 2);
      });
      await waitFor(() => {
        const alerts = view.getAllByRole("alert");
        expect(alerts.length).toBe(1);
        expect(alerts[0]?.textContent).toBe(
          "That code is wrong. Check it and try again.",
        );
      });
      expect(
        (view.getByLabelText("Verification code") as HTMLInputElement).value,
      ).toBe("");
    }

    expect(
      (
        view.getByRole("button", {
          name: /Finish signing in/i,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  test("link expirado ou já usado mostra a recusa e mantém a saída (não trava)", async () => {
    const { posts } = serve(
      makeRequest({
        status: "approval_required",
        challenge: { kind: "link", channel: "email" },
      }),
      () => ({
        status: 410,
        body: {
          error:
            "That sign-in link has expired or was already used. Ask the site for a new one.",
        },
      }),
    );

    const view = renderForm();
    await waitFor(() => {
      expect(view.getByLabelText("Sign-in link")).toBeTruthy();
    });

    const user = userEvent.setup({ document });
    await user.type(
      view.getByLabelText("Sign-in link"),
      "https://example.com/magic?token=used",
    );
    fireEvent.click(
      view.getByRole("button", { name: /Open in the agent's browser/i }),
    );

    await waitFor(() => {
      expect(posts.length).toBe(1);
    });
    await waitFor(() => {
      expect(view.getAllByRole("alert").length).toBe(1);
      expect(view.getByRole("alert").textContent).toContain("expired");
    });
    expect(
      (view.getByLabelText("Sign-in link") as HTMLInputElement).value,
    ).toBe("");
    expect(view.getByRole("button", { name: /^Cancel$/ })).toBeTruthy();
    expect(
      view.getByRole("button", { name: /Take over to finish/i }),
    ).toBeTruthy();
  });

  test("cancelar no meio fecha a solicitação e não deixa botão de ação", async () => {
    const { posts } = serve(
      makeRequest({
        status: "approval_required",
        challenge: { kind: "approve", channel: null },
      }),
      () => ({
        body: makeRequest({
          status: "cancelled",
          outcome: "Cancelled.",
          resolvedAt: "2026-12-11T10:02:00.000Z",
        }),
        next: makeRequest({
          status: "cancelled",
          outcome: "Cancelled.",
          resolvedAt: "2026-12-11T10:02:00.000Z",
        }),
      }),
    );

    const view = renderForm();
    await waitFor(() => {
      expect(view.getByText("Waiting for your approval")).toBeTruthy();
    });

    fireEvent.click(view.getByRole("button", { name: /^Cancel$/ }));

    await waitFor(() => {
      expect(view.getByText("Closed")).toBeTruthy();
      expect(view.getByText("Cancelled.")).toBeTruthy();
    });
    expect(posts[0]?.action).toBe("cancel");
    expect(view.queryByRole("button", { name: /Sign in/i })).toBeNull();
  });

  test("trocar de método: código -> assumir -> terminar leva a 'Signed in'", async () => {
    let step = codeStep;
    const { posts } = serve(step, (action) => {
      if (action === "take-over") {
        step = makeRequest({
          status: "taken_over",
          method: "takeover",
          outcome: "Finish signing in in the browser.",
        });
        return { body: step, next: step };
      }
      step = makeRequest({
        status: "signed_in",
        outcome: "Signed in.",
        resolvedAt: "2026-12-11T10:05:00.000Z",
      });
      return { body: step, next: step };
    });

    const view = renderForm();
    await waitFor(() => {
      expect(view.getByLabelText("Verification code")).toBeTruthy();
    });

    fireEvent.click(view.getByRole("button", { name: /Take over to finish/i }));
    await waitFor(() => {
      expect(view.getByText("Sign in by hand")).toBeTruthy();
      expect(
        view.getByRole("button", { name: /I've signed in/i }),
      ).toBeTruthy();
    });

    fireEvent.click(view.getByRole("button", { name: /I've signed in/i }));
    await waitFor(() => {
      expect(view.getByText("Signed in")).toBeTruthy();
      expect(view.getByText("Signed in.")).toBeTruthy();
    });
    expect(posts.map((post) => post.action)).toEqual(["take-over", "finish"]);
  });

  test("o segredo digitado não fica no DOM nem no cache depois do envio", async () => {
    const password = "hunter2-not-in-the-cache";
    const { posts } = serve(makeRequest(), () => ({
      body: makeRequest({
        status: "signed_in",
        outcome: "Signed in.",
        resolvedAt: "2026-12-11T10:03:00.000Z",
      }),
      next: makeRequest({
        status: "signed_in",
        outcome: "Signed in.",
        resolvedAt: "2026-12-11T10:03:00.000Z",
      }),
    }));

    const view = renderForm();
    await waitFor(() => {
      expect(view.getByLabelText("Password")).toBeTruthy();
    });

    const user = userEvent.setup({ document });
    await user.type(view.getByLabelText("Password"), password);
    fireEvent.click(view.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(posts.length).toBe(1);
    });
    expect(view.queryByDisplayValue(password)).toBeNull();
    expect(JSON.stringify(posts[0]?.body)).toContain("password");
    expect(JSON.stringify(queryClient.getQueryCache().getAll())).not.toContain(
      password,
    );
  });
});
