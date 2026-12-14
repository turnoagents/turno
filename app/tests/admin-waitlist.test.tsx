import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WaitlistSettings } from "@/components/admin/waitlist-settings";
import i18n from "@/i18n";
import {
  type BetaInvite,
  betaInviteStatus,
  type InviteOutcome,
  type WaitlistEntry,
} from "@/lib/beta/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * The Admin screen for the closed beta: who asked for access, and who already holds an invitation.
 *
 * The routes are the server's; this test pins the request each action makes and the states around
 * it — the confirmation before an invitation, the result when the mail leaves or when it cannot,
 * and the two actions on a guest. `POST /api/beta/invites/:email/resend` is the contract agreed for
 * the missing resend route (Atlas, 18/11).
 */

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  await i18n.changeLanguage("en");
});
beforeEach(() => queryClient.clear());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

/*
 * Relative to now: a hardcoded date silently becomes "past" as the calendar moves, and the suite
 * then read a pending invitation as expired.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const future = new Date(Date.now() + 7 * DAY_MS).toISOString();
const past = new Date(Date.now() - 7 * DAY_MS).toISOString();

const entry = (over: Partial<WaitlistEntry> = {}): WaitlistEntry => ({
  id: "w1",
  origin: "site-beta",
  email: "ana@example.com",
  company: null,
  name: null,
  contact: null,
  size: null,
  routine: null,
  whereRuns: null,
  locale: "en",
  profile: null,
  area: null,
  objectives: null,
  aiTools: null,
  channel: null,
  note: null,
  utmSource: null,
  utmMedium: null,
  utmCampaign: null,
  utmContent: null,
  completedAt: null,
  createdAt: "2026-11-18T12:00:00.000Z",
  ...over,
});

const invite = (over: Partial<BetaInvite> = {}): BetaInvite => ({
  email: "ana@example.com",
  invitedBy: "admin@example.com",
  note: "lista de espera: site-beta",
  tokenExpiresAt: future,
  usedAt: null,
  createdAt: "2026-11-18T12:00:00.000Z",
  ...over,
});

type World = {
  waitlist: WaitlistEntry[];
  invites: BetaInvite[];
  emailConfigured: boolean;
  approve?: () => InviteOutcome;
  resend?: () => InviteOutcome;
};

let world: World;
/** Every waitlist read's query string, so the filter test can see what the screen asked for. */
let waitlistReads: string[] = [];
let approveBody: unknown = null;
let resent: string | null = null;
let removed: string | null = null;
const originalFetch = global.fetch;

const sent: InviteOutcome = {
  invite: { email: "ana@example.com", expiresAt: future },
  delivery: { configured: true, sent: true },
};

