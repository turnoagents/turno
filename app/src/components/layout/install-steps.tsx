import {
  IconChevronLeft,
  IconChevronRight,
  IconCopy,
  IconDownload,
  IconRefresh,
  IconX,
} from "@tabler/icons-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

/**
 * The install-and-pin guide, shared by the #466 Safari hint and the #503 phone pop-up.
 *
 * The drawings are the app's own, in its own tokens (never Apple screenshots): enough to recognise
 * the real screen, with a ring on the spot to tap. The pop-up and the hint draw the same four Safari
 * steps from here so the two can never drift.
 */
const TAP = "ring-2 ring-primary ring-offset-2 ring-offset-background";

function Glyph({
  children,
  className = "size-5",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.7"
      viewBox="0 0 24 24"
    >
      {children}
    </svg>
  );
}

const ShareGlyph = () => (
  <Glyph>
    <path d="M12 15V3.5M8.5 7 12 3.5 15.5 7M8.5 10H8a2 2 0 0 0-2 2v6.5a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V12a2 2 0 0 0-2-2h-.5" />
  </Glyph>
);

const AddToHomeGlyph = () => (
  <Glyph>
    <rect height="16" rx="4" width="16" x="4" y="4" />
    <path d="M12 8.5v7M8.5 12h7" />
  </Glyph>
);

/** Safari's page-menu icon: three lines, the middle one shorter. */
const MenuGlyph = () => (
  <Glyph className="size-4">
    <path d="M4 7h16M4 12h10M4 17h13" />
  </Glyph>
);

/** Chrome's overflow menu: three dots, as the address bar draws it. */
const MoreGlyph = () => (
  <Glyph className="size-4">
    <circle cx="12" cy="5" fill="currentColor" r="1.3" stroke="none" />
    <circle cx="12" cy="12" fill="currentColor" r="1.3" stroke="none" />
    <circle cx="12" cy="19" fill="currentColor" r="1.3" stroke="none" />
  </Glyph>
);

const Bar = ({ className = "flex-1" }: { className?: string }) => (
  <span className={cn("h-1.5 rounded-full bg-border", className)} />
);

/** The frame all the drawings share: decorative, the sentence above it says the same. */
function Mini({ children }: { children: ReactNode }) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none select-none rounded-xl border border-border bg-muted/50 p-2.5"
    >
      {children}
    </div>
  );
}

const PILL =
  "flex h-9 items-center rounded-full border border-border bg-background text-muted-foreground";

export function BarMini() {
  return (
    <Mini>
      <div className="flex items-center gap-2">
        <span className={cn(PILL, "w-20 justify-around")}>
          <IconChevronLeft className="size-4" />
          <IconChevronRight className="size-4" />
        </span>
        <span className={cn(PILL, "min-w-0 flex-1 gap-2 px-1.5")}>
          <span
            className={cn(
              "flex size-6 shrink-0 items-center justify-center rounded-full text-foreground",
              TAP,
            )}
          >
            <MenuGlyph />
          </span>
          <Bar />
          <IconRefresh className="size-4 shrink-0" />
        </span>
        <span className={cn(PILL, "w-9 justify-center")}>
          <IconCopy className="size-4" />
        </span>
      </div>
    </Mini>
  );
}

/** A Chrome top bar: the address, and the three-dot menu ringed at the right. */
export function AndroidBarMini() {
  return (
    <Mini>
      <div className="flex items-center gap-2">
        <span className={cn(PILL, "w-14 justify-around")}>
          <IconChevronLeft className="size-4" />
          <IconChevronRight className="size-4" />
        </span>
        <span className={cn(PILL, "min-w-0 flex-1 gap-2 px-2.5")}>
          <span className="flex size-4 shrink-0 items-center justify-center rounded-sm border border-border" />
          <Bar className="max-w-28" />
        </span>
        <span
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-background text-foreground",
            TAP,
          )}
        >
          <MoreGlyph />
        </span>
      </div>
    </Mini>
  );
}

/** A list of rows where only one is real text, ringed; the others are grey bars. */
export function RowsMini({ icon, label }: { icon: ReactNode; label: string }) {
  const ghost = (
    <div className="flex h-9 items-center gap-2.5 px-2.5">
      <span className="size-5 shrink-0 rounded bg-border" />
      <Bar className="max-w-28 flex-1" />
    </div>
  );
  return (
    <Mini>
      <div className="flex flex-col gap-1 rounded-lg bg-background py-1.5">
        {ghost}
        <div
          className={cn(
            "mx-1.5 flex h-9 items-center gap-2.5 rounded-lg bg-muted px-1.5 text-foreground",
            TAP,
          )}
        >
          <span className="shrink-0">{icon}</span>
          <span className="min-w-0 truncate font-medium text-sm">{label}</span>
        </div>
      </div>
    </Mini>
  );
}

