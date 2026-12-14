import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import * as signOutModule from "@/components/app-sidebar/use-sign-out";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * #488: the guest's page on a phone, where the beta cannot be downloaded.
 *
 * A PHONE IS A USER AGENT AND A TOUCH SCREEN, not a narrow window. The four ways the page can offer
 * to carry the link are here — the device's share sheet, a cancelled share, no share sheet at all,
 * and a clipboard that refuses — plus the narrow desktop that must keep the download it has today.
 * The link is always the public download page, and the page still asks the server nothing.
 */

const signOut = mock(() => {});
/*
 * A SPY, NOT `mock.module`: the module mock has no undo, so the next file's real sign-out hook was
 * this stub and its toast could never appear (`sign-out-unfinished`). Restored in `afterAll`.
 */
const useSignOutSpy = spyOn(signOutModule, "useSignOut").mockImplementation(
  (() => ({ pending: false, run: signOut })) as never,
);

const { WaitingAccountPage } = await import(
  "@/components/auth/waiting-account-page"
);

const PHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const EMAIL = "convidado.488@turno.local";
const PT_LINK = "https://turnoagents.com/baixar";
const EN_LINK = "https://turnoagents.com/en/baixar";

const originalFetch = global.fetch;
let requests: string[] = [];
let saved: [string, PropertyDescriptor | undefined][];
let savedWidth: PropertyDescriptor | undefined;
const NAVIGATOR_KEYS = [
  "userAgent",
  "maxTouchPoints",
  "share",
  "clipboard",
] as const;

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  saved = NAVIGATOR_KEYS.map((key) => [
    key,
    Object.getOwnPropertyDescriptor(window.navigator, key),
  ]);
  savedWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
  await i18n.changeLanguage("en");
});

beforeEach(() => {
  requests = [];
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      requests.push(String(input));
      throw new Error("the guest page must not ask the server");
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(async () => {
  cleanup();
  signOut.mockClear();
  global.fetch = originalFetch;
  await i18n.changeLanguage("en");
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(window.navigator, key, descriptor);
    else Reflect.deleteProperty(window.navigator, key);
  }
  if (savedWidth) Object.defineProperty(window, "innerWidth", savedWidth);
});

afterAll(async () => {
  await settleReactWork();
  useSignOutSpy.mockRestore();
  GlobalRegistrator.unregister();
});

function device({
  phone,
  share,
  clipboard,
}: {
  phone: boolean;
  share?: (data: { url: string }) => Promise<void>;
  clipboard?: { writeText: (text: string) => Promise<void> };
}) {
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    value: phone ? PHONE_UA : DESKTOP_UA,
  });
  Object.defineProperty(window.navigator, "maxTouchPoints", {
    configurable: true,
    value: phone ? 5 : 0,
  });
  if (share)
    Object.defineProperty(window.navigator, "share", {
      configurable: true,
      value: share,
    });
  if (clipboard)
    Object.defineProperty(window.navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });
}

function draw() {
  return render(<WaitingAccountPage email={EMAIL} />);
}

