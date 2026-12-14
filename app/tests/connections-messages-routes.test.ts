import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { isRedirect } from "@tanstack/react-router";
import { Route as Connections } from "@/routes/_authed/_app/connections.index";
import { Route as AdminClientChannels } from "@/routes/_authed/admin/client-channels";
import { Route as PersonalWhatsApp } from "@/routes/_authed/settings/whatsapp";

/**
 * The two old addresses open the tab that replaced them, and the company one keeps the scope it
 * came from. `beforeLoad` is the behaviour, not the source text: a redirect that loses the scope
 * would land an administrator on their own numbers after a link from the admin sidebar.
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});
afterAll(() => {
  GlobalRegistrator.unregister();
});

async function redirectOf(run: () => unknown) {
  try {
    await run();
  } catch (error) {
    if (isRedirect(error)) return error;
    throw error;
  }
  throw new Error("the route did not redirect");
}

test("Settings › Personal WhatsApp opens Conexões › Mensagens", async () => {
  const redirect = await redirectOf(() =>
    PersonalWhatsApp.options.beforeLoad?.({} as never),
  );
  expect(redirect.options.to).toBe("/connections");
  expect((redirect.options as { search?: unknown }).search).toEqual({
    tab: "messages",
  });
});

test("Admin › Client channels opens Empresa in the same tab", async () => {
  const company = await redirectOf(() =>
    AdminClientChannels.options.beforeLoad?.({
      context: {
        queryClient: {
          ensureQueryData: async () => ({
            edition: "team",
            workspaceMode: "company",
          }),
        },
      },
    } as never),
  );
  expect(company.options.to).toBe("/connections");
  expect((company.options as { search?: unknown }).search).toEqual({
    tab: "messages",
    scope: "company",
  });
});

test("a Solo workspace keeps the old admin guard", async () => {
  const solo = await redirectOf(() =>
    AdminClientChannels.options.beforeLoad?.({
      context: {
        queryClient: {
          ensureQueryData: async () => ({
            edition: "personal",
            workspaceMode: "solo",
          }),
        },
      },
    } as never),
  );
  expect(solo.options.to).toBe("/admin");
});

test("only the messages tab and the company scope survive the URL", () => {
  const validate = Connections.options.validateSearch as (
    search: Record<string, unknown>,
  ) => unknown;
  expect(validate({ tab: "messages", scope: "company" })).toEqual({
    tab: "messages",
    scope: "company",
  });
  expect(validate({ tab: "apps", scope: "you" })).toEqual({});
  expect(validate({ tab: ["messages"], scope: ["company"] })).toEqual({});
});
