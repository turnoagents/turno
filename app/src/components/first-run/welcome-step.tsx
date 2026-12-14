import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSaveProfileName } from "@/components/settings/profile";
import { Input } from "@/components/ui/input";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { Actions, Fine, Lede, Primary, Title } from "./parts";
import { Scene } from "./stage";

/**
 * The first screen: a sentence that speaks to the person, and the one thing asked of them, what to
 * call them. A name already known is filled in and can be changed; an unknown one is required, so
 * nothing downstream has to say "Hello, maya@example.com".
 */
export function WelcomeStep({ onNext }: { onNext: () => void }) {
  const { t } = useTranslation();
  const field = useId();
  const { data: user } = useQuery(currentUserQueryOptions());
  const known =
    user && !user.needsName && user.name && user.name !== user.email
      ? user.name
      : "";
  const [draft, setDraft] = useState<string | null>(null);
  const name = (draft ?? known).trim();
  const save = useSaveProfileName(onNext);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name || save.isPending) return;
    if (name === known) onNext();
    else save.mutate(name);
  };

  return (
    <Scene
      face={{ mode: "ring", gaze: 0, anim: "enter", size: "big" }}
      id="welcome"
    >
      <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit}>
        <Title>{t("Let's put an agent to work for you.")}</Title>
        <Lede>
          {t(
            "In about three minutes you connect an AI, choose what you want help with and leave the first request ready.",
          )}
        </Lede>
        <label className="block w-full max-w-[440px]" htmlFor={field}>
          <span className="mb-2 block text-[14.5px] text-muted-foreground">
            {t("What should we call you?")}
          </span>
          <Input
            autoComplete="given-name"
            autoFocus
            size="xl"
            disabled={save.isPending}
            id={field}
            maxLength={100}
            onChange={(event) => {
              setDraft(event.target.value);
              save.reset();
            }}
            value={draft ?? known}
          />
        </label>
        {save.error ? (
          <p className="mt-2 text-sm text-destructive" role="alert">
            {save.error.message}
          </p>
        ) : null}
        <Actions>
          <Primary disabled={!name || save.isPending} type="submit">
            {save.isPending ? t("Saving…") : t("Get started")}
          </Primary>
        </Actions>
        <Fine>{t("Nothing is sent without you seeing it first.")}</Fine>
      </form>
    </Scene>
  );
}
