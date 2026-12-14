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
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { AboutSettingsPage } from "@/components/settings/about-settings-page";
import { ActivitySettingsPage } from "@/components/settings/activity-settings-page";
import {
  AiSettingsPage,
  ImportSettingsPage,
  UsageSettingsPage,
} from "@/components/settings/ai-settings-page";
import {
  ApprovalsSettingsPage,
  CompanyRulesSettingsPage,
} from "@/components/settings/approvals-settings-page";
import { BillingSettingsPage } from "@/components/settings/billing-settings-page";
import { CompanyOverviewPage } from "@/components/settings/company-overview-page";
import {
  ComputerSettingsPage,
  PhoneSettingsPage,
} from "@/components/settings/computer-settings-page";
import { PasswordsSettingsPage } from "@/components/settings/credentials-settings-page";
import {
  MemorySettingsPage,
  SkillsSettingsPage,
} from "@/components/settings/memory-settings-page";
import {
  InvitationsSettingsPage,
  PeopleSettingsPage,
  PermissionsSettingsPage,
  SsoSettingsPage,
} from "@/components/settings/people-access-settings-page";
import {
  AppearanceSettingsPage,
  NotificationsSettingsPage,
  ProfileSettings,
} from "@/components/settings/profile-settings";
import {
  SettingsMenu,
  SettingsMenuSearch,
} from "@/components/settings/settings-menu";
import {
  filterSettingsPages,
  OLD_SETTINGS_ROUTES,
  resolveLegacySettingsRedirect,
  SETTINGS_GROUPS,
  SETTINGS_PAGES,
  visibleSettingsPages,
} from "@/components/settings/settings-pages";
import { ThemeProvider } from "@/components/theme-provider";
import i18n from "@/i18n";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { businessLinks } from "@/lib/openbot-for-business";
import { setupKeys } from "@/lib/setup/queries";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { settleReactWork } from "./settle-react-work";

/**
 * #845: flat-menu Settings template tests (CEO 14/12).
 *
 * Covers the 8 required invariants:
 * 1. Menu groups and exact item order for member, company admin, personal edition, and desktop vs web.
 * 2. Zero `settings-tabs` and zero `settings-scope` across Settings pages.
 * 3. Legacy routes (OLD_SETTINGS_ROUTES + `?tab=` / `?scope=`) resolve to the canonical item + `#section`.
 * 4. Company admins see the `#empresa` ("Da empresa") section in all 7 dual-scope pages; members do not.
 * 5. Profile uses `SettingsSection`, `SettingsCard`, `SettingsRow` and saves the person's name.
 * 6. Plan and billing renders `SettingsEmpty` and links to `businessLinks(...)`.
 * 7. Search finds "Computador" via "navegador" and "Plano e cobrança" via "fatura".
 */

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  await i18n.changeLanguage("pt-BR");
});

afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
const sharedDefaults = queryClient.getDefaultOptions();

let mockRole: "admin" | "member" = "admin";
let mockEdition: "personal" | "team" = "team";
let mockWorkspaceMode: "solo" | "company" = "company";
let savedNamePayload: string | null = null;

beforeEach(() => {
  mockRole = "admin";
  mockEdition = "team";
  mockWorkspaceMode = "company";
  savedNamePayload = null;
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...sharedDefaults,
    queries: { ...sharedDefaults.queries, retry: false },
    mutations: { ...sharedDefaults.mutations, retry: false },
  });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input);
      if (
        path.startsWith("/api/me") &&
        (init?.method === "PATCH" || init?.method === "PUT")
      ) {
        const body = JSON.parse(String(init.body ?? "{}"));
        savedNamePayload = body.name ?? null;
        return Response.json({
          user: {
            id: "ada",
            email: "ada@example.com",
            name: body.name ?? "Ada",
            role: mockRole,
            hasPassword: true,
          },
        });
      }
      if (path === "/api/me") {
        return Response.json({
          user: {
            id: "ada",
            email: "ada@example.com",
            name: "Ada",
            role: mockRole,
            hasPassword: true,
          },
        });
      }
      if (path === "/api/capabilities") {
        return Response.json({
          edition: mockEdition,
          workspaceMode: mockWorkspaceMode,
          localEvaluation: false,
        });
      }
      if (
        path === "/api/me/model-accounts" ||
        path === "/api/admin/model-accounts"
      ) {
        return Response.json({ accounts: [], strategies: {} });
      }
      if (path.endsWith("/providers")) {
        return Response.json({ providers: [] });
      }
      if (path.includes("/models")) {
        return Response.json({
          models: [],
          defaultModel: null,
          allowedModels: [],
        });
      }
      if (path === "/api/me/instructions") {
        return Response.json({ instructions: "" });
      }
      if (path === "/api/setup") {
        return Response.json({ checklist: { audience: mockRole, rows: [] } });
      }
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(sharedDefaults);
});

