import { accountMarkId } from "@/lib/accounts/catalogue";
import type { ModelCatalogue, ModelOption } from "./queries";

/**
 * THE ACCOUNTS A CONVERSATION MAY PICK FROM, in the order the popup shows them (`SCRUM` 15/11,
 * #104).
 *
 * The catalogue already carries the account behind every model it lists (`ModelOption.account`, from
 * #90's per-account listing), and this turns that into the column on the left: one entry per
 * account, with the models that account serves. A model that names no account is the installation's
 * own AI, so it is grouped under a synthetic entry with `id: null` — the picker still shows it, and
 * nothing about it pretends to be somebody's plan.
 *
 * ORDER IS STABLE AND THE PERSON'S FIRST. Accounts are taken in the order the server sent them —
 * which follows the account list, priority included — instead of being sorted here, so rearranging
 * an account in Settings moves it in the picker too. The installation's own models come last, after
 * every connected account, because a plan the person signed into is what they meant to use.
 *
 * NOTHING IS AUTHORISED HERE. What an account may serve is the server's answer: this only groups
 * what it already sent. See `catalogue-for-actor.ts` for the rule.
 */
export type ModelAccountGroup = {
  /** The account's id, or null for the installation's own models. */
  id: string | null;
  /**
   * False when the server knows the account but its model listing could not be read just now
   * (#544). The column draws it anyway, with the models it has (none), instead of hiding it.
   */
  modelsListed?: boolean;
  /** True when the account's pool entry is gone and the plan has to be connected again. */
  needsReconnect?: boolean;
  /** What to show beside the mark: the name the owner gave it, or the product's own. */
  label: string;
  /** How it is signed in, for the sentence under the header. Null for the installation's own AI. */
  via: "subscription" | "key" | null;
  /** The brand whose mark goes in the column: the account's vendor, or the model's. */
  vendor: string | null;
  /** The provider's own heading ("Open Source"), when its models carry one: it wins over the vendor's name. */
  title?: string;
  models: ModelOption[];
};

/** Which group a model belongs to: its account's, or the installation's when it names none. */
function groupKey(model: ModelOption): string {
  return model.account?.id ?? "";
}

export function modelAccounts(catalogue: ModelCatalogue): ModelAccountGroup[] {
  const groups = new Map<string, ModelAccountGroup>();
  /*
   * THE ACCOUNTS COME FROM THE SERVER'S OWN LIST (#544), not from the models it managed to list.
   * The column used to be derived from the models, so a plan whose `/models` came back empty —
   * mid-refresh, or refused for a moment — disappeared from the picker, and with it the only way
   * to choose that account. Every account the server names is drawn; the ones with no models read
   * this time say so on their panel.
   */
  for (const account of catalogue.accounts ?? []) {
    groups.set(account.id, {
      id: account.id,
      label: account.label,
      via: account.via ?? "subscription",
      vendor: account.provider,
      models: [],
      modelsListed: account.modelsListed,
      ...(account.needsReconnect ? { needsReconnect: true } : {}),
    });
  }
  for (const model of catalogue.models) {
    const key = groupKey(model);
    const existing = groups.get(key);
    if (existing) {
      existing.models.push(model);
      continue;
    }
    groups.set(key, {
      id: model.account?.id ?? null,
      label: model.account?.label ?? "",
      via: model.account ? (model.account.via ?? "subscription") : null,
      vendor: model.account
        ? (model.provider ?? model.vendor ?? null)
        : (model.vendor ?? null),
      models: [model],
    });
  }
  const ordered = [...groups.values()];
  /*
   * THE INSTALLATION LAST, ALWAYS. A Map keeps insertion order, which is the server's; the
   * installation's models are sometimes listed first (they are the base the plan's are merged into),
   * and putting that group first would open the popup on the wrong account when the person has a
   * plan selected.
   */
  return [
    ...ordered.filter((group) => group.id !== null),
    ...ordered.filter((group) => group.id === null),
  ];
}

/**
 * HOW MANY OF THE SAME PROVIDER COME BEFORE THIS ONE, so the column can number "1" and "2" when a
 * person has two Claude accounts. Zero for the first, and undefined for an account that is alone —
 * a lone "1" beside one logo says nothing.
 */
export function accountNumber(
  groups: readonly ModelAccountGroup[],
  index: number,
): number | undefined {
  const vendor = groups[index]?.vendor;
  const sameVendor = groups.filter((group) => group.vendor === vendor);
  if (sameVendor.length < 2) return undefined;
  const position = sameVendor.indexOf(groups[index] as ModelAccountGroup);
  return position < 0 ? undefined : position + 1;
}

