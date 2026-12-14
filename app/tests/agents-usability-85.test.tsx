import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { ProposedBotCard } from "@/components/agents/proposed-bot";
import i18n from "@/i18n";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});
afterAll(() => GlobalRegistrator.unregister());

test("ProposedBotCard localizes waiting, clash, streaming, and unwritable states in pt-BR without OpenBot branding (#85)", async () => {
  await i18n.changeLanguage("pt-BR");

  const waiting = render(
    <ProposedBotCard
      args={{
        name: "Financeiro",
        title: "Analista financeiro",
        roleDescription: "Organiza contas e relatórios.",
        skills: [],
      }}
      clashes={{ title: "Financeiro", ownership: "the deployment's" }}
      create={async () => ({
        agentId: "a1",
        name: "Financeiro",
        granted: [],
        failed: [],
      })}
      respond={async () => {}}
    />,
  );
  const waitingText = waiting.container.textContent ?? "";
  expect(waitingText).toContain("Criar Financeiro novamente");
  expect(waitingText).toContain("Aguardando você");
  expect(waitingText).toContain("integrado ao Turno");
  expect(waitingText).toContain("Nome");
  expect(waitingText).toContain("Função");
  expect(waitingText).toContain("Habilidades");
  expect(waitingText).toContain("Nenhum");
  expect(waitingText).toContain("Não criar");
  expect(waitingText).toContain("Criar");
  for (const leak of [
    "OpenBot",
    "Waiting on you",
    "Don't create",
    "Create it",
    "Nothing is created",
  ]) {
    expect(waitingText).not.toContain(leak);
  }
  waiting.unmount();

  const streaming = render(
    <ProposedBotCard
      args={{ name: "Financeiro" }}
      create={async () => ({
        agentId: "a1",
        name: "Financeiro",
        granted: [],
        failed: [],
      })}
    />,
  );
  expect(streaming.container.textContent ?? "").toContain(
    "Escrevendo o agente…",
  );
  streaming.unmount();

  const unwritable = render(
    <ProposedBotCard
      args={{}}
      create={async () => ({
        agentId: "a1",
        name: "",
        granted: [],
        failed: [],
      })}
      respond={async () => {}}
    />,
  );
  const unwritableText = unwritable.container.textContent ?? "";
  expect(unwritableText).toContain("Não criado");
  expect(unwritableText).toContain("Criar um agente");
  expect(unwritableText).toContain(
    "Este agente não pôde ser criado como está escrito. Ele está sendo reescrito.",
  );
  expect(unwritableText).not.toContain("Not created");
});

test("agent profile, subpage, manage, template-page, and new-bot-sheet surface errors, loading states, and retries (#85)", () => {
  const read = (rel: string) =>
    readFileSync(resolve(import.meta.dir, "..", rel), "utf8");

  const profile = read("src/components/bot-profile/profile.tsx");
  expect(profile).toContain('data-slot="bot-pause-error"');
  expect(profile).toContain('data-slot="bot-notify-error"');
  expect(profile).toContain("<LoadingRows");
  expect(profile).toContain("lifecycle.refetch()");

  const manage = read("src/components/bot-profile/manage.tsx");
  expect(manage).toContain('i18n.t("Duplicating…")');
  expect(manage).toContain("if (!next) reset.reset()");
  expect(manage).toContain("plan.refetch()");
  expect(manage).toContain("<LoadingRows");
  expect(manage).toContain("Surfaced inline via setHidden.error");
  expect(manage).toContain("Surfaced inline via duplicate.error");
  expect(manage).toContain("Surfaced inline via remove.error");

  const subpage = read("src/components/bot-profile/bot-subpage.tsx");
  expect(subpage).toContain('agent.data?.name ?? t("Agent")');
  expect(subpage).toContain("<LoadingRows");
  expect(subpage).toContain("agent.refetch()");

  const indexRoute = read("src/routes/_authed/_app/bots.$agentId.index.tsx");
  expect(indexRoute).toContain('agent.data?.name ?? t("Agent")');
  expect(indexRoute).toContain("<LoadingRows");
  expect(indexRoute).toContain("agent.refetch()");

  const templatePage = read("src/components/agents/ready/template-page.tsx");
  expect(templatePage).toContain("<LoadingRows");
  expect(templatePage).toContain("template.refetch()");
  expect(templatePage).toContain("Couldn't copy link");

  const newBotSheet = read("src/components/agents/new-bot-sheet.tsx");
  expect(newBotSheet).toContain(
    "Agent created, but the photo couldn't be uploaded. You can add it from the agent's page.",
  );
  expect(newBotSheet).toContain(
    "Some apps couldn't be connected yet. You can enable them on the agent's page.",
  );
});
