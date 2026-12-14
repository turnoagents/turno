import {
  IconBell,
  IconBrain,
  IconBuilding,
  IconChartLine,
  IconCoin,
  IconDeviceLaptop,
  IconDeviceMobile,
  IconFileImport,
  IconFingerprint,
  IconHistory,
  IconInfoCircle,
  IconKey,
  IconListCheck,
  IconLockAccess,
  IconPalette,
  IconShieldCheck,
  IconSparkles,
  IconTool,
  IconUser,
  IconUserPlus,
  IconUsers,
} from "@tabler/icons-react";
import type * as React from "react";

/**
 * The Settings map (#845, CEO 14/12): 5 groups, 21 flat items, zero tabs and zero scope switch.
 *
 * Every item lives directly in the left menu. Company-only pages sit in the `company` group
 * (shown only to administrators in company workspace mode). Items that also hold company-wide
 * configuration render the person's own content first, followed by a "Company" ("Da empresa")
 * section (`#empresa`) for administrators.
 */

export type SettingsGroupId =
  | "you"
  | "agents"
  | "devices"
  | "turno"
  | "company";

export type SettingsGroupDef = {
  id: SettingsGroupId;
  /** Translation key (with optional i18next context) for the group label. */
  label: string;
  context?: string;
  /** Interpolate the brand name (`{{product}}`). */
  usesProduct?: boolean;
};

export const SETTINGS_GROUPS: SettingsGroupDef[] = [
  { id: "you", label: "You" },
  { id: "agents", label: "Agents" },
  { id: "devices", label: "Devices and access" },
  { id: "turno", label: "{{product}}", usesProduct: true },
  { id: "company", label: "Company", context: "menu" },
];

export type SettingsPageDef = {
  id: string;
  path: string;
  group: SettingsGroupId;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  /** Interpolate the brand name (`{{product}}`) in `title`. */
  usesProduct?: boolean;
  /** Only shown to an administrator in company workspace mode. */
  adminOnly?: boolean;
  /** Shown in the personal edition, or to an administrator (the Activity trail in a team). */
  personalOrAdmin?: boolean;
  /** Shown in the personal edition, or to an administrator of a company workspace (Skills). */
  personalOrCompanyAdmin?: boolean;
  /** Whether the page renders a "Company" (`#empresa`) section for administrators. */
  hasCompanySection?: boolean;
  /** Section IDs rendered inside this page (for hash scrolling and redirect verification). */
  sections?: readonly string[];
  /** Search terms (PT and EN) that match this item in the Settings menu search. */
  keywords: readonly string[];
};

