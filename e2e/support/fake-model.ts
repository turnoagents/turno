/**
 * A fake OpenAI-compatible model for the end-to-end suite.
 *
 * WHY IT EXISTS. The suite never sent a model call, so a break between the account, the model and
 * the tools stayed invisible until the CEO found it. This server answers in the two shapes the app
 * speaks (Responses and Chat Completions), streams SSE, and follows a short script chosen by the
 * person's last message:
 *
 *   - "diga oi"          → plain text;
 *   - "rode pwd"         → a call to the computer's command tool, then a text with its result;
 *   - "abra a página …"  → a call to the browser tool with the URL in the message.
 *
 * THE PLAN ROUTE IS STRICT. On `/v1/responses` — the ChatGPT plan's route — the body must carry
 * `store: false`, as the real Codex backend requires. A body without it answers 400
 * `{"detail":"Store must be set to false"}`, which is how #196 regressed unnoticed.
 *
 * IT NEVER TALKS TO A PROVIDER. No key is read, no network is opened: every request is recorded in
 * memory and answered from the script. The test reads `/requests` to prove what the app sent.
 */

export type RecordedRequest = {
  path: string;
  body: Record<string, unknown>;
  at: number;
};

export type FakeModel = {
  port: number;
  url: string;
  requests: RecordedRequest[];
  reset: () => void;
  stop: () => void;
};

type Tool = { name: string; parameters?: unknown };

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && "text" in part)
        return String((part as { text?: unknown }).text ?? "");
      return "";
    })
    .join("\n");
}

/** The last person message, in either the Responses `input` or the Chat `messages` shape. */
function lastUserText(body: Record<string, unknown>): string {
  const input = body.input;
  if (Array.isArray(input)) {
    for (let i = input.length - 1; i >= 0; i--) {
      const item = input[i] as Record<string, unknown>;
      if (item?.role === "user") return contentText(item.content);
    }
  }
  if (typeof input === "string") return input;
  const messages = body.messages;
  if (Array.isArray(messages)) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const item = messages[i] as Record<string, unknown>;
      if (item?.role === "user") return contentText(item.content);
    }
  }
  return "";
}

/**
 * The person's words, without the context block the app appends for the model.
 *
 * A turn reaches the provider as the typed message followed by
 * `[Context for this turn, not written by the person]` and the clock, the area and whatever else
 * the run needs. The scripts here match the person's message, and a matcher anchored at the end
 * (`crie uma tarefa …`) stopped matching the moment that block arrived. Cutting it is the harness's
 * job: the block is not something the person wrote, and no assertion here is about it.
 */
const CONTEXT_MARKER = "\n\n[Context for this turn, not written by the person]";

function personText(text: string): string {
  const at = text.indexOf(CONTEXT_MARKER);
  return (at >= 0 ? text.slice(0, at) : text).trim();
}

/** The tool result the app sent back after a tool call, when there is one. */
function lastToolOutput(body: Record<string, unknown>): string | null {
  const input = body.input;
  if (Array.isArray(input)) {
    for (let i = input.length - 1; i >= 0; i--) {
      const item = input[i] as Record<string, unknown>;
      if (item?.type === "function_call_output")
        return contentText(item.output).slice(0, 4000);
    }
  }
  const messages = body.messages;
  if (Array.isArray(messages)) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const item = messages[i] as Record<string, unknown>;
      if (item?.role === "tool")
        return contentText(item.content).slice(0, 4000);
      if (item?.role === "function")
        return contentText(item.content).slice(0, 4000);
    }
  }
  return null;
}

/**
 * The last tool result of THIS turn: one that arrives after the newest person message. A completed
 * turn leaves its tool result at the end of the transcript, and reading it as the current step made
 * a second ask skip its own navigation (#188).
 */
