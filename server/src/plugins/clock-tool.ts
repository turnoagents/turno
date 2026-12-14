import {
  CURRENT_TIME_TOOL,
  CURRENT_TIME_TOOL_DESCRIPTION,
  clockReading,
} from "@openbot/shared/clock";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";

/**
 * The clock every Bot holds: the exact date and time now, on the person's clock.
 *
 * A READ, AND NOTHING ELSE. It takes no arguments and changes nothing; the only thing it reads is
 * the clock and the run's own time zone, which the browser sent and the server checked
 * (`runTimeZone`). It is offered to every Bot, connected ones included, because the server answers
 * it here and the tools list is what a connected Bot is sent.
 *
 * WHY A TOOL AND NOT A PROMPT LINE. The prompt is cached and only changes once an hour; a routine or
 * a long run can go hours past it. An answer that depends on the time now — what is due, late or
 * new, how long until a deadline — comes from this call, whose answer sits in the conversation and
 * costs the cache nothing. See `shared/clock.ts` for the reading and the words the model is given.
 */
export function clockTools(
  options: {
    /** The run's time zone, already checked; absent means UTC, said to be. */
    timeZone?: () => string | undefined;
  } = {},
): GrantedTool[] {
  const parameters = z.object({}).strict();
  return [
    {
      name: CURRENT_TIME_TOOL,
      ref: `clock/${CURRENT_TIME_TOOL}`,
      description: CURRENT_TIME_TOOL_DESCRIPTION,
      parameters,
      async execute() {
        return clockReading(new Date(), options.timeZone?.());
      },
    },
  ];
}
