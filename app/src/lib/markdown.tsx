import {
  IconFile,
  IconFileText,
  IconPresentation,
  IconTable,
} from "@tabler/icons-react";
import { type ComponentProps, createContext, useContext } from "react";
import {
  type CodeHighlighterPlugin,
  defaultRehypePlugins,
  defaultRemarkPlugins,
  Streamdown,
  type StreamdownProps,
} from "streamdown";
import { KnowledgeCitationLink } from "@/components/knowledge/citation";
import { Icon } from "@/components/ui/icon";
import i18n from "@/i18n";
import {
  type FilePreviewKind,
  fileKindIcon,
  fileKindTone,
} from "@/lib/files/delivered";
import {
  NO_SLACK_NAMES,
  remarkSlackMentions,
  type SlackNames,
} from "@/lib/slack/mentions";

/**
 * Shared markdown rendering for Bot prose and tool results.
 *
 * Links open in a new tab with `noreferrer` because content can come from a model or remote MCP
 * server.
 */

/**
 * A document this deployment can recognise, drawn as a chip rather than as underlined text.
 *
 * WHY A CHIP. A knowledge answer is mostly a claim plus the thing it came from, and those two want
 * to look different. Underlined blue text in the middle of a sentence reads as "more about this";
 * a chip with the file's own type on it reads as "this is the document", which is the whole point of
 * a connector that answers from a live system. It also survives the model's phrasing: whether it
 * writes "I found it in X" or lists three files, each one is drawn the same way.
 *
 * Recognition is by URL, and only document hosts this deployment knows about. Anything else is an
 * ordinary link, because a chip asserts "this is a file in a system you have connected" and that
 * is not something to claim about a URL a model wrote.
 */
const DRIVE_KINDS = [
  { match: "/document/", icon: IconFileText, label: "Doc" },
  { match: "/spreadsheets/", icon: IconTable, label: "Sheet" },
  { match: "/presentation/", icon: IconPresentation, label: "Slides" },
] as const;

export function documentChipKind(href: string | undefined) {
  if (!href) return null;

  let url: URL;
  try {
    url = new URL(href);
  } catch {
    // A relative or malformed href is not a recognised document, and is not worth throwing over.
    return null;
  }

  /*
   * Exact hosts, never a suffix test. `docs.google.com.evil.test` ends with the string and is
   * somebody else's domain, and a chip is a statement that this is a real file in a real connected
   * system — the one kind of link where dressing up an impostor does actual harm.
   */
  if (url.protocol !== "https:") return null;
  if (url.hostname === "docs.google.com") {
    const kind = DRIVE_KINDS.find((entry) =>
      url.pathname.includes(entry.match),
    );
    // A docs.google.com URL of some other shape is still a Drive document, just not one of the three.
    return kind ?? { match: "", icon: IconFile, label: "Drive" };
  }
  if (url.hostname === "drive.google.com") {
    return { match: "", icon: IconFile, label: "Drive" };
  }
  /*
   * Same exact-host rule as Drive: a chip asserts "this is a document in a system you have
   * connected", and notion.so.evil.test is somebody else's domain wearing the name.
   */
  if (url.hostname === "notion.so" || url.hostname === "www.notion.so") {
    return { match: "", icon: IconFileText, label: "Notion" };
  }
  return null;
}

/*
 * A FILE THE CONVERSATION WAS SENT, IN THE BOT'S WORDS (#687). Ported from
 * CopilotKit/OpenBot, #2873 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT.
 */

/**
 * The address a link to a stored file uses, or null for anything else.
 *
 * A Bot that sends a file names it in its words and links the stored form: a person's own upload
 * (`/api/attachments/<id>`) or a file delivered in the conversation
 * (`/api/channels/<channel>/files/<id>`). Either opens the preview panel; a web address never does.
 */
