import { IconCalendar, IconClock, IconRepeat } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { AgentFace } from "@/components/agents/agent-face";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import i18n from "@/i18n";
import type { AgentProfile } from "@/lib/agents/queries";
import { nextWeeklyDate } from "@/lib/calendar/three-day";
import type { ChannelSummary } from "@/lib/channels/queries";
import {
  MAIN_CONVERSATION,
  MONTH_DAYS,
  NEW_CONVERSATION,
  REPEAT_LABEL,
  REPEATS,
  type Repeat,
  scheduleSentence,
  todayAsDate,
  WEEKDAY_LABEL,
} from "@/lib/routines/form";
import { RoutinePublishChoice } from "./routine-publish";
import type { RoutineFormApi } from "./use-routine-form";

/** The conversations a routine may post in: live ones the Bot is in. */
export function conversationsWith(
  channels: ChannelSummary[] | undefined,
  agentId: string,
): ChannelSummary[] {
  return (channels ?? []).filter(
    (channel) =>
      channel.active && !channel.task && channel.agentIds.includes(agentId),
  );
}

const MONTH_DAY_LABEL = Object.fromEntries(
  MONTH_DAYS.map((day) => [day, day]),
) as Record<string, string>;

/** 30-minute time slots for the single Figma clock selector ("00:00" .. "23:30"). */
const TIME_SLOTS: string[] = Array.from({ length: 48 }, (_, index) => {
  const hour = String(Math.floor(index / 2)).padStart(2, "0");
  const minute = index % 2 === 0 ? "00" : "30";
  return `${hour}:${minute}`;
});

