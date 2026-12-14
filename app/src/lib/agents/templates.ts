import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { client } from "@/lib/client";
import { type AgentProfile, agentKeys } from "./queries";

/** One line of a template's example run: the app it happens in, or none for the agent's own step. */
export type TemplateSampleStep = { app?: string; text: string };

/**
 * How the card was received. The server sends it only while `OPENBOT_TEMPLATE_STATS` is on, so a
 * template without it is a template with nothing to show: the screen draws no row, and no number.
 * `rating` is null until there is a source for one.
 */
export type TemplateStats = {
  installs: number;
  rating: { average: number; count: number } | null;
};

/** A ready-made agent from `GET /api/agents/templates` ("Agentes prontos"). */
export type AgentTemplate = {
  id: string;
  name: string;
  title: string;
  roleDescription: string;
  avatarSeed: string;
  /** Catalogue keys this agent uses. A missing one is offered as "Conectar <app>" after install. */
  apps: string[];
  routine: string;
  /** The tab it sits under, as a key; null lists it under "Other". */
  area: string | null;
  /** The example run behind "Preview". Ours, shown as an example. */
  sample: TemplateSampleStep[];
  stats?: TemplateStats;
};

/** One ready-made agent for its own page, with what the list leaves out. */
export type AgentTemplateDetail = AgentTemplate & {
  /** The whole of what the agent is told: its role, then what the person may edit. */
  instructions: string;
  skills: { title: string; summary: string; instructions: string }[];
  version?: number;
  /** A day, `YYYY-MM-DD`. */
  updated?: string;
  creator: string;
};

/**
 * The language the card is asked in: what the screen speaks, as the server's two. The server writes
 * the card (and, on install, the agent) in it, so a card in English is never Portuguese underneath.
 */
export function templateLocale(language: string | undefined): "en" | "pt-BR" {
  return /^en(\b|[-_])/i.test(language ?? "") ? "en" : "pt-BR";
}

export const agentTemplateKeys = {
  all: (locale: string) => ["agent-templates", locale] as const,
  one: (id: string, locale: string) => ["agent-templates", locale, id] as const,
};

/** One template, for its own page (`GET /api/agents/templates/:id`). */
export function agentTemplateQueryOptions(id: string, language?: string) {
  const locale = templateLocale(language);
  return queryOptions({
    queryKey: agentTemplateKeys.one(id, locale),
    queryFn: (): Promise<AgentTemplateDetail> =>
      client<AgentTemplateDetail>(
        `/api/agents/templates/${encodeURIComponent(id)}?locale=${locale}`,
        "template",
        { fallback: "Couldn't load this agent." },
      ),
  });
}

export function agentTemplatesQueryOptions(language?: string) {
  const locale = templateLocale(language);
  return queryOptions({
    queryKey: agentTemplateKeys.all(locale),
    // Keyed: `client` hands back `body.templates`, which is the list.
    queryFn: (): Promise<AgentTemplate[]> =>
      client<AgentTemplate[]>(
        `/api/agents/templates?locale=${locale}`,
        "templates",
        {
          fallback: "Couldn't load the ready-made agents.",
        },
      ),
  });
}

export type InstalledTemplate = {
  agent: AgentProfile;
  apps: string[];
};

/**
 * Installs a ready-made agent. The server names the copy ("Financeiro 2" when "Financeiro" exists)
 * and returns the apps the agent uses, so the screen can say which ones still need connecting.
 */
export function installAgentTemplateMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    // Unkeyed: the answer carries both the agent and its apps, so the whole body is read.
    mutationFn: async ({
      templateId,
      language,
    }: {
      templateId: string;
      /** The screen's language at this moment: the agent is made in it and keeps it. */
      language?: string;
    }): Promise<InstalledTemplate> => {
      const response = await client(
        `/api/agents/templates/${encodeURIComponent(templateId)}/install?locale=${templateLocale(language)}`,
        {
          method: "POST",
          fallback: "Couldn't create this agent. Try again.",
        },
      );
      return (await response.json()) as InstalledTemplate;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: agentKeys.all }),
  });
}
