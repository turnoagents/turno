import { IconBook } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { KnowledgeNote } from "@/components/knowledge/status";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { parentLink } from "@/components/layout/parent-place";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { agentQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useIsSolo } from "@/lib/deployment/use-solo";
import { knowledgeErrorText } from "@/lib/knowledge/errors";
import { formatKnowledgeDate } from "@/lib/knowledge/format";
import { setAgentKnowledgeBasesMutationOptions } from "@/lib/knowledge/mutations";
import {
  agentKnowledgeBasesQueryOptions,
  knowledgeBasesQueryOptions,
} from "@/lib/knowledge/queries";
import { queryClient } from "@/query-client";

/**
 * The company bases one Bot may use. A personal base never appears here: the person who talks to
 * the Bot brings their own, and only an administrator releases the company's.
 */
export function AgentKnowledgePage({
  agentId,
  embedded = false,
}: {
  agentId: string;
  /** Inside a conversation's panel: the body only, since the panel has its own back row and title. */
  embedded?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const agent = useQuery(agentQueryOptions(agentId));
  const bases = useQuery(knowledgeBasesQueryOptions());
  const bound = useQuery(agentKnowledgeBasesQueryOptions(agentId));
  const me = useQuery(currentUserQueryOptions()).data;
  const isAdmin = me?.role === "admin";
  const solo = useIsSolo();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation(setAgentKnowledgeBasesMutationOptions(queryClient));
  const company = bases.data?.filter((base) => base.scope === "company") ?? [];

  useEffect(() => {
    if (bound.data) setSelected(new Set(bound.data));
  }, [bound.data]);

  const companyIds = new Set(company.map((base) => base.id));
  const released = [...selected].filter((id) => companyIds.has(id)).length;
  const dirty =
    bound.data !== undefined &&
    (bound.data.length !== selected.size ||
      bound.data.some((id) => !selected.has(id)));

  const submit = () => {
    if (!isAdmin || save.isPending || !dirty) return;
    setError(null);
    setNotice(null);
    save.mutate(
      { agentId, baseIds: [...selected] },
      {
        onSuccess: () => {
          setNotice(t("Knowledge updated."));
        },
        onError: (reason) => {
          const code =
            typeof reason === "object" && reason !== null && "code" in reason
              ? String((reason as { code: unknown }).code)
              : null;
          setError(
            knowledgeErrorText(
              code,
              reason instanceof Error ? reason.message : null,
            ),
          );
        },
      },
    );
  };

  const title = agent.data
    ? t("Knowledge of {{name}}", { name: agent.data.name })
    : t("Knowledge");

  const content = (
    <>
      <KnowledgeNote className={embedded ? "mt-4" : "mt-6"}>
        {isAdmin ? (
          <>
            {t(
              solo
                ? "You choose which shared bases this agent consults. A linked base also reaches whoever talks to the agent, so the choice is careful."
                : "Only administrators link company bases to an agent. The linked base also reaches whoever talks to the agent, so the choice is careful.",
            )}{" "}
          </>
        ) : null}
        <b>{t("A personal base is never released to the agent.")}</b>{" "}
        {t(
          "Whoever is talking uses their own bases, even when the agent belongs to somebody else.",
        )}
      </KnowledgeNote>

      {agent.isError || bases.isError || bound.isError ? (
        <p className="mt-6 text-destructive text-sm" role="alert">
          {knowledgeErrorText(
            null,
            agent.error?.message ??
              bases.error?.message ??
              bound.error?.message,
          )}
        </p>
      ) : null}

      {agent.isPending || bases.isPending || bound.isPending ? (
        <PageSection title={t("Company bases")}>
          <PageRows>
            {[0, 1, 2].map((index) => (
              <div className="flex items-center gap-3 p-4" key={index}>
                <Skeleton className="size-8 rounded-md" />
                <div className="flex-1">
                  <Skeleton className="h-4 w-48" />
                  <Skeleton className="mt-2 h-3 w-64" />
                </div>
              </div>
            ))}
          </PageRows>
        </PageSection>
      ) : company.length === 0 && !agent.isError ? (
        <PageEmpty icon={IconBook} title={t("No company base yet")}>
          {t(
            solo
              ? "Create a shared base in Settings › Knowledge."
              : "A company base is created by an administrator in Settings › Knowledge.",
          )}
        </PageEmpty>
      ) : (
        <PageSection
          description={t("{{released}} of {{total}} released", {
            released,
            total: company.length,
            count: company.length,
          })}
          title={t("Company bases")}
        >
          <PageRows>
            {company.map((base) => {
              const checked = selected.has(base.id);
              return (
                <Item className="max-sm:flex-wrap" key={base.id} size="sm">
                  <ItemMedia variant="icon">
                    <IconBook />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle className="max-w-full truncate">
                      {base.name}
                    </ItemTitle>
                    <ItemDescription>
                      {t("{{count}} documents", { count: base.documents })}
                      {" · "}
                      {t("updated on {{date}}", {
                        date: formatKnowledgeDate(
                          base.updatedAt,
                          i18n.language,
                        ),
                      })}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Checkbox
                      aria-label={t("Give {{name}} to this agent", {
                        name: base.name,
                      })}
                      checked={checked}
                      disabled={!isAdmin}
                      onCheckedChange={(next) => {
                        setNotice(null);
                        setSelected((current) => {
                          const copy = new Set(current);
                          if (next === true) copy.add(base.id);
                          else copy.delete(base.id);
                          return copy;
                        });
                      }}
                    />
                  </ItemActions>
                </Item>
              );
            })}
          </PageRows>
          {released === 0 ? (
            <p className="mt-2 text-muted-foreground text-xs leading-relaxed">
              {t(
                "With no base marked, the agent answers only with what the person writes in the conversation.",
              )}
            </p>
          ) : null}
          {!isAdmin ? (
            <KnowledgeNote className="mt-4" tone="warn">
              {t(
                "Only an administrator can release company bases for this agent. A linked base also reaches people who talk through the website or WhatsApp. Ask an administrator if you need another.",
              )}
            </KnowledgeNote>
          ) : null}
          {notice ? (
            <p className="mt-4 text-success text-sm" role="status">
              {notice}
            </p>
          ) : null}
          {error ? (
            <p className="mt-4 text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            {isAdmin ? (
              <Button
                onClick={() =>
                  void navigate({
                    params: { agentId },
                    to: "/bots/$agentId",
                  })
                }
                type="button"
                variant="outline"
              >
                {t("Cancel")}
              </Button>
            ) : null}
            {isAdmin ? (
              <Button
                disabled={!dirty || save.isPending || bound.isPending}
                onClick={submit}
                type="button"
              >
                {t("Save")}
              </Button>
            ) : null}
          </div>
        </PageSection>
      )}
    </>
  );
  if (embedded) return content;
  return (
    <PageShell
      backButton={{
        label: agent.data?.name ?? t("Agents"),
        linkProps: parentLink("/bots/$agentId", { agentId }),
      }}
      description={t(
        "The company bases this agent consults. The personal bases of whoever is talking enter on their own.",
      )}
      title={title}
      width="standard"
    >
      {content}
    </PageShell>
  );
}
