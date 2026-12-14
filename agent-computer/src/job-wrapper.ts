/**
 * Per-job wrapper for #770 (Linux only): marks itself as a child subreaper with
 * `prctl(PR_SET_CHILD_SUBREAPER)` before starting the job shell.
 *
 * WHY. `setsid`, a double fork, or `env -i` can remove a descendant from the job's process group
 * and environment. The subreaper flag makes this wrapper the parent every orphan in the job is
 * reparented to, so the runner can walk and kill the whole tree from the wrapper PID.
 *
 * MODES. `exit` (a short command): after the shell exits, kill any leftover descendant and exit
 * with the shell's code. `tree` (a background job): stay alive while descendants live, so the
 * job's running state follows the real tree; the runner promotes a timed-out foreground job to
 * `tree` by sending SIGUSR1 after the ready file appears.
 *
 * argv: <exit|tree> <shell path> <command> <ready file>
 */
import { dlopen } from "bun:ffi";
import { writeFileSync } from "node:fs";
import { terminateLinuxProcessTree, waitForTreeExit } from "./process-tree";

const PR_SET_CHILD_SUBREAPER = 36;

function becomeSubreaper(): boolean {
  if (process.platform !== "linux") return false;
  try {
    const lib = dlopen("libc.so.6", {
      prctl: {
        args: ["int", "u64", "u64", "u64", "u64"],
        returns: "int",
      },
    });
    return lib.symbols.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) === 0;
  } catch {
    return false;
  }
}

const [requestedMode, shell, command, readyPath] = process.argv.slice(2);
if (!shell || command === undefined) {
  process.stderr.write("job-wrapper: usage: <exit|tree> <shell> <command>\n");
  process.exit(125);
}

let backgroundMode = requestedMode === "tree";
const subreaper = becomeSubreaper();

// A foreground job promoted to a background job (timeout) must not exit with the old shell and
// orphan its children; the runner flips this flag before answering the tool call. The ready file
// tells the runner the handler exists: a SIGUSR1 sent during Bun startup would kill the wrapper.
process.on("SIGUSR1", () => {
  backgroundMode = true;
});
if (readyPath) {
  try {
    writeFileSync(
      readyPath,
      JSON.stringify({
        subreaper,
        platform: process.platform,
        pid: process.pid,
      }),
      { mode: 0o600 },
    );
  } catch {
    // The workspace may have been wiped by a reset.
  }
}

const child = Bun.spawn([shell, "--noprofile", "--norc", "-c", command], {
  stdin: "ignore",
  stdout: "inherit",
  stderr: "inherit",
  env: process.env,
});

const exitCode = await child.exited;

if (!backgroundMode) {
  // Same observable behavior as a short command before #770: leftovers are ended before the
  // command returns, now including children that changed session or cleared the environment.
  await terminateLinuxProcessTree(process.pid, {
    killRoot: false,
    termGraceMs: 150,
    timeoutMs: 2_000,
  });
}

if (backgroundMode) {
  // The job stays running while any descendant lives; stop/lifetime/the runner end it and kill
  // the whole tree, wrapper last.
  await waitForTreeExit(process.pid);
}

process.exit(exitCode);
