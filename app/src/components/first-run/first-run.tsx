import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/brand/brand-mark";
import { Button } from "@/components/ui/button";
import { type FirstRunStep, isTourStep } from "@/lib/first-run/areas";
import { Tour } from "./tour/tour";

/**
 * First run (#809, #505): the onboarding tour followed directly by Turno's conversation.
 *
 * The old guided screens (area, goals, guided conversation) and legacy wizard are retired. Any
 * saved step from an older generation (1–9, 16) completes onboarding immediately and opens
 * Turno's conversation without losing any existing user data.
 */
export function FirstRun({
  step,
  onStep,
  onLeave,
  leaving,
  leaveError,
}: {
  step: FirstRunStep;
  onStep: (step: FirstRunStep) => void;
  onLeave: () => void;
  leaving: boolean;
  leaveError: boolean;
}) {
  const { t } = useTranslation();
  const retired = !isTourStep(step);

  useEffect(() => {
    if (retired && !leaving && !leaveError) {
      onLeave();
    }
  }, [retired, leaving, leaveError, onLeave]);

  if (isTourStep(step)) {
    return (
      <Tour
        leaveError={leaveError}
        leaving={leaving}
        onDone={onLeave}
        onStep={onStep}
        step={step}
      />
    );
  }

  return (
    <div className="grid min-h-svh place-items-center bg-background px-6">
      <div className="flex max-w-md flex-col items-center gap-4 text-center">
        <BrandMark enter size={60} />
        {leaveError ? (
          <>
            <p className="text-sm text-destructive" role="alert">
              {t("Couldn't finish. Try again.")}
            </p>
            <Button disabled={leaving} onClick={onLeave} size="xl">
              {t("Enter Turno")}
            </Button>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{t("One moment.")}</p>
        )}
      </div>
    </div>
  );
}
