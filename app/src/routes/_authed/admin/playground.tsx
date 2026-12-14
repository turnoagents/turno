import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { InteractiveChatGallery } from "@/components/playground/interactive-chat-gallery";
import { SettingsPage } from "@/components/settings/settings-page";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import i18n from "@/i18n";
import {
  deleteSandboxedMutationOptions,
  publishSandboxedMutationOptions,
  type SandboxedDraftInput,
  saveSandboxedDraftMutationOptions,
} from "@/lib/sandboxed/mutations";
import {
  type SandboxedRecord,
  sandboxedListQueryOptions,
} from "@/lib/sandboxed/queries";
import { OpenGenerativeUIActivityRenderer } from "@/lib/turno-chat";

/**
 * Browser-authored components are edited as drafts, previewed in the production sandbox renderer,
 * and used by conversations only after publishing.
 */
export const Route = createFileRoute("/_authed/admin/playground")({
  component: PlaygroundPage,
});

type Draft = {
  slug: string;
  title: string;
  description: string;
  html: string;
  css: string;
  jsFunctions: string;
  argumentSchema: string;
  sampleArguments: string;
};

function starter(): Draft {
  const untitled = i18n.t("Untitled");
  return {
    slug: "",
    title: "",
    description: "",
    html: `<div class="card">\n  <h3 id="title">${untitled}</h3>\n  <p id="body"></p>\n</div>`,
    css: `.card { font: 14px system-ui; border: 1px solid #e5e5e5; border-radius: 8px; padding: 12px; }\n.card h3 { margin: 0 0 4px; font-size: 15px; }`,
    jsFunctions: `// ${i18n.t("The arguments are on window.__args by the time this runs.")}\nconst args = window.__args || {};\ndocument.getElementById("title").textContent = args.title || "${untitled}";\ndocument.getElementById("body").textContent = args.body || "";`,
    argumentSchema: `{\n  "type": "object",\n  "properties": {\n    "title": { "type": "string" },\n    "body": { "type": "string" }\n  }\n}`,
    sampleArguments: `{\n  "title": "${i18n.t("A worked example")}",\n  "body": "${i18n.t("Edit the panels on the left and this redraws.")}"\n}`,
  };
}

type JsonObjectResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; message: string };

type PlaygroundValidation =
  | { ok: true; input: SandboxedDraftInput }
  | {
      ok: false;
      fields: { argumentSchema?: string; sampleArguments?: string };
    };

