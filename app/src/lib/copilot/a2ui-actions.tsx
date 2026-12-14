/**
 * Settled-state persistence, idempotent `sendId` generation, and "Save as Page" footer
 * for interactive chat surfaces (#798 Phase 1).
 *
 * Settled-state semantics adapted from milind-soni/OpenMausBot `server/chat-widgets.ts`
 * (Apache-2.0, commit 8d0fccd92171fd50f734a5d6fd78faf05265dd1f).
 */
import { surfaceToPagePayload } from "@openbot/shared/interactive-chat";
import { BookmarkPlus, Check } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

const SETTLED_STORAGE_KEY = "turno.a2ui.settled.v1";
const memorySettled = new Map<string, string>();

function readSettledMap(): Record<string, string> {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(SETTLED_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, string>;
        }
      }
    }
  } catch {
    // Private browsing or unavailable storage falls back to in-memory map.
  }
  return Object.fromEntries(memorySettled);
}

/** Check whether an interactive control/action was already submitted (survives page reload). */
export function isActionSettled(actionKey: string): string | null {
  const fromMemory = memorySettled.get(actionKey);
  if (fromMemory !== undefined) return fromMemory;
  const stored = readSettledMap()[actionKey];
  return typeof stored === "string" ? stored : null;
}

/** Mark an interactive choice/action as settled so reload keeps the choice marked and avoids re-submitting. */
export function markActionSettled(actionKey: string, summary: string): void {
  memorySettled.set(actionKey, summary);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const next = { ...readSettledMap(), [actionKey]: summary };
      // Keep bounded to the 200 most recent settled actions.
      const entries = Object.entries(next).slice(-200);
      window.localStorage.setItem(
        SETTLED_STORAGE_KEY,
        JSON.stringify(Object.fromEntries(entries)),
      );
    }
  } catch {
    // Ignore quota/storage errors.
  }
}

/** Clear settled state (used by unit tests). */
export function clearSettledActions(): void {
  memorySettled.clear();
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(SETTLED_STORAGE_KEY);
    }
  } catch {
    // Ignore.
  }
}

/** Generate a deterministic-prefix idempotency token (`sendId`) for an interactive action. */
export function generateA2UISendId(actionKey: string): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${actionKey.replace(/[^a-zA-Z0-9:_-]/g, "").slice(0, 48)}:${random}`;
}

/**
 * Compact action bar rendered below interactive chat replies with a "Save as Page" button
 * that persists the surface via the existing `POST /api/pages` endpoint.
 */
export function InteractiveSurfaceFooter({
  surface,
  projectId,
  onSaved,
}: {
  surface: unknown;
  projectId?: string;
  onSaved?: (pageId: string) => void;
}) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  const [savedId, setSavedId] = useState<string | null>(null);

  const payload = surfaceToPagePayload(surface, t("Interactive page"));
  if (!payload) return null;

  const handleSave = async () => {
    setStatus("saving");
    try {
      const response = await fetch("/api/pages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ownerScope: projectId ? "project" : "business",
          ...payload,
          ...(projectId ? { projectId } : {}),
        }),
      });
      if (!response.ok) {
        setStatus("error");
        return;
      }
      const data = (await response.json()) as {
        id?: string;
        page?: { id?: string };
      };
      const id = data.id ?? data.page?.id ?? "";
      setSavedId(id || null);
      setStatus("saved");
      if (id) onSaved?.(id);
    } catch {
      setStatus("error");
    }
  };

  return (
    <div className="mt-2 flex items-center justify-end gap-2">
      {status === "error" ? (
        <span className="text-xs text-[var(--destructive)]" role="alert">
          {t("Could not save as Page.")}
        </span>
      ) : null}
      <button
        className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-xs font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] disabled:opacity-50"
        disabled={status === "saving" || status === "saved"}
        onClick={handleSave}
        type="button"
      >
        {status === "saved" ? (
          <>
            <Check
              aria-hidden="true"
              className="h-3.5 w-3.5 text-[var(--success)]"
            />
            {savedId ? t("Saved as Page") : t("Saved")}
          </>
        ) : (
          <>
            <BookmarkPlus aria-hidden="true" className="h-3.5 w-3.5" />
            {status === "saving" ? t("Saving…") : t("Save as Page")}
          </>
        )}
      </button>
    </div>
  );
}
