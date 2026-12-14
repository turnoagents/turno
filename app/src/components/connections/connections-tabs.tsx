import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

/**
 * The two tabs of Conexões. The URL is the state: Apps is `/connections`, Mensagens is
 * `/connections?tab=messages`, so an old link redirects to the tab it names and a reload keeps it.
 */
export function ConnectionsTabs({
  current,
  className,
  bar = false,
}: {
  current: "apps" | "messages";
  className?: string;
  /** In the page bar (Figma 200:331072): 32 px like the bar's other controls, which the bar's strip clips to. */
  bar?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const trigger = bar
    ? "h-8 flex-none rounded-none border-0 border-transparent border-b-2 px-0 text-[13.5px] after:hidden data-active:border-b-(--text-strong) dark:group-data-[variant=line]/tabs-list:data-active:border-b-(--text-strong)"
    : "h-10 flex-none px-0 text-sm";
  const go = (value: string) =>
    void navigate({
      to: "/connections",
      search: value === "messages" ? { tab: "messages" } : {},
    });
  /* A phone shows the two tabs as one switch across the page (Figma 200:333605). */
  const phone = bar ? (
    <SegmentedControl
      aria-label={t("Connections")}
      className="w-[calc(100vw-2.25rem)] md:hidden"
      onValueChange={go}
      options={[
        { id: "apps", label: t("Apps", { context: "connections" }) },
        { id: "messages", label: t("Messages") },
      ]}
      stretch
      value={current}
    />
  ) : null;
  return (
    <>
      {phone}
      <Tabs
        className={cn(className, bar && "max-md:hidden")}
        onValueChange={(value) =>
          void navigate({
            to: "/connections",
            search: value === "messages" ? { tab: "messages" } : {},
          })
        }
        value={current}
      >
        <TabsList className={bar ? "h-8 gap-5" : "h-10 gap-5"} variant="line">
          <TabsTrigger className={trigger} value="apps">
            {t("Apps", { context: "connections" })}
          </TabsTrigger>
          <TabsTrigger className={trigger} value="messages">
            {t("Messages")}
          </TabsTrigger>
        </TabsList>
      </Tabs>
    </>
  );
}
