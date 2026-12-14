import { afterAll, afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { LinkPill, pillStateOf } from "@/components/remote/link-pill";
import {
  countdown,
  PhoneConnectionScreen,
} from "@/components/remote/phone-connection";
import i18n from "@/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * The phone, before the conversation: the pill's six states and the five screens around approval.
 * The words are the contract's; the states are the link's own.
 */

GlobalRegistrator.register({ url: "http://localhost/" });
await i18n.changeLanguage("pt-BR");
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  await i18n.changeLanguage("en");
  await GlobalRegistrator.unregister();
});

test("the pill says each state in one word, and the link's states map onto them", () => {
  expect(pillStateOf("direct")).toBe("direct");
  expect(pillStateOf("relay")).toBe("relay");
  expect(pillStateOf("connecting")).toBe("connecting");
  expect(pillStateOf("pending")).toBe("connecting");
  expect(pillStateOf("paused")).toBe("asleep");
  expect(pillStateOf("refused")).toBe("disconnected");
  expect(pillStateOf("identity-changed")).toBe("disconnected");
  expect(pillStateOf("error", "update_required")).toBe("incompatible");

  const view = render(<LinkPill state="relay" />);
  expect(view.getByRole("status").textContent).toContain("Pela ponte");
});

test("a missing second step is its own pill, not a disconnected device", () => {
  // Saying "device disconnected" here would send the person to the wrong place: what fixes it is
  // turning 2-step verification on, and the pill must name that.
  expect(pillStateOf("two-factor")).toBe("two-factor");
  const view = render(<LinkPill state="two-factor" />);
  expect(view.getByRole("status").textContent).toContain(
    "Ative a verificação em 2 etapas",
  );
});

test("a settled pill leaves only the dot after a while", async () => {
  const view = render(<LinkPill state="direct" settledForMs={10} />);
  expect(view.getByRole("status").textContent).toContain("Direto");
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(view.getByRole("status").textContent).toBe("");
});

test("waiting says where to approve, and when the request ends", () => {
  const view = render(
    <PhoneConnectionScreen
      screen={{
        kind: "waiting",
        deviceName: "iPhone de Ana",
        expiresAt: Date.now() + 9 * 60_000,
      }}
    />,
  );
  expect(view.getByText("Esperando aprovação no seu computador")).toBeTruthy();
  expect(view.getByText("iPhone de Ana")).toBeTruthy();
  expect(view.getByText(/O pedido expira em/)).toBeTruthy();
  expect(view.getByText("Cancelar")).toBeTruthy();
});

test("a changed computer says what changed and offers to forget the old key", () => {
  const view = render(
    <PhoneConnectionScreen screen={{ kind: "identity-changed" }} />,
  );
  expect(view.getByText("Este computador mudou de identidade")).toBeTruthy();
  expect(
    view.getByText("Esquecer este computador e conectar de novo"),
  ).toBeTruthy();
});

test("an empty account is drawn as empty, not as a spinner", () => {
  const view = render(
    <PhoneConnectionScreen screen={{ kind: "choose", computers: [] }} />,
  );
  expect(
    view.getByText(
      "Nenhum computador nesta conta ainda. Instale o Turno nele primeiro.",
    ),
  ).toBeTruthy();
});

test("a channel that failed for another reason says so and offers a retry", () => {
  const view = render(
    <PhoneConnectionScreen
      screen={{ kind: "error", reason: "O computador não está conectado." }}
    />,
  );
  expect(view.getByText("O computador não respondeu")).toBeTruthy();
  expect(view.getByText("O computador não está conectado.")).toBeTruthy();
  expect(view.getByText("Tentar novamente")).toBeTruthy();
});

test("a connected phone says it is opening, not that it is still waiting", () => {
  const view = render(<PhoneConnectionScreen screen={{ kind: "connected" }} />);
  expect(view.getByText("Abrindo o Turno")).toBeTruthy();
  expect(
    view.getByText("O computador deixou este celular entrar."),
  ).toBeTruthy();
});

test("the countdown is m:ss and never negative", () => {
  expect(countdown(9 * 60_000 + 42_000)).toBe(10);
  expect(countdown(-500)).toBe(0);
});
