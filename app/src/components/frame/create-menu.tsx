import { useQuery } from "@tanstack/react-query";
import { Link, type LinkProps } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/brand/brand-mark";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { icons } from "@/lib/icons";

/**
 * The "+" in the rail: what a person can start from anywhere. A conversation, a Bot and a project
 * are pages that exist today; the phone drawer mounts the same menu.
 *
 * `trigger` is the button's own look, so the rail and the phone drawer draw one menu two ways.
 */
export function CreateMenu({
  newChat,
  trigger,
  iconSize = 20,
  side = "right",
  onNavigate,
}: {
  newChat: LinkProps;
  trigger: { className: string; label?: string };
  /** #692: the compact header draws the + at 14px, inside a 24px round button. */
  iconSize?: number;
  side?: "right" | "bottom";
  onNavigate?: () => void;
}) {
  const { t } = useTranslation();
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const projectsEnabled = capabilities.data?.projects === true;
  const label = trigger.label ?? t("Create");
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              aria-label={label}
              className={trigger.className}
              data-testid="app-create"
            />
          }
        >
          <icons.action.new size={iconSize} />
        </TooltipTrigger>
        <TooltipContent side={side}>{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        className="w-56 p-1.5"
        side={side}
        sideOffset={8}
      >
        <DropdownMenuItem
          className="gap-2.5 px-2.5 py-2"
          onClick={onNavigate}
          render={(props) => <Link {...props} {...newChat} />}
        >
          <icons.action.newChat size={16} />
          {t("New chat")}
        </DropdownMenuItem>
        <DropdownMenuItem
          className="gap-2.5 px-2.5 py-2"
          onClick={onNavigate}
          render={(props) => (
            <Link {...props} search={{ new: true }} to="/bots" />
          )}
        >
          <BrandMark size={16} />
          {t("New agent")}
        </DropdownMenuItem>
        {projectsEnabled ? (
          <DropdownMenuItem
            className="gap-2.5 px-2.5 py-2"
            data-testid="app-create-project"
            onClick={onNavigate}
            render={(props) => (
              <Link {...props} search={{ new: true }} to="/projects" />
            )}
          >
            <icons.action.newProject size={16} />
            <span className="min-w-0 flex-1 truncate">{t("New project")}</span>
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            className="gap-2.5 px-2.5 py-2"
            data-testid="app-create-project"
            disabled
          >
            <icons.action.newProject size={16} />
            <span className="min-w-0 flex-1 truncate">{t("New project")}</span>
            <span className="rounded-full bg-(--app-tag) px-1.5 py-0.5 text-[10px] text-(--app-tag-ink)">
              {t("Soon")}
            </span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