function jsonKind(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

export function parseJsonObject(raw: string, label: string): JsonObjectResult {
  const field = i18n.t(label);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (thrown) {
    const reason =
      thrown instanceof SyntaxError ? thrown.message : "invalid JSON";
    return {
      ok: false,
      message: i18n.t("{{label}} must be valid JSON: {{reason}}", {
        label: field,
        reason,
      }),
    };
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {
      ok: false,
      message: i18n.t("{{label}} must be a JSON object, not {{kind}}.", {
        label: field,
        kind: jsonKind(value),
      }),
    };
  }

  return { ok: true, value: value as Record<string, unknown> };
}

export function validatePlaygroundDraft(draft: Draft): PlaygroundValidation {
  const schema = parseJsonObject(
    draft.argumentSchema,
    "Arguments (JSON Schema)",
  );
  const sample = parseJsonObject(draft.sampleArguments, "Sample arguments");
  if (!schema.ok || !sample.ok) {
    return {
      ok: false,
      fields: {
        ...(!schema.ok ? { argumentSchema: schema.message } : {}),
        ...(!sample.ok ? { sampleArguments: sample.message } : {}),
      },
    };
  }

  return {
    ok: true,
    input: {
      slug: draft.slug,
      title: draft.title,
      description: draft.description,
      html: draft.html,
      css: draft.css,
      jsFunctions: draft.jsFunctions,
      argumentSchema: schema.value,
      sampleArguments: sample.value,
    },
  };
}

function PlaygroundPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"gallery" | "editor">("gallery");
  const [deleting, setDeleting] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const { data: components } = useQuery(sandboxedListQueryOptions());
  const [draft, setDraft] = useState<Draft>(starter);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const set = (field: keyof Draft) => (value: string) => {
    setError(null);
    setNotice(null);
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const validation = validatePlaygroundDraft(draft);
  const sample = validation.ok ? validation.input.sampleArguments : null;

  /* Every write here reports into the same banner, so they share one failure handler. */
  const report = { onError: (thrown: Error) => setError(thrown.message) };
  const saveDraft = useMutation({
    ...saveSandboxedDraftMutationOptions(queryClient),
    ...report,
  });
  const publishDraft = useMutation({
    ...publishSandboxedMutationOptions(queryClient),
    ...report,
  });
  const removeComponent = useMutation({
    ...deleteSandboxedMutationOptions(queryClient),
    ...report,
  });
  const busy =
    saveDraft.isPending || publishDraft.isPending || removeComponent.isPending;
  const canWrite = Boolean(draft.slug && draft.title) && validation.ok && !busy;

  const input = (): SandboxedDraftInput | null => {
    const current = validatePlaygroundDraft(draft);
    if (!current.ok) {
      setNotice(null);
      setError(
        Object.values(current.fields)[0] ??
          t("Fix the JSON fields before saving."),
      );
      return null;
    }
    return current.input;
  };

  const save = () => {
    setError(null);
    setNotice(null);
    const payload = input();
    if (!payload) return;
    saveDraft.mutate(payload, {
      onSuccess: () => setNotice(t("Draft saved.")),
    });
  };

  const publish = () => {
    setError(null);
    setNotice(null);
    const payload = input();
    if (!payload) return;
    publishDraft.mutate(payload, {
      onSuccess: () => setNotice(t("Published.")),
    });
  };

  const load = (component: SandboxedRecord) =>
    setDraft({
      slug: component.name.replace(/^custom_/, ""),
      title: component.title,
      description: component.draftDescription,
      html: component.draftHtml,
      css: component.draftCss,
      jsFunctions: component.draftJsFunctions,
      argumentSchema: JSON.stringify(component.draftArgumentSchema, null, 2),
      sampleArguments: JSON.stringify(component.sampleArguments, null, 2),
    });

  return (
    <SettingsPage
      action={
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            disabled={!canWrite}
            onClick={save}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("Save draft")}
          </Button>
          <Button
            /* `publish` saves first, since publishing acts on the stored draft, not the editors. */
            disabled={!canWrite}
            onClick={publish}
            size="sm"
            type="button"
          >
            {t("Publish")}
          </Button>
        </div>
      }
      description={t(
        "Write a component and publish it without redeploying. Your edits are a draft. Conversations only show what is published.",
      )}
      title={t("Playground")}
    >
      <div
        className="mt-4 inline-flex rounded-lg border border-border bg-muted/40 p-0.5"
        role="tablist"
      >
        <button
          aria-selected={tab === "gallery"}
          className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
            tab === "gallery"
              ? "bg-background text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground"
          }`}
          onClick={() => setTab("gallery")}
          role="tab"
          type="button"
        >
          {t("Interactive chat gallery")}
        </button>
        <button
          aria-selected={tab === "editor"}
          className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
            tab === "editor"
              ? "bg-background text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground"
          }`}
          onClick={() => setTab("editor")}
          role="tab"
          type="button"
        >
          {t("Component editor")}
        </button>
      </div>

      {tab === "gallery" ? (
        <InteractiveChatGallery />
      ) : (
        <>
          {error ? (
            <div
              className="mt-6 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-2 text-destructive text-sm"
              role="alert"
            >
              {error}
            </div>
          ) : null}
          {notice ? (
            <div
              className="mt-6 rounded-lg border border-emerald-500/30 bg-emerald-50 px-4 py-2 text-emerald-700 text-sm dark:bg-emerald-950/40 dark:text-emerald-300"
              role="status"
            >
              {notice}
            </div>
          ) : null}

          <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="space-y-3">
              <div className="grid gap-2 md:grid-cols-2">
                <TextField
                  label={t("Name")}
                  onChange={set("slug")}
                  placeholder="refund_card"
                  value={draft.slug}
                />
                <TextField
                  label={t("Title")}
                  onChange={set("title")}
                  placeholder={t("Refund card")}
                  value={draft.title}
                />
              </div>
              <TextField
                label={t("What the model is told about it")}
                onChange={set("description")}
                placeholder={t(
                  "Show a refund with its amount, reason and status.",
                )}
                value={draft.description}
              />
              <CodeField
                label={t("HTML")}
                onChange={set("html")}
                value={draft.html}
              />
              <CodeField
                label={t("CSS")}
                onChange={set("css")}
                value={draft.css}
              />
              <CodeField
                label={t("JavaScript")}
                onChange={set("jsFunctions")}
                value={draft.jsFunctions}
              />
              <CodeField
                error={
                  !validation.ok ? validation.fields.argumentSchema : undefined
                }
                label={t("Arguments (JSON Schema)")}
                onChange={set("argumentSchema")}
                value={draft.argumentSchema}
              />
              <CodeField
                error={
                  !validation.ok ? validation.fields.sampleArguments : undefined
                }
                label={t("Sample arguments")}
                onChange={set("sampleArguments")}
                value={draft.sampleArguments}
              />
            </div>

            <div className="space-y-4">
              <div className="rounded-lg border p-4">
                <div className="mb-2 text-sm font-medium">{t("Preview")}</div>
                {sample === null ? (
                  <p className="text-sm text-destructive">
                    {validation.ok
                      ? t("The sample arguments aren't available.")
                      : (validation.fields.sampleArguments ??
                        t("Fix the JSON fields before previewing."))}
                  </p>
                ) : (
                  <OpenGenerativeUIActivityRenderer
                    activityType="open-generative-ui"
                    agent={null}
                    content={{
                      css: draft.css,
                      cssComplete: true,
                      html: [draft.html],
                      htmlComplete: true,
                      // Provide sample args in the same sandbox evaluation as the component code.
                      jsFunctions: `window.__args = ${JSON.stringify(sample)};\n${draft.jsFunctions}`,
                      jsFunctionsComplete: true,
                      generating: false,
                    }}
                    key={`${draft.html}${draft.css}${draft.jsFunctions}${draft.sampleArguments}`}
                    message={null}
                  />
                )}
              </div>

              <div className="rounded-lg border border-border bg-card">
                <div className="border-border border-b px-4 py-2 font-medium text-sm">
                  {t("Saved here")}
                </div>
                {(components ?? []).length === 0 ? (
                  <p className="px-4 py-3 text-muted-foreground text-sm">
                    {t("Nothing saved yet. Save a draft to see it here.")}
                  </p>
                ) : (
                  <ul className="divide-y divide-border">
                    {(components ?? []).map((component) => (
                      <li
                        className="flex items-center justify-between px-4 py-2 text-sm"
                        key={component.name}
                      >
                        <div>
                          <div className="font-mono text-xs">
                            {component.name}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {component.published
                              ? t("published, revision {{revision}}", {
                                  revision: component.revision,
                                })
                              : t("draft only, no agent can draw it")}
                            {component.hasUnpublishedChanges
                              ? ` · ${t("edited since publishing")}`
                              : ""}
                          </div>
                        </div>
                        <div className="flex gap-2">
                          <Button
                            onClick={() => load(component)}
                            size="sm"
                            type="button"
                            variant="outline"
                          >
                            {t("Open")}
                          </Button>
                          <Button
                            onClick={() => setDeleting(component.name)}
                            size="sm"
                            type="button"
                            variant="ghost"
                          >
                            {t("Delete")}
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="border-border border-t px-4 py-2 text-muted-foreground text-xs">
                  {t(
                    "Publishing makes it available to every agent. Turn it off for one agent on the UI components page.",
                  )}
                </p>
              </div>
            </div>
          </div>
        </>
      )}

      {/*
       * Deleting was a bare button on a row of one-line entries, and it does not come back. The
       * dialog names the component, so what is agreed to says which one it removes.
       */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        open={deleting !== null}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("Delete {{name}}?", { name: deleting })}
            </DialogTitle>
            <DialogDescription>
              {t(
                "It's removed from this deployment, and no agent can draw it. You can't undo this.",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => setDeleting(null)} size="sm" variant="ghost">
              {t("Cancel")}
            </Button>
            <Button
              onClick={() => {
                const name = deleting;
                setDeleting(null);
                if (name) {
                  setError(null);
                  removeComponent.mutate(name);
                }
              }}
              size="sm"
              variant="destructive"
            >
              {t("Delete it")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsPage>
  );
}

function TextField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  /*
   * An explicit `htmlFor`, not a wrapping label. The label used to wrap a bare `<input>`; now that
   * the control is a component the association has to be written down rather than implied by
   * nesting, or it exists for sighted people only.
   */
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        value={value}
      />
    </Field>
  );
}

function CodeField({
  label,
  value,
  onChange,
  error,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
}) {
  const id = useId();
  return (
    <Field data-invalid={Boolean(error)}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Textarea
        aria-describedby={error ? `${id}-error` : undefined}
        aria-invalid={Boolean(error)}
        className="h-32 font-mono text-xs"
        id={id}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        value={value}
      />
      {error ? (
        <FieldDescription className="text-destructive" id={`${id}-error`}>
          {error}
        </FieldDescription>
      ) : null}
    </Field>
  );
}
