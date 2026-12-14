import {
  IconBrain,
  IconChartBar,
  IconChevronRight,
  IconCloud,
  IconCube,
  IconKey,
  IconSearch,
  IconShieldLock,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { HarnessMark } from "@/components/agents/harness-mark";
import { PageEmpty, PageRows } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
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
import i18n from "@/i18n";
import { modelUsageQueryOptions } from "@/lib/enterprise/queries";
import { markFor } from "@/lib/marks";
import {
  fullModelName,
  providerOfModel,
  vendorRank,
} from "@/lib/models/by-provider";
import { effortLabel } from "@/lib/models/effort";
import {
  availableModelsQueryOptions,
  type ModelOption,
  type ModelSource,
} from "@/lib/models/queries";
import { ControlsSection } from "./controls-section";
import { ProviderLabel, useProviderIdentity } from "./provider-models";

/** Who serves the models, by the name an admin knows it by. */
const SOURCE_NAMES: Record<ModelSource, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  xai: "xAI",
  gateway: "OpenAI-compatible endpoint",
  chatgpt: "ChatGPT plan",
  claude: "Claude plan",
};

/**
 * The mark that stands beside a source, from `shared/marks`. A Claude plan is Claude's own; a
 * ChatGPT plan is OpenAI's, whose mark ChatGPT itself uses. An endpoint is nobody's, so that row
 * gets a plain icon. Nothing is drawn to stand in for a missing mark.
 */
const SOURCE_VENDORS: Partial<Record<ModelSource, string>> = {
  openai: "openai",
  anthropic: "anthropic",
  google: "google",
  xai: "xai",
  chatgpt: "openai",
  claude: "claude",
};

/**
 * Admin, Providers: what serves the models built-in Bots run on. One today, read from the
 * deployment's configuration; a row each once a deployment can hold more than one.
 */
export function ProviderSection() {
  const { t } = useTranslation();
  const available = useQuery(availableModelsQueryOptions());
  return (
    <ControlsSection
      description={t(
        "Built-in agents and the framework picked at setup run on models from this provider.",
      )}
      title={t("Connected")}
    >
      {() => {
        if (available.isPending) return null;
        if (available.error)
          return (
            <p className="mt-4 text-destructive text-sm" role="alert">
              {t("Couldn't load the provider. Reload the page.")}
            </p>
          );
        const { source } = available.data;
        const name = t(SOURCE_NAMES[source] ?? source);
        const vendor = SOURCE_VENDORS[source];
        const count = available.data.models.length;
        return (
          <PageRows>
            <Item size="sm">
              {vendor && markFor(vendor) ? (
                <ItemMedia>
                  <HarnessMark id={vendor} name={name} />
                </ItemMedia>
              ) : (
                <ItemMedia variant="icon">
                  <IconCloud />
                </ItemMedia>
              )}
              <ItemContent>
                <ItemTitle>{name}</ItemTitle>
                <ItemDescription>
                  {available.data.listed
                    ? t(
                        count === 1
                          ? "Default {{model}} · {{count}} model listed"
                          : "Default {{model}} · {{count}} models listed",
                        { model: available.data.default, count },
                      )
                    : t("Default {{model}} · couldn't read its models", {
                        model: available.data.default,
                      })}
                </ItemDescription>
              </ItemContent>
            </Item>
          </PageRows>
        );
      }}
    </ControlsSection>
  );
}

/**
 * Admin, Providers: what people pick from in a conversation. Everything the credential lists for
 * one person on their own machine; in a team, the models allowed below, and until there are any,
 * the default only. No switch: what is allowed says it.
 */
