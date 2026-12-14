/**
 * Whether a path is a conversation already open: `/channel/<id>` or `/group/<id>`, but not the
 * new-conversation pages, which are the start of one.
 *
 * One rule for the tab bar (#484) and for the keyboard's fixed shell (#486): both are about a
 * conversation the person is inside, and two copies of the regex would drift.
 */
export function isOpenConversation(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "");
  return (
    /^\/(channel|group)\/[^/]+$/.test(path) &&
    !/^\/(channel|group)\/new$/.test(path)
  );
}
