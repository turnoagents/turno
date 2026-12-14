import type { DeliveredFilePart } from "@openbot/shared/delivered-file";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { DeliveredFileCard } from "@/components/files/delivered-file-card";
import { DeliveredFilePanel } from "@/components/files/delivered-file-panel";
import i18n from "@/i18n";
import { FILE_FIXTURES, fixtureBytes } from "@/lib/files/fixtures";
import "@/styles.css";

/**
 * Every kind of delivered file, side by side with the panel that opens it, for the acceptance
 * photos at the two sizes and both themes.
 *
 * DRAWN FROM THE REAL COMPONENTS AND THE REAL CONTRACT SHAPES. The panel fetches
 * `/api/channels/:channelId/files/:fileId/preview`, so this fixture installs a fetch that answers
 * those two routes from `lib/files/fixtures.ts` — the same shapes the server sends, and real bytes
 * for the PDF and the PNG so the browser really renders them. The alternative, stubbing the preview
 * into the component, would photograph a component nobody ships.
 */

const ORIGIN = "http://openbot.test";
const realFetch = globalThis.fetch.bind(globalThis);

globalThis.fetch = Object.assign(
  async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(String(input), ORIGIN);
    const match = /\/files\/([^/?]+)(\/preview)?$/.exec(url.pathname);
    const fileId = match?.[1] ?? "";
    const preview = FILE_FIXTURES[fileId];
    if (!preview) return new Response(null, { status: 404 });
    if (match?.[2]) return Response.json(preview);
    const bytes = fixtureBytes(fileId);
    if (bytes) return new Response(bytes);
    return new Response("", { status: 200 });
  },
  { preconnect: realFetch.preconnect },
) as typeof fetch;

const ORDER = [
  "file-pdf",
  "file-image",
  "file-sheet",
  "file-csv",
  "file-doc",
  "file-md",
  "file-code",
  "file-html",
  "file-audio",
  "file-video",
  "file-zip",
];

const asPart = (fileId: string): DeliveredFilePart => {
  const preview = FILE_FIXTURES[fileId]!;
  return {
    type: "file",
    fileId,
    name: preview.name,
    size: preview.size,
    mimeType: preview.mimeType,
    kind: preview.kind,
  };
};

const asked = new URLSearchParams(location.search);
const kind = asked.get("kind") ?? "file-pdf";
const theme = asked.get("theme") === "dark" ? "dark" : "light";

document.documentElement.classList.toggle("dark", theme === "dark");
document.documentElement.style.colorScheme = theme;

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <div className="flex h-svh flex-col bg-background text-foreground lg:flex-row">
          {/* On a phone the fixture shows the panel alone, which is what the app's sheet does. */}
          <aside className="hidden w-full shrink-0 border-b border-border p-4 lg:block lg:w-[380px] lg:border-r lg:border-b-0">
            <h1 className="mb-3 font-semibold text-sm">Arquivos entregues</h1>
            <div className="flex flex-col gap-2">
              {ORDER.map((fileId) => (
                <DeliveredFileCard
                  channelId="canal-1"
                  file={asPart(fileId)}
                  key={fileId}
                />
              ))}
            </div>
          </aside>
          <main className="min-w-0 flex-1 p-4">
            <DeliveredFilePanel channelId="canal-1" fileId={kind} />
          </main>
        </div>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}
