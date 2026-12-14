export type AgentVisibility = "public" | "private";

export type AgentActor = {
  id: string;
  role: "admin" | "user";
};

export type AgentProfile = {
  id: string;
  name: string;
  title: string;
  roleDescription: string;
  avatarSeed: string;
  /** A served picture for this Bot, or null for the generated face. */
  avatarImageUrl?: string | null;
  visibility: AgentVisibility;
  ownerUserId: string | null;
  systemOwned: boolean;
  /**
   * The package's guide: the agent the account met first. The home screen prefers it for the
   * welcome and for a message with no explicit recipient. Optional so a client built before the
   * marker reads the old choice rather than failing.
   */
  guide?: boolean;
  hidden: boolean;
  pinned: boolean;
  /** An administrator assigned this Team Bot to this person; it stays in their sidebar. */
  assignedToMe?: boolean;
  deletedAt: Date | null;
  /** Where this coworker runs. Null for the Bot in the box. */
  endpoint: string | null;
  /** Whether a key is set for it. Never the key. */
  hasAuth: boolean;
  /**
   * Whether this agent holds a credential for calling tools back.
   *
   * A boolean, never the token: the token exists in a readable form once, in the response that issued
   * it. A surface only needs to know whether to offer "generate" or "rotate".
   */
  hasCallbackToken: boolean;
  /**
   * Whether its owner asked for it to have a computer of its own rather than share theirs.
   *
   * What was asked for, not what happens: an administrator can withdraw "Isolated Bots" from the
   * owner, and then the Bot runs on the shared computer while this stays true, so that giving the
   * switch back restores it. `agents/isolation.ts` decides whether it is in effect now.
   */
  isolated: boolean;
  /**
   * What the personal starter is told, kept apart from `roleDescription`, which says what it does.
   *
   * The starter is the one Bot a person may edit whose instructions are not its description: the
   * package writes a `system_prompt` for the model and a `role_description` for the person, and a
   * conversation's header shows the second. Every other Bot answers null or leaves it out: a Bot a
   * person made runs on its role description, and a package's own Bot keeps its prompt to itself.
   */
  instructions?: string | null;
  /**
   * What runs it, by the name a person reads ("LangChain", "OpenBot"), or absent when
   * OpenBot doesn't know, such as an agent connected by address with no framework named. Read from
   * what runs it, never its subtitle (`frameworkOf`).
   */
  framework?: string;
};

export type AgentAvatarImage = {
  mimeType: "image/webp" | "image/png" | "image/jpeg";
  bytes: Buffer;
  updatedAt: Date;
};

export type CreateAgentInput = Pick<
  AgentProfile,
  "name" | "title" | "roleDescription"
> & {
  /**
   * Who may reach the Bot. Required where it is created, optional on an edit: absent keeps the
   * current value, the way `auth` and `isolated` do (#379 R06).
   */
  visibility?: "public" | "private";
  /** The chosen face (`turno:<colour>:<look>`); absent leaves the existing seed alone. */
  avatarSeed?: string;
  /**
   * The AG-UI endpoint this Bot runs on, or undefined for the one in the box.
   *
   * This field is the AG-UI endpoint for a customer-provided agent. Without it the Bot runs on the
   * built-in endpoint.
   */
  endpoint?: string;
  /**
   * A key this agent sits behind, if any.
   *
   * Write-only. It goes to the vault and is never read back to a person: the edit form shows that a
   * key is set, not what it is. Absent on an update means "leave whatever is there alone", which is
   * why it is optional rather than defaulting to empty; a blank field must not drop a key.
   */
  auth?: { header: string; value: string };
  /**
   * Whether this Bot gets a computer of its own.
   *
   * Optional for the reason `auth` is: absent on an update leaves it as it is, so an edit to a
   * Bot's name never moves it between computers, and absent on a create means no. True needs the
   * "Isolated Bots" switch for whoever sends it; false is always allowed.
   */
  isolated?: boolean;
  /**
   * Instructions for this Bot, kept apart from what it does.
   *
   * Available to every Bot, not only the personal starter: the transition from OpenBot imports an
   * AGENTS.md of up to 20.000 characters per Bot, and moving that into `roleDescription` (1000) would
   * cut it or into the base prompt would replace the product's own rules. Absent leaves them as they
   * are; an empty string is refused by the route.
   */
  instructions?: string;
  /**
   * The framework a person named for an agent they run themselves, by its id in
   * `shared/harnesses.json`. Read at creation only, and kept in its configuration so the Bot is told
   * what runs it whatever its subtitle says (`frameworkOf`).
   */
  harness?: string;
};
