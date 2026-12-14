export type MessageListEmphasis = "agent" | "thread";

export type NarrationPreference = "on" | "off";
/** Whether this person's Bots check in on their behalf at all. */
export type ProactivePreference = "on" | "off";
export type UserPreferences = {
  /** Server-owned first new eligible conversation; shared by both starter Bots. */
  starterTourChannelId?: string;
  /** Set by profile saves so choosing a name finishes the first-run prompt. */
  profileNameSet?: boolean;
  messageListEmphasis: MessageListEmphasis;
  /** Whether this person closed the banner offering help self-hosting OpenBot. */
  selfHostBannerDismissed: boolean;
  /**
   * Whether this person narrates their recordings in OpenBot's Browser: the page listens to their microphone (hosted
   * OpenBot), or the Recorder in their browser does (OpenBot Desktop), only when it is `on`. Null until they chose, which
   * the Browser page asks before their first recording; the microphone stays closed until then.
   */
  narration: NarrationPreference | null;
  /**
   * Check-ins for all of this person's Bots. On by default; `off` stops every Bot's background
   * checks for them before any model call, whatever each Bot's own setting says. Each Bot's own
   * on, off and interval stay as they were, so turning this back on restores them.
   */
  proactive: ProactivePreference;
  /**
   * Whether an agent's revision of one of this person's skills waits for their approval
   * (`SKILL-AUTO`). OFF BY DEFAULT: a revision the person can undo from the chat is a change they
   * already control, and asking first made every revision a second conversation.
   *
   * An administrator can force it on for everybody (`ApprovalTeamSettings`), and the server decides:
   * the Bot's tool reads this through `revisionRequiresApproval`, never from anything the model sent.
   */
  skillsReviseRequiresApproval: boolean;
  delegatedRoutineRequiresApproval?: boolean;
  /**
   * Whether OpenBot may keep the evidence of what this person's Bots did and what the person decided
   * about it, so a skill can be proposed from it later (`LEARN-LOOP`).
   *
   * OFF BY DEFAULT, AND AN ADMINISTRATOR CANNOT TURN IT ON FOR ANYBODY. It is somebody's own
   * conversation being remembered; the person decides, and the server reads this preference itself
   * rather than trusting anything a client sends.
   *
   * Named for the SIGNAL, not the trajectory: what is kept is the person's decision
   * (`learning_signals`), and the agent's half is read from the run journal rather than stored again.
   * The key is new on this branch and has never shipped, so it needs no migration from an older name.
   */
  learningSignalsOptIn: boolean;
};

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  messageListEmphasis: "thread",
  selfHostBannerDismissed: false,
  narration: null,
  proactive: "on",
  skillsReviseRequiresApproval: false,
  delegatedRoutineRequiresApproval: false,
  learningSignalsOptIn: false,
};
