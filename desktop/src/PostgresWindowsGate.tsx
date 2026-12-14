import { invoke } from "@tauri-apps/api/core";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { PostgresSetup } from "./PostgresSetup";
import { asProblem, Failure, type Problem } from "./Problem";
import type { Blocker } from "./WindowsBlocker";

const guidance: Record<
  Blocker,
  { title: string; detail: string; canFix: boolean }
> = {
  "wsl-absent": {
    title: "Set up Windows",
    detail:
      "Turno needs to turn on Windows features. Windows will ask for administrator permission and may ask to restart.",
    canFix: true,
  },
  "wsl-one": {
    title: "Update Windows setup",
    detail: "Turno needs to update a setting on this computer.",
    canFix: true,
  },
  "wsl-no-kernel": {
    title: "Finish setting up Windows",
    detail:
      "A Windows update is missing. Windows may ask for administrator permission and a restart.",
    canFix: true,
  },
  "virtual-machine-platform-disabled": {
    title: "Set up Windows",
    detail:
      "Turno needs to turn on a Windows feature. Windows will ask for administrator permission and may ask to restart.",
    canFix: true,
  },
  "not-administrator": {
    title: "We need an administrator",
    detail: "An administrator has to allow the setup when Windows asks.",
    canFix: true,
  },
  "virtualization-disabled": {
    title: "Turn on virtualization",
    detail:
      "Restart the computer, open the firmware settings (usually F2, F10 or Delete while starting), turn on Intel VT-x or AMD-V and save. Then open Turno again.",
    canFix: false,
  },
  "nested-virtualization-unavailable": {
    title: "Turn on virtualization on the host",
    detail:
      "This Windows runs inside another virtual machine. Ask the host machine's administrator to turn on nested virtualization, then open Turno again.",
    canFix: false,
  },
};

function RestartScreen() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <main>
      <div className="sheet">
        <h1>Restart Windows to continue</h1>
        <p>
          Save your work. Once Windows restarts and you are signed in, open
          Turno again if it does not open by itself.
        </p>
        {failed && (
          <p role="alert">
            Windows could not restart by itself. Restart it from the Start menu.
          </p>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await invoke("windows_restart");
            } catch {
              setFailed(true);
              setBusy(false);
            }
          }}
        >
          Reiniciar agora
        </button>
      </div>
    </main>
  );
}

function BlockerScreen({
  blocker,
  onRestart,
  onCleared,
}: {
  blocker: Blocker;
  onRestart: () => void;
  onCleared: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const message = guidance[blocker];
  return (
    <main>
      <div className="sheet">
        <h1>{message.title}</h1>
        <p>{message.detail}</p>
        {failed && (
          <p role="alert">
            The setup did not finish. Check the Windows permission and try
            again.
          </p>
        )}
        {message.canFix && (
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setFailed(false);
              try {
                const result = await invoke<string>("windows_fix", { blocker });
                if (result === "restart-needed") onRestart();
                else if (result === "done") onCleared();
                else {
                  setFailed(true);
                  setBusy(false);
                }
              } catch {
                setFailed(true);
                setBusy(false);
              }
            }}
          >
            Preparar agora
          </button>
        )}
      </div>
    </main>
  );
}

/** Check Windows before the PostgreSQL setup can start its installation. */
type WindowsChecks = {
  pending: () => Promise<boolean>;
  blocker: () => Promise<Blocker | null>;
};
const nativeChecks: WindowsChecks = {
  pending: () => invoke<boolean>("windows_restart_pending"),
  blocker: () => invoke<Blocker | null>("windows_blocker"),
};

export function PostgresWindowsGate({
  checks = nativeChecks,
  children,
}: {
  checks?: WindowsChecks;
  children?: ReactNode;
} = {}) {
  const [state, setState] = useState<
    "checking" | "ready" | "restart" | "blocked" | "error"
  >("checking");
  const [blocker, setBlocker] = useState<Blocker | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const check = useCallback(async () => {
    setState("checking");
    try {
      if (await checks.pending()) {
        setState("restart");
        return;
      }
      const found = await checks.blocker();
      if (found) {
        setBlocker(found);
        setState("blocked");
      } else {
        setState("ready");
      }
    } catch (error) {
      setProblem(asProblem(error));
      setState("error");
    }
  }, [checks]);
  useEffect(() => {
    void check();
  }, [check]);
  if (state === "restart") return <RestartScreen />;
  if (state === "blocked" && blocker)
    return (
      <BlockerScreen
        blocker={blocker}
        onRestart={() => setState("restart")}
        onCleared={() => void check()}
      />
    );
  if (state === "error" && problem)
    return (
      <main>
        <div className="sheet">
          <h1>This computer could not be checked</h1>
          <Failure problem={problem} />
          <button onClick={() => void check()} type="button">
            Try again
          </button>
        </div>
      </main>
    );
  if (state !== "ready")
    return (
      <main>
        <p role="status">Checking this computer…</p>
      </main>
    );
  return children ?? <PostgresSetup />;
}
