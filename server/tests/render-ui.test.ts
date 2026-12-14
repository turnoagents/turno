import { describe, expect, test } from "bun:test";
import {
  A2UI_CATALOG,
  type A2UICatalog,
  buildGenerativeUiGuide,
  buildGenerativeUiGuideNotice,
  compactGenerativeUiContext,
  GENERATIVE_UI_GUIDE_CONTEXT_DESCRIPTION,
} from "@openbot/shared/a2ui-catalog";
import {
  createReadUiGuideTool,
  createRenderUiTool,
  READ_UI_GUIDE_TOOL,
  RENDER_UI_TOOL,
} from "../src/mcp/render-ui";

const tool = createRenderUiTool();
const readGuideTool = createReadUiGuideTool();
/*
 * This deployment's catalog carries components only (`PRODUCT_UI.functions` is empty), so the
 * value-function branch of the guide is proven with a catalog that has the two functions the
 * runtime's standard manifest is known for.
 */
const catalogWithFunctions: A2UICatalog = {
  ...A2UI_CATALOG,
  functions: {
    calc: {
      description: "Compute a value from the surface data model.",
      parameters: { type: "object" },
    },
    formatNumber: { parameters: { type: "object" } },
  },
};

const surface = (components: Record<string, unknown>[]) => [
  {
    version: "1.0",
    createSurface: {
      surfaceId: "reserva",
      catalogId: "turno/ui@1",
      dataModel: { nome: "", pessoas: 2 },
    },
  },
  { version: "1.0", updateComponents: { surfaceId: "reserva", components } },
];

async function execute(args: unknown) {
  return JSON.parse(await tool.execute(args)) as {
    status: string;
    applied: number;
    calls: number;
    rejected: { index: number; reason: string }[];
  };
}

describe("render_ui on the Platform MCP", () => {
  test("is named render_ui and carries a short guide", () => {
    expect(tool.name).toBe(RENDER_UI_TOOL);
    expect(tool.name).toBe("render_ui");
    expect(tool.description).toContain("turno/ui@1");
    expect(tool.description).toContain("read_ui_guide");
    expect(tool.description).toContain("Table");
    expect(tool.description).toContain("Form");
    expect(tool.description).toContain("onSubmit");
  });

  test("accepts a table and a form with the components the browser draws", async () => {
    const result = await execute({
      target: "chat",
      operations: surface([
        { id: "root", component: "Column", children: ["titulo", "tabela"] },
        { id: "titulo", component: "Title", text: "Reserva" },
        {
          id: "tabela",
          component: "Table",
          columns: ["Nome", "Pessoas"],
          rows: [["Ana", 2]],
        },
        {
          id: "formulario",
          component: "Form",
          onSubmit: { event: { name: "submit" } },
          children: ["nome", "enviar"],
        },
        {
          id: "nome",
          component: "TextField",
          label: "Nome",
          value: { "@path": "/nome" },
        },
        { id: "enviar", component: "Button", label: "Enviar", submit: true },
      ]),
    });
    expect(result).toEqual({
      status: "rendered",
      applied: 2,
      calls: 0,
      rejected: [],
    });
  });

  test("refuses a form event that would send an obscured field", async () => {
    const result = await execute({
      target: "chat",
      operations: surface([
        {
          id: "formulario",
          component: "Form",
          onSubmit: {
            event: {
              name: "submit",
              context: { senha: { "@path": "/senha" } },
            },
          },
          children: ["senha"],
        },
        {
          id: "senha",
          component: "TextField",
          label: "Senha",
          variant: "obscured",
          value: { "@path": "/senha" },
        },
      ]),
    });
    expect(result.status).toBe("rejected");
    expect(result.rejected[0]?.reason).toContain("obscured");
    expect(result.rejected[0]?.reason).toContain("/senha");
  });

  test("refuses a component outside the catalog on the server", async () => {
    const result = await execute({
      target: "chat",
      operations: surface([{ id: "mapa", component: "Map" }]),
    });
    expect(result.status).toBe("rejected");
    expect(result.applied).toBe(1);
    expect(result.rejected).toEqual([
      { index: 1, reason: 'component "mapa": unknown component "Map"' },
    ]);
  });

  test("refuses an unknown target", async () => {
    const result = await execute({
      target: "sidebar",
      operations: surface([]),
    });
    expect(result).toEqual({
      status: "rejected",
      applied: 0,
      calls: 0,
      rejected: [{ index: 0, reason: 'unknown target "sidebar"' }],
    });
  });

  test("refuses arguments that do not match the tool schema", async () => {
    const result = await execute({ operations: [] });
    expect(result.status).toBe("rejected");
    expect(result.applied).toBe(0);
    expect(result.rejected[0]?.reason).toContain("target");
  });

  test("refuses an update to a surface the call never created", async () => {
    const result = await execute({
      target: "chat",
      operations: [
        {
          version: "1.0",
          updateComponents: { surfaceId: "nowhere", components: [] },
        },
      ],
    });
    expect(result.status).toBe("rejected");
    expect(result.rejected[0]?.reason).toContain("nowhere");
  });
});