function capitalize(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

function shortDateLabel(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(date);
}

/**
 * The fields of a routine, shared by the screen that creates one and the column that now does.
 *
 * The order is the approved drawing's: what to do, which agent, when, where it publishes, what to
 * call it. The schedule picker is the existing one (the same values `cronFrom` and the server
 * agree on), drawn as chips for the repeat; the sentence under it reads the pick back.
 */
export function RoutineFormFields({
  form,
  agents,
  channels,
  presetChannelId,
}: {
  form: RoutineFormApi;
  agents: AgentProfile[];
  channels: ChannelSummary[];
  /** A conversation the form arrived from; offered as its own publishing choice. */
  presetChannelId?: string;
  timeZone?: string;
}) {
  const { t } = useTranslation();
  const botItems = Object.fromEntries(
    agents.map((agent) => [agent.id, agent.name]),
  ) as Record<string, string>;
  const agentsById = new Map(agents.map((agent) => [agent.id, agent]));
  const presetChannel = presetChannelId
    ? channels.find((channel) => channel.id === presetChannelId)
    : undefined;

  const setRepeat = (repeat: Repeat) => {
    form.setFieldValue("repeat", repeat);
  };

  return (
    <FieldGroup className="gap-5">
      <form.Field name="instruction">
        {(field) => {
          const isInvalid =
            field.state.meta.isTouched && !field.state.meta.isValid;
          return (
            <Field className="gap-1.5" data-invalid={isInvalid}>
              <FieldLabel
                className="font-medium text-[12px] text-(--text-strong) leading-[15px]"
                htmlFor={field.name}
              >
                {t("What to do")}
              </FieldLabel>
              <Textarea
                aria-invalid={isInvalid}
                className="h-[96px] min-h-[96px] resize-none rounded-[8px] border-(--border-default) bg-(--bg-canvas) p-[10px] text-[14px] leading-[20px] md:text-[14px]"
                id={field.name}
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                placeholder={t(
                  "e.g. See the new CRM contacts and send me the 5 hottest.",
                )}
                rows={3}
                value={field.state.value}
              />
              {isInvalid ? (
                <FieldError errors={field.state.meta.errors} />
              ) : (
                <FieldDescription className="text-[12px] text-(--text-muted) leading-[15px]">
                  {t(
                    "Write it as you would ask a colleague. The agent follows these instructions every time.",
                  )}
                </FieldDescription>
              )}
            </Field>
          );
        }}
      </form.Field>

      <form.Field name="agentId">
        {(field) => {
          const isInvalid =
            field.state.meta.isTouched && !field.state.meta.isValid;
          const selectedAgent = agentsById.get(field.state.value);
          return (
            <Field className="gap-1.5" data-invalid={isInvalid}>
              <FieldLabel
                className="font-medium text-[12px] text-(--text-strong) leading-[15px]"
                htmlFor={field.name}
              >
                {t("Agent")}
              </FieldLabel>
              <Select
                items={botItems}
                onValueChange={(value) => {
                  const next = String(value ?? "");
                  field.handleChange(next);
                  /*
                   * Another Bot is in other conversations. A new routine posts in the main
                   * conversation by default; a conversation the form arrived from only stays
                   * chosen when the new Bot is in it.
                   */
                  const current = form.getFieldValue("channelId");
                  if (
                    current !== MAIN_CONVERSATION &&
                    current !== NEW_CONVERSATION &&
                    !conversationsWith(channels, next).some(
                      (channel) => channel.id === current,
                    )
                  ) {
                    form.setFieldValue("channelId", MAIN_CONVERSATION);
                  }
                }}
                value={field.state.value || null}
              >
                <SelectTrigger
                  aria-invalid={isInvalid}
                  className="h-[36px] w-full rounded-[8px] border-(--border-default) bg-(--bg-canvas) px-[10px]"
                  id={field.name}
                >
                  {selectedAgent ? (
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="inline-flex size-5 shrink-0 [&_svg]:size-5!">
                        <AgentFace
                          imageUrl={selectedAgent.avatarImageUrl}
                          name={selectedAgent.name}
                          seed={selectedAgent.avatarSeed}
                          size={20}
                        />
                      </span>
                      <span className="shrink-0 font-medium text-[14px] text-(--text-strong)">
                        {selectedAgent.name}
                      </span>
                      {selectedAgent.title ? (
                        <span className="min-w-0 truncate text-[13px] text-(--text-muted)">
                          {selectedAgent.title}
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    <SelectValue placeholder={t("Choose an agent")} />
                  )}
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {agents.map((agent) => (
                      <SelectItem key={agent.id} value={agent.id}>
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="inline-flex size-5 shrink-0 [&_svg]:size-5!">
                            <AgentFace
                              imageUrl={agent.avatarImageUrl}
                              name={agent.name}
                              seed={agent.avatarSeed}
                              size={20}
                            />
                          </span>
                          <span className="font-medium text-[14px]">
                            {agent.name}
                          </span>
                          {agent.title ? (
                            <span className="truncate text-[13px] text-(--text-muted)">
                              {agent.title}
                            </span>
                          ) : null}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              {isInvalid ? (
                <FieldError errors={field.state.meta.errors} />
              ) : null}
            </Field>
          );
        }}
      </form.Field>

      {/* One group, as the drawing has it: the repeat, its day, the hour and the sentence, 10 apart. */}
      <div className="flex flex-col gap-2.5">
        <form.Field name="repeat">
          {(repeatField) => (
            <Field className="gap-2.5">
              <FieldLabel className="font-medium text-[12px] text-(--text-strong) leading-[15px]">
                {t("When")}
              </FieldLabel>
              <fieldset
                aria-label={t("How often")}
                className="flex flex-wrap gap-1.5"
              >
                {REPEATS.map((repeat) => {
                  const selected = repeatField.state.value === repeat;
                  return (
                    <button
                      aria-pressed={selected}
                      className={
                        selected
                          ? "flex h-[30px] items-center rounded-[8px] border border-(--border-focus) bg-(--bg-selected) px-2.5 font-medium text-[13px] text-(--text-brand) outline-none transition-colors focus-visible:ring-2 focus-visible:ring-(--border-focus)"
                          : "flex h-[30px] items-center rounded-[8px] border border-(--border-default) bg-(--bg-canvas) px-2.5 font-medium text-[13px] text-(--text-default) outline-none transition-colors hover:bg-(--bg-hover) focus-visible:ring-2 focus-visible:ring-(--border-focus)"
                      }
                      key={repeat}
                      onClick={() => setRepeat(repeat)}
                      type="button"
                    >
                      {t(REPEAT_LABEL[repeat])}
                    </button>
                  );
                })}
              </fieldset>
            </Field>
          )}
        </form.Field>

        <form.Subscribe selector={(state) => state.values}>
          {(values) => {
            const repeat = values.repeat;
            const first =
              repeat === "weekly"
                ? nextWeeklyDate(Number(values.weekday), values.time)
                : null;
            return (
              <div className="flex flex-col gap-2.5">
                {repeat === "weekly" || repeat === "weeks" ? (
                  <form.Field name="weekday">
                    {(field) => {
                      const weekdayItems = Object.fromEntries(
                        WEEKDAY_LABEL.map((label, index) => [
                          String(index),
                          capitalize(t(label)),
                        ]),
                      );
                      return (
                        <Field className="w-full gap-1.5">
                          <FieldLabel
                            className="font-medium text-[12px] text-(--text-strong) leading-[15px]"
                            htmlFor="weekday"
                          >
                            {t("Day of the week")}
                          </FieldLabel>
                          <Select
                            items={weekdayItems}
                            onValueChange={(value) =>
                              field.handleChange(String(value))
                            }
                            value={field.state.value}
                          >
                            <SelectTrigger
                              className="h-[36px] w-full rounded-[8px] border-(--border-default) bg-(--bg-canvas) px-[10px] font-medium text-[14px] text-(--text-strong)"
                              id="weekday"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectGroup>
                                {WEEKDAY_LABEL.map((label, index) => (
                                  <SelectItem key={label} value={String(index)}>
                                    {capitalize(t(label))}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        </Field>
                      );
                    }}
                  </form.Field>
                ) : null}

                {repeat === "monthly" ? (
                  <form.Field name="monthDay">
                    {(field) => (
                      <Field className="w-full gap-1.5">
                        <FieldLabel
                          className="font-medium text-[12px] text-(--text-strong) leading-[15px]"
                          htmlFor="monthDay"
                        >
                          {t("Day of the month")}
                        </FieldLabel>
                        <Select
                          items={MONTH_DAY_LABEL}
                          onValueChange={(value) =>
                            field.handleChange(String(value))
                          }
                          value={field.state.value}
                        >
                          <SelectTrigger
                            className="h-[36px] w-full rounded-[8px] border-(--border-default) bg-(--bg-canvas) px-[10px] font-medium text-[14px] text-(--text-strong)"
                            id="monthDay"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              {MONTH_DAYS.map((day) => (
                                <SelectItem key={day} value={day}>
                                  {day}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </Field>
                    )}
                  </form.Field>
                ) : null}

                {repeat === "hourly" ? null : (
                  <div className="flex items-start gap-3">
                    <form.Field name="time">
                      {(field) => {
                        const current = field.state.value || "09:00";
                        const options = TIME_SLOTS.includes(current)
                          ? TIME_SLOTS
                          : [...TIME_SLOTS, current].sort();
                        const timeItems = Object.fromEntries(
                          options.map((slot) => [slot, slot]),
                        );
                        return (
                          <Field className="w-[120px] shrink-0 gap-1.5">
                            <FieldLabel
                              className="font-normal text-[12px] text-(--text-muted) leading-[15px]"
                              htmlFor="time"
                            >
                              {t("At")}
                            </FieldLabel>
                            <Select
                              items={timeItems}
                              onValueChange={(value) =>
                                field.handleChange(String(value))
                              }
                              value={current}
                            >
                              <SelectTrigger
                                aria-label={t("At")}
                                className="h-[36px] w-full rounded-[8px] border-(--border-default) bg-(--bg-canvas) px-[10px] text-[14px] text-(--text-strong) [&>svg]:hidden"
                                id="time"
                              >
                                <span className="flex items-center gap-2">
                                  <IconClock className="size-4 shrink-0 text-(--text-muted)" />
                                  <span className="tabular-nums">
                                    {current}
                                  </span>
                                </span>
                              </SelectTrigger>
                              <SelectContent>
                                <SelectGroup>
                                  {options.map((slot) => (
                                    <SelectItem key={slot} value={slot}>
                                      {slot}
                                    </SelectItem>
                                  ))}
                                </SelectGroup>
                              </SelectContent>
                            </Select>
                          </Field>
                        );
                      }}
                    </form.Field>

                    {repeat === "weekly" && first ? (
                      <Field className="min-w-0 flex-1 gap-1.5">
                        <FieldLabel className="font-normal text-[12px] text-(--text-muted) leading-[15px]">
                          {t("Starts on")}
                        </FieldLabel>
                        <div className="flex h-[36px] w-full items-center gap-2 rounded-[8px] border border-(--border-default) bg-(--bg-canvas) px-[10px] text-[14px] text-(--text-strong)">
                          <IconCalendar className="size-4 shrink-0 text-(--text-muted)" />
                          <span className="min-w-0 truncate">
                            {shortDateLabel(first, i18n.language)}
                          </span>
                        </div>
                      </Field>
                    ) : null}

                    {repeat === "weeks" ? (
                      <form.Field name="everyNWeeks">
                        {(field) => (
                          <Field className="w-20 shrink-0 gap-1.5">
                            <FieldLabel
                              className="font-normal text-[12px] text-(--text-muted) leading-[15px]"
                              htmlFor="everyNWeeks"
                            >
                              {t("Every")}
                            </FieldLabel>
                            <Input
                              aria-invalid={field.state.meta.errors.length > 0}
                              aria-label={t("Weeks between runs")}
                              className="h-[36px] rounded-[8px] px-[10px] text-[14px] md:text-[14px]"
                              id="everyNWeeks"
                              inputMode="numeric"
                              max={52}
                              min={1}
                              onBlur={field.handleBlur}
                              onChange={(event) =>
                                field.handleChange(event.target.value)
                              }
                              type="number"
                              value={field.state.value}
                            />
                            <FieldError errors={field.state.meta.errors} />
                          </Field>
                        )}
                      </form.Field>
                    ) : null}

                    {repeat === "weeks" ? (
                      <form.Field name="startDate">
                        {(field) => (
                          <Field className="min-w-0 flex-1 gap-1.5">
                            <FieldLabel
                              className="font-normal text-[12px] text-(--text-muted) leading-[15px]"
                              htmlFor="startDate"
                            >
                              {t("Starts on")}
                            </FieldLabel>
                            <Input
                              aria-invalid={field.state.meta.errors.length > 0}
                              className="h-[36px] rounded-[8px] px-[10px] text-[14px] md:text-[14px]"
                              id="startDate"
                              min={todayAsDate()}
                              onBlur={field.handleBlur}
                              onChange={(event) =>
                                field.handleChange(event.target.value)
                              }
                              type="date"
                              value={field.state.value}
                            />
                            <FieldError errors={field.state.meta.errors} />
                          </Field>
                        )}
                      </form.Field>
                    ) : null}
                  </div>
                )}

                <div className="flex items-start gap-2 rounded-[8px] bg-(--bg-sunken) px-3 py-2.5">
                  <IconRepeat
                    aria-hidden="true"
                    className="mt-px size-3.5 shrink-0 text-(--text-muted)"
                    stroke={1.75}
                  />
                  <p className="min-w-0 flex-1 text-[13px] text-(--text-default) leading-4">
                    {scheduleSentence(values)}
                    {first
                      ? `. ${t("First time: {{when}}", {
                          when: shortDateLabel(first, i18n.language),
                        })}`
                      : ""}
                  </p>
                </div>
              </div>
            );
          }}
        </form.Subscribe>
      </div>

      <form.Subscribe selector={(state) => state.values.agentId}>
        {(chosenAgentId) => (
          <form.Field name="channelId">
            {(field) => (
              <RoutinePublishChoice
                agentName={
                  agentsById.get(chosenAgentId)?.name ?? t("the agent")
                }
                channelId={field.state.value}
                onValueChange={field.handleChange}
                presetChannel={
                  presetChannel
                    ? {
                        id: presetChannel.id,
                        title: presetChannel.summary ?? presetChannel.name,
                      }
                    : null
                }
              />
            )}
          </form.Field>
        )}
      </form.Subscribe>

      <form.Field name="title">
        {(field) => {
          const isInvalid =
            field.state.meta.isTouched && !field.state.meta.isValid;
          return (
            <Field className="gap-1.5" data-invalid={isInvalid}>
              <FieldLabel
                className="font-medium text-[12px] text-(--text-strong) leading-[15px]"
                htmlFor={field.name}
              >
                {t("Name")}
              </FieldLabel>
              <Input
                aria-invalid={isInvalid}
                className="h-[36px] rounded-[8px] px-[10px] text-[14px] md:text-[14px]"
                id={field.name}
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                placeholder={t("Morning leads")}
                value={field.state.value}
              />
              {isInvalid ? (
                <FieldError errors={field.state.meta.errors} />
              ) : (
                <FieldDescription className="text-[12px] text-(--text-muted) leading-[15px]">
                  {t("Optional. The Routines page shows it by this name.")}
                </FieldDescription>
              )}
            </Field>
          );
        }}
      </form.Field>
    </FieldGroup>
  );
}
