import { describe, expect, mock, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("@tanstack/react-router", () => ({
  useNavigate: () => async () => {},
}));

mock.module("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      let text =
        typeof options?.defaultValue === "string" ? options.defaultValue : key;
      if (options) {
        for (const [k, v] of Object.entries(options)) {
          if (k === "defaultValue") continue;
          text = text.replaceAll(`{{${k}}}`, String(v));
        }
      }
      return text;
    },
    i18n: { language: "en" },
  }),
}));

mock.module("@/hooks/use-mobile", () => ({
  useIsMobile: () => false,
}));

mock.module("@/components/ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PopoverTrigger: ({ render }: { render: ReactNode }) => <>{render}</>,
  PopoverContent: ({ children }: { children: ReactNode }) => (
    <div data-slot="popover-content">{children}</div>
  ),
  PopoverTitle: ({
    children,
    className,
  }: {
    children: ReactNode;
    className?: string;
  }) => <div className={className}>{children}</div>,
}));

mock.module("@/components/ui/sheet", () => ({
  Sheet: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SheetTrigger: ({ render }: { render: ReactNode }) => <>{render}</>,
  SheetContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SheetTitle: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

import { ContextMeter, type ContextUsage } from "./context-meter";

function renderMeter(usage: ContextUsage) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const params = new URLSearchParams({
    botId: "bot-1",
    model: "deepseek-v3.2",
    provider: "opencode-go",
  });
  queryClient.setQueryData(
    ["conversation-context-usage", "thread-1", params.toString(), 0],
    usage,
  );

  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <ContextMeter
        agentId="bot-1"
        model="deepseek-v3.2"
        provider="opencode-go"
        threadId="thread-1"
      />
    </QueryClientProvider>,
  );
}

describe("ContextMeter (#80)", () => {
  test("shows em-dash for unmeasured null parts and over-limit notice when usage exceeds window", () => {
    const html = renderMeter({
      totalTokens: 160_000,
      windowTokens: 128_000,
      modelDefaultWindowTokens: 128_000,
      customLimitTokens: null,
      freeTokens: 0,
      usageByType: {
        instructions: null,
        tools: null,
        memory: null,
        files: null,
        messages: 160_000,
      },
      readOnlyWindow: false,
      providerCompactionNotice: null,
    });

    // Over-limit warning is shown.
    expect(html).toContain('data-slot="composer-context-over-limit"');
    expect(html).toContain(
      "Above the context limit — Turno will compact the conversation on the next turn.",
    );

    // Unmeasured parts render "—", not "0".
    const dashMatches = html.match(/>—<\/span>/g) ?? [];
    expect(dashMatches.length).toBe(4);
    expect(html).not.toContain("336K of 128K");
  });

  test("omits over-limit notice and shows measured breakdown values when within window", () => {
    const html = renderMeter({
      totalTokens: 50_000,
      windowTokens: 128_000,
      modelDefaultWindowTokens: 128_000,
      customLimitTokens: null,
      freeTokens: 78_000,
      usageByType: {
        instructions: 4_000,
        tools: 6_000,
        memory: null,
        files: null,
        messages: 40_000,
      },
      readOnlyWindow: false,
      providerCompactionNotice: null,
    });

    expect(html).not.toContain('data-slot="composer-context-over-limit"');
    expect(html).toContain("50K of 128K");
    const dashMatches = html.match(/>—<\/span>/g) ?? [];
    expect(dashMatches.length).toBe(2);
  });
});
