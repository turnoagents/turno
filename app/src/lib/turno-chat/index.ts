/**
 * The one place in `app/` that imports the chat library (`@copilotkit/*`).
 *
 * The rest of the app takes the chat client, hooks and types from here, under Turno's own names.
 * Generative UI has its own file, `./generative-ui`, as the library gives it its own entry: it carries
 * heavy optional pieces (maps, charts) that a screen which only wants the chat must not load.
 *
 * This file only re-exports: no logic, no behaviour of its own. The names that carry the library's
 * brand are renamed (`CopilotKitProvider` is `TurnoChatProvider`); the names that already describe
 * the protocol (`useAgent`, `useFrontendTool`, `AbstractAgent`, `EventType`, ...) keep their name.
 *
 * Importing `@copilotkit/*` anywhere else is refused by Biome (`noRestrictedImports`, biome.json)
 * and by `app/tests/turno-chat-adapter.test.ts`, except for the files listed there. The list can
 * only shrink; phase 2 of #477 empties it.
 *
 * Keep the attribution: the packages are MIT-licensed, and `LICENSE-MIT-COPILOTKIT`, `NOTICE` and
 * the "Ported from CopilotKit/OpenBot (MIT)" comments stay as they are.
 */

// Client, context and chat surface.
// Agents, events and attachments (protocol names, kept).
export {
  AbstractAgent,
  type Attachment,
  type AttachmentsConfig,
  type BaseEvent,
  CopilotChat as TurnoChat,
  CopilotChatAssistantMessage as TurnoChatAssistantMessage,
  type CopilotChatAssistantMessageProps as TurnoChatAssistantMessageProps,
  CopilotChatConfigurationProvider as TurnoChatConfigurationProvider,
  CopilotChatMessageView as TurnoChatMessageView,
  CopilotChatSuggestionView as TurnoChatSuggestionView,
  type CopilotChatSuggestionViewProps as TurnoChatSuggestionViewProps,
  CopilotKitProvider as TurnoChatProvider,
  type CopilotKitProviderProps as TurnoChatProviderProps,
  EventType,
  type FrontendToolHandlerContext,
  HttpAgent,
  type Interrupt,
  type Message,
  OpenGenerativeUIActivityRenderer,
  type ReactFrontendTool,
  type RunAgentInput,
  UseAgentUpdate,
  useAgent,
  useAttachments,
  useCopilotChatConfiguration as useTurnoChatConfiguration,
  useCopilotKit as useTurnoChat,
  useFrontendTool,
  useHumanInTheLoop,
  useInterrupt,
  useRenderActivityMessage,
  useRenderTool,
  useRenderToolCall,
} from "@copilotkit/react-core/v2";
export { CopilotKitContext as TurnoChatContext } from "@copilotkit/react-core/v2/context";