export const SETTINGS_PAGES: SettingsPageDef[] = [
  // Group 1: You / Você
  {
    id: "profile",
    path: "/settings/profile",
    group: "you",
    title: "Profile",
    description:
      "Your name, language, password and the instructions every agent follows.",
    icon: IconUser,
    sections: ["perfil", "instrucoes"],
    keywords: [
      "perfil",
      "nome",
      "idioma",
      "senha",
      "instruções",
      "instrucoes",
      "profile",
      "name",
      "language",
      "password",
      "instructions",
    ],
  },
  {
    id: "appearance",
    path: "/settings/appearance",
    group: "you",
    title: "Appearance",
    description: "Theme and how messages appear in conversations.",
    icon: IconPalette,
    sections: ["tema", "mensagens"],
    keywords: [
      "aparência",
      "aparencia",
      "tema",
      "escuro",
      "claro",
      "compacto",
      "mensagens",
      "appearance",
      "theme",
      "dark",
      "light",
      "density",
    ],
  },
  {
    id: "notifications",
    path: "/settings/notifications",
    group: "you",
    title: "Notifications",
    description: "Browser alerts and when agents check in on you.",
    icon: IconBell,
    sections: ["notificacoes", "acompanhamentos"],
    keywords: [
      "notificações",
      "notificacoes",
      "alertas",
      "push",
      "acompanhamentos",
      "check-ins",
      "notifications",
      "alerts",
    ],
  },

  // Group 2: Agents / Agentes
  {
    id: "ai",
    path: "/settings/ai",
    group: "agents",
    title: "AI accounts",
    description: "The plans and keys your agents run on.",
    icon: IconSparkles,
    hasCompanySection: true,
    sections: ["contas", "empresa"],
    keywords: [
      "contas de ia",
      "ia",
      "modelos",
      "claude",
      "openai",
      "gemini",
      "assinatura",
      "chaves",
      "provedores",
      "ai accounts",
      "models",
      "providers",
      "keys",
    ],
  },
  {
    id: "usage",
    path: "/settings/usage",
    group: "agents",
    title: "Usage and spend",
    description: "What your agents spent and each agent's monthly limit.",
    icon: IconChartLine,
    hasCompanySection: true,
    sections: ["uso", "empresa"],
    keywords: [
      "uso",
      "gastos",
      "cota",
      "preços",
      "precos",
      "câmbio",
      "cambio",
      "limite",
      "usage",
      "spend",
      "quota",
      "prices",
      "budget",
    ],
  },
  {
    id: "approvals",
    path: "/settings/approvals",
    group: "agents",
    title: "Approvals",
    description: "When your agents ask before they act.",
    icon: IconShieldCheck,
    sections: ["aprovacoes"],
    keywords: [
      "aprovações",
      "aprovacoes",
      "auto",
      "manual",
      "permissão",
      "permissao",
      "approvals",
      "permission",
    ],
  },
  {
    id: "memory",
    path: "/settings/memory",
    group: "agents",
    title: "Memory",
    description: "What your agents learned from your conversations.",
    icon: IconBrain,
    hasCompanySection: true,
    sections: ["aprendizado", "empresa"],
    keywords: [
      "memória",
      "memoria",
      "aprendizado",
      "fatos",
      "lembrar",
      "memory",
      "learning",
      "facts",
    ],
  },
  {
    id: "skills",
    path: "/settings/skills",
    group: "agents",
    title: "Skills",
    description: "Reusable instructions and components your agents can run.",
    icon: IconTool,
    personalOrCompanyAdmin: true,
    hasCompanySection: true,
    sections: ["habilidades", "empresa"],
    keywords: [
      "habilidades",
      "componentes",
      "atalhos",
      "skills",
      "components",
      "slash",
    ],
  },

  // Group 3: Devices and access / Aparelhos e acesso
  {
    id: "phone",
    path: "/settings/phone",
    group: "devices",
    title: "Phone",
    description: "Connect your phone to talk to your agents anywhere.",
    icon: IconDeviceMobile,
    sections: ["celular"],
    keywords: [
      "celular",
      "telefone",
      "dispositivos",
      "qr",
      "parear",
      "phone",
      "mobile",
      "devices",
      "pair",
    ],
  },
  {
    id: "computer",
    path: "/settings/computer",
    group: "devices",
    title: "Computer",
    description: "This computer, folders, browsers and agent computers.",
    icon: IconDeviceLaptop,
    hasCompanySection: true,
    sections: [
      "este-computador",
      "pastas",
      "navegadores",
      "agentes",
      "empresa",
    ],
    keywords: [
      "computador",
      "este computador",
      "pastas",
      "navegador",
      "navegadores",
      "agentes",
      "computer",
      "this computer",
      "folders",
      "browser",
      "browsers",
      "sandbox",
    ],
  },
  {
    id: "passwords",
    path: "/settings/passwords",
    group: "devices",
    title: "Passwords and logins",
    description:
      "The website logins your agents use with your approval and the keys for your apps.",
    icon: IconKey,
    hasCompanySection: true,
    sections: ["senhas", "chaves", "empresa"],
    keywords: [
      "senhas",
      "logins",
      "credenciais",
      "chaves",
      "segredos",
      "passwords",
      "credentials",
      "keys",
      "secrets",
    ],
  },
  {
    id: "import",
    path: "/settings/import",
    group: "devices",
    title: "Import",
    description: "Bring conversations and settings from other tools.",
    icon: IconFileImport,
    sections: ["importar"],
    keywords: ["importar", "migrar", "chatgpt", "claude", "import", "migrate"],
  },

  // Group 4: Turno ({{product}})
  {
    id: "billing",
    path: "/settings/billing",
    group: "turno",
    title: "Plan and billing",
    description: "Your plan, invoices and payment method.",
    icon: IconCoin,
    sections: ["plano"],
    keywords: [
      "plano",
      "cobrança",
      "cobranca",
      "fatura",
      "faturas",
      "pagamento",
      "assinatura",
      "preço",
      "preco",
      "plan",
      "billing",
      "invoice",
      "invoices",
      "payment",
      "pricing",
    ],
  },
  {
    id: "activity",
    path: "/settings/activity",
    group: "turno",
    title: "Activity",
    description: "What your agents did, allowed or blocked.",
    icon: IconHistory,
    personalOrAdmin: true,
    hasCompanySection: true,
    sections: ["atividade", "empresa", "gravacao"],
    keywords: [
      "atividade",
      "auditoria",
      "registro",
      "gravação",
      "gravacao",
      "exportar",
      "activity",
      "audit",
      "log",
      "recording",
    ],
  },
  {
    id: "about",
    path: "/settings/about",
    group: "turno",
    title: "About {{product}}",
    description: "Which version you have and how to update or restart.",
    icon: IconInfoCircle,
    usesProduct: true,
    sections: ["sobre", "desenvolvimento"],
    keywords: [
      "sobre",
      "versão",
      "versao",
      "atualização",
      "atualizacao",
      "reiniciar",
      "desenvolvimento",
      "about",
      "version",
      "update",
      "restart",
      "development",
    ],
  },

  // Group 5: Company / Empresa (admin only in company workspace mode)
  {
    id: "company",
    path: "/settings/company",
    group: "company",
    title: "Overview",
    description: "A map of the company's settings and setup checklist.",
    icon: IconBuilding,
    adminOnly: true,
    sections: ["visao-geral", "configuracao"],
    keywords: [
      "visão geral",
      "visao geral",
      "empresa",
      "configuração",
      "configuracao",
      "checklist",
      "overview",
      "setup",
    ],
  },
  {
    id: "people",
    path: "/settings/people",
    group: "company",
    title: "People",
    description: "Members, administrators and who has access.",
    icon: IconUsers,
    adminOnly: true,
    sections: ["pessoas"],
    keywords: [
      "pessoas",
      "membros",
      "administradores",
      "usuários",
      "usuarios",
      "people",
      "members",
      "admins",
      "users",
    ],
  },
  {
    id: "invitations",
    path: "/settings/invitations",
    group: "company",
    title: "Invitations",
    description: "Waitlist, invitations and access requests.",
    icon: IconUserPlus,
    adminOnly: true,
    sections: ["convites"],
    keywords: [
      "convites",
      "lista de espera",
      "convidados",
      "invitations",
      "waitlist",
      "guests",
    ],
  },
  {
    id: "permissions",
    path: "/settings/permissions",
    group: "company",
    title: "Permissions",
    description: "What each role in the company may use.",
    icon: IconLockAccess,
    adminOnly: true,
    sections: ["permissoes"],
    keywords: [
      "permissões",
      "permissoes",
      "papéis",
      "papeis",
      "regras",
      "permissions",
      "roles",
    ],
  },
  {
    id: "sso",
    path: "/settings/sso",
    group: "company",
    title: "Single sign-on",
    description: "The company's identity provider.",
    icon: IconFingerprint,
    adminOnly: true,
    sections: ["login"],
    keywords: [
      "login único",
      "login unico",
      "sso",
      "provedor",
      "identidade",
      "oidc",
      "saml",
      "single sign-on",
      "identity provider",
    ],
  },
  {
    id: "company-rules",
    path: "/settings/company-rules",
    group: "company",
    title: "Company rules",
    description: "Company approval rules, limits and check-ins.",
    icon: IconListCheck,
    adminOnly: true,
    sections: ["aprovacoes", "limites", "acompanhamentos"],
    keywords: [
      "regras da empresa",
      "aprovações",
      "aprovacoes",
      "limites",
      "acompanhamentos",
      "check-ins",
      "company rules",
      "boundaries",
      "limits",
      "approvals",
    ],
  },
];

