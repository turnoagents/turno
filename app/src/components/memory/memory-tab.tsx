import { useTranslation } from "react-i18next";
import { KnowledgeShell } from "@/components/knowledge/knowledge-shell";
import { HermesMemories } from "@/components/learning/hermes-memories";
import { MemoryList } from "@/components/memory/memories";
import { MemoryTablePage } from "@/components/memory/memory-table";
import {
  useOffersHermesLearning,
  useOffersMemory,
} from "@/lib/deployment/queries";

/**
 * The memories page reads BOTH places a memory can live.
 *
 * `MemoryList` is the database the person and the import write to (`personal_memories`).
 * `HermesMemories` is the separate profile files a Bot keeps. This page used to draw only the
 * second whenever the deployment offered Hermes learning, so an account whose 542 imported
 * memories were in the database opened on "Nothing remembered yet" (#326). A team deployment can
 * have both; the page now says what each list is instead of choosing one for the person.
 *
 * The frame and the tabs come from #324: the heading and the tabs stay fixed, and each tab's
 * description sits below them.
 */
export function MemoryTab({
  initialMemoryId,
  initialQuery,
  onClearInitialMemory,
}: {
  initialMemoryId?: string;
  initialQuery?: string;
  onClearInitialMemory?: () => void;
} = {}) {
  const { t } = useTranslation();
  const memory = useOffersMemory();
  const hermes = useOffersHermesLearning();
  const hermesSection = hermes ? (
    <section className="mt-12" data-testid="agent-memory-files">
      <h2 className="font-semibold text-base">{t("Agent memory files")}</h2>
      <p className="mt-1 text-pretty text-muted-foreground text-sm leading-relaxed">
        {t(
          memory
            ? "What each agent keeps in its own profile, separate from the memories above."
            : "What each agent keeps in its own profile.",
        )}
      </p>
      <HermesMemories />
    </section>
  ) : null;
  // Figma 188:328357: the table with the rail; a server with Hermes files only keeps them here.
  return memory ? (
    <MemoryTablePage
      after={hermesSection}
      initialMemoryId={initialMemoryId}
      initialQuery={initialQuery}
      onClearInitialMemory={onClearInitialMemory}
    />
  ) : (
    <KnowledgeShell section="memory">{hermesSection}</KnowledgeShell>
  );
}

/** The two places a memory can live, drawn as the two lists they are. */
export function MemorySources({
  memory,
  hermes,
}: {
  /** The database the person and the import write to (`personal_memories`). */
  memory: boolean;
  /** The separate profile files a Hermes-backed Bot keeps. */
  hermes: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      {memory ? (
        <MemoryList
          description={t(
            "Manage what your agents remember about you. Facts you add are shared with all agents; learned facts stay with the agent that learned them.",
          )}
        />
      ) : null}
      {hermes ? (
        <section className="mt-12" data-testid="agent-memory-files">
          <h2 className="font-semibold text-base">{t("Agent memory files")}</h2>
          <p className="mt-1 text-pretty text-muted-foreground text-sm leading-relaxed">
            {t(
              "What each agent keeps in its own profile, separate from the memories above.",
            )}
          </p>
          <HermesMemories />
        </section>
      ) : null}
    </>
  );
}