beforeEach(() => {
  world = {
    waitlist: [entry()],
    invites: [],
    emailConfigured: true,
  };
  waitlistReads = [];
  approveBody = null;
  resent = null;
  removed = null;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const request =
        input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(request.url, "http://localhost");
      if (
        request.method === "GET" &&
        url.pathname === "/api/admin/lista-espera"
      ) {
        waitlistReads.push(url.search);
        return Response.json({ entries: world.waitlist });
      }
      if (
        request.method === "GET" &&
        url.pathname === "/api/admin/beta-invites"
      )
        return Response.json({ invites: world.invites });
      if (request.method === "GET" && url.pathname === "/api/admin/email")
        return Response.json({
          configured: world.emailConfigured,
          transport: world.emailConfigured ? "resend" : "log",
          from: "beta@example.com",
          testDomain: false,
        });
      const approve = /^\/api\/admin\/lista-espera\/([^/]+)\/approve$/.exec(
        url.pathname,
      );
      if (request.method === "POST" && approve?.[1]) {
        approveBody = await request.json();
        return Response.json(world.approve?.() ?? sent, { status: 201 });
      }
      const resend = /^\/api\/beta\/invites\/([^/]+)\/resend$/.exec(
        url.pathname,
      );
      if (request.method === "POST" && resend?.[1]) {
        resent = decodeURIComponent(resend[1]);
        return Response.json(world.resend?.() ?? sent);
      }
      const remove = /^\/api\/admin\/beta-invites\/([^/]+)$/.exec(url.pathname);
      if (request.method === "DELETE" && remove?.[1]) {
        removed = decodeURIComponent(remove[1]);
        return Response.json({ removed: true, invites: [] });
      }
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

function draw() {
  return render(
    <QueryClientProvider client={queryClient}>
      <WaitlistSettings />
    </QueryClientProvider>,
  );
}

async function openGuests(view: ReturnType<typeof draw>) {
  await view.findByText("Invitations");
  return userEvent.setup({ document });
}

test("the waitlist row says address, language, origin and date, and approval asks first", async () => {
  const view = draw();
  expect(await view.findByText("ana@example.com")).toBeTruthy();
  expect(view.getByText("English")).toBeTruthy();
  expect(view.getByText("Site beta")).toBeTruthy();
  expect(view.getByText(/Nov 18, 2026/)).toBeTruthy();

  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "Approve" }));
  const dialog = await view.findByRole("dialog");
  expect(
    within(dialog).getByRole("heading", { name: "Send invite" }),
  ).toBeTruthy();
  expect(
    within(dialog).getByText(/single-use invitation to ana@example.com/),
  ).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "Send invite" }));
  await waitFor(() => expect(approveBody).toEqual({}));
  expect(await within(dialog).findByText("Invite sent")).toBeTruthy();
  expect(
    within(dialog).getByText("Invite sent to ana@example.com."),
  ).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "Done" }));
  expect(await view.findByText("Invite sent to ana@example.com.")).toBeTruthy();
});

test("an entry without an address asks for one and sends it as the override", async () => {
  world.waitlist = [
    entry({
      email: null,
      company: "ACME",
      name: "Rita",
      contact: "rita@acme.com",
      locale: null,
      origin: "empresas-tarde-de-prova",
    }),
  ];
  const view = draw();
  expect(await view.findByText("ACME")).toBeTruthy();
  expect(view.getByText("Bilingual")).toBeTruthy();
  expect(view.getByText("Companies · trial afternoon")).toBeTruthy();

  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "Approve" }));
  const dialog = await view.findByRole("dialog");
  expect(
    within(dialog).getByText(
      "This entry has no email address. Give one to approve it.",
    ),
  ).toBeTruthy();
  await user.type(
    within(dialog).getByLabelText("Email address"),
    "rita@acme.com",
  );
  await user.click(within(dialog).getByRole("button", { name: "Send invite" }));
  await waitFor(() => expect(approveBody).toEqual({ email: "rita@acme.com" }));
});

test("when the mail cannot leave, the result offers the link to copy", async () => {
  world.emailConfigured = false;
  world.approve = () => ({
    invite: { email: "ana@example.com", expiresAt: future },
    delivery: {
      configured: false,
      sent: false,
      link: "https://turno.example/sign?invite=tok",
    },
  });
  const view = draw();
  expect(
    await view.findByText(
      "Email delivery isn't set up. Approving shows a link to copy and send yourself.",
    ),
  ).toBeTruthy();
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "Approve" }));
  const dialog = await view.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "Send invite" }));
  expect(await within(dialog).findByText("Invite ready")).toBeTruthy();
  const link = within(dialog).getByLabelText("Invitation link");
  expect((link as HTMLTextAreaElement).value).toBe(
    "https://turno.example/sign?invite=tok",
  );
  expect(
    within(dialog).getByRole("button", { name: "Copy link" }),
  ).toBeTruthy();
});

