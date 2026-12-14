import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PasswordSignIn } from "@/components/auth/password-sign-in";
import { appConfig } from "@/lib/generated/application-config";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const RESUME = "http://localhost:3010/";

function draw(
  submitSignIn: (
    email: string,
    password: string,
    callbackURL: string,
  ) => Promise<void>,
) {
  const signedIn = mock(() => {});
  const view = render(
    <PasswordSignIn
      onSignedIn={signedIn}
      resumeUrl={RESUME}
      submitSignIn={submitSignIn}
    />,
  );
  return { view, signedIn };
}

test("the empty form offers only sign-in and password recovery, and the button is not held disabled", () => {
  const { view } = draw(async () => {});
  expect(view.getByLabelText("Email")).toBeTruthy();
  expect(view.getByLabelText("Password")).toBeTruthy();
  // #377, D07: a disabled button swallows the click, so pressing Enter on an empty form said
  // nothing at all. It submits, and the missing field is what the form answers with.
  expect(
    (view.getByRole("button", { name: "Sign in" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
  expect(view.queryByText(/create account/i)).toBeNull();
  expect(view.getByText("Forgot password")).toBeTruthy();
});

test("submitting the empty form names the missing field and focuses it", async () => {
  const submit = mock(async () => {});
  const { view, signedIn } = draw(submit);
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });

  await user.click(view.getByRole("button", { name: "Sign in" }));

  expect(submit).not.toHaveBeenCalled();
  expect(signedIn).not.toHaveBeenCalled();
  expect(view.getByText("Enter your email.")).toBeTruthy();
  expect(view.baseElement.ownerDocument.activeElement?.id).toBe(
    view.getByLabelText("Email").id,
  );

  // With the address but no password, the sentence moves to the other field.
  await user.type(view.getByLabelText("Email"), "demo@revenda.local");
  await user.click(view.getByRole("button", { name: "Sign in" }));
  expect(submit).not.toHaveBeenCalled();
  expect(view.queryByText("Enter your email.")).toBeNull();
  expect(view.getByText("Enter your password.")).toBeTruthy();
  expect(view.baseElement.ownerDocument.activeElement?.id).toBe(
    view.getByLabelText("Password").id,
  );

  // Typing clears the message it answers.
  await user.type(view.getByLabelText("Password"), "x");
  expect(view.queryByText("Enter your password.")).toBeNull();
});

test("the password goes to the server once and the button holds while it does", async () => {
  let release: (() => void) | undefined;
  const submit = mock(
    () =>
      new Promise<void>((done) => {
        release = done;
      }),
  );
  const { view, signedIn } = draw(submit);
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });

  await user.type(view.getByLabelText("Email"), "demo@revenda.local");
  await user.type(
    view.getByLabelText("Password"),
    "correct-horse-battery-staple",
  );
  await user.click(view.getByRole("button", { name: "Sign in" }));

  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledWith(
    "demo@revenda.local",
    "correct-horse-battery-staple",
    RESUME,
  );
  expect(
    (view.getByRole("button", { name: "Signing in…" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);

  await user.click(view.getByRole("button", { name: "Signing in…" }));
  expect(submit).toHaveBeenCalledTimes(1);

  release?.();
  await waitFor(() => expect(signedIn).toHaveBeenCalledTimes(1));
});

test("a wrong address or password is one sentence, and the form can be retried", async () => {
  const submit = mock(async () => {
    throw new Error("Wrong email or password.");
  });
  const { view, signedIn } = draw(submit);
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });

  await user.type(view.getByLabelText("Email"), "nobody@revenda.local");
  await user.type(view.getByLabelText("Password"), "not-the-password");
  await user.click(view.getByRole("button", { name: "Sign in" }));

  expect(await view.findByText("Wrong email or password.")).toBeTruthy();
  expect(signedIn).not.toHaveBeenCalled();
  expect(
    (view.getByRole("button", { name: "Sign in" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
});

test("a server that could not be reached says that instead of guessing the password", async () => {
  const { view } = draw(async () => {
    throw new Error(
      "Couldn't reach OpenBot. Check your connection and try again.",
    );
  });
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });

  await user.type(view.getByLabelText("Email"), "demo@revenda.local");
  await user.type(
    view.getByLabelText("Password"),
    "correct-horse-battery-staple",
  );
  await user.click(view.getByRole("button", { name: "Sign in" }));

  // The screen names the product the person bought, not the upstream one.
  expect(
    await view.findByText(
      `Couldn't reach ${appConfig.brand.productName}. Check your connection and try again.`,
    ),
  ).toBeTruthy();
});
