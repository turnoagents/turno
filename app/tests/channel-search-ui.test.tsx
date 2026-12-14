import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { SearchSnippet } from "@/components/app-sidebar/app-sidebar";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

test("a search snippet marks the matched words without turning the server's markers into HTML", () => {
  const view = render(
    <SearchSnippet
      snippet={"O [[projeto]] foi aprovado e o [[projeto]] segue."}
    />,
  );
  expect(view.getAllByText("projeto")).toHaveLength(2);
  expect(view.container.textContent).not.toContain("[[");
  expect(view.container.querySelectorAll("mark")).toHaveLength(2);
});