export function AddMini({ toggle, add }: { toggle: string; add: string }) {
  return (
    <Mini>
      <div className="flex items-center gap-2">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-border text-muted-foreground">
          <IconX className="size-3.5" />
        </span>
        <span className="flex flex-1 justify-center">
          <Bar className="w-24" />
        </span>
        <span
          className={cn(
            "rounded-full bg-primary px-3 py-1 font-medium text-primary-foreground text-xs",
            TAP,
          )}
        >
          {add}
        </span>
      </div>
      <div className="mt-2.5 flex items-center justify-between gap-3 rounded-lg bg-background px-3 py-2">
        <span className="min-w-0 truncate text-sm">{toggle}</span>
        {/* A switch drawn already on: this is the state the person should leave it in. */}
        <span className="flex h-5 w-9 shrink-0 items-center justify-end rounded-full bg-primary px-0.5">
          <span className="size-4 rounded-full bg-primary-foreground" />
        </span>
      </div>
    </Mini>
  );
}

/** The Chrome install confirmation, with the button to press ringed. */
export function AndroidDialogMini({
  cancel,
  install,
}: {
  cancel: string;
  install: string;
}) {
  return (
    <Mini>
      <div className="rounded-xl bg-background p-3">
        <Bar className="w-24" />
        <Bar className="mt-2 w-full" />
        <Bar className="mt-1.5 w-3/4" />
        <div className="mt-3 flex justify-end gap-2">
          <span className="rounded-full px-3 py-1 font-medium text-muted-foreground text-xs">
            {cancel}
          </span>
          <span
            className={cn(
              "rounded-full bg-primary px-3 py-1 font-medium text-primary-foreground text-xs",
              TAP,
            )}
          >
            {install}
          </span>
        </div>
      </div>
    </Mini>
  );
}

function Step({
  n,
  mini,
  children,
}: {
  n: number;
  mini: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="flex flex-col gap-2" data-testid={`install-step-${n}`}>
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="mt-px flex size-6 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-muted-foreground text-xs tabular-nums"
        >
          {n}
        </span>
        <div className="min-w-0 flex-1 text-pretty text-foreground">
          {children}
        </div>
      </div>
      {mini}
    </li>
  );
}

/** One whole sentence per key; `<b>…</b>` marks the menu name, kept in one piece on one line. */
export function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split(/(<b>.*?<\/b>)/).map((part, i) =>
        part.startsWith("<b>") ? (
          <strong
            className="whitespace-nowrap"
            // biome-ignore lint/suspicious/noArrayIndexKey: static split of one sentence
            key={i}
          >
            {part.slice(3, -4).replaceAll(" ", "\u00a0")}
          </strong>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** The four Safari steps from #466, reused by the hint sheet and the #503 pop-up. */
export function IosInstallSteps() {
  const { t } = useTranslation();
  return (
    <ol className="flex flex-col gap-4">
      <Step mini={<BarMini />} n={1}>
        {t("In Safari's bottom bar, tap the menu icon, left of the address.")}
      </Step>
      <Step mini={<RowsMini icon={<ShareGlyph />} label={t("Share")} />} n={2}>
        <Rich text={t("In the menu, tap <b>Share</b>.")} />
      </Step>
      <Step
        mini={
          <RowsMini icon={<AddToHomeGlyph />} label={t("Add to Home Screen")} />
        }
        n={3}
      >
        <Rich text={t("Tap <b>Add to Home Screen</b>.")} />{" "}
        <span className="text-muted-foreground">
          <Rich text={t("Don't see it? Tap <b>View More</b> first.")} />
        </span>
      </Step>
      <Step
        mini={<AddMini add={t("Add")} toggle={t("Open as Web App")} />}
        n={4}
      >
        <Rich
          text={t("Leave <b>Open as Web App</b> on, then tap <b>Add</b>.")}
        />
      </Step>
    </ol>
  );
}

/** The same guide for Android, in Chrome. */
export function AndroidInstallSteps() {
  const { t } = useTranslation();
  return (
    <ol className="flex flex-col gap-4">
      <Step mini={<AndroidBarMini />} n={1}>
        {t("In Chrome, tap the menu (three dots) at the top.")}
      </Step>
      <Step
        mini={
          <RowsMini
            icon={<IconDownload className="size-5" />}
            label={t("Install app")}
          />
        }
        n={2}
      >
        <Rich text={t("Tap <b>Install app</b>.")} />
      </Step>
      <Step
        mini={<AndroidDialogMini cancel={t("Cancel")} install={t("Install")} />}
        n={3}
      >
        <Rich text={t("Confirm with <b>Install</b>.")} />
      </Step>
    </ol>
  );
}
