import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { ActivityLog } from "@/components/computer/activity-log";
import i18n from "@/i18n";
import { detailsOf, recordActivity } from "@/lib/computers/activity";
import { failedComputerCall } from "@/lib/computers/call";
import { deleteQuestion } from "@/lib/delete-question";
import { settleReactWork } from "./settle-react-work";

/**
 * A name quoted where a name belongs, and a file said as not saved.
 *
 * Both ported from CopilotKit/OpenBot, #1563 (MIT); see NOTICE and LICENSE-MIT-COPILOTKIT. The
 * delete-dialog questions are asserted as the dialog draws them in `delete-outcome.test.tsx` (the
 * conversation) and `delete-routine-question.test.tsx` (the routine); this file is the question's
 * own shape and the file step's words.
 */

beforeAll(async () => {
  GlobalRegistrator.register();
  await i18n.changeLanguage("en");
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("the question quotes the thing's own name, as a value the catalog knows", () => {
  const question = deleteQuestion("Owl facts", "Delete this routine?");
  expect(question.key).toBe("Delete “{{name}}”?");
  expect(question.values).toEqual({ name: "Owl facts" });
  expect(i18n.t(question.key, question.values)).toBe("Delete “Owl facts”?");
});

test("the same question reads in Portuguese, because the name is a value", () => {
  const question = deleteQuestion("Corujices", "Delete this routine?");
  expect(i18n.t(question.key, { ...question.values, lng: "pt-BR" })).toBe(
    "Excluir “Corujices”?",
  );
});

test("nothing to quote asks the fallback, which names the kind of thing", () => {
  expect(deleteQuestion("", "Delete this conversation?")).toEqual({
    key: "Delete this conversation?",
    values: {},
  });
  expect(deleteQuestion("   ", "Delete this routine?").key).toBe(
    "Delete this routine?",
  );
});

test("a long name is cut once, with one ellipsis", () => {
  const long = "A".repeat(120);
  const question = deleteQuestion(long, "Delete this routine?");
  expect(question.values.name).toBe(`${"A".repeat(60)}…`);
});

test("the dialog asks by the name, not by a description of it", () => {
  // The routine's dialog asked about "the routine scheduled Every day at 9:00" while the row beside
  // it was called "Owl facts": the question named the wrong thing.
  const question = deleteQuestion("Owl facts", "Delete this routine?");
  expect(question.key).not.toContain("scheduled");
  expect(question.values.name).toBe("Owl facts");
});

/** What the step got back: the computer held for the person in another conversation (a 409). */
const held = failedComputerCall(409, {
  error:
    "Not done: the computer is waiting for the person in another conversation.",
  humanHasControl: true,
  requestId: "request-a",
});

test("Activity says the file was not saved, and why", () => {
  const did = detailsOf("write_file", { path: "savings_goal.py" }, held);
  recordActivity("not-saved", [{ id: "write", did }]);
  const row = render(<ActivityLog computerId="not-saved" />).getAllByRole(
    "listitem",
  )[0];
  expect(row?.textContent).toContain("Didn't save");
  expect(row?.textContent).toContain("savings_goal.py");
  expect(row?.textContent).not.toMatch(/\bSaved\b/);
});

test("a saved file is still said as saved", () => {
  const did = detailsOf(
    "write_file",
    { path: "notes.txt" },
    { ok: true, bytes: 12 },
  );
  recordActivity("saved", [{ id: "write", did }]);
  const row = render(<ActivityLog computerId="saved" />).getAllByRole(
    "listitem",
  )[0];
  expect(row?.textContent).toContain("Saved");
  expect(row?.textContent).not.toContain("Didn't save");
});
