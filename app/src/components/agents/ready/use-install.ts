import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  type AgentTemplate,
  installAgentTemplateMutationOptions,
} from "@/lib/agents/templates";

/**
 * The install a card and a template's page share: create the agent, then open it with the apps it
 * still needs connected. One place, so the two buttons cannot do different things.
 */
export function useInstallTemplate(template: Pick<AgentTemplate, "id">) {
  const { i18n } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const mutation = useMutation(
    installAgentTemplateMutationOptions(queryClient),
  );
  return {
    busy: mutation.isPending,
    failed: mutation.isError,
    install: async () => {
      // A failure is on `failed`, which the caller says in words; there is nowhere to go from it.
      const installed = await mutation
        .mutateAsync({ templateId: template.id, language: i18n.language })
        .catch(() => undefined);
      if (!installed) return;
      void navigate({
        params: { agentId: installed.agent.id },
        search: { connect: installed.apps.join(",") },
        to: "/bots/$agentId",
      });
    },
  };
}
