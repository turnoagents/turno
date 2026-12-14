import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import {
  RecordingBar,
  type Recording,
  RecordingRow,
} from "@/components/browser/recording";
import i18n from "@/i18n";

/**
 * The four strings the browser's recording controls speak (#189), in the interface's language: the
 * row's button and the bar's button say "Gravar", and a pass says "Iniciando…" / "Parando…". They
 * were the last fixed strings of the three components, and this holds them to the catalogue.
 *
 * The test stands in for the captures the review accepted in its place: the preview has no tasks or
 * suggestions, and Record is hidden there in Postgres (#166), so no screen would show these.
 */
function recording(over: Partial<Recording> = {}): Recording {
  return {
    phase: "idle",
    recordingTitle: "",
    title: "",
    seconds: 0,
    actions: 0,
    starting: false,
    stopping: false,
    canRecord: true,
    waiting: null,
    setTitle: () => undefined,
    record: async () => undefined,
    stop: async () => undefined,
    ...over,
  } as unknown as Recording;
}

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("pt-BR");
});

afterAll(async () => {
  cleanup();
  await i18n.changeLanguage("en");
  GlobalRegistrator.unregister();
});

test("a recording row says Gravar, Iniciando… and Parando… in Portuguese", () => {
  const idle = render(<RecordingRow recording={recording()} />);
  expect(idle.getByRole("button", { name: "Gravar" })).toBeTruthy();
  cleanup();

  const starting = render(
    <RecordingRow
      recording={recording({
        phase: "starting",
        starting: true,
        recordingTitle: "Enviar o recibo",
      })}
    />,
  );
  expect(starting.getByText("Iniciando…")).toBeTruthy();
  cleanup();

  const stopping = render(
    <RecordingRow
      recording={recording({
        phase: "stopping",
        stopping: true,
        recordingTitle: "Enviar o recibo",
      })}
    />,
  );
  expect(stopping.getByText("Parando…")).toBeTruthy();
});

test("the bar's button says Gravar in Portuguese", () => {
  const view = render(<RecordingBar recording={recording()} />);

  expect(view.getByRole("button", { name: "Gravar" })).toBeTruthy();
});
