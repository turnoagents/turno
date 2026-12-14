import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { tryClient } from "@/lib/client";
import {
  type LibraryFolder,
  libraryErrorText,
  libraryKeys,
  libraryRequest,
} from "./queries";

/**
 * The Library's writes: the personal folders and where a file sits. Every one invalidates the
 * whole library, because a folder count, the grid's list and the folder rail read the same change
 * from three different queries.
 */
function invalidate(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: libraryKeys.all });
}

export function createLibraryFolderMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: { name: string; parentId: string | null }) => {
      try {
        const body = await libraryRequest<{ folder: LibraryFolder }>(
          "/api/library/folders",
          { method: "POST", body: input },
        );
        return body.folder;
      } catch (error) {
        throw new Error(
          libraryErrorText(error, "Couldn't create that folder."),
        );
      }
    },
    onSuccess: () => invalidate(queryClient),
  });
}

export function updateLibraryFolderMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: {
      id: string;
      name?: string;
      parentId?: string | null;
    }) => {
      try {
        const body = await libraryRequest<{ folder: LibraryFolder }>(
          `/api/library/folders/${encodeURIComponent(input.id)}`,
          {
            method: "PATCH",
            body: {
              ...(input.name !== undefined ? { name: input.name } : {}),
              ...(input.parentId !== undefined
                ? { parentId: input.parentId }
                : {}),
            },
          },
        );
        return body.folder;
      } catch (error) {
        throw new Error(
          libraryErrorText(error, "Couldn't change that folder."),
        );
      }
    },
    onSuccess: () => invalidate(queryClient),
  });
}

export function deleteLibraryFolderMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (id: string) => {
      const response = await tryClient(
        `/api/library/folders/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => undefined);
        throw new Error(
          libraryErrorText(
            Object.assign(new Error("library"), { body }),
            "Couldn't delete that folder.",
          ),
        );
      }
    },
    onSuccess: () => invalidate(queryClient),
  });
}

export function moveLibraryFileMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: { id: string; folderId: string | null }) => {
      try {
        return await libraryRequest<{
          folder: { id: string; name: string } | null;
        }>(`/api/library/files/${encodeURIComponent(input.id)}/folder`, {
          method: "PUT",
          body: { folderId: input.folderId },
        });
      } catch (error) {
        throw new Error(libraryErrorText(error, "Couldn't move that file."));
      }
    },
    onSuccess: () => invalidate(queryClient),
  });
}
