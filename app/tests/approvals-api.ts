// Minimal test helper for the ported step layout test: the local base serves the inbox at
// /api/approvals, not the v2 paths the upstream helper's generated clients assume.
const NativeResponse = globalThis.Response;

export function approvalInboxResponse(
  pathname: string,
  input: {
    enabled?: boolean;
    requests?: unknown[];
    [key: string]: unknown;
  } = {},
): Response | undefined {
  if (pathname !== "/api/approvals" && !pathname.endsWith("/approvals"))
    return undefined;
  return NativeResponse.json({
    enabled: input.enabled ?? true,
    requests: input.requests ?? [],
    rules: [],
    teamRules: [],
    questions: [],
  });
}
