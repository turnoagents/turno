import { IconShare } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { PageRows } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { ControlsSection } from "./controls-section";

/** Admin, Automatic learning: whether people may open their recorded Skills to every Bot. */
export function SkillSharingSection() {
  const { t } = useTranslation();
  return (
    <ControlsSection
      description={t(
        "Each person's conversations teach skills in their own learning space, and those skills reach the agents that person uses. Sharing a skill lets every agent in the company use what was learned.",
      )}
      title={t("Sharing")}
    >
      {({ data, setSetting, saving }) => (
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconShare />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t("Skill sharing")}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {data.settings.skillSharing
                  ? t(
                      "People may open their skills to every agent in the company under Settings, What I learned from you.",
                    )
                  : t(
                      "Off. Each person's skills reach only the agents they use, even skills they opened before.",
                    )}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label={t("Skill sharing")}
                checked={data.settings.skillSharing}
                disabled={saving}
                onCheckedChange={(checked) =>
                  setSetting("skillSharing", checked)
                }
              />
            </ItemActions>
          </Item>
        </PageRows>
      )}
    </ControlsSection>
  );
}
