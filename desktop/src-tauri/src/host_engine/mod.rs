//! The command engine, behind a small interface.
//!
//! A command is PREPARED (profile, directory, environment), RUN (foreground, background, or moved
//! to the background when its time is up) and STOPPED (its whole process group). The native macOS
//! engine lives in `macos.rs`; a container remains the reserve when the system sandbox is not
//! available. The server contract does not change with the engine.

use std::path::PathBuf;
use std::time::Duration;

#[cfg(target_os = "macos")]
pub mod macos;

/// The protection a command runs under.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Access {
    /// The system sandbox: the granted folder and its cache/temp are writable, the rest is bounded.
    Workspace,
    /// No system protection: the command runs as the person, in its own process group.
    Full,
}

#[cfg(target_os = "windows")]
pub mod windows;

#[derive(Clone, Debug)]
pub struct CommandRequest {
    /// The script text. The engine chooses the shell (`/bin/zsh -c`, Git Bash, PowerShell).
    pub script: String,
    /// The directory the command runs in, already resolved inside the grant.
    pub cwd: PathBuf,
    /// The grant's root; the container reserve maps `cwd` below it to /approved.
    pub grant_root: PathBuf,
    pub grant_id: String,
    pub writable: bool,
    pub env: Vec<(String, String)>,
    /// Time in the foreground before the command moves to the background. Only a GitHub-token
    /// command is stopped at this limit instead.
    pub timeout: Duration,
    pub background: bool,
    /// Present only for a first-plane command; the engine refuses it in the background.
    pub github_token: Option<String>,
    /// Localhost ports the server says must stay closed (Turno, WAHA, mapped Postgres).
    pub blocked_localhost_ports: Vec<u16>,
    /// Workspace keeps the system sandbox; Full runs without it (the server only sends Full for a
    /// native engine and after the person or the team allowed it).
    pub access: Access,
}

#[derive(Debug)]
pub enum RunOutcome {
    Finished {
        exit_code: i32,
        output: String,
    },
    /// The command is still running and owns `process_id`; `output` is what it produced so far.
    Background {
        process_id: String,
        output: String,
    },
}

#[derive(Debug)]
pub struct StatusOutcome {
    pub running: bool,
    pub exit_code: Option<i32>,
    /// The last 32 KiB (or less) the command wrote.
    pub output: String,
}

#[derive(Debug)]
pub struct EngineError(pub String);

impl std::fmt::Display for EngineError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for EngineError {}

pub type EngineResult<T> = Result<T, EngineError>;

/// What `prepare` produced, opaque to the host. The box keeps the trait object-safe, so the engine
/// can be chosen at run time (native, or the container reserve).
pub struct PreparedCommand(pub(crate) Box<dyn std::any::Any + Send>);

impl PreparedCommand {
    pub fn new<T: std::any::Any + Send>(value: T) -> Self {
        Self(Box::new(value))
    }

    pub fn take<T: std::any::Any + Send>(self) -> EngineResult<T> {
        self.0
            .downcast::<T>()
            .map(|value| *value)
            .map_err(|_| EngineError("The prepared command belongs to another engine.".into()))
    }
}

/// The small engine interface. `prepare` is separate from `run` so the host can decide about
/// approvals and queues first, and `PreparedCommand` keeps the trait object-safe.
pub trait CommandEngine: Send + Sync {
    fn prepare(&self, request: &CommandRequest) -> EngineResult<PreparedCommand>;
    fn run(&self, prepared: PreparedCommand) -> EngineResult<RunOutcome>;
    fn status(&self, process_id: &str, wait: Duration) -> EngineResult<StatusOutcome>;
    fn stop(&self, process_id: &str) -> EngineResult<()>;
    /// Kill every background process of one grant (revocation).
    fn stop_all(&self, grant_id: &str);
    /// Kill everything this engine started; the app is leaving.
    fn shutdown(&self);
    /// `os.macos`/`os.windows`, `shell.*`, and the contract's tool features.
    fn features(&self) -> Vec<String>;
}
