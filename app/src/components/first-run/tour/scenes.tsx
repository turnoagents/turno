import {
  IconAdjustmentsHorizontal,
  IconBook2,
  IconCheck,
  IconChevronDown,
  IconEye,
  IconHandStop,
  IconLock,
  IconMoon,
  IconPlus,
  IconShare,
  IconSun,
} from "@tabler/icons-react";
import type { TFunction } from "i18next";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/marks/brand-mark";
import type { ApprovalMode } from "@/lib/approvals";
import { cn } from "@/lib/utils";
import { AgentHead, TOUR_EASE, tourStagger } from "./tour-shell";

const CARD =
  "rounded-2xl border border-(--tour-card-line) bg-(--tour-card) text-(--tour-ink)";

/* ------------------------------------------------------------------------------------------------
 * 2 · Your team keeps going when you stop. A 24-hour dial: night at the top, day at the bottom. The
 * hand stops at each agent, the time shows in the middle, and what it finished joins the list.
 * --------------------------------------------------------------------------------------------- */

type Shift = {
  who: "wilson" | "frank" | "gilbert" | "joana";
  name: string;
  minutes: number;
  done: string;
};

export function TeamClockScene() {
  const { t } = useTranslation();
  const reduced = useReducedMotion() === true;
  const shifts: Shift[] = [
    {
      who: "wilson",
      name: "Wilson",
      minutes: 2 * 60 + 14,
      done: t("Fixed the sign-in bug"),
    },
    {
      who: "frank",
      name: "Frank",
      minutes: 8 * 60 + 30,
      done: t("Closed yesterday's books"),
    },
    {
      who: "gilbert",
      name: "Gilbert",
      minutes: 11 * 60 + 5,
      done: t("Sent 12 sales follow-ups"),
    },
    {
      who: "joana",
      name: "Joana",
      minutes: 15 * 60 + 40,
      done: t("Answered 8 support customers"),
    },
  ];
  const last = shifts.length - 1;
  // Reduced motion lands on the finished picture; otherwise the hand walks the day once.
  const [at, setAt] = useState(reduced ? last : 0);
  useEffect(() => {
    if (reduced || at >= last) return;
    const id = setTimeout(() => setAt((step) => step + 1), 1100);
    return () => clearTimeout(id);
  }, [at, last, reduced]);

  const current = shifts[at] ?? shifts[last];
  const clock = (minutes: number) =>
    `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  const angle = (minutes: number) => (minutes / (24 * 60)) * 360;
  const seen = shifts.slice(0, at + 1).reverse();

  const TINT: Record<Shift["who"], string> = {
    joana: "bg-[#f07a6a]/22",
    gilbert: "bg-[#e2b33c]/22",
    frank: "bg-[#c9693e]/22",
    wilson: "bg-[#9dae5c]/22",
  };
  const clockStars: [number, number, number][] = [
    [122.4, 76.4, 3.2],
    [206.8, 68.8, 2.4],
    [155, 93, 2],
    [234.5, 98.5, 3],
    [90.9, 110.9, 2.2],
    [200, 82, 2.6],
    [253, 129, 2],
  ];

  return (
    <div className="flex w-full max-w-[440px] flex-col items-center">
      {/* Exact 340×340 Figma dial (511:507582), scaled smoothly on narrow screens. */}
      <div aria-hidden="true" className="relative size-[290px] sm:size-[340px]">
        <div className="relative size-[340px] origin-top-left scale-[0.853] sm:scale-100">
          {/* Sky circle: 276×276 at (32, 32) */}
          <div
            className="absolute top-[32px] left-[32px] size-[276px] rounded-full"
            style={{
              background:
                "linear-gradient(180deg, #161a2b 0%, #1d2133 48%, #2a2622 100%)",
            }}
          />
          {/* 24h ring: 300×300 at (20, 20), 12px thick, opacity 92% */}
          <div
            className="absolute top-[20px] left-[20px] size-[300px] rounded-full opacity-92"
            style={{
              background:
                "conic-gradient(from 0deg, #3b4775 0deg, #8f7f86 70deg, #e3c9a3 150deg, #efdcbf 180deg, #e3c9a3 210deg, #8f7f86 290deg, #3b4775 360deg)",
              mask: "radial-gradient(circle, transparent 138px, #000 138.6px)",
              WebkitMask:
                "radial-gradient(circle, transparent 138px, #000 138.6px)",
            }}
          />
          {/* 7 stars from Figma 551:574298–574304 */}
          {clockStars.map(([left, top, size]) => (
            <span
              className="absolute rounded-full bg-white/65"
              key={`${left}-${top}`}
              style={{ left, top, width: size, height: size }}
            />
          ))}
          {/* All 24 hour tick marks (4 major 7px, 20 minor 4px) from Figma 551:574305–574328 */}
          <svg
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 size-[340px]"
            viewBox="0 0 340 340"
          >
            {Array.from({ length: 24 }, (_, hour) => {
              const rad = ((hour * 15 - 90) * Math.PI) / 180;
              const major = hour % 6 === 0;
              const rOuter = 131;
              const rInner = major ? 124 : 127;
              return (
                <line
                  // biome-ignore lint/suspicious/noArrayIndexKey: the 24 hour marks never change order.
                  key={hour}
                  stroke={
                    major ? "rgba(255,255,255,0.34)" : "rgba(255,255,255,0.16)"
                  }
                  strokeLinecap="round"
                  strokeWidth={major ? 1.5 : 1}
                  x1={170 + Math.cos(rad) * rInner}
                  x2={170 + Math.cos(rad) * rOuter}
                  y1={170 + Math.sin(rad) * rInner}
                  y2={170 + Math.sin(rad) * rOuter}
                />
              );
            })}
          </svg>
          {/* 06 and 18 labels at exact Figma coordinates */}
          <span className="absolute top-[163px] left-[274px] -translate-x-1/2 font-mono text-[11px] leading-none text-[#8a8a86]">
            06
          </span>
          <span className="absolute top-[163px] left-[66px] -translate-x-1/2 font-mono text-[11px] leading-none text-[#8a8a86]">
            18
          </span>
          <IconMoon
            className="absolute top-[56px] left-[162px] text-white/70"
            size={16}
            stroke={1.5}
          />
          <IconSun
            className="absolute top-[268px] left-[162px] text-white/55"
            size={16}
            stroke={1.5}
          />
          {/* Rotating white hand */}
          <motion.div
            animate={{ rotate: angle(current.minutes) }}
            className="absolute inset-0"
            initial={false}
            transition={{ duration: reduced ? 0 : 0.8, ease: [0.4, 0, 0.2, 1] }}
          >
            <span className="absolute top-[22px] left-1/2 h-[38px] w-[2px] -translate-x-1/2 rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.45)]" />
          </motion.div>
          {/* Center digital time + active agent name */}
          <div className="absolute top-[134px] left-[90px] flex h-[72px] w-[160px] flex-col items-center">
            <AnimatePresence initial={false} mode="wait">
              <motion.div
                animate={{ opacity: 1, y: 0 }}
                className="flex flex-col items-center"
                exit={{ opacity: 0, y: -4 }}
                initial={{ opacity: 0, y: 4 }}
                key={current.who}
                transition={{ duration: 0.2 }}
              >
                <span className="text-[46px] leading-none font-semibold tracking-[-1.38px] text-[#ededeb] tabular-nums">
                  {clock(current.minutes)}
                </span>
                <span className="mt-[6px] text-[13.5px] leading-none text-[#a3a39e]">
                  {current.name}
                </span>
              </motion.div>
            </AnimatePresence>
          </div>
          {/* 4 agents on the 150px ring, each backed by a 51px panel disc so the ring never cuts the face */}
          {shifts.map((shift, index) => {
            const radians = ((angle(shift.minutes) - 90) * Math.PI) / 180;
            const cx = 170 + Math.cos(radians) * 150;
            const cy = 170 + Math.sin(radians) * 150;
            const active = index === at;
            return (
              <div
                className="absolute"
                key={shift.who}
                style={{ left: cx, top: cy }}
              >
                <motion.div
                  animate={{
                    opacity: index <= at ? 1 : 0.35,
                    scale: active ? 1.04 : 1,
                  }}
                  className="relative grid place-items-center"
                  initial={false}
                  style={{ x: "-50%", y: "-50%" }}
                  transition={{ duration: 0.3, ease: TOUR_EASE }}
                >
                  <span
                    className={cn(
                      "absolute rounded-full bg-(--tour-panel)",
                      active ? "size-[48px]" : "size-[51px]",
                    )}
                  />
                  <span
                    className={cn(
                      "relative grid size-[44px] place-items-center overflow-hidden rounded-full bg-[#272727]",
                      active
                        ? "border-2 border-white shadow-[0_4px_14px_rgba(0,0,0,0.45)]"
                        : "border-4 border-[#1b1b1b] dark:border-[#1b1b1b]",
                    )}
                  >
                    <AgentHead size={44} who={shift.who} />
                  </span>
                </motion.div>
              </div>
            );
          })}
        </div>
      </div>

      <ul className="mt-[26px] flex min-h-[192px] w-full flex-col items-center gap-[8px]">
        <AnimatePresence initial={false}>
          {seen.map((shift) => {
            const waiting = shift.who === "joana";
            return (
              <motion.li
                animate={{ opacity: 1, y: 0 }}
                className="flex max-w-full items-center gap-[10px] rounded-[22px] border border-(--tour-card-line) py-[7px] pr-[14px] pl-[7px] text-[14px] text-(--tour-ink)"
                initial={{ opacity: 0, y: -6 }}
                key={shift.who}
                layout={!reduced}
                transition={{ duration: 0.34, ease: TOUR_EASE }}
              >
                <span
                  className={cn(
                    "grid size-[26px] shrink-0 place-items-center overflow-hidden rounded-[13px]",
                    TINT[shift.who],
                  )}
                >
                  <AgentHead size={26} who={shift.who} />
                </span>
                {waiting ? (
                  <span className="flex min-w-0 flex-col gap-px leading-tight">
                    <span className="truncate font-medium">{shift.done}</span>
                    <span className="flex items-center gap-[6px] text-[12.5px] text-(--tour-muted)">
                      <span className="size-[6px] rounded-full bg-[#7c93ff]" />
                      {t("Waiting for your approval · now")}
                    </span>
                  </span>
                ) : (
                  <>
                    <span className="truncate font-medium">
                      {shift.done} · {clock(shift.minutes)}
                    </span>
                    <IconCheck
                      className="shrink-0 text-[#4fb286]"
                      size={15}
                      stroke={2}
                    />
                  </>
                )}
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * 3 · Your data stays with you. Four promises that open, and the freedom switch that is real: the
 * choice is the approval mode the server keeps (`PATCH /api/approvals/preferences`).
 * --------------------------------------------------------------------------------------------- */

export function DataScene({
  mode,
  onMode,
  saving,
  failed,
  capped,
}: {
  mode: ApprovalMode;
  onMode: (mode: ApprovalMode) => void;
  saving: boolean;
  failed: boolean;
  /** Modes above the team's cap cannot be picked here (#645). */
  capped: (mode: ApprovalMode) => boolean;
}) {
  const { t } = useTranslation();
  const reduced = useReducedMotion() === true;
  const [open, setOpen] = useState<number | null>(null);
  const items: {
    icon: ReactNode;
    tone: string;
    title: string;
    body: string;
    more?: string[];
  }[] = [
    {
      icon: <IconHandStop size={16} stroke={1.75} />,
      tone: "text-[#c99520] bg-[#c99520]/16 dark:text-[#e0b13a]",
      title: t("Acts for you, within limits"),
      body: t("Sending, paying and posting through apps wait for your yes."),
      more: [
        t("On the card you see what goes out and to whom."),
        t("You approve from the computer or the phone."),
        t("The rules are in Settings › Approvals."),
      ],
    },
    {
      icon: <IconEye size={16} stroke={1.75} />,
      tone: "text-[#1b8577] bg-[#1b8577]/16 dark:text-[#3fb7a6]",
      title: t("Sees only what you allow"),
      body:
        mode === "full"
          ? t("With Full access, that includes every folder on this computer.")
          : t(
              "Each agent reaches only the folders, apps and projects you open to it.",
            ),
    },
    {
      icon: <IconBook2 size={16} stroke={1.75} />,
      tone: "text-[#c8452f] bg-[#c8452f]/16 dark:text-[#e66a52]",
      title: t("Learns how you work"),
      body: t("Keeps what you correct. Delete it whenever you like."),
    },
    {
      icon: <IconShare size={16} stroke={1.75} />,
      tone: "text-[#b84583] bg-[#b84583]/16 dark:text-[#e070ad]",
      title: t("Shares only what's needed"),
      body: t("Sends data to an app or a person only to do what you asked."),
    },
  ];
  const modes: { id: ApprovalMode; label: string; says: string }[] = [
    {
      id: "manual",
      label: t("Manual"),
      says: t(
        "Asks the first time for each kind of action and remembers until the conversation ends.",
      ),
    },
    {
      id: "auto",
      label: t("Auto (freedom)", { defaultValue: "Auto" }),
      says: t(
        "Works alone in the folders you allowed and stops only for risky steps.",
      ),
    },
    {
      id: "full",
      label: t("Full access"),
      says: t(
        "Works in any folder on this computer, deleting included, without asking. Sending, paying and posting through apps still wait for your yes.",
      ),
    },
  ];
  const chosen = modes.find((item) => item.id === mode) ?? modes[1];

  return (
    <div
      className={cn(
        CARD,
        "w-full max-w-[460px] overflow-hidden rounded-[16px]",
      )}
    >
      {items.map((item, index) => {
        const expanded = open === index && item.more;
        const rowContent = (
          <>
            <span
              className={cn(
                "grid size-[32px] shrink-0 place-items-center rounded-[10px]",
                item.tone,
              )}
            >
              {item.icon}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] leading-normal font-semibold">
                {item.title}
              </span>
              {/* On a phone the promises are titles only, as in the 390 frames; the line opens with the row. */}
              <span className="mt-[3px] hidden text-[13.5px] leading-[20px] text-(--tour-muted) lg:block">
                {item.body}
              </span>
            </span>
            {item.more ? (
              <IconChevronDown
                className={cn(
                  "mt-0.5 shrink-0 text-(--tour-faint) transition-transform duration-200",
                  expanded && "rotate-180",
                )}
                size={16}
              />
            ) : null}
          </>
        );
        return (
          <motion.div
            className="border-b border-(--tour-line) last:border-b-0"
            key={item.title}
            {...tourStagger(index, reduced, 10)}
          >
            {item.more ? (
              <button
                aria-expanded={open === index}
                className="flex w-full items-start gap-[14px] py-[14px] pr-[16px] pl-[14px] text-left transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.02]"
                onClick={() => setOpen(open === index ? null : index)}
                type="button"
              >
                {rowContent}
              </button>
            ) : (
              <div className="flex w-full items-start gap-[14px] py-[14px] pr-[16px] pl-[14px] text-left">
                {rowContent}
              </div>
            )}
            <AnimatePresence initial={false}>
              {expanded ? (
                <motion.ul
                  animate={{ height: "auto", opacity: 1 }}
                  className="overflow-hidden pr-4 pl-[60px] text-[13.5px] leading-[20px] text-(--tour-muted)"
                  exit={{ height: 0, opacity: 0 }}
                  initial={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.24, ease: TOUR_EASE }}
                >
                  {item.more?.map((line) => (
                    <li className="pb-1.5 last:pb-3.5" key={line}>
                      {line}
                    </li>
                  ))}
                </motion.ul>
              ) : null}
            </AnimatePresence>
          </motion.div>
        );
      })}

      <div className="pt-[14px] pr-[16px] pb-[16px] pl-[14px]">
        <div className="flex items-start gap-[14px]">
          <span className="grid size-[32px] shrink-0 place-items-center rounded-[10px] bg-black/[0.06] text-(--tour-ink) dark:bg-[#ededeb14]">
            <IconAdjustmentsHorizontal size={17} stroke={1.75} />
          </span>
          <div className="min-w-0 flex-1">
            <span
              className="block text-[15px] leading-normal font-semibold"
              id="tour-freedom"
            >
              {t("How much freedom they have")}
            </span>
            <div
              aria-labelledby="tour-freedom"
              className="mt-[7px] grid grid-cols-3 gap-[2px] rounded-[10px] bg-(--tour-chip) p-[3px]"
              role="radiogroup"
            >
              {modes.map((item) => {
                const on = item.id === mode;
                const blocked = capped(item.id);
                return (
                  // biome-ignore lint/a11y/useSemanticElements: a segmented switch, styled as one piece.
                  <button
                    aria-checked={on}
                    className={cn(
                      "h-[30px] rounded-[7px] text-[13px] font-semibold transition-colors",
                      on
                        ? "bg-black/10 text-(--tour-ink) dark:bg-[#ffffff1f]"
                        : "text-(--tour-muted) hover:text-(--tour-ink)",
                      blocked && "cursor-not-allowed opacity-40",
                    )}
                    disabled={blocked || saving}
                    key={item.id}
                    onClick={() => onMode(item.id)}
                    role="radio"
                    type="button"
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-[7px] text-[13.5px] leading-[20px] text-(--tour-muted)">
              {chosen.says}
            </p>
            <p
              className={cn(
                "mt-[5px] text-[12.5px] leading-[18px]",
                failed ? "text-destructive" : "text-(--tour-faint)",
              )}
              role={failed ? "alert" : undefined}
            >
              {failed
                ? t("Couldn't save your choice. Try again.")
                : t(
                    "Applies to every agent. Change it anytime in Settings › Approvals.",
                  )}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * 4 · Connect your AI account. The list is the choice; the sign-in itself is the same flow as
 * Settings › AI accounts (`AddFlow`), so the two never drift.
 * --------------------------------------------------------------------------------------------- */

export type ModelChoice = "claude" | "chatgpt" | "gemini" | "other";
export type ModelRowState = "idle" | "waiting" | "connected";

export function ModelsScene({
  selected,
  onSelect,
  states,
  connectedAs,
  locked,
}: {
  selected: ModelChoice;
  onSelect: (choice: ModelChoice) => void;
  states: Partial<Record<ModelChoice, ModelRowState>>;
  connectedAs: Partial<Record<ModelChoice, string>>;
  /** While a sign-in is open the other rows step back. */
  locked: boolean;
}) {
  const { t } = useTranslation();
  const reduced = useReducedMotion() === true;
  const rows: { id: ModelChoice; name: string; plan: string; mark: string }[] =
    [
      {
        id: "claude",
        name: "Claude",
        plan: t("Pro or Max · recommended"),
        mark: "claude",
      },
      {
        id: "chatgpt",
        name: "ChatGPT",
        plan: t("Plus or Pro"),
        mark: "openai",
      },
      { id: "gemini", name: "Gemini", plan: "Google AI Pro", mark: "gemini" },
    ];
  return (
    <div className="flex w-full max-w-[440px] flex-col gap-[18px]">
      <div className="flex flex-col gap-[10px]" role="radiogroup">
        {rows.map((row, index) => (
          <motion.div key={row.id} {...tourStagger(index, reduced, 14)}>
            <ModelRow
              locked={locked && selected !== row.id}
              mark={
                <BrandMark
                  className={cn(
                    "size-[20px]",
                    row.mark === "claude" && "text-[#d97757]",
                    row.mark === "gemini" && "dark:bg-transparent dark:p-0",
                  )}
                  id={row.mark}
                  name={row.name}
                />
              }
              name={row.name}
              onSelect={() => onSelect(row.id)}
              selected={selected === row.id}
              state={states[row.id] ?? "idle"}
              sub={
                states[row.id] === "waiting"
                  ? t("Waiting for you to sign in…")
                  : states[row.id] === "connected"
                    ? (connectedAs[row.id] ?? t("Connected"))
                    : row.plan
              }
            />
          </motion.div>
        ))}
        <motion.div {...tourStagger(rows.length, reduced, 14)}>
          <ModelRow
            locked={locked && selected !== "other"}
            mark={
              <span className="relative block h-[40px] w-[80px]">
                <span className="absolute top-[4px] left-[48px] grid size-[32px] place-items-center rounded-[16px] border-[3px] border-(--tour-card) bg-black/5 dark:bg-[#272727]">
                  <BrandMark
                    className="size-[16px]"
                    id="openrouter"
                    name="OpenRouter"
                  />
                </span>
                <span className="absolute top-[4px] left-[24px] grid size-[32px] place-items-center rounded-[16px] border-[3px] border-(--tour-card) bg-black/5 dark:bg-[#272727]">
                  <BrandMark
                    className="size-[16px] dark:bg-transparent dark:p-0"
                    id="mistral"
                    name="Mistral"
                  />
                </span>
                <span className="absolute top-[4px] left-0 grid size-[32px] place-items-center rounded-[16px] border-[3px] border-(--tour-card) bg-black/5 dark:bg-[#272727]">
                  <BrandMark
                    className="size-[16px] dark:bg-transparent dark:p-0"
                    id="deepseek"
                    name="DeepSeek"
                  />
                </span>
              </span>
            }
            name={t("Another provider")}
            onSelect={() => onSelect("other")}
            selected={selected === "other"}
            state={states.other ?? "idle"}
            sub={
              states.other === "connected"
                ? (connectedAs.other ?? t("Connected"))
                : t("DeepSeek, Mistral, OpenRouter and more")
            }
            wide
          />
        </motion.div>
      </div>
      <p className="flex items-center justify-center gap-[7px] text-[13px] text-(--tour-faint)">
        <IconLock size={14} stroke={1.75} />
        {t("The key stays in the Vault, on your computer.")}
      </p>
    </div>
  );
}

function ModelRow({
  name,
  sub,
  mark,
  selected,
  state,
  locked,
  onSelect,
  wide = false,
}: {
  name: string;
  sub: string;
  mark: ReactNode;
  selected: boolean;
  state: ModelRowState;
  locked: boolean;
  onSelect: () => void;
  wide?: boolean;
}) {
  const connected = state === "connected";
  return (
    // biome-ignore lint/a11y/useSemanticElements: a card row that is one radio option.
    <button
      aria-checked={selected}
      className={cn(
        "flex h-[68px] w-full items-center rounded-[16px] border-[1.5px] bg-(--tour-card) pr-[18px] pl-[14px] text-left transition-[opacity,border-color]",
        wide ? "gap-[10px]" : "gap-[14px]",
        connected
          ? "border-[#4fb286]"
          : selected
            ? "border-[#7c93ff]"
            : "border-(--tour-card-line) hover:border-(--tour-faint)",
        locked && "pointer-events-none opacity-45",
      )}
      onClick={onSelect}
      role="radio"
      type="button"
    >
      {wide ? (
        <span className="shrink-0">{mark}</span>
      ) : (
        <span className="grid size-[40px] shrink-0 place-items-center rounded-[11px] bg-black/5 dark:bg-[#272727]">
          {mark}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] leading-normal font-semibold text-(--tour-ink)">
          {name}
        </span>
        <span className="block truncate text-[13px] leading-normal text-(--tour-muted)">
          {sub}
        </span>
      </span>
      {state === "waiting" ? (
        <span className="size-[20px] animate-spin rounded-full border-[1.5px] border-(--tour-faint) border-t-transparent" />
      ) : connected ? (
        <IconCheck className="text-[#4fb286]" size={18} stroke={2} />
      ) : (
        <span
          className={cn(
            "grid size-[20px] shrink-0 place-items-center rounded-full border-[1.5px]",
            selected ? "border-[#7c93ff]" : "border-(--tour-card-line)",
          )}
        >
          {selected ? (
            <span className="size-[10px] rounded-full bg-[#7c93ff]" />
          ) : null}
        </span>
      )}
    </button>
  );
}

/* ------------------------------------------------------------------------------------------------
 * 5 · Tasks done start to finish. Stacked windows; Gilbert's cursor fills the proposal.
 * --------------------------------------------------------------------------------------------- */

export function TasksScene() {
  const { t } = useTranslation();
  const reduced = useReducedMotion() === true;
  const lines = [
    { label: t("Team plan · 12 people"), value: t("$4,380") },
    { label: t("Implementation"), value: t("$1,290") },
    { label: t("Training"), value: t("$690") },
  ];
  const [filled, setFilled] = useState(reduced ? lines.length + 1 : 0);
  useEffect(() => {
    if (reduced || filled > lines.length) return;
    const id = setTimeout(() => setFilled((n) => n + 1), 650);
    return () => clearTimeout(id);
  }, [filled, lines.length, reduced]);
  const done = filled > lines.length;
  // Exact Figma 511:507852 coordinates: cursor starts on line 1 and glides smoothly down to Total (329, 211).
  const cursorTarget =
    filled === 0
      ? { opacity: 0, x: 300, y: 112 }
      : filled === 1
        ? { opacity: 1, x: 324, y: 122 }
        : filled === 2
          ? { opacity: 1, x: 324, y: 151 }
          : filled === 3
            ? { opacity: 1, x: 324, y: 180 }
            : { opacity: 1, x: 329, y: 211 };

  return (
    <div className="flex w-full max-w-[440px] flex-col items-center gap-[22px]">
      {/* Exact 440×290 Figma scene box (511:507880), scaled smoothly on narrow viewports (fits 375/390 px with px-6). */}
      <div className="relative h-[211px] w-[320px] sm:h-[290px] sm:w-[440px]">
        <div className="relative h-[290px] w-[440px] origin-top-left scale-[0.727] rounded-[18px] border border-(--tour-line) bg-(--tour-card) sm:scale-100">
          {/* Window 1: CRM · Clínica Bem-Estar (left 69, top 25, w 300, h 30) */}
          <div className="absolute top-[25px] left-[69px] h-[30px] w-[300px] overflow-clip rounded-[10px] border border-(--tour-card-line) bg-black/[0.03] dark:bg-[#272727]">
            <WindowBar done title={t("CRM · Wellness Clinic")} />
          </div>
          {/* Window 2: E-mail de Ana Ribeiro (left 59, top 45, w 320, h 30) */}
          <div className="absolute top-[45px] left-[59px] h-[30px] w-[320px] overflow-clip rounded-[10px] border border-(--tour-card-line) bg-black/[0.03] dark:bg-[#272727]">
            <WindowBar done title={t("Email from Ana Ribeiro")} />
          </div>
          {/* Window 3: Proposta · Clínica Bem-Estar (left 49, top 65, w 340, h 168) */}
          <div className="absolute top-[65px] left-[49px] h-[168px] w-[340px] overflow-clip rounded-[10px] border border-(--tour-card-line) bg-black/[0.03] dark:bg-[#272727]">
            <WindowBar title={t("Proposal · Wellness Clinic")} />
            <div className="absolute top-[37px] left-[13px] flex w-[312px] flex-col overflow-clip rounded-[8px] border border-(--tour-card-line)">
              {lines.map((line, index) => (
                <div key={line.label}>
                  <div className="flex h-[28px] w-full items-center px-[10px]">
                    <span className="min-w-0 flex-1 truncate text-[12px] text-(--tour-ink)">
                      {line.label}
                    </span>
                    <span className="h-[28px] w-px shrink-0 bg-(--tour-card-line)" />
                    <motion.span
                      animate={{ opacity: filled > index ? 1 : 0 }}
                      className="w-[84px] shrink-0 text-right font-mono text-[12px] font-medium text-(--tour-ink) tabular-nums"
                      initial={false}
                      transition={{ duration: 0.25, ease: TOUR_EASE }}
                    >
                      {line.value}
                    </motion.span>
                  </div>
                  <div className="h-px w-full bg-(--tour-card-line)" />
                </div>
              ))}
              <div
                className={cn(
                  "flex h-[28px] w-full items-center px-[10px] transition-colors duration-300",
                  done ? "bg-[#7c93ff24]" : "",
                )}
              >
                <span className="min-w-0 flex-1 text-[12px] font-semibold text-(--tour-ink)">
                  {t("Total")}
                </span>
                <span className="h-[28px] w-px shrink-0 bg-(--tour-card-line)" />
                <motion.span
                  animate={{ opacity: done ? 1 : 0 }}
                  className="w-[84px] shrink-0 text-right font-mono text-[12px] font-medium text-(--tour-ink) tabular-nums"
                  initial={false}
                  transition={{ duration: 0.28, ease: TOUR_EASE }}
                >
                  {t("$6,360")}
                </motion.span>
              </div>
            </div>
          </div>
          {/* Gilbert's cursor at exact Figma coordinates (511:507926), unclipped */}
          <motion.div
            animate={cursorTarget}
            className="pointer-events-none absolute top-0 left-0 z-10 h-[44px] w-[90px]"
            initial={false}
            transition={{
              duration: reduced ? 0 : 0.55,
              ease: [0.45, 0, 0.15, 1],
            }}
          >
            <svg
              aria-hidden="true"
              className="absolute top-0 left-0 size-[16px]"
              fill="none"
              viewBox="0 0 16 16"
            >
              <path
                d="M2 1.5L13.2 6.8L7.9 8.6L5.8 14L2 1.5Z"
                fill="#e2b33c"
                stroke="#1a1608"
                strokeLinejoin="round"
                strokeWidth="1.1"
              />
            </svg>
            <div className="absolute top-[16px] left-[12px] flex items-center gap-[5px] rounded-[12px] bg-[#e2b33c] py-[3px] pr-[9px] pl-[3px]">
              <AgentHead size={18} who="gilbert" />
              <span className="text-[12px] leading-none font-semibold text-[#1a1608]">
                Gilbert
              </span>
            </div>
          </motion.div>
          {/* 4 apps dock (left 152, top 237) */}
          <div className="absolute top-[237px] left-[152px] flex items-center gap-[6px] rounded-[12px] border border-(--tour-card-line) bg-black/[0.03] p-[5px] dark:bg-[#272727]">
            {["gmail", "google-drive", "whatsapp", "notion"].map((id) => (
              <span
                className="grid size-[26px] place-items-center rounded-[7px] bg-(--tour-card)"
                key={id}
              >
                <BrandMark
                  className="size-[15px] dark:bg-transparent dark:p-0"
                  id={id}
                  name={id}
                />
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="flex flex-col items-center gap-[6px]">
        <p className="text-[15px] leading-normal font-semibold text-(--tour-ink)">
          {t("Build the Wellness Clinic proposal")}
        </p>
        <p className="flex items-center gap-[8px] text-[13.5px] leading-normal text-(--tour-muted)">
          {done ? (
            <IconCheck className="text-[#6cc08f]" size={14} stroke={2.2} />
          ) : (
            <span className="size-[14px] animate-spin rounded-full border-[1.5px] border-(--tour-faint) border-t-transparent" />
          )}
          {done
            ? t("Proposal ready for your approval")
            : t("Adding up the items in the new template")}
        </p>
      </div>
    </div>
  );
}

function WindowBar({ title, done }: { title: string; done?: boolean }) {
  return (
    <div className="flex h-[28px] w-full items-center gap-[5px] px-[10px]">
      <span className="flex gap-[5px]">
        {[0, 1, 2].map((dot) => (
          <span
            className="size-[6px] rounded-full bg-(--tour-dash)"
            key={dot}
          />
        ))}
      </span>
      <span className="min-w-0 flex-1 truncate text-center text-[11.5px] font-semibold text-(--tour-muted)">
        {title}
      </span>
      {done ? (
        <span className="grid size-[14px] shrink-0 place-items-center rounded-[7px] bg-[#6cc08f] text-[#0b0b0c]">
          <IconCheck size={10} stroke={2.8} />
        </span>
      ) : (
        <span className="size-[14px] shrink-0" />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * 6 · Your apps work with the team. Five starters; "+" opens the same Connect window as
 * Connections (`ConnectWithAgentsDialog`).
 * --------------------------------------------------------------------------------------------- */

export type StarterApp = {
  key: string;
  name: string;
  hint: string;
  mark: string;
  who: "amelie" | "gilbert" | "joana" | "frank";
  agent: string;
};

export function starterApps(t: TFunction): StarterApp[] {
  return [
    {
      key: "gmail-mcp",
      name: "Gmail",
      hint: t("Find and summarize email"),
      mark: "gmail",
      who: "gilbert",
      agent: "Gilbert",
    },
    {
      key: "google-calendar",
      name: t("Calendar (app)", { defaultValue: "Calendar" }),
      hint: t("Meetings and free time"),
      mark: "google-calendar",
      who: "amelie",
      agent: "Amélie",
    },
    {
      key: "google-drive",
      name: "Google Drive",
      hint: t("Documents and files"),
      mark: "google-drive",
      who: "amelie",
      agent: "Amélie",
    },
    {
      key: "notion",
      name: "Notion",
      hint: t("Pages, notes and databases"),
      mark: "notion",
      who: "joana",
      agent: "Joana",
    },
    {
      key: "github-mcp",
      name: "GitHub",
      hint: t("Code, issues and pull requests"),
      mark: "github",
      who: "frank",
      agent: "Frank",
    },
  ];
}

export function AppsScene({
  apps,
  connected,
  accountByApp,
  needsReconnect,
  inlineNotice,
  onConnect,
  onSeeAll,
}: {
  apps: StarterApp[];
  connected: ReadonlySet<string>;
  accountByApp?: ReadonlyMap<string, string>;
  needsReconnect?: ReadonlySet<string>;
  inlineNotice?: string | null;
  onConnect: (app: StarterApp) => void;
  onSeeAll: () => void;
}) {
  const { t } = useTranslation();
  const reduced = useReducedMotion() === true;
  return (
    <div className="flex w-full max-w-[440px] flex-col items-center gap-[12px]">
      <p className="text-[13px] font-medium text-(--tour-faint)">
        {connected.size > 0 ? t("Connected") : t("Start with one of these")}
      </p>
      <ul className="flex w-full flex-col gap-[10px]">
        {apps.map((app, index) => {
          const on = connected.has(app.key);
          const reconnect = !on && Boolean(needsReconnect?.has(app.key));
          const account = on ? accountByApp?.get(app.key) : undefined;
          const subtitle = on
            ? account
              ? t("Connected as {{account}}", { account })
              : t("Connected")
            : reconnect
              ? t("Session expired. Reconnect in one click.")
              : app.hint;
          return (
            <motion.li
              animate={{ opacity: 1, y: 0 }}
              initial={reduced ? false : { opacity: 0, y: 24 }}
              key={app.key}
              transition={{
                duration: reduced ? 0 : 0.5,
                delay: reduced ? 0 : 0.06 + index * 0.08,
                ease: TOUR_EASE,
              }}
            >
              <button
                aria-label={
                  on
                    ? t("{{app}} connected", { app: app.name })
                    : reconnect
                      ? t("Reconnect {{app}}", { app: app.name })
                      : t("Connect {{app}}", { app: app.name })
                }
                className={cn(
                  "flex h-[64px] w-full items-center gap-[14px] rounded-[32px] border pr-[18px] pl-[12px] text-left transition-colors",
                  on
                    ? "border-[#4fb286]/70"
                    : reconnect
                      ? "border-[#e0b13a]/70 hover:border-[#e0b13a]"
                      : "border-(--tour-card-line) hover:border-(--tour-faint)",
                )}
                disabled={on}
                onClick={() => onConnect(app)}
                type="button"
              >
                <span className="grid size-[40px] shrink-0 place-items-center rounded-[20px] bg-black/5 dark:bg-[#272727]">
                  <BrandMark
                    className={cn(
                      "size-[19px]",
                      (app.mark === "gmail" ||
                        app.mark === "google-calendar" ||
                        app.mark === "google-drive") &&
                        "dark:bg-transparent dark:p-0",
                    )}
                    id={app.mark}
                    name={app.name}
                  />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] leading-normal font-semibold text-(--tour-ink)">
                    {app.name}
                  </span>
                  <span className="block truncate text-[13px] leading-normal text-(--tour-muted)">
                    {subtitle}
                  </span>
                </span>
                {reconnect ? (
                  <span className="rounded-full bg-[#e0b13a]/20 px-2.5 py-0.5 text-[11px] font-medium text-[#c99520] dark:text-[#e0b13a]">
                    {t("Reconnect")}
                  </span>
                ) : null}
                {on ? (
                  <IconCheck className="text-[#4fb286]" size={18} stroke={2} />
                ) : (
                  <IconPlus
                    className="text-(--tour-muted)"
                    size={18}
                    stroke={1.75}
                  />
                )}
              </button>
            </motion.li>
          );
        })}
      </ul>
      <motion.button
        animate={{ opacity: 1, y: 0 }}
        className="mt-[2px] text-[13.5px] font-medium text-(--tour-muted) underline underline-offset-4 hover:text-(--tour-ink)"
        initial={reduced ? false : { opacity: 0, y: 12 }}
        onClick={onSeeAll}
        transition={{
          duration: reduced ? 0 : 0.4,
          delay: reduced ? 0 : 0.48,
          ease: TOUR_EASE,
        }}
        type="button"
      >
        {t("See all apps")}
      </motion.button>
      <AnimatePresence initial={false}>
        {inlineNotice ? (
          <motion.div
            animate={{ opacity: 1, height: "auto" }}
            className="w-full overflow-hidden"
            exit={{ opacity: 0, height: 0 }}
            initial={{ opacity: 0, height: 0 }}
            transition={{ duration: reduced ? 0.1 : 0.24, ease: TOUR_EASE }}
          >
            <p
              className="mt-1 rounded-[14px] border border-(--tour-card-line) bg-(--tour-card) px-4 py-3 text-center text-[13px] leading-[1.45] text-(--tour-muted)"
              role="status"
            >
              {inlineNotice}
            </p>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * 7 · Alerts only when it matters. Joana's notice drops in over a dim phone; under it, the band of
 * the day: alerts, quiet hours, the morning recap.
 * --------------------------------------------------------------------------------------------- */

export function AlertsScene() {
  const { t } = useTranslation();
  const reduced = useReducedMotion() === true;
  const quietStars: [number, number, number][] = [
    [28, 18, 2],
    [52, 40, 1.5],
    [150, 16, 2],
    [168, 46, 1.5],
    [124, 34, 1.5],
    [40, 58, 1.5],
    [176, 26, 1],
  ];
  return (
    <div className="flex w-full max-w-[440px] flex-col items-center">
      {/* Exact 440px Figma Alerts composition (511:508087), scaled smoothly on narrow viewports (fits 375/390 px with px-6). */}
      <div className="relative h-[313px] w-[320px] sm:h-[430px] sm:w-[440px]">
        <div className="flex w-[440px] origin-top-left scale-[0.727] flex-col items-center gap-[20px] sm:scale-100">
          {/* Phone scene (440×290) */}
          <div className="relative h-[290px] w-[440px] overflow-clip">
            <div className="absolute top-0 left-[75px] h-[330px] w-[290px] overflow-clip rounded-[44px] border border-(--tour-card-line) bg-(--tour-card)">
              <div className="absolute top-[169px] left-[19px] flex h-[58px] w-[250px] items-center gap-[10px] rounded-[16px] bg-black/[0.04] p-[12px] dark:bg-[#272727]">
                <span className="size-[32px] shrink-0 rounded-[9px] bg-black/[0.08] dark:bg-[#363636]" />
                <span className="flex flex-col gap-[7px]">
                  <span className="h-[6px] w-[80px] rounded-[3px] bg-black/[0.08] dark:bg-[#363636]" />
                  <span className="h-[6px] w-[150px] rounded-[3px] bg-black/[0.08] dark:bg-[#363636]" />
                </span>
              </div>
              <div className="absolute top-[237px] left-[19px] flex h-[58px] w-[250px] items-center gap-[10px] rounded-[16px] bg-black/[0.04] p-[12px] dark:bg-[#272727]">
                <span className="size-[32px] shrink-0 rounded-[9px] bg-black/[0.08] dark:bg-[#363636]" />
                <span className="flex flex-col gap-[7px]">
                  <span className="h-[6px] w-[80px] rounded-[3px] bg-black/[0.08] dark:bg-[#363636]" />
                  <span className="h-[6px] w-[150px] rounded-[3px] bg-black/[0.08] dark:bg-[#363636]" />
                </span>
              </div>
            </div>
            {/* Top and bottom panel fades (511:508124–508125) */}
            <div className="pointer-events-none absolute top-0 left-0 h-[150px] w-[440px] bg-gradient-to-b from-(--tour-panel) to-transparent" />
            <div className="pointer-events-none absolute top-[200px] left-0 h-[90px] w-[440px] bg-gradient-to-b from-transparent to-(--tour-panel)" />
            {/* Notification card (511:508126: left 50, top 78, w 340, p 14, rounded 18) */}
            <motion.div
              animate={{ opacity: 1, y: 0 }}
              className="absolute top-[78px] left-[50px] flex w-[340px] items-start gap-[12px] rounded-[18px] border border-(--tour-card-line) bg-(--tour-card) p-[14px] drop-shadow-[0_8px_16px_rgba(0,0,0,0.5)] dark:bg-[#272727]"
              initial={reduced ? false : { opacity: 0, y: -16 }}
              transition={{
                duration: 0.48,
                delay: reduced ? 0 : 0.35,
                ease: TOUR_EASE,
              }}
            >
              <span className="relative grid size-[40px] shrink-0 place-items-center overflow-hidden rounded-[9px] bg-gradient-to-b from-white to-[#dce3ff]">
                <AgentHead
                  className="mt-1 scale-115 rounded-none"
                  size={36}
                  who="turno"
                />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
                <span className="flex items-start justify-between gap-2 leading-normal">
                  <span className="text-[13.5px] font-semibold text-(--tour-ink)">
                    Turno · Joana
                  </span>
                  <span className="text-[12px] text-(--tour-faint)">
                    {t("now")}
                  </span>
                </span>
                <span className="text-[13px] leading-[19px] text-(--tour-muted)">
                  {t("3 support replies are ready. Tap to review and approve.")}
                </span>
              </span>
            </motion.div>
          </div>

          {/* Quiet hours band (511:508135: 440×96 + timestamps) */}
          <motion.div
            animate={{ opacity: 1, y: 0 }}
            className="flex w-[440px] flex-col gap-[8px]"
            initial={reduced ? false : { opacity: 0, y: 14 }}
            transition={{
              duration: 0.45,
              delay: reduced ? 0 : 0.16,
              ease: TOUR_EASE,
            }}
          >
            <div className="relative h-[96px] w-[440px] overflow-clip rounded-[14px] border border-(--tour-card-line)">
              {/* Segment 1: Alerts (w 130) */}
              <div className="absolute top-[-1px] left-[-1px] h-[96px] w-[130px] overflow-clip bg-gradient-to-b from-[#4c566e] to-[#363c4e]">
                <span className="absolute top-[72px] left-[-39px] h-[60px] w-[208px] rounded-[50%] bg-black/18" />
                <span className="absolute top-[22px] left-[50px] size-[30px] rounded-full bg-[#f5cb5c] shadow-[0_0_24px_6px_rgba(245,203,92,0.42)]" />
                <span className="absolute top-[74px] inset-x-0 text-center text-[11.5px] leading-none font-semibold text-white/90">
                  {t("Alerts")}
                </span>
              </div>
              {/* Segment 2: Quiet (left 129, w 190) */}
              <div className="absolute top-[-1px] left-[129px] h-[96px] w-[190px] overflow-clip bg-gradient-to-b from-[#171b38] to-[#252c5c]">
                <span className="absolute top-[72px] left-[-57px] h-[60px] w-[304px] rounded-[50%] bg-black/22" />
                {quietStars.map(([left, top, size]) => (
                  <span
                    className="absolute rounded-full bg-white/80"
                    key={`${left}-${top}`}
                    style={{ left, top, width: size, height: size }}
                  />
                ))}
                {/* Crescent moon (28px at left 81, top 20) */}
                <svg
                  aria-hidden="true"
                  className="absolute top-[20px] left-[81px] size-[28px]"
                  fill="none"
                  viewBox="0 0 28 28"
                >
                  <path
                    d="M19.8 18.6A11.5 11.5 0 0 1 9.4 8.2a11.5 11.5 0 0 1 1.7-6A12 12 0 1 0 25.8 16.9a11.5 11.5 0 0 1-6 1.7Z"
                    fill="#f6efd8"
                  />
                </svg>
                <span className="absolute top-[74px] inset-x-0 text-center text-[11.5px] leading-none font-semibold text-white/90">
                  {t("Quiet")}
                </span>
              </div>
              {/* Segment 3: Morning recap (left 319, w 120) */}
              <div className="absolute top-[-1px] left-[319px] h-[96px] w-[120px] overflow-clip bg-gradient-to-b from-[#7a6584] to-[#c88b6e]">
                <span className="absolute top-[72px] left-[-36px] h-[60px] w-[192px] rounded-[50%] bg-black/15" />
                <img
                  alt=""
                  className="pointer-events-none absolute top-[12px] left-[36px] size-[48px] object-contain"
                  draggable={false}
                  src="/onboarding/turno.webp"
                />
                <span className="absolute top-[74px] inset-x-0 text-center text-[11.5px] leading-none font-semibold text-white/90">
                  {t("Morning recap")}
                </span>
              </div>
              {/* Dividers + white handles at exact Figma x positions (128.25 & 318.25) */}
              <span className="absolute top-[-1px] left-[128.25px] h-[96px] w-[1.5px] bg-white" />
              <span className="absolute top-[30px] left-[123px] flex h-[34px] w-[12px] items-center justify-center gap-[2px] rounded-[6px] bg-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]">
                <span className="h-[12px] w-[1.5px] rounded-[1px] bg-[#9a9a9a]" />
                <span className="h-[12px] w-[1.5px] rounded-[1px] bg-[#9a9a9a]" />
              </span>
              <span className="absolute top-[-1px] left-[318.25px] h-[96px] w-[1.5px] bg-white" />
              <span className="absolute top-[30px] left-[313px] flex h-[34px] w-[12px] items-center justify-center gap-[2px] rounded-[6px] bg-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]">
                <span className="h-[12px] w-[1.5px] rounded-[1px] bg-[#9a9a9a]" />
                <span className="h-[12px] w-[1.5px] rounded-[1px] bg-[#9a9a9a]" />
              </span>
            </div>
            <div className="relative h-[16px] w-[440px] font-mono text-[12px] leading-none">
              <span className="absolute top-0 left-[42px] text-(--tour-faint)">
                18:00
              </span>
              <span className="absolute top-0 left-[112px] font-medium text-(--tour-ink)">
                22:00
              </span>
              <span className="absolute top-0 left-[207px] text-(--tour-faint)">
                03:00
              </span>
              <span className="absolute top-0 left-[302px] font-medium text-(--tour-ink)">
                07:00
              </span>
              <span className="absolute top-0 left-[372px] text-(--tour-faint)">
                12:00
              </span>
            </div>
          </motion.div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * All set. The family from the approved art.
 * --------------------------------------------------------------------------------------------- */

export function FamilyScene() {
  const { t } = useTranslation();
  return (
    <div className="flex w-full max-w-[560px] flex-col items-center">
      <img
        alt=""
        className="w-full max-w-[520px]"
        draggable={false}
        height={460}
        src="/onboarding/familia.webp"
        width={1240}
      />
      <p className="mt-3 text-xs text-(--tour-faint)">
        {t("{{bot}} and {{app}}", {
          bot: "Amélie, Joana, Turno, Frank",
          app: "François",
        })}
      </p>
    </div>
  );
}