export const SETTINGS_PAGE_BY_ID = new Map<string, SettingsPageDef>(
  SETTINGS_PAGES.map((page) => [page.id, page]),
);

/**
 * Visible Settings pages for a given deployment/user state.
 */
export function visibleSettingsPages({
  edition,
  admin,
  totalCompany,
}: {
  edition: "personal" | "team";
  admin: boolean;
  totalCompany: boolean;
}): SettingsPageDef[] {
  return SETTINGS_PAGES.filter((page) => {
    if (page.adminOnly) return admin && totalCompany;
    if (page.personalOrAdmin) return edition === "personal" || admin;
    if (page.personalOrCompanyAdmin)
      return edition === "personal" || (admin && totalCompany);
    return true;
  });
}

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

/**
 * Filters Settings items by title, description, or keywords (case- and accent-insensitive).
 */
export function filterSettingsPages<
  T extends {
    title: string;
    description?: string;
    keywords?: readonly string[];
  },
>(items: readonly T[], rawQuery: string): T[] {
  const query = normalizeSearch(rawQuery);
  if (!query) return [...items];
  const tokens = query.split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    const haystack = normalizeSearch(
      [item.title, item.description ?? "", ...(item.keywords ?? [])].join(" "),
    );
    return tokens.every((token) => haystack.includes(token));
  });
}

