export type {
  PageApprovalItem,
  PageAskResponse,
  PageAuthorKind,
  PageBlock,
  PageBlockSource,
  PageBlockSourceKind,
  PageCommentCreateResponse,
  PageCommentRecord,
  PageCommentStatus,
  PageDetail,
  PageDocument,
  PageOwnerScope,
  PageRefreshSchedule,
  PageSummary,
  PageVersionRecord,
} from "@openbot/shared/pages";
export {
  MAX_PAGE_BLOCKS,
  MAX_PAGE_COMMENT_CHARS,
  MAX_PAGE_DOCUMENT_BYTES,
  MAX_PAGE_TITLE_CHARS,
  MAX_TARGETED_EDITS_PER_HOUR,
} from "@openbot/shared/pages";
export type {
  TargetedEditLocale,
  TargetedEditPreset,
  TargetedEditRequest,
  TargetedEditSelection,
  TargetedEditTarget,
  TargetedEditTargetKind,
} from "@openbot/shared/targeted-edit";
export {
  buildTargetedEditPrompt,
  TARGETED_EDIT_PRESETS,
} from "@openbot/shared/targeted-edit";
export {
  askPageAgent,
  commentOnPageBlock,
  createPage,
  PageRequestError,
  pageDetailQueryOptions,
  pageKeys,
  pageListQueryOptions,
  pageRequest,
  pageVersionsQueryOptions,
  restorePageVersion,
  schedulePageRefresh,
} from "./queries";
