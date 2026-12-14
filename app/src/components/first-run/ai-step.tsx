import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AddFlow } from "@/components/accounts/add-flow";
import { ProviderPicker } from "@/components/accounts/provider-picker";
import {
  type AccountProvider,
  brandName,
  usable,
} from "@/lib/accounts/catalogue";
import {
  accountKeys,
  accountProvidersQueryOptions,
  accountsQueryOptions,
} from "@/lib/accounts/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useIsSolo } from "@/lib/deployment/use-solo";
import { describeAiConnection } from "@/lib/desktop/ai-connection";
import { changeAiConnectionMutationOptions } from "@/lib/desktop/mutations";
import { desktopAiConnectionQueryOptions } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { myModelSettingsQueryOptions } from "@/lib/first-run/ai";
import { modelCatalogueQueryOptions, modelKeys } from "@/lib/models/queries";
import {
  Actions,
  BackLink,
  Fine,
  Lede,
  Primary,
  TextLink,
  Title,
} from "./parts";
import { Scene, useStage } from "./stage";

type View =
  | { kind: "choose" }
  | { kind: "key"; provider: AccountProvider }
  | { kind: "connected"; provider: AccountProvider; label: string };

/**
 * Step two: connect an AI, one decision per screen.
 *
 * WHAT IS OFFERED IS WHAT THE SERVER ANSWERS FOR. The providers come from
 * `/api/me/model-accounts/providers`; one the server cannot test a key for is not shown, and the
 * regional ones wait behind a switch. "Sign in with the subscription" is not here: the server does
 * not offer it yet (`acceptsSubscription` is not true), and this screen never guesses. A person
 * whose server has personal accounts off, or who already has an AI, is told so plainly, never shown
 * a button that fails.
 */
