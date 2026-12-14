import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authKeys } from "@/lib/auth/queries";

/*
 * The sign screen in the "Entrada" system (#309): the provider hint the desktop's Google and
 * Microsoft buttons send, which buttons exist, and the create-account view. The Better Auth client
 * is replaced at the module boundary, as `sign-resume.test.tsx` does, and what is pinned is what the
 * screen hands the starters.
 */
type SignInSpy = (
  provider: string,
  start: unknown,
  callbackURL?: string,
  loginHint?: string,
) => Promise<void>;
type SignUpSpy = (
  name: string,
  email: string,
  password: string,
  callbackURL?: string,
) => Promise<void>;
const realAuthClient = { ...(await import("@/lib/auth/client")) };
let signInSpy: SignInSpy = async () => {};
let signUpSpy: SignUpSpy = async () => {};
mock.module("@/lib/auth/client", () => ({
  ...realAuthClient,
  providerName: (provider: string) =>
    provider === "microsoft" ? "Microsoft" : "Google",
  signInWith: (...args: Parameters<SignInSpy>) => signInSpy(...args),
  signInWithEmailDomain: async () => {},
  signInWithPassword: async () => {},
  signUpWithEmail: (...args: Parameters<SignUpSpy>) => signUpSpy(...args),
}));
const { Route } = await import("@/routes/sign");

beforeAll(() => {
  GlobalRegistrator.register();
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL("http://localhost:3010/");
});
afterEach(() => {
  cleanup();
  signInSpy = async () => {};
  signUpSpy = async () => {};
});
afterAll(() => {
  mock.module("@/lib/auth/client", () => realAuthClient);
  GlobalRegistrator.unregister();
});

type Options = {
  providers: string[];
  sso?: boolean;
  ssoRequired?: boolean;
  passwordAuth?: boolean;
  emailSignUp?: boolean;
};

function renderSignScreen(options: Options, search = "") {
  const queryClient = new QueryClient();
  queryClient.setQueryData(authKeys.providers(), {
    sso: false,
    ssoRequired: false,
    passwordAuth: false,
    ...options,
  });
  queryClient.setQueryData(authKeys.currentUser(), null);
  const root = createRootRoute();
  const sign = Route.update({
    id: "/sign",
    path: "/sign",
    getParentRoute: () => root,
  } as never);
  const router = createRouter({
    routeTree: root.addChildren([sign]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [`/sign${search}`] }),
  } as never) as never;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return {
    view,
    user: userEvent.setup({ document: view.container.ownerDocument }),
  };
}

test("the provider hint is kept only for a provider the screen knows, and the mode only for sign-up", () => {
  const validate = Route.options.validateSearch as (s: unknown) => object;
  expect(validate({ provider: "google" })).toEqual({ provider: "google" });
  expect(validate({ provider: "microsoft", mode: "signup" })).toEqual({
    provider: "microsoft",
    mode: "signup",
  });
  expect(validate({ provider: "okta" })).toEqual({});
  expect(validate({ provider: "https://evil.test" })).toEqual({});
  expect(validate({ mode: "anything" })).toEqual({});
});

test("a hinted provider starts at once, once, and carries the authorization back", async () => {
  const asked: Array<{ provider: string; callbackURL?: string }> = [];
  signInSpy = async (provider, _start, callbackURL) => {
    asked.push({ provider, callbackURL });
  };
  const returnTo =
    "/api/auth/oauth2/authorize?client_id=openbot-desktop-oauth&state=s";
  renderSignScreen(
    { providers: ["google", "microsoft"] },
    `?provider=google&returnTo=${encodeURIComponent(returnTo)}`,
  );
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0]).toEqual({
    provider: "google",
    callbackURL: `${window.location.origin}${returnTo}`,
  });
  // It does not start again on a re-render.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(asked).toHaveLength(1);
});

test("a hint for a provider this server has not configured starts nothing", async () => {
  const asked: string[] = [];
  signInSpy = async (provider) => {
    asked.push(provider);
  };
  const { view } = renderSignScreen(
    { providers: ["google"] },
    "?provider=microsoft",
  );
  await view.findByText(/Continue with Google/);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(asked).toEqual([]);
});

test("a hinted start that fails says so and leaves the buttons for another try", async () => {
  signInSpy = async () => {
    throw new Error("Could not start Google sign-in.");
  };
  const { view } = renderSignScreen(
    { providers: ["google"] },
    "?provider=google",
  );
  expect((await view.findByRole("alert")).textContent).toContain(
    "Could not start Google sign-in.",
  );
  const button = (await view.findByText(/Continue with Google/)).closest(
    "button",
  ) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
});