function renderSettingsRoute(path: string, Component: () => React.ReactNode) {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const settingsRoute = createRoute({
    path: "/settings",
    getParentRoute: () => rootRoute,
    component: Outlet,
  });
  const pageRoute = createRoute({
    path,
    getParentRoute: () => settingsRoute,
    component: Component,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([settingsRoute.addChildren([pageRoute])]),
    history: createMemoryHistory({ initialEntries: [`/settings/${path}`] }),
    context: { queryClient },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router as never} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

// ---------------------------------------------------------------------------
// 1. Menu groups and item order (member, company admin, personal, desktop vs web)
// ---------------------------------------------------------------------------

test("1. menu groups and exact item order for member, company admin, and personal edition", () => {
  expect(SETTINGS_GROUPS.map((g) => g.id)).toEqual([
    "you",
    "agents",
    "devices",
    "turno",
    "company",
  ]);
  expect(SETTINGS_PAGES).toHaveLength(21);

  const memberIds = visibleSettingsPages({
    edition: "team",
    admin: false,
    totalCompany: true,
  }).map((p) => p.id);
  expect(memberIds).toEqual([
    "profile",
    "appearance",
    "notifications",
    "ai",
    "usage",
    "approvals",
    "memory",
    "phone",
    "computer",
    "passwords",
    "import",
    "billing",
    "about",
  ]);

  const adminIds = visibleSettingsPages({
    edition: "team",
    admin: true,
    totalCompany: true,
  }).map((p) => p.id);
  expect(adminIds).toEqual([
    "profile",
    "appearance",
    "notifications",
    "ai",
    "usage",
    "approvals",
    "memory",
    "skills",
    "phone",
    "computer",
    "passwords",
    "import",
    "billing",
    "activity",
    "about",
    "company",
    "people",
    "invitations",
    "permissions",
    "sso",
    "company-rules",
  ]);

  const personalIds = visibleSettingsPages({
    edition: "personal",
    admin: true,
    totalCompany: false,
  }).map((p) => p.id);
  expect(personalIds).toEqual([
    "profile",
    "appearance",
    "notifications",
    "ai",
    "usage",
    "approvals",
    "memory",
    "skills",
    "phone",
    "computer",
    "passwords",
    "import",
    "billing",
    "activity",
    "about",
  ]);

  // A team administrator in a Solo workspace keeps the team Activity trail, has no company group,
  // and no Skills item (Skills is personal-edition or company-workspace only).
  const teamSoloAdminIds = visibleSettingsPages({
    edition: "team",
    admin: true,
    totalCompany: false,
  }).map((p) => p.id);
  expect(teamSoloAdminIds).toContain("activity");
  expect(teamSoloAdminIds).not.toContain("skills");
  expect(teamSoloAdminIds).not.toContain("company");
});

test("1b. Computer page shows #este-computador only in the desktop app", async () => {
  // Non-desktop: no #este-computador section.
  const webView = renderSettingsRoute("computer", ComputerSettingsPage);
  expect(
    await webView.findByRole("heading", { name: "Computador" }),
  ).toBeTruthy();
  expect(webView.container.querySelector("#este-computador")).toBeNull();
  cleanup();

  // Desktop (__TAURI_INTERNALS__ with invoke + transformCallback): #este-computador renders.
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async () => null,
    transformCallback: () => 0,
  };
  const desktopView = renderSettingsRoute("computer", ComputerSettingsPage);
  expect(
    await desktopView.findByRole("heading", { name: "Computador" }),
  ).toBeTruthy();
  expect(
    desktopView.container.querySelector("#este-computador"),
  ).not.toBeNull();
});

test("1c. the menu draws groups and items in table order for member, company admin, and personal edition", async () => {
  queryClient.setDefaultOptions({
    ...sharedDefaults,
    queries: {
      ...sharedDefaults.queries,
      retry: false,
      staleTime: Number.POSITIVE_INFINITY,
    },
  });
  function renderMenu() {
    const rootRoute = createRootRouteWithContext<RouterContext>()({
      component: () => <SettingsMenu />,
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/settings/profile"] }),
      context: { queryClient },
    });
    return render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
  }
  const readGroups = (nav: HTMLElement) =>
    [...nav.querySelectorAll("[data-group]")].map((section) => ({
      label: section.querySelector("h2")?.textContent ?? "",
      items: [...section.querySelectorAll("a")].map(
        (link) => link.textContent?.trim() ?? "",
      ),
    }));

  // A regular member of a team company: no Skills, no Activity, no Company group.
  queryClient.clear();
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "ada",
    email: "ada@example.com",
    name: "Ada",
    role: "user",
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    workspaceMode: "company",
  });
  const memberView = renderMenu();
  const memberNav = await memberView.findByRole("navigation", {
    name: "Configurações",
  });
  expect(readGroups(memberNav)).toEqual([
    { label: "Você", items: ["Perfil", "Aparência", "Notificações"] },
    {
      label: "Agentes",
      items: ["Contas de IA", "Uso e gastos", "Aprovações", "Memória"],
    },
    {
      label: "Aparelhos e acesso",
      items: ["Celular", "Computador", "Senhas e logins", "Importar"],
    },
    {
      label: "Turno",
      items: ["Plano e cobrança", "Sobre o Turno"],
    },
  ]);
  cleanup();

  // Company administrator: all 21 items, Company group last, setup count on Overview.
  queryClient.clear();
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "ada",
    email: "ada@example.com",
    name: "Ada",
    role: "admin",
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    workspaceMode: "company",
  });
  queryClient.setQueryData(setupKeys.checklist(), {
    audience: "admin",
    rows: [
      { id: "model", status: "needs_setup", fix: "add-model" },
      { id: "computer", status: "needs_setup", fix: "install-computer" },
    ],
  });
  const adminView = renderMenu();
  const adminNav = await adminView.findByRole("navigation", {
    name: "Configurações",
  });
  expect(readGroups(adminNav)).toEqual([
    { label: "Você", items: ["Perfil", "Aparência", "Notificações"] },
    {
      label: "Agentes",
      items: [
        "Contas de IA",
        "Uso e gastos",
        "Aprovações",
        "Memória",
        "Habilidades",
      ],
    },
    {
      label: "Aparelhos e acesso",
      items: ["Celular", "Computador", "Senhas e logins", "Importar"],
    },
    {
      label: "Turno",
      items: ["Plano e cobrança", "Atividade", "Sobre o Turno"],
    },
    {
      label: "Empresa",
      items: [
        "Visão geral2",
        "Pessoas",
        "Convites",
        "Permissões",
        "Login único",
        "Regras da empresa",
      ],
    },
  ]);
  const overview = within(adminNav).getByRole("link", { name: "Visão geral" });
  expect(overview.textContent).toBe("Visão geral2");
  expect(
    within(adminNav).getByRole("link", { name: "Perfil" }).textContent,
  ).toBe("Perfil");
  cleanup();

  // Personal edition: Skills and Activity are personal items; no Company group.
  queryClient.clear();
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "ada",
    email: "ada@example.com",
    name: "Ada",
    role: "admin",
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "personal",
    workspaceMode: "solo",
  });
  const personalView = renderMenu();
  const personalNav = await personalView.findByRole("navigation", {
    name: "Configurações",
  });
  expect(readGroups(personalNav)).toEqual([
    { label: "Você", items: ["Perfil", "Aparência", "Notificações"] },
    {
      label: "Agentes",
      items: [
        "Contas de IA",
        "Uso e gastos",
        "Aprovações",
        "Memória",
        "Habilidades",
      ],
    },
    {
      label: "Aparelhos e acesso",
      items: ["Celular", "Computador", "Senhas e logins", "Importar"],
    },
    {
      label: "Turno",
      items: ["Plano e cobrança", "Atividade", "Sobre o Turno"],
    },
  ]);
});

