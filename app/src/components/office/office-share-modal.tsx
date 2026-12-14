import {
  IconCheck,
  IconChevronDown,
  IconLink,
  IconRobot,
  IconTable,
  IconUsers,
  IconX,
} from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { channelListQueryOptions } from "@/lib/channels/queries";
import {
  useOfficeShares,
  useRemoveOfficeShare,
  useShareOfficeDocument,
} from "@/lib/office/queries";
import type { OfficePermission, OfficeShareEntry } from "@/lib/office/view";
import { peopleListQueryOptions } from "@/lib/people/queries";
import { projectListQueryOptions } from "@/lib/projects/queries";
import { cn } from "@/lib/utils";

interface ShareCandidate {
  key: string;
  principalType: "person" | "project" | "channel";
  principalId: string;
  label: string;
  subtitle: string;
  isAgent?: boolean;
}

export interface OfficeShareModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  docId: string;
  fileName: string;
  currentUserId?: string;
  currentUserName?: string;
  currentUserEmail?: string;
  permission: OfficePermission;
}

/**
 * Centered Share Modal (#359) matching
 * `figma/codigo/compartilhar-arquivo-1440-claro-pt.figma.txt`.
 */
export function OfficeShareModal({
  open,
  onOpenChange,
  docId,
  fileName,
  currentUserId,
  currentUserName,
  currentUserEmail,
  permission,
}: OfficeShareModalProps) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const [copied, setCopied] = useState(false);

  const sharesQuery = useOfficeShares(docId, open);
  const shareMutation = useShareOfficeDocument(docId);
  const removeMutation = useRemoveOfficeShare(docId);

  const searchTrimmed = search.trim();

  // Existing app queries for people, agents, projects, and conversations.
  const peopleQuery = useInfiniteQuery({
    ...peopleListQueryOptions(searchTrimmed),
    enabled: open,
    retry: false,
  });
  const agentsQuery = useQuery({
    ...agentListQueryOptions(),
    enabled: open,
    retry: false,
  });
  const projectsQuery = useQuery({
    ...projectListQueryOptions(),
    enabled: open,
    retry: false,
  });
  const channelsQuery = useInfiniteQuery({
    ...channelListQueryOptions(),
    enabled: open,
    retry: false,
  });

  const shares = sharesQuery.data?.shares ?? [];
  const ownerId = sharesQuery.data?.ownerId;
  const canManage =
    sharesQuery.data?.canManage ??
    (permission === "owner" || permission === "edit");

  const existingKeys = useMemo(() => {
    const set = new Set<string>();
    if (ownerId) set.add(`person:${ownerId}`);
    for (const s of shares) {
      const normalized =
        s.scopeType === "project" || s.scopeType === "channel"
          ? s.scopeType
          : "person";
      set.add(`${normalized}:${s.scopeId}`);
    }
    return set;
  }, [ownerId, shares]);

  const candidates = useMemo<ShareCandidate[]>(() => {
    const q = searchTrimmed.toLowerCase();
    if (!q) return [];
    const results: ShareCandidate[] = [];

    const people = peopleQuery.data?.pages.flatMap((page) => page.people) ?? [];
    for (const person of people) {
      const name = person.name || person.email;
      if (
        !name.toLowerCase().includes(q) &&
        !person.email.toLowerCase().includes(q)
      ) {
        continue;
      }
      const key = `person:${person.id}`;
      if (existingKeys.has(key)) continue;
      results.push({
        key,
        principalType: "person",
        principalId: person.id,
        label: name,
        subtitle: person.email,
      });
    }

    for (const agent of agentsQuery.data ?? []) {
      const name = agent.name || agent.id;
      if (
        !name.toLowerCase().includes(q) &&
        !agent.id.toLowerCase().includes(q)
      )
        continue;
      const key = `person:${agent.id}`;
      if (existingKeys.has(key)) continue;
      results.push({
        key,
        principalType: "person",
        principalId: agent.id,
        label: name,
        subtitle: t("Agent"),
        isAgent: true,
      });
    }

    for (const project of projectsQuery.data ?? []) {
      if (!project.name.toLowerCase().includes(q)) continue;
      const key = `project:${project.id}`;
      if (existingKeys.has(key)) continue;
      results.push({
        key,
        principalType: "project",
        principalId: project.id,
        label: project.name,
        subtitle: t("Appears in the project Files tab"),
      });
    }

    for (const channel of channelsQuery.data ?? []) {
      const label = channel.summary || channel.name || channel.id;
      if (!label.toLowerCase().includes(q)) continue;
      const key = `channel:${channel.id}`;
      if (existingKeys.has(key)) continue;
      results.push({
        key,
        principalType: "channel",
        principalId: channel.id,
        label,
        subtitle: t("Conversation"),
      });
    }

    return results.slice(0, 8);
  }, [
    searchTrimmed,
    peopleQuery.data,
    agentsQuery.data,
    projectsQuery.data,
    channelsQuery.data,
    existingKeys,
    t,
  ]);

  const handleAddCandidate = (candidate: ShareCandidate) => {
    if (!canManage) return;
    shareMutation.mutate({
      principalType: candidate.principalType,
      principalId: candidate.principalId,
      principalLabel: candidate.label,
      permission: "edit",
    });
    setSearch("");
  };

  const handleAddDirect = () => {
    if (!canManage || !searchTrimmed) return;
    const firstCandidate = candidates[0];
    if (firstCandidate) {
      handleAddCandidate(firstCandidate);
      return;
    }
    shareMutation.mutate({
      principalType: "person",
      principalId: searchTrimmed,
      principalLabel: searchTrimmed,
      permission: "edit",
    });
    setSearch("");
  };

  const handleRoleChange = (
    share: OfficeShareEntry,
    nextRole: "edit" | "comment" | "view",
  ) => {
    if (!canManage) return;
    const principalType =
      share.scopeType === "project" || share.scopeType === "channel"
        ? share.scopeType
        : "person";
    shareMutation.mutate({
      principalType,
      principalId: share.scopeId,
      principalLabel: share.scopeLabel || share.scopeId,
      permission: nextRole,
    });
  };

  const handleCopyLink = () => {
    if (typeof window === "undefined") return;
    const url = `${window.location.origin}/office/${encodeURIComponent(docId)}`;
    void navigator.clipboard?.writeText(url).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const roleLabel = (role: OfficePermission) => {
    if (role === "owner") return t("File owner");
    if (role === "edit") return t("Can edit");
    if (role === "comment") return t("Can comment");
    return t("Can view");
  };

  const isCurrentUserOwner =
    permission === "owner" || (Boolean(ownerId) && ownerId === currentUserId);
  const ownerDisplayName = isCurrentUserOwner
    ? currentUserName
      ? t("{{name}} (you)", { name: currentUserName })
      : t("You")
    : ownerId || t("Document owner");
  const ownerInitial = ownerDisplayName.slice(0, 1).toUpperCase();

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="w-[min(460px,calc(100vw-2rem))] max-w-[460px] gap-3.5 rounded-2xl border border-border bg-(--bg-surface) p-5 pb-4 shadow-xl"
        data-slot="office-share-modal"
        showCloseButton={false}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-0.5">
            <DialogTitle className="font-semibold text-(--text-strong) text-[17px] leading-snug">
              {t("Share")}
            </DialogTitle>
            <p className="truncate text-(--text-muted) text-[12.5px]">
              {fileName}
            </p>
          </div>
          <button
            aria-label={t("Close")}
            className="grid size-7 shrink-0 place-items-center rounded-md text-(--text-muted) hover:bg-muted hover:text-(--text-strong)"
            onClick={() => onOpenChange(false)}
            type="button"
          >
            <IconX aria-hidden="true" className="size-4" />
          </button>
        </div>

        {/* Search input */}
        {canManage ? (
          <div className="relative">
            <div className="flex items-center gap-2 rounded-lg border border-border bg-(--bg-canvas) px-3 py-2 focus-within:border-(--border-focus)">
              <IconUsers
                aria-hidden="true"
                className="size-4 shrink-0 text-(--text-muted)"
              />
              <input
                aria-label={t("Add person or project")}
                className="min-w-0 flex-1 bg-transparent text-(--text-strong) text-[13px] outline-none placeholder:text-(--text-muted)"
                data-slot="office-share-search-input"
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddDirect();
                  }
                }}
                placeholder={t("Add person or project")}
                value={search}
              />
            </div>

            {searchTrimmed ? (
              <div
                className="absolute inset-x-0 top-full z-20 mt-1 max-h-52 overflow-y-auto rounded-xl border border-border bg-(--bg-surface) p-1 shadow-lg"
                data-slot="office-share-suggestions"
              >
                {candidates.length > 0 ? (
                  candidates.map((cand) => (
                    <button
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-(--bg-hover)"
                      key={cand.key}
                      onClick={() => handleAddCandidate(cand)}
                      type="button"
                    >
                      <span
                        className={cn(
                          "grid size-7 shrink-0 place-items-center rounded-full font-semibold text-[11px]",
                          cand.isAgent
                            ? "bg-(--brand-violet) text-(--brand-on-violet)"
                            : cand.principalType === "person"
                              ? "bg-(--action-primary) text-(--action-on-primary)"
                              : "bg-(--bg-muted) text-(--text-default)",
                        )}
                      >
                        {cand.principalType === "project" ? (
                          <IconTable aria-hidden="true" className="size-3.5" />
                        ) : cand.principalType === "channel" ? (
                          <IconUsers aria-hidden="true" className="size-3.5" />
                        ) : cand.isAgent ? (
                          <IconRobot aria-hidden="true" className="size-3.5" />
                        ) : (
                          cand.label.slice(0, 1).toUpperCase()
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-(--text-strong) text-[13px]">
                          {cand.label}
                        </span>
                        <span className="block truncate text-(--text-muted) text-[11.5px]">
                          {cand.subtitle}
                        </span>
                      </span>
                    </button>
                  ))
                ) : (
                  <button
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-(--text-strong) text-[13px] hover:bg-(--bg-hover)"
                    onClick={handleAddDirect}
                    type="button"
                  >
                    <IconUsers
                      aria-hidden="true"
                      className="size-4 shrink-0 text-(--text-muted)"
                    />
                    <span className="truncate">
                      {t("Add {{target}}", { target: searchTrimmed })}
                    </span>
                  </button>
                )}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Who has access */}
        <div className="space-y-2">
          <p className="font-semibold text-(--text-muted) text-xs">
            {t("Who has access")}
          </p>

          <div
            className="max-h-[260px] space-y-1 overflow-y-auto"
            data-slot="office-share-access-list"
          >
            {/* Owner row (always protected, non-removable) */}
            <div
              className="flex items-center gap-2.5 py-1.5"
              data-slot="office-share-owner-row"
            >
              <span className="grid size-[30px] shrink-0 place-items-center rounded-full bg-(--action-primary) font-semibold text-(--action-on-primary) text-xs">
                {ownerInitial}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-(--text-strong) text-[13px] leading-tight">
                  {ownerDisplayName}
                </p>
                {isCurrentUserOwner && currentUserEmail ? (
                  <p className="truncate text-(--text-muted) text-[11.5px]">
                    {currentUserEmail}
                  </p>
                ) : null}
              </div>
              <span className="shrink-0 px-2 py-1 font-medium text-(--text-muted) text-[12.5px]">
                {t("File owner")}
              </span>
            </div>

            {/* Explicit shares */}
            {shares.map((share) => {
              const label = share.scopeLabel || share.scopeId;
              const isPerson =
                share.scopeType !== "project" && share.scopeType !== "channel";
              const shareRole: OfficePermission =
                share.role === "owner" ||
                share.role === "edit" ||
                share.role === "comment"
                  ? share.role
                  : "view";
              const subtitle =
                share.scopeType === "project"
                  ? t("Appears in the project Files tab")
                  : share.scopeType === "channel"
                    ? t("People in this conversation")
                    : share.scopeType === "agent"
                      ? t("Agent")
                      : t("Person");

              return (
                <div
                  className="flex items-center gap-2.5 py-1.5"
                  data-share-id={share.id}
                  data-slot="office-share-row"
                  key={share.id}
                >
                  <span
                    className={cn(
                      "grid size-[30px] shrink-0 place-items-center rounded-full font-semibold text-xs",
                      isPerson
                        ? "bg-(--brand-violet) text-(--brand-on-violet)"
                        : "bg-(--bg-muted) text-(--text-default)",
                    )}
                  >
                    {share.scopeType === "project" ? (
                      <IconTable aria-hidden="true" className="size-4" />
                    ) : share.scopeType === "channel" ? (
                      <IconUsers aria-hidden="true" className="size-4" />
                    ) : (
                      label.slice(0, 1).toUpperCase()
                    )}
                  </span>

                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-(--text-strong) text-[13px] leading-tight">
                      {label}
                    </p>
                    <p className="truncate text-(--text-muted) text-[11.5px]">
                      {subtitle}
                    </p>
                  </div>

                  {canManage ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <button
                            className="flex shrink-0 items-center gap-1 rounded-md py-1 pr-1.5 pl-2 font-medium text-(--text-strong) text-[12.5px] hover:bg-(--bg-hover)"
                            data-slot="office-share-role-trigger"
                            disabled={
                              shareMutation.isPending ||
                              removeMutation.isPending
                            }
                            type="button"
                          />
                        }
                      >
                        {roleLabel(shareRole)}
                        <IconChevronDown
                          aria-hidden="true"
                          className="size-3.5 text-(--text-muted)"
                        />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="end"
                        positionerClassName="z-[60]"
                        side="top"
                      >
                        <DropdownMenuItem
                          onClick={() => handleRoleChange(share, "edit")}
                        >
                          {t("Can edit")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => handleRoleChange(share, "comment")}
                        >
                          {t("Can comment")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => handleRoleChange(share, "view")}
                        >
                          {t("Can view")}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          onClick={() => removeMutation.mutate(share.id)}
                        >
                          {t("Remove access")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (
                    <span className="shrink-0 px-2 py-1 font-medium text-(--text-muted) text-[12.5px]">
                      {roleLabel(shareRole)}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center gap-2 pt-1">
          <button
            className="flex items-center gap-1.5 rounded-md px-1.5 py-1 font-medium text-(--text-default) text-[12.5px] hover:bg-(--bg-hover) hover:text-(--text-strong)"
            data-slot="office-share-copy-link"
            onClick={handleCopyLink}
            type="button"
          >
            {copied ? (
              <IconCheck
                aria-hidden="true"
                className="size-4 text-emerald-600"
              />
            ) : (
              <IconLink aria-hidden="true" className="size-4" />
            )}
            {copied ? t("Link copied") : t("Copy internal link")}
          </button>
          <span className="flex-1" />
          <button
            className="rounded-lg bg-(--action-primary) px-4 py-2 font-medium text-(--action-on-primary) text-[13px] hover:opacity-90"
            data-slot="office-share-done"
            onClick={() => onOpenChange(false)}
            type="button"
          >
            {t("Done")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