export function ModelChoiceSection() {
  const { t } = useTranslation();
  const available = useQuery(availableModelsQueryOptions());
  return (
    <ControlsSection
      description={() => {
        const data = available.data;
        if (!data)
          return t("Which models people can pick in each conversation.");
        return data.exposure === "all"
          ? t(
              "People can pick any model your provider lists, and its thinking level, in each conversation. Agents run on {{model}} until somebody picks another.",
              { model: data.default },
            )
          : t(
              "People pick among the models you allow below, and their thinking level, in each conversation. Until you allow one, every conversation runs on {{model}}.",
              { model: data.default },
            );
      }}
      title={t("In conversations")}
    >
      {({ data }) => {
        const listing = available.data;
        if (!listing) return null;
        const allowed = data.settings.modelAllowlist.models.filter((name) =>
          listing.models.some(
            (model) => fullModelName(listing, model) === name,
          ),
        ).length;
        const count = listing.models.length;
        return (
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconBrain />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  {listing.exposure === "all"
                    ? t("Every listed model")
                    : allowed === 0
                      ? t("No models allowed yet")
                      : allowed === 1
                        ? t("{{count}} model allowed", { count: allowed })
                        : t("{{count}} models allowed", { count: allowed })}
                </ItemTitle>
                <ItemDescription>
                  {listing.exposure === "all"
                    ? t(
                        count === 1
                          ? "{{count}} model, kept current from your provider."
                          : "{{count}} models, kept current from your provider.",
                        { count },
                      )
                    : allowed === 0
                      ? t(
                          "People don't see a model picker. Allow models below to offer them.",
                        )
                      : t(
                          "People see them in the composer's model picker, with the default.",
                        )}
                </ItemDescription>
              </ItemContent>
            </Item>
          </PageRows>
        );
      }}
    </ControlsSection>
  );
}

/** What the allowed-models row says: the models themselves, the first few by name. */
export function allowedSummary(models: readonly string[]): string {
  if (models.length === 0) return i18n.t("None listed");
  if (models.length <= 3) return models.join(", ");
  return i18n.t("{{models}} and {{count}} more", {
    models: models.slice(0, 3).join(", "),
    count: models.length - 3,
  });
}

/** Admin, Providers: the allowlist every Bot's model is checked against. */
export function ModelAllowlistSection() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <ControlsSection
      description={t(
        "The models people may pick in each conversation. With Only allowed models on, an agent on any other model is refused before it runs, and a remote agent's own model is checked too.",
      )}
      title={t("Allowed models")}
    >
      {({ data, setSetting, saving }) => {
        const { modelAllowlist } = data.settings;
        return (
          <>
            <PageRows>
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconShieldLock />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t("Only allowed models")}</ItemTitle>
                  <ItemDescription>
                    {modelAllowlist.enabled
                      ? t("Agents can only run on the models listed below.")
                      : t(
                          "Off. Runs on other models, a remote agent's own included, aren't refused.",
                        )}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Switch
                    aria-label={t("Only allowed models")}
                    checked={modelAllowlist.enabled}
                    disabled={saving}
                    onCheckedChange={(enabled) =>
                      setSetting("modelAllowlist", {
                        ...modelAllowlist,
                        enabled,
                      })
                    }
                  />
                </ItemActions>
              </Item>
              <Separator />
              <Item
                render={<button onClick={() => setOpen(true)} type="button" />}
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconKey />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t("Allowed models")}</ItemTitle>
                  <ItemDescription>
                    {allowedSummary(modelAllowlist.models)}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </PageRows>
            {/* A fresh draft on each open, from the latest saved allowlist. */}
            {open ? (
              <AllowedModelsDialog
                builtInModel={data.builtInModel}
                initial={modelAllowlist.models}
                onClose={() => setOpen(false)}
                onSave={(models) =>
                  setSetting("modelAllowlist", { ...modelAllowlist, models })
                }
                open
              />
            ) : null}
          </>
        );
      }}
    </ControlsSection>
  );
}

/** `provider/model`, the spelling the allowlist and the usage view share. */
const FULL_NAME = /^[^\s/]+\/\S+$/;

