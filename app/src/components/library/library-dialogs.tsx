import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  createLibraryFolderMutationOptions,
  deleteLibraryFolderMutationOptions,
  moveLibraryFileMutationOptions,
  updateLibraryFolderMutationOptions,
} from "@/lib/library/mutations";
import type { LibraryFile, LibraryFolder } from "@/lib/library/queries";
import { queryClient } from "@/query-client";

const NO_FOLDER = "__root__";

/** Create a personal folder, or rename one; the server owns uniqueness and depth. */
export function FolderNameDialog({
  folder,
  onClose,
  onCreated,
  parentId,
}: {
  /** Present when renaming; absent when creating. */
  folder?: LibraryFolder | null;
  parentId?: string | null;
  onClose: () => void;
  /** The folder the server made, for a caller that puts something in it next. */
  onCreated?: (folder: LibraryFolder) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [name, setName] = useState(folder?.name ?? "");
  const create = useMutation(createLibraryFolderMutationOptions(queryClient));
  const rename = useMutation(updateLibraryFolderMutationOptions(queryClient));
  const pending = create.isPending || rename.isPending;
  const error = create.error ?? rename.error;
  const submit = () => {
    const value = name.trim();
    if (!value || pending) return;
    if (folder)
      rename.mutate({ id: folder.id, name: value }, { onSuccess: onClose });
    else
      create.mutate(
        { name: value, parentId: parentId ?? null },
        {
          onSuccess: (created) => {
            onClose();
            onCreated?.(created);
          },
        },
      );
  };
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {folder ? t("Rename folder") : t("New folder")}
          </DialogTitle>
          <DialogDescription>
            {t("Folders are yours; nobody else sees them.")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field>
            <FieldLabel htmlFor={id}>{t("Folder name")}</FieldLabel>
            <Input
              autoFocus
              id={id}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") submit();
              }}
              value={name}
            />
          </Field>
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button
            disabled={pending}
            onClick={onClose}
            type="button"
            variant="outline"
          >
            {t("Cancel")}
          </Button>
          <Button
            disabled={pending || !name.trim()}
            onClick={submit}
            type="button"
          >
            {folder ? t("Rename") : t("Create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Move a folder under another, or back to the top level. */
export function FolderMoveDialog({
  folder,
  folders,
  onClose,
}: {
  folder: LibraryFolder;
  folders: readonly LibraryFolder[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [parentId, setParentId] = useState(folder.parentId ?? NO_FOLDER);
  const move = useMutation(updateLibraryFolderMutationOptions(queryClient));
  const choices = folders.filter((item) => item.id !== folder.id);
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && !move.isPending) onClose();
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Move folder")}</DialogTitle>
          <DialogDescription>
            {t("Choose where “{{name}}” sits.", { name: folder.name })}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Select
            onValueChange={(value) => setParentId(String(value))}
            value={parentId}
          >
            <SelectTrigger aria-label={t("Folder")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_FOLDER}>{t("Top level")}</SelectItem>
              {choices.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {move.error ? (
            <p className="text-destructive text-sm" role="alert">
              {move.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button
            disabled={move.isPending}
            onClick={onClose}
            type="button"
            variant="outline"
          >
            {t("Cancel")}
          </Button>
          <Button
            disabled={move.isPending}
            onClick={() =>
              move.mutate(
                {
                  id: folder.id,
                  parentId: parentId === NO_FOLDER ? null : parentId,
                },
                { onSuccess: onClose },
              )
            }
            type="button"
          >
            {t("Move")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Put a file in one of the person's folders, or back at the root. */
export function LibraryMoveFileDialog({
  file,
  folders,
  onClose,
}: {
  file: LibraryFile;
  folders: readonly LibraryFolder[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [folderId, setFolderId] = useState(file.folder?.id ?? NO_FOLDER);
  const move = useMutation(moveLibraryFileMutationOptions(queryClient));
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && !move.isPending) onClose();
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Move to folder")}</DialogTitle>
          <DialogDescription className="truncate">
            {file.name}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Select
            onValueChange={(value) => setFolderId(String(value))}
            value={folderId}
          >
            <SelectTrigger aria-label={t("Folder")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_FOLDER}>{t("No folder")}</SelectItem>
              {folders.map((folder) => (
                <SelectItem key={folder.id} value={folder.id}>
                  {folder.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {move.error ? (
            <p className="text-destructive text-sm" role="alert">
              {move.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button
            disabled={move.isPending}
            onClick={onClose}
            type="button"
            variant="outline"
          >
            {t("Cancel")}
          </Button>
          <Button
            disabled={move.isPending}
            onClick={() =>
              move.mutate(
                {
                  id: file.id,
                  folderId: folderId === NO_FOLDER ? null : folderId,
                },
                { onSuccess: onClose },
              )
            }
            type="button"
          >
            {t("Move")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Deleting a folder never deletes a file: the server returns them to the root. */
export function DeleteFolderDialog({
  folder,
  onClose,
  onDeleted,
}: {
  folder: LibraryFolder;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const { t } = useTranslation();
  const remove = useMutation(deleteLibraryFolderMutationOptions(queryClient));
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && !remove.isPending) onClose();
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Delete folder")}</DialogTitle>
          <DialogDescription>
            {t(
              "Delete “{{name}}” and its subfolders? The files inside stay in the library and return to no folder.",
              { name: folder.name },
            )}
          </DialogDescription>
        </DialogHeader>
        {remove.error ? (
          <DialogBody>
            <p className="text-destructive text-sm" role="alert">
              {remove.error.message}
            </p>
          </DialogBody>
        ) : null}
        <DialogFooter>
          <Button
            disabled={remove.isPending}
            onClick={onClose}
            type="button"
            variant="outline"
          >
            {t("Cancel")}
          </Button>
          <Button
            disabled={remove.isPending}
            onClick={() =>
              remove.mutate(folder.id, {
                onSuccess: () => {
                  onDeleted?.();
                  onClose();
                },
              })
            }
            type="button"
            variant="destructive"
          >
            {t("Delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