function lastToolOutputThisTurn(body: Record<string, unknown>): string | null {
  const input = body.input;
  if (Array.isArray(input)) {
    let lastUser = -1;
    for (let i = 0; i < input.length; i++) {
      const item = input[i] as Record<string, unknown>;
      if (item?.role === "user") lastUser = i;
    }
    for (let i = input.length - 1; i > lastUser; i--) {
      const item = input[i] as Record<string, unknown>;
      if (item?.type === "function_call_output")
        return contentText(item.output).slice(0, 4000);
    }
    return null;
  }
  const messages = body.messages;
  if (Array.isArray(messages)) {
    let lastUser = -1;
    for (let i = 0; i < messages.length; i++) {
      const item = messages[i] as Record<string, unknown>;
      if (item?.role === "user") lastUser = i;
    }
    for (let i = messages.length - 1; i > lastUser; i--) {
      const item = messages[i] as Record<string, unknown>;
      if (item?.role === "tool" || item?.role === "function")
        return contentText(item.content).slice(0, 4000);
    }
  }
  return null;
}

function toolsOf(body: Record<string, unknown>): Tool[] {
  const raw = body.tools;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const item = entry as Record<string, unknown>;
    if (item?.type !== "function") return [];
    const nested = item.function as Record<string, unknown> | undefined;
    const name = typeof item.name === "string" ? item.name : nested?.name;
    return typeof name === "string"
      ? [{ name, parameters: item.parameters ?? nested?.parameters }]
      : [];
  });
}

function pickTool(body: Record<string, unknown>, wanted: RegExp): Tool | null {
  return toolsOf(body).find((tool) => wanted.test(tool.name)) ?? null;
}

function pageUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s"'<>]+/i);
  return match ? match[0] : null;
}

/** How long the "Demore N segundos" script should hold the turn, capped so a test cannot hang. */
function slowWait(text: string): number | null {
  const match =
    text.match(/Demore\s+(\d+)\s+segundos/i) ??
    text.match(/Wait\s+(\d+)\s+seconds/i);
  if (!match) return null;
  return Math.min(30, Math.max(1, Number(match[1]))) * 1000;
}

/** What the model should do, before the shape is applied. */
type Step =
  | { kind: "text"; text: string }
  | { kind: "stream-text"; chunks: string[] }
  | { kind: "tool"; tool: Tool; args: Record<string, unknown> }
  | {
      kind: "reasoning-tool";
      reasoning: string[];
      tool: Tool;
      args: Record<string, unknown>;
    }
  | { kind: "missing-tool"; text: string };

