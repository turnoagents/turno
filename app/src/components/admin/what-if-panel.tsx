import {
  EMPTY_WHAT_IF_ACTION,
  missingFrom,
  type WhatIfAction,
} from "@openbot/shared/what-if";
import { IconSparkles } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PageCard, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { LoadError } from "@/components/ui/load-state";
import { ActionChips } from "@/components/what-if/action-chips";
import { WhatIfResultView } from "@/components/what-if/what-if-result";
import { isComposing } from "@/lib/composing";
import {
  askWhatIf,
  checkWhatIf,
  type WhatIfChecked,
} from "@/lib/what-if/check";
import { whatIfVocabularyQueryOptions } from "@/lib/what-if/queries";

const QUESTION_LIMIT = 500;

export function WhatIfPanel({
  initialAction = EMPTY_WHAT_IF_ACTION,
}: {
  initialAction?: WhatIfAction;
}) {
  const { t } = useTranslation();
  const vocabulary = useQuery(whatIfVocabularyQueryOptions());
  const [text, setText] = useState("");
  const [asking, setAsking] = useState(false);
  const [askProblem, setAskProblem] = useState<string | null>(null);
  const [unclear, setUnclear] = useState<string | null>(null);
  /** The question the chips were read from, until the admin starts over. */
  const [asked, setAsked] = useState<string | null>(null);
  const [action, setActionState] = useState<WhatIfAction>(initialAction);
  const [checked, setChecked] = useState<WhatIfChecked | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkProblem, setCheckProblem] = useState<string | null>(null);
  const question = text.trim();

  const setAction = (next: WhatIfAction) => {
    setActionState(next);
    // The answer below is for the action as it was checked; a change makes it stale.
    setChecked(null);
    setCheckProblem(null);
  };

  const ask = async () => {
    if (!question || asking) return;
    setAskProblem(null);
    setUnclear(null);
    setAsking(true);
    try {
      const reading = await askWhatIf(question);
      if (reading.understood === "no") setUnclear(reading.unclear);
      else {
        setAsked(question);
        setAction(reading.action);
      }
    } catch (thrown) {
      setAskProblem((thrown as Error).message);
    } finally {
      setAsking(false);
    }
  };

  const missing = vocabulary.data
    ? missingFrom(action, vocabulary.data)
    : t("Loading this Turno's agents and apps.");

  const check = async () => {
    if (missing || checking) return;
    setCheckProblem(null);
    setChecking(true);
    try {
      setChecked(await checkWhatIf(action, asked ?? undefined));
    } catch (thrown) {
      setCheckProblem((thrown as Error).message);
    } finally {
      setChecking(false);
    }
  };

  return (
    <>
      <form
        className="flex flex-col gap-2"
        data-asking={asking ? "true" : undefined}
        onSubmit={(event) => {
          event.preventDefault();
          void ask();
        }}
      >
        <InputGroup>
          <InputGroupAddon>
            <IconSparkles />
          </InputGroupAddon>
          <InputGroupInput
            aria-label={t("Ask what would happen")}
            maxLength={QUESTION_LIMIT}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              // A composing IME's Enter picks a word. It doesn't ask.
              if (event.key === "Enter" && isComposing(event))
                event.preventDefault();
            }}
            placeholder={t(
              "Could the Sales agent send email from Gmail when a routine runs it?",
            )}
            value={text}
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              disabled={!question || asking}
              size="sm"
              type="submit"
              variant="default"
            >
              {asking ? t("Reading…") : t("Ask")}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
        {askProblem ? (
          <p
            className="text-destructive text-sm"
            data-what-if-problem
            role="alert"
          >
            {askProblem}
          </p>
        ) : unclear ? (
          <p
            className="text-amber-700 text-sm dark:text-amber-500"
            data-what-if-unclear
          >
            {unclear}
          </p>
        ) : null}
      </form>

      <PageSection
        description={
          asked
            ? t(
                "This is how Turno read your question. Change anything it got wrong, then check it.",
              )
            : t("Ask a question above, or set the action yourself.")
        }
        title={t("The action")}
      >
        <PageCard
          className="mt-4"
          footer={
            <Button
              aria-describedby={missing ? "what-if-missing" : undefined}
              disabled={Boolean(missing) || checking}
              onClick={() => void check()}
              title={
                missing
                  ? t("Check is disabled: {{reason}}", {
                      reason: t(missing),
                    })
                  : undefined
              }
              type="button"
            >
              {checking ? t("Checking…") : t("Check")}
            </Button>
          }
        >
          {vocabulary.isError ? (
            <LoadError
              message={t("Couldn't load this Turno's agents and apps.")}
              onRetry={() => void vocabulary.refetch()}
              retrying={vocabulary.isFetching}
            />
          ) : (
            <ActionChips
              action={action}
              onChange={setAction}
              vocabulary={vocabulary.data}
            />
          )}
          {missing && vocabulary.data ? (
            <p
              className="mt-3 text-muted-foreground text-sm"
              data-what-if-missing
              id="what-if-missing"
            >
              {t("Check is disabled: {{reason}}", { reason: t(missing) })}
            </p>
          ) : null}
          {checkProblem ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {checkProblem}
            </p>
          ) : null}
        </PageCard>
      </PageSection>

      {checked ? (
        <PageSection
          description={t("Each control, in the order Turno checks them.")}
          title={t("What happens")}
        >
          <WhatIfResultView result={checked.result} />
        </PageSection>
      ) : null}
    </>
  );
}
