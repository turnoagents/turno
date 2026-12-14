import type { PeopleStore } from "./store";

/**
 * Whether this deployment's company has one person, the criterion the CEO set for sharing a
 * personal subscription with the company (#204, #231). A revoked person still has a row, so a
 * company that ever had a second person stays "not alone" until the row is gone: sharing is the
 * sensitive direction, and answering false is the safe side of a read that cannot tell.
 */
export async function companyHasOnePerson(
  people: Pick<PeopleStore, "list">,
): Promise<boolean> {
  const page = await people.list({ limit: 2 });
  return page.people.length <= 1;
}
