import { IconAlertTriangle } from "@tabler/icons-react";
import type { ErrorComponentProps } from "@tanstack/react-router";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import i18n from "@/i18n";

/**
 * What a page shows when it fails to open: a module that could not load (an old tab after an
 * update) or a route that threw. The router's own default was an English "Something went wrong!"
 * with the technical message and an internal address underneath. A person gets one sentence and
 * one action, and the technical detail goes to the console for whoever is debugging.
 */
export function RouteError({ error }: ErrorComponentProps) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div
      className="mx-auto flex min-h-[60dvh] max-w-md flex-col items-center justify-center gap-4 px-6 text-center"
      data-testid="route-error"
      role="alert"
    >
      <IconAlertTriangle className="size-8 text-muted-foreground" />
      <h1 className="font-medium text-lg">
        {i18n.t("Turno couldn't open this page")}
      </h1>
      <p className="text-muted-foreground text-sm">
        {i18n.t(
          "Reload to try again. If it keeps happening, close and open Turno again.",
        )}
      </p>
      <Button onClick={() => window.location.reload()}>
        {i18n.t("Reload")}
      </Button>
    </div>
  );
}
