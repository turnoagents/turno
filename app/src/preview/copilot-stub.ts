import { useRef } from "react";

// Everything else from the real package; the hook below shadows its namesake.
export * from "copilotkit-real-v2";

/**
 * The composer's attachment hook, without CopilotKit's client.
 *
 * The preview never uploads a file: it has no channel and no server. The composer asks the hook
 * unconditionally, so this returns the same disabled shape an app screen with nowhere to upload
 * gets, keeping the real composer and dropping the whole CopilotKit runtime from the iframe.
 */
export function useAttachments() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  return {
    attachments: [],
    enabled: false,
    fileInputRef,
    processFiles: async () => [],
    handleDragOver: () => undefined,
    handleDragLeave: () => undefined,
    removeAttachment: () => undefined,
  };
}
