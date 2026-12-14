import { z } from "zod";

/**
 * Zod schema for the `Explorer` A2UI component, kept separate from `a2ui-explorer.tsx`
 * so the Generative UI catalog does not statically import Recharts into the initial bundle.
 */
export const explorerProps = z.object({
  title: z.string().optional(),
  description: z.string().optional(),
  askLabel: z.string().optional(),
  controls: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      type: z.enum(["slider", "number", "select", "toggle"]),
      defaultValue: z.union([z.number(), z.boolean()]),
      min: z.number().optional(),
      max: z.number().optional(),
      step: z.number().optional(),
      unit: z.string().optional(),
      options: z
        .array(z.object({ label: z.string(), value: z.number() }))
        .optional(),
    }),
  ),
  outputs: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      formula: z.string(),
      format: z.enum(["number", "currency", "percent", "compact"]).optional(),
      currency: z.string().optional(),
      unit: z.string().optional(),
      decimals: z.number().optional(),
      highlight: z.boolean().optional(),
    }),
  ),
  chart: z
    .object({
      title: z.string().optional(),
      chartType: z.enum(["line", "area", "bar"]).optional(),
      xVar: z.string(),
      xLabel: z.string(),
      xMin: z.number(),
      xMax: z.number(),
      xMaxVar: z.string().optional(),
      steps: z.number().optional(),
      xUnit: z.string().optional(),
      yUnit: z.string().optional(),
      yFormat: z.enum(["number", "currency", "percent", "compact"]).optional(),
      series: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
          formula: z.string(),
        }),
      ),
      marker: z
        .object({
          label: z.string(),
          xFormula: z.string(),
          yFormula: z.string(),
        })
        .optional(),
    })
    .optional(),
});
