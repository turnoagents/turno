import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InteractiveSurfaceFooter } from "@/lib/copilot/a2ui-actions";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const surface = {
  operations: [
    {
      version: "1.0",
      updateComponents: {
        surfaceId: "s1",
        components: [
          { id: "title", component: "Title", text: "Vendas do trimestre" },
          { id: "kpi", component: "KpiCard", label: "Receita", value: 52300 },
        ],
      },
    },
  ],
};

test("Save as Page sends validated blocks and the project scope", async () => {
  const bodies: Record<string, unknown>[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(JSON.stringify({ page: { id: "page-1" } }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const view = render(
      <InteractiveSurfaceFooter projectId="project-1" surface={surface} />,
    );
    await userEvent.click(view.getByRole("button", { name: "Save as Page" }));
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      ownerScope: "project",
      projectId: "project-1",
      title: "Vendas do trimestre",
      document: {
        schemaVersion: 1,
        blocks: [
          { id: "title", component: "Title" },
          { id: "kpi", component: "KpiCard" },
        ],
      },
    });
  } finally {
    globalThis.fetch = original;
  }
});
