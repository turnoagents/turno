import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { RoutineListRow } from "@/components/routines/routine-list-row";
import i18n from "@/i18n";
import type { RoutineRecord } from "@/lib/routines/queries";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

function makeOneShot(overrides: Partial<RoutineRecord> = {}): RoutineRecord {
  return {
    id: "routine_once_1",
    agentId: "agent_1",
    schedule: "Once",
    cron: "0 9 15 12 *",
    cadence: null,
    timezone: "America/Sao_Paulo",
    instruction: "Check if the client replied.",
    title: "Client follow-up",
    channel: {
      id: "ch_1",
      name: "General",
      title: "General",
      gone: false,
    },
    dedicatedChannel: false,
    firesOnce: true,
    enabled: true,
    nextRunAt: "2026-12-15T12:00:00.000Z",
    lastRun: null,
    recentRuns: [],
    ...overrides,
  };
}

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});

describe("One-shot follow-up UI (134)", () => {
  test("renders Once with formatted date in English and Uma vez in pt-BR while scheduled", async () => {
    const routine = makeOneShot();
    await i18n.changeLanguage("en");
    const en = render(
      <I18nextProvider i18n={i18n}>
        <ul>
          <RoutineListRow
            bot={undefined}
            compact={false}
            enabledPending={false}
            menu={null}
            onEnabledChange={mock(() => {})}
            onOpen={mock(() => {})}
            onRunNow={mock(() => {})}
            open={false}
            routine={routine}
            runPending={false}
            showConversation={false}
          />
        </ul>
      </I18nextProvider>,
    );
    expect(en.container.textContent).toContain("Once · Tue, Dec 15, 9:00 AM");
    expect(en.queryByRole("switch")).not.toBeNull();
    cleanup();

    await i18n.changeLanguage("pt-BR");
    const pt = render(
      <I18nextProvider i18n={i18n}>
        <ul>
          <RoutineListRow
            bot={undefined}
            compact={false}
            enabledPending={false}
            menu={null}
            onEnabledChange={mock(() => {})}
            onOpen={mock(() => {})}
            onRunNow={mock(() => {})}
            open={false}
            routine={routine}
            runPending={false}
            showConversation={false}
          />
        </ul>
      </I18nextProvider>,
    );
    expect(pt.container.textContent).toContain("Uma vez · ter, 15 dez, 09:00");
    expect(pt.queryByRole("switch")).not.toBeNull();
  });

  test("renders Done / Feito without enable/disable toggle after firing", async () => {
    const doneRoutine = makeOneShot({
      enabled: false,
      nextRunAt: null,
      lastRun: {
        status: "succeeded",
        at: "2026-12-15T12:00:05.000Z",
        summary: "Followed up.",
      },
    });

    await i18n.changeLanguage("en");
    const en = render(
      <I18nextProvider i18n={i18n}>
        <ul>
          <RoutineListRow
            bot={undefined}
            compact={false}
            enabledPending={false}
            menu={null}
            onEnabledChange={mock(() => {})}
            onOpen={mock(() => {})}
            onRunNow={mock(() => {})}
            open={false}
            routine={doneRoutine}
            runPending={false}
            showConversation={false}
          />
        </ul>
      </I18nextProvider>,
    );
    expect(en.getByTestId("routine-status").textContent).toBe("Done");
    expect(en.queryByRole("switch")).toBeNull();
    cleanup();

    await i18n.changeLanguage("pt-BR");
    const pt = render(
      <I18nextProvider i18n={i18n}>
        <ul>
          <RoutineListRow
            bot={undefined}
            compact={false}
            enabledPending={false}
            menu={null}
            onEnabledChange={mock(() => {})}
            onOpen={mock(() => {})}
            onRunNow={mock(() => {})}
            open={false}
            routine={doneRoutine}
            runPending={false}
            showConversation={false}
          />
        </ul>
      </I18nextProvider>,
    );
    expect(pt.getByTestId("routine-status").textContent).toBe("Feito");
    expect(pt.queryByRole("switch")).toBeNull();
  });
});
