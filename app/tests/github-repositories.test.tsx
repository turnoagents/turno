import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { GithubRepositories } from "@/components/settings/github-repositories";
import i18n from "@/i18n";
import {
  type GithubRepositoriesView,
  identityKeys,
} from "@/lib/identity/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * The GitHub page has to say when the app reaches NOTHING — in Portuguese.
 *
 * TWO DEFECTS THIS FILE GUARDS, both found in review rather than by a test.
 *
 * 1. Approving the app and installing it are different acts, and only the second gives it any
 *    repository. The screen used to show an account name and a Disconnect button, so a person who
 *    had done the first read it as connected while every agent call came back 404. The empty state
 *    is the only place that says so, and the first case fails if it goes away.
 * 2. The component was written in English and its `pt-BR.json` keys were never read, because no
 *    `t()` was ever called: the screen showed this block in English inside an otherwise Portuguese
 *    page. Every case here renders in pt-BR and fails on any English sentence that leaks through.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(async () => {
  cleanup();
  // The shared i18n instance is put back per test, not only at the end of the file.
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/**
 * The words this section may only say in Portuguese, per state, and their English originals.
 *
 * Per state because the empty one and the installed one say different things: asserting the install
 * sentence on a list that is already installed would only prove the test can read.
 */
const TITLE = ["Repositórios que os agentes alcançam"];
const EMPTY_ONLY = [
  "ainda não está instalado em nenhum repositório",
  "Instalar no GitHub",
];
const LISTED_ONLY = ["Escolher repositórios", "Privado"];
const MUST_NOT_APPEAR = [
  "Repositories your agents can reach",
  "isn't installed on any repository yet",
  "Install on GitHub",
  "Choose repositories",
  "Private",
];

function draw(view: GithubRepositoriesView | null) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(identityKeys.githubRepositories(), view);
  return render(
    <QueryClientProvider client={client}>
      <GithubRepositories appName="Turno" />
    </QueryClientProvider>,
  );
}

const installing = "https://github.com/apps/turnogit/installations/new";

function view(overrides: Partial<GithubRepositoriesView>) {
  return {
    account: { login: "ada", avatarUrl: null },
    installed: false,
    installUrl: installing,
    repositories: [],
    total: 0,
    truncated: false,
    ...overrides,
  } satisfies GithubRepositoriesView;
}

function says(html: string, expected: string[]): string[] {
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  return [
    ...[...TITLE, ...expected]
      .filter((word) => !text.includes(word))
      .map((word) => `missing pt-BR: ${word}`),
    ...MUST_NOT_APPEAR.filter((word) => text.includes(word)).map(
      (word) => `leaked English: ${word}`,
    ),
  ];
}

test("the empty state reads in Portuguese, and says nothing is reachable", async () => {
  await i18n.changeLanguage("pt-BR");
  const rendered = draw(view({ installed: false, repositories: [] }));
  expect(says(rendered.container.innerHTML, EMPTY_ONLY)).toEqual([]);
  // The install control still goes to GitHub, whatever the language.
  expect(
    rendered
      .getByRole("button", { name: "Instalar no GitHub" })
      .getAttribute("href"),
  ).toBe(installing);
});

test("the installed list reads in Portuguese, with the private badge", async () => {
  await i18n.changeLanguage("pt-BR");
  const rendered = draw(
    view({
      installed: true,
      repositories: [
        { fullName: "ada/app", private: false },
        { fullName: "ada/secret", private: true },
      ],
      total: 2,
    }),
  );
  expect(says(rendered.container.innerHTML, LISTED_ONLY)).toEqual([]);
  expect(rendered.container.textContent ?? "").toContain("ada/secret");
});

test("an installation with no repository says that, in Portuguese", async () => {
  await i18n.changeLanguage("pt-BR");
  const rendered = draw(view({ installed: true, repositories: [] }));
  expect(rendered.container.textContent ?? "").toContain(
    "nenhum repositório foi liberado para ele",
  );
});

test("a deployment with no GitHub app draws nothing at all", async () => {
  await i18n.changeLanguage("pt-BR");
  const rendered = draw(null);
  expect(rendered.container.textContent ?? "").toBe("");
});