// ---------------------------------------------------------------------------
// 2. No page renders settings-tabs or settings-scope
// ---------------------------------------------------------------------------

test("2. no Settings page renders settings-tabs or settings-scope", async () => {
  const pages: Array<[string, () => React.ReactNode, string]> = [
    ["profile", ProfileSettings, "Perfil"],
    ["appearance", AppearanceSettingsPage, "Aparência"],
    ["notifications", NotificationsSettingsPage, "Notificações"],
    ["ai", AiSettingsPage, "Contas de IA"],
    ["usage", UsageSettingsPage, "Uso e gastos"],
    ["approvals", ApprovalsSettingsPage, "Aprovações"],
    ["memory", MemorySettingsPage, "Memória"],
    ["skills", SkillsSettingsPage, "Habilidades"],
    ["phone", PhoneSettingsPage, "Celular"],
    ["computer", ComputerSettingsPage, "Computador"],
    ["passwords", PasswordsSettingsPage, "Senhas e logins"],
    ["import", ImportSettingsPage, "Importar"],
    ["billing", BillingSettingsPage, "Plano e cobrança"],
    ["activity", ActivitySettingsPage, "Atividade"],
    ["about", AboutSettingsPage, "Sobre o Turno"],
    ["company", CompanyOverviewPage, "Visão geral"],
    ["people", PeopleSettingsPage, "Pessoas"],
    ["invitations", InvitationsSettingsPage, "Convites"],
    ["permissions", PermissionsSettingsPage, "Permissões"],
    ["sso", SsoSettingsPage, "Login único"],
    ["company-rules", CompanyRulesSettingsPage, "Regras da empresa"],
  ];

  for (const [path, Component, heading] of pages) {
    const view = renderSettingsRoute(path, Component);
    expect(
      await view.findByRole("heading", { level: 1, name: heading }),
    ).toBeTruthy();
    expect(
      view.container.querySelector('[data-slot="settings-tabs"]'),
    ).toBeNull();
    expect(
      view.container.querySelector('[data-slot="settings-scope"]'),
    ).toBeNull();
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// 3. Legacy routes (OLD_SETTINGS_ROUTES + ?tab= / ?scope=) redirect cleanly
// ---------------------------------------------------------------------------

test("3. every old route and ?tab=/?scope= combination resolves to the right item and #section", () => {
  for (const entry of OLD_SETTINGS_ROUTES) {
    const resolved = resolveLegacySettingsRedirect(entry.from);
    expect(resolved?.to).toBe(entry.to);
    expect(resolved?.hash).toBe(entry.hash);
  }

  const queryCases: Array<
    [string, Record<string, unknown>, { to: string; hash?: string }]
  > = [
    ["/settings/profile", { tab: "aparencia" }, { to: "/settings/appearance" }],
    [
      "/settings/profile",
      { tab: "notificacoes" },
      { to: "/settings/notifications" },
    ],
    ["/settings/ai", { tab: "uso" }, { to: "/settings/usage" }],
    [
      "/settings/ai",
      { tab: "uso", scope: "company" },
      { to: "/settings/usage", hash: "empresa" },
    ],
    [
      "/settings/ai",
      { tab: "precos" },
      { to: "/settings/usage", hash: "empresa" },
    ],
    ["/settings/ai", { tab: "importar" }, { to: "/settings/import" }],
    [
      "/settings/ai",
      { scope: "company" },
      { to: "/settings/ai", hash: "empresa" },
    ],
    [
      "/settings/approvals",
      { scope: "company", tab: "limites" },
      { to: "/settings/company-rules", hash: "limites" },
    ],
    [
      "/settings/approvals",
      { scope: "company", tab: "acompanhamentos" },
      { to: "/settings/company-rules", hash: "acompanhamentos" },
    ],
    [
      "/settings/memory",
      { tab: "habilidades", scope: "company" },
      { to: "/settings/skills", hash: "empresa" },
    ],
    [
      "/settings/memory",
      { scope: "company" },
      { to: "/settings/memory", hash: "empresa" },
    ],
    ["/settings/computer", { tab: "celular" }, { to: "/settings/phone" }],
    [
      "/settings/computer",
      { tab: "navegadores" },
      { to: "/settings/computer", hash: "navegadores" },
    ],
    [
      "/settings/computer",
      { scope: "company" },
      { to: "/settings/computer", hash: "empresa" },
    ],
    [
      "/settings/credentials",
      { tab: "chaves" },
      { to: "/settings/passwords", hash: "chaves" },
    ],
    [
      "/settings/credentials",
      { scope: "company" },
      { to: "/settings/passwords", hash: "empresa" },
    ],
    [
      "/settings/activity",
      { tab: "gravacao" },
      { to: "/settings/activity", hash: "gravacao" },
    ],
    [
      "/settings/activity",
      { scope: "company" },
      { to: "/settings/activity", hash: "empresa" },
    ],
    [
      "/settings/about",
      { tab: "desenvolvimento" },
      { to: "/settings/about", hash: "desenvolvimento" },
    ],
    [
      "/settings/company",
      { tab: "configuracao" },
      { to: "/settings/company", hash: "configuracao" },
    ],
    ["/settings/people", { tab: "lista" }, { to: "/settings/invitations" }],
    [
      "/settings/people",
      { tab: "permissoes" },
      { to: "/settings/permissions" },
    ],
    ["/settings/people", { tab: "login" }, { to: "/settings/sso" }],
  ];

  for (const [pathname, search, expected] of queryCases) {
    const resolved = resolveLegacySettingsRedirect(pathname, search);
    expect(resolved?.to).toBe(expected.to);
    expect(resolved?.hash).toBe(expected.hash);
  }
});

test("3b. every old tab and scope combination resolves to the right item and section", () => {
  const cases: Array<
    [string, Record<string, unknown>, { to: string; hash?: string }]
  > = [
    [
      "/settings/profile",
      { tab: "perfil" },
      { to: "/settings/profile", hash: "perfil" },
    ],
    ["/settings/profile", { tab: "aparencia" }, { to: "/settings/appearance" }],
    [
      "/settings/profile",
      { tab: "notificacoes" },
      { to: "/settings/notifications" },
    ],
    ["/settings/ai", { tab: "contas" }, { to: "/settings/ai", hash: "contas" }],
    ["/settings/ai", { tab: "uso" }, { to: "/settings/usage" }],
    [
      "/settings/ai",
      { tab: "uso", scope: "company" },
      { to: "/settings/usage", hash: "empresa" },
    ],
    ["/settings/ai", { tab: "importar" }, { to: "/settings/import" }],
    [
      "/settings/ai",
      { tab: "modelos" },
      { to: "/settings/ai", hash: "empresa" },
    ],
    [
      "/settings/ai",
      { tab: "contas", scope: "company" },
      { to: "/settings/ai", hash: "empresa" },
    ],
    [
      "/settings/ai",
      { tab: "precos" },
      { to: "/settings/usage", hash: "empresa" },
    ],
    [
      "/settings/approvals",
      { tab: "aprovacoes" },
      { to: "/settings/approvals", hash: "aprovacoes" },
    ],
    [
      "/settings/approvals",
      { tab: "aprovacoes", scope: "company" },
      { to: "/settings/company-rules", hash: "aprovacoes" },
    ],
    [
      "/settings/approvals",
      { tab: "limites" },
      { to: "/settings/company-rules", hash: "limites" },
    ],
    [
      "/settings/approvals",
      { tab: "limites", scope: "company" },
      { to: "/settings/company-rules", hash: "limites" },
    ],
    [
      "/settings/approvals",
      { tab: "acompanhamentos", scope: "company" },
      { to: "/settings/company-rules", hash: "acompanhamentos" },
    ],
    [
      "/settings/memory",
      { tab: "aprendizado" },
      { to: "/settings/memory", hash: "aprendizado" },
    ],
    ["/settings/memory", { tab: "habilidades" }, { to: "/settings/skills" }],
    [
      "/settings/memory",
      { tab: "habilidades", scope: "company" },
      { to: "/settings/skills", hash: "empresa" },
    ],
    [
      "/settings/memory",
      { tab: "componentes" },
      { to: "/settings/skills", hash: "empresa" },
    ],
    [
      "/settings/memory",
      { tab: "aprendizado", scope: "company" },
      { to: "/settings/memory", hash: "empresa" },
    ],
    [
      "/settings/computer",
      { tab: "este-computador" },
      { to: "/settings/computer", hash: "este-computador" },
    ],
    ["/settings/computer", { tab: "celular" }, { to: "/settings/phone" }],
    [
      "/settings/computer",
      { tab: "pastas" },
      { to: "/settings/computer", hash: "pastas" },
    ],
    [
      "/settings/computer",
      { tab: "navegadores" },
      { to: "/settings/computer", hash: "navegadores" },
    ],
    [
      "/settings/computer",
      { tab: "agentes" },
      { to: "/settings/computer", hash: "agentes" },
    ],
    [
      "/settings/computer",
      { tab: "computadores" },
      { to: "/settings/computer", hash: "empresa" },
    ],
    [
      "/settings/computer",
      { tab: "pastas", scope: "company" },
      { to: "/settings/computer", hash: "empresa" },
    ],
    [
      "/settings/credentials",
      { tab: "senhas" },
      { to: "/settings/passwords", hash: "senhas" },
    ],
    [
      "/settings/credentials",
      { tab: "chaves" },
      { to: "/settings/passwords", hash: "chaves" },
    ],
    [
      "/settings/credentials",
      { tab: "credenciais" },
      { to: "/settings/passwords", hash: "empresa" },
    ],
    [
      "/settings/credentials",
      { tab: "senhas", scope: "company" },
      { to: "/settings/passwords", hash: "empresa" },
    ],
    [
      "/settings/activity",
      { tab: "atividade" },
      { to: "/settings/activity", hash: "atividade" },
    ],
    [
      "/settings/activity",
      { tab: "gravacao" },
      { to: "/settings/activity", hash: "gravacao" },
    ],
    [
      "/settings/activity",
      { tab: "gravacao", scope: "company" },
      { to: "/settings/activity", hash: "gravacao" },
    ],
    [
      "/settings/activity",
      { tab: "registro" },
      { to: "/settings/activity", hash: "empresa" },
    ],
    [
      "/settings/activity",
      { scope: "company" },
      { to: "/settings/activity", hash: "empresa" },
    ],
    [
      "/settings/about",
      { tab: "sobre" },
      { to: "/settings/about", hash: "sobre" },
    ],
    [
      "/settings/about",
      { tab: "desenvolvimento" },
      { to: "/settings/about", hash: "desenvolvimento" },
    ],
    [
      "/settings/company",
      { tab: "visao-geral" },
      { to: "/settings/company", hash: "visao-geral" },
    ],
    [
      "/settings/company",
      { tab: "configuracao" },
      { to: "/settings/company", hash: "configuracao" },
    ],
    [
      "/settings/people",
      { tab: "pessoas" },
      { to: "/settings/people", hash: "pessoas" },
    ],
    ["/settings/people", { tab: "lista" }, { to: "/settings/invitations" }],
    [
      "/settings/people",
      { tab: "permissoes" },
      { to: "/settings/permissions" },
    ],
    ["/settings/people", { tab: "login" }, { to: "/settings/sso" }],
  ];
  for (const [pathname, search, expected] of cases) {
    const resolved = resolveLegacySettingsRedirect(pathname, search);
    expect(resolved?.to, `${pathname} ${JSON.stringify(search)}`).toBe(
      expected.to,
    );
    expect(resolved?.hash, `${pathname} ${JSON.stringify(search)}`).toBe(
      expected.hash,
    );
    const target = SETTINGS_PAGES.find((page) => page.path === expected.to);
    expect(target, `${pathname} -> ${expected.to}`).toBeDefined();
    if (expected.hash) {
      expect(
        target?.sections?.includes(expected.hash),
        `${pathname} -> ${expected.to}#${expected.hash}`,
      ).toBe(true);
    }
  }
  // Bare `/settings/credentials` still redirects to the Passwords and logins item.
  expect(resolveLegacySettingsRedirect("/settings/credentials")).toEqual({
    to: "/settings/passwords",
    search: undefined,
  });
  // Old company add links open the Company section with the company add sheet.
  expect(
    resolveLegacySettingsRedirect("/settings/ai", {
      scope: "company",
      add: "1",
    }),
  ).toEqual({
    to: "/settings/ai",
    hash: "empresa",
    search: { add: "company" },
  });
  expect(
    resolveLegacySettingsRedirect("/settings/ai", { tab: "contas", add: "1" }),
  ).toEqual({
    to: "/settings/ai",
    hash: "contas",
    search: { add: "1" },
  });
});

// ---------------------------------------------------------------------------
// 4. Admin sees "Da empresa" (#empresa) in all 7 dual-scope pages; member does not
// ---------------------------------------------------------------------------

test('4. admin sees "Da empresa" (#empresa) section in all 7 dual-scope pages; member does not', async () => {
  const dualScopePages: Array<[string, () => React.ReactNode, string]> = [
    ["ai", AiSettingsPage, "Contas de IA"],
    ["usage", UsageSettingsPage, "Uso e gastos"],
    ["memory", MemorySettingsPage, "Memória"],
    ["skills", SkillsSettingsPage, "Habilidades"],
    ["computer", ComputerSettingsPage, "Computador"],
    ["passwords", PasswordsSettingsPage, "Senhas e logins"],
    ["activity", ActivitySettingsPage, "Atividade"],
  ];

  // Admin in company workspace mode sees #empresa on all 7 pages.
  mockRole = "admin";
  for (const [path, Component, heading] of dualScopePages) {
    const view = renderSettingsRoute(path, Component);
    expect(await view.findByRole("heading", { name: heading })).toBeTruthy();
    expect(view.container.querySelector("#empresa")).not.toBeNull();
    expect(view.getByRole("heading", { name: "Da empresa" })).toBeTruthy();
    cleanup();
  }

  // Regular member never sees #empresa on their dual-scope pages.
  mockRole = "member";
  queryClient.clear();
  // Skills and Activity are admin-only routes in a team; a member never opens them (and the menu
  // check in 1c proves neither is listed for a member). The other five dual-scope pages are open
  // to a member and must not draw the Company section.
  const memberDualPages: Array<[string, () => React.ReactNode, string]> = [
    ["ai", AiSettingsPage, "Contas de IA"],
    ["usage", UsageSettingsPage, "Uso e gastos"],
    ["memory", MemorySettingsPage, "Memória"],
    ["computer", ComputerSettingsPage, "Computador"],
    ["passwords", PasswordsSettingsPage, "Senhas e logins"],
  ];
  for (const [path, Component, heading] of memberDualPages) {
    const view = renderSettingsRoute(path, Component);
    expect(await view.findByRole("heading", { name: heading })).toBeTruthy();
    expect(view.container.querySelector("#empresa")).toBeNull();
    expect(view.queryByRole("heading", { name: "Da empresa" })).toBeNull();
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// 5. Profile uses SettingsSection / SettingsCard / SettingsRow and saves name
// ---------------------------------------------------------------------------

test("5. Profile uses SettingsSection, SettingsCard and SettingsRow and keeps name editing working", async () => {
  const user = userEvent.setup({ document });
  const view = renderSettingsRoute("profile", ProfileSettings);
  expect(await view.findByRole("heading", { name: "Perfil" })).toBeTruthy();

  expect(
    view.container.querySelectorAll('[data-slot="settings-section"]').length,
  ).toBeGreaterThanOrEqual(2);
  expect(
    view.container.querySelectorAll('[data-slot="settings-card"]').length,
  ).toBeGreaterThanOrEqual(2);
  expect(
    view.container.querySelectorAll('[data-slot="settings-row"]').length,
  ).toBeGreaterThanOrEqual(3);

  const editButtons = await view.findAllByRole("button", { name: "Editar" });
  await user.click(editButtons[0]);
  const dialog = await view.findByRole("dialog");
  const nameInput = within(dialog).getByRole("textbox");
  await user.clear(nameInput);
  await user.type(nameInput, "Ada Lovelace");
  await user.click(within(dialog).getByRole("button", { name: /Salvar/i }));
  await waitFor(() => expect(savedNamePayload).toBe("Ada Lovelace"));
});

// ---------------------------------------------------------------------------
// 6. Plan and billing renders SettingsEmpty and links to businessLinks(...)
// ---------------------------------------------------------------------------

test("6. Plan and billing renders SettingsEmpty and button opens businessLinks", async () => {
  const view = renderSettingsRoute("billing", BillingSettingsPage);
  expect(
    await view.findByRole("heading", { level: 1, name: "Plano e cobrança" }),
  ).toBeTruthy();
  expect(
    view.getByText("O seu plano, as faturas e a forma de pagamento."),
  ).toBeTruthy();
  const empty = view.container.querySelector('[data-slot="settings-empty"]');
  expect(empty).not.toBeNull();
  const card = within(empty as HTMLElement);
  expect(card.getByText("Plano e cobrança")).toBeTruthy();
  expect(
    card.getByText(
      "O seu plano, as faturas e a forma de pagamento vão aparecer aqui.",
    ),
  ).toBeTruthy();

  const link = card.getByRole("link", { name: "Falar com a gente" });
  expect(link.getAttribute("href")).toBe(businessLinks("pt-BR").sales);
  expect(link.getAttribute("target")).toBe("_blank");
  cleanup();

  await i18n.changeLanguage("en");
  try {
    const english = renderSettingsRoute("billing", BillingSettingsPage);
    expect(
      await english.findByRole("heading", {
        level: 1,
        name: "Plan and billing",
      }),
    ).toBeTruthy();
    expect(
      english.getByText("Your plan, invoices and payment method."),
    ).toBeTruthy();
    const englishEmpty = english.container.querySelector(
      '[data-slot="settings-empty"]',
    );
    expect(englishEmpty).not.toBeNull();
    const englishCard = within(englishEmpty as HTMLElement);
    expect(englishCard.getByText("Plan and billing")).toBeTruthy();
    expect(
      englishCard.getByText(
        "Your plan, invoices and payment method will show up here.",
      ),
    ).toBeTruthy();
    const englishLink = englishCard.getByRole("link", { name: "Talk to us" });
    expect(englishLink.getAttribute("href")).toBe(businessLinks("en").sales);
  } finally {
    await i18n.changeLanguage("pt-BR");
  }
});

// ---------------------------------------------------------------------------
// 7. Search finds "Computador" via "navegador" and "Plano e cobrança" via "fatura"
// ---------------------------------------------------------------------------

test('7. search finds "Computador" via "navegador" and "Plano e cobrança" via "fatura"', async () => {
  expect(
    filterSettingsPages(SETTINGS_PAGES, "navegador").map((p) => p.id),
  ).toContain("computer");
  expect(
    filterSettingsPages(SETTINGS_PAGES, "fatura").map((p) => p.id),
  ).toContain("billing");

  // Also test the live SettingsMenuSearch + SettingsMenu filtering.
  const user = userEvent.setup({ document });
  function SearchableMenu() {
    const [query, setQuery] = useState("");
    return (
      <div>
        <SettingsMenuSearch onQuery={setQuery} query={query} />
        <SettingsMenu query={query} />
      </div>
    );
  }
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: SearchableMenu,
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { queryClient },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );

  const search = await view.findByRole("searchbox");
  await user.type(search, "navegador");
  expect(view.getByRole("link", { name: "Computador" })).toBeTruthy();
  expect(view.queryByRole("link", { name: "Perfil" })).toBeNull();

  await user.clear(search);
  await user.type(search, "fatura");
  expect(view.getByRole("link", { name: "Plano e cobrança" })).toBeTruthy();
  expect(view.queryByRole("link", { name: "Computador" })).toBeNull();
});