export function AiStep({
  onNext,
  onBack,
}: {
  onNext: () => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { swap } = useStage();
  const catalogue = useQuery({ ...modelCatalogueQueryOptions(), retry: false });
  const user = useQuery(currentUserQueryOptions());
  const providers = useQuery(accountProvidersQueryOptions("me"));
  const accounts = useQuery(accountsQueryOptions("me"));
  const mine = useQuery(myModelSettingsQueryOptions());
  const desktop = desktopShell() !== null;
  const solo = useIsSolo();
  const connection = useQuery(desktopAiConnectionQueryOptions());
  const change = useMutation(changeAiConnectionMutationOptions());

  const [view, setView] = useState<View>({ kind: "choose" });
  const [lookingAtIt, setLookingAtIt] = useState(false);
  const go = (next: View) => swap(() => setView(next));

  const connected = () => {
    void queryClient.invalidateQueries({ queryKey: modelKeys.all });
    void queryClient.invalidateQueries({ queryKey: accountKeys.all });
    void queryClient.invalidateQueries({ queryKey: ["first-run"] });
  };

  const list = providers.data ?? [];
  const canKeys = list.some(usable);
  const asking =
    user.isPending ||
    catalogue.isPending ||
    providers.isPending ||
    accounts.isPending ||
    mine.isPending ||
    (desktop && connection.isPending);

  const summary = connection.data
    ? describeAiConnection(connection.data)
    : null;
  const ownAccounts = accounts.data?.accounts.length ?? 0;
  const hasMine =
    ownAccounts > 0 ||
    (mine.data?.source === "you" &&
      mine.data.credential.status === "configured");
  /*
   * A model in the catalogue is not an AI the installation can use: the catalogue always carries
   * the deployment's default, even when nothing serves it. `usable` is the server's answer to
   * "can a run start here?" (installation key/plan, or a connected account with a model). The
   * installation credential is still required for "the company's AI"; an account-backed catalogue
   * is the company's account instead.
   */
  /*
   * A CLAUDE PLAN IS AN AI THAT IS ALREADY THERE (#456). It runs a whole Bot on the official CLI, so
   * a deployment with no company key and no company account can still be ready — which is the Mac
   * the CEO reported. `planOnly` is that case: something in the catalogue can run, and what can run
   * is a plan.
   */
  const planOnly = catalogue.data?.models.some(
    (model) => model.provider === "claude-code",
  );
  const companyAi =
    !hasMine &&
    summary === null &&
    catalogue.data?.usable === true &&
    ((mine.data?.source === "install" &&
      mine.data.credential.status === "configured") ||
      catalogue.data?.accountBacked === true ||
      planOnly);
  const already =
    !lookingAtIt &&
    view.kind === "choose" &&
    (hasMine || companyAi || summary !== null);
  const source = summary?.provider ?? null;

  if (asking) {
    return (
      <Scene
        face={{ mode: "ring", gaze: 1, size: "big", anim: "pulse" }}
        id="ai-asking"
      >
        <Title>{t("One moment.")}</Title>
        <Lede>{t("Checking which AIs you can connect here.")}</Lede>
      </Scene>
    );
  }

  // An AI is already there: whose it is is said plainly, never as a problem.
  if (already) {
    const ownWay = canKeys || desktop;
    const title = hasMine
      ? t("Your account is connected.")
      : companyAi
        ? solo
          ? t("There is already an AI ready.")
          : t("Using the company's AI.")
        : t("There is already an AI connected.");
    const lede = hasMine
      ? ownAccounts > 1
        ? t("Your agents use your {{count}} accounts, in the order you set.", {
            count: ownAccounts,
          })
        : t(
            "Your agents use your own account. You can change this later in Settings.",
          )
      : source
        ? t(
            "Your agents use {{source}}. You can change this later in Settings.",
            { source },
          )
        : t(
            "Your agents already have an AI to use. You can change this later in Settings.",
          );
    return (
      <Scene
        face={{ mode: "ring", gaze: 0, anim: "pop", size: "big" }}
        id="ai-already"
      >
        <Title>{title}</Title>
        <Lede>{lede}</Lede>
        <Actions>
          <Primary onClick={onNext}>{t("Continue")}</Primary>
          {ownWay ? (
            <TextLink
              disabled={change.isPending}
              onClick={() => {
                if (desktop) change.mutate();
                else swap(() => setLookingAtIt(true));
              }}
            >
              {hasMine ? t("Add another account") : t("Use my own AI")}
            </TextLink>
          ) : null}
          {/* This screen asks nothing, but it is still a place somebody may want to leave back. */}
          {onBack ? <BackLink onClick={onBack} /> : null}
        </Actions>
      </Scene>
    );
  }

  // Nothing here can connect one: the server has personal accounts off, or nothing it can test.
  if (!canKeys) {
    return (
      <Scene face={{ mode: "ring", gaze: 2, size: "small" }} id="ai-none">
        <Title>{t("No AI is connected yet.")}</Title>
        <Lede>
          {solo
            ? t(
                "You connect it later in Settings › My AI accounts. You can keep going and create your agent now.",
              )
            : t(
                "The person who runs {{product}} connects it, in Admin. You can keep going and create your agent now.",
                { product: "Turno" },
              )}
        </Lede>
        <Actions>
          <Primary onClick={onNext}>{t("Continue")}</Primary>
          {onBack ? <BackLink onClick={onBack} /> : null}
        </Actions>
      </Scene>
    );
  }

  if (view.kind === "connected") {
    const name = brandName(view.provider, t);
    return (
      <Scene
        face={{ mode: "ring", gaze: 0, anim: "pop", size: "big" }}
        id="ai-connected"
      >
        <Title>{t("Connected.")}</Title>
        <Lede>
          {t("{{name}} · {{label}} is ready. Your agents can use it now.", {
            name,
            label: view.label,
          })}
        </Lede>
        <Actions>
          <Primary onClick={onNext}>{t("Continue")}</Primary>
          <TextLink
            onClick={() => {
              setLookingAtIt(true);
              go({ kind: "choose" });
            }}
          >
            {t("Add another account")}
          </TextLink>
        </Actions>
        <Fine>
          {t(
            "With two or more accounts, you choose in Settings › AI how to alternate between them.",
          )}
        </Fine>
      </Scene>
    );
  }

  if (view.kind === "key") {
    return (
      <Scene
        face={{ mode: "ring", gaze: 1, size: "small" }}
        id={`ai-key-${view.provider.vendor}`}
      >
        <AddFlow
          heading={(text) => <Title>{text}</Title>}
          key={view.provider.vendor}
          onAdded={(label) => {
            connected();
            go({ kind: "connected", provider: view.provider, label });
          }}
          onBack={() => go({ kind: "choose" })}
          provider={view.provider}
          scope="me"
        />
      </Scene>
    );
  }

  return (
    <Scene face={{ mode: "ring", gaze: 1, size: "big" }} id="ai-choose">
      <Title>{t("Which AI do you already use?")}</Title>
      <Lede>
        {t(
          "Sign in with your plan or use a key. You keep paying the provider directly, and Turno never shows your key again.",
        )}
      </Lede>
      <ProviderPicker
        onPick={(provider) => go({ kind: "key", provider })}
        onSkip={companyAi || lookingAtIt ? onNext : undefined}
        providers={list}
        skipLabel={t("Keep using the company's AI")}
      />
      {desktop ? (
        <Fine>
          {t(
            "To use your Claude plan, change the AI in the desktop app's setup.",
          )}
        </Fine>
      ) : null}
      {onBack ? (
        <div className="mt-3">
          <BackLink onClick={onBack} />
        </div>
      ) : null}
    </Scene>
  );
}
