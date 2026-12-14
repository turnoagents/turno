import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PageCard, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { setEnterpriseSettingMutationOptions } from "@/lib/enterprise/mutations";
import { enterpriseOverviewQueryOptions } from "@/lib/enterprise/queries";
import {
  type AddServerFormValues,
  addServerFormSchema,
} from "@/lib/plugins/form";
import {
  type AddServerByUrlOutcome,
  addServerByUrlMutationOptions,
  connectAccountMutationOptions,
} from "@/lib/plugins/mutations";
import { queryClient } from "@/query-client";

type Refusal = Extract<AddServerByUrlOutcome, { added: false }>;

/**
 * Connections, Add server: an MCP server OpenBot doesn't list, added by its address.
 *
 * Its own screen rather than a dialog over the tiles, because it takes a name, an address and, for
 * some servers, a key (the layout skill's Procedure 5). The server decides the rest. OpenBot asks it
 * how it is reached: one that signs people in sends this person straight to its sign-in page, and
 * one that needs nothing opens on its tools. A refusal it can offer a step for (a key, an admin's
 * approval) is drawn under the form with that step beside it.
 */
function useAddServer(from: "connections" | "admin", onAdded?: () => void) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const admin = from === "admin";
  const back = admin
    ? { label: t("Apps"), linkProps: { to: "/admin/plugins" as const } }
    : { label: t("Connections"), linkProps: { to: "/connections" as const } };
  /** A server's own page, under the list this form was opened from. */
  const openServer = (key: string) =>
    admin
      ? navigate({ to: "/admin/plugins/$key", params: { key } })
      : navigate({ to: "/connections/$key", params: { key } });
  /** Added with nothing more to do: Connections opens it, Admin goes back to Apps, where it's listed. */
  const added = async (key: string) => {
    onAdded?.();
    await (admin ? navigate({ to: "/admin/plugins" }) : openServer(key));
  };
  const me = useQuery(currentUserQueryOptions()).data;
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  /* A key is used by every Bot that uses the server, so only an admin gives one. Personal: the one person. */
  const mayGiveKey = personal || me?.role === "admin";
  const offersEveryone = !personal && me?.role === "admin";
  const showAudience = !personal && me !== undefined;
  const [audience, setAudience] = useState<"private" | "public">("private");
  const add = useMutation(addServerByUrlMutationOptions(queryClient));
  // The sign-in comes back to the server's page under the same list.
  const connect = useMutation(
    connectAccountMutationOptions(admin ? "admin" : "settings"),
  );
  const approve = useMutation(setEnterpriseSettingMutationOptions(queryClient));
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [signingIn, setSigningIn] = useState<string | null>(null);

  async function signIn(serverId: string, title: string) {
    setSigningIn(title);
    let start: Awaited<ReturnType<typeof connect.mutateAsync>>;
    try {
      start = await connect.mutateAsync(serverId);
    } catch (thrown) {
      setSigningIn(null);
      // Added, and the sign-in could not start: its page says so and offers Connect again.
      setRefusal({ added: false, error: (thrown as Error).message, serverId });
      return;
    }
    if (!start || !("authorizationUrl" in start)) {
      await openServer(serverId);
      return;
    }
    /*
     * OpenBot Desktop opens the sign-in in the person's own browser and stays where it is, so it
     * waits on the server's page; the sign-in hands the person back to it when they are done.
     */
    if (desktopShell()) {
      await openServer(serverId);
    }
    window.location.href = start.authorizationUrl;
  }

  async function submit(value: AddServerFormValues) {
    setRefusal(null);
    const outcome = await add.mutateAsync({
      title: value.title.trim(),
      url: value.url.trim(),
      ...(mayGiveKey && value.token.trim()
        ? { token: value.token.trim() }
        : {}),
      ...(personal
        ? {}
        : { visibility: offersEveryone ? audience : "private" }),
    });
    if (!outcome.added) {
      setRefusal(outcome);
      return;
    }
    if (outcome.signIn) {
      await signIn(outcome.server.id, outcome.server.title);
      return;
    }
    await added(outcome.server.id);
  }

  const defaultValues: AddServerFormValues = { title: "", url: "", token: "" };
  const form = useForm({
    defaultValues,
    validators: { onSubmit: addServerFormSchema },
    onSubmit: ({ value }) => submit(value),
  });

  /** The admin's own step for a refused address: put it on the allowlist, then add it. */
  async function approveAndAdd() {
    const values = form.state.values;
    const overview = await queryClient.fetchQuery(
      enterpriseOverviewQueryOptions(),
    );
    const allowlist = overview.settings.mcpAllowlist;
    await approve.mutateAsync({
      key: "mcpAllowlist",
      value: {
        ...allowlist,
        servers: [...allowlist.servers, values.url.trim()],
      },
    });
    await submit(values);
  }

  const busy = add.isPending || connect.isPending || approve.isPending;

  return {
    admin,
    approve,
    approveAndAdd,
    audience,
    back,
    busy,
    form,
    mayGiveKey,
    offersEveryone,
    add,
    refusal,
    setAudience,
    showAudience,
    signingIn,
    t,
  };
}