test("a button is drawn only for a provider the server has configured", async () => {
  const { view } = renderSignScreen({ providers: ["google"] });
  await view.findByText(/Continue with Google/);
  expect(view.queryByText(/Continue with Microsoft/)).toBeNull();
});

test("both configured providers get a button, Google's and Microsoft's, in their own look", async () => {
  const { view } = renderSignScreen({ providers: ["google", "microsoft"] });
  const google = (await view.findByText(/Continue with Google/)).closest(
    "button",
  );
  const microsoft = (await view.findByText(/Continue with Microsoft/)).closest(
    "button",
  );
  expect(google?.className).toContain("google");
  expect(microsoft?.className).toContain("microsoft");
});

test("create account is its own view, with the providers and, only where open, the email form", async () => {
  const closed = renderSignScreen({ providers: ["google"] }, "?mode=signup");
  expect(
    (await closed.view.findByRole("heading", { name: "Create account" }))
      .textContent,
  ).toBe("Create account");
  await closed.view.findByText(/Continue with Google/);
  expect(closed.view.queryByLabelText("Name")).toBeNull();
  cleanup();

  const open = renderSignScreen(
    { providers: ["google"], emailSignUp: true },
    "?mode=signup",
  );
  expect(await open.view.findByLabelText("Name")).toBeTruthy();
  expect(await open.view.findByLabelText("Email")).toBeTruthy();
  expect(await open.view.findByLabelText("Password")).toBeTruthy();
});

test("the email sign-up sends the name, the address and the password with the way back", async () => {
  const asked: unknown[][] = [];
  signUpSpy = async (...args) => {
    asked.push(args);
  };
  const { view, user } = renderSignScreen(
    { providers: [], emailSignUp: true },
    "?mode=signup",
  );
  await user.type(await view.findByLabelText("Name"), "Maya Lin");
  await user.type(await view.findByLabelText("Email"), "maya@vinhoria.com.br");
  await user.type(await view.findByLabelText("Password"), "senha-forte-1");
  await user.click(view.getByRole("button", { name: "Create account" }));
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0]).toEqual([
    "Maya Lin",
    "maya@vinhoria.com.br",
    "senha-forte-1",
    window.location.origin,
  ]);
});

test("with no provider and no open sign-up, create account says it is not open instead of drawing a dead form", async () => {
  const { view } = renderSignScreen({ providers: [] }, "?mode=signup");
  expect((await view.findByRole("alert")).textContent).toContain(
    "isn't open yet",
  );
  expect(view.queryByLabelText("Password")).toBeNull();
});

test("the two views link to each other", async () => {
  const { view, user } = renderSignScreen({ providers: ["google"] });
  await user.click(await view.findByRole("button", { name: "Create account" }));
  await view.findByRole("heading", { name: "Create account" });
  await user.click(await view.findByRole("button", { name: "Sign in" }));
  await view.findByRole("heading", { name: /Welcome to/ });
});

test("an invitation link draws the invite sign-up, keeps the token as text and hints the invited address to a provider", async () => {
  const validate = Route.options.validateSearch as (s: unknown) => object;
  expect(validate({ invite: "tok" })).toEqual({ invite: "tok" });
  expect(validate({})).toEqual({});

  const originalFetch = global.fetch;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://localhost").pathname;
      if (path === "/api/auth/invite")
        return Response.json({
          valid: true,
          email: "pessoa@empresa.test",
          expiresAt: "2026-11-25T12:00:00.000Z",
        });
      return Response.json({}, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  try {
    const asked: Array<{ provider: string; loginHint?: string }> = [];
    signInSpy = async (provider, _start, _callbackURL, loginHint) => {
      asked.push({ provider, loginHint });
    };
    const { view, user } = renderSignScreen(
      { providers: ["google"], passwordAuth: true },
      "?invite=tok",
    );
    expect(
      await view.findByText("You've been invited. Create your account below."),
    ).toBeTruthy();
    const email = (await view.findByLabelText("Email")) as HTMLInputElement;
    expect(email.value).toBe("pessoa@empresa.test");
    // No sign-in form beside the invitation: only the way in the invitation allows.
    expect(view.queryByRole("button", { name: "Sign in" })).toBeNull();
    await user.click(
      view.getByRole("button", { name: "Continue with Google" }),
    );
    await waitFor(() =>
      expect(asked).toEqual([
        { provider: "google", loginHint: "pessoa@empresa.test" },
      ]),
    );
  } finally {
    global.fetch = originalFetch;
  }
});
