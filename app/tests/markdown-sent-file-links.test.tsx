// Ported from CopilotKit/OpenBot, #2873 (MIT).
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { TranscriptAttachments } from "@/components/channels/chat-transcript";
import {
  BotMarkdown,
  linkedFileName,
  markdownComponents,
  rehypeSentFileLinks,
  SentFilesContext,
} from "@/lib/markdown";

const Link = markdownComponents.a as (props: {
  href?: string;
  children?: React.ReactNode;
}) => React.ReactElement;

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

test("a link naming a sent file becomes the file's stored address, case-insensitively", () => {
  const tree = {
    type: "element",
    tagName: "a",
    properties: { href: "Notas.MD" },
    children: [{ type: "text", value: "notas.md" }],
  };
  rehypeSentFileLinks({
    files: [["notas.md", "/api/attachments/abc"]],
  })(tree);
  expect((tree.properties as { href: string }).href).toBe(
    "/api/attachments/abc",
  );
});

test("a link to a file that was not sent is left alone", () => {
  const tree = {
    type: "element",
    tagName: "a",
    properties: { href: "https://example.com/notes.md" },
    children: [{ type: "text", value: "notes" }],
  };
  rehypeSentFileLinks({ files: [["notes.md", "/api/attachments/abc"]] })(tree);
  expect((tree.properties as { href: string }).href).toBe(
    "https://example.com/notes.md",
  );
});

test("linkedFileName reads a computer path, but not a web, mail or script address", () => {
  expect(linkedFileName("decks/q3.pptx")).toBe("q3.pptx");
  expect(linkedFileName("/tmp/outputs/q3.pptx")).toBe("q3.pptx");
  expect(linkedFileName("sandbox:/mnt/data/q3.pptx")).toBe("q3.pptx");
  expect(linkedFileName("https://example.com/q3.pptx")).toBeNull();
  expect(linkedFileName("mailto:someone@example.com")).toBeNull();
  expect(linkedFileName("javascript:alert(1)")).toBeNull();
});

test("a file in the conversation is a button that opens the preview", async () => {
  let opened = 0;
  const view = render(
    <SentFilesContext.Provider
      value={[
        {
          name: "notas.md",
          url: "/api/attachments/abc",
          kind: "markdown",
          open: () => {
            opened += 1;
          },
        },
      ]}
    >
      <Link href="/api/attachments/abc">notas.md</Link>
    </SentFilesContext.Provider>,
  );
  const chip = view.getByRole("button", { name: "Open notas.md" });
  expect(chip.textContent).toContain("notas.md");
  fireEvent.click(chip);
  expect(opened).toBe(1);
});

test("BotMarkdown turns a relative link into the chip of the sent file", async () => {
  let opened = 0;
  const view = render(
    <SentFilesContext.Provider
      value={[
        {
          name: "notas.md",
          url: "/api/attachments/abc",
          kind: "markdown",
          open: () => {
            opened += 1;
          },
        },
      ]}
    >
      <BotMarkdown components={markdownComponents}>
        Veja [notas.md](notas.md).
      </BotMarkdown>
    </SentFilesContext.Provider>,
  );
  const chip = await waitFor(() =>
    view.getByRole("button", { name: "Open notas.md" }),
  );
  fireEvent.click(chip);
  expect(opened).toBe(1);
  expect(view.queryByText("(not attached)")).toBeNull();
});

test("a link without a sent file stays out of the app", () => {
  const view = render(
    <SentFilesContext.Provider value={[]}>
      <Link href="notes.md">notes.md</Link>
    </SentFilesContext.Provider>,
  );
  expect(view.queryByRole("button")).toBeNull();
  expect(view.getByText("(not attached)")).toBeTruthy();
});

test("an attachment card opens the same preview through the sidebar callback", () => {
  let opened = 0;
  const view = render(
    <SentFilesContext.Provider
      value={[
        {
          name: "foto.png",
          url: "/api/attachments/abc",
          kind: "markdown",
          open: () => {
            opened += 1;
          },
        },
      ]}
    >
      <TranscriptAttachments
        attachments={[
          {
            id: "message:attachments",
            attachmentId: "abc",
            url: "/api/attachments/abc",
            filename: "foto.png",
            mimeType: "text/markdown",
            modality: "document",
          },
        ]}
        messageId="message"
      />
    </SentFilesContext.Provider>,
  );
  const card = view.getByRole("button", { name: /foto\.png/ });
  fireEvent.click(card);
  expect(opened).toBe(1);
});