/**
 * Pick the allowed models from what the provider or gateway lists, newest first, with the
 * deployment's own model marked. A model the listing does not have (a remote Bot's own, say) is
 * added by its full name and listed with the rest.
 */
export function AllowedModelsDialog({
  open,
  initial,
  builtInModel,
  onSave,
  onClose,
}: {
  open: boolean;
  /** As stored: `provider/model`. */
  initial: readonly string[];
  /** The deployment's model, as `provider/model`. */
  builtInModel: string | null;
  onSave: (models: string[]) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const available = useQuery({
    ...availableModelsQueryOptions(),
    enabled: open,
  });
  const [selected, setSelected] = useState<string[]>([...initial]);
  const [search, setSearch] = useState("");
  const [other, setOther] = useState("");
  const identity = useProviderIdentity();

  const listed: { name: string; label: string; model?: ModelOption }[] = (
    available.data?.models ?? []
  ).map((model) => ({
    name: available.data ? fullModelName(available.data, model) : model.id,
    label: model.label,
    model,
  }));
  const listedNames = new Set(listed.map((model) => model.name));
  // The default as the list says it today: the operator's model, or the middle of the line.
  const defaultName = available.data
    ? `${available.data.defaultProvider ?? available.data.provider}/${available.data.default}`
    : builtInModel;
  // Saved models the listing no longer (or never) had, so they can still be seen and removed.
  const extra: { name: string; label: string; model?: ModelOption }[] = selected
    .filter((name) => !listedNames.has(name))
    .map((name) => ({ name, label: name }));
  const needle = search.trim().toLowerCase();
  const rows = [...extra, ...listed].filter(
    (model) =>
      !needle ||
      model.label.toLowerCase().includes(needle) ||
      model.name.toLowerCase().includes(needle),
  );
  // One block per provider, as the accounts screen orders them; names added by hand come last.
  const sections: { provider: string | null; rows: typeof rows }[] = [];
  for (const row of rows) {
    const provider =
      row.model && available.data
        ? identity.vendorOf(providerOfModel(available.data, row.model))
        : null;
    const block = sections.find((section) => section.provider === provider);
    if (block) block.rows.push(row);
    else sections.push({ provider, rows: [row] });
  }
  sections.sort(
    (a, b) =>
      Number(a.provider === null) - Number(b.provider === null) ||
      vendorRank(a.provider) - vendorRank(b.provider),
  );
  const toggle = (name: string, on: boolean) =>
    setSelected((current) =>
      on
        ? [...current.filter((entry) => entry !== name), name]
        : current.filter((entry) => entry !== name),
    );
  const otherName = other.trim();
  const otherValid = FULL_NAME.test(otherName);

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Allowed models")}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 flex flex-col gap-3 overflow-y-auto">
          <Input
            aria-label={t("Search models")}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("Search models")}
            value={search}
          />
          {available.isPending ? null : available.error ? (
            <p className="text-destructive text-sm" role="alert">
              {available.error.message}
            </p>
          ) : !available.data.listed ? (
            <p className="text-muted-foreground text-sm">
              {t(
                "Couldn't read the provider's models, so only the configured one is listed. Add others by their full name.",
              )}
            </p>
          ) : null}
          {rows.length === 0 ? (
            <PageEmpty icon={IconSearch} title={t("No matches")} />
          ) : (
            <div className="flex flex-col gap-px">
              {sections.map((section) => (
                <div
                  className="flex flex-col gap-px"
                  key={section.provider ?? "other"}
                >
                  <div className="flex items-center gap-2 px-2 pt-3 pb-1 font-medium text-[13px] text-muted-foreground first:pt-1">
                    {section.provider ? (
                      <ProviderLabel provider={section.provider} />
                    ) : (
                      t("Added by name")
                    )}
                  </div>
                  {section.rows.map((model) => (
                    <Item key={model.name} size="sm" variant="muted">
                      {/* The same mark the composer's picker draws, or its plain model icon. */}
                      <ItemMedia>
                        {model.model?.vendor && markFor(model.model.vendor) ? (
                          <HarnessMark
                            className="size-4"
                            id={model.model.vendor}
                            name={model.label}
                          />
                        ) : (
                          <IconCube
                            aria-hidden
                            className="size-4 text-muted-foreground"
                          />
                        )}
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle>{model.label}</ItemTitle>
                        <ItemDescription className="text-xs">
                          <span className="font-mono">{model.name}</span>
                          {model.name === defaultName
                            ? ` · ${t("default")}`
                            : ""}
                          {model.model?.account
                            ? ` · ${t("Account: {{name}}", { name: model.model.account.label })}`
                            : ""}
                          {model.model?.efforts?.length
                            ? ` · ${t("Thinking:")} ${model.model.efforts
                                .map((effort) => t(effortLabel(effort)))
                                .join(", ")}`
                            : ""}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions>
                        <Checkbox
                          aria-label={t("Allow {{model}}", {
                            model: model.label,
                          })}
                          checked={selected.includes(model.name)}
                          onCheckedChange={(checked) =>
                            toggle(model.name, checked === true)
                          }
                        />
                      </ItemActions>
                    </Item>
                  ))}
                </div>
              ))}
            </div>
          )}
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!otherValid) return;
              toggle(otherName, true);
              setOther("");
            }}
          >
            <Input
              aria-label={t("Another model")}
              className="font-mono text-xs"
              onChange={(event) => setOther(event.target.value)}
              placeholder={t("provider/model, for a model not listed")}
              value={other}
            />
            <Button
              disabled={!otherValid}
              size="sm"
              type="submit"
              variant="outline"
            >
              {t("Add")}
            </Button>
          </form>
          {defaultName && !selected.includes(defaultName) ? (
            <p className="text-muted-foreground text-xs">
              {t(
                "{{model}} is the default and stays offered. With Only allowed models on, a built-in agent on it is refused unless you allow it.",
                { model: defaultName },
              )}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            {t("Cancel")}
          </Button>
          <Button
            onClick={() => {
              onSave(selected);
              onClose();
            }}
            size="sm"
            type="button"
          >
            {t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Admin, Providers: which models Bots ran on in the last 30 days. Only a team has an allowlist, so
 * only a team is told that refused runs are counted.
 */
export function ModelUsageSection({ team }: { team: boolean }) {
  const { t } = useTranslation();
  const usage = useQuery(modelUsageQueryOptions(30));
  return (
    <ControlsSection
      description={
        team
          ? t(
              "Runs on each model in the last 30 days, including runs the allowlist refused.",
            )
          : t("Runs on each model in the last 30 days.")
      }
      title={t("Usage")}
    >
      {() =>
        usage.isPending ? null : usage.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {t("Couldn't load model usage. Reload the page.")}
          </p>
        ) : usage.data.summary.length === 0 ? (
          <PageEmpty icon={IconChartBar} title={t("No recent runs")}>
            {t("Runs will appear here once an agent answers.")}
          </PageEmpty>
        ) : (
          <PageRows>
            {usage.data.summary.map((row, index) => (
              <div key={`${row.model}-${row.source}`}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconChartBar />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{row.model}</ItemTitle>
                    <ItemDescription>
                      {row.runs === 1
                        ? t("1 run")
                        : t("{{count}} runs", { count: row.runs })}{" "}
                      {t("by")}{" "}
                      {row.people === 1
                        ? t("1 person")
                        : t("{{count}} people", { count: row.people })}
                      {row.refused > 0
                        ? ` · ${t("{{count}} off the allowlist", {
                            count: row.refused,
                          })}`
                        : ""}{" "}
                      · {t(row.source)}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <span className="text-muted-foreground text-sm">
                      {new Date(row.lastUsedAt).toLocaleDateString()}
                    </span>
                  </ItemActions>
                </Item>
              </div>
            ))}
          </PageRows>
        )
      }
    </ControlsSection>
  );
}
