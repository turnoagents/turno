import { IconBuilding, IconUser } from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { tryClient } from "@/lib/client";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { BackLink, ChoiceList, ChoiceRow, Fine, Lede, Title } from "./parts";
import { Scene } from "./stage";

export type WorkspaceMode = "solo" | "company";

/**
 * Step two: is this one person or a team?
 *
 * It is not decoration: in Solo the company's pages stay out of Settings, and the server refuses
 * team features. The answer is saved on the deployment (`PUT /api/admin/workspace-mode`), never in
 * this browser, so a second person opening the app sees the same thing. The route is new on the
 * server; while it is not there, the choice still applies to this session and the person is not
 * blocked — the step is a preference, not a gate.
 */
export function ModeStep({
  onNext,
  onBack,
}: {
  onNext: () => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<WorkspaceMode | null>(null);

  const choose = async (mode: WorkspaceMode) => {
    if (pending) return;
    setPending(mode);
    await tryClient("/api/admin/workspace-mode", {
      method: "PUT",
      body: { mode },
    }).catch(() => undefined);
    queryClient.setQueryData<DeploymentCapabilities>(
      deploymentKeys.capabilities(),
      (current) => (current ? { ...current, workspaceMode: mode } : current),
    );
    void queryClient.invalidateQueries({
      queryKey: deploymentKeys.capabilities(),
    });
    onNext();
  };

  return (
    <Scene
      face={{ mode: "ring", gaze: 0, anim: "enter", size: "big" }}
      id="mode"
    >
      <Title>{t("Who is going to use it?")}</Title>
      <Lede>
        {t(
          "This decides what the app shows. You can change it later in Settings.",
        )}
      </Lede>
      <ChoiceList>
        <ChoiceRow
          disabled={pending !== null}
          hint={t("One person, with only your own things in view.")}
          icon={<IconUser className="size-5" />}
          onClick={() => void choose("solo")}
          title={t("Just me")}
        />
        <ChoiceRow
          disabled={pending !== null}
          hint={t(
            "A team, with people, permissions and the company's AI accounts.",
          )}
          icon={<IconBuilding className="size-5" />}
          onClick={() => void choose("company")}
          title={t("A company")}
        />
      </ChoiceList>
      <Fine>
        {t("A company can start with one person. Nothing is locked in.")}
      </Fine>
      {onBack ? (
        <div className="mt-3">
          <BackLink onClick={onBack} />
        </div>
      ) : null}
    </Scene>
  );
}
