import {
  IconBolt,
  IconChevronRight,
  IconFileOff,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { SettingsPage } from "@/components/settings/settings-page";
import { SkillFields } from "@/components/skills/skill-fields";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { grantRoster } from "@/lib/agents/grant-roster";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useManagePaths } from "@/lib/manage-paths";
import {
  removeSkillMutationOptions,
  saveSkillMutationOptions,
  setPluginGrantMutationOptions,
} from "@/lib/plugins/mutations";
import { pluginsPageQueryOptions } from "@/lib/plugins/queries";

/**
 * One of the deployment's skills: which Bots offer it, what it says, and removing it.
 *
 * Bots first, because a skill no Bot offers does nothing, and that is the decision made most often
 * here. Each Bot is one row with one switch, as on a tool's page (`plugin-tool-page.tsx`), where the
 * list used to draw a chip per Bot inside every skill's row.
 *
 * Editing saves the same way creating does: `POST /api/plugins/skills` upserts on the slug and
 * leaves the owner alone, so the command is fixed here (`slugLocked`).
 */
export function SkillPage({ slug }: { slug: string }) {
  const paths = useManagePaths();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const plugins = useQuery(pluginsPageQueryOptions());
  const { data: agents } = useQuery(agentListQueryOptions());
  /* The ones this person has hidden, so a grant one of them holds still has its switch here. */
  const { data: hiddenAgents } = useQuery(agentListQueryOptions(true));
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const setGrant = useMutation({
    ...setPluginGrantMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown.message),
  });
  const saveSkill = useMutation(saveSkillMutationOptions(queryClient));
  const removeSkill = useMutation(removeSkillMutationOptions(queryClient));

  const back = { label: t("Skills"), linkProps: paths.skills() };
  const skill = plugins.data?.skills.find(
    (candidate) => candidate.slug === slug,
  );

  /* Nothing rather than a placeholder, so no sentence asserts anything while the fetch is open. */
  if (plugins.isPending) {
    return (
      <SettingsPage backButton={back} title={t("Skill")}>
        {null}
      </SettingsPage>
    );
  }

  /* A list that could not be read is not a missing skill: `isPending` goes false on a failure too. */
  if (!plugins.data) {
    return (
      <SettingsPage backButton={back} title={t("Skill")}>
        <p className="text-destructive text-sm" role="alert">
          {t("Couldn't load this skill. Reload the page.")}
        </p>
      </SettingsPage>
    );
  }

  if (!skill) {
    return (
      <SettingsPage backButton={back} title={t("Skill")}>
        <PageEmpty icon={IconFileOff} title={t("Skill not found")}>
          {t(
            "It may have been deleted. Go back to Skills to see the ones there are.",
          )}
        </PageEmpty>
      </SettingsPage>
    );
  }

  const bots = grantRoster({
    roster: agents ?? [],
    hidden: hiddenAgents ?? [],
    holders: skill.grantedTo,
  });

  /*
   * ANOTHER PERSON'S PRIVATE SKILL IS LISTED AND NOT EDITED. The server sends the row without its
   * text (`SkillRecord.readable`), so a form here would open empty and saving would wipe words its
   * author wrote. The page shows which Bots carry it — the administrator's actual decision — and
   * says where the text is.
   */
  if (skill.readable === false) {
    return (
      <SettingsPage
        backButton={back}
        {...(skill.summary ? { description: skill.summary } : {})}
        title={skill.title}
      >
        <p className="text-muted-foreground text-sm">
          {t("Private skill of {{name}}.", {
            name: skill.ownerName ?? t("another person"),
          })}{" "}
          {t("Its instructions are only shown to the person who wrote it.")}
        </p>
        <PageSection title={t("Agents")}>
          {bots.length === 0 ? (
            <PageEmpty icon={IconBolt} title={t("No agents yet")}>
              {t("Create an agent to offer this skill.")}
            </PageEmpty>
          ) : (
            <PageRows>
              {bots.map((bot, index) => (
                <div key={bot.id}>
                  <Item size="sm">
                    <ItemContent>
                      <ItemTitle>{bot.name}</ItemTitle>
                      <ItemDescription>
                        {bot.hidden ? `${t("Hidden from your roster.")} ` : ""}
                        {skill.grantedTo.includes(bot.id)
                          ? t("Offers this skill.")
                          : t("Doesn't offer this skill.")}
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                  {index !== bots.length - 1 && <Separator />}
                </div>
              ))}
            </PageRows>
          )}
        </PageSection>
      </SettingsPage>
    );
  }

  return (
    <SettingsPage
      backButton={back}
      {...(skill.summary ? { description: skill.summary } : {})}
      title={skill.title}
    >
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}

      <PageSection
        description={
          <Trans
            components={{ code: <code /> }}
            i18nKey="Agents with their switch on offer {{title}} when someone types <code>/</code>. It takes effect at once."
            values={{ title: skill.title }}
          />
        }
        title={t("Agents")}
      >
        {bots.length === 0 ? (
          <PageEmpty icon={IconBolt} title={t("No agents yet")}>
            {t("Create an agent to offer this skill.")}
          </PageEmpty>
        ) : (
          <PageRows>
            {bots.map((bot, index) => {
              const held = skill.grantedTo.includes(bot.id);
              return (
                <div key={bot.id}>
                  <Item size="sm">
                    <ItemContent>
                      <ItemTitle>{bot.name}</ItemTitle>
                      <ItemDescription>
                        {bot.hidden ? `${t("Hidden from your roster.")} ` : ""}
                        {held
                          ? t("Offers this skill.")
                          : t("Doesn't offer this skill.")}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      {/*
                       * Binary and immediate: it takes effect when switched and there is no save.
                       * Disabled only while its own write is in flight, so switching one Bot does
                       * not freeze the rest of the list.
                       */}
                      <Switch
                        aria-label={t("{{bot}} offers {{skill}}", {
                          bot: bot.name,
                          skill: skill.title,
                        })}
                        checked={held}
                        disabled={
                          setGrant.isPending &&
                          setGrant.variables?.agentId === bot.id
                        }
                        onCheckedChange={(next) => {
                          setError(null);
                          setGrant.mutate({
                            agentId: bot.id,
                            granted: next,
                            kind: "skill",
                            ref: skill.slug,
                          });
                        }}
                      />
                    </ItemActions>
                  </Item>
                  {index !== bots.length - 1 && <Separator />}
                </div>
              );
            })}
          </PageRows>
        )}
      </PageSection>

      <SkillFields
        // No Cancel: the Bots above save on their own, and Back is the way out.
        sections={{}}
        defaultValues={{
          slug: skill.slug,
          title: skill.title,
          summary: skill.summary ?? "",
          instructions: skill.instructions,
          // A skill written before this field existed opens with nothing ticked.
          tools: skill.tools ?? [],
        }}
        error={saveSkill.error}
        // Remounted after a save, so the form starts again from what the server now holds.
        key={`${skill.title}\u0000${skill.summary}\u0000${skill.instructions}`}
        onSubmit={async (values) => {
          await saveSkill.mutateAsync({ ...values, global: true });
          toast.add({ title: t("Skill saved"), type: "success" });
        }}
        slugLocked
        submitLabel={t("Save changes")}
      />

      {/* A row that opens the confirmation, as deleting a Bot is on its own page. */}
      <PageSection title={t("Manage")}>
        <PageRows>
          <Item
            render={<button onClick={() => setRemoving(true)} type="button" />}
            size="sm"
          >
            <ItemMedia variant="icon">
              <IconTrash />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t("Delete")}</ItemTitle>
              <ItemDescription>
                {t(
                  "People can't run it any more, and no agent offers it. You can't undo this.",
                )}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          </Item>
        </PageRows>
      </PageSection>

      <Dialog onOpenChange={setRemoving} open={removing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("Delete {{title}}?", { title: skill.title })}
            </DialogTitle>
            <DialogDescription>
              {t(
                "People can't run it any more, and no agent offers it. You can't undo this.",
              )}
            </DialogDescription>
          </DialogHeader>
          {removeSkill.error ? (
            <p className="text-destructive text-sm" role="alert">
              {removeSkill.error.message}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              onClick={() => setRemoving(false)}
              size="sm"
              variant="ghost"
            >
              {t("Cancel")}
            </Button>
            <Button
              disabled={removeSkill.isPending}
              onClick={() =>
                removeSkill.mutate(skill.slug, {
                  onSuccess: () => navigate(paths.skills()),
                })
              }
              size="sm"
              variant="destructive"
            >
              {removeSkill.isPending ? t("Deleting…") : t("Delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsPage>
  );
}
