import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { agentKeys } from "@/lib/agents/queries";
import {
  addDriveToKnowledgeBase,
  createKnowledgeBase,
  deleteKnowledgeBase,
  deleteKnowledgeDocument,
  fetchKnowledgeBase,
  renameKnowledgeBase,
  reindexKnowledgeBase,
  reprocessKnowledgeDocument,
  setAgentKnowledgeBases,
  uploadKnowledgeDocument,
  type CreateKnowledgeBaseInput,
  type RenameKnowledgeBaseInput,
} from "./client";
import { knowledgeKeys } from "./queries";
import type { KnowledgeBase, KnowledgeDriveRequest } from "./types";

/**
 * The writes of the Knowledge screen. Every one invalidates the read that shows its result, and
 * nothing is patched by hand: the server owns the counts, the status and the queue, so a second
 * copy in the cache would disagree the moment the worker moved.
 */

const invalidateKnowledge = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: knowledgeKeys.all });

const invalidateBase = (queryClient: QueryClient, baseId: string) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: knowledgeKeys.bases() }),
    queryClient.invalidateQueries({ queryKey: knowledgeKeys.base(baseId) }),
    queryClient.invalidateQueries({
      queryKey: knowledgeKeys.baseDocuments(baseId),
    }),
  ]);

export function createKnowledgeBaseMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (input: CreateKnowledgeBaseInput) => createKnowledgeBase(input),
    onSuccess: () => invalidateKnowledge(queryClient),
  });
}

export function renameKnowledgeBaseMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (input: {
      baseId: string;
      changes: RenameKnowledgeBaseInput;
    }) => renameKnowledgeBase(input.baseId, input.changes),
    onSuccess: (_base, { baseId }) => invalidateBase(queryClient, baseId),
  });
}

export function deleteKnowledgeBaseMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (baseId: string) => deleteKnowledgeBase(baseId),
    onSuccess: () => invalidateKnowledge(queryClient),
  });
}

export type UploadKnowledgeDocumentVariables = {
  baseId: string;
  file: File;
  /** 0 to 1, for the progress bar the screen draws while the bytes leave. */
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
};

export function uploadKnowledgeDocumentMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: ({
      baseId,
      file,
      onProgress,
      signal,
    }: UploadKnowledgeDocumentVariables) =>
      uploadKnowledgeDocument(baseId, file, { onProgress, signal }),
    onSuccess: (_document, { baseId }) => invalidateBase(queryClient, baseId),
  });
}

export function importDriveKnowledgeMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (input: { baseId: string; drive: KnowledgeDriveRequest }) =>
      addDriveToKnowledgeBase(input.baseId, input.drive),
    onSuccess: (_result, { baseId }) => invalidateBase(queryClient, baseId),
  });
}

export function reindexKnowledgeBaseMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (input: {
      baseId: string;
      provider?: string;
      model?: string;
    }) =>
      reindexKnowledgeBase(
        input.baseId,
        input.provider && input.model
          ? { provider: input.provider, model: input.model }
          : undefined,
      ),
    onSuccess: (_queued, { baseId }) => invalidateBase(queryClient, baseId),
  });
}

export function reprocessKnowledgeDocumentMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (input: { baseId: string; documentId: string }) =>
      reprocessKnowledgeDocument(input.documentId),
    onSuccess: (_document, { baseId, documentId }) =>
      Promise.all([
        invalidateBase(queryClient, baseId),
        queryClient.invalidateQueries({
          queryKey: knowledgeKeys.document(documentId),
        }),
      ]),
  });
}

export function deleteKnowledgeDocumentMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (input: { baseId: string; documentId: string }) =>
      deleteKnowledgeDocument(input.documentId),
    onSuccess: (_result, { baseId, documentId }) => {
      queryClient.removeQueries({
        queryKey: knowledgeKeys.document(documentId),
      });
      return invalidateBase(queryClient, baseId);
    },
  });
}

/**
 * A company grant: the bases the person may attach, and the agent's own page must refetch so its
 * Knowledge row reflects the new set. Personal bases cannot be attached, and the server now lets
 * only an administrator write it.
 */
export function setAgentKnowledgeBasesMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (input: { agentId: string; baseIds: string[] }) =>
      setAgentKnowledgeBases(input.agentId, input.baseIds),
    onSuccess: (_baseIds, { agentId }) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: knowledgeKeys.agentBases(agentId),
        }),
        queryClient.invalidateQueries({ queryKey: agentKeys.all }),
      ]),
  });
}

/** Kept for the screen's "try the page again" action after a failed read. */
export function refreshKnowledgeBase(
  queryClient: QueryClient,
  baseId: string,
): Promise<KnowledgeBase> {
  return queryClient.fetchQuery({
    queryKey: knowledgeKeys.base(baseId),
    queryFn: () => fetchKnowledgeBase(baseId),
    staleTime: 0,
  });
}
