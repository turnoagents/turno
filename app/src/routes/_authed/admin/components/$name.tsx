import {
  IconAlertTriangle,
  IconChevronRight,
  IconClock,
  IconCode,
  IconDatabase,
  IconFileText,
  IconTag,
  IconUsers,
  IconWorld,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AdminComponentPreview } from "@/components/component-preview";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { parentLink } from "@/components/layout/parent-place";
import { SettingsItemBackground } from "@/components/settings/background";
import { SettingsPage } from "@/components/settings/settings-page";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { LoadError, LoadingRows } from "@/components/ui/load-state";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import i18n from "@/i18n";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  componentDescription,
  componentTitle,
} from "@/lib/components/component-words";
import {
  saveComponentDraftMutationOptions,
  setComponentFunctionMutationOptions,
  setComponentGrantMutationOptions,
  setComponentPublishedMutationOptions,
} from "@/lib/components/mutations";
import {
  type ComponentRecord,
  componentListQueryOptions,
  type DataFunctionSummary,
  dataFunctionsQueryOptions,
} from "@/lib/components/queries";
import { RENDERABLE_NAMES } from "@/lib/copilot/gallery-registry";
import { queryClient } from "@/query-client";

/**
 * Governance for one compiled component: publication, per-Bot grants, the model-facing description,
 * and which data functions it may read.
 */
/** The same way back from every state this route can be in. */
const BACK = {
  label: "UI components",
  linkProps: parentLink("/admin/components"),
} as const;

export const Route = createFileRoute("/_authed/admin/components/$name")({
  component: RouteComponent,
});