test("the guest list names each state, resends a pending invitation and removes one", async () => {
  world.waitlist = [];
  world.invites = [
    invite(),
    invite({ email: "used@example.com", usedAt: "2026-11-18T13:00:00.000Z" }),
    invite({ email: "old@example.com", tokenExpiresAt: past }),
  ];
  const view = draw();
  const user = await openGuests(view);

  expect(await view.findByText("ana@example.com")).toBeTruthy();
  const pendingRow = view
    .getByText("ana@example.com")
    .closest("[data-slot=item]")!;
  expect(within(pendingRow as HTMLElement).getByText("Pending")).toBeTruthy();
  const usedRow = view
    .getByText("used@example.com")
    .closest("[data-slot=item]") as HTMLElement;
  expect(within(usedRow).getByText("Used")).toBeTruthy();
  expect(within(usedRow).queryByRole("button", { name: "Resend" })).toBeNull();
  const oldRow = view
    .getByText("old@example.com")
    .closest("[data-slot=item]") as HTMLElement;
  expect(within(oldRow).getByText("Expired")).toBeTruthy();

  await user.click(
    within(pendingRow as HTMLElement).getByRole("button", { name: "Resend" }),
  );
  const resendDialog = await view.findByRole("dialog");
  await user.click(
    within(resendDialog).getByRole("button", { name: "Resend" }),
  );
  await waitFor(() => expect(resent).toBe("ana@example.com"));
  expect(await within(resendDialog).findByText("Invite sent")).toBeTruthy();
  await user.click(within(resendDialog).getByRole("button", { name: "Done" }));

  // The invitation list refetched when the token changed, so the row is a fresh element.
  const rowAfter = view
    .getByText("ana@example.com")
    .closest("[data-slot=item]") as HTMLElement;
  await user.click(within(rowAfter).getByRole("button", { name: "Remove" }));
  const removeDialog = await view.findByRole("dialog");
  expect(
    within(removeDialog).getByText(
      /Remove ana@example.com from the guest list/,
    ),
  ).toBeTruthy();
  await user.click(
    within(removeDialog).getByRole("button", { name: "Remove" }),
  );
  await waitFor(() => expect(removed).toBe("ana@example.com"));
  expect(
    await view.findByText("ana@example.com was removed from the guest list."),
  ).toBeTruthy();
});

test("an entry that answered the second step shows what it clicked (#615)", async () => {
  world.waitlist = [
    entry({
      profile: "equipe-2-10",
      area: "vendas",
      objectives: ["relatorios", "cobranca"],
      aiTools: ["chatgpt", "claude"],
      channel: "linkedin",
      note: "Quero começar pelos relatórios do mês.\nDepois, cobrança.",
      utmSource: "linkedin",
      utmMedium: "post",
      utmCampaign: "beta",
      utmContent: "li-01-manifesto",
      completedAt: "2026-11-18T12:05:00.000Z",
    }),
  ];
  const view = draw();
  expect(await view.findByText("ana@example.com")).toBeTruthy();
  const row = view
    .getByText("ana@example.com")
    .closest("[data-slot=item]") as HTMLElement;
  const text = row.textContent ?? "";
  expect(text).toContain("A team of 2–10");
  expect(text).toContain("Sales");
  expect(text).toContain("Found us through LinkedIn");
  expect(text).toContain("Wants first: Reports · Billing");
  expect(text).toContain("Already pays for: ChatGPT · Claude");
  expect(text).toContain("Quero começar pelos relatórios do mês.");
  expect(text).toContain("Campaign: linkedin · post · beta · li-01-manifesto");
});

test("a row that only signed up shows none of the second step (#615)", async () => {
  const view = draw();
  expect(await view.findByText("ana@example.com")).toBeTruthy();
  const row = view
    .getByText("ana@example.com")
    .closest("[data-slot=item]") as HTMLElement;
  expect(row.textContent).not.toContain("Wants first");
  expect(row.textContent).not.toContain("Already pays");
  expect(row.textContent).not.toContain("Campaign");
});