/**
 * Old standalone Settings/Admin addresses that now redirect to a new item (and optional `#section`).
 *
 * Addresses that became real menu items (`/settings/notifications`, `/settings/usage`,
 * `/settings/import`, `/settings/phone`, `/settings/passwords`, `/settings/skills`) are NOT here.
 */
export const OLD_SETTINGS_ROUTES: Array<{
  from: string;
  to: string;
  hash?: string;
}> = [
  { from: "/settings/credentials", to: "/settings/passwords" },
  {
    from: "/settings/browsers",
    to: "/settings/computer",
    hash: "navegadores",
  },
  {
    from: "/settings/this-computer",
    to: "/settings/computer",
    hash: "este-computador",
  },
  { from: "/settings/learning", to: "/settings/memory", hash: "aprendizado" },
  {
    from: "/settings/components-gallery",
    to: "/settings/about",
    hash: "desenvolvimento",
  },
  { from: "/admin", to: "/settings/company" },
  {
    from: "/admin/setup",
    to: "/settings/company",
    hash: "configuracao",
  },
  { from: "/admin/people", to: "/settings/people" },
  { from: "/admin/waitlist", to: "/settings/invitations" },
  { from: "/admin/permissions", to: "/settings/permissions" },
  { from: "/admin/identity-providers", to: "/settings/sso" },
  {
    from: "/admin/approvals",
    to: "/settings/company-rules",
    hash: "aprovacoes",
  },
  {
    from: "/admin/boundaries",
    to: "/settings/company-rules",
    hash: "limites",
  },
  {
    from: "/admin/proactive",
    to: "/settings/company-rules",
    hash: "acompanhamentos",
  },
  { from: "/admin/skills", to: "/settings/skills", hash: "empresa" },
  { from: "/admin/components", to: "/settings/skills", hash: "empresa" },
  { from: "/admin/learning", to: "/settings/memory", hash: "empresa" },
  {
    from: "/admin/credentials",
    to: "/settings/passwords",
    hash: "empresa",
  },
  { from: "/admin/audit", to: "/settings/activity", hash: "empresa" },
];

export type LegacyRedirectTarget = {
  to: string;
  hash?: string;
  search?: Record<string, unknown>;
};

/**
 * Resolves old `?tab=` / `?scope=` URLs (from #358) and legacy standalone paths to the new flat
 * Settings item and optional `#section-id`. Returns `null` when the address is already canonical.
 */
