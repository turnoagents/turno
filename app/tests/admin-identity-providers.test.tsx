import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { IdentityProvidersSettings } from "@/components/admin/identity-providers-settings";

/**
 * Admin, Identity providers: submitting the empty form must say what each field needs, beside the
 * field that needs it. Before, the dialog sat unchanged and Add looked broken.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const originalFetch = global.fetch;
let registrations = 0;
afterEach(() => {
  global.fetch = originalFetch;
  registrations = 0;
});

function serving() {
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/auth/sso/register" && init?.method === "POST") {
        registrations += 1;
        return Response.json({});
      }
      if (path === "/api/admin/identity-providers")
        return Response.json({ providers: [] });
      if (path === "/api/admin/enterprise")
        return Response.json({
          capabilities: [],
          settings: {
            ssoRequired: false,
            actionRecording: false,
            inactiveComputerDays: 30,
            modelAllowlist: { enabled: false, models: [] },
            mcpAllowlist: { enabled: false, servers: [] },
            skillSharing: false,
            proactiveDailyRuns: 24,
            modelSelection: false,
          },
          groups: [],
          network: [],
          defaultDestinations: [],
          mcpServers: [],
          builtInModel: null,
          scim: {
            configured: false,
            connectionId: "directory",
            baseUrl: null,
            rotating: false,
          },
          otel: { configured: false },
          actionRecordRetentionDays: 90,
        });
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

test("an empty SAML form says what each field needs, and sends nothing", async () => {
  serving();
  const view = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <IdentityProvidersSettings />
    </QueryClientProvider>,
  );

  const add = await view.findAllByRole("button", {
    name: "Add a provider",
  });
  fireEvent.click(add[0]!);
  const dialog = await view.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));

  for (const message of [
    "Enter a name for this provider.",
    "Enter the email domain it serves.",
    "Enter the issuer address.",
    "Enter the sign-on URL.",
    "Paste the metadata XML.",
  ])
    expect(await within(dialog).findByText(message)).toBeTruthy();
  expect(registrations).toBe(0);

  const name = within(dialog).getByLabelText("Name");
  expect(name.getAttribute("aria-invalid")).toBe("true");
});
