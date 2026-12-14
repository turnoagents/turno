import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import {
  type RejectedFile,
  RejectedFiles,
} from "@/components/channels/composer/rejected-files";
import { RecipientField } from "@/components/channels/recipient-field";
import { TranscriptRail } from "@/components/channels/transcript-rail";
import { VoiceChatCard } from "@/components/channels/voice-chat-card";
import i18n from "@/i18n";
import type { VoiceChatEntry } from "@/lib/voice/archive";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});
afterAll(() => GlobalRegistrator.unregister());

const both = async (check: (lang: "en" | "pt") => void | Promise<void>) => {
  await i18n.changeLanguage("en");
  await check("en");
  cleanup();
  await i18n.changeLanguage("pt-BR");
  await check("pt");
};

test("transiently failed attachments expose an inline retry button while permanent refusals do not (#84)", async () => {
  await both((lang) => {
    const file = new File(["hello"], "report.txt", { type: "text/plain" });
    const transient: RejectedFile = {
      id: "r1",
      name: "report.txt",
      reason: "Network timeout",
      file,
    };
    const permanent: RejectedFile = {
      id: "r2",
      name: "archive.zip",
      reason: "Unsupported file type",
    };
    const onRetry = mock((_entry: RejectedFile) => {});
    const onDismiss = mock(() => {});

    const view = render(
      <RejectedFiles
        onDismiss={onDismiss}
        onRetry={onRetry}
        rejected={[transient, permanent]}
      />,
    );

    const retryButtons = view.container.querySelectorAll(
      '[data-slot="rejected-file-retry"]',
    );
    expect(retryButtons).toHaveLength(1);
    expect(retryButtons[0]?.textContent).toBe(
      lang === "pt" ? "Tentar novamente" : "Try again",
    );

    fireEvent.click(retryButtons[0] as HTMLElement);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry.mock.calls[0]?.[0]).toEqual(transient);

    const dismissLabel =
      lang === "pt" ? "Dispensar estes 2 avisos" : "Dismiss these 2 refusals";
    expect(view.getByLabelText(dismissLabel)).toBeTruthy();
  });
});

test("single rejected file dismiss button uses singular translated aria-label (#84)", async () => {
  await both((lang) => {
    const view = render(
      <RejectedFiles
        onDismiss={() => {}}
        rejected={[{ id: "r1", name: "a.bin", reason: "Bad type" }]}
      />,
    );
    const label =
      lang === "pt" ? "Dispensar este aviso" : "Dismiss this refusal";
    expect(view.getByLabelText(label)).toBeTruthy();
  });
});

function makeVoiceCall(overrides: Partial<VoiceChatEntry>): VoiceChatEntry {
  return {
    id: "vc-1",
    channelId: "ch-1",
    anchorMessageId: null,
    startedAt: "2026-12-10T10:00:00Z",
    endedAt: "2026-12-10T10:01:30Z",
    durationSeconds: 90,
    summary: null,
    summaryStatus: "ready",
    transcript: [
      { id: "t1", role: "user", text: "Olá" },
      { id: "t2", role: "assistant", text: "Oi!" },
    ],
    ...overrides,
  };
}

test("VoiceChatCard localizes saving, unsaved, and summary-failed states in pt-BR (#84)", async () => {
  await i18n.changeLanguage("pt-BR");

  const savingView = render(
    <VoiceChatCard call={makeVoiceCall({ saveState: "saving" })} />,
  );
  const savingText = savingView.container.textContent ?? "";
  expect(savingText).toContain("Conversa por voz");
  expect(savingText).toContain("Você");
  expect(savingText).toContain("Agente");
  expect(savingText).toContain("Salvando sua conversa e preparando um resumo…");
  expect(savingView.getByLabelText("Salvando conversa por voz")).toBeTruthy();
  savingView.unmount();

  const unsavedView = render(
    <VoiceChatCard call={makeVoiceCall({ saveState: "unsaved" })} />,
  );
  const unsavedText = unsavedView.container.textContent ?? "";
  expect(unsavedText).toContain(
    "Não foi possível confirmar se esta conversa por voz foi salva.",
  );
  expect(unsavedText).toContain("Você ainda pode abrir a transcrição.");
  expect(unsavedText).toContain("Tentar salvar novamente");
  unsavedView.unmount();

  const failedSummaryView = render(
    <VoiceChatCard call={makeVoiceCall({ summaryStatus: "failed" })} />,
  );
  const failedText = failedSummaryView.container.textContent ?? "";
  expect(failedText).toContain(
    "Transcrição salva. Não foi possível gerar um resumo.",
  );
  expect(failedText).toContain("Gerar resumo novamente");
  for (const leak of [
    "Voice chat",
    "Retry save",
    "Retry summary",
    "You can still expand the transcript.",
  ]) {
    expect(failedText).not.toContain(leak);
  }
});

test("TranscriptRail and RecipientField localize navigation and picker labels (#84)", async () => {
  await both((lang) => {
    const rail = render(
      <TranscriptRail
        active="t1"
        onJump={() => {}}
        turns={[
          { id: "t1", index: 0, prompt: "First", reply: "One" },
          { id: "t2", index: 1, prompt: "Second", reply: "Two" },
        ]}
      />,
    );
    expect(
      rail.getByRole("navigation", {
        name: lang === "pt" ? "Turnos" : "Turns",
      }),
    ).toBeTruthy();
    rail.unmount();

    const field = render(
      <QueryClientProvider client={new QueryClient()}>
        <RecipientField onChange={() => {}} recipients={[]} />
      </QueryClientProvider>,
    );
    const text = field.container.textContent ?? "";
    expect(text).toContain(lang === "pt" ? "Para:" : "To:");
    expect(
      field.getByLabelText(
        lang === "pt" ? "Escolha um agente" : "Choose an agent",
      ),
    ).toBeTruthy();
  });
});

test("channel-chat surfaces an alert when manual history reload fails (#84)", () => {
  const source = readFileSync(
    resolve(import.meta.dir, "../src/components/channels/channel-chat.tsx"),
    "utf8",
  );
  expect(source).toContain("setHistoryRetryFailed(true)");
  expect(source).toContain('data-slot="history-retry-error"');
  expect(source).toContain("Still couldn't load the conversation. Try again.");
});