describe("read_ui_guide on-demand guide (#764)", () => {
  test("returns the full A2UI 1.0 guide when called with no filter", async () => {
    expect(readGuideTool.name).toBe(READ_UI_GUIDE_TOOL);
    expect(readGuideTool.name).toBe("read_ui_guide");
    const guide = await readGuideTool.execute({});
    expect(guide).toContain("# Generative UI (A2UI)");
    expect(guide).toContain("turno/ui@1");
    expect(guide).toContain("### Table");
    expect(guide).toContain("### Form");
    expect(guide).toContain("### Chart");
    // The function schemas travel with the catalog when it has any.
    const guideWithFunctions = await createReadUiGuideTool({
      catalog: catalogWithFunctions,
    }).execute({});
    expect(guideWithFunctions).toContain("### calc");
    expect(guideWithFunctions).toContain("### formatNumber");
  });

  test("returns only the requested components or functions when filtered", async () => {
    const tableAndForm = await readGuideTool.execute({
      components: ["Table", "Form"],
    });
    expect(tableAndForm).toContain("### Table");
    expect(tableAndForm).toContain("### Form");
    expect(tableAndForm).not.toContain("### Accordion");
    expect(tableAndForm).not.toContain("### Carousel");

    const calcOnly = await createReadUiGuideTool({
      catalog: catalogWithFunctions,
    }).execute({
      functions: ["calc"],
    });
    expect(calcOnly).toContain("### calc");
    expect(calcOnly).not.toContain("### Table");
  });

  test("replaces the full guide in context with a compact notice and cuts estimated prompt tokens (bytes / 4)", () => {
    const rawCatalogBytes = Buffer.byteLength(
      JSON.stringify(A2UI_CATALOG),
      "utf8",
    );
    const fullGuide = buildGenerativeUiGuide(A2UI_CATALOG);
    const fullGuideBytes = Buffer.byteLength(fullGuide, "utf8");
    const notice = buildGenerativeUiGuideNotice(A2UI_CATALOG);
    const noticeBytes = Buffer.byteLength(notice, "utf8");

    // Token estimates explicitly computed as bytes / 4.
    const estimatedRawCatalogTokens = Math.ceil(rawCatalogBytes / 4);
    const estimatedFullGuideTokens = Math.ceil(fullGuideBytes / 4);
    const estimatedNoticeTokens = Math.ceil(noticeBytes / 4);

    // This repository's catalog: 66 components, no value functions, ~98 KB minified.
    expect(estimatedRawCatalogTokens).toBeGreaterThan(20_000);
    expect(estimatedFullGuideTokens).toBeGreaterThan(10_000);
    expect(estimatedNoticeTokens).toBeLessThan(400);
    // The notice stays a small fraction of the guide it replaces, however the catalog grows.
    expect(estimatedNoticeTokens * 20).toBeLessThan(estimatedFullGuideTokens);

    const compacted = compactGenerativeUiContext([
      {
        description: GENERATIVE_UI_GUIDE_CONTEXT_DESCRIPTION,
        value: fullGuide,
      },
    ]);
    expect(compacted).toHaveLength(1);
    expect(compacted[0]?.value).toBe(notice);
    expect(compacted[0]?.value).toContain("read_ui_guide");
    expect(compacted[0]?.value).not.toContain("### Table");
  });
});
