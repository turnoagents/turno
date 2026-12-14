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

function renderForm(requestId = "req-1") {
  return render(
    <QueryClientProvider client={queryClient}>
      <SignInForm requestId={requestId} />
    </QueryClientProvider>,
  );
}

describe("private sign-in follow-up steps and single refusal (#3341, #3344)", () => {
  test("approval_required with kind=link asks for the emailed link and posts to /check", async () => {
    const req = makeRequest({
      status: "approval_required",
      challenge: { kind: "link", channel: "email" },
    });
    const posted: unknown[] = [];

    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (
          url.endsWith("/api/sign-in-requests/req-1/check") &&
          init?.method === "POST"
        ) {
          posted.push(JSON.parse(String(init.body)));
          return Response.json(
            makeRequest({ status: "signed_in", outcome: "Signed in." }),
          );
        }
        if (url.endsWith("/api/sign-in-requests/req-1")) {
          return Response.json(req);
        }
        return Response.json({});
      },
    ) as unknown as typeof fetch;

    const view = renderForm();
    await waitFor(() => {
      expect(
        view.getByText("Open the link example.com emailed you"),
      ).toBeTruthy();
    });

    const user = userEvent.setup({ document });
    await user.type(
      view.getByLabelText("Sign-in link"),
      "https://example.com/magic?token=abc",
    );
    fireEvent.click(
      view.getByRole("button", { name: /Open in the agent's browser/i }),
    );

    await waitFor(() => {
      expect(posted.length).toBe(1);
    });
    expect(posted[0]).toEqual({ link: "https://example.com/magic?token=abc" });
  });

  test("approval_required with kind=approve shows phone approval step with I've approved it", async () => {
    const req = makeRequest({
      status: "approval_required",
      challenge: { kind: "approve", channel: null },
    });

    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/api/sign-in-requests/req-1")) {
        return Response.json(req);
      }
      return Response.json({});
    }) as unknown as typeof fetch;

    const view = renderForm();
    await waitFor(() => {
      expect(view.getByText("Approve the sign-in on your phone")).toBeTruthy();
      expect(view.getByText("Waiting for your approval")).toBeTruthy();
      expect(
        view.getByRole("button", { name: /I've approved it/i }),
      ).toBeTruthy();
    });
  });

  test("code_required uses channel-specific wording (email)", async () => {
    const req = makeRequest({
      status: "code_required",
      challenge: { kind: "code", channel: "email" },
    });

    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/api/sign-in-requests/req-1")) {
        return Response.json(req);
      }
      return Response.json({});
    }) as unknown as typeof fetch;

    const view = renderForm();
    await waitFor(() => {
      expect(
        view.getByText("Enter the code example.com emailed you"),
      ).toBeTruthy();
    });
  });

  test("unknown open status never strands user on the password form and offers Take over to finish", async () => {
    const req = makeRequest({
      status: "captcha_required" as SignInRequest["status"],
    });

    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/api/sign-in-requests/req-1")) {
        return Response.json(req);
      }
      return Response.json({});
    }) as unknown as typeof fetch;

    const view = renderForm();
    await waitFor(() => {
      expect(view.getByText("Finish signing in to example.com")).toBeTruthy();
      expect(
        view.getByRole("button", { name: /Take over to finish/i }),
      ).toBeTruthy();
    });
    expect(view.queryByLabelText("Password")).toBeNull();
  });

  test("a server refusal that matches data.outcome is shown only once", async () => {
    let current = makeRequest({ status: "pending", outcome: null });

    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (
          url.endsWith("/api/sign-in-requests/req-1/submit") &&
          init?.method === "POST"
        ) {
          current = makeRequest({
            status: "pending",
            outcome: "Wrong email or password.",
          });
          return Response.json(
            { error: "Wrong email or password." },
            { status: 400 },
          );
        }
        if (url.endsWith("/api/sign-in-requests/req-1")) {
          return Response.json(current);
        }
        return Response.json({});
      },
    ) as unknown as typeof fetch;

    const view = renderForm();
    await waitFor(() => {
      expect(view.getByLabelText("Password")).toBeTruthy();
    });

    const user = userEvent.setup({ document });
    await user.type(view.getByLabelText("Password"), "secret123");
    fireEvent.click(view.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      const alerts = view.getAllByRole("alert");
      expect(alerts.length).toBe(1);
      expect(alerts[0]?.textContent).toBe("Wrong email or password.");
    });
  });
});