test("on a phone the share sheet carries the public link and nothing about the person", async () => {
  const share = mock(async (_data: { url: string }) => {});
  device({ phone: true, share });
  const view = draw();

  expect(
    view.getByRole("heading", { name: "Your account is ready" }),
  ).toBeTruthy();
  expect(
    view.getByText("The beta runs on your computer (Mac or Windows)."),
  ).toBeTruthy();
  for (const step of [
    "Take the link to your computer.",
    "Download and install Turno.",
    "Sign in with this account. The email is shown on this screen.",
  ])
    expect(view.getByText(step)).toBeTruthy();
  expect(view.getByText(EMAIL)).toBeTruthy();

  fireEvent.click(
    view.getByRole("button", { name: "Send the link to my computer" }),
  );
  await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
  expect(share.mock.calls[0]).toEqual([{ url: EN_LINK }]);
  expect(JSON.stringify(share.mock.calls[0])).not.toContain(EMAIL);

  // Sign out and both language names stay on the page.
  expect(view.getByRole("button", { name: "Sign out" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Português (Brasil)" })).toBeTruthy();
  expect(
    (view.getByRole("button", { name: "English" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);

  fireEvent.click(view.getByRole("button", { name: "Sign out" }));
  expect(signOut).toHaveBeenCalledTimes(1);
  expect(requests).toEqual([]);
});

test("cancelling the share sheet is not an error", async () => {
  const share = mock(async (_data: { url: string }) => {
    throw new DOMException("The user cancelled.", "AbortError");
  });
  device({ phone: true, share });
  const view = draw();

  fireEvent.click(
    view.getByRole("button", { name: "Send the link to my computer" }),
  );
  await waitFor(() => expect(share).toHaveBeenCalledTimes(1));

  expect(view.queryByRole("alert")).toBeNull();
  expect(view.queryByLabelText("Beta link")).toBeNull();
  expect(
    view.getByRole("button", { name: "Send the link to my computer" }),
  ).toBeTruthy();
  expect(requests).toEqual([]);
});

test("without a share sheet, copying becomes the primary action", async () => {
  const writeText = mock(async () => {});
  device({ phone: true, clipboard: { writeText } });
  const view = draw();

  expect(
    view.queryByRole("button", { name: "Send the link to my computer" }),
  ).toBeNull();
  const copy = view.getByRole("button", { name: "Copy the link" });
  expect(copy.className).toContain("primario");

  fireEvent.click(copy);
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(EN_LINK));
  expect(view.getByRole("button", { name: "Link copied" })).toBeTruthy();
  expect(view.queryByLabelText("Beta link")).toBeNull();
  expect(requests).toEqual([]);
});

test("a refused copy shows the link so it can be selected", async () => {
  const writeText = mock(async () => {
    throw new Error("the clipboard is not available");
  });
  device({ phone: true, clipboard: { writeText } });
  const view = draw();

  fireEvent.click(view.getByRole("button", { name: "Copy the link" }));
  const field = (await view.findByLabelText("Beta link")) as HTMLInputElement;
  expect(field.readOnly).toBe(true);
  expect(field.value).toBe(EN_LINK);
  expect(view.queryByRole("alert")).toBeNull();

  fireEvent.focus(field);
  expect(field.selectionStart).toBe(0);
  expect(field.selectionEnd).toBe(EN_LINK.length);
  expect(requests).toEqual([]);
});

test("an iPad says it is a Mac, and still cannot run the desktop app", async () => {
  device({ phone: false });
  Object.defineProperty(window.navigator, "maxTouchPoints", {
    configurable: true,
    value: 5,
  });
  const view = draw();

  expect(
    view.getByText("The beta runs on your computer (Mac or Windows)."),
  ).toBeTruthy();
  expect(view.queryByRole("link", { name: "Download Turno" })).toBeNull();
});

test("a narrow desktop window keeps the download", async () => {
  device({ phone: false });
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 390,
  });
  const view = draw();

  expect(
    view.getByText(
      "Open Turno on your computer and sign in with this account.",
    ),
  ).toBeTruthy();
  const download = view.getByRole("link", {
    name: "Download Turno",
  }) as HTMLAnchorElement;
  expect(download.href).toBe(EN_LINK);
  expect(
    view.queryByText("The beta runs on your computer (Mac or Windows)."),
  ).toBeNull();
  expect(
    view.queryByRole("button", { name: "Send the link to my computer" }),
  ).toBeNull();
  expect(view.queryByText("Take the link to your computer.")).toBeNull();
  expect(requests).toEqual([]);
});

test("the link follows the interface language, and switching it updates the page", async () => {
  await i18n.changeLanguage("pt-BR");
  const share = mock(async (_data: { url: string }) => {});
  device({ phone: true, share });
  const view = draw();

  expect(
    view.getByText("A beta roda no seu computador (Mac ou Windows)."),
  ).toBeTruthy();
  fireEvent.click(
    view.getByRole("button", { name: "Enviar o link para o meu computador" }),
  );
  await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
  expect(share.mock.calls[0]).toEqual([{ url: PT_LINK }]);

  fireEvent.click(view.getByRole("button", { name: "English" }));
  await waitFor(() =>
    expect(
      view.getByText("The beta runs on your computer (Mac or Windows)."),
    ).toBeTruthy(),
  );
  fireEvent.click(
    view.getByRole("button", { name: "Send the link to my computer" }),
  );
  await waitFor(() => expect(share).toHaveBeenCalledTimes(2));
  expect(share.mock.calls[1]).toEqual([{ url: EN_LINK }]);
  expect(requests).toEqual([]);
});