/** The models of one account, the ones the server called current first, then the rest. */
export function splitOlder(models: readonly ModelOption[]): {
  current: ModelOption[];
  older: ModelOption[];
} {
  return {
    current: models.filter((model) => model.tier !== "older"),
    older: models.filter((model) => model.tier === "older"),
  };
}

/** The models of one provider, as the picker lists them under its name. */
export type VendorGroup = {
  /** The brand id of the provider (`openai`, `anthropic`…), or null for models that name none. */
  vendor: string | null;
  /** The provider's own heading ("Open Source"), when its models carry one: it wins over the vendor's name. */
  title?: string;
  models: ModelOption[];
};

const byLabel = (a: ModelOption, b: ModelOption) =>
  a.label.localeCompare(b.label, undefined, {
    numeric: true,
    sensitivity: "base",
  });

/**
 * THE PICKER'S LIST, GROUPED BY PROVIDER (#317). One account can serve models of several makers (a
 * gateway, a company plan), and the list used to show them in the order they arrived, so two
 * providers' models mixed. Here the models of a provider sit together under its name.
 *
 *  - The provider of the model in use comes FIRST; the others keep the order they first appeared
 *    in, which is the server's.
 *  - Inside a provider, the current models come before the older ones, and each run is in
 *    alphabetical order (numbers read as numbers, so "5.5" follows "5.4"): the catalogue carries no
 *    capability order, only `tier` and a release date, and a date is not "most capable".
 *  - A model that names no vendor takes the account's (`fallbackVendor`), else it is grouped under
 *    null.
 *
 * It only reorders what it is given: nothing is added, dropped or renamed, and what a pick saves
 * is the model's own id as before.
 */
export function groupModelsByVendor(
  models: readonly ModelOption[],
  options: {
    currentVendor?: string | null;
    fallbackVendor?: string | null;
  } = {},
): VendorGroup[] {
  const vendorOf = (model: ModelOption) =>
    model.vendor ?? options.fallbackVendor ?? null;
  /*
   * The provider's own heading (`group`, from CommandCode's client listing) groups the rows when
   * there is one, and its own order (`order`) sorts inside it (#393); without them, by vendor, as before.
   */
  const keyOf = (model: ModelOption) =>
    model.group ? `group:${model.group}` : vendorOf(model);
  const groups = new Map<string | null, ModelOption[]>();
  for (const model of models) {
    const key = keyOf(model);
    groups.set(key, [...(groups.get(key) ?? []), model]);
  }
  const byOrder = (a: ModelOption, b: ModelOption) =>
    a.order !== undefined && b.order !== undefined && a.order !== b.order
      ? a.order - b.order
      : byLabel(a, b);
  const ordered = [...groups.entries()].map(([key, list]) => ({
    vendor: list[0] ? vendorOf(list[0]) : key,
    ...(list[0]?.group ? { title: list[0].group } : {}),
    models: [
      ...list.filter((model) => model.tier !== "older").sort(byOrder),
      ...list.filter((model) => model.tier === "older").sort(byOrder),
    ],
  }));
  const current = options.currentVendor ?? null;
  const isCurrent = (group: (typeof ordered)[number]) =>
    current !== null &&
    group.models.some((model) => vendorOf(model) === current);
  return [
    ...ordered.filter(isCurrent),
    ...ordered.filter((group) => !isCurrent(group)),
  ];
}

/**
 * THE ACCOUNT AND PROVIDER BEHIND THE MODEL IN USE, for what sits beside the picker (the usage
 * rings highlight this one). Same choice the picker makes: the pick names its account, else the
 * first row with that id, else the catalogue's default.
 */
export function modelInUse(
  catalogue: ModelCatalogue | undefined,
  value: { model: string; accountId?: string | null } | undefined,
): { accountId: string | null; provider: string | null } | undefined {
  if (!catalogue || !value) return undefined;
  const sameId = catalogue.models.filter((model) => model.id === value.model);
  const model =
    (value.accountId
      ? sameId.find((row) => row.account?.id === value.accountId)
      : undefined) ??
    sameId[0] ??
    catalogue.models.find((row) => row.id === catalogue.default);
  if (!model) return undefined;
  return {
    accountId: model.account?.id ?? null,
    provider: model.provider ?? model.vendor ?? null,
  };
}

/**
 * THE MARK A MODEL'S ROW DRAWS (design system, 20/11): the mark of the MODEL FAMILY, as the picker's
 * list shows it — Claude's own for Anthropic's, Gemini's for Google's — resolved through the same
 * table the account column uses, so a model and the account that serves it wear one mark. Null
 * where the owner publishes none; the row then keeps its 16px column empty rather than draw one.
 */
export function modelMarkId(vendor: string | null | undefined): string | null {
  if (!vendor) return null;
  if (vendor === "google") return "gemini";
  return accountMarkId(vendor) ?? vendor;
}
