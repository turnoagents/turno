import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PageSection } from "@/components/layout/page-shell";
import { SettingsPage } from "@/components/settings/settings-page";
import { Button } from "@/components/ui/button";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  approveHermesSkill,
  type HermesSkillSuggestion,
  hermesKeys,
  hermesSuggestionsQueryOptions,
  rejectHermesSkill,
} from "@/lib/learning/hermes";

/** The name a skill is known by: the last part of `category/name`. */
export function skillName(key: string): string {
  return key.split("/").at(-1) || key;
}

/**
 * The skills one Bot suggests, waiting for the person. The body is untrusted text: it is drawn as
 * text (React escapes it), never as HTML, and never run. Approval checks the hash that was shown.
 */
export function LearnedSkills({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const suggestions = useQuery(hermesSuggestionsQueryOptions(agentId));
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: hermesKeys.all });
  const approve = useMutation({
    mutationFn: (item: HermesSkillSuggestion) =>
      approveHermesSkill(agentId, { key: item.key, hash: item.hash }),
    onSettled: refresh,
  });
  const reject = useMutation({
    mutationFn: (item: HermesSkillSuggestion) =>
      rejectHermesSkill(agentId, item.key),
    onSettled: refresh,
  });
  if (suggestions.isPending)
    return (
      <p className="text-muted-foreground text-sm" role="status">
        {t("Loading…")}
      </p>
    );
  if (suggestions.error)
    return (
      <p className="text-destructive text-sm" role="alert">
        {t("Couldn't load what it learned.")}
      </p>
    );
  const items = suggestions.data ?? [];
  if (items.length === 0)
    return (
      <p className="text-muted-foreground text-sm">
        {t(
          "Nothing learned yet. It suggests skills after tasks with several steps.",
        )}
      </p>
    );
  return (
    <ul className="flex flex-col gap-3">
      {items.map((item) => (
        <li className="rounded-lg border bg-card p-4" key={item.key}>
          <p className="font-medium text-sm">{skillName(item.key)}</p>
          {item.key.includes("/") ? (
            <p className="text-muted-foreground text-xs">
              {item.key.slice(0, item.key.lastIndexOf("/"))}
            </p>
          ) : null}
          <details className="mt-2">
            <summary className="cursor-pointer text-muted-foreground text-sm">
              {t("See the steps")}
            </summary>
            <p className="mt-2 whitespace-pre-wrap break-words text-sm">
              {item.body}
            </p>
          </details>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              disabled={approve.isPending || reject.isPending}
              onClick={() => approve.mutate(item)}
              size="sm"
            >
              {t("Approve")}
            </Button>
            <Button
              disabled={approve.isPending || reject.isPending}
              onClick={() => reject.mutate(item)}
              size="sm"
              variant="outline"
            >
              {t("Reject")}
            </Button>
          </div>
          {approve.variables?.key === item.key && approve.isError ? (
            <p className="mt-2 text-destructive text-sm" role="alert">
              {t("The skill changed. Review it again.")}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Every Bot's pending skill suggestions, for the sidebar counter. Zero while nothing waits. */
export function usePendingLearnedCount(enabled: boolean): number {
  const agents = useQuery({ ...agentListQueryOptions(), enabled });
  const lists = useQueries({
    queries: (agents.data ?? []).map((agent) => ({
      ...hermesSuggestionsQueryOptions(agent.id),
      enabled,
    })),
  });
  return lists.reduce((sum, list) => sum + (list.data?.length ?? 0), 0);
}

/** Settings › What I learned from you, when the deployment runs Hermes learning. */
export function HermesLearningPage() {
  const { t } = useTranslation();
  const agents = useQuery(agentListQueryOptions());
  return (
    <SettingsPage
      description={t(
        "Your agents learn from your conversations and suggest new skills. Each suggestion waits for your approval.",
      )}
      title={t("What I learned from you")}
    >
      {/*
       * THE PROPOSALS LIVE ON THE SKILLS PAGE, not here (`LEARN-LOOP`, #115, fatia 2). This page is
       * drawn only where the deployment runs Hermes learning; anywhere else the route redirects and
       * a pending proposal would be unreachable. `skills-page.tsx` draws them, and that page exists
       * on every deployment.
       */}
      {agents.isPending ? (
        <p className="mt-6 text-muted-foreground text-sm" role="status">
          {t("Loading…")}
        </p>
      ) : (agents.data ?? []).length === 0 ? (
        <p className="mt-6 text-muted-foreground text-sm">
          {t(
            "Nothing learned yet. It suggests skills after tasks with several steps.",
          )}
        </p>
      ) : (
        (agents.data ?? []).map((agent) => (
          <PageSection key={agent.id} title={agent.name}>
            <LearnedSkills agentId={agent.id} />
          </PageSection>
        ))
      )}
    </SettingsPage>
  );
}
