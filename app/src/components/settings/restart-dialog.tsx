import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { appConfig } from "@/lib/generated/application-config";

/**
 * The question before the app restarts its own services: it stops the agents that are running, so it
 * is asked, wherever Restart is offered (About and updates, and the warning on Routines).
 */
export function RestartDialog({
  onConfirm,
  onOpenChange,
  open,
}: {
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const { t } = useTranslation();
  const product = appConfig.brand.productName;
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Restart {{product}}?", { product })}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-2 text-muted-foreground text-sm">
          {t(
            "The agents running now will be interrupted and start again in a few seconds.",
          )}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={() => onOpenChange(false)} variant="outline">
            {t("Cancel")}
          </Button>
          <Button
            onClick={() => {
              onOpenChange(false);
              onConfirm();
            }}
          >
            {t("Restart")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