function script(body: Record<string, unknown>): Step {
  const text = personText(lastUserText(body));
  const toolOutput =
    lastToolOutput(body) ??
    (/Handed to /.test(JSON.stringify(body)) ? "Handed to " : null);
  if (/Responda apenas com a palavra PONG|answer only with PONG/i.test(text))
    return { kind: "text", text: "PONG" };
  /*
   * #814: a tool and then a streamed answer, so a reload can land between the tool's result and the
   * answer's last words. The real path is the same: the model reads the board, then writes.
   */
  if (
    /consulte o quadro.{0,80}escreva aos poucos|escreva aos poucos.{0,80}consulte o quadro/i.test(
      text,
    )
  ) {
    if (toolOutput === null) {
      const tool = pickTool(body, /board_list/);
      return tool
        ? { kind: "tool", tool, args: {} }
        : {
            kind: "missing-tool",
            text: "Não há ferramenta de quadro neste pedido.",
          };
    }
    return {
      kind: "stream-text",
      chunks: [
        "Primeira parte do texto. ",
        "Segunda parte chegando. ",
        "Terceira parte no fim.",
      ],
    };
  }
  if (/escreva aos poucos|write slowly|em pedaços/i.test(text))
    return {
      kind: "stream-text",
      chunks: [
        "Primeira parte do texto. ",
        "Segunda parte chegando. ",
        "Terceira parte no fim.",
      ],
    };
  if (/Demore\s+\d+\s+segundos/i.test(text))
    return { kind: "text", text: "Pronto." };
  /*
   * ASKING A PERSON (#489). The tool's own name is what the server offers; the answer comes back
   * as a user turn quoting the question, so the script recognises that shape and closes the loop.
   */
  if (/in response to your question:[\s\S]*recife/i.test(text))
    return { kind: "text", text: "Anotado: Recife." };
  if (/pergunte (qual|a)|ask (me|them) (what|which)/i.test(text)) {
    const tool = pickTool(body, /ask_person/);
    return tool
      ? {
          kind: "tool",
          tool,
          args: {
            question: "Qual cidade devo usar no plano?",
            why: "A resposta muda o roteiro inteiro.",
          },
        }
      : { kind: "missing-tool", text: "Não há ferramenta de pergunta." };
  }
  const handoffTarget = text.match(/pe[cç]a ao\s+([^\s,]+)/i)?.[1];
  if (toolOutput !== null && /Handed to/i.test(toolOutput)) {
    if (/interrompa|interrupt/i.test(text)) {
      const tool = pickTool(body, /interrupt_agent|interrupt/i);
      return tool
        ? {
            kind: "tool",
            tool,
            args: {
              bot:
                handoffTarget ??
                toolOutput.match(/Handed to\s+([^.]+)/)?.[1] ??
                "",
            },
          }
        : { kind: "text", text: "Não há ferramenta de interrupção." };
    }
    return { kind: "text", text: "Entreguei a tarefa." };
  }
  if (toolOutput !== null && /Interrupted/i.test(toolOutput))
    return { kind: "text", text: "Interrompi o outro agente." };
  if (handoffTarget && /interrompa|interrupt/i.test(text)) {
    const tool = pickTool(body, /message_bot|ask_another_bot/i);
    return tool
      ? {
          kind: "tool",
          tool,
          args: {
            bot: handoffTarget,
            task: "Demore 10 segundos e então responda.",
          },
        }
      : { kind: "missing-tool", text: "Não há ferramenta de outro agente." };
  }
  if (handoffTarget) {
    const tool = pickTool(body, /message_bot|ask_another_bot/i);
    /*
     * A SLOW HOP WHEN ONE IS ASKED FOR, so a screen watching for it has something to watch: the
     * task travels to the other Bot's own run, where this fixture reads it again.
     */
    const slow = /demor/i.test(text);
    return tool
      ? {
          kind: "tool",
          tool,
          args: {
            bot: handoffTarget,
            task: slow
              ? "Demore 12 segundos e então responda."
              : "Responda apenas com a palavra PONG.",
            expecting: "Uma resposta com a palavra PONG.",
          },
        }
      : { kind: "missing-tool", text: "Não há ferramenta de outro agente." };
  }
  if (/\bPONG\b/.test(text)) return { kind: "text", text: "PONG" };
  /*
   * A private sign-in request on its own (#790). No navigation, so the browser panel does not open
   * over the conversation and the card is what the screen shows; the person still answers on the
   * card and the turn pauses there.
   */
  if (
    /peça o acesso|pedir o acesso|request the sign-in|ask for the sign-in/i.test(
      text,
    )
  ) {
    const url = pageUrl(text);
    const requestSignIn = pickTool(body, /computer_request_sign_in/);
    const output = lastToolOutputThisTurn(body);
    const english = /ask for the sign-in|request the sign-in/i.test(text);
    if (output !== null)
      return {
        kind: "text",
        text: /declined|did not|não autorizou/i.test(output)
          ? english
            ? "The person did not authorize the sign-in, so I did not open the page."
            : "A pessoa não autorizou o login, então não entrei na página."
          : english
            ? "The sign-in finished."
            : "Concluí o login.",
      };
    return requestSignIn && url
      ? {
          kind: "tool",
          tool: requestSignIn,
          args: { site: url, reason: "Ler o texto da página de teste." },
        }
      : { kind: "missing-tool", text: "Não há ferramenta de login." };
  }
  /*
   * SAVED LOGINS (#188, gap 8). The person asks the Bot to enter a page and read it. The script
   * walks the real path: open the page, ask for the sign-in (the turn pauses there), then open it
   * again and read what the page says. The answer only repeats ENTROU-OK when the page actually
   * shows it, so a refused sign-in cannot be mistaken for a success.
   */
  if (/entre na p[áa]gina|enter the page|sign in to/i.test(text)) {
    const url = pageUrl(text);
    /*
     * THE BOT'S OWN COMPUTER, not the app's browser pane: `browser_navigate` and the other browser
     * tools read the page somewhere else, and the private sign-in fill types into the computer's
     * page. Opening it there is what makes the two halves meet.
     */
    const navigate = pickTool(body, /^computer_navigate$/);
    const requestSignIn = pickTool(body, /computer_request_sign_in/);
    const output = lastToolOutputThisTurn(body);
    const say = (answered: string): Step => ({ kind: "text", text: answered });
    if (!output)
      return navigate && url
        ? { kind: "tool", tool: navigate, args: { url } }
        : { kind: "missing-tool", text: "Não há ferramenta de navegador." };
    if (/"signedIn":\s*true|Signed in to/.test(output)) {
      // The inside page, not the form again: `/` is always the login.
      const inside = url ? new URL("/entrou", url).toString() : null;
      return navigate && inside
        ? { kind: "tool", tool: navigate, args: { url: inside } }
        : { kind: "missing-tool", text: "Não há ferramenta de navegador." };
    }
    if (/"signedIn":\s*false|did not complete/.test(output))
      return say("A pessoa não autorizou o login, então não entrei na página.");
    if (/ENTROU-OK/.test(output)) return say("Li a página: ENTROU-OK.");
    return requestSignIn && url
      ? {
          kind: "tool",
          tool: requestSignIn,
          args: { site: url, reason: "Ler o texto da página de teste." },
        }
      : { kind: "missing-tool", text: "Não há ferramenta de login." };
  }
  if (toolOutput !== null && /crie uma tarefa/i.test(text))
    return { kind: "text", text: "Criei a tarefa no quadro." };
  if (toolOutput !== null) {
    // A browser step answers with the page it opened; that page is source 1 for the answer.
    try {
      const page = JSON.parse(toolOutput) as { url?: unknown; title?: unknown };
      if (typeof page.url === "string" && typeof page.title === "string")
        return {
          kind: "text",
          text: "Encontrei a informação na página. [1]",
        };
    } catch {
      // Not JSON: a command's output, below.
    }
    return { kind: "text", text: `Resultado do comando:\n${toolOutput}` };
  }
  if (/rode\s+pwd|run\s+pwd|execute\s+pwd/i.test(text)) {
    const tool = pickTool(body, /computer_run_command|run_command|command/i);
    return tool
      ? { kind: "tool", tool, args: { command: "pwd" } }
      : {
          kind: "missing-tool",
          text: "Não há ferramenta de comando neste pedido.",
        };
  }
  if (/raciocine|reasoning/i.test(text)) {
    const tool = pickTool(body, /computer_navigate|browser|navigate/i);
    const url = pageUrl(text);
    if (tool && url)
      return {
        kind: "reasoning-tool",
        reasoning: [
          "Verificando a página\nA página foi aberta para servir de fonte para a resposta.",
          "Ligando a fonte à resposta\nO título e o endereço da página viram o cartão 1.",
        ],
        tool,
        args: { url },
      };
  }
  if (/abra\s+a\s+p[áa]gina|open\s+the\s+page/i.test(text)) {
    const tool = pickTool(body, /browser|navigate|open_url/i);
    const url = pageUrl(text);
    return tool && url
      ? { kind: "tool", tool, args: { url } }
      : {
          kind: "missing-tool",
          text: url
            ? "Não há ferramenta de navegador neste pedido."
            : "Não há URL na mensagem.",
        };
  }
  const taskCreate = text.match(
    /crie uma tarefa (.+?) para (?:a |o )?([^,]+?)(?: com prazo (.+))?$/i,
  );
  if (taskCreate) {
    const tool = pickTool(body, /board_create|create_card/);
    if (tool) {
      const [, title, assignee, due] = taskCreate;
      return {
        kind: "tool",
        tool,
        args: {
          title: title?.trim() || "Tarefa",
          assignee: assignee?.trim(),
          ...(/sexta|friday/i.test(due ?? "") ? { dueOn: nextFriday() } : {}),
        },
      };
    }
    return { kind: "missing-tool", text: "Não há ferramenta de quadro." };
  }
  if (/responda\s+longo|answer\s+long/i.test(text))
    return {
      kind: "text",
      text: "Esta é uma resposta longa do modelo falso, escrita para ocupar várias linhas na conversa. Ela serve para conferir a largura da mensagem do agente: o texto deve parar antes da borda direita, deixando a faixa onde ficam as mensagens da pessoa, para que os dois lados da conversa fiquem claramente separados no computador e no celular.",
    };
  if (/diga\s+oi|say\s+hi/i.test(text))
    return { kind: "text", text: "Oi! Sou o modelo falso do e2e." };
  return { kind: "text", text: "Oi! Sou o modelo falso do e2e." };
}

