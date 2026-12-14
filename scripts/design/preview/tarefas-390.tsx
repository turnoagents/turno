/*
 * GENERATED FILE — do not edit by hand. bun scripts/design/gen-screen.ts
 *
 * The 390 frame of "Croquis · Tarefas" (Figma 2:15327 > Shell/Quadro 2:15033) as code: the
 * component sets the map knows become the app's own pieces, everything else is a frame drawn with
 * tokens. No hex, no font size and no radius is written as a number here.
 *
 * Not a page: the app's page brings the data, the router and the gestures. This is the drawing.
 */

import {
  IconCalendar,
  IconCircleHalf2,
  IconDots,
  IconFilter,
  IconHome,
  IconLayoutSidebar,
  IconListCheck,
  IconMessage,
  IconPlus,
  IconSearch,
} from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { BoardCard } from "@/components/board/board-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function Tarefas390() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col bg-bg-canvas w-[390px] h-[844px]">
      <div className="flex flex-row items-center gap-2 px-2 bg-bg-canvas border border-border-default self-stretch h-[52px]">
        <Button variant="ghost" size="icon">
          <IconLayoutSidebar
            className="size-4"
            stroke={1.5}
            aria-hidden="true"
          />
        </Button>
        <div className="flex flex-row justify-center items-center flex-1 min-w-0">
          <span className="text-title-item text-text-strong">{t("Tasks")}</span>
        </div>
        <Button variant="ghost" size="icon">
          <IconSearch className="size-4" stroke={1.5} aria-hidden="true" />
        </Button>
      </div>
      <div className="flex flex-row items-center gap-2 px-4 bg-bg-canvas self-stretch h-[52px]">
        <div className="relative flex flex-1 items-center">
          <span className="pointer-events-none absolute left-2.5">
            <IconSearch className="size-4" stroke={1.5} aria-hidden="true" />
          </span>
          <Input className="pl-8 flex-1 min-w-0" placeholder={t("Filter")} />
        </div>
        <Button variant="outline" size="icon">
          <IconFilter className="size-4" stroke={1.5} aria-hidden="true" />
        </Button>
        <Button variant="default" size="default">
          <IconPlus className="size-4" stroke={1.5} aria-hidden="true" />
          {t("New task")}
        </Button>
      </div>
      <div className="flex flex-row gap-3 pt-2 pr-4 pb-4 pl-4 bg-bg-canvas overflow-x-auto self-stretch flex-1">
        <div className="flex flex-col gap-2 w-[300px] shrink-0">
          <div className="flex flex-row items-center gap-2 px-2 self-stretch h-[36px]">
            <span className="flex shrink-0 text-icon-default">
              <IconCircleHalf2
                className="size-4"
                stroke={1.5}
                aria-hidden="true"
              />
            </span>
            <span className="text-title-item text-text-strong">
              {t("In progress")}
            </span>
            <span className="text-caption text-text-muted flex-1 min-w-0">
              {"4"}
            </span>
            <Button variant="ghost" size="icon-sm">
              <IconPlus className="size-4" stroke={1.5} aria-hidden="true" />
            </Button>
          </div>
          <div className="flex flex-col gap-2 p-2 rounded-lg bg-bg-sunken self-stretch flex-1">
            <BoardCard className="self-stretch">
              <div className="flex flex-col gap-2">
                <div className="flex flex-row items-center gap-1.5 self-stretch">
                  <span className="text-caption text-text-muted flex-1 min-w-0">
                    {"TUR-342"}
                  </span>
                  <Badge tone="caution">{t("High")}</Badge>
                </div>
                <span className="text-title-item text-text-strong">
                  {"Revisar a casca do Calendário com o design system"}
                </span>
                <div className="flex flex-row items-center gap-1.5 self-stretch">
                  <span className="flex shrink-0 items-center justify-center size-5 rounded-full bg-chart-2 text-caption-micro text-text-inverse">
                    {"P"}
                  </span>
                  <span className="text-caption text-text-muted flex-1 min-w-0">
                    {"Pixel"}
                  </span>
                  <span className="flex shrink-0 text-icon-default">
                    <IconMessage
                      className="size-3.5"
                      stroke={1.5}
                      aria-hidden="true"
                    />
                  </span>
                  <span className="text-caption text-text-muted">{"3"}</span>
                </div>
              </div>
            </BoardCard>
          </div>
        </div>
        <div className="flex flex-col gap-2 w-[300px] shrink-0">
          <div className="flex flex-row items-center gap-2 px-2 self-stretch h-[36px]">
            <span className="flex shrink-0 text-icon-default">
              <IconCircleHalf2
                className="size-4"
                stroke={1.5}
                aria-hidden="true"
              />
            </span>
            <span className="text-title-item text-text-strong">
              {t("In review")}
            </span>
            <span className="text-caption text-text-muted flex-1 min-w-0">
              {"4"}
            </span>
            <Button variant="ghost" size="icon-sm">
              <IconPlus className="size-4" stroke={1.5} aria-hidden="true" />
            </Button>
          </div>
          <div className="flex flex-col gap-2 p-2 rounded-lg bg-bg-sunken self-stretch flex-1">
            <BoardCard className="self-stretch">
              <div className="flex flex-col gap-2">
                <div className="flex flex-row items-center gap-1.5 self-stretch">
                  <span className="text-caption text-text-muted flex-1 min-w-0">
                    {"TUR-342"}
                  </span>
                  <Badge tone="caution">{t("High")}</Badge>
                </div>
                <span className="text-title-item text-text-strong">
                  {"Revisar a casca do Calendário com o design system"}
                </span>
                <div className="flex flex-row items-center gap-1.5 self-stretch">
                  <span className="flex shrink-0 items-center justify-center size-5 rounded-full bg-chart-2 text-caption-micro text-text-inverse">
                    {"P"}
                  </span>
                  <span className="text-caption text-text-muted flex-1 min-w-0">
                    {"Pixel"}
                  </span>
                  <span className="flex shrink-0 text-icon-default">
                    <IconMessage
                      className="size-3.5"
                      stroke={1.5}
                      aria-hidden="true"
                    />
                  </span>
                  <span className="text-caption text-text-muted">{"3"}</span>
                </div>
              </div>
            </BoardCard>
          </div>
        </div>
      </div>
      <div className="flex flex-row justify-between items-center px-3 bg-bg-canvas border border-border-default self-stretch h-[56px]">
        <div className="flex flex-col items-center gap-0.5 w-[64px]">
          <span className="flex shrink-0 text-icon-default">
            <IconHome className="size-5" stroke={1.5} aria-hidden="true" />
          </span>
          <span className="text-caption-micro text-text-muted">
            {t("Home")}
          </span>
        </div>
        <div className="flex flex-col items-center gap-0.5 w-[64px]">
          <span className="flex shrink-0 text-icon-default">
            <IconListCheck className="size-5" stroke={1.5} aria-hidden="true" />
          </span>
          <span className="text-caption-micro text-text-strong">
            {t("Tasks")}
          </span>
        </div>
        <div className="flex flex-col items-center gap-0.5 w-[64px]">
          <span className="flex shrink-0 text-icon-default">
            <IconMessage className="size-5" stroke={1.5} aria-hidden="true" />
          </span>
          <span className="text-caption-micro text-text-muted">
            {t("Chats")}
          </span>
        </div>
        <div className="flex flex-col items-center gap-0.5 w-[64px]">
          <span className="flex shrink-0 text-icon-default">
            <IconCalendar className="size-5" stroke={1.5} aria-hidden="true" />
          </span>
          <span className="text-caption-micro text-text-muted">
            {t("Schedule")}
          </span>
        </div>
        <div className="flex flex-col items-center gap-0.5 w-[64px]">
          <span className="flex shrink-0 text-icon-default">
            <IconDots className="size-5" stroke={1.5} aria-hidden="true" />
          </span>
          <span className="text-caption-micro text-text-muted">
            {t("More")}
          </span>
        </div>
      </div>
    </div>
  );
}
