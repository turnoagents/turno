import { IconPlus } from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/**
 * THE MODEL SELECTOR WHEN NO MODEL CAN RUN.
 *
 * A catalogue always carries a default name — the installation's configured model — even when this
 * deployment holds no key, plan or account to reach it (`server/src/model-catalogue.ts`,
 * `configured()`), and `usable` is what tells the two apart. Drawing that name promises an AI the
 * person does not have, so every selector shows these words instead: no model's name, no vendor's
 * mark, and the one way out — Settings › AI, where an account or key is connected.
 *
 * With the screen's own navigation at hand the button opens the design system's "Sem modelo" card
 * (title, one sentence, "Abrir Configurações › IA"); a plain link keeps the same promise in a
 * surface without a router (the preview), and both point at `/settings/ai`.
 */
export function ChooseModelButton({
  onConnect,
  className,
}: {
  /** Where Settings › AI lives, when the caller has the router at hand. */
  onConnect?: () => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const classes = cn(
    buttonVariants({ variant: "ghost", size: "sm" }),
    "h-8 shrink-0 gap-1.5 px-2 font-normal text-muted-foreground",
    className,
  );
  const contents = (
    <>
      <IconPlus aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 truncate">{t("Choose a model")}</span>
    </>
  );
  if (onConnect)
    return (
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger
          render={
            <Button
              aria-label={t("Choose a model")}
              className={classes}
              data-slot="choose-model"
              type="button"
              variant="ghost"
            >
              {contents}
            </Button>
          }
        />
        <PopoverContent
          align="start"
          className="w-[min(20rem,calc(100vw-2rem))] gap-3 rounded-xl border border-border p-4 shadow-[0_4px_16px_rgb(0_0_0/0.1),0_1px_3px_rgb(0_0_0/0.06)] ring-0"
          side="top"
          sideOffset={8}
        >
          <div className="flex flex-col gap-1">
            <PopoverTitle className="font-medium text-sm text-foreground">
              {t("No model can run yet")}
            </PopoverTitle>
            <PopoverDescription className="text-muted-foreground text-sm">
              {t("Connect an AI account or key to pick a model.")}
            </PopoverDescription>
          </div>
          <Button
            className="self-start"
            data-slot="choose-model-open-settings"
            onClick={() => {
              setOpen(false);
              onConnect();
            }}
            size="sm"
            type="button"
            variant="secondary"
          >
            {t("Open Settings › AI")}
          </Button>
        </PopoverContent>
      </Popover>
    );
  return (
    <a
      aria-label={t("Choose a model")}
      className={classes}
      data-slot="choose-model"
      href="/settings/ai"
    >
      {contents}
    </a>
  );
}