/** Next Friday, as the board's date field wants it. */
function nextFriday(): string {
  const date = new Date();
  const delta = (5 - date.getDay() + 7) % 7 || 7;
  date.setDate(date.getDate() + delta);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * A tool call id unique to the response that carries it.
 *
 * The transcript pairs a call with its result by this id. A fixed id made every tool call in a
 * conversation the same call, so a second hop's result replaced the first's and only one marker
 * could be drawn. The fake model had one tool call per conversation until the handoff test asked
 * for two.
 */
let callSequence = 0;

function nextCallId(): string {
  callSequence += 1;
  return `call_fake_${callSequence}`;
}

/**
 * A text message id unique to the response that carries it (#481).
 *
 * A fixed id made every answer in a conversation the same message: the screen kept one row and
 * joined consecutive answers into it. That is invisible in a one-answer test, but it puts the
 * answer to a reaction BEFORE the person's emoji and leaves no "old answer" to react to, which are
 * exactly the cases #481 is about. The same reason the tool call id above is unique.
 */
let textSequence = 0;

function nextTextId(): string {
  textSequence += 1;
  return `msg_fake_${textSequence}`;
}

function responseBase(model: string) {
  return {
    id: "resp_fake",
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    model,
    status: "completed",
    error: null,
    incomplete_details: null,
    instructions: null,
    max_output_tokens: null,
    parallel_tool_calls: true,
    previous_response_id: null,
    reasoning: null,
    store: false,
    temperature: 0,
    text: { format: { type: "text" } },
    tool_choice: "auto",
    tools: [],
    top_p: 1,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      total_tokens: 2,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  };
}

/**
 * A text answer in pieces, with a pause between them. This is the only way to prove the second
 * device receives text BEFORE the turn is over; the ordinary delayed answer sends it all at once.
 */
function streamedResponsesBody(
  chunks: string[],
  model: string,
): ReadableStream<Uint8Array> {
  const base = responseBase(model);
  const textId = nextTextId();
  const text = chunks.join("");
  const item = {
    id: textId,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text, annotations: [] }],
  };
  const created = { ...base, status: "in_progress", output: [] };
  const events: string[] = [
    sse("response.created", {
      type: "response.created",
      sequence_number: 0,
      response: created,
    }),
    sse("response.output_item.added", {
      type: "response.output_item.added",
      sequence_number: 1,
      output_index: 0,
      item: { ...item, status: "in_progress", content: [] },
    }),
    ...chunks.map((delta, index) =>
      sse("response.output_text.delta", {
        type: "response.output_text.delta",
        sequence_number: 2 + index,
        output_index: 0,
        content_index: 0,
        item_id: textId,
        delta,
        logprobs: [],
      }),
    ),
    sse("response.output_item.done", {
      type: "response.output_item.done",
      sequence_number: 2 + chunks.length,
      output_index: 0,
      item,
    }),
    sse("response.completed", {
      type: "response.completed",
      sequence_number: 3 + chunks.length,
      response: { ...base, output: [item] },
    }),
    "data: [DONE]\n\n",
  ];
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      await Bun.sleep(600);
      for (let index = 0; index < events.length; index++) {
        const event = events[index] ?? "";
        controller.enqueue(encoder.encode(`${event}\n\n`));
        // A pause between text pieces, not between the bookkeeping frames.
        if (event.includes('"response.output_text.delta"'))
          await Bun.sleep(900);
      }
      controller.close();
    },
  });
}