export function AddServerPage({
  from = "connections",
}: {
  from?: "connections" | "admin";
} = {}) {
  const {
    approve,
    approveAndAdd,
    audience,
    back,
    busy,
    form,
    mayGiveKey,
    offersEveryone,
    add,
    refusal,
    setAudience,
    showAudience,
    signingIn,
    t,
  } = useAddServer(from);
  return (
    <PageShell
      backButton={back}
      description={t(
        "Give your Bots the tools of an MCP server Turno doesn't list, from its address. If it asks you to sign in, you'll go to its sign-in page next.",
      )}
      title={t("Add server")}
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <PageCard
          footer={
            <>
              <Button
                render={(props) => <Link {...props} {...back.linkProps} />}
                variant="outline"
              >
                {t("Cancel")}
              </Button>
              <form.Subscribe
                selector={(state) => [state.canSubmit, state.isSubmitting]}
              >
                {([canSubmit, isSubmitting]) => (
                  <Button
                    disabled={!canSubmit || isSubmitting || busy || !!signingIn}
                    type="submit"
                  >
                    {signingIn
                      ? t("Opening sign-in…")
                      : isSubmitting || add.isPending
                        ? t("Adding…")
                        : t("Add server")}
                  </Button>
                )}
              </form.Subscribe>
            </>
          }
        >
          <FieldGroup>
            <form.Field name="title">
              {(field) => {
                const isInvalid =
                  field.state.meta.isTouched && !field.state.meta.isValid;
                return (
                  <Field data-invalid={isInvalid}>
                    <FieldLabel htmlFor={field.name}>{t("Name")}</FieldLabel>
                    <FieldDescription>
                      {t("What you and your Bots call it.")}
                    </FieldDescription>
                    <Input
                      aria-invalid={isInvalid}
                      autoComplete="off"
                      id={field.name}
                      name={field.name}
                      onBlur={field.handleBlur}
                      onChange={(event) =>
                        field.handleChange(event.target.value)
                      }
                      placeholder="Figma"
                      value={field.state.value}
                    />
                    {isInvalid ? (
                      <FieldError errors={field.state.meta.errors} />
                    ) : null}
                  </Field>
                );
              }}
            </form.Field>
            <form.Field name="url">
              {(field) => {
                const isInvalid =
                  field.state.meta.isTouched && !field.state.meta.isValid;
                return (
                  <Field data-invalid={isInvalid}>
                    <FieldLabel htmlFor={field.name}>
                      {t("Server address")}
                    </FieldLabel>
                    <FieldDescription>
                      {t(
                        "The MCP server's URL, from its documentation. It usually ends in /mcp.",
                      )}
                    </FieldDescription>
                    <Input
                      aria-invalid={isInvalid}
                      autoComplete="off"
                      id={field.name}
                      inputMode="url"
                      name={field.name}
                      onBlur={field.handleBlur}
                      onChange={(event) =>
                        field.handleChange(event.target.value)
                      }
                      placeholder="https://mcp.figma.com/mcp"
                      spellCheck={false}
                      type="url"
                      value={field.state.value}
                    />
                    {isInvalid ? (
                      <FieldError errors={field.state.meta.errors} />
                    ) : null}
                  </Field>
                );
              }}
            </form.Field>
            {mayGiveKey ? (
              <form.Field name="token">
                {(field) => (
                  <Field>
                    <FieldLabel htmlFor={field.name}>
                      {t("Key")}{" "}
                      <span className="font-normal text-muted-foreground">
                        {t("(optional)")}
                      </span>
                    </FieldLabel>
                    <FieldDescription>
                      {t(
                        "Only if the server gave you a key or token. Leave it empty for a server you sign in to.",
                      )}
                    </FieldDescription>
                    <Input
                      autoComplete="off"
                      id={field.name}
                      name={field.name}
                      onBlur={field.handleBlur}
                      onChange={(event) =>
                        field.handleChange(event.target.value)
                      }
                      type="password"
                      value={field.state.value}
                    />
                  </Field>
                )}
              </form.Field>
            ) : null}
            {showAudience ? (
              offersEveryone ? (
                <Field>
                  <FieldLabel>{t("Who can use")}</FieldLabel>
                  <SegmentedControl
                    aria-label={t("Who can use")}
                    onValueChange={setAudience}
                    options={[
                      { id: "private", label: t("Just me") },
                      { id: "public", label: t("Everyone") },
                    ]}
                    value={audience}
                  />
                  <FieldDescription>
                    {audience === "public"
                      ? t("Everyone in this deployment can use this server.")
                      : t("Only you and your agents can use this server.")}
                  </FieldDescription>
                </Field>
              ) : (
                <p
                  className="text-muted-foreground text-sm"
                  data-testid="add-server-just-you"
                >
                  {t("Only you and your agents can use this server.")}
                </p>
              )
            ) : null}
          </FieldGroup>

          {refusal ? (
            <RefusalNotice
              busy={busy}
              mayGiveKey={mayGiveKey}
              onApprove={() => void approveAndAdd()}
              refusal={refusal}
            />
          ) : null}
          {approve.error ? (
            <p className="mt-5 text-destructive text-sm" role="alert">
              {approve.error.message}
            </p>
          ) : null}
          {signingIn && desktopShell() ? (
            <p className="mt-5 text-muted-foreground text-sm" role="status">
              {t("Finish signing in to {{title}} in your browser.", {
                title: signingIn,
              })}
            </p>
          ) : null}
        </PageCard>
      </form>
    </PageShell>
  );
}

