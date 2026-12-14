import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PageCard, PageShell } from "@/components/layout/page-shell";
import { parentLink } from "@/components/layout/parent-place";
import { Button } from "@/components/ui/button";
import { RoutineFormFields } from "./routine-form-fields";
import { presetChannelOf, useRoutineForm } from "./use-routine-form";

function RoutineShell({
  children,
  embedded,
}: {
  children: ReactNode;
  embedded: boolean;
}) {
  const { t } = useTranslation();
  return embedded ? (
    children
  ) : (
    <PageShell
      backButton={{ label: t("Routines"), linkProps: parentLink("/routines") }}
      description={t(
        "Pick an agent, say what it should do, and choose when. It posts what it did in a conversation with you.",
      )}
      title={t("New routine")}
    >
      {children}
    </PageShell>
  );
}

/**
 * New routine, as a page: a Bot, what it does, when, and where it posts.
 *
 * The Routines tab draws the same fields in its 440px column now; this form remains for the Bot
 * panel a conversation can open (`NewRoutinePage` with `onDone`), and as the full-size fallback
 * while the redirect from `/routines/new` settles. Both read `useRoutineForm`, so a default or a
 * validation cannot differ between them.
 */
export function NewRoutinePage({
  agentId: presetAgentId,
  channelId: presetChannelId,
  onDone,
}: {
  agentId?: string;
  channelId?: string;
  onDone?: () => void;
}) {
  const { t } = useTranslation();
  const { agents, channels, createRoutine, form, timeZone } = useRoutineForm({
    agentId: presetAgentId,
    channelId: presetChannelId,
    onDone,
  });
  const presetChannel = presetChannelOf(channels, presetChannelId);

  return (
    <RoutineShell embedded={!!onDone}>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          form.handleSubmit();
        }}
      >
        <PageCard
          footer={
            <>
              <Button
                onClick={onDone}
                render={
                  onDone
                    ? undefined
                    : (props) => <Link {...props} to="/routines" />
                }
                variant="outline"
              >
                {t("Cancel")}
              </Button>
              <form.Subscribe
                selector={(state) => [state.canSubmit, state.isSubmitting]}
              >
                {([canSubmit, isSubmitting]) => (
                  <Button
                    disabled={
                      !canSubmit || isSubmitting || createRoutine.isPending
                    }
                    type="submit"
                  >
                    {isSubmitting || createRoutine.isPending
                      ? t("Creating…")
                      : t("Create routine")}
                  </Button>
                )}
              </form.Subscribe>
            </>
          }
        >
          <RoutineFormFields
            agents={agents}
            channels={channels}
            form={form}
            presetChannelId={presetChannel ? presetChannel.id : presetChannelId}
            timeZone={timeZone}
          />
          {createRoutine.error ? (
            <p className="mt-5 text-destructive text-sm" role="alert">
              {createRoutine.error.message}
            </p>
          ) : null}
        </PageCard>
      </form>
    </RoutineShell>
  );
}