function responsesBody(step: Step, model: string): string {
  const callId = nextCallId();
  const base = responseBase(model);
  if (step.kind === "stream-text") return "";

  if (step.kind === "reasoning-tool") {
    const reasoning = step.reasoning.join("\n\n");
    const args = JSON.stringify(step.args);
    const reasoningItem = {
      id: "rs_fake_1",
      type: "reasoning",
      summary: [{ type: "summary_text", text: reasoning }],
    };
    const callItem = {
      id: `fc_${callId}`,
      type: "function_call",
      status: "completed",
      call_id: callId,
      name: step.tool.name,
      arguments: args,
    };
    const created = { ...base, status: "in_progress", output: [] };
    return [
      sse("response.created", {
        type: "response.created",
        sequence_number: 0,
        response: created,
      }),
      sse("response.output_item.added", {
        type: "response.output_item.added",
        sequence_number: 1,
        output_index: 0,
        item: { id: "rs_fake_1", type: "reasoning", summary: [] },
      }),
      sse("response.reasoning_summary_part.added", {
        type: "response.reasoning_summary_part.added",
        sequence_number: 2,
        output_index: 0,
        summary_index: 0,
        item_id: "rs_fake_1",
        part: { type: "summary_text", text: "" },
      }),
      sse("response.reasoning_summary_text.delta", {
        type: "response.reasoning_summary_text.delta",
        sequence_number: 3,
        output_index: 0,
        summary_index: 0,
        item_id: "rs_fake_1",
        delta: reasoning,
      }),
      sse("response.reasoning_summary_part.done", {
        type: "response.reasoning_summary_part.done",
        sequence_number: 4,
        output_index: 0,
        summary_index: 0,
        item_id: "rs_fake_1",
        part: { type: "summary_text", text: reasoning },
      }),
      sse("response.output_item.done", {
        type: "response.output_item.done",
        sequence_number: 5,
        output_index: 0,
        item: reasoningItem,
      }),
      sse("response.output_item.added", {
        type: "response.output_item.added",
        sequence_number: 6,
        output_index: 1,
        item: { ...callItem, status: "in_progress", arguments: "" },
      }),
      sse("response.function_call_arguments.delta", {
        type: "response.function_call_arguments.delta",
        sequence_number: 7,
        output_index: 1,
        item_id: `fc_${callId}`,
        delta: args,
      }),
      sse("response.output_item.done", {
        type: "response.output_item.done",
        sequence_number: 8,
        output_index: 1,
        item: callItem,
      }),
      sse("response.completed", {
        type: "response.completed",
        sequence_number: 9,
        response: { ...base, output: [reasoningItem, callItem] },
      }),
      "data: [DONE]\n\n",
    ].join("");
  }
  if (step.kind === "tool") {
    const args = JSON.stringify(step.args);
    const item = {
      id: `fc_${callId}`,
      type: "function_call",
      status: "completed",
      call_id: callId,
      name: step.tool.name,
      arguments: args,
    };
    const created = { ...base, status: "in_progress", output: [] };
    const added = {
      ...item,
      status: "in_progress",
      arguments: "",
    };
    return [
      sse("response.created", {
        type: "response.created",
        sequence_number: 0,
        response: created,
      }),
      sse("response.output_item.added", {
        type: "response.output_item.added",
        sequence_number: 1,
        output_index: 0,
        item: added,
      }),
      sse("response.function_call_arguments.delta", {
        type: "response.function_call_arguments.delta",
        sequence_number: 2,
        output_index: 0,
        item_id: `fc_${callId}`,
        delta: args,
      }),
      sse("response.output_item.done", {
        type: "response.output_item.done",
        sequence_number: 3,
        output_index: 0,
        item,
      }),
      sse("response.completed", {
        type: "response.completed",
        sequence_number: 4,
        response: { ...base, output: [item] },
      }),
      "data: [DONE]\n\n",
    ].join("");
  }
  const text = step.text;
  const textId = nextTextId();
  const item = {
    id: textId,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text, annotations: [] }],
  };
  const created = { ...base, status: "in_progress", output: [] };
  return [
    sse("response.created", {
      type: "response.created",
      sequence_number: 0,
      response: created,
    }),
    sse("response.output_item.added", {
      type: "response.output_item.added",
      sequence_number: 1,
      output_index: 0,
      item: { ...item, status: "in_progress", content: [] },
    }),
    sse("response.output_text.delta", {
      type: "response.output_text.delta",
      sequence_number: 2,
      output_index: 0,
      content_index: 0,
      item_id: textId,
      delta: text,
      logprobs: [],
    }),
    sse("response.output_item.done", {
      type: "response.output_item.done",
      sequence_number: 3,
      output_index: 0,
      item,
    }),
    sse("response.completed", {
      type: "response.completed",
      sequence_number: 4,
      response: { ...base, output: [item] },
    }),
    "data: [DONE]\n\n",
  ].join("");
}

