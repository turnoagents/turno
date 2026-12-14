# Secrets a Bot asks for

A Bot asks for a secret with `request_secret`. The person types it into a private card, the value is
encrypted in the vault, and the Bot is given a **file path** to read in a command — never the value
itself. The file is written by the Bot's computer under `/var/lib/openbot-secrets`, one folder per
secret id, mode 0700 for the folder and 0600 for the file. Those modes stop other OS users, not
other Bots: the command runs as the computer's own user, so every Bot on that computer can list the
folder and read the file while it exists.

**“This Bot only” is a delivery rule, not a security boundary.** The server answers a Bot-only row
only to that Bot, and a person-wide row to every Bot of the person. Once materialised, the file is
readable by any Bot whose command runs on the same computer. That is the limitation #153 tracks;
isolating Bots for real needs a user or mount per Bot, or a computer per Bot.

The server removes the file when the headless turn that materialised it ends — answered, failed or
cancelled. A turn that pauses for a person keeps it, because the command after the answer may still
read it. The browser chat's tool has no server-side turn to hook, so its file is removed by the
computer's sweep when it passes its one-hour `.expires`; the sweep runs every minute. The expiry is
also the backstop for a process that died before its turn could clean up.

## What each mode keeps apart

| Mode | Computer | `person` scope (all the person's Bots) | `agent` scope (this Bot only) | Where it leaks |
| --- | --- | --- | --- | --- |
| Server with the Docker/Podman supervisor (`COMPUTER_PROVIDER=docker`) | One per person; one per isolated Bot | Between the person's Bots: by contract. Between people: isolated | Between the person's Bots: **not isolated**; between people: isolated | All of a person's Bots run in one container as the same OS user (`server/src/computer/provider.ts`, `server/src/computer/computer-key.ts`) |
| Server with the Kubernetes sandbox (`provider=sandbox`) | One per person; one per isolated Bot | Same as above | Same as above | Same as above, in one pod per person |
| Server with an isolated Bot | One per Bot, shared by everyone who uses that Bot | Between the people using the Bot: **leaks** | Between the people using the Bot: **leaks** | The computer belongs to the Bot, not to a person (`server/src/agents/isolation.ts`) |
| Server with no supervisor (`provider=shared`) | One for everybody | Between Bots and people: **leaks** | **Leaks** between Bots and people | One container for every Bot (`server/src/computer/provider.ts`) |
| Desktop local (personal edition) | One shared computer, no supervisor and no per-Bot containers | Between the person's Bots: by contract | Between the person's Bots: **leaks** | The app writes the personal edition and an empty supervisor URL (`desktop/src-tauri/src/env.rs`); see [personal-edition](personal-edition.md) |

A Bot marked Isolated gets a computer of its own, which keeps it apart from other Bots. It does not
keep apart the people who use that same Bot: they share its computer and its secret files.

## What changed for #153

The turn now removes what it wrote: the headless tool middleware calls each tool's `cleanup` on
success, error and cancellation, and `request_secret` forgets every file it materialised in that
turn. The resumer does the same for the turn it continues. The computer sweeps expired files every
minute, so an interrupted process leaves a file for at most its expiry plus a sweep interval. None
of this makes the scopes a boundary between Bots on one computer; it shortens the window and stops
`.expires` from being decorative.