type SignInMode = "browser" | "key" | "none";

/**
 * The same form in Connections' right column (Figma 200:334335; on a phone the column is a sheet,
 * 201:376221). "How to sign in" says up front what happens next: the browser for a server that
 * signs people in, a key the server gave, or nothing. The server still decides: one that asks for a
 * sign-in gets it whatever was picked, so the choice only shows the key field and the sentence.
 */
export function AddServerColumn({ onClose }: { onClose: () => void }) {
  const {
    approve,
    approveAndAdd,
    audience,
    busy,
    form,
    mayGiveKey,
    offersEveryone,
    add,
    refusal,
    setAudience,
    showAudience,
    signingIn,
    t,
  } = useAddServer("connections", onClose);
  const [mode, setMode] = useState<SignInMode>("browser");
  const label = "font-medium text-(--text-strong) text-[12.5px]";
  const hint = "text-(--text-muted) text-[11.5px] leading-[16px]";
  return (
    <form
      className="flex flex-col gap-4"
      data-testid="add-server-column"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <p className="text-(--text-muted) text-[12.5px] leading-[18px]">
        {t(
          "Connect an MCP server or another app that isn't listed. The agents start using its tools.",
        )}
      </p>
      <form.Field name="title">
        {(field) => {
          const isInvalid =
            field.state.meta.isTouched && !field.state.meta.isValid;
          return (
            <Field className="gap-1.5" data-invalid={isInvalid}>
              <FieldLabel className={label} htmlFor={`column-${field.name}`}>
                {t("Name")}
              </FieldLabel>
              <Input
                aria-invalid={isInvalid}
                autoComplete="off"
                id={`column-${field.name}`}
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                placeholder="Linear"
                value={field.state.value}
              />
              <p className={hint}>
                {t("What you and the agents will call the app.")}
              </p>
              {isInvalid ? (
                <FieldError errors={field.state.meta.errors} />
              ) : null}
            </Field>
          );
        }}
      </form.Field>
      <form.Field name="url">
        {(field) => {
          const isInvalid =
            field.state.meta.isTouched && !field.state.meta.isValid;
          return (
            <Field className="gap-1.5" data-invalid={isInvalid}>
              <FieldLabel className={label} htmlFor={`column-${field.name}`}>
                {t("Server address")}
              </FieldLabel>
              <Input
                aria-invalid={isInvalid}
                autoComplete="off"
                id={`column-${field.name}`}
                inputMode="url"
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                placeholder="https://mcp.linear.app/sse"
                spellCheck={false}
                type="url"
                value={field.state.value}
              />
              {isInvalid ? (
                <FieldError errors={field.state.meta.errors} />
              ) : null}
            </Field>
          );
        }}
      </form.Field>
      <div className="flex flex-col gap-1.5">
        <span className={label} id="column-sign-in">
          {t("How to sign in")}
        </span>
        <SegmentedControl
          aria-label={t("How to sign in")}
          onValueChange={(value: SignInMode) => {
            setMode(value);
            if (value !== "key") form.setFieldValue("token", "");
          }}
          options={[
            { id: "browser", label: t("Browser") },
            ...(mayGiveKey ? [{ id: "key" as const, label: t("Key") }] : []),
            { id: "none", label: t("None", { context: "sign-in" }) },
          ]}
          stretch
          value={mode}
        />
        {mode === "key" ? (
          <form.Field name="token">
            {(field) => (
              <Input
                aria-label={t("Key")}
                autoComplete="off"
                className="mt-1"
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                type="password"
                value={field.state.value}
              />
            )}
          </form.Field>
        ) : null}
        <form.Subscribe selector={(state) => state.values.title}>
          {(title) => (
            <p className={hint}>
              {mode === "browser"
                ? t(
                    "We open {{name}}'s page for you to approve the access. Nothing is saved before that.",
                    { name: title.trim() || t("the app") },
                  )
                : mode === "key"
                  ? t(
                      "The key the server gave you. Every agent that uses the app uses it.",
                    )
                  : t("For a server that asks for nothing to sign in.")}
            </p>
          )}
        </form.Subscribe>
      </div>
      {showAudience ? (
        offersEveryone ? (
          <div className="flex flex-col gap-1.5">
            <span className={label} id="column-audience">
              {t("Who can use")}
            </span>
            <SegmentedControl
              aria-label={t("Who can use")}
              onValueChange={setAudience}
              options={[
                { id: "private", label: t("Just me") },
                { id: "public", label: t("Everyone") },
              ]}
              stretch
              value={audience}
            />
            <p className={hint}>
              {audience === "public"
                ? t("Everyone in this deployment can use this server.")
                : t("Only you and your agents can use this server.")}
            </p>
          </div>
        ) : (
          <p className={hint} data-testid="add-server-just-you">
            {t("Only you and your agents can use this server.")}
          </p>
        )
      ) : null}
      {refusal ? (
        <RefusalNotice
          busy={busy}
          mayGiveKey={mayGiveKey}
          onApprove={() => void approveAndAdd()}
          refusal={refusal}
        />
      ) : null}
      {approve.error ? (
        <p className="text-destructive text-sm" role="alert">
          {approve.error.message}
        </p>
      ) : null}
      {signingIn && desktopShell() ? (
        <p className="text-muted-foreground text-sm" role="status">
          {t("Finish signing in to {{title}} in your browser.", {
            title: signingIn,
          })}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose} type="button" variant="outline">
          {t("Cancel")}
        </Button>
        <form.Subscribe
          selector={(state) => [state.canSubmit, state.isSubmitting]}
        >
          {([canSubmit, isSubmitting]) => (
            <Button
              disabled={!canSubmit || isSubmitting || busy || !!signingIn}
              type="submit"
            >
              {signingIn
                ? t("Opening sign-in…")
                : isSubmitting || add.isPending
                  ? t("Adding…")
                  : mode === "browser"
                    ? t("Approve and add")
                    : t("Add server")}
            </Button>
          )}
        </form.Subscribe>
      </div>
    </form>
  );
}

/** Why the server wasn't added, and the one step that would let it be, where there is one. */
function RefusalNotice({
  refusal,
  mayGiveKey,
  busy,
  onApprove,
}: {
  refusal: Refusal;
  mayGiveKey: boolean;
  busy: boolean;
  onApprove: () => void;
}) {
  const { t } = useTranslation();
  const sentence =
    refusal.code === "needs-key" && !mayGiveKey
      ? t(
          "This server needs a key, and only an admin can add one. Ask an admin to add it.",
        )
      : refusal.error;
  return (
    <div
      className="mt-5 flex flex-col items-start gap-3"
      data-testid="add-server-refusal"
    >
      <p className="break-words text-destructive text-sm" role="alert">
        {sentence}
      </p>
      {refusal.code === "not-approved" && refusal.canApprove ? (
        <Button
          disabled={busy}
          onClick={onApprove}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("Approve and add")}
        </Button>
      ) : refusal.serverId ? (
        <Button
          render={(props) => (
            <Link
              {...props}
              params={{ key: refusal.serverId ?? "" }}
              to="/connections/$key"
            />
          )}
          size="sm"
          variant="outline"
        >
          {t("Open it")}
        </Button>
      ) : null}
    </div>
  );
}