export function fileAddress(path: string): string | null {
  if (path.startsWith("/api/attachments/")) return path;
  return /^\/api\/channels\/[^/]+\/files\/[^/?#]+/.test(path) ? path : null;
}

/** A file the conversation was sent, by its name and the stored form of its address. */
export type LinkedFile = {
  name: string;
  url: string;
  /** The kind of file, for its glyph. */
  kind?: FilePreviewKind;
  /** Opens the app's preview; absent leaves the link as an ordinary one. */
  open?: () => void;
};

const NO_FILES: readonly LinkedFile[] = [];

/**
 * The files a conversation was sent, for the Bot's words that link one of them. The transcript
 * provides it; a surface with no conversation has none.
 */
export const SentFilesContext = createContext<readonly LinkedFile[]>(NO_FILES);

/** Schemes that are never a link, whatever the rest of the address says. */
const NEVER_A_LINK = /^\s*(?:javascript|vbscript|data):/i;

/**
 * The file name a link names when it points at a place on a computer rather than at an address the
 * chat can open, or null for one that does not.
 *
 * A Bot that made a file sometimes links it by where it sits on its own computer: its workspace path
 * (`historical_mystery.pptx`, `decks/q3.pptx`), a folder there (`/tmp/outputs/q3.pptx`), or the
 * address some models give a file in their own sandbox (`sandbox:/mnt/data/q3.pptx`, `file:///…`).
 * The last part of any of them is the file's name. A web address, a mail or phone link, and a
 * protocol-relative address are addresses, not places on a computer.
 */
export function linkedFileName(href: string): string | null {
  if (NEVER_A_LINK.test(href)) return null;
  if (/^(?:https?|mailto|tel):/i.test(href) || href.startsWith("//"))
    return null;
  const path = href.split(/[?#]/, 1)[0] ?? "";
  let name = path.split(/[\\/]/).at(-1) ?? "";
  try {
    name = decodeURIComponent(name);
  } catch {
    // A malformed escape is not a name worth throwing over; match it as written.
  }
  name = name.replace(/^[a-z][a-z0-9+.-]*:/i, "").trim();
  return name || null;
}

/** The part of an HTML tree the link plugin reads and changes. */
type HastNode = {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

/**
 * A rehype plugin: a link in a Bot's words that names, by its place on the Bot's computer, a file
 * the conversation was sent becomes a link to that stored file. `markdownComponents.a` draws it as
 * the chip that opens the preview.
 *
 * Runs before the sanitizer, which drops an href with a scheme it does not know (`sandbox:`,
 * `file:`) before anything after it can read the name. Only a name the conversation was sent is
 * changed, and only to that file's stored address, so it never makes a link out of anything else.
 */
export function rehypeSentFileLinks(options?: {
  files?: readonly (readonly [string, string])[];
}) {
  // A later send of the same name is the one the words mean.
  const exact = new Map(options?.files ?? []);
  const anyCase = new Map(
    [...exact].map(([name, url]) => [name.toLowerCase(), url]),
  );
  const visit = (node: HastNode) => {
    if (node.type === "element" && node.tagName === "a") {
      const href = node.properties?.href;
      const name = typeof href === "string" ? linkedFileName(href) : null;
      const url =
        name === null
          ? undefined
          : (exact.get(name) ?? anyCase.get(name.toLowerCase()));
      if (url !== undefined)
        node.properties = { ...node.properties, href: url };
    }
    for (const child of node.children ?? []) visit(child);
  };
  return (tree: HastNode) => visit(tree);
}

const {
  raw: rehypeRaw,
  sanitize: rehypeSanitize,
  harden: hardenPluggable,
} = defaultRehypePlugins;
const [harden, hardenOptions] = hardenPluggable as unknown as [
  (...args: never[]) => unknown,
  Record<string, unknown>,
];

/**
 * Streamdown's safety step, with one setting changed: a link it refuses is drawn as its words, not
 * as its words and " [blocked]". What it refuses is unchanged; a Bot's words are not a security
 * report, and a link the chat cannot open is still what the Bot meant to say.
 */
const hardenWithoutMarker = [
  harden,
  { ...hardenOptions, linkBlockPolicy: "text-only" },
] as const;

const MAX_REHYPE_PLUGIN_CACHE_ENTRIES = 64;

const rehypePluginsByFiles = new Map<
  string,
  NonNullable<StreamdownProps["rehypePlugins"]>
>();

/** The rehype plugins for a Bot's words, given the files its conversation was sent. */
function botRehypePlugins(
  files: readonly LinkedFile[],
): NonNullable<StreamdownProps["rehypePlugins"]> {
  const named = files
    .filter((file) => file.name && fileAddress(file.url) !== null)
    .map((file) => [file.name, file.url] as const);
  const key = JSON.stringify(named);
  const existing = rehypePluginsByFiles.get(key);
  if (existing) {
    rehypePluginsByFiles.delete(key);
    rehypePluginsByFiles.set(key, existing);
    return existing;
  }
  const plugins = [
    rehypeRaw,
    ...(named.length > 0
      ? [[rehypeSentFileLinks, { files: named }] as const]
      : []),
    rehypeSanitize,
    hardenWithoutMarker,
  ] as NonNullable<StreamdownProps["rehypePlugins"]>;
  if (rehypePluginsByFiles.size >= MAX_REHYPE_PLUGIN_CACHE_ENTRIES) {
    const oldest = rehypePluginsByFiles.keys().next().value;
    if (oldest !== undefined) rehypePluginsByFiles.delete(oldest);
  }
  rehypePluginsByFiles.set(key, plugins);
  return plugins;
}

export const markdownComponents = {
  /*
   * A PICTURE IN A MESSAGE IS NOT A DRAG SOURCE (#487). Chromium starts an HTML5 image drag on a
   * rightwards pointer move before the row sees the touchmove, which is why the image pull was
   * 0/10; `draggable=false` keeps the gesture for the message.
   */
  img: ({ alt, ...rest }: ComponentProps<"img">) => (
    <img {...rest} alt={alt} draggable={false} />
  ),
  a: ({ href, children, ...rest }: ComponentProps<"a">) => {
    const files = useContext(SentFilesContext);
    if (href?.startsWith("/citation/")) {
      const n = Number(href.slice("/citation/".length));
      if (Number.isInteger(n) && n > 0) {
        return <KnowledgeCitationLink n={n} />;
      }
    }
    /*
     * A FILE THE CONVERSATION WAS SENT: a chip that opens its preview, never a download and never
     * a navigation away from the conversation. The name comes from the file, not from what the
     * model wrote around the link, so the same file reads the same in every sentence.
     */
    const sent = files.findLast((file) => file.url === href);
    if (sent?.open) {
      return (
        <button
          aria-label={i18n.t("Open {{name}}", { name: sent.name })}
          className="inline-flex max-w-full items-center gap-1.5 rounded-md border bg-muted/40 px-1.5 py-0.5 align-middle text-xs leading-tight no-underline transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
          onClick={(event) => {
            event.preventDefault();
            sent.open?.();
          }}
          title={sent.name}
          type="button"
        >
          <Icon
            className={fileKindTone(sent.kind ?? "none", sent.name)}
            icon={fileKindIcon(sent.kind ?? "none", sent.name)}
            size={14}
          />
          <span className="truncate">{sent.name}</span>
        </button>
      );
    }
    const kind = documentChipKind(href);

    if (kind) {
      const Icon = kind.icon;
      return (
        <a
          {...rest}
          /*
           * `align-middle` and the tighter line height keep a chip from pushing the line it sits in
           * taller than its neighbours, which is what turns a paragraph with three citations in it
           * into a ragged block.
           */
          className="inline-flex max-w-full items-center gap-1.5 rounded-md border bg-muted/40 px-1.5 py-0.5 align-middle text-xs leading-tight no-underline transition-colors hover:bg-muted"
          draggable={false}
          href={href}
          rel="noreferrer noopener"
          target="_blank"
        >
          <Icon className="size-3.5 shrink-0 text-muted-foreground" />
          {/* Truncated rather than wrapped: a long file name should not reflow the sentence around it. */}
          <span className="truncate">{children}</span>
          {/*
           * The type, after the name. It answers "can I open this, and with what" without the reader
           * hovering to read a URL, and it is the part a file name often leaves out.
           */}
          <span className="shrink-0 text-muted-foreground">{kind.label}</span>
        </a>
      );
    }

    const target = readableLinkTarget(href);
    if (target === null) {
      /*
       * A LINK THE APP CANNOT FOLLOW, DRAWN AS WHAT IT IS: A NAME.
       *
       * A Bot writes `[relatório](relatorio.pdf)` because that is how a link to a file looks in a
       * chat, but this file was never attached — a relative href resolves against the app's own
       * address and lands on a page that does not exist, taking the person out of the conversation.
       * The name stays readable, the warning says why it is not a link, and nothing navigates.
       *
       * A RELATIVE PATH IS NOT PROMOTED TO A DOWNLOAD either: the app has no idea which file the
       * Bot meant, and guessing would either 404 or, worse, serve somebody else's attachment.
       */
      return (
        <span className="inline-flex max-w-full items-baseline gap-1 align-baseline">
          <span className="truncate">{children}</span>
          <span
            className="shrink-0 text-muted-foreground text-xs"
            title={i18n.t("This file isn't attached to the conversation.")}
          >
            {i18n.t("(not attached)")}
          </span>
        </span>
      );
    }

    return (
      <a
        {...rest}
        className="underline underline-offset-2 hover:no-underline"
        draggable={false}
        href={target}
        rel="noreferrer noopener"
        target="_blank"
      >
        {children}
      </a>
    );
  },
};

/**
 * The href a link in a Bot's reply may point at, or null when it must not be a link at all.
 *
 * WHAT IS ALLOWED: http(s) and mailto, the two a person can be sent to without the app pretending
 * the address is its own; and the app's own `/citation/` route, which is a number button rather
 * than a navigation and is handled above. WHAT IS NOT: anything relative — a path with no scheme
 * resolves inside this deployment, where a Bot's invented `relatorio.pdf` is a 404 that costs the
 * conversation — and any other scheme, `javascript:` and `data:` above all, which a model-written
 * link must never be able to hand the browser.
 */
function readableLinkTarget(href: string | undefined): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (trimmed === "") return null;
  if (trimmed.startsWith("https://")) return trimmed;
  if (trimmed.startsWith("http://")) return trimmed;
  if (trimmed.startsWith("mailto:")) return trimmed;
  return null;
}

type Highlighted = Parameters<
  NonNullable<Parameters<CodeHighlighterPlugin["highlight"]>[1]>
>[0];

/**
 * What a code block offers beside its code: Copy, in the block's own corner, and nothing else
 * (#375). Line numbers stay off beside it, so a block of a few lines reads as a label and a button
 * over the code. Shared by a reply and by the catalog's `Code`/`Markdown`, which must draw alike.
 */
export const REPLY_CODE_CONTROLS = {
  code: { copy: true, download: false },
} as const;

/** [light, dark]: Streamdown colours each token with both and OpenBot's `.dark` class picks one. */
const CODE_THEMES: ["github-light", "github-dark"] = [
  "github-light",
  "github-dark",
];

let codePlugin: Promise<CodeHighlighterPlugin> | undefined;

/** Streamdown's code plugin, fetched the first time a code block is drawn and kept from then on. */
function loadCodePlugin(): Promise<CodeHighlighterPlugin> {
  codePlugin ??= import("@streamdown/code").then(({ createCodePlugin }) =>
    createCodePlugin({ themes: CODE_THEMES }),
  );
  return codePlugin;
}

let loadedCodePlugin: CodeHighlighterPlugin | undefined;

/**
 * Syntax highlighting for fenced code, through Streamdown's own code plugin (Shiki), on every surface
 * that draws a Bot's markdown, so a code block follows the theme switch without being redrawn.
 *
 * LOADED WITH THE FIRST CODE BLOCK, NOT WITH THE CHAT. `@streamdown/code` imports Shiki's full entry
 * and its JavaScript regex engine at the top, so importing it here statically put Shiki's core in the
 * chunk every conversation loads, highlighted code or not. Shiki's grammars and themes were already
 * separate chunks, fetched per language. This stands in for the plugin with the same interface,
 * answers "not ready yet" to the first code block (Streamdown draws the plain code and waits for the
 * callback, exactly as it does while a grammar loads) and hands every call on once the plugin is in.
 */
export const markdownPlugins: { code: CodeHighlighterPlugin } = {
  code: {
    name: "shiki",
    type: "code-highlighter",
    getThemes: () => CODE_THEMES,
    supportsLanguage: (language) =>
      loadedCodePlugin?.supportsLanguage(language) ?? true,
    getSupportedLanguages: () =>
      loadedCodePlugin?.getSupportedLanguages() ?? [],
    highlight(options, callback) {
      if (loadedCodePlugin)
        return loadedCodePlugin.highlight(options, callback);
      loadCodePlugin()
        .then((plugin) => {
          loadedCodePlugin = plugin;
          const highlighted: Highlighted | null = plugin.highlight(
            options,
            callback,
          );
          if (highlighted) callback?.(highlighted);
        })
        .catch((error: unknown) => {
          // The code stays drawn, unhighlighted; say why rather than leave it plain for no reason.
          console.error("Couldn't load syntax highlighting:", error);
          codePlugin = undefined;
        });
      return null;
    },
  },
};

/** The part of a markdown tree this reads: a node, its text if it is text, and what it contains. */
type MarkdownNode = {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
};

const LINE_ENDING = /\r\n|\r|\n/;

/**
 * Every line ending inside running text becomes a line break, the way a chat shows what was typed.
 *
 * Only `text` nodes are split. Fenced and inline code, and raw HTML, keep their text in `value` with
 * no children, so their line endings are never touched; a line ending inside a list item, a quote, a
 * link or emphasis is a break where the Bot put it.
 */
function breakLineEndings(node: MarkdownNode) {
  if (!node.children) return;
  node.children = node.children.flatMap((child) => {
    if (
      child.type !== "text" ||
      !child.value ||
      !LINE_ENDING.test(child.value)
    ) {
      breakLineEndings(child);
      return [child];
    }
    return child.value
      .split(LINE_ENDING)
      .flatMap((line, index): MarkdownNode[] => [
        ...(index > 0 ? [{ type: "break" }] : []),
        ...(line ? [{ type: "text", value: line }] : []),
      ]);
  });
}

/**
 * `[n]` in a Bot's reply becomes a link with a private `citation:` target. `markdownComponents.a`
 * turns that into the number button; text without a citation context renders the brackets plain.
 * Only text nodes are touched, and never inside code.
 */
const CITATION = /\[(\d{1,3})\]/g;

function linkKnowledgeCitations(node: MarkdownNode) {
  if (!node.children) return;
  node.children = node.children.flatMap((child) => {
    if (child.type === "text" && child.value) {
      const parts = child.value.split(CITATION);
      if (parts.length === 1) return [child];
      const nodes: MarkdownNode[] = [];
      for (let index = 0; index < parts.length; index++) {
        const part = parts[index];
        if (part === undefined) continue;
        if (index % 2 === 0) {
          if (part) nodes.push({ type: "text", value: part });
        } else {
          nodes.push({
            type: "link",
            url: `/citation/${part}`,
            children: [{ type: "text", value: `[${part}]` }],
          });
        }
      }
      return nodes;
    }
    if (
      child.type !== "code" &&
      child.type !== "inlineCode" &&
      child.type !== "html"
    ) {
      linkKnowledgeCitations(child);
    }
    return [child];
  });
}

/**
 * The remark plugins for a Bot's reply in a conversation: Streamdown's own, plus a single line ending
 * drawn as a line break.

/**
 * The remark plugins for a Bot's reply in a conversation: Streamdown's own, a single line ending
 * drawn as a line break, Slack's mention markup shown as names (`lib/slack/mentions.ts`), and `[n]`
 * citations.
 *
 * WHY. Markdown reads one line ending as a space and wants a blank line or two trailing spaces for a
 * new line. A Bot asked for something "one per line" writes `Red\nGreen\nBlue` and the reader saw
 * "Red Green Blue", while their own message beside it keeps every line they typed. In a chat a line
 * ending is a line ending. Streamdown has no setting for it; its docs point at `remark-breaks`, whose
 * last release was September 2023, so this is the same transform written here in a dozen lines.
 *
 * ONLY FOR REPLIES. A document, a SKILL.md or a tool's answer is markdown written to be read as
 * markdown, where a wrapped line is meant to join the line before it, and keeps Streamdown's
 * defaults. One array per set of Slack names, so Streamdown sees the same plugins on every render
 * while the conversation's names are the same.
 */
const replyPlugins = new WeakMap<
  SlackNames,
  NonNullable<StreamdownProps["remarkPlugins"]>
>();

export function replyRemarkPluginsFor(
  names: SlackNames,
): NonNullable<StreamdownProps["remarkPlugins"]> {
  let plugins = replyPlugins.get(names);
  if (!plugins) {
    plugins = [
      ...Object.values(defaultRemarkPlugins),
      () => (tree: MarkdownNode) => breakLineEndings(tree),
      [remarkSlackMentions, { names: [...names] }],
      () => (tree: MarkdownNode) => linkKnowledgeCitations(tree),
    ];
    replyPlugins.set(names, plugins);
  }
  return plugins;
}

/** A reply with no conversation's Slack names to hand: mentions still never show as ids. */
export const replyRemarkPlugins = replyRemarkPluginsFor(NO_SLACK_NAMES);

/**
 * Streamdown for a Bot's words in a conversation, with the conversation's sent files available to
 * the links in them. The links that name one of those files become the chip that opens its preview;
 * a surface that passes no files simply has no chips.
 */
export function BotMarkdown({
  children,
  files,
  ...props
}: Omit<StreamdownProps, "children"> & {
  children: string;
  /** The files sent with these words, for a surface that keeps them on the message. */
  files?: readonly LinkedFile[];
}) {
  const conversationFiles = useContext(SentFilesContext);
  const sent = files ?? conversationFiles;
  return (
    <SentFilesContext.Provider value={sent}>
      <Streamdown
        {...props}
        rehypePlugins={
          sent.some((file) => fileAddress(file.url) !== null)
            ? botRehypePlugins(sent)
            : undefined
        }
      >
        {children}
      </Streamdown>
    </SentFilesContext.Provider>
  );
}
