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
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { PeopleSettings } from "@/components/admin/people-settings";
import {
  CreatePersonDialog,
  InvitePersonDialog,
} from "@/components/people/person-dialogs";
import { authKeys } from "@/lib/auth/queries";
import type { Invitation } from "@/lib/people/mutations";
import type { Person } from "@/lib/people/queries";
import { peopleKeys } from "@/lib/people/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * The two ways an administrator adds somebody: create a person the identity provider will deliver,
 * or invite them by email. Neither route exists on the server yet; these tests pin the request the
 * screen will make when Nexus adds them, and the success/refusal states around it.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => queryClient.clear());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const created: Person = {
  id: "ana",
  email: "ana@example.com",
  name: "Ana",
  image: null,
  role: "admin",
  providers: [],
  lastSignedInAt: null,
  revoked: false,
  configuredAdmin: false,
};

let sent: unknown = null;
let response: () => Response = () => Response.json({ person: created });
const originalFetch = global.fetch;

beforeEach(() => {
  sent = null;
  response = () => Response.json({ person: created });
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const request =
        input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(request.url, "http://localhost");
      if (request.method === "GET" && url.pathname === "/api/admin/people") {
        return Response.json({ people: [], nextCursor: null });
      }
      if (request.method === "POST" && url.pathname === "/api/admin/people") {
        sent = await request.json();
        return response();
      }
      if (
        request.method === "POST" &&
        url.pathname === "/api/admin/people/invitations"
      ) {
        sent = await request.json();
        return response();
      }
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

function InviteHarness({
  onInvited,
}: {
  onInvited: (sent: Invitation) => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button onClick={() => setOpen(true)} type="button">
        Open invite
      </button>
      <InvitePersonDialog
        onInvited={onInvited}
        onOpenChange={setOpen}
        open={open}
      />
    </>
  );
}

function drawCreate(onCreated = mock(() => {})) {
  return render(
    <QueryClientProvider client={queryClient}>
      <CreatePersonDialog onCreated={onCreated} onOpenChange={() => {}} open />
    </QueryClientProvider>,
  );
}

test("creating sends the name, address and role, then says who was created", async () => {
  const onCreated = mock(() => {});
  const view = drawCreate(onCreated);
  const user = userEvent.setup({ document });
  await user.type(view.getByLabelText("Name"), "Ana");
  await user.type(view.getByLabelText("Email"), "ana@example.com");
  await user.click(view.getByRole("switch", { name: "Administrator" }));
  fireEvent.submit(
    view.getByRole("dialog").querySelector("form") as HTMLFormElement,
  );

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created));
  expect(sent).toEqual({
    name: "Ana",
    email: "ana@example.com",
    role: "admin",
  });
});

test("an invitation sends the address and role", async () => {
  const invitation: Invitation = {
    id: "invite-1",
    email: "bia@example.com",
    role: "user",
    expiresAt: "2026-11-20T00:00:00.000Z",
    acceptUrl: "https://openbot.example/accept/invite-1",
  };
  response = () => Response.json({ invitation });
  const onInvited = mock(() => {});
  const view = render(
    <QueryClientProvider client={queryClient}>
      <InviteHarness onInvited={onInvited} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  await user.type(view.getByLabelText("Email"), "bia@example.com");
  fireEvent.submit(
    view.getByRole("dialog").querySelector("form") as HTMLFormElement,
  );

  await waitFor(() => expect(onInvited).toHaveBeenCalledWith(invitation));
  expect(sent).toEqual({ email: "bia@example.com", role: "user" });
  expect(view.getByDisplayValue(invitation.acceptUrl)).toBeTruthy();
  expect(
    view.getByText(
      "Send this link to the person. It is valid for 7 days and can be used only once.",
    ),
  ).toBeTruthy();

  const clipboard = mock(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: clipboard },
  });
  fireEvent.click(view.getByRole("button", { name: "Copy link" }));
  await waitFor(() =>
    expect(view.getByRole("button", { name: "Copied" })).toBeTruthy(),
  );
  expect(clipboard).toHaveBeenCalledWith(invitation.acceptUrl);
});

function seedPeoplePage(peopleProvisioning: boolean) {
  queryClient.setQueryData(authKeys.providers(), {
    providers: [],
    sso: false,
    ssoRequired: false,
    passwordAuth: false,
    peopleProvisioning,
  });
  queryClient.setQueryData(peopleKeys.list(""), {
    pages: [{ people: [], nextCursor: null }],
    pageParams: [""],
  } as never);
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "admin",
    email: "admin@example.com",
    name: "Admin",
    role: "admin",
    onboarding: { step: 0, completedAt: "2026-01-01T00:00:00.000Z" },
  } as never);
}

test("the People page opens the create dialog and shows the created person", async () => {
  seedPeoplePage(true);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <PeopleSettings />
    </QueryClientProvider>,
  );
  await view.findByText("Nobody is here yet");
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: "Create" }));
  const dialog = await view.findByRole("dialog");
  await userEvent
    .setup({ document })
    .type(within(dialog).getByLabelText("Name"), "Ana");
  await userEvent
    .setup({ document })
    .type(within(dialog).getByLabelText("Email"), "ana@example.com");
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  expect(await view.findByText("Ana was created.")).toBeTruthy();
});

test("without peopleProvisioning the page stays as it was: no actions, no promise, no error", async () => {
  seedPeoplePage(false);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <PeopleSettings />
    </QueryClientProvider>,
  );
  await view.findByText("Nobody is here yet");
  expect(view.queryByRole("button", { name: "Create" })).toBeNull();
  expect(view.queryByRole("button", { name: "Invite" })).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
});

test("removing access asks first, and sends nothing until confirmed", async () => {
  const person: Person = {
    ...created,
    id: "person-1",
    name: "Sam Ortiz",
    email: "sam@example.com",
    revoked: false,
  };
  seedPeoplePage(false);
  queryClient.setQueryData(peopleKeys.list(""), {
    pages: [{ people: [person], nextCursor: null }],
    pageParams: [""],
  } as never);

  let access: unknown = null;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const request =
        input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(request.url, "http://localhost");
      if (request.method === "GET" && url.pathname === "/api/admin/people")
        return Response.json({ people: [person], nextCursor: null });
      if (
        request.method === "POST" &&
        url.pathname === "/api/admin/people/person-1/access"
      ) {
        access = await request.json();
        return Response.json({ person: { ...person, revoked: true } });
      }
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );

  const view = render(
    <QueryClientProvider client={queryClient}>
      <PeopleSettings />
    </QueryClientProvider>,
  );
  await view.findByText("Sam Ortiz");
  fireEvent.click(
    view.getByRole("button", { name: "More actions for Sam Ortiz" }),
  );
  fireEvent.click(await view.findByRole("menuitem", { name: "Remove access" }));

  const dialog = await view.findByRole("dialog");
  expect(dialog.textContent).toContain("Remove access for Sam Ortiz?");
  expect(access).toBeNull();

  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(access).toEqual({ revoked: true }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
});

test("a refusal stays in the dialog, in the server's words", async () => {
  response = () =>
    Response.json({ error: "That address is already here." }, { status: 409 });
  const view = drawCreate();
  const user = userEvent.setup({ document });
  await user.type(view.getByLabelText("Name"), "Ana");
  await user.type(view.getByLabelText("Email"), "ana@example.com");
  fireEvent.submit(
    view.getByRole("dialog").querySelector("form") as HTMLFormElement,
  );

  expect(await view.findByText("That address is already here.")).toBeTruthy();
  expect(view.getByRole("button", { name: "Create" })).toBeTruthy();
});