function chatBody(step: Step, model: string): string {
  const id = "chatcmpl-fake";
  const created = Math.floor(Date.now() / 1000);
  if (step.kind === "tool" || step.kind === "reasoning-tool") {
    const callId = nextCallId();
    const args = JSON.stringify(step.args);
    return [
      `data: ${JSON.stringify({
        id,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: callId,
                  type: "function",
                  function: { name: step.tool.name, arguments: args },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      })}\n\n`,
      `data: ${JSON.stringify({
        id,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      })}\n\n`,
      "data: [DONE]\n\n",
    ].join("");
  }
  const text = step.text;
  return [
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: text },
          finish_reason: null,
        },
      ],
    })}\n\n`,
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
}

/** The reasoning script's SSE, one event at a time, with a pause before the tool call. */
function slowResponse(text: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      for (const event of text.split("\n\n")) {
        if (!event) continue;
        if (
          event.includes('"response.output_item.added"') &&
          event.includes('"output_index":1')
        )
          await Bun.sleep(5_000);
        controller.enqueue(encoder.encode(`${event}\n\n`));
        await Bun.sleep(120);
      }
      controller.close();
    },
  });
}

export function startFakeModel(port = 0): FakeModel {
  const requests: RecordedRequest[] = [];
  const model = "gpt-6-luna";

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/requests") {
        return Response.json({ requests });
      }
      if (request.method === "POST" && url.pathname === "/reset") {
        requests.length = 0;
        return Response.json({ ok: true });
      }
      if (request.method === "GET" && url.pathname.endsWith("/models")) {
        return Response.json({
          object: "list",
          data: [
            { id: model, object: "model", created: 0, owned_by: "fake" },
            {
              id: "gpt-6-astra",
              object: "model",
              created: 0,
              owned_by: "fake",
            },
          ],
        });
      }
      if (request.method !== "POST")
        return new Response("not found", { status: 404 });
      /*
       * The account proxy compresses a Codex body with zstd, as Hermes' own client does, and says
       * so in `content-encoding`. Reading it as JSON directly would fail and the fake would answer
       * 400 for the wrong reason, hiding the `store` it is here to check.
       */
      const encoding = request.headers.get("content-encoding")?.toLowerCase();
      const raw = new Uint8Array(await request.arrayBuffer());
      let body: Record<string, unknown> = {};
      try {
        const bytes = encoding === "zstd" ? Bun.zstdDecompressSync(raw) : raw;
        body = JSON.parse(new TextDecoder().decode(bytes)) as Record<
          string,
          unknown
        >;
      } catch {
        body = {};
      }
      requests.push({ path: url.pathname, body, at: Date.now() });

      /*
       * A MODEL OUTSIDE THE PLAN (#381 R03). The real provider answers a 403 whose body names the
       * plan; the fixture answers the same here for the one model the listing advertises as
       * refused, so the screen path can be measured without a paid account. The id is deliberately
       * the one the #379 report used.
       */
      if (body.model === "gpt-6-astra")
        return Response.json(
          {
            type: "permission_error",
            message:
              "MODEL_NOT_IN_PLAN: GPT-6 Astra available in Provider and above plans or extra on demand usage",
          },
          { status: 403 },
        );

      if (url.pathname.endsWith("/responses")) {
        if (/falhe agora|fail now/i.test(personText(lastUserText(body))))
          return Response.json(
            { error: "O modelo falso falhou de propósito." },
            { status: 500 },
          );
        /*
         * The strict body is the ChatGPT plan's rule (#196). A run that points the built-in Bots at
         * this fake through the installation key does not send `store`, and is refused by a rule
         * that is not about it; `E2E_FAKE_MODEL_PLAN_STRICT=0` turns the check off for those runs.
         */
        if (
          body.store !== false &&
          process.env.E2E_FAKE_MODEL_PLAN_STRICT !== "0"
        ) {
          return Response.json(
            { detail: "Store must be set to false" },
            { status: 400 },
          );
        }
        const wait = slowWait(personText(lastUserText(body)));
        if (wait !== null) await Bun.sleep(wait);
        /*
         * HOLD THE ANSWER AFTER A TOOL RESULT (#700). The work line's step number lives only while
         * the turn is between the call and its first written words; a fixture that answers in the
         * same tick gives a test nothing to observe. Three seconds is the waiting a real tool
         * spends, not a longer product.
         */
        if (
          lastToolOutput(body) !== null &&
          /raciocine|reasoning/i.test(personText(lastUserText(body)))
        )
          await Bun.sleep(3_000);
        const step = script(body);
        if (step.kind === "stream-text")
          return new Response(streamedResponsesBody(step.chunks, model), {
            headers: { "content-type": "text/event-stream" },
          });
        const text = responsesBody(step, model);
        return new Response(
          step.kind === "reasoning-tool" ? slowResponse(text) : text,
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      if (url.pathname.endsWith("/chat/completions")) {
        const wait = slowWait(personText(lastUserText(body)));
        if (wait !== null) await Bun.sleep(wait);
        const step = script(body);
        return new Response(chatBody(step, model), {
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });

  return {
    port: server.port ?? 0,
    url: `http://127.0.0.1:${server.port}`,
    requests,
    reset: () => {
      requests.length = 0;
    },
    stop: () => server.stop(true),
  };
}

if (import.meta.main) {
  const port = Number(process.env.E2E_FAKE_MODEL_PORT ?? "0");
  const fake = startFakeModel(port);
  console.log(
    JSON.stringify({
      type: "fake-model-ready",
      port: fake.port,
      url: fake.url,
    }),
  );
}
