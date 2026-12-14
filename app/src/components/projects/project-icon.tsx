import {
  type Icon,
  IconBook,
  IconBriefcase,
  IconBulb,
  IconFlask,
  IconFolder,
  IconHome,
  IconLeaf,
  IconPalette,
  IconRocket,
  IconStar,
  IconTool,
} from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { PROJECT_ICONS, type ProjectIcon } from "@/lib/projects/queries";
import { cn } from "@/lib/utils";

const ICONS: Record<ProjectIcon, Icon> = {
  folder: IconFolder,
  briefcase: IconBriefcase,
  home: IconHome,
  lightbulb: IconBulb,
  rocket: IconRocket,
  palette: IconPalette,
  flask: IconFlask,
  book: IconBook,
  sprout: IconLeaf,
  star: IconStar,
  wrench: IconTool,
};

/** The icon a project chose, or the generic folder when it chose none. */
export function ProjectIconMark({
  icon,
  className,
}: {
  icon: ProjectIcon | null;
  className?: string;
}) {
  const IconComponent = icon ? ICONS[icon] : IconFolder;
  return <IconComponent aria-hidden className={cn("size-4", className)} />;
}

/** The icon choices the project dialog offers, in a stable order. */
export function ProjectIconChoices({
  value,
  onChange,
  disabled,
}: {
  value: ProjectIcon | null;
  onChange: (icon: ProjectIcon) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap gap-1">
      {PROJECT_ICONS.map((icon) => {
        const IconComponent = ICONS[icon];
        const chosen = value === icon;
        return (
          <button
            aria-label={t(icon)}
            aria-pressed={chosen}
            className={cn(
              "grid size-8 place-items-center rounded-md border text-muted-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
              chosen
                ? "border-primary/40 bg-primary/10 text-foreground"
                : "border-transparent",
            )}
            disabled={disabled}
            key={icon}
            onClick={() => onChange(icon)}
            type="button"
          >
            <IconComponent className="size-4" />
          </button>
        );
      })}
    </div>
  );
}
