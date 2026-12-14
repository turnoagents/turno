import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { ClientError } from "@/lib/client";
import { setPluginGrantMutationOptions } from "@/lib/plugins/mutations";

/**
 * Which of your Agents carry this skill.
 *
 * WITHOUT THIS THE SKILL DOES NOTHING. A skill reaches a Bot's `/` menu only through a grant: the
 * menu is fed by `GET /api/plugins/for/:agentId`, which returns what that Bot HOLDS, and a row in
 * `plugin_grants` IS the grant — absence is the refusal. A skill nobody granted is written, listed,
 * and invisible everywhere it would actually be used.
 *
 * ONLY BOTS THIS PERSON OWNS. The server's rule is that somebody may put THEIR OWN skill on a Bot
 * THEY OWN, and neither half alone is enough — a skill one person wrote would otherwise change how a
 * shared Bot answers everybody. Offering the others here and having them refused on click would be
 * a worse answer than not offering them.
 */
export function SkillAgents({
  slug,
  title,
  shared = false,
  grantedTo,
  all = false,
}: {
  slug: string;
  /** The skill's name, for a refusal a person can understand without reading the slug. */
  title: string;
  /** The skill belongs to the deployment, not to the person: only an admin may place it. */
  shared?: boolean;
  grantedTo: string[];
  /**
   * An administrator may place a deployment skill on any Bot, and the server allows it. The
   * ordinary screen still lists only the person's own Bots; this opens the same switches to every
   * Bot the roster returned for that administrator.
   */
  all?: boolean;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data: agents } = useQuery(agentListQueryOptions());
  const visible = (agents ?? []).filter((agent) => all || agent.mine);
  const held = new Set(grantedTo);

  const grant = useMutation(setPluginGrantMutationOptions(queryClient));

  /* `on` is the current state, so a click asks for its opposite. */
  const toggle = (agentId: string, on: boolean) =>
    grant.mutate({ agentId, granted: !on, kind: "skill", ref: slug });

  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-sm font-medium">{t("Agents")}</h2>
      {visible.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          {t("You don't have an agent of your own yet.")}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {visible.map((agent) => {
              const on = held.has(agent.id);
              return (
                <Button
                  disabled={grant.isPending}
                  key={agent.id}
                  onClick={() => toggle(agent.id, on)}
                  size="sm"
                  type="button"
                  /*
                   * The state is the fill, not a tick alone: a row of outline buttons where one
                   * carries a small mark reads as a list of choices rather than as a set of
                   * switches, and which are on has to survive a glance.
                   */
                  variant={on ? "default" : "outline"}
                >
                  {agent.name}
                </Button>
              );
            })}
          </div>
          <p className="text-muted-foreground text-xs">
            {t("Agents you pick here offer")} <code>/{slug}</code>{" "}
            {t("when you type")} <code>/</code>.
          </p>
        </>
      )}
      {grant.error ? (
        <p className="text-destructive text-xs" role="alert">
          {grant.error instanceof ClientError && grant.error.status === 403
            ? shared
              ? t(
                  "{{title}} is everyone's. Only an admin chooses which agents use it.",
                  { title },
                )
              : t("You can't change this skill's agents.")
            : grant.error.message}
        </p>
      ) : null}
    </div>
  );
}