function RouteComponent() {
  const { t } = useTranslation();
  const { name } = Route.useParams();
  const components = useQuery(componentListQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const dataFunctions = useQuery(dataFunctionsQueryOptions());

  const setGrant = useMutation(setComponentGrantMutationOptions(queryClient));
  const setFunction = useMutation(
    setComponentFunctionMutationOptions(queryClient),
  );
  const setPublished = useMutation(
    setComponentPublishedMutationOptions(queryClient),
  );
  const saveDraft = useMutation(saveComponentDraftMutationOptions(queryClient));

  /*
   * Read out of the list rather than held in state, so a change made here is reflected here.
   */
  const component = components.data?.find((entry) => entry.name === name);
  const backButton = { label: t(BACK.label), linkProps: BACK.linkProps };

  /*
   * Pending first and drawing nothing: there is no loading placeholder in this app, and the
   * alternative here is worse than a blank — "no such component" while the list is still in flight
   * says something false about a component that is about to appear.
   */
  if (components.isPending) {
    return (
      <SettingsPage backButton={backButton} title={t("Components")}>
        <LoadingRows className="mt-8" rows={4} />
      </SettingsPage>
    );
  }

  if (components.error) {
    return (
      <SettingsPage backButton={backButton} title={t("Components")}>
        <LoadError
          className="mt-8"
          message={t("Couldn't load components.")}
          onRetry={() => void components.refetch()}
          retrying={components.isFetching}
        />
      </SettingsPage>
    );
  }

  if (!component) {
    /*
     * A name in the URL is a claim, not a promise: it can be stale, mistyped, or a component this
     * build no longer ships.
     */
    return (
      <SettingsPage
        backButton={backButton}
        description={t("There is no component with that name.")}
        title={t("No such component")}
      >
        <Empty className="mt-12 min-h-[30dvh] border border-dashed">
          <EmptyHeader>
            <EmptyTitle>{name}</EmptyTitle>
            <EmptyDescription className="text-pretty">
              {t(
                "It may have been renamed, or this deployment no longer ships it.",
              )}
            </EmptyDescription>
          </EmptyHeader>
          <Button
            render={<Link to="/admin/components" />}
            size="sm"
            variant="outline"
          >
            {t("Back to components")}
          </Button>
        </Empty>
      </SettingsPage>
    );
  }

  return (
    /*
     * Keyed on the name so the draft is seeded from the component actually being looked at. The
     * route component is reused when only the parameter changes, so without it the text held from
     * the last one opened would be what a save wrote back.
     */
    <ComponentDetail
      bots={agents.data ?? []}
      component={component}
      dataFunctions={dataFunctions.data ?? []}
      key={component.name}
      mutationError={setPublished.error}
      onPublish={(published) => setPublished.mutate({ name, published })}
      onSaveDraft={(description) =>
        saveDraft.mutateAsync({ description, name })
      }
      onSetFunction={(functionName, granted) =>
        setFunction.mutateAsync({ functionName, granted, name })
      }
      onSetGrant={(agentId, granted) =>
        setGrant.mutateAsync({ agentId, granted, name })
      }
    />
  );
}

/** Which sub-dialog is open, if any. */
type Sheet = "description" | "grants" | "functions" | null;

/**
 * A row that states something and cannot be changed. No chevron, because there is nothing behind it.
 */
function FactRow({
  icon,
  label,
  children,
}: {
  icon: ReactNode;
  label: string;
  children: ReactNode;
}) {
  return (
    <Item size="sm">
      <ItemMedia variant="icon">{icon}</ItemMedia>
      <ItemContent>
        <ItemTitle>{label}</ItemTitle>
      </ItemContent>
      <ItemActions className="text-muted-foreground text-sm">
        {children}
      </ItemActions>
    </Item>
  );
}

/**
 * A row whose detail is a dialog. The whole row is the button, as it is in the settings screens this
 * follows — a chevron on the right announces where it goes, but it is not the only thing you can hit.
 */
function SheetRow({
  icon,
  label,
  summary,
  onOpen,
  testId,
}: {
  icon: ReactNode;
  label: string;
  summary: string;
  onOpen: () => void;
  testId: string;
}) {
  return (
    <Item
      className="w-full text-left transition-colors hover:bg-muted/50"
      /*
       * No children on the render element. `useRender` merges props, and children given here would
       * replace the row's own — which is how this first drew as three empty rows. The button takes
       * its accessible name from the title and summary inside instead.
       */
      render={<button data-testid={testId} onClick={onOpen} type="button" />}
      size="sm"
    >
      <ItemMedia variant="icon">{icon}</ItemMedia>
      <ItemContent>
        <ItemTitle>{label}</ItemTitle>
        <ItemDescription>{summary}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/**
 * One component in full: what it is, what it looks like, what the model is told about it, and who
 * may use it.
 *
 * Settings-screen shape rather than a form. Each row states where something stands and, if it can be
 * changed, opens a dialog to change it; nothing is saved by a button at the bottom of the page,
 * because there is no page-level state to save. Publication and the grants take effect as they are
 * switched, and the description is the one thing held while it is being typed — which is why it is
 * the only dialog with a Cancel.
 */
function ComponentDetail({
  component,
  bots,
  dataFunctions,
  mutationError,
  onSetGrant,
  onSetFunction,
  onPublish,
  onSaveDraft,
}: {
  component: ComponentRecord;
  bots: { id: string; name: string }[];
  dataFunctions: DataFunctionSummary[];
  mutationError: unknown;
  onSetGrant: (agentId: string, granted: boolean) => Promise<void>;
  onSetFunction: (functionName: string, granted: boolean) => Promise<void>;
  onPublish: (published: boolean) => void;
  onSaveDraft: (description: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [draft, setDraft] = useState(component.draftDescription);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const inFlightGrants = useRef<Set<string>>(new Set());
  const [pendingGrants, setPendingGrants] = useState<Record<string, boolean>>(
    {},
  );
  const [grantErrors, setGrantErrors] = useState<Record<string, string>>({});
  const inFlightFunctions = useRef<Set<string>>(new Set());
  const [pendingFunctions, setPendingFunctions] = useState<
    Record<string, boolean>
  >({});
  const [functionErrors, setFunctionErrors] = useState<Record<string, string>>(
    {},
  );

  async function handleSaveDraft() {
    if (savingDraft) return;
    setSavingDraft(true);
    setDraftError(null);
    try {
      await onSaveDraft(draft);
      setSheet(null);
    } catch (err) {
      setDraftError(
        err instanceof Error && err.message
          ? err.message
          : t("Couldn't save the description. Try again."),
      );
    } finally {
      setSavingDraft(false);
    }
  }

  async function handleToggleGrant(agentId: string, next: boolean) {
    if (inFlightGrants.current.has(agentId)) return;
    inFlightGrants.current.add(agentId);
    setPendingGrants((prev) => ({ ...prev, [agentId]: next }));
    setGrantErrors((prev) => {
      if (!(agentId in prev)) return prev;
      const copy = { ...prev };
      delete copy[agentId];
      return copy;
    });
    try {
      await onSetGrant(agentId, next);
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : t("Couldn't save that change. Try again.");
      setGrantErrors((prev) => ({ ...prev, [agentId]: message }));
    } finally {
      inFlightGrants.current.delete(agentId);
      setPendingGrants((prev) => {
        const copy = { ...prev };
        delete copy[agentId];
        return copy;
      });
    }
  }

  async function handleToggleFunction(functionName: string, next: boolean) {
    if (inFlightFunctions.current.has(functionName)) return;
    inFlightFunctions.current.add(functionName);
    setPendingFunctions((prev) => ({ ...prev, [functionName]: next }));
    setFunctionErrors((prev) => {
      if (!(functionName in prev)) return prev;
      const copy = { ...prev };
      delete copy[functionName];
      return copy;
    });
    try {
      await onSetFunction(functionName, next);
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : t("Couldn't save that change. Try again.");
      setFunctionErrors((prev) => ({ ...prev, [functionName]: message }));
    } finally {
      inFlightFunctions.current.delete(functionName);
      setPendingFunctions((prev) => {
        const copy = { ...prev };
        delete copy[functionName];
        return copy;
      });
    }
  }
  const backButton = { label: t(BACK.label), linkProps: BACK.linkProps };
  const withheld = new Set(component.withheldFrom);
  const heldFunctions = new Set(component.functions);
  const renderable =
    RENDERABLE_NAMES.has(component.name) || component.kind === "sandboxed";

  const granted = bots.filter((bot) => !withheld.has(bot.id));
  const held = dataFunctions.filter((fn) => heldFunctions.has(fn.name));

  const grantSummary =
    bots.length === 0
      ? t("No agents yet")
      : granted.length === bots.length
        ? t("All {{count}} agents", { count: bots.length })
        : granted.length === 0
          ? t("No agents")
          : t("{{granted}} of {{total}} agents", {
              granted: granted.length,
              total: bots.length,
            });

  const functionSummary =
    dataFunctions.length === 0
      ? t("This deployment has no data functions")
      : held.length === 0
        ? t("Nothing. It shows only what the agent passes it.")
        : held.map((fn) => fn.name).join(", ");

  return (
    <SettingsPage
      backButton={backButton}
      description={
        componentDescription(component.name, component.publishedDescription) ??
        t("Not published. No agent can see it.")
      }
      title={componentTitle(component.name, component.title)}
    >
      {/*
       * The render at the top of the page. Bordered and rounded rather than bleeding to the edges:
       * inside a prose column that is what the tiles do, and a page has no dialog edge to reach for.
       */}
      <div className="relative mt-8 aspect-[2/1] overflow-hidden rounded-lg border border-border bg-card">
        <div className="absolute inset-0">
          <SettingsItemBackground className="h-full w-full" />
        </div>
        <div className="absolute inset-0 z-10">
          <AdminComponentPreview kind={component.kind} name={component.name} />
        </div>
      </div>

      {mutationError ? (
        <p className="mt-6 text-destructive text-sm" role="alert">
          {mutationError instanceof Error && mutationError.message
            ? mutationError.message
            : t("Couldn't save that change. Try again.")}
        </p>
      ) : null}

      <PageSection
        description={t(
          "Describe this component and choose which agents can display it.",
        )}
        title={t("Configuration")}
      >
        <PageRows>
          {/*
           * First, and only when it applies: a component this build cannot draw is a fact that
           * outranks everything under it, because none of it can have any effect.
           */}
          {renderable ? null : (
            <>
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconAlertTriangle className="text-amber-600 dark:text-amber-400" />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t("Not in this build")}</ItemTitle>
                  <ItemDescription>
                    {t(
                      "Turno can't draw it. The settings below have no effect.",
                    )}
                  </ItemDescription>
                </ItemContent>
              </Item>
              <Separator />
            </>
          )}

          <Item size="sm">
            <ItemMedia variant="icon">
              <IconWorld />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t("Published")}</ItemTitle>
              <ItemDescription>
                {component.published
                  ? t("Agents can answer with it.")
                  : t("No agent can use it.")}
                {component.hasUnpublishedChanges
                  ? ` ${t("The description has unpublished changes.")}`
                  : null}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label={t("Published")}
                checked={component.published}
                data-testid={`publish-${component.name}`}
                onCheckedChange={onPublish}
              />
            </ItemActions>
          </Item>

          <Separator />

          <SheetRow
            icon={<IconFileText />}
            label={t("Description")}
            onOpen={() => {
              setDraft(component.draftDescription);
              setDraftError(null);
              setSheet("description");
            }}
            summary={
              componentDescription(
                component.name,
                component.draftDescription,
              ) || t("Nothing yet")
            }
            testId={`description-${component.name}`}
          />

          <Separator />

          <SheetRow
            icon={<IconUsers />}
            label={t("Available to")}
            onOpen={() => setSheet("grants")}
            summary={grantSummary}
            testId={`grants-${component.name}`}
          />

          <Separator />

          <SheetRow
            icon={<IconDatabase />}
            label={t("Can read")}
            onOpen={() => setSheet("functions")}
            summary={functionSummary}
            testId={`functions-${component.name}`}
          />
        </PageRows>
      </PageSection>

      <PageSection title={t("Details")}>
        <PageRows>
          <FactRow icon={<IconTag />} label={t("Kind")}>
            {component.kind}
          </FactRow>
          <Separator />
          <FactRow icon={<IconCode />} label={t("Called as")}>
            <code className="rounded bg-foreground/5 px-1.5 py-0.5 text-xs">
              {component.name}
            </code>
          </FactRow>
          <Separator />
          <FactRow icon={<IconClock />} label={t("Last changed")}>
            {component.updatedBy
              ? t("{{date}} by {{name}}", {
                  date: new Date(component.updatedAt).toLocaleString(
                    i18n.language,
                  ),
                  name: component.updatedBy,
                })
              : new Date(component.updatedAt).toLocaleString(i18n.language)}
          </FactRow>
        </PageRows>
      </PageSection>

      {/*
       * The one dialog holding state of its own, so the one with something to discard. The draft is
       * reset on close either way, so reopening reads what is actually stored rather than what was
       * abandoned.
       */}
      <Dialog
        onOpenChange={(open) => {
          if (!open && !savingDraft) {
            setSheet(null);
            setDraft(component.draftDescription);
            setDraftError(null);
          }
        }}
        open={sheet === "description"}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Description")}</DialogTitle>
            <DialogDescription>
              {t(
                "What the model reads when it decides to use this. It has no effect until the component is published.",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4">
            <Textarea
              aria-label={t("Description")}
              disabled={savingDraft}
              onChange={(event) => setDraft(event.target.value)}
              rows={6}
              value={draft}
            />
            {draftError ? (
              <p className="mt-2 text-destructive text-sm" role="alert">
                {draftError}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button
              disabled={savingDraft}
              onClick={() => {
                setSheet(null);
                setDraft(component.draftDescription);
                setDraftError(null);
              }}
              size="sm"
              variant="ghost"
            >
              {t("Cancel")}
            </Button>
            <Button
              disabled={savingDraft}
              onClick={() => void handleSaveDraft()}
              size="sm"
            >
              {t("Save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Grants take effect as they are switched, so there is nothing here to save or to discard. */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setSheet(null);
            setGrantErrors({});
          }
        }}
        open={sheet === "grants"}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Available to")}</DialogTitle>
            <DialogDescription>
              {t(
                "Turn an agent off and it never learns this component exists. Changes apply right away.",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4">
            {bots.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("No agents yet.")}
              </p>
            ) : (
              <div className="flex flex-col">
                {bots.map((bot, index) => {
                  const has = !withheld.has(bot.id);
                  const isPending = bot.id in pendingGrants;
                  const checked = isPending ? pendingGrants[bot.id] : has;
                  const error = grantErrors[bot.id];
                  return (
                    <div key={bot.id}>
                      {index === 0 ? null : <Separator />}
                      <Item size="sm">
                        <ItemContent>
                          <ItemTitle>{bot.name}</ItemTitle>
                          {error ? (
                            <p
                              className="text-destructive text-xs"
                              role="alert"
                            >
                              {error}
                            </p>
                          ) : null}
                        </ItemContent>
                        <ItemActions>
                          <Switch
                            aria-label={bot.name}
                            checked={checked}
                            data-testid={`grant-${component.name}-${bot.id}`}
                            disabled={isPending}
                            onCheckedChange={(next) =>
                              void handleToggleGrant(bot.id, next)
                            }
                          />
                        </ItemActions>
                      </Item>
                    </div>
                  );
                })}
              </div>
            )}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button
              onClick={() => {
                setSheet(null);
                setGrantErrors({});
              }}
              size="sm"
            >
              {t("Done")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setSheet(null);
            setFunctionErrors({});
          }
        }}
        open={sheet === "functions"}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Can read")}</DialogTitle>
            <DialogDescription>
              {t(
                "The data this component can fetch to draw itself. This is separate from Available to. With all of these off, it shows only what the agent passes it. Every read shows in Audit. Changes apply right away.",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4">
            {dataFunctions.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("This deployment has no data functions.")}
              </p>
            ) : (
              <div className="flex flex-col">
                {dataFunctions.map((fn, index) => {
                  const has = heldFunctions.has(fn.name);
                  const isPending = fn.name in pendingFunctions;
                  const checked = isPending ? pendingFunctions[fn.name] : has;
                  const error = functionErrors[fn.name];
                  return (
                    <div key={fn.name}>
                      {index === 0 ? null : <Separator />}
                      <Item size="sm">
                        <ItemContent>
                          <ItemTitle>{fn.name}</ItemTitle>
                          <ItemDescription>{fn.description}</ItemDescription>
                          {error ? (
                            <p
                              className="text-destructive text-xs"
                              role="alert"
                            >
                              {error}
                            </p>
                          ) : null}
                        </ItemContent>
                        <ItemActions>
                          <Switch
                            aria-label={fn.name}
                            checked={checked}
                            data-testid={`function-${component.name}-${fn.name}`}
                            disabled={isPending}
                            onCheckedChange={(next) =>
                              void handleToggleFunction(fn.name, next)
                            }
                          />
                        </ItemActions>
                      </Item>
                    </div>
                  );
                })}
              </div>
            )}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button
              onClick={() => {
                setSheet(null);
                setFunctionErrors({});
              }}
              size="sm"
            >
              {t("Done")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsPage>
  );
}
