import { describe, expect, test } from "bun:test";
import {
  CANVAS_TARGET,
  isEmptyCanvasSurface,
  surfaceHasRoot,
  surfaceTitle,
  surfaceToPageDocument,
} from "@/components/channels/drawn-answers";
import { withPartsAppliedApart } from "@/lib/copilot/surface-lifecycle";

describe("Conversation Canvas (#3117)", () => {
  test("splits inline createSurface components into individual updateComponents so one bad part cannot drop the whole surface", () => {
    const content = {
      surfaceId: "sales-q4",
      target: CANVAS_TARGET,
      operations: [
        {
          version: "1.0",
          createSurface: {
            surfaceId: "sales-q4",
            catalogId: "turno/ui@1",
            components: [
              { id: "root", component: "Column", children: ["t1", "bad"] },
              { id: "t1", component: "Title", text: "Vendas Q4" },
              { id: "bad", component: "Table", columns: 123 },
            ],
          },
        },
      ],
    };

    const split = withPartsAppliedApart(content) as {
      operations: unknown[];
    };
    expect(split.operations).toHaveLength(4);
    expect(split.operations[0]).toEqual({
      version: "1.0",
      createSurface: { surfaceId: "sales-q4", catalogId: "turno/ui@1" },
    });
    expect(split.operations[1]).toEqual({
      version: "1.0",
      updateComponents: {
        surfaceId: "sales-q4",
        components: [
          { id: "root", component: "Column", children: ["t1", "bad"] },
        ],
      },
    });
  });

  test("opens a stored surface recorded with the legacy openbot/ui@1 catalog", () => {
    const content = {
      surfaceId: "old-draw",
      target: CANVAS_TARGET,
      operations: [
        {
          version: "1.0",
          createSurface: {
            surfaceId: "old-draw",
            catalogId: "openbot/ui@1",
            components: [
              { id: "root", component: "Text", text: "Resumo antigo" },
            ],
          },
        },
      ],
    };

    const split = withPartsAppliedApart(content) as {
      operations: Array<{ createSurface?: { catalogId?: string } }>;
    };
    expect(split.operations[0].createSurface?.catalogId).toBe("turno/ui@1");
    expect(surfaceToPageDocument(split).blocks).toContainEqual(
      expect.objectContaining({
        id: "root",
        component: "Text",
        props: { text: "Resumo antigo" },
      }),
    );
  });

  test("treats a canvas surface without root as empty until root arrives, and reads latest heading on follow-up updates", () => {
    const emptyMsg = {
      role: "activity",
      activityType: "generative-ui-surface",
      content: {
        surfaceId: "s1",
        target: CANVAS_TARGET,
        operations: [{ version: "1.0", createSurface: { surfaceId: "s1" } }],
      },
    };
    expect(isEmptyCanvasSurface(emptyMsg)).toBe(true);
    expect(surfaceHasRoot(emptyMsg.content)).toBe(false);

    const updatedContent = {
      surfaceId: "s1",
      target: CANVAS_TARGET,
      operations: [
        {
          version: "1.0",
          createSurface: {
            surfaceId: "s1",
            components: [
              { id: "root", component: "Column", children: ["h1"] },
              { id: "h1", component: "Title", text: "Resumo Inicial" },
            ],
          },
        },
        {
          version: "1.0",
          updateComponents: {
            surfaceId: "s1",
            components: [
              { id: "h1", component: "Title", text: "Resumo Atualizado" },
            ],
          },
        },
      ],
    };
    expect(isEmptyCanvasSurface({ ...emptyMsg, content: updatedContent })).toBe(
      false,
    );
    expect(surfaceHasRoot(updatedContent)).toBe(true);
    expect(surfaceTitle(updatedContent)).toBe("Resumo Atualizado");

    const doc = surfaceToPageDocument(updatedContent);
    expect(doc.schemaVersion).toBe(1);
    expect(
      doc.blocks.some(
        (b) => b.id === "h1" && b.props.text === "Resumo Atualizado",
      ),
    ).toBe(true);
  });
});
