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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PasswordForm, PasswordRow } from "@/components/settings/password";
import {
  changePassword,
  NO_PASSWORD_ACCOUNT,
  PASSWORD_TOO_SHORT,
  WRONG_CURRENT_PASSWORD,
} from "@/lib/auth/client";
import { authKeys } from "@/lib/auth/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * The account password: where the row appears, what the form sends, and the sentences a refusal is
 * said in. Better Auth's `/change-password` route is the one that already exists.
 */

beforeAll(() => GlobalRegistrator.register());
beforeEach(() => queryClient.clear());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("the password form sends the current and the new password once", async () => {
  const submit = mock(async () => {});
  const changed = mock(() => {});
  const view = render(
    <PasswordForm onChanged={changed} submitChange={submit} />,
  );
  const user = userEvent.setup({ document });
  await user.type(view.getByLabelText("Current password"), "old-password");
  await user.type(view.getByLabelText("New password"), "new-password");
  await user.type(view.getByLabelText("Confirm new password"), "new-password");
  await user.click(view.getByRole("button", { name: "Change password" }));

  await waitFor(() =>
    expect(submit).toHaveBeenCalledWith("old-password", "new-password"),
  );
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
});

test("a confirmation that does not match is refused before the server", async () => {
  const submit = mock(async () => {});
  const view = render(<PasswordForm submitChange={submit} />);
  const user = userEvent.setup({ document });
  await user.type(view.getByLabelText("Current password"), "old-password");
  await user.type(view.getByLabelText("New password"), "new-password");
  await user.type(
    view.getByLabelText("Confirm new password"),
    "other-password",
  );
  await user.click(view.getByRole("button", { name: "Change password" }));

  expect(await view.findByText("The new passwords do not match.")).toBeTruthy();
  expect(submit).not.toHaveBeenCalled();
});

test("a refused current password is said in the screen's words", async () => {
  const submit = mock(async () => {
    throw new Error(WRONG_CURRENT_PASSWORD);
  });
  const view = render(<PasswordForm submitChange={submit} />);
  const user = userEvent.setup({ document });
  await user.type(view.getByLabelText("Current password"), "wrong");
  await user.type(view.getByLabelText("New password"), "new-password");
  await user.type(view.getByLabelText("Confirm new password"), "new-password");
  await user.click(view.getByRole("button", { name: "Change password" }));

  expect(await view.findByText(WRONG_CURRENT_PASSWORD)).toBeTruthy();
});

test("changing a password signs the other sessions out", async () => {
  const start = mock(async () => ({}));
  await changePassword("old-password", "new-password", start);
  expect(start).toHaveBeenCalledWith({
    currentPassword: "old-password",
    newPassword: "new-password",
    revokeOtherSessions: true,
  });
});

test("the auth client maps Better Auth's refusals to the same sentences", async () => {
  await expect(
    changePassword("old", "new-password", async () => ({
      error: { code: "INVALID_PASSWORD" },
    })),
  ).rejects.toThrow(WRONG_CURRENT_PASSWORD);
  await expect(
    changePassword("old", "new-password", async () => ({
      error: { code: "CREDENTIAL_ACCOUNT_NOT_FOUND" },
    })),
  ).rejects.toThrow(NO_PASSWORD_ACCOUNT);
  await expect(
    changePassword("old", "new-password", async () => ({
      error: { code: "PASSWORD_TOO_SHORT" },
    })),
  ).rejects.toThrow(PASSWORD_TOO_SHORT);
});

test("the row is offered only where a password is the way in", async () => {
  queryClient.setQueryData(authKeys.providers(), {
    providers: [],
    sso: false,
    ssoRequired: false,
    passwordAuth: false,
    peopleProvisioning: false,
  });
  const hidden = render(
    <QueryClientProvider client={queryClient}>
      <PasswordRow />
    </QueryClientProvider>,
  );
  expect(hidden.queryByRole("button", { name: /^Password/ })).toBeNull();
  hidden.unmount();

  queryClient.setQueryData(authKeys.providers(), {
    providers: [],
    sso: false,
    ssoRequired: false,
    passwordAuth: true,
    peopleProvisioning: false,
  });
  const shown = render(
    <QueryClientProvider client={queryClient}>
      <PasswordRow />
    </QueryClientProvider>,
  );
  const row = await shown.findByRole("button", { name: /^Password/ });
  await userEvent.setup({ document }).click(row);
  expect(await shown.findByRole("dialog")).toBeTruthy();
});

test("a changed password closes the dialog and confirms on the row", async () => {
  queryClient.setQueryData(authKeys.providers(), {
    providers: [],
    sso: false,
    ssoRequired: false,
    passwordAuth: true,
    peopleProvisioning: false,
  });
  const submit = mock(async () => {});
  const view = render(
    <QueryClientProvider client={queryClient}>
      <PasswordRow submitChange={submit} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("button", { name: /^Password/ }));
  const dialog = await view.findByRole("dialog");
  await user.type(
    within(dialog).getByLabelText("Current password"),
    "old-password",
  );
  await user.type(
    within(dialog).getByLabelText("New password", { exact: true }),
    "new-password",
  );
  await user.type(
    within(dialog).getByLabelText("Confirm new password"),
    "new-password",
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Change password" }),
  );

  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(submit).toHaveBeenCalledWith("old-password", "new-password");
  expect(view.getByRole("status").textContent).toBe(
    "Your password has been changed.",
  );
});