export function resolveLegacySettingsRedirect(
  pathname: string,
  search: Record<string, unknown> = {},
): LegacyRedirectTarget | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  const tab = typeof search.tab === "string" ? search.tab : undefined;
  const scope = typeof search.scope === "string" ? search.scope : undefined;
  const { tab: _t, scope: _s, ...restSearch } = search;
  const cleanSearch =
    Object.keys(restSearch).length > 0 ? restSearch : undefined;

  // Standalone old routes first (with special handling for /settings/credentials query params).
  if (path === "/settings/credentials") {
    if (scope === "company" || tab === "credenciais") {
      return {
        to: "/settings/passwords",
        hash: "empresa",
        search: cleanSearch,
      };
    }
    if (tab === "chaves") {
      return { to: "/settings/passwords", hash: "chaves", search: cleanSearch };
    }
    if (tab === "senhas") {
      return { to: "/settings/passwords", hash: "senhas", search: cleanSearch };
    }
    return { to: "/settings/passwords", search: cleanSearch };
  }

  const standalone = OLD_SETTINGS_ROUTES.find((route) => route.from === path);
  if (standalone) {
    return {
      to: standalone.to,
      ...(standalone.hash ? { hash: standalone.hash } : {}),
      ...(cleanSearch ? { search: cleanSearch } : {}),
    };
  }

  if (!tab && !scope) return null;

  switch (path) {
    case "/settings/profile": {
      if (tab === "aparencia")
        return { to: "/settings/appearance", search: cleanSearch };
      if (tab === "notificacoes")
        return { to: "/settings/notifications", search: cleanSearch };
      if (tab === "perfil")
        return { to: "/settings/profile", hash: "perfil", search: cleanSearch };
      return { to: "/settings/profile", search: cleanSearch };
    }
    case "/settings/ai": {
      if (tab === "uso") {
        return {
          to: "/settings/usage",
          ...(scope === "company" ? { hash: "empresa" } : {}),
          search: cleanSearch,
        };
      }
      if (tab === "precos") {
        return { to: "/settings/usage", hash: "empresa", search: cleanSearch };
      }
      if (tab === "importar") {
        return { to: "/settings/import", search: cleanSearch };
      }
      if (scope === "company" || tab === "modelos") {
        /*
         * Old company add links (`?scope=company&add=1`) target the company accounts, which now
         * live in the `#empresa` section beside the person's own accounts.
         */
        const search =
          scope === "company" &&
          (String(restSearch.add) === "1" ||
            String(restSearch.add) === "true") &&
          restSearch.add !== undefined
            ? { ...restSearch, add: "company" }
            : cleanSearch;
        return { to: "/settings/ai", hash: "empresa", search };
      }
      if (tab === "contas") {
        return { to: "/settings/ai", hash: "contas", search: cleanSearch };
      }
      return { to: "/settings/ai", search: cleanSearch };
    }
    case "/settings/approvals": {
      if (scope === "company") {
        const hash =
          tab === "limites" || tab === "acompanhamentos" || tab === "aprovacoes"
            ? tab
            : "aprovacoes";
        return { to: "/settings/company-rules", hash, search: cleanSearch };
      }
      if (tab === "limites" || tab === "acompanhamentos") {
        return {
          to: "/settings/company-rules",
          hash: tab,
          search: cleanSearch,
        };
      }
      if (tab === "aprovacoes") {
        return {
          to: "/settings/approvals",
          hash: "aprovacoes",
          search: cleanSearch,
        };
      }
      return { to: "/settings/approvals", search: cleanSearch };
    }
    case "/settings/memory": {
      if (tab === "habilidades") {
        return {
          to: "/settings/skills",
          ...(scope === "company" ? { hash: "empresa" } : {}),
          search: cleanSearch,
        };
      }
      if (tab === "componentes") {
        return { to: "/settings/skills", hash: "empresa", search: cleanSearch };
      }
      if (scope === "company") {
        return { to: "/settings/memory", hash: "empresa", search: cleanSearch };
      }
      if (tab === "aprendizado") {
        return {
          to: "/settings/memory",
          hash: "aprendizado",
          search: cleanSearch,
        };
      }
      return { to: "/settings/memory", search: cleanSearch };
    }
    case "/settings/computer": {
      if (tab === "celular")
        return { to: "/settings/phone", search: cleanSearch };
      if (scope === "company" || tab === "computadores") {
        return {
          to: "/settings/computer",
          hash: "empresa",
          search: cleanSearch,
        };
      }
      if (
        tab === "este-computador" ||
        tab === "pastas" ||
        tab === "navegadores" ||
        tab === "agentes"
      ) {
        return { to: "/settings/computer", hash: tab, search: cleanSearch };
      }
      return { to: "/settings/computer", search: cleanSearch };
    }
    case "/settings/activity": {
      if (tab === "gravacao") {
        return {
          to: "/settings/activity",
          hash: "gravacao",
          search: cleanSearch,
        };
      }
      if (scope === "company" || tab === "registro") {
        return {
          to: "/settings/activity",
          hash: "empresa",
          search: cleanSearch,
        };
      }
      if (tab === "atividade") {
        return {
          to: "/settings/activity",
          hash: "atividade",
          search: cleanSearch,
        };
      }
      return { to: "/settings/activity", search: cleanSearch };
    }
    case "/settings/about": {
      if (tab === "desenvolvimento") {
        return {
          to: "/settings/about",
          hash: "desenvolvimento",
          search: cleanSearch,
        };
      }
      if (tab === "sobre") {
        return { to: "/settings/about", hash: "sobre", search: cleanSearch };
      }
      return { to: "/settings/about", search: cleanSearch };
    }
    case "/settings/company": {
      if (tab === "configuracao") {
        return {
          to: "/settings/company",
          hash: "configuracao",
          search: cleanSearch,
        };
      }
      if (tab === "visao-geral") {
        return {
          to: "/settings/company",
          hash: "visao-geral",
          search: cleanSearch,
        };
      }
      return { to: "/settings/company", search: cleanSearch };
    }
    case "/settings/people": {
      if (tab === "lista")
        return { to: "/settings/invitations", search: cleanSearch };
      if (tab === "permissoes")
        return { to: "/settings/permissions", search: cleanSearch };
      if (tab === "login") return { to: "/settings/sso", search: cleanSearch };
      if (tab === "pessoas") {
        return { to: "/settings/people", hash: "pessoas", search: cleanSearch };
      }
      return { to: "/settings/people", search: cleanSearch };
    }
    default:
      return null;
  }
}