test("the filters ask the server for who, which area and which channel (#615)", async () => {
  const view = draw();
  expect(await view.findByText("ana@example.com")).toBeTruthy();
  expect(waitlistReads.at(-1)).toBe("");
  const user = userEvent.setup({ document });

  await user.click(view.getByRole("combobox", { name: "Filter by profile" }));
  await user.click(await view.findByRole("option", { name: "A team of 2–10" }));
  await waitFor(() =>
    expect(waitlistReads.at(-1)).toContain("perfil=equipe-2-10"),
  );

  await user.click(view.getByRole("combobox", { name: "Filter by area" }));
  await user.click(await view.findByRole("option", { name: "Sales" }));
  await waitFor(() => expect(waitlistReads.at(-1)).toContain("area=vendas"));

  await user.click(view.getByRole("combobox", { name: "Filter by channel" }));
  await user.click(await view.findByRole("option", { name: "A referral" }));
  await waitFor(() =>
    expect(waitlistReads.at(-1)).toContain("canal=indicacao"),
  );
  expect(waitlistReads.at(-1)).toContain("perfil=equipe-2-10");
  expect(waitlistReads.at(-1)).toContain("area=vendas");

  // The post is typed, and the screen waits for the typing to stop before asking (#615).
  const post = view.getByRole("textbox", { name: "Filter by post" });
  await user.type(post, "li-01");
  await waitFor(() =>
    expect(waitlistReads.at(-1)).toContain("utm_content=li-01"),
  );

  /*
   * Clearing goes back to the unfiltered read, which the query cache already holds: the screen
   * does not ask again, it draws what it had. What matters is that the filters are off.
   */
  await user.click(view.getByRole("button", { name: "Clear filters" }));
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Clear filters" })).toBeNull(),
  );
  expect(
    view.getByRole("combobox", { name: "Filter by profile" }).textContent,
  ).toContain("Everyone");
  expect(
    view.getByRole("combobox", { name: "Filter by area" }).textContent,
  ).toContain("Every area");
  expect(
    view.getByRole("combobox", { name: "Filter by channel" }).textContent,
  ).toContain("Every channel");
  expect(
    (view.getByRole("textbox", { name: "Filter by post" }) as HTMLInputElement)
      .value,
  ).toBe("");
});

test("no rows under a filter says so, and offers the way back (#615)", async () => {
  world.waitlist = [];
  const view = draw();
  expect(await view.findByText("No one is waiting")).toBeTruthy();
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("combobox", { name: "Filter by profile" }));
  await user.click(await view.findByRole("option", { name: "Just me" }));
  expect(await view.findByText("No one matches these filters")).toBeTruthy();
  expect(
    view.getByText("Clear the filters to see everyone on the list."),
  ).toBeTruthy();
});

test("both lists say what an empty list means", async () => {
  world.waitlist = [];
  world.invites = [];
  const view = draw();
  expect(await view.findByText("No one is waiting")).toBeTruthy();
  expect(
    view.getByText("Requests from the site's beta form show here."),
  ).toBeTruthy();
  await openGuests(view);
  expect(await view.findByText("No invitations yet")).toBeTruthy();
  expect(
    view.getByText(
      "Approve someone from the waitlist, and their invitation shows here.",
    ),
  ).toBeTruthy();
});

test("a used invitation stays used after its token would expire", () => {
  expect(
    betaInviteStatus({
      usedAt: "2026-11-18T13:00:00.000Z",
      tokenExpiresAt: past,
    }),
  ).toBe("used");
  expect(betaInviteStatus({ usedAt: null, tokenExpiresAt: past })).toBe(
    "expired",
  );
  expect(betaInviteStatus({ usedAt: null, tokenExpiresAt: future })).toBe(
    "pending",
  );
  // An address added by hand has no link; the gate reads the address, so it is pending.
  expect(betaInviteStatus({ usedAt: null, tokenExpiresAt: null })).toBe(
    "pending",
  );
});
