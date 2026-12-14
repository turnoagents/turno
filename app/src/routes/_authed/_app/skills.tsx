import {
  IconArrowsSort,
  IconBolt,
  IconBug,
  IconChevronDown,
  IconCode,
  IconDatabase,
  IconDots,
  IconFileText,
  IconFilter,
  IconMessageCircle,
  IconPencil,
  IconPlus,
  IconSearch,
  IconUsers,
  IconWorld,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { CapabilitiesShell } from "@/components/capabilities/capabilities-shell";
import { DetailPanel } from "@/components/layout/detail-panel";
import { PageEmpty, PageSection } from "@/components/layout/page-shell";
import { PendingSkillProposals } from "@/components/learning/pending-proposals";
import { BrandMark } from "@/components/marks/brand-mark";
import { VendorMark } from "@/components/plugins/vendor-mark";
import { EditSkill } from "@/components/skills/edit-skill";
import { NewSkill } from "@/components/skills/new-skill";
import { SkillAgents } from "@/components/skills/skill-agents";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import i18n from "@/i18n";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { A2UIMarkdown } from "@/lib/copilot/a2ui-markdown";
import { markFor } from "@/lib/marks";
import { removeSkillMutationOptions } from "@/lib/plugins/mutations";
import {
  connectionsQueryOptions,
  type PluginSkill,
  personalConnections,
  pluginsPageQueryOptions,
} from "@/lib/plugins/queries";
import {
  arrangeSkills,
  type ListedSkill,
  SKILL_GROUP_ORDER,
  type SkillGroup,
  type SkillSort,
  type SkillTab,
  skillGroup,
  skillMarkId,
  skillTags,
  skillTagsIn,
} from "@/lib/skills/list";
import { localizePackageCategory } from "@/lib/skills/localize";

/**
 * Skills: the catalogue a deployment ships, the person's own, and the company's, as three tabs.
 *
 * WHAT CHANGED. The page used to be one scroll: "In use", every category, the installation's own
 * skills, then the person's. At the size of the R12 catalogue that reads as a wall, and the one
 * question the page exists for — "is this for me or for the company?" — had no answer on the
 * screen. The tabs answer it, the chips narrow a category without scanning headings, and a card
 * carries the apps the skill needs as their own marks.
 *
 * A CARD IS NOT A GRANT. Installing is choosing which Bots carry a skill; the drawer keeps the
 * existing switches, the licence, and the apps with their connection state.
 */

const skillsSearchSchema = z.object({
  new: z.boolean().optional(),
  /** The slug being edited. Absent means nothing is. */
  edit: z.string().optional(),
  /** The skill whose detail drawer is open. */
  install: z.string().optional(),
});

export const Route = createFileRoute("/_authed/_app/skills")({
  validateSearch: skillsSearchSchema,
  component: SkillsPage,
});

type CategoryIcon = React.ComponentType<{ className?: string }>;

const CATEGORY_ICONS: Record<string, CategoryIcon> = {
  Documentos: IconFileText,
  Reuniões: IconUsers,
  Comunicação: IconMessageCircle,
  Pesquisa: IconSearch,
  Desenvolvimento: IconCode,
  Conteúdo: IconPencil,
  Web: IconWorld,
  Dados: IconDatabase,
  QA: IconBug,
};

function categoryName(skill: PluginSkill): string {
  /*
   * THE PACKAGE'S CATEGORY, IN THE READER'S LANGUAGE (#376, D15). It is the package's wording,
   * not a catalogue key, so an English page listed "Conteúdo" and "Dados" among English cards.
   */
  const name = localizePackageCategory(skill.category?.trim());
  return name || "Outros";
}

function SkillsPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const {
    new: isCreating,
    edit: editingSlug,
    install: installingSlug,
  } = Route.useSearch();
  const navigate = Route.useNavigate();
  // Creating wins if both are somehow set: it is the more recent intent, the same rule the agents
  // roster uses when `new` and `agent` arrive together.
  const showCreate = isCreating === true;
  const showEdit = !showCreate && editingSlug !== undefined;
  const showInstall = !showCreate && !showEdit && installingSlug !== undefined;
  const { data, isPending: skillsPending } = useQuery(
    pluginsPageQueryOptions(),
  );
  const { data: me, isPending: mePending } = useQuery(
    currentUserQueryOptions(),
  );
  /*
   * The Bots the person can see decide which grants count. A skill granted to a Bot outside this
   * list is not "installed" for them: the catalogue still offers it, and the panel only draws the
   * Bots they can act on.
   */
  const { data: agents, isPending: agentsPending } = useQuery(
    agentListQueryOptions(),
  );
  const loading = skillsPending || mePending || agentsPending;
  const [error, setError] = useState<string | null>(null);
  const [deletingSkill, setDeletingSkill] = useState<PluginSkill | null>(null);
  const [search, setSearch] = useState("");
  const [chosenTab, setChosenTab] = useState<SkillTab | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [origin, setOrigin] = useState<SkillGroup | "all">("all");
  const [sort, setSort] = useState<SkillSort>("name");

  const removeSkill = useMutation({
    ...removeSkillMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown.message),
    onSuccess: () => {
      setError(null);
      setDeletingSkill(null);
    },
  });

  /*
   * The server has ALREADY excluded skills this person may not see — `listSkills` scopes the query
   * to `owner_user_id is null or owner_user_id = me`, so somebody else's private skill is never read
   * into the process. These lines only sort what arrived into the things the page draws.
   */
  const skills = data?.skills ?? [];
  const visibleAgents = new Set((agents ?? []).map((agent) => agent.id));
  const visibleGrants = (skill: PluginSkill) =>
    skill.grantedTo.filter((id) => visibleAgents.has(id));
  const installed = (skill: PluginSkill) => visibleGrants(skill).length > 0;
  const meId = me?.id;
  const hasMine =
    skills.filter(
      (skill) => skillGroup(skill, meId) !== "catalogue" || installed(skill),
    ).length > 0;
  /* A returning person lands on what they have; the first visit lands on what they could add. */
  const tab: SkillTab = chosenTab ?? (hasMine ? "mine" : "discover");
  const tags = skillTagsIn(skills);
  const groups = arrangeSkills(skills, {
    tab,
    meId,
    installed,
    search,
    tag,
    origin,
    sort,
  });
  const anyDated = skills.some((skill) => (skill as ListedSkill).updatedAt);
  const installing = showInstall
    ? skills.find((skill) => skill.slug === installingSlug)
    : undefined;

  const openInstall = (slug: string) => navigate({ search: { install: slug } });
  const agentsLabel = (count: number) =>
    count === 1
      ? t("In {{count}} agent", { count })
      : t("In {{count}} agents", { count });

  const GROUP_TITLE: Record<SkillGroup, string> = {
    created: t("Created by you"),
    company: t("From the company"),
    elsewhere: t("Private to other people"),
    catalogue: t("From Turno and partners"),
  };

  const row = (skill: ListedSkill) => {
    const group = skillGroup(skill, meId);
    const own = group === "created";
    const carried = visibleGrants(skill);
    const { shown, more } = skillTags(skill);
    /*
     * Where a skill comes from is the title of the group it sits under ("From Turno and partners"),
     * so a row that said it again repeated it on every line. Only what the group does not say stays:
     * whose it is, in the group of skills private to other people.
     */
    const from =
      group !== "created" && group !== "company" && skill.readable === false
        ? t("private to {{name}}", {
            name: skill.ownerName ?? t("another person"),
          })
        : null;
    // What used to fill the row: how many Bots carry it, and its /command. Kept as the row's tooltip.
    const hint = [
      carried.length > 0 ? agentsLabel(carried.length) : null,
      carried.length > 0 ? `/${skill.slug}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <li
        className="group relative flex min-h-14 items-center gap-3 px-4 py-2 transition-colors hover:bg-muted/40 focus-within:bg-muted/40"
        data-testid={`skill-${skill.slug}`}
        key={skill.slug}
        title={hint || undefined}
      >
        <SkillIcon skill={skill} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <button
              className="truncate font-medium text-sm outline-none after:absolute after:inset-0 focus-visible:underline"
              onClick={() => openInstall(skill.slug)}
              type="button"
            >
              {skill.title}
            </button>
            {shown.map((label) => (
              <span
                className="hidden shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-muted-foreground text-xs sm:inline"
                key={label}
              >
                {t(label)}
              </span>
            ))}
            {more > 0 ? (
              <span className="hidden shrink-0 text-muted-foreground text-xs sm:inline">
                +{more}
              </span>
            ) : null}
          </div>
          <p className="truncate text-muted-foreground text-sm">
            {[from, skill.summary].filter(Boolean).join(" · ")}
          </p>
        </div>
        {(skill as ListedSkill).updatedAt ? (
          <time
            className="hidden shrink-0 text-muted-foreground text-xs tabular-nums md:block"
            dateTime={(skill as ListedSkill).updatedAt ?? undefined}
          >
            {new Date(
              (skill as ListedSkill).updatedAt as string,
            ).toLocaleDateString(i18n.language, {
              day: "numeric",
              month: "short",
            })}
          </time>
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={t("Actions for {{title}}", { title: skill.title })}
                className="relative z-10 shrink-0 md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100 md:data-[popup-open]:opacity-100"
                size="icon-sm"
                variant="ghost"
              >
                <IconDots />
              </Button>
            }
          />
          <DropdownMenuContent align="end">
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => openInstall(skill.slug)}>
                {t("Manage")}
              </DropdownMenuItem>
              {own ? (
                <DropdownMenuItem
                  onClick={() => navigate({ search: { edit: skill.slug } })}
                >
                  {t("Edit")}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onClick={() => openInstall(skill.slug)}>
                {t("Agents that use it")}
              </DropdownMenuItem>
              {own ? (
                /*
                 * Deleting is immediate and there is no undo, so it sits behind this menu and names
                 * the skill it destroys: a menu opened over the wrong row is the ordinary way this
                 * goes wrong.
                 */
                <DropdownMenuItem
                  onClick={() => {
                    setError(null);
                    setDeletingSkill(skill);
                  }}
                  variant="destructive"
                >
                  {t("Remove {{title}}", { title: skill.title })}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </li>
    );
  };

  const filtering = origin !== "all" || tag !== null || search.trim() !== "";

  return (
    <>
      <DetailPanel
        detail={
          showCreate ? (
            <NewSkill />
          ) : editingSlug ? (
            <EditSkill slug={editingSlug} />
          ) : installing ? (
            <InstallSkill
              isAdmin={me?.role === "admin"}
              mine={me?.id !== undefined && installing.ownerUserId === me.id}
              skill={installing}
            />
          ) : null
        }
        onClose={() => navigate({ search: {} })}
        open={
          showCreate || showEdit || (showInstall && installing !== undefined)
        }
      >
        <CapabilitiesShell
          action={
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button size="sm">
                    <IconPlus />
                    {t("Add")}
                    <IconChevronDown />
                  </Button>
                }
              />
              <DropdownMenuContent align="end">
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    render={(props) => (
                      <Link
                        search={{ new: true }}
                        to="/capabilities/skills"
                        {...props}
                      />
                    )}
                  >
                    {t("Write")}
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled>
                    {t("Install from a file")}
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled>
                    {t("Ask an agent")}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          }
          toolbar={
            <div className="flex flex-wrap items-center gap-2">
              <Tabs
                onValueChange={(value) => setChosenTab(value as SkillTab)}
                value={tab}
              >
                <TabsList>
                  <TabsTrigger value="mine">{t("Mine")}</TabsTrigger>
                  <TabsTrigger value="discover">{t("Discover")}</TabsTrigger>
                </TabsList>
              </Tabs>
              <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-2 sm:flex-none">
                <InputGroup className="h-8 min-w-0 flex-1 border-border bg-muted/40 shadow-none sm:w-64 sm:flex-none">
                  <InputGroupAddon>
                    <IconSearch aria-hidden="true" className="size-4" />
                  </InputGroupAddon>
                  <InputGroupInput
                    aria-label={t("Search skills")}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder={t("Search")}
                    value={search}
                  />
                </InputGroup>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        aria-label={t("Filter")}
                        size="icon-sm"
                        variant={
                          filtering && search.trim() === ""
                            ? "secondary"
                            : "outline"
                        }
                      >
                        <IconFilter />
                      </Button>
                    }
                  />
                  <DropdownMenuContent align="end" className="min-w-48">
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>{t("Origin")}</DropdownMenuLabel>
                      <DropdownMenuRadioGroup
                        onValueChange={(value) =>
                          setOrigin(value as SkillGroup | "all")
                        }
                        value={origin}
                      >
                        <DropdownMenuRadioItem value="all">
                          {t("All")}
                        </DropdownMenuRadioItem>
                        {SKILL_GROUP_ORDER.map((group) => (
                          <DropdownMenuRadioItem key={group} value={group}>
                            {GROUP_TITLE[group]}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuGroup>
                    {tags.length > 0 ? (
                      <DropdownMenuGroup>
                        <DropdownMenuSeparator />
                        <DropdownMenuLabel>{t("Label")}</DropdownMenuLabel>
                        <DropdownMenuRadioGroup
                          onValueChange={(value) =>
                            setTag(value === "" ? null : value)
                          }
                          value={tag ?? ""}
                        >
                          <DropdownMenuRadioItem value="">
                            {t("All")}
                          </DropdownMenuRadioItem>
                          {tags.map((name) => (
                            <DropdownMenuRadioItem key={name} value={name}>
                              {t(name)}
                            </DropdownMenuRadioItem>
                          ))}
                        </DropdownMenuRadioGroup>
                      </DropdownMenuGroup>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        aria-label={t("Sort")}
                        size="icon-sm"
                        variant="outline"
                      >
                        <IconArrowsSort />
                      </Button>
                    }
                  />
                  <DropdownMenuContent align="end">
                    <DropdownMenuRadioGroup
                      onValueChange={(value) => setSort(value as SkillSort)}
                      value={sort}
                    >
                      <DropdownMenuRadioItem value="name">
                        {t("Name")}
                      </DropdownMenuRadioItem>
                      {anyDated ? (
                        <DropdownMenuRadioItem value="recent">
                          {t("Most recent")}
                        </DropdownMenuRadioItem>
                      ) : null}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          }
        >
          {error ? (
            <p className="mt-4 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}

          {/*
           * A Bot's proposed skills wait here for the person (`LEARN-LOOP`, #115, fatia 2). This is
           * the Skills page the app's own menu opens, so a proposal is never left where nobody looks;
           * the settings and admin Skills pages show the same list.
           */}
          <PendingSkillProposals />

          {loading ? (
            <div className="grid gap-2">
              {["one", "two", "three", "four"].map((slot) => (
                <Skeleton className="h-14 rounded-lg" key={slot} />
              ))}
            </div>
          ) : !data ? (
            <p className="text-destructive text-sm" role="alert">
              {t("Couldn't load your skills. Reload the page.")}
            </p>
          ) : groups.length === 0 ? (
            <PageEmpty
              icon={IconBolt}
              title={
                filtering
                  ? search.trim()
                    ? t("Nothing matches “{{search}}”.", {
                        search: search.trim(),
                      })
                    : t("No skills match these filters.")
                  : tab === "mine" || skills.length === 0
                    ? t("No skills yet. Write one with Add.")
                    : t("No skills to discover right now.")
              }
            />
          ) : (
            groups.map(({ group, skills: rows }) => (
              <PageSection
                action={
                  <span className="text-muted-foreground text-sm tabular-nums">
                    {rows.length}
                  </span>
                }
                className="first:mt-0"
                key={group}
                title={GROUP_TITLE[group]}
              >
                <ul className="mt-4 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card dark:border-transparent">
                  {rows.map(row)}
                </ul>
              </PageSection>
            ))
          )}
        </CapabilitiesShell>
      </DetailPanel>
      <Dialog
        onOpenChange={(open) => {
          if (!open) setDeletingSkill(null);
        }}
        open={deletingSkill !== null}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("Delete {{title}}?", { title: deletingSkill?.title ?? "" })}
            </DialogTitle>
            <DialogDescription>{t("You can't undo this.")}</DialogDescription>
          </DialogHeader>
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              onClick={() => setDeletingSkill(null)}
              size="sm"
              variant="ghost"
            >
              {t("Cancel")}
            </Button>
            <Button
              disabled={removeSkill.isPending}
              onClick={() => {
                if (deletingSkill) removeSkill.mutate(deletingSkill.slug);
              }}
              size="sm"
              variant="destructive"
            >
              {removeSkill.isPending ? t("Deleting…") : t("Delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** One skill's drawer: what it does, the apps it needs and the Bots that carry it. */
/** The skill's 32px mark: the official logo of the first app it needs, else its category's icon. */
function SkillIcon({ skill }: { skill: PluginSkill }) {
  const markId = skillMarkId(skill);
  const plugins = useQuery(pluginsPageQueryOptions());
  const id = [
    ...new Set(
      skill.tools.map((ref) =>
        ref.startsWith("@") ? "research" : (ref.split("/")[0] ?? ""),
      ),
    ),
  ].find(Boolean);
  const Icon = CATEGORY_ICONS[categoryName(skill)] ?? IconBolt;
  /* The server's own upload, when the app has one: the initial is for an app with no artwork at all. */
  const server = plugins.data?.servers.find((one) => one.id === id);
  return (
    <span
      aria-hidden="true"
      className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-muted"
    >
      {markId ? (
        <BrandMark className="size-5" id={markId} name={markId} />
      ) : id === "research" ? (
        <IconWorld className="size-4 text-muted-foreground" />
      ) : id ? (
        <VendorMark
          className="size-5"
          id={id}
          logo={server?.logo}
          name={server?.title ?? id}
        />
      ) : (
        <Icon className="size-4 text-muted-foreground" />
      )}
    </span>
  );
}

export function InstallSkill({
  skill,
  isAdmin,
  mine = false,
}: {
  skill: PluginSkill;
  isAdmin: boolean;
  /** The skill is the reader's own, so it opens with the way to change it. */
  mine?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = Route.useNavigate();
  const plugins = useQuery(pluginsPageQueryOptions());
  const connections = useQuery(connectionsQueryOptions());
  const connected = new Set(
    personalConnections(connections.data?.connections ?? []).map(
      (row) => row.serverId,
    ),
  );
  const appIds = [
    ...new Set(
      skill.tools.map((ref) =>
        ref.startsWith("@") ? "research" : (ref.split("/")[0] ?? ""),
      ),
    ),
  ].filter(Boolean);

  const appState = (id: string) => {
    if (id === "research")
      return {
        title: t("Web research"),
        logo: undefined,
        connected: true,
        to: null as string | null,
      };
    const server = plugins.data?.servers.find((one) => one.id === id);
    const entry = plugins.data?.catalogue.find((one) => one.key === id);
    const state =
      server !== undefined &&
      (entry?.auth !== "user-oauth" || connected.has(id));
    return {
      title: t(server?.title ?? entry?.title ?? id),
      logo: server?.logo,
      connected: state,
      to: state ? null : `/connections/${id}`,
    };
  };

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-5 p-8">
      <header className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-muted-foreground text-xs">
            {skill.category?.trim() || t("Other")}
          </p>
          <h1 className="mt-1 font-semibold text-2xl">{skill.title}</h1>
          <code className="mt-1 block font-mono text-(--text-brand) text-xs">
            /{skill.slug}
          </code>
          {skill.summary ? (
            <p className="mt-2 text-muted-foreground text-sm">
              {skill.summary}
            </p>
          ) : null}
        </div>
        {mine ? (
          <Button
            className="shrink-0"
            onClick={() => navigate({ search: { edit: skill.slug } })}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("Edit")}
          </Button>
        ) : null}
      </header>

      {skill.readable === false ? (
        <p className="text-muted-foreground text-sm">
          {t("Private skill of {{name}}.", {
            name: skill.ownerName ?? t("another person"),
          })}{" "}
          {t(
            "Its instructions are only shown to the person who wrote it. The agents below still offer it.",
          )}
        </p>
      ) : skill.instructions ? (
        <section>
          <h2 className="font-semibold text-base">{t("Instructions")}</h2>
          <div className="mt-2 max-h-96 overflow-auto break-words rounded-lg border border-border p-4 text-sm">
            <A2UIMarkdown text={skill.instructions} />
          </div>
        </section>
      ) : null}

      {appIds.length > 0 ? (
        <section>
          <h2 className="font-semibold text-base">
            {t("Apps this skill needs")}
          </h2>
          <ul className="mt-2 space-y-2">
            {appIds.map((id) => {
              const app = appState(id);
              return (
                <li
                  className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2"
                  key={id}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="grid size-7 shrink-0 place-items-center rounded-md border border-border bg-white text-zinc-900">
                      {id === "research" ? (
                        <IconWorld className="size-4 text-muted-foreground" />
                      ) : markFor(id) ? (
                        <BrandMark
                          className="size-4"
                          id={id}
                          name={app.title}
                          surface="light"
                        />
                      ) : (
                        <VendorMark
                          className="size-4"
                          id={id}
                          logo={app.logo}
                          name={app.title}
                          surface="light"
                        />
                      )}
                    </span>
                    <span className="truncate text-sm">{app.title}</span>
                  </span>
                  {app.connected ? (
                    <span className="text-emerald-600 text-xs dark:text-emerald-400">
                      {t("Connected")}
                    </span>
                  ) : app.to ? (
                    <Link
                      className="text-xs underline underline-offset-2"
                      to={app.to as never}
                    >
                      {t("Not connected")}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground text-xs">
                      {t("Not connected")}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {skill.license || skill.sourceUrl ? (
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
          {skill.license ? (
            <span className="rounded-md border border-border px-2 py-1">
              {t("License")}: {skill.license}
            </span>
          ) : null}
          {skill.sourceUrl ? (
            <a
              className="rounded-md border border-border px-2 py-1 hover:text-foreground"
              href={skill.sourceUrl}
              rel="noreferrer"
              target="_blank"
            >
              {t("View original")}
            </a>
          ) : null}
        </div>
      ) : null}

      {/*
       * The server is the one that decides: an administrator may place a catalogue skill on any
       * Bot, and a member is refused with the server's own sentence. `SkillAgents` shows that
       * sentence, so the panel does not pre-empt the refusal with a rule of its own.
       */}
      <SkillAgents
        all={isAdmin}
        grantedTo={skill.grantedTo}
        shared={skill.ownerUserId === null}
        slug={skill.slug}
        title={skill.title}
      />
    </div>
  );
}
