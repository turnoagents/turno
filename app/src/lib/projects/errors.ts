import { ProjectRequestError } from "./queries";

/**
 * The server's project errors, as a person reads them. Unknown codes keep the server sentence,
 * which is still better than inventing a reason.
 */
export function projectErrorMessage(
  error: unknown,
  t: (key: string) => string,
): string {
  if (!(error instanceof ProjectRequestError)) {
    return error instanceof Error
      ? error.message
      : t("Something went wrong. Try again.");
  }
  switch (error.code) {
    case "invalid_project_name":
      return t("The project name must be between 1 and 80 characters.");
    case "invalid_project_icon":
      return t("Choose a valid project icon.");
    case "invalid_description":
      return t("The description must be 300 characters or fewer.");
    case "invalid_instructions":
      return t("The instructions must be 4000 characters or fewer.");
    case "no_project_fields":
      return t("Change something before saving.");
    case "project_manage_forbidden":
      return t("You don't have permission to manage this project.");
    case "channel_forbidden":
      return t("Only the person who started this conversation can move it.");
    case "project_not_found":
      return t("This project no longer exists.");
    case "agent_not_found":
      return t("This agent isn't available to you.");
    case "agent_not_visible":
      return t("This agent isn't available to you.");
    case "owner_cannot_be_removed":
      return t("The owner can't be removed from the project.");
    case "member_not_found":
      return t("This person is no longer in the project.");
    case "invalid_user":
      return t("This person isn't in your workspace.");
    case "channel_not_found":
      return t("This conversation isn't available to you.");
    default:
      return error.message;
  }
}
