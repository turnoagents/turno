//! Native host-access broker.
//!
//! The server may decide which Bot is offered host tools, but the desktop process owns every local
//! path decision and every execution boundary. There is deliberately no unsandboxed fallback: a
//! missing runtime, image, approval, grant, path check, or stop cleanup is an error.

use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::OsStr;
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};

use crate::engine::{Address, Engine};
#[cfg(target_os = "macos")]
use crate::host_engine::macos::MacEngine;
#[cfg(target_os = "windows")]
use crate::host_engine::windows::WindowsEngine;
use crate::host_engine::{Access, CommandEngine, CommandRequest, PreparedCommand, RunOutcome};
use crate::quiet::said as command_said;

#[cfg(test)]
const DEFAULT_IMAGE: &str = "openbot-agent-computer:s10-chromium-arm64";
/// The first wait after an ask that failed, or that an older server answered at once with nothing.
///
/// Ported from CopilotKit/OpenBot, #2663 (MIT).
const DEFAULT_POLL_INTERVAL: Duration = Duration::from_secs(1);
/// The longest wait between asks to a server that answers at once (one older than the long poll,
/// see `long_poll`) or that keeps failing. Well inside the server's 15 s lease
/// (`HOST_ACCESS_DESKTOP_LEASE_MS`): a desktop that asks less often than that counts as gone there,
/// and every folder it holds ends.
const DEFAULT_SLOWEST_POLL: Duration = Duration::from_secs(5);
/// How long the folders are held for a server that stopped answering. See `broker_loop`.
const DEFAULT_SERVER_AWAY_GRACE: Duration = Duration::from_secs(120);
const DEFAULT_OPERATION_TIMEOUT: Duration = Duration::from_secs(120);
/// The contract's ceiling for one command: below the server's 10-minute operation TTL.
const MAX_OPERATION_TIMEOUT: Duration = Duration::from_secs(540);

/// The longest a refused poll waits before trying again (#468).
///
/// A wrong token answers the same refusal until this process restarts, and retrying it every second
/// wrote 94 thousand log lines and achieved nothing. A minute is the compromise: still quick enough
/// that a token fixed by a reinstall is picked up without a restart, and cheap enough that a broken
/// one costs 1.440 polls a day instead of 86.400. See `backoff`.
const DEFAULT_REFUSED_WAIT_MAX: Duration = Duration::from_secs(60);

/// How long to wait before the `tries`-th retry after the server refused a poll: the poll interval,
/// then double, up to `max`.
fn backoff(interval: Duration, tries: u32) -> Duration {
    let doubled = interval.saturating_mul(1u32 << (tries.saturating_sub(1)).min(16));
    if doubled > DEFAULT_REFUSED_WAIT_MAX {
        DEFAULT_REFUSED_WAIT_MAX
    } else {
        doubled
    }
}

/// What a refusal means for the person reading the log, when it is the first one.
fn said_once(status: &Option<u16>) -> &'static str {
    match status {
        Some(401) | Some(403) => {
            ", so this computer's folders stay off until Turno is stopped and started again: the server \
             did not recognise the token this app gave it"
        }
        Some(404) => ", so this computer's folders stay off: this server has no local folder access",
        Some(503) => {
            ", so this computer's folders stay off: this server has no local folder access configured"
        }
        _ => "",
    }
}

/// The HTTP status a refusal answered with, when the answer was an HTTP one.
fn answered_status(error: &ServerFailure) -> Option<u16> {
    let said = match error {
        ServerFailure::Answered(said) | ServerFailure::NoAnswer(said) => said,
    };
    said.rsplit("HTTP ").next().and_then(|codes| {
        let digits = codes.get(..3)?;
        digits.parse().ok()
    })
}
const DEFAULT_OUTPUT_LIMIT: usize = 64 * 1024;
const DEFAULT_MEMORY: &str = "3200m";
/// Same value as `memory`: the contract gives the sandbox no swap beyond its limit.
const DEFAULT_MEMORY_SWAP: &str = "3200m";
/**
What the person and the Bot are told when the sandbox's memory limit killed the command. It is
deliberately not the time limit's sentence: the two send somebody to different fixes.
*/
const MEMORY_SENTENCE: &str = "The command was stopped because it ran out of memory.";
const DEFAULT_CPUS: &str = "2";
const DEFAULT_PIDS_LIMIT: &str = "512";
/// Two foreground commands per Bot may run at once; the rest wait in its queue.
const MAX_FOREGROUND_PER_BOT: usize = 2;
const MAX_QUEUED_PER_BOT: usize = 16;
/// How many commands one Bot may leave running in the background.
const MAX_BACKGROUND_PER_BOT: usize = 8;

/// The localhost ports a native command may not reach: the Turno app's own ports, WAHA and the
/// mapped databases, plus the port this desktop is actually using to reach its server. The server
/// publishes a dynamic port (measured: 61579); the fixed list alone left it open.
fn blocked_localhost_ports(base_url: &str) -> Vec<u16> {
    let mut ports = vec![3601, 3610, 3030, 5432, 5652];
    if let Ok(url) = reqwest::Url::parse(base_url) {
        if let Some(port) = url.port() {
            if !ports.contains(&port) {
                ports.push(port);
            }
        }
    }
    ports
}
/// The status tool returns this much of the tail, not the whole log.
const BACKGROUND_OUTPUT_LIMIT: usize = 32 * 1024;
const CACHE_MOUNT: &str = "/cache";
/// How long an approval may wait for the person (#562). The dialog is a sheet over the app, and a
/// person reading a command, or away from the Mac, must not find "Allow once" inert because the
/// server quietly expired the operation. Ten minutes is the same window the server gives it.
const MAX_OPERATION_AGE_MS: u128 = 10 * 60_000;
const APPROVED_MOUNT: &str = "/approved";
const WORKSPACE_MOUNT: &str = "/workspace";
/// HOME is this tmpfs; 512m is enough for a monorepo's tool state without persisting it.
const WORKSPACE_TMPFS_SIZE: &str = "512m";
/// Where one command's TurnoGit token is mounted, read-only, when the person connected GitHub
/// (#570). `gh` and git's credential helper read it, and the command's own shell reads it into
/// `GH_TOKEN` just before running the command.
const GITHUB_MOUNT: &str = "/run/turno-github";
const GITHUB_TOKEN_PATH: &str = "/run/turno-github/token";

/// What this desktop knows, sent on opening and on every poll. The server only offers the new
/// tools when the list is present; an older desktop sends none and keeps the old tools.
const CONTRACT_FEATURES: &[&str] = &[
    "run_command.timeoutMs",
    "run_command.background",
    "command_status",
    "command_stop",
    "read_file.range",
    "edit_file",
];

/// Which engine executes commands. Native is the default on a real app; tests keep the container
/// path they were written for unless they ask for native explicitly.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EngineMode {
    Native,
    Container,
}

/// Pick the native engine the person's platform offers, or `None` for the container reserve. The
/// factory is injected so a unit test can prove an engine that refuses to set up (UAC declined,
/// missing sandbox) falls back without touching a real desktop.
fn choose_native_engine(
    mode: EngineMode,
    create: impl FnOnce() -> Result<Arc<dyn CommandEngine>, String>,
) -> Option<Arc<dyn CommandEngine>> {
    match mode {
        EngineMode::Container => None,
        EngineMode::Native => match create() {
            Ok(engine) => Some(engine),
            Err(error) => {
                log::warn!(
                    "[host access] native engine unavailable, using the container reserve: {error}"
                );
                None
            }
        },
    }
}

fn default_engine_mode() -> EngineMode {
    #[cfg(test)]
    {
        EngineMode::Container
    }
    #[cfg(not(test))]
    {
        EngineMode::Native
    }
}

/// What `gh` and git say when the person has no GitHub link (#570). English is the default; the
/// caller replaces it from the interface language. The wrapper and the Git helper print the string
/// they receive, so there is one sentence and one place that chooses it.
pub const GITHUB_NOT_CONNECTED_EN: &str =
    "GitHub isn't connected to Turno. Connect it in Connections to use gh and git in this folder.";
pub const GITHUB_NOT_CONNECTED_PT: &str =
    "O GitHub não está conectado no Turno. Conecte-o em Conexões para usar o gh e o git nesta pasta.";

/// What `gh` and git say when the approved line also runs another network program (#570): the
/// token is withheld, and the person is told to split the command.
pub const GITHUB_SEPARATE_EN: &str =
    "This command also runs another network program, so the GitHub token was not provided. Run the GitHub command on its own.";
pub const GITHUB_SEPARATE_PT: &str =
    "Este comando também roda outro programa de rede, então o token do GitHub não foi fornecido. Rode o comando do GitHub sozinho.";

/**
 * Where a host folder can be mounted again at its real path (#206).
 *
 * /approved is the sandbox's own name and is always safe. A second bind at the real path is only
 * useful for the folders people actually approve, and mounting it over /etc, /usr or /proc would
 * cover the sandbox's own system with the person's folder. These are the roots that can hold a
 * person's projects; anything else keeps /approved only, as Windows does.
 */
const REAL_PATH_MOUNT_PREFIXES: &[&str] = &[
    "/Users/",
    "/Volumes/",
    "/private/",
    "/home/",
    "/mnt/",
    "/media/",
    "/srv/",
];

fn real_path_mount_allowed(root: &Path) -> bool {
    if cfg!(target_os = "windows") {
        return false;
    }
    let text = root.to_string_lossy();
    REAL_PATH_MOUNT_PREFIXES
        .iter()
        .any(|prefix| text.starts_with(prefix))
}

#[derive(Clone, Debug)]
pub struct HostAccessConfig {
    pub base_url: String,
    pub token: String,
    pub engine: Address,
    pub image: String,
    pub forbidden_paths: Vec<PathBuf>,
    /// The first wait after an ask that failed or was answered at once with nothing.
    pub poll_interval: Duration,
    /// The longest wait between asks. See `DEFAULT_SLOWEST_POLL`.
    pub slowest_poll: Duration,
    /// How long the server is asked to hold an ask for the next operation (`long_poll`).
    pub long_poll_wait: Duration,
    /// How long the folders are held for a server that stopped answering. See `broker_loop`.
    pub server_away_grace: Duration,
    pub operation_timeout: Duration,
    pub output_limit: usize,
    pub memory: String,
    pub memory_swap: String,
    pub cpus: String,
    pub pids_limit: String,
    /// What `gh` and the Git credential helper say when GitHub is not connected (#570). See
    /// `GITHUB_NOT_CONNECTED_EN`.
    pub github_not_connected: String,
    /// What they say when the command also runs another network program (#570). See
    /// `GITHUB_SEPARATE_EN`.
    pub github_separate: String,
    /// Where the folders this computer approved are remembered across a restart (#577). Absent
    /// keeps them session-only, which is what a test broker with no app folder wants.
    pub grants_file: Option<PathBuf>,
    /// The installation root, when this broker belongs to a container deployment (#677). It lets
    /// the broker ask Docker whether the server container is still running before ending folders on
    /// a long poll silence. Absent in tests and embeddings that have no Docker stack.
    pub installation_root: Option<PathBuf>,
    /// Whether there is a container engine to ask at all. The machine (#491) has none: nothing of
    /// this broker can be in a container, and a command without the native engine is refused.
    pub containers: bool,
    /// Native by default on macOS; the container stays as the reserve and for old tests.
    pub engine_mode: EngineMode,
    /// A test or embedding aid: where the native engine keeps its cache, temp, secrets and
    /// process registry. Absent uses the app bundle's Application Support folder.
    pub native_support: Option<PathBuf>,
}

impl HostAccessConfig {
    pub fn new(
        base_url: impl Into<String>,
        token: impl Into<String>,
        engine: Address,
        image: impl Into<String>,
        forbidden_paths: Vec<PathBuf>,
    ) -> Self {
        Self {
            base_url: base_url.into(),
            token: token.into(),
            engine,
            image: image.into(),
            forbidden_paths,
            poll_interval: DEFAULT_POLL_INTERVAL,
            slowest_poll: DEFAULT_SLOWEST_POLL,
            long_poll_wait: crate::long_poll::WAIT,
            server_away_grace: DEFAULT_SERVER_AWAY_GRACE,
            operation_timeout: DEFAULT_OPERATION_TIMEOUT,
            output_limit: DEFAULT_OUTPUT_LIMIT,
            memory: DEFAULT_MEMORY.into(),
            memory_swap: DEFAULT_MEMORY_SWAP.into(),
            cpus: DEFAULT_CPUS.into(),
            pids_limit: DEFAULT_PIDS_LIMIT.into(),
            github_not_connected: GITHUB_NOT_CONNECTED_EN.into(),
            github_separate: GITHUB_SEPARATE_EN.into(),
            grants_file: None,
            installation_root: None,
            containers: true,
            engine_mode: default_engine_mode(),
            native_support: None,
        }
    }

    pub fn with_engine_mode(mut self, mode: EngineMode) -> Self {
        self.engine_mode = mode;
        self
    }

    /// Remember the approved folders in this file, so reopening the app does not ask again (#577).
    pub fn with_grants_file(mut self, path: impl Into<PathBuf>) -> Self {
        self.grants_file = Some(path.into());
        self
    }

    /// The container deployment this broker belongs to (#677), so a slow server is not mistaken
    /// for a stopped one while its folders are held.
    pub fn with_installation_root(mut self, root: impl Into<PathBuf>) -> Self {
        self.installation_root = Some(root.into());
        self
    }
}

#[derive(Clone)]
pub struct HostAccess {
    inner: Arc<Inner>,
}

struct Inner {
    config: HostAccessConfig,
    approval: Arc<dyn HostApprovalUi>,
    instance_label: String,
    state: Mutex<State>,
    /// The container memory limit, computed once from the engine's VM size.
    memory_limits: Mutex<Option<(String, String)>>,
    /// The native engine when the system sandbox is available; None means the container reserve.
    native: Option<Arc<dyn CommandEngine>>,
    /// Advertised once at open and on every poll.
    features: Vec<String>,
    /// Localhost ports the server says to keep closed; defaults cover Turno, WAHA and Postgres.
    blocked_ports: Mutex<Vec<u16>>,
    effect_lock: Mutex<()>,
    /// One writer at a time for the saved folder list: the broker and an operation's own thread
    /// both persist it, and two writers sharing a temporary name can leave a torn file (#577).
    grants_file_lock: Mutex<()>,
}

struct State {
    stopped: bool,
    thread: Option<JoinHandle<()>>,
    grants: HashMap<String, LocalGrant>,
    /// The desktop has handed its current list (even an empty one) to this server in this session.
    /// An empty list still has to be sent once: the server ends the live rows the desktop no
    /// longer holds (#620).
    restore_sent: bool,
    running: HashMap<String, RunningContainer>,
    completed: HashSet<String>,
    canceled_operations: HashSet<String>,
    active_by_operation: HashSet<String>,
    /// How many foreground operations each Bot is running right now.
    active_by_bot: HashMap<String, usize>,
    /// Operations waiting for their Bot's active operation to finish, in arrival order.
    pending_by_bot: HashMap<String, VecDeque<DesktopOperation>>,
    /// The queued operation ids, so a redelivery does not enter the queue twice.
    pending_operations: HashSet<String>,
    /// Commands started with `background: true`, keyed by the process id the Bot received.
    background: HashMap<String, BackgroundProcess>,
    /// What the server let Auto delete and can still put back (#627). Keyed by the undo id the
    /// server made; only this machine has the Trash paths, so this map is the undo's other half.
    undos: HashMap<String, Vec<crate::trash_guard::TrashedFile>>,
    /// Grants loaded from disk whose folder no longer exists (#577), with their person. The ids
    /// still travel to the server so their pending approvals and registry rows end; the grant
    /// itself is not restored.
    vanished: Vec<(String, String)>,
}

#[derive(Clone, Debug)]
struct LocalGrant {
    id: String,
    bot_id: String,
    actor_id: String,
    bot_name: Option<String>,
    root: PathBuf,
    revoked: bool,
    /// The lease was ended by a server/poll failure, not by the person (#665). It is kept in
    /// memory only: the saved list must survive the outage, while every operation stays refused.
    suspended: bool,
    /// The named volume mounted at `/cache` for this grant; removed with the grant.
    cache_volume: String,
}

/// One command a Bot left running in the background.
#[derive(Clone, Debug)]
struct BackgroundProcess {
    process_id: String,
    name: String,
    bot_id: String,
    actor_id: String,
    grant_id: String,
    started_at: Instant,
}

/// One grant as it is kept between runs (#577). The path is the desktop's own fact, exactly as it
/// is in memory; the server never sees it except in the restore request it already receives.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredGrant {
    grant_id: String,
    bot_id: String,
    actor_id: String,
    #[serde(default)]
    bot_name: Option<String>,
    root: String,
}

#[derive(Debug, Default, Deserialize, Serialize)]
struct StoredGrants {
    #[serde(default)]
    grants: Vec<StoredGrant>,
}

#[derive(Clone, Debug)]
struct RunningContainer {
    name: String,
    operation_id: String,
    actor_id: String,
    grant_id: Option<String>,
}

#[derive(Debug)]
pub enum HostAccessError {
    InvalidConfig(String),
    Runtime(String),
    Http(String),
    Denied(String),
    Io(String),
}

impl std::fmt::Display for HostAccessError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            HostAccessError::InvalidConfig(message)
            | HostAccessError::Runtime(message)
            | HostAccessError::Http(message)
            | HostAccessError::Denied(message)
            | HostAccessError::Io(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for HostAccessError {}

pub type HostAccessResult<T> = Result<T, HostAccessError>;

pub trait HostApprovalUi: Send + Sync + 'static {
    fn choose_folder(&self, request: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder>;
    fn confirm_write(&self, request: &WritePrompt) -> HostAccessResult<()>;
    fn confirm_command(&self, request: &CommandPrompt) -> HostAccessResult<()>;
    /// The folder grant ended. Standing choices for it must not silently allow writes if the same
    /// folder is approved again (#562 item 5).
    fn forget_folder(&self, _bot_id: &str, _root: &Path) {}
}

pub struct DenyAllApprovalUi;

impl HostApprovalUi for DenyAllApprovalUi {
    fn choose_folder(&self, _: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder> {
        Err(HostAccessError::Denied(
            "Native folder approval is not wired.".into(),
        ))
    }

    fn confirm_write(&self, _: &WritePrompt) -> HostAccessResult<()> {
        Err(HostAccessError::Denied(
            "Native write approval is not wired.".into(),
        ))
    }

    fn confirm_command(&self, _: &CommandPrompt) -> HostAccessResult<()> {
        Err(HostAccessError::Denied(
            "Native command approval is not wired.".into(),
        ))
    }
}

#[derive(Clone, Debug)]
pub struct ChooseFolderPrompt {
    pub operation_id: String,
    pub bot_id: String,
    pub actor_id: String,
    pub bot_name: Option<String>,
    pub writable_requested: bool,
}

#[derive(Clone, Debug)]
pub struct ApprovedFolder {
    pub root: PathBuf,
}

#[derive(Clone, Debug)]
pub struct WritePrompt {
    pub operation_id: String,
    pub bot_id: String,
    pub bot_name: Option<String>,
    pub root: PathBuf,
    pub relative_path: String,
    pub content: String,
    pub writable: bool,
    /// The conversation that asked, so a write allowed for it is not asked again in it.
    pub conversation_id: Option<String>,
}

#[derive(Clone, Debug)]
pub struct CommandPrompt {
    pub operation_id: String,
    pub bot_id: String,
    pub bot_name: Option<String>,
    pub root: PathBuf,
    /// The folder on this computer the command runs in, when it is not the approved folder itself.
    pub working_directory: Option<PathBuf>,
    pub command: String,
    pub writable: bool,
    /// The server classified this as a write or a send, even when the folder is mounted read-only.
    pub write_intent: bool,
    /// The server's classifier said this command can delete or overwrite. It always asks.
    pub destructive: bool,
    /// The conversation that asked, so a write allowed for it is not asked again in it.
    pub conversation_id: Option<String>,
    /// The member's OpenBot setting after the team cap, as the server sent it.
    pub command_policy: CommandPolicy,
}

/// Commands on this computer: ask every time, always allow, or never.
///
/// The server sends the member's setting after the admin cap (the stricter applies). It is parsed
/// leniently and toward caution: a missing or unrecognised value is `Ask`, so a newer server can
/// never loosen an older desktop by sending a word it does not know.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommandPolicy {
    Ask,
    Allow,
    Never,
}

impl CommandPolicy {
    pub fn from_wire(value: Option<&str>) -> Self {
        match value {
            Some("allow") => CommandPolicy::Allow,
            Some("never") => CommandPolicy::Never,
            _ => CommandPolicy::Ask,
        }
    }
}

/// What the native layer does with one command.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommandApproval {
    /// Refused on this machine too, whatever the server let through.
    Refuse,
    /// Read-only, or a write the person already allowed for this conversation or this agent.
    Proceed,
    /// Show the dialog. `offer_conversation` adds "Allow in this conversation";
    /// `offer_agent` adds "Always for this agent".
    Ask {
        offer_conversation: bool,
        offer_agent: bool,
    },
}

/**
The CEO's floor for commands in an approved folder (#562 item 5).

READS RUN DIRECTLY. A command the desktop is not going to let write the folder (`writable` false)
does not ask. The mount is read-only, so a command that tries anyway fails inside the sandbox.

WRITES AND SENDS ASK ONCE. A writable command, a send the server classified (`git push`, a GitHub
write, a POST), and a file write ask the first time in a conversation; after "Allow in this
conversation" (or "Always for this agent") they proceed there. `CommandPolicy::Ask` and
`CommandPolicy::Allow` do not make it stricter: the person's setting is a floor for `never`, not a
second approval loop.

DESTRUCTIVE ALWAYS ASKS. The server's classifier is the authority; a destructive command asks even
when the conversation or the agent was allowed before, and neither standing choice is offered.
*/
pub fn command_approval(
    policy: CommandPolicy,
    destructive: bool,
    write_intent: bool,
    conversation_available: bool,
    conversation_allowed: bool,
    agent_allowed: bool,
) -> CommandApproval {
    if policy == CommandPolicy::Never {
        return CommandApproval::Refuse;
    }
    if destructive {
        return CommandApproval::Ask {
            offer_conversation: false,
            offer_agent: false,
        };
    }
    if !write_intent || conversation_allowed || agent_allowed {
        return CommandApproval::Proceed;
    }
    CommandApproval::Ask {
        offer_conversation: conversation_available,
        offer_agent: true,
    }
}

/**
 * WHETHER A WRITE LANDS OUTSIDE THE GRANTED FOLDER (#600). The server cannot answer this: it runs
 * in a container and an absolute path there says nothing about the person's disk. This desktop
 * resolves the path against the folder the person granted (or the command's `cwd`, when it names
 * one), following links and `..`. A target that does not exist yet is resolved through its nearest
 * existing parent, so a link in a parent folder is still caught. Anything unreadable counts as
 * outside: the sentence on the card must not promise "inside" when the path could not be proved.
 */
pub fn write_target_outside_grant(root: &Path, cwd: Option<&Path>, target: &str) -> bool {
    let Ok(root) = fs::canonicalize(root) else {
        return true;
    };
    let target = target.trim();
    if target.is_empty() {
        return true;
    }
    let target = Path::new(target);
    let base = match cwd {
        Some(cwd) if cwd.is_absolute() => cwd.to_path_buf(),
        _ => root.clone(),
    };
    let raw = if target.is_absolute() {
        target.to_path_buf()
    } else {
        base.join(target)
    };
    match canonical_with_missing(&raw) {
        Some(resolved) => !path_contains(&root, &resolved),
        None => true,
    }
}

/// `canonicalize` for a path that may not exist yet: the nearest existing ancestor is resolved (so
/// links are followed), and the missing tail is applied lexically, with `..` popping a component.
fn canonical_with_missing(path: &Path) -> Option<PathBuf> {
    let mut existing = path.to_path_buf();
    let mut missing: Vec<std::ffi::OsString> = Vec::new();
    loop {
        match fs::symlink_metadata(&existing) {
            Ok(_) => {
                let mut resolved = fs::canonicalize(&existing).ok()?;
                for part in missing.iter().rev() {
                    match part.to_str()? {
                        "." => {}
                        ".." => {
                            resolved.pop();
                        }
                        _ => resolved.push(part),
                    }
                }
                return Some(resolved);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                missing.push(existing.file_name()?.to_os_string());
                if !existing.pop() {
                    return None;
                }
            }
            Err(_) => return None,
        }
    }
}

/// Folders where the person told this computer to stop asking about one Bot's commands.
///
/// Kept in the desktop app's own configuration directory, never on the server: approval on this
/// computer is collected here. Keyed by Bot and folder path because grants are session-only and
/// their ids do not survive a restart. A file that cannot be read counts as empty, so a damaged
/// file asks again rather than allowing.
#[derive(Clone, Debug)]
pub struct LocalCommandAllowList {
    path: PathBuf,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct AllowListFile {
    /// The beta.11 "always allow in this folder" list. Reads no longer ask, so it is kept only so
    /// an older file still parses; it never authorizes a write.
    #[serde(default)]
    folders: Vec<AllowedFolder>,
    #[serde(default)]
    conversations: Vec<AllowedConversation>,
    #[serde(default)]
    agents: Vec<AllowedAgent>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct AllowedFolder {
    bot_id: String,
    root: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct AllowedConversation {
    bot_id: String,
    root: String,
    conversation_id: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct AllowedAgent {
    bot_id: String,
    root: String,
}

impl LocalCommandAllowList {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    fn read(&self) -> AllowListFile {
        fs::read(&self.path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn entry(bot_id: &str, root: &Path) -> AllowedFolder {
        AllowedFolder {
            bot_id: bot_id.into(),
            root: root.to_string_lossy().into_owned(),
        }
    }

    pub fn allows(&self, bot_id: &str, root: &Path) -> bool {
        self.read().folders.contains(&Self::entry(bot_id, root))
    }

    fn conversation_entry(bot_id: &str, root: &Path, conversation_id: &str) -> AllowedConversation {
        AllowedConversation {
            bot_id: bot_id.into(),
            root: root.to_string_lossy().into_owned(),
            conversation_id: conversation_id.into(),
        }
    }

    fn agent_entry(bot_id: &str, root: &Path) -> AllowedAgent {
        AllowedAgent {
            bot_id: bot_id.into(),
            root: root.to_string_lossy().into_owned(),
        }
    }

    /// A write the person allowed for one conversation of this Bot in this folder.
    pub fn allows_write_in_conversation(
        &self,
        bot_id: &str,
        root: &Path,
        conversation_id: &str,
    ) -> bool {
        self.read()
            .conversations
            .contains(&Self::conversation_entry(bot_id, root, conversation_id))
    }

    /// A write the person allowed for this Bot in this folder, across conversations.
    pub fn allows_write_for_agent(&self, bot_id: &str, root: &Path) -> bool {
        self.read()
            .agents
            .contains(&Self::agent_entry(bot_id, root))
    }

    fn write(&self, file: &AllowListFile) -> HostAccessResult<()> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|error| HostAccessError::Io(error.to_string()))?;
        }
        let bytes = serde_json::to_vec_pretty(file)
            .map_err(|error| HostAccessError::Io(error.to_string()))?;
        let temporary = self.path.with_extension("json.tmp");
        fs::write(&temporary, bytes).map_err(|error| HostAccessError::Io(error.to_string()))?;
        fs::rename(&temporary, &self.path).map_err(|error| HostAccessError::Io(error.to_string()))
    }

    pub fn remember(&self, bot_id: &str, root: &Path) -> HostAccessResult<()> {
        let mut file = self.read();
        let entry = Self::entry(bot_id, root);
        if !file.folders.contains(&entry) {
            file.folders.push(entry);
        }
        self.write(&file)
    }

    pub fn remember_write_in_conversation(
        &self,
        bot_id: &str,
        root: &Path,
        conversation_id: &str,
    ) -> HostAccessResult<()> {
        let mut file = self.read();
        let entry = Self::conversation_entry(bot_id, root, conversation_id);
        if !file.conversations.contains(&entry) {
            file.conversations.push(entry);
        }
        self.write(&file)
    }

    pub fn remember_write_for_agent(&self, bot_id: &str, root: &Path) -> HostAccessResult<()> {
        let mut file = self.read();
        let entry = Self::agent_entry(bot_id, root);
        if !file.agents.contains(&entry) {
            file.agents.push(entry);
        }
        self.write(&file)
    }

    /// Ends every standing write choice for this Bot in this folder, not only the read-only list.
    pub fn forget(&self, bot_id: &str, root: &Path) -> HostAccessResult<()> {
        let mut file = self.read();
        let entry = Self::entry(bot_id, root);
        file.folders.retain(|folder| folder != &entry);
        file.conversations.retain(|conversation| {
            conversation.bot_id != bot_id || conversation.root != entry.root
        });
        file.agents
            .retain(|agent| agent.bot_id != bot_id || agent.root != entry.root);
        self.write(&file)
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopOperation {
    operation_id: String,
    kind: HostOperationKind,
    bot_id: String,
    actor_id: String,
    bot_name: Option<String>,
    grant_id: Option<String>,
    target_operation_id: Option<String>,
    relative_path: Option<String>,
    content: Option<String>,
    command: Option<String>,
    /// For `run_command`: how long this one command may run, in milliseconds.
    timeout_ms: Option<u64>,
    /// For `run_command`: leave it running and answer with a process id.
    background: Option<bool>,
    /// For `read_file`: the first line (1-based) and how many lines (at most 2000).
    start_line: Option<u64>,
    line_count: Option<u64>,
    /// For `edit_file`: the exact text to replace and what replaces it.
    old_text: Option<String>,
    new_text: Option<String>,
    replace_all: Option<bool>,
    /// For `command_status` / `command_stop`: the id the background command returned.
    process_id: Option<String>,
    /// For `command_status`: how long to wait for an exit, at most 30000 ms.
    wait_ms: Option<u64>,
    writable: Option<bool>,
    /// The server classified this as a write or a send, even when the folder is mounted read-only.
    write_intent: Option<bool>,
    /// The conversation that asked, when the server has one (#562 item 5). "Allow in this
    /// conversation" is kept against it on this computer.
    conversation_id: Option<String>,
    /// The server's gate has already decided this operation, so the native box would be a second
    /// approval for the same action. Absent from an older server keeps the #562 floor as it was.
    skip_confirmation: Option<bool>,
    /// For `restore`: which Auto deletion to put back.
    undo_id: Option<String>,
    /// For `restore`: the paths the server persisted, so the desktop does not depend on its own
    /// memory of the Trash (#627).
    undo_files: Option<Vec<UndoFile>>,
    /// The server's verdict for this command (#570): `attached` may receive the TurnoGit token;
    /// `separate` runs another network program and must not; absent means the command needs no
    /// GitHub at all. Text, so an older/newer server cannot make this desktop misread the poll.
    github_access: Option<String>,
    /// For `github_access: "remote"`: the named git remote the command touches (or `origin`).
    github_remote: Option<String>,
    /// Kept as text and parsed by `CommandPolicy::from_wire`, so an unknown value is `Ask` rather
    /// than a poll response this desktop cannot read.
    command_policy: Option<String>,
    /// `full` when the server allowed this command outside the system sandbox (#645); absent or
    /// `workspace` keeps the protection. Text for the same reason as `command_policy`.
    access: Option<String>,
    /// Why the server judged this command destructive, in pt-BR. Present means it always asks.
    destructive_reason: Option<String>,
    /// `git` means a history operation the person may allow once; absent or `delete` keeps the
    /// #147 Trash guard (a simple rm goes to the Trash, a danger that cannot be undone is refused).
    destructive_kind: Option<String>,
    expires_at: Option<u64>,
    #[serde(skip, default = "now_millis")]
    received_at_ms: u128,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum HostOperationKind {
    ChooseFolder,
    ListFiles,
    ReadFile,
    WriteFile,
    EditFile,
    RunCommand,
    CommandStatus,
    CommandStop,
    Restore,
    Cancel,
    Stop,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopPollResponse {
    operations: Vec<DesktopOperation>,
    #[serde(rename = "leaseMs")]
    _lease_ms: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopResult {
    operation_id: String,
    ok: bool,
    result: Option<serde_json::Value>,
    grant: Option<DesktopGrantResult>,
    error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopGrantResult {
    grant_id: String,
    display_name: String,
    /// The canonical folder on this computer. The server uses it to map an absolute path back to
    /// this grant (#206); the sandbox still receives only a relative path.
    root: String,
    writable: bool,
}

/// One file an Auto deletion moved: where it was, and the path the Trash gave it (#627).
#[derive(Clone, Debug, Serialize, Deserialize)]
struct UndoFile {
    origin: String,
    trashed: String,
}

struct OperationSuccess {
    output: Option<String>,
    /// A structured answer (background process id, status), preferred over `output`.
    json: Option<serde_json::Value>,
    grant: Option<OperationGrant>,
    /// Present only for an Auto deletion whose files went to the Trash with an undo id.
    undo_files: Option<Vec<UndoFile>>,
}

struct OperationGrant {
    grant_id: String,
    display_name: String,
    /// The canonical folder on this computer. Session-only on the server; never persisted there.
    root: String,
    writable: bool,
}

impl OperationSuccess {
    fn output(output: String) -> Self {
        Self {
            output: Some(output),
            json: None,
            grant: None,
            undo_files: None,
        }
    }

    fn json(value: serde_json::Value) -> Self {
        Self {
            output: None,
            json: Some(value),
            grant: None,
            undo_files: None,
        }
    }

    fn with_undo(mut self, files: Vec<UndoFile>) -> Self {
        self.undo_files = Some(files);
        self
    }

    fn empty() -> Self {
        Self {
            output: None,
            json: None,
            grant: None,
            undo_files: None,
        }
    }
}

/// What a container ran and what it exited with.
///
/// A command that ran and failed is an answer, not an engine failure (#562): the Bot needs the
/// exit code and the command's own words to fix it. Only creating or starting the container, or
/// the sandbox stopping it for time or memory, is a `HostAccessError`.
struct ContainerRun {
    exit_code: i64,
    output: String,
}

impl ContainerRun {
    /// What the Bot reads for a command. Exit zero keeps the command's own output exactly as it was;
    /// a failure names the code first, so the model cannot mistake it for success.
    fn for_the_bot(self) -> String {
        if self.exit_code == 0 {
            self.output
        } else if self.output.trim().is_empty() {
            format!("Exit code: {}", self.exit_code)
        } else {
            format!("Exit code: {}\n{}", self.exit_code, self.output)
        }
    }

    /// The output of an operation that has no meaning when the script failed (reading, listing,
    /// writing). Kept as an error so the existing sentences still reach the person.
    fn into_output(self) -> HostAccessResult<String> {
        if self.exit_code == 0 {
            Ok(self.output)
        } else {
            Err(HostAccessError::Runtime(format!(
                "Host operation exited with code {}: {}",
                self.exit_code, self.output
            )))
        }
    }
}

/// The GitHub token for one command, and nothing after it (#570).
///
/// THE TOKEN IS A FILE FIRST. It is 0600 in a 0700 folder on the host, and the container mounts
/// that folder read-only at `GITHUB_MOUNT`, outside the person's folder, so the value is never in
/// the container's create arguments or `inspect`. The command's own shell reads it into `GH_TOKEN`
/// immediately before running the command, which is what `gh`, git's helper and a script that uses
/// `$GH_TOKEN` see. Dropping this removes both the mount and the file, and it is dropped only
/// after the container has been removed.
///
/// `not_connected` is the server saying the person has no GitHub link: the command still runs,
/// and `gh`/git print the sentence from `HostAccessConfig::github_not_connected` instead of asking
/// for `gh auth login`. An empty credential (the server did not answer) leaves the command exactly
/// as it was, because "offline" is not "not connected".
struct GithubCredential {
    directory: Option<PathBuf>,
    not_connected: bool,
    separate: bool,
}

impl GithubCredential {
    fn attached(directory: PathBuf) -> Self {
        Self {
            directory: Some(directory),
            not_connected: false,
            separate: false,
        }
    }

    fn not_connected() -> Self {
        Self {
            directory: None,
            not_connected: true,
            separate: false,
        }
    }

    /// The command calls `gh`/git but also runs another network program: no token, and `gh`/git
    /// say to split the line.
    fn separate() -> Self {
        Self {
            directory: None,
            not_connected: false,
            separate: true,
        }
    }

    fn unavailable() -> Self {
        Self {
            directory: None,
            not_connected: false,
            separate: false,
        }
    }

    /// What the command's own shell runs first: `GH_TOKEN` in the environment, from the file, so a
    /// script that uses `$GH_TOKEN` directly works as the issue asks. The value is read inside the
    /// container, so it is never in the container's create arguments or `inspect`.
    fn shell_preamble(&self) -> &'static str {
        if self.directory.is_some() {
            "GH_TOKEN=$(cat /run/turno-github/token); export GH_TOKEN; "
        } else {
            ""
        }
    }

    /// A 0700 folder holding a 0600 `token` file. The container runs as this same person, so it
    /// reads the file; nothing outside this app's user can.
    fn write(token: &str) -> std::io::Result<PathBuf> {
        let directory = std::env::temp_dir().join(fresh_id("openbot-github-token"));
        fs::create_dir(&directory)?;
        let prepared = (|| {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&directory, fs::Permissions::from_mode(0o700))?;
            }
            let path = directory.join("token");
            fs::write(&path, token.as_bytes())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
            }
            Ok(())
        })();
        match prepared {
            Ok(()) => Ok(directory),
            Err(error) => {
                let _ = fs::remove_dir_all(&directory);
                Err(error)
            }
        }
    }
}

impl Drop for GithubCredential {
    fn drop(&mut self) {
        if let Some(directory) = &self.directory {
            let _ = fs::remove_dir_all(directory);
        }
    }
}

/// The person's TurnoGit token for one approved command, or the sentence that says how to connect
/// one (#570). The answer is never logged and never returned as a value: it becomes a 0600 file.
fn fetch_github_credential(
    client: &Client,
    base_url: &str,
    token: &str,
    operation_id: &str,
    remote_host: Option<&str>,
) -> GithubCredential {
    let url = endpoint(
        base_url,
        &format!("/api/host-access/desktop/operations/{operation_id}/github-token"),
    );
    let request = client.get(url).bearer_auth(token);
    let request = match remote_host {
        Some(host) => request.query(&[("remoteHost", host)]),
        None => request,
    };
    let response = match request.send() {
        Ok(response) => response,
        Err(error) => {
            log::warn!("[host access] could not ask for this command's GitHub token: {error}");
            return GithubCredential::unavailable();
        }
    };
    if !response.status().is_success() {
        let status = response.status();
        /*
         * THE CODE, NOT ANY 404. An older server has no such door and answers its own 404; telling
         * the person to connect GitHub then would be a lie. Only this server's short code means
         * "not connected".
         */
        let code = response.text().unwrap_or_default();
        if status == reqwest::StatusCode::NOT_FOUND && code.trim() == "github_not_connected" {
            return GithubCredential::not_connected();
        }
        log::warn!("[host access] the GitHub token door answered HTTP {status}");
        return GithubCredential::unavailable();
    }
    let token = match response.text() {
        Ok(text) => text.trim().to_string(),
        Err(error) => {
            log::warn!("[host access] this command's GitHub token could not be read: {error}");
            return GithubCredential::unavailable();
        }
    };
    if token.is_empty() {
        return GithubCredential::unavailable();
    }
    match GithubCredential::write(&token) {
        Ok(directory) => GithubCredential::attached(directory),
        Err(error) => {
            log::warn!("[host access] this command's GitHub token could not be prepared: {error}");
            GithubCredential::unavailable()
        }
    }
}

/// The host one named git remote resolves to, read on the host with
/// `git -C <folder> remote get-url <name>` (#570).
///
/// THE HOST RUNS THIS, NOT THE SANDBOX: the folder is the person's own, the command is read-only, and
/// no token exists yet. `git` itself resolves `insteadOf`, includes and a worktree's `.git` file the
/// way the later `git push` will, which reading the file by hand does not. A missing `git`, a remote
/// that is not configured, or a URL with embedded credentials is no token.
fn git_remote_host(
    root: &Path,
    working_directory: Option<&Path>,
    remote: Option<&str>,
) -> Option<&'static str> {
    let folder = working_directory.unwrap_or(root);
    if !folder.starts_with(root) {
        return None;
    }
    let mut command = crate::quiet::command("git");
    command
        .arg("-C")
        .arg(folder)
        .args(["remote", "get-url", remote.unwrap_or("origin")])
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null());
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let url = String::from_utf8(output.stdout).ok()?;
    github_https_host(url.trim())
}

/// `github.com` when the URL is the HTTPS remote the git credential helper can use, otherwise null.
///
/// Credentials embedded in the URL are refused: the token belongs in the helper, not in a URL that
/// would be copied into a config, a log or a child process.
fn github_https_host(url: &str) -> Option<&'static str> {
    let parsed = reqwest::Url::parse(url).ok()?;
    if parsed.scheme() != "https" || parsed.host_str() != Some("github.com") {
        return None;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    if parsed.port().is_some_and(|port| port != 443) {
        return None;
    }
    Some("github.com")
}

impl HostAccess {
    pub fn start(
        base_url: impl Into<String>,
        token: impl Into<String>,
        engine: Address,
        image: impl Into<String>,
        forbidden_paths: Vec<PathBuf>,
    ) -> HostAccessResult<Self> {
        Self::start_with_approval(
            HostAccessConfig::new(base_url, token, engine, image, forbidden_paths),
            Arc::new(DenyAllApprovalUi),
        )
    }

    pub fn start_with_approval(
        config: HostAccessConfig,
        approval: Arc<dyn HostApprovalUi>,
    ) -> HostAccessResult<Self> {
        validate_config(&config)?;
        /*
         * THE FOLDERS THIS COMPUTER APPROVED COME BACK WITH IT (#577). A folder is the desktop's
         * to keep: the server's registry records the permission without the path, so a broker that
         * starts with an empty map left the Bot reading "no folders" while the database still had
         * live grants. Loading the file here is the whole reattachment; the broker hands them back
         * to the server on its first poll and no native box is drawn.
         */
        let (grants, vanished) = match config.grants_file.as_deref() {
            Some(path) => load_grants(path, &config.forbidden_paths),
            None => (Vec::new(), Vec::new()),
        };
        if !vanished.is_empty() {
            if let Some(path) = config.grants_file.as_deref() {
                let kept = grants.iter().map(stored_of).collect::<Vec<_>>();
                if let Err(error) = write_grants(path, &kept) {
                    log::warn!("[host access] could not forget the folders that vanished: {error}");
                }
            }
        }
        #[cfg(target_os = "macos")]
        let native: Option<Arc<dyn CommandEngine>> =
            choose_native_engine(config.engine_mode, || {
                let engine = match config.native_support.as_ref() {
                    Some(support) => MacEngine::with_support(support.clone()),
                    None => MacEngine::new(),
                };
                engine
                    .map(|engine| Arc::new(engine) as Arc<dyn CommandEngine>)
                    .map_err(|error| error.0)
            });
        #[cfg(target_os = "windows")]
        let native: Option<Arc<dyn CommandEngine>> =
            choose_native_engine(config.engine_mode, || {
                WindowsEngine::new()
                    .map(|engine| Arc::new(engine) as Arc<dyn CommandEngine>)
                    .map_err(|error| error.0)
            });
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let native: Option<Arc<dyn CommandEngine>> = None;
        let mut features = CONTRACT_FEATURES
            .iter()
            .map(|feature| (*feature).to_string())
            .collect::<Vec<_>>();
        match native.as_ref() {
            Some(engine) => features.extend(engine.features()),
            None => {
                features.push("os.linux".into());
                features.push("shell.sh".into());
            }
        }
        let localhost_ports = blocked_localhost_ports(&config.base_url);
        let inner = Arc::new(Inner {
            config,
            approval,
            instance_label: fresh_id("host-instance"),
            native,
            features,
            blocked_ports: Mutex::new(localhost_ports),
            effect_lock: Mutex::new(()),
            grants_file_lock: Mutex::new(()),
            memory_limits: Mutex::new(None),
            state: Mutex::new(State {
                stopped: false,
                thread: None,
                grants: grants
                    .into_iter()
                    .map(|grant| (grant.id.clone(), grant))
                    .collect(),
                restore_sent: false,
                running: HashMap::new(),
                completed: HashSet::new(),
                canceled_operations: HashSet::new(),
                active_by_operation: HashSet::new(),
                active_by_bot: HashMap::new(),
                pending_by_bot: HashMap::new(),
                pending_operations: HashSet::new(),
                background: HashMap::new(),
                undos: HashMap::new(),
                vanished,
            }),
        });
        let thread_inner = inner.clone();
        let handle = thread::Builder::new()
            .name("openbot-host-access".into())
            .spawn(move || broker_loop(thread_inner))
            .map_err(|error| {
                HostAccessError::Runtime(format!("Could not start host access broker: {error}"))
            })?;
        inner.state.lock().expect("host state poisoned").thread = Some(handle);
        Ok(Self { inner })
    }

    /// The folder one live grant names (#600). The approval card asks for it to classify a write
    /// target against the real path, instead of trusting a path the page sent.
    pub fn grant_root(&self, grant_id: &str) -> Option<PathBuf> {
        let state = self.inner.state.lock().ok()?;
        state
            .grants
            .get(grant_id)
            .filter(|grant| !grant.revoked)
            .map(|grant| grant.root.clone())
    }

    /// `stop`, with the machine the engine runs in stopped: the containers stopped with it, and an
    /// engine that cannot answer is asked nothing.
    pub fn stop_with_machine_stopped(&self) {
        /*
         * THE FOLDERS ARE THE PERSON'S, NOT THIS SESSION'S (#577). A quit, an update or a Stop
         * ends the run, not the approval: write the live list before the grants are marked ended
         * here, so the next launch can hand them back without a native box. A grant the person
         * removed is already `revoked` and is left out by `persist_grants`.
         */
        self.inner.persist_grants();
        let _effect = self
            .inner
            .effect_lock
            .lock()
            .expect("host effect lock poisoned");
        if let Some(engine) = self.inner.native.as_ref() {
            engine.shutdown();
        }
        let mut state = self.inner.state.lock().expect("host state poisoned");
        state.stopped = true;
        for grant in state.grants.values_mut() {
            grant.revoked = true;
        }
        state.running.clear();
    }

    pub fn stop(&self) -> HostAccessResult<()> {
        self.inner.persist_grants();
        let _effect = self
            .inner
            .effect_lock
            .lock()
            .expect("host effect lock poisoned");
        let running = {
            let mut state = self.inner.state.lock().expect("host state poisoned");
            state.stopped = true;
            for grant in state.grants.values_mut() {
                grant.revoked = true;
            }
            state.running.values().cloned().collect::<Vec<_>>()
        };
        let mut failed = Vec::new();
        for container in &running {
            if let Err(error) = self.inner.remove_container(&container.name) {
                failed.push(format!("{}: {error}", container.name));
            }
        }
        if let Some(engine) = self.inner.native.as_ref() {
            engine.shutdown();
        }
        if failed.is_empty() {
            let volumes = {
                let state = self.inner.state.lock().expect("host state poisoned");
                state
                    .grants
                    .values()
                    .map(|grant| grant.cache_volume.clone())
                    .collect::<Vec<_>>()
            };
            for volume in volumes {
                self.inner.remove_cache_volume(&volume);
            }
            self.inner
                .state
                .lock()
                .expect("host state poisoned")
                .running
                .clear();
            self.inner.verify_no_owned_containers()
        } else {
            Err(HostAccessError::Runtime(format!(
                "Could not remove host containers: {}",
                failed.join(", ")
            )))
        }
    }
}

impl Drop for HostAccess {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

/// Why asking the server failed: it gave no answer at all, or it answered with something else.
#[derive(Debug)]
enum ServerFailure {
    /// Nothing answered: the server is not running, is starting, or did not answer in time.
    NoAnswer(String),
    /// It answered, and not as it should: another token, an older server, an unreadable body.
    Answered(String),
}

/// What one ask for the next operation came back with.
///
/// Ported from CopilotKit/OpenBot, #2663 (MIT).
struct Polled {
    operation: Option<DesktopOperation>,
    answer: crate::long_poll::Answer,
}

impl std::fmt::Display for ServerFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoAnswer(said) | Self::Answered(said) => f.write_str(said),
        }
    }
}

/// Whether the server process is still alive, asked by the folder broker before it ever decides
/// the server is gone (#577, #780). Uses `/live` so a brief database lock does not revoke folders;
/// if `/live` answers 404 (an older server image that predates #780), falls back to `/health`.
fn server_health(client: &Client, base_url: &str) -> bool {
    let base = base_url.trim_end_matches('/');
    let Ok(response) = client.get(format!("{base}/live")).send() else {
        return false;
    };
    if response.status().is_success() {
        return true;
    }
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return client
            .get(format!("{base}/health"))
            .send()
            .ok()
            .is_some_and(|fallback| fallback.status().is_success());
    }
    false
}

/// Whether the server's container is still running, for a broker that belongs to a container
/// deployment (#677). `None`/no installation root is false, which keeps every test and embedding
/// with no Docker on the older health-only path.
fn server_container_running(config: &HostAccessConfig) -> bool {
    let Some(root) = config.installation_root.as_deref() else {
        return false;
    };
    crate::stack::running_server(&config.engine, root)
        .map(|server| server.is_some())
        .unwrap_or(false)
}

/// A slow server is not a stopped one: its health route or its container is enough to keep the
/// folders (#677).
fn server_still_up(health: Option<&Client>, config: &HostAccessConfig) -> bool {
    health.is_some_and(|client| server_health(client, &config.base_url))
        || server_container_running(config)
}

/// A reopening the server could not take because it is busy, rather than because it refuses this
/// desktop. 5xx is the server's own trouble; 401/403/404 are decisions and end the folders.
fn transient_reopening_answer(error: &str) -> bool {
    error.contains("HTTP 5")
}

/// One held grant as the file keeps it.
fn stored_of(grant: &LocalGrant) -> StoredGrant {
    StoredGrant {
        grant_id: grant.id.clone(),
        bot_id: grant.bot_id.clone(),
        actor_id: grant.actor_id.clone(),
        bot_name: grant.bot_name.clone(),
        root: plain_path(&grant.root),
    }
}

/// The grants this computer approved in a previous run (#577), and the ids whose folder is gone.
///
/// A path that no longer exists is not restored: the folder is what the person approved, and the
/// server ends its row through the `vanished` ids. A path that now falls under a forbidden folder
/// (the installation folder, for one) is treated the same way.
fn load_grants(
    path: &Path,
    forbidden_paths: &[PathBuf],
) -> (Vec<LocalGrant>, Vec<(String, String)>) {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(_) => return (Vec::new(), Vec::new()),
    };
    let stored = match serde_json::from_str::<StoredGrants>(&raw) {
        Ok(stored) => stored,
        Err(error) => {
            log::warn!("[host access] the saved folder list could not be read: {error}");
            return (Vec::new(), Vec::new());
        }
    };
    let mut grants = Vec::new();
    let mut vanished = Vec::new();
    for entry in stored.grants {
        let root = PathBuf::from(&entry.root);
        // Canonical, as the picker's grant is: the sandbox mounts and the relative-path checks
        // compare against the real path, and `/var` on the Mac is a link to `/private/var`.
        let root = match canonical(&root) {
            Ok(root)
                if root.is_dir()
                    && validate_grant_root(&root, forbidden_paths).is_ok()
                    && validate_mount_path(&root).is_ok() =>
            {
                root
            }
            _ => {
                vanished.push((entry.grant_id.clone(), entry.actor_id.clone()));
                continue;
            }
        };
        let cache_volume = cache_volume_for(&entry.grant_id);
        grants.push(LocalGrant {
            id: entry.grant_id,
            bot_id: entry.bot_id,
            actor_id: entry.actor_id,
            bot_name: entry.bot_name,
            root,
            revoked: false,
            suspended: false,
            cache_volume,
        });
    }
    (grants, vanished)
}

/// Write the list atomically and owner-only: the paths in it are the person's own folders.
fn write_grants(path: &Path, grants: &[StoredGrant]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let body = serde_json::to_vec_pretty(&StoredGrants {
        grants: grants.to_vec(),
    })
    .map_err(std::io::Error::other)?;
    let temporary = path.with_extension("json.tmp");
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let mut file = fs::OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .mode(0o600)
            .open(&temporary)?;
        file.write_all(&body)?;
        file.sync_all()?;
    }
    #[cfg(not(unix))]
    fs::write(&temporary, &body)?;
    fs::rename(&temporary, path)
}

fn broker_loop(inner: Arc<Inner>) {
    let client = match Client::builder().timeout(Duration::from_secs(15)).build() {
        Ok(client) => client,
        Err(error) => {
            log::error!("[host access] could not create its HTTP client: {error}");
            return;
        }
    };
    // One second is enough for the server's own health route; a busy status route is another story.
    let health = Client::builder()
        .timeout(Duration::from_secs(1))
        .build()
        .ok();
    // The held ask, on a client of its own that Stop can hang up on (`next_operation`).
    // Ported from CopilotKit/OpenBot, #2663 (MIT).
    let asking = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| error.to_string())
        .and_then(|runtime| {
            reqwest::Client::builder()
                .build()
                .map(|client| (runtime, client))
                .map_err(|error| error.to_string())
        });
    let (runtime, long_poll) = match asking {
        Ok(asking) => asking,
        Err(error) => {
            log::error!("[host access] could not create its HTTP client: {error}");
            return;
        }
    };
    let mut pace =
        crate::long_poll::Pace::new(inner.config.poll_interval, inner.config.slowest_poll);
    /*
     * THE FOLDERS THIS APP HELD ARE HANDED BACK BEFORE THE FIRST POLL (#577). The server's registry
     * may still have the grants while its broker has forgotten them, and the desktop's own file is
     * the only place the paths live. Both requests are retried until the server answers; a folder
     * whose path vanished travels in `grantIds` so its approval and row end instead of dangling.
     */
    let started_at_ms = now_millis();
    let mut adopted = match inner.adopt_server_grants(&client) {
        Ok(_) => true,
        Err(ServerFailure::NoAnswer(error)) => {
            log::info!(
                "[host access] the server is not up yet; its folders will be picked up when it answers: {error}"
            );
            false
        }
        Err(ServerFailure::Answered(error)) => {
            // A server that does not know the route is up; asking again changes nothing.
            log::warn!("[host access] this server did not offer its folders to reopen: {error}");
            true
        }
    };
    let mut opened = if adopted {
        match inner.post_desktop_opened(&client, started_at_ms) {
            Ok(()) => true,
            Err(ServerFailure::NoAnswer(error)) => {
                log::info!(
                    "[host access] the server is not up yet; the folders will be handed back when it answers: {error}"
                );
                false
            }
            Err(ServerFailure::Answered(error)) => {
                log::warn!(
                    "[host access] the server did not take this desktop's reopening: {error}"
                );
                false
            }
        }
    } else {
        false
    };
    if inner.holds_live_grants() || inner.has_vanished() || !inner.restore_sent() {
        match inner.restore_grants(&client) {
            Ok(restored) => {
                log::info!("[host access] {restored} folder grant(s) restored from the saved list")
            }
            Err(ServerFailure::NoAnswer(error)) => log::info!(
                "[host access] the server is not up yet; the saved folders wait for it: {error}"
            ),
            Err(ServerFailure::Answered(error)) => {
                log::warn!("[host access] the server did not take the saved folders back: {error}")
            }
        }
    }
    // Since when the folders have been held for a server that stopped answering.
    let mut holding_since: Option<Instant> = None;
    /*
     * HOW LONG TO WAIT AFTER THE SERVER REFUSED US (#468).
     *
     * A token that does not match, or a server without the route, is answered 401/403/404 — and it
     * will keep answering that, once per poll, for as long as the token is wrong. Logging and
     * retrying every second wrote 94 thousand lines (~3 MB a day) and achieved nothing: the answer
     * cannot change until this process starts again. So the refusal is said once, with what it
     * means, and the poll waits longer and longer, up to a minute, which is far cheaper and says the
     * same thing. `None` is "the last poll was fine": the next one logs again if it is not.
     */
    let mut refused: Option<(String, u32)> = None;
    while !inner.is_stopped() {
        if let Some(since) = holding_since {
            match inner.restore_grants(&client) {
                Ok(restored) => {
                    log::info!(
                        "[host access] the server answers again; {restored} folder grant(s) handed back"
                    );
                    holding_since = None;
                }
                Err(ServerFailure::NoAnswer(error)) => {
                    if since.elapsed() >= inner.config.server_away_grace {
                        /*
                         * THE SERVER MAY BE BUSY, NOT GONE (#577). Its health route can answer while
                         * the poll route is late; only a server that is really down lets the folders
                         * end. A healthy one buys another grace period, never a revocation.
                         */
                        if server_still_up(health.as_ref(), &inner.config) {
                            log::info!(
                                "[host access] the server is still up after {} s without a poll; holding the folders",
                                inner.config.server_away_grace.as_secs()
                            );
                            holding_since = Some(Instant::now());
                            inner.rest(pace.after_failure(None));
                            continue;
                        }
                        log::warn!(
                            "[host access] the server did not come back within {} s, so the folders it held ended: {error}",
                            inner.config.server_away_grace.as_secs()
                        );
                        if let Err(cleanup) = inner.revoke_all_and_stop() {
                            log::error!(
                                "[host access] cleanup after a failed poll failed: {cleanup}"
                            );
                        }
                        holding_since = None;
                    }
                    inner.rest(pace.after_failure(None));
                    continue;
                }
                Err(ServerFailure::Answered(error)) => {
                    /*
                     * A 500 WHILE THE SERVER IS STILL UP IS A BUSY SERVER, NOT A REFUSAL (#677).
                     * The 02/12 log ended every folder on "Handing the folders back failed with
                     * HTTP 500" while the container kept running. Hold it as the polling path
                     * does; a 401/403/404, or a 5xx with the server really gone, still ends them.
                     */
                    if transient_reopening_answer(&error)
                        && server_still_up(health.as_ref(), &inner.config)
                    {
                        log::warn!(
                            "[host access] the server is busy and did not take the folders back; holding them: {error}"
                        );
                        holding_since = Some(Instant::now());
                        inner.rest(pace.after_failure(None));
                        continue;
                    }
                    log::warn!(
                        "[host access] the server came back but did not take the folders back, so they ended: {error}"
                    );
                    if let Err(cleanup) = inner.revoke_all_and_stop() {
                        log::error!("[host access] cleanup after a failed poll failed: {cleanup}");
                    }
                    holding_since = None;
                }
            }
        }
        match inner.next_operation(&runtime, &long_poll) {
            // Stopped while the ask was held.
            Ok(None) => {}
            Ok(Some(polled)) => {
                refused = None;
                let wait = pace.after(polled.answer);
                if !adopted {
                    adopted = inner.adopt_server_grants(&client).is_ok();
                }
                if adopted && !opened && inner.post_desktop_opened(&client, started_at_ms).is_ok() {
                    opened = true;
                }
                if let Some(operation) = polled.operation {
                    inner.spawn_operation(client.clone(), operation);
                }
                if !wait.is_zero() {
                    inner.rest(wait);
                }
            }
            Err(ServerFailure::NoAnswer(error)) if inner.holds_live_grants() => {
                /*
                 * A RESTART IS NOT A STOP (#426). The server that asked for the work in flight is
                 * gone, so no operation may keep running, but the folders the person approved are
                 * kept for `server_away_grace` and handed back when it answers again. Before this,
                 * every restart of the server ended every folder on this Mac.
                 */
                log::warn!(
                    "[host access] the server is not answering; holding this computer's folders for up to {} s while it comes back: {error}",
                    inner.config.server_away_grace.as_secs()
                );
                if let Err(cleanup) = inner.end_work_in_flight() {
                    log::error!("[host access] cleanup after a failed poll failed: {cleanup}");
                }
                holding_since = Some(Instant::now());
                inner.rest(pace.after_failure(None));
            }
            Err(error) => {
                /*
                 * THE SAME REFUSAL IS NOT LOGGED AGAIN (#468). A wrong token answers the same 401
                 * for as long as it is wrong, which is until this process restarts; the first one
                 * says what happened and what it costs, and the wait grows from a second to a
                 * minute, so a broken folder access costs one line instead of 86 thousand a day.
                 * A refusal that changes — a 401 that becomes a 503, or the reverse — is logged,
                 * because that is a different fact.
                 */
                let said = error.to_string();
                let answered = answered_status(&error);
                let already = refused
                    .as_ref()
                    .map(|(last, times)| (last == &said, *times));
                let tries = match already {
                    // The same refusal as the last poll: nothing new happened, so nothing is said.
                    Some((true, times)) => {
                        let times = times.saturating_add(1);
                        refused = Some((said, times));
                        times
                    }
                    // A new refusal, or the first after a poll that worked: said once, with what it
                    // costs.
                    _ => {
                        log::warn!(
                            "[host access] poll failed and revoked local leases: {error}{}",
                            said_once(&answered)
                        );
                        refused = Some((said, 1));
                        1
                    }
                };
                if let Err(cleanup) = inner.revoke_all_and_stop() {
                    log::error!("[host access] cleanup after a failed poll failed: {cleanup}");
                }
                /*
                 * A refused poll has nothing to wait for, so the wait grows: `poll_interval`, then
                 * double, up to a minute. The work in flight has already been ended above, and
                 * every further try would be answered exactly the same way.
                 */
                inner.rest(backoff(inner.config.poll_interval, tries));
            }
        }
    }
}

/// Only the server's explicit `access: "full"` leaves the system sandbox. `escalate`, an old
/// field or any other value is not permission: it stays Workspace.
fn native_access_value(access: Option<&str>) -> Access {
    if access == Some("full") {
        Access::Full
    } else {
        Access::Workspace
    }
}

fn native_access(operation: &DesktopOperation) -> Access {
    native_access_value(operation.access.as_deref())
}

impl Inner {
    fn is_stopped(&self) -> bool {
        self.state.lock().expect("host state poisoned").stopped
    }

    /// Waits `wait` before the next ask: the pace's (`long_poll::Pace`), or as long as a server
    /// over its limit said (`ServerFailure::Busy`). In steps, so Stop ends the wait.
    ///
    /// Ported from CopilotKit/OpenBot, #2663 (MIT).
    fn rest(&self, wait: Duration) {
        let until = Instant::now() + wait;
        let step = self.config.poll_interval.max(Duration::from_millis(10));
        while !self.is_stopped() {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            thread::sleep(left.min(step));
        }
    }

    fn revoke_all_and_stop(&self) -> HostAccessResult<()> {
        self.end_work(true)
    }

    /// The server that asked for the work in flight is gone: no operation in progress may run, and
    /// every container is removed. The folders are KEPT. See `broker_loop`.
    fn end_work_in_flight(&self) -> HostAccessResult<()> {
        self.end_work(false)
    }

    fn holds_live_grants(&self) -> bool {
        self.state
            .lock()
            .expect("host state poisoned")
            .grants
            .values()
            .any(|grant| !grant.revoked)
    }

    /// A folder that vanished still owes the server a word, even when no live grant is left (#577).
    fn has_vanished(&self) -> bool {
        !self
            .state
            .lock()
            .expect("host state poisoned")
            .vanished
            .is_empty()
    }

    /// Whether this session already handed its list to the server. An empty list is a real answer
    /// (#620), so `holds_live_grants` alone cannot decide whether to call the restore route.
    fn restore_sent(&self) -> bool {
        self.state.lock().expect("host state poisoned").restore_sent
    }

    /// The current approvals, written for the next run of this app (#577). Called when a grant is
    /// created or the person takes one away — never when a server failure merely ends this session,
    /// because the approval belongs to the person and not to the outage.
    fn persist_grants(&self) {
        let Some(path) = self.config.grants_file.as_deref() else {
            return;
        };
        let _one_writer = self
            .grants_file_lock
            .lock()
            .expect("host grants file lock poisoned");
        let grants = {
            let state = self.state.lock().expect("host state poisoned");
            state
                .grants
                .values()
                .filter(|grant| !grant.revoked || grant.suspended)
                .map(stored_of)
                .collect::<Vec<_>>()
        };
        if let Err(error) = write_grants(path, &grants) {
            log::warn!("[host access] could not save the approved folders: {error}");
        }
    }

    /// Adopt the folders this server still holds, when the desktop's own list is empty (#577).
    ///
    /// The registry keeps the permission and never the path; the server's broker is the only place
    /// a live path is known while it runs. This is what recovers the folders a beta.12 upgrade left
    /// in the database without a desktop-side copy. A grant whose path is gone or forbidden is not
    /// adopted; its id goes to `vanished` so the opening request can end its row.
    fn adopt_server_grants(&self, client: &Client) -> Result<usize, ServerFailure> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Served {
            grant_id: String,
            bot_id: String,
            actor_id: String,
            #[serde(default)]
            display_name: String,
            root: Option<String>,
        }
        #[derive(Deserialize)]
        struct Answer {
            grants: Vec<Served>,
        }
        let url = endpoint(&self.config.base_url, "/api/host-access/desktop/grants");
        let response = client
            .get(url)
            .bearer_auth(&self.config.token)
            .send()
            .map_err(|error| {
                ServerFailure::NoAnswer(format!(
                    "Could not ask for the folders this server holds: {error}"
                ))
            })?;
        if !response.status().is_success() {
            return Err(ServerFailure::Answered(format!(
                "Asking for this server's folders failed with HTTP {}",
                response.status()
            )));
        }
        let answer = response.json::<Answer>().map_err(|error| {
            ServerFailure::Answered(format!(
                "The server's folder list returned invalid JSON: {error}"
            ))
        })?;
        let mut added = 0;
        {
            let mut state = self.state.lock().expect("host state poisoned");
            for served in answer.grants {
                if state.grants.contains_key(&served.grant_id) {
                    continue;
                }
                let Some(root) = served.root.filter(|root| !root.trim().is_empty()) else {
                    /*
                     * A LIVE ROW THE SERVER LOST THE PATH OF (#577). The registry kept the
                     * permission but the server restarted before it could remember the path, so
                     * there is nothing to adopt. Name it as vanished: the opening request ends
                     * its stale row instead of leaving Settings and the audit with a folder that
                     * cannot be read. The person approves it again, once.
                     */
                    if !state.vanished.iter().any(|(id, _)| id == &served.grant_id) {
                        state
                            .vanished
                            .push((served.grant_id.clone(), served.actor_id.clone()));
                    }
                    continue;
                };
                let root = match canonical(Path::new(&root)) {
                    Ok(root)
                        if root.is_dir()
                            && validate_grant_root(&root, &self.config.forbidden_paths).is_ok()
                            && validate_mount_path(&root).is_ok() =>
                    {
                        root
                    }
                    _ => {
                        if !state.vanished.iter().any(|(id, _)| id == &served.grant_id) {
                            state.vanished.push((served.grant_id, served.actor_id));
                        }
                        continue;
                    }
                };
                let cache_volume = cache_volume_for(&served.grant_id);
                state.grants.insert(
                    served.grant_id.clone(),
                    LocalGrant {
                        id: served.grant_id,
                        bot_id: served.bot_id,
                        actor_id: served.actor_id,
                        bot_name: if served.display_name.is_empty() {
                            None
                        } else {
                            Some(served.display_name)
                        },
                        root,
                        revoked: false,
                        suspended: false,
                        cache_volume,
                    },
                );
                added += 1;
            }
        }
        if added > 0 {
            self.persist_grants();
            log::info!("[host access] adopted {added} folder grant(s) from the server");
        }
        Ok(added)
    }

    /// Tell the server this desktop started, with the folders it holds (#577). The server ends the
    /// host approvals that were still waiting before this start; a folder whose path vanished is
    /// named too, so its approval and registry row end with it.
    fn post_desktop_opened(
        &self,
        client: &Client,
        started_at_ms: u128,
    ) -> Result<(), ServerFailure> {
        let grant_ids = {
            let state = self.state.lock().expect("host state poisoned");
            let mut ids = state.grants.keys().cloned().collect::<Vec<_>>();
            ids.extend(state.vanished.iter().map(|(id, _)| id.clone()));
            ids
        };
        let url = endpoint(&self.config.base_url, "/api/host-access/desktop/opened");
        let response = client
            .post(url)
            .bearer_auth(&self.config.token)
            .json(&serde_json::json!({
                "startedAt": started_at_ms.min(u128::from(u64::MAX)) as u64,
                "grantIds": grant_ids,
                "features": self.features,
            }))
            .send()
            .map_err(|error| {
                ServerFailure::NoAnswer(format!(
                    "Could not tell the server this desktop reopened: {error}"
                ))
            })?;
        if !response.status().is_success() {
            return Err(ServerFailure::Answered(format!(
                "Telling the server this desktop reopened failed with HTTP {}",
                response.status()
            )));
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Opened {
            #[serde(default)]
            blocked_localhost_ports: Vec<u16>,
        }
        if let Ok(opened) = response.json::<Opened>() {
            let mut ports = self.blocked_ports.lock().expect("blocked ports poisoned");
            for port in opened.blocked_localhost_ports {
                if !ports.contains(&port) {
                    ports.push(port);
                }
            }
        }
        Ok(())
    }

    fn end_work(&self, revoke_grants: bool) -> HostAccessResult<()> {
        let _effect = self.effect_lock.lock().expect("host effect lock poisoned");
        if let Some(engine) = self.native.as_ref() {
            engine.shutdown();
        }
        let running = {
            let mut state = self.state.lock().expect("host state poisoned");
            if revoke_grants {
                for grant in state.grants.values_mut() {
                    if !grant.revoked {
                        grant.revoked = true;
                        grant.suspended = true;
                    }
                }
            }
            state.running.values().cloned().collect::<Vec<_>>()
        };
        let mut failed = Vec::new();
        for container in &running {
            if let Err(error) = self.remove_container(&container.name) {
                failed.push(format!("{}: {error}", container.name));
            }
        }
        if failed.is_empty() {
            let volumes = {
                let state = self.state.lock().expect("host state poisoned");
                if revoke_grants {
                    state
                        .grants
                        .values()
                        .map(|grant| grant.cache_volume.clone())
                        .collect::<Vec<_>>()
                } else {
                    Vec::new()
                }
            };
            for volume in volumes {
                self.remove_cache_volume(&volume);
            }
            let mut state = self.state.lock().expect("host state poisoned");
            for container in running {
                state.running.remove(&container.operation_id);
            }
            Ok(())
        } else {
            Err(HostAccessError::Runtime(format!(
                "Could not remove host containers: {}",
                failed.join(", ")
            )))
        }
    }

    /// Hands the folders this desktop held back to a server that answers again (#426).
    ///
    /// The server answers with the ids it took back, and every grant whose id is absent ends here:
    /// a person may have revoked one through another path, or a Stop may be on its way. A server
    /// that refuses the hand-back (401, an older server without the route) is `Answered`, which the
    /// loop treats as "end them", never as "keep them anyway".
    fn restore_grants(&self, client: &Client) -> Result<usize, ServerFailure> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Held {
            grant_id: String,
            bot_id: String,
            actor_id: String,
            display_name: String,
            root: String,
        }
        #[derive(Deserialize)]
        struct Restored {
            restored: Vec<String>,
        }
        let (held, dropped, already_sent) = {
            let state = self.state.lock().expect("host state poisoned");
            (
                state
                    .grants
                    .values()
                    .filter(|grant| !grant.revoked)
                    .map(|grant| Held {
                        grant_id: grant.id.clone(),
                        bot_id: grant.bot_id.clone(),
                        actor_id: grant.actor_id.clone(),
                        display_name: display_name_for(&grant.root),
                        root: plain_path(&grant.root),
                    })
                    .collect::<Vec<_>>(),
                state
                    .vanished
                    .iter()
                    .map(|(grant_id, actor_id)| {
                        serde_json::json!({
                            "grantId": grant_id,
                            "actorId": actor_id,
                        })
                    })
                    .collect::<Vec<_>>(),
                state.restore_sent,
            )
        };
        if held.is_empty() && dropped.is_empty() && already_sent && !self.has_vanished() {
            return Ok(0);
        }
        let url = endpoint(&self.config.base_url, "/api/host-access/desktop/restore");
        let response = client
            .post(url)
            .bearer_auth(&self.config.token)
            .json(&serde_json::json!({ "grants": held, "dropped": dropped }))
            .send()
            .map_err(|error| {
                ServerFailure::NoAnswer(format!("Could not hand the folders back: {error}"))
            })?;
        if !response.status().is_success() {
            return Err(ServerFailure::Answered(format!(
                "Handing the folders back failed with HTTP {}",
                response.status()
            )));
        }
        let restored = response.json::<Restored>().map_err(|error| {
            ServerFailure::Answered(format!(
                "Handing the folders back returned invalid JSON: {error}"
            ))
        })?;
        let taken = restored.restored.into_iter().collect::<HashSet<_>>();
        let count = {
            let mut state = self.state.lock().expect("host state poisoned");
            state.restore_sent = true;
            for grant in state.grants.values_mut() {
                if taken.contains(&grant.id) {
                    grant.revoked = false;
                    grant.suspended = false;
                } else {
                    grant.revoked = true;
                    grant.suspended = false;
                }
            }
            state.grants.values().filter(|grant| !grant.revoked).count()
        };
        // The server did not take one back: the person removed it, or their access did. Forget it
        // here as well, so reopening the app cannot bring it back (#577).
        self.state
            .lock()
            .expect("host state poisoned")
            .vanished
            .clear();
        self.persist_grants();
        Ok(count)
    }

    /**
    Asks the server for the next operation, held by the server for up to `long_poll_wait` until
    there is one (`long_poll`). None when Stop came while it was held.

    Stop hangs up on a held ask rather than waiting out its 25 s: the server leases an operation
    only to an ask still there to answer, so one queued after Stop stays for whoever asks next, and
    is never handed to a broker that has stopped.

    Ported from CopilotKit/OpenBot, #2663 (MIT).
    */
    fn next_operation(
        &self,
        runtime: &tokio::runtime::Runtime,
        client: &reqwest::Client,
    ) -> Result<Option<Polled>, ServerFailure> {
        let url = endpoint(&self.config.base_url, "/api/host-access/desktop/next");
        let features = self.features.join(",");
        let wait = self.config.long_poll_wait;
        let started = Instant::now();
        let ask = async {
            let response = client
                .get(url)
                .query(&crate::long_poll::query(wait))
                .query(&[("features", features.as_str())])
                .bearer_auth(&self.config.token)
                .header("X-OpenBot-Features", features.as_str())
                .timeout(crate::long_poll::timeout(wait))
                .send()
                .await
                .map_err(|error| {
                    // Nothing answered at all: the server is down or starting, which is the case the
                    // grace exists for.
                    ServerFailure::NoAnswer(format!("Could not poll host operation: {error}"))
                })?;
            if !response.status().is_success() {
                // It answered, and not as it should: another token, or a server without the route.
                return Err(ServerFailure::Answered(format!(
                    "Host operation poll failed with HTTP {}",
                    response.status()
                )));
            }
            let says_held = crate::long_poll::says_held(response.headers());
            let poll = response
                .json::<DesktopPollResponse>()
                .await
                .map_err(|error| {
                    ServerFailure::Answered(format!(
                        "Host operation poll returned invalid JSON: {error}"
                    ))
                })?;
            Ok((poll, says_held))
        };
        let step = self.config.poll_interval.max(Duration::from_millis(10));
        let stopped = async {
            while !self.is_stopped() {
                tokio::time::sleep(step).await;
            }
        };
        let answered = runtime.block_on(async {
            tokio::select! {
                answered = ask => Some(answered),
                () = stopped => None,
            }
        });
        let Some(answered) = answered else {
            return Ok(None);
        };
        let (poll, says_held) = answered?;
        let operation = poll.operations.into_iter().next();
        let answer =
            crate::long_poll::Answer::of(operation.is_some(), says_held, started.elapsed(), wait);
        Ok(Some(Polled { operation, answer }))
    }

    fn spawn_operation(self: &Arc<Self>, client: Client, operation: DesktopOperation) {
        /*
         * STOP AND CANCEL NEVER WAIT. They are what ends a long command, so putting them behind
         * one would be a deadlock with the thing they exist to stop. Status and stop of a
         * background process are quick reads/signals for the same reason.
         */
        if matches!(
            operation.kind,
            HostOperationKind::Cancel
                | HostOperationKind::Stop
                | HostOperationKind::CommandStatus
                | HostOperationKind::CommandStop
        ) {
            self.handle_and_post(&client, operation);
            return;
        }
        let operation_id = operation.operation_id.clone();
        let bot_id = operation.bot_id.clone();
        {
            let mut state = self.state.lock().expect("host state poisoned");
            // A native approval may outlast the server's delivery lease. The original worker
            // still owns this operation and will post its result; redelivery must neither run it
            // twice nor reject that original request.
            if state.active_by_operation.contains(&operation_id)
                || state.pending_operations.contains(&operation_id)
            {
                return;
            }
            if state.stopped || state.canceled_operations.contains(&operation_id) {
                drop(state);
                self.post_error(&client, &operation_id, "Host access is stopped.".into());
                return;
            }
            let active = state.active_by_bot.get(&bot_id).copied().unwrap_or(0);
            if active >= MAX_FOREGROUND_PER_BOT {
                /*
                 * TWO FOREGROUND COMMANDS PER BOT, A QUEUE INSTEAD OF A REFUSAL (#639). The old
                 * refusal made the second tool call in one answer fail, and the model did not
                 * retry it. Stop and Cancel above never enter this queue.
                 */
                let full = state
                    .pending_by_bot
                    .get(&bot_id)
                    .is_some_and(|queue| queue.len() >= MAX_QUEUED_PER_BOT);
                if full {
                    drop(state);
                    self.post_error(
                        &client,
                        &operation_id,
                        "Too many host operations are already waiting for this Bot.".into(),
                    );
                    return;
                }
                state
                    .pending_by_bot
                    .entry(bot_id.clone())
                    .or_default()
                    .push_back(operation);
                state.pending_operations.insert(operation_id.clone());
                return;
            }
            state.active_by_operation.insert(operation_id.clone());
            *state.active_by_bot.entry(bot_id.clone()).or_insert(0) += 1;
        }
        self.start_operation_thread(client, operation);
    }

    /// Run one operation on its own thread; the caller already marked it active.
    fn start_operation_thread(self: &Arc<Self>, client: Client, operation: DesktopOperation) {
        let inner = self.clone();
        let operation_id = operation.operation_id.clone();
        let bot_id = operation.bot_id.clone();
        let worker_operation_id = operation_id.clone();
        let worker_bot_id = bot_id.clone();
        let worker_client = client.clone();
        if let Err(error) = thread::Builder::new()
            .name("openbot-host-operation".into())
            .spawn(move || {
                inner.handle_and_post(&worker_client, operation);
                inner.finish_operation(&worker_client, &worker_operation_id, &worker_bot_id);
            })
        {
            let mut state = self.state.lock().expect("host state poisoned");
            state.active_by_operation.remove(&operation_id);
            let remaining = state
                .active_by_bot
                .get(&bot_id)
                .copied()
                .unwrap_or(1)
                .saturating_sub(1);
            if remaining == 0 {
                state.active_by_bot.remove(&bot_id);
            } else {
                state.active_by_bot.insert(bot_id.clone(), remaining);
            }
            drop(state);
            self.post_error(
                &client,
                &operation_id,
                format!("Could not start host operation worker: {error}"),
            );
            self.start_next_for_bot(&client, &bot_id);
        }
    }

    /// The worker is done: let its Bot's next queued operation in, or let the Bot go idle.
    fn finish_operation(self: &Arc<Self>, client: &Client, operation_id: &str, bot_id: &str) {
        let next = {
            let mut state = self.state.lock().expect("host state poisoned");
            state.active_by_operation.remove(operation_id);
            let State {
                active_by_bot,
                active_by_operation,
                pending_by_bot,
                pending_operations,
                ..
            } = &mut *state;
            let active = active_by_bot.get(bot_id).copied().unwrap_or(1);
            let remaining = active.saturating_sub(1);
            let mut next = Vec::new();
            while next.len() + remaining < MAX_FOREGROUND_PER_BOT {
                let Some(operation) = pending_by_bot
                    .get_mut(bot_id)
                    .and_then(|queue| queue.pop_front())
                else {
                    break;
                };
                pending_operations.remove(&operation.operation_id);
                active_by_operation.insert(operation.operation_id.clone());
                next.push(operation);
            }
            if remaining == 0 && next.is_empty() {
                active_by_bot.remove(bot_id);
            } else {
                active_by_bot.insert(bot_id.to_string(), remaining + next.len());
            }
            if pending_by_bot
                .get(bot_id)
                .is_some_and(|queue| queue.is_empty())
            {
                pending_by_bot.remove(bot_id);
            }
            next
        };
        for operation in next {
            self.start_operation_thread(client.clone(), operation);
        }
    }

    fn start_next_for_bot(self: &Arc<Self>, client: &Client, bot_id: &str) {
        let next = {
            let mut state = self.state.lock().expect("host state poisoned");
            let active = state.active_by_bot.get(bot_id).copied().unwrap_or(0);
            let mut next = Vec::new();
            while active + next.len() < MAX_FOREGROUND_PER_BOT {
                let Some(operation) = state
                    .pending_by_bot
                    .get_mut(bot_id)
                    .and_then(|queue| queue.pop_front())
                else {
                    break;
                };
                state.pending_operations.remove(&operation.operation_id);
                state
                    .active_by_operation
                    .insert(operation.operation_id.clone());
                next.push(operation);
            }
            state
                .active_by_bot
                .insert(bot_id.to_string(), active + next.len());
            next
        };
        for operation in next {
            self.start_operation_thread(client.clone(), operation);
        }
    }

    fn post_error(&self, client: &Client, operation_id: &str, error: String) {
        let body = DesktopResult {
            operation_id: operation_id.to_string(),
            ok: false,
            result: None,
            grant: None,
            error: Some(error),
        };
        let url = endpoint(&self.config.base_url, "/api/host-access/desktop/result");
        if let Err(error) = client
            .post(url)
            .bearer_auth(&self.config.token)
            .json(&body)
            .send()
        {
            log::warn!("[host access] could not post a refusal: {error}");
        }
    }

    fn handle_and_post(&self, client: &Client, operation: DesktopOperation) {
        let result = self.handle_operation(client, &operation);
        let body = match result {
            Ok(success) => {
                // An Auto deletion reports where the Trash put each file, so the server can keep
                // the undo across its own restarts (#627). Everything else keeps the plain string
                // the Bot has always read.
                let result = if let Some(value) = success.json {
                    Some(value)
                } else {
                    match (success.output.as_ref(), success.undo_files.as_ref()) {
                        (Some(output), Some(files)) => Some(serde_json::json!({
                            "output": output,
                            "undoFiles": files,
                        })),
                        (Some(output), None) => Some(serde_json::Value::String(output.clone())),
                        _ => None,
                    }
                };
                DesktopResult {
                    operation_id: operation.operation_id.clone(),
                    ok: true,
                    result,
                    grant: success.grant.map(|grant| DesktopGrantResult {
                        grant_id: grant.grant_id,
                        display_name: grant.display_name,
                        root: grant.root,
                        writable: grant.writable,
                    }),
                    error: None,
                }
            }
            Err(error) => {
                // What the server is told, not the error itself: that can carry a path or the
                // output of a command a Bot ran.
                log::warn!(
                    "[host access] operation {} failed: {}",
                    operation.operation_id,
                    public_error_message(&error)
                );
                DesktopResult {
                    operation_id: operation.operation_id.clone(),
                    ok: false,
                    result: None,
                    grant: None,
                    error: Some(public_error_message(&error)),
                }
            }
        };
        let url = endpoint(&self.config.base_url, "/api/host-access/desktop/result");
        if let Err(error) = client
            .post(url)
            .bearer_auth(&self.config.token)
            .json(&body)
            .send()
        {
            log::warn!("[host access] could not post a result: {error}");
        }
    }

    fn operation_was_canceled(&self, operation_id: &str) -> bool {
        let state = self.state.lock().expect("host state poisoned");
        state.stopped || state.canceled_operations.contains(operation_id)
    }

    fn operation_expired(&self, operation: &DesktopOperation) -> bool {
        let now = now_millis();
        now.saturating_sub(operation.received_at_ms) > MAX_OPERATION_AGE_MS
            || operation
                .expires_at
                .is_some_and(|expires_at| u128::from(expires_at) <= now)
    }

    /// How long this one operation may take. The server's `timeoutMs` wins, within the contract's
    /// floor and ceiling; absent keeps the configured default.
    fn operation_timeout(&self, operation: &DesktopOperation) -> Duration {
        let requested = operation
            .timeout_ms
            .map(Duration::from_millis)
            .unwrap_or(self.config.operation_timeout);
        requested.clamp(Duration::from_secs(1), MAX_OPERATION_TIMEOUT)
    }

    fn ensure_operation_fresh(&self, operation: &DesktopOperation) -> HostAccessResult<()> {
        if self.operation_expired(operation) {
            return Err(HostAccessError::Denied(
                "Host operation approval expired.".into(),
            ));
        }
        Ok(())
    }

    fn handle_operation(
        &self,
        client: &Client,
        operation: &DesktopOperation,
    ) -> HostAccessResult<OperationSuccess> {
        if matches!(
            operation.kind,
            HostOperationKind::Cancel | HostOperationKind::Stop
        ) {
            return self.cancel_or_stop(operation);
        }
        {
            let mut state = self.state.lock().expect("host state poisoned");
            if self.operation_expired(operation) {
                return Err(HostAccessError::Denied(
                    "Host operation approval expired.".into(),
                ));
            }
            if state.canceled_operations.contains(&operation.operation_id) {
                return Err(HostAccessError::Denied(
                    "Host operation was canceled.".into(),
                ));
            }
            if state.completed.contains(&operation.operation_id) {
                return Err(HostAccessError::Denied(
                    "Host operation replay was refused.".into(),
                ));
            }
            state.completed.insert(operation.operation_id.clone());
        }
        match operation.kind {
            HostOperationKind::ChooseFolder => self.choose_folder(operation),
            HostOperationKind::ListFiles => self.list_files(operation),
            HostOperationKind::ReadFile => self.read_file(operation),
            HostOperationKind::WriteFile => self.write_file(operation),
            HostOperationKind::EditFile => self.edit_file(operation),
            HostOperationKind::RunCommand => self.run_command(client, operation),
            HostOperationKind::CommandStatus => self.command_status(operation),
            HostOperationKind::CommandStop => self.command_stop(operation),
            HostOperationKind::Restore => self.restore(operation),
            HostOperationKind::Cancel | HostOperationKind::Stop => unreachable!(),
        }
    }

    fn choose_folder(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        let approved = self.approval.choose_folder(&ChooseFolderPrompt {
            operation_id: operation.operation_id.clone(),
            bot_id: operation.bot_id.clone(),
            actor_id: operation.actor_id.clone(),
            bot_name: operation.bot_name.clone(),
            writable_requested: operation.writable == Some(true),
        })?;
        let root = validate_grant_root(&approved.root, &self.config.forbidden_paths)?;
        validate_mount_path(&root)?;
        // The same real path the picker showed, so relative-path checks and the saved list agree
        // with the canonical form `resolve_relative` compares against (#577).
        let root = canonical(&root)?;
        self.ensure_operation_fresh(operation)?;
        if self.operation_was_canceled(&operation.operation_id) {
            return Err(HostAccessError::Denied(
                "Host operation was canceled before the folder was granted.".into(),
            ));
        }
        let grant_id = fresh_id("host-grant");
        let display_name = display_name_for(&root);
        let root_text = plain_path(&root);
        let grant = LocalGrant {
            id: grant_id.clone(),
            bot_id: operation.bot_id.clone(),
            actor_id: operation.actor_id.clone(),
            bot_name: operation.bot_name.clone(),
            root,
            revoked: false,
            suspended: false,
            cache_volume: cache_volume_for(&grant_id),
        };
        self.state
            .lock()
            .expect("host state poisoned")
            .grants
            .insert(grant_id.clone(), grant);
        // The approval now outlives this run of the app (#577).
        self.persist_grants();
        Ok(OperationSuccess {
            output: None,
            json: None,
            grant: Some(OperationGrant {
                grant_id,
                display_name,
                root: root_text,
                writable: false,
            }),
            undo_files: None,
        })
    }

    fn list_files(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        let grant = self.require_grant(operation)?;
        let directory = resolve_relative(
            &grant.root,
            operation.relative_path.as_deref().unwrap_or("."),
        )?;
        if !directory.is_dir() {
            return Err(HostAccessError::Denied(
                "Host path is not a directory.".into(),
            ));
        }
        if self.native.is_some() {
            self.ensure_operation_still_allowed(operation, &grant)?;
            let mut names = fs::read_dir(&directory)
                .map_err(|error| HostAccessError::Io(error.to_string()))?
                .filter_map(|entry| entry.ok())
                .map(|entry| entry.file_name().to_string_lossy().into_owned())
                .collect::<Vec<_>>();
            names.sort();
            names.truncate(200);
            return Ok(OperationSuccess::output(names.join("\n")));
        }
        let relative = host_relative(&grant.root, &directory)?;
        let script = format!(
            "find {} -maxdepth 1 -mindepth 1 -printf '%f\\n' | sort | head -200",
            shell_quote(container_path(&relative))
        );
        self.ensure_operation_still_allowed(operation, &grant)?;
        self.run_container(
            &operation.operation_id,
            &grant,
            false,
            &script,
            Some(self.operation_timeout(operation)),
        )
        .and_then(ContainerRun::into_output)
        .map(OperationSuccess::output)
    }

    fn read_file(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        let grant = self.require_grant(operation)?;
        let relative_path = operation
            .relative_path
            .as_deref()
            .ok_or_else(|| HostAccessError::Denied("Host read missing a relative path.".into()))?;
        let path = resolve_relative(&grant.root, relative_path)?;
        if !path.is_file() {
            return Err(HostAccessError::Denied("Host path is not a file.".into()));
        }
        if self.native.is_some() {
            self.ensure_operation_still_allowed(operation, &grant)?;
            let text = fs::read_to_string(&path)
                .map_err(|_| HostAccessError::Denied("Host file is not UTF-8 text.".into()))?;
            let lines = text.lines().collect::<Vec<_>>();
            let total = lines.len();
            let bytes = text.len();
            let limited = match (operation.start_line, operation.line_count) {
                (None, None) => {
                    let take = text.len().min(self.config.output_limit);
                    let mut output = format!("[file: {total} lines, {bytes} bytes]\n");
                    output.push_str(&text[..take]);
                    if bytes > take {
                        output.push_str(&format!(
                            "\n[... truncated: showing first {take} of {bytes} bytes ...]"
                        ));
                    }
                    output
                }
                (start, count) => {
                    let start = start.unwrap_or(1).max(1) as usize;
                    let count = count.unwrap_or(2000).clamp(1, 2000) as usize;
                    let end = start.saturating_add(count - 1).min(total);
                    let body = if start <= total {
                        lines[start - 1..end].join("\n")
                    } else {
                        String::new()
                    };
                    format!("[lines {start}-{end} of {total}]\n{body}")
                }
            };
            return Ok(OperationSuccess::output(limited));
        }
        let relative = host_relative(&grant.root, &path)?;
        let quoted = shell_quote(container_path(&relative));
        let limit = self.config.output_limit;
        let script = match (operation.start_line, operation.line_count) {
            (None, None) => format!(
                "total=$(awk 'END{{print NR}}' {quoted}); size=$(wc -c < {quoted}); echo \"[file: $total lines, $size bytes]\"; head -c {limit} {quoted}; echo; if [ \"$size\" -gt {limit} ]; then echo \"[... truncated: showing first {limit} of $size bytes ...]\"; fi"
            ),
            (start, count) => {
                let start = start.unwrap_or(1).max(1);
                let count = count.unwrap_or(2000).clamp(1, 2000);
                let end = start.saturating_add(count - 1);
                format!(
                    "total=$(awk 'END{{print NR}}' {quoted}); echo \"[lines {start}-{end} of $total]\"; sed -n '{start},{end}p' {quoted}"
                )
            }
        };
        self.ensure_operation_still_allowed(operation, &grant)?;
        let timeout = self.operation_timeout(operation);
        self.run_container(
            &operation.operation_id,
            &grant,
            false,
            &script,
            Some(timeout),
        )
        .and_then(ContainerRun::into_output)
        .map(OperationSuccess::output)
    }

    fn write_file(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        let relative_path = operation
            .relative_path
            .as_deref()
            .ok_or_else(|| HostAccessError::Denied("Host write missing a relative path.".into()))?;
        let content = operation
            .content
            .clone()
            .ok_or_else(|| HostAccessError::Denied("Host write missing content.".into()))?;
        let bytes = content.as_bytes().to_vec();
        self.write_content(operation, relative_path, &bytes, content)
    }

    /// Replace one exact snippet, with the same approval and backup as a whole-file write (#641).
    fn edit_file(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        let relative_path = operation
            .relative_path
            .as_deref()
            .ok_or_else(|| HostAccessError::Denied("Host edit missing a relative path.".into()))?;
        let old_text = operation
            .old_text
            .as_deref()
            .ok_or_else(|| HostAccessError::Denied("Host edit missing oldText.".into()))?;
        let new_text = operation
            .new_text
            .as_deref()
            .ok_or_else(|| HostAccessError::Denied("Host edit missing newText.".into()))?;
        if old_text.is_empty() {
            return Err(HostAccessError::Denied(
                "Host edit oldText cannot be empty.".into(),
            ));
        }
        let grant = self.require_grant(operation)?;
        let target = resolve_relative_for_write(&grant.root, relative_path)?;
        let current = fs::read_to_string(&target).map_err(|_| {
            HostAccessError::Denied("Host edit target is missing or not UTF-8 text.".into())
        })?;
        let matches = current.matches(old_text).count();
        if matches == 0 {
            return Err(HostAccessError::Denied(
                "Host edit oldText was not found in the file.".into(),
            ));
        }
        if matches > 1 && operation.replace_all != Some(true) {
            return Err(HostAccessError::Denied(format!(
                "Host edit oldText appears {matches} times; make it unique or set replaceAll."
            )));
        }
        let updated = if operation.replace_all == Some(true) {
            current.replace(old_text, new_text)
        } else {
            current.replacen(old_text, new_text, 1)
        };
        let bytes = updated.as_bytes().to_vec();
        self.write_content(operation, relative_path, &bytes, updated)
    }

    /// The one write path: approval, backup, container write, and proof it landed (#626).
    fn write_content(
        &self,
        operation: &DesktopOperation,
        relative_path: &str,
        bytes: &[u8],
        content_for_prompt: String,
    ) -> HostAccessResult<OperationSuccess> {
        let grant = self.require_grant(operation)?;
        let target = resolve_relative_for_write(&grant.root, relative_path)?;
        // A new server already asked in the conversation when it had to (#627); an older one sends
        // no flag and gets the native box this desktop has always drawn.
        if operation.skip_confirmation != Some(true) {
            self.approval.confirm_write(&WritePrompt {
                operation_id: operation.operation_id.clone(),
                bot_id: operation.bot_id.clone(),
                bot_name: grant.bot_name.clone(),
                root: grant.root.clone(),
                relative_path: relative_path.into(),
                content: content_for_prompt,
                writable: true,
                conversation_id: operation.conversation_id.clone(),
            })?;
        }
        self.ensure_operation_still_allowed(operation, &grant)?;
        let relative = host_relative_for_write(&grant.root, &target)?;
        let backup_name = backup_name_for(&relative);
        if self.native.is_some() {
            /*
             * The same read-only admin files as the container: a checkout's `.git/hooks`,
             * `.git/config` and `.git/info` are never written by the native engine.
             */
            let mut parts = relative.components();
            if parts.next().is_some_and(|part| part.as_os_str() == ".git") {
                if let Some(part) = parts.next() {
                    if matches!(part.as_os_str().to_str(), Some("hooks" | "config" | "info")) {
                        return Err(HostAccessError::Denied(
                            "Host write refused: .git admin files are read-only.".into(),
                        ));
                    }
                }
            }
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)
                    .map_err(|error| HostAccessError::Io(error.to_string()))?;
            }
            let backup_dir = grant.root.join(".openbot-backups");
            if target.exists() {
                fs::create_dir_all(&backup_dir)
                    .map_err(|error| HostAccessError::Io(error.to_string()))?;
                fs::copy(&target, backup_dir.join(&backup_name))
                    .map_err(|error| HostAccessError::Io(error.to_string()))?;
            }
            fs::write(&target, bytes).map_err(|error| HostAccessError::Io(error.to_string()))?;
            confirm_write_landed(relative_path, &target, bytes)?;
            return Ok(OperationSuccess::output(format!(
                "Saved file. Backup, if the file existed, is .openbot-backups/{backup_name}"
            )));
        }
        let target_path = container_path(&relative);
        let backup_path = format!("{APPROVED_MOUNT}/.openbot-backups/{backup_name}");
        let script = format!(
            "mkdir -p -- {backup_dir} && if [ -e {target} ]; then cp -- {target} {backup}; fi && cat > {target}",
            backup_dir = shell_quote(format!("{APPROVED_MOUNT}/.openbot-backups")),
            target = shell_quote(target_path),
            backup = shell_quote(backup_path.clone()),
        );
        let timeout = self.operation_timeout(operation);
        let run = self.run_container_with_stdin(
            &operation.operation_id,
            &grant,
            true,
            &script,
            bytes,
            None,
            Some(timeout),
        )?;
        /*
         * #626: a container that ran but did not save is not a save. The old path returned
         * "Wrote file" whatever the script did, so a write into the read-only `.git` bind (or
         * anywhere outside the mount) produced a success for a file the Mac never received.
         */
        if run.exit_code != 0 {
            return Err(HostAccessError::Denied(format!(
                "Não foi possível salvar {relative_path} na pasta liberada: o sandbox recusou a gravação. O arquivo não foi salvo."
            )));
        }
        confirm_write_landed(relative_path, &target, bytes)?;
        Ok(OperationSuccess::output(format!(
            "Saved file. Backup, if the file existed, is .openbot-backups/{backup_name}"
        )))
    }

    fn run_command(
        &self,
        client: &Client,
        operation: &DesktopOperation,
    ) -> HostAccessResult<OperationSuccess> {
        let grant = self.require_grant(operation)?;
        let command = operation
            .command
            .as_deref()
            .ok_or_else(|| HostAccessError::Denied("Host command missing command text.".into()))?;
        if command.trim().is_empty() {
            return Err(HostAccessError::Denied("Host command was empty.".into()));
        }
        let writable = operation.writable == Some(true);
        // A send can leave the folder read-only and still be a write for approval.
        let write_intent = operation.write_intent.unwrap_or(writable)
            || writable
            || operation.destructive_reason.is_some();
        let working_directory = match operation.relative_path.as_deref() {
            Some(value) if !value.trim().is_empty() => Some(resolve_relative(&grant.root, value)?),
            _ => None,
        };
        let command_policy = CommandPolicy::from_wire(operation.command_policy.as_deref());
        // The server refuses these first; refused here too, so a server that forgot still cannot.
        if command_policy == CommandPolicy::Never {
            return Err(HostAccessError::Denied(
                "Commands on this computer are set to never run.".into(),
            ));
        }
        // The server's gate asked in the conversation when it had to (#627). Its answer is the
        // approval; a second native box for the same action is the friction #627 removed. An older
        // server sends no flag and keeps the native box.
        if operation.skip_confirmation != Some(true) {
            self.approval.confirm_command(&CommandPrompt {
                operation_id: operation.operation_id.clone(),
                bot_id: operation.bot_id.clone(),
                bot_name: grant.bot_name.clone(),
                root: grant.root.clone(),
                working_directory: working_directory.clone(),
                command: command.into(),
                writable,
                write_intent,
                destructive: operation.destructive_reason.is_some(),
                conversation_id: operation.conversation_id.clone(),
                command_policy,
            })?;
        }
        self.ensure_operation_still_allowed(operation, &grant)?;
        /*
         * A DESTRUCTIVE COMMAND NEVER REACHES THE CONTAINER (#147, the CEO's incident of 15/11).
         *
         * The server marks it and sends the reason; this is the machine with the Trash, so this is
         * where the decision has teeth. A simple `rm` has its files moved to the system Trash and the
         * `rm` does NOT run. Anything else — a compound command, a glob, an absolute path, a package
         * manager — is refused with the reason in Portuguese. There is no branch that falls back to
         * running it: deleting for good is exactly what this guard exists to prevent.
         */
        /*
         * #562 item 5: the person's answer happened just above — the native box, or the server's
         * gate in the conversation (#627), which is why `skip_confirmation` may have skipped it.
         * A filesystem delete then goes through the #147 Trash guard (simple rm to the Trash, an
         * unprovable delete refused). A `git` history command (force push, reset --hard, clean,
         * branch delete) has no Trash equivalent; the person's once-only approval is its control,
         * so it runs. An older server sends no kind, which keeps the safe filesystem path.
         */
        if operation.destructive_reason.is_some()
            && destructive_uses_trash_guard(operation.destructive_kind.as_deref())
        {
            return self.trash_or_refuse(&grant, command, operation.undo_id.as_deref());
        }
        let command_directory = if let Some(directory) = working_directory.as_deref() {
            let relative = host_relative(&grant.root, directory)?;
            container_path(&relative)
        } else {
            APPROVED_MOUNT.into()
        };
        /*
         * THE TOKEN IS ASKED FOR AFTER THE PERSON'S YES (#570). The server hands it only for this
         * approved operation; the guard below writes it to a private file, the container mounts
         * that file read-only, and both are gone when the command ends. The preamble reads it into
         * GH_TOKEN for the command itself, so `gh`, git and a script that uses `$GH_TOKEN` all work.
         */
        let github = match operation.github_access.as_deref() {
            // The server only says `attached` for gh/git-github with no other network program.
            Some("attached") => self.github_credential(client, operation, None),
            // A git command naming a remote: this side has the folder, so resolve its URL and only
            // then ask for the token.
            Some("remote") => self.remote_github_credential(
                client,
                operation,
                &grant,
                working_directory.as_deref(),
            ),
            // It calls gh/git, but another network program shares the line: no token, and the
            // sentence says to split it.
            Some("separate") => GithubCredential::separate(),
            // No GitHub in this command (or an older server): neither the file nor GH_TOKEN.
            _ => GithubCredential::unavailable(),
        };
        let script = format!(
            "{}cd -- {} && {command}",
            github.shell_preamble(),
            shell_quote(command_directory)
        );
        let timeout = self.operation_timeout(operation);
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if let Some(engine) = self.native.as_ref() {
            return self.run_command_native(
                engine.as_ref(),
                operation,
                &grant,
                working_directory.as_deref(),
                command,
                &github,
                timeout,
            );
        }
        if operation.background == Some(true) {
            /*
             * A TOKEN NEVER GOES TO THE BACKGROUND (#570, contract): the credential file and the
             * long-lived process would outlive the approval that made them. Same for a command
             * that may carry one, even if the server's classification said `separate`.
             */
            if github.directory.is_some() {
                return Err(HostAccessError::Denied(
                    "A command with the GitHub token cannot run in the background.".into(),
                ));
            }
            return self.start_background_command(operation, &grant, writable, &script, timeout);
        }
        if github.directory.is_some() {
            /*
             * THE GITHUB EXCEPTION: stopped at the limit, exactly as before. The token must not
             * survive in a process nobody is waiting for.
             */
            return self
                .run_container_with_github(
                    &operation.operation_id,
                    &grant,
                    writable,
                    &script,
                    Some(&github),
                    Some(timeout),
                )
                .map(ContainerRun::for_the_bot)
                .map(OperationSuccess::output);
        }
        self.run_command_detached(operation, &grant, writable, &script, timeout)
    }

    /// The contract's memory limit: the engine VM's memory minus 1.8 GB, never below 1 GB.
    /// A configured value other than the default is a test/deployment override and wins.
    fn memory_limits(&self) -> (String, String) {
        if self.config.memory != DEFAULT_MEMORY {
            return (self.config.memory.clone(), self.config.memory_swap.clone());
        }
        let mut cached = self
            .memory_limits
            .lock()
            .expect("host memory lock poisoned");
        if let Some(limits) = cached.as_ref() {
            return limits.clone();
        }
        let bytes = self
            .config
            .engine
            .command()
            .args(["info", "--format", "{{.MemTotal}}"])
            .output()
            .ok()
            .filter(|output| output.status.success())
            .and_then(|output| {
                String::from_utf8_lossy(&output.stdout)
                    .trim()
                    .parse::<u64>()
                    .ok()
            });
        let limits = match bytes {
            Some(bytes) => {
                let limit_mb = (bytes / 1024 / 1024).saturating_sub(1843).max(1024);
                let value = format!("{limit_mb}m");
                (value.clone(), value)
            }
            None => (self.config.memory.clone(), self.config.memory_swap.clone()),
        };
        *cached = Some(limits.clone());
        limits
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn run_command_native(
        &self,
        engine: &dyn CommandEngine,
        operation: &DesktopOperation,
        grant: &LocalGrant,
        working_directory: Option<&Path>,
        command: &str,
        github: &GithubCredential,
        timeout: Duration,
    ) -> HostAccessResult<OperationSuccess> {
        let token = match github.directory.as_ref() {
            Some(directory) => Some(fs::read_to_string(directory.join("token")).map_err(|_| {
                HostAccessError::Denied(
                    "The GitHub token for this command could not be read.".into(),
                )
            })?),
            None => None,
        };
        if operation.background == Some(true) && token.is_some() {
            return Err(HostAccessError::Denied(
                "A command with the GitHub token cannot run in the background.".into(),
            ));
        }
        let cwd = working_directory.unwrap_or(&grant.root).to_path_buf();
        let request = CommandRequest {
            script: command.to_string(),
            cwd,
            grant_root: grant.root.clone(),
            grant_id: grant.id.clone(),
            writable: operation.writable == Some(true),
            env: Vec::new(),
            timeout,
            background: operation.background == Some(true),
            github_token: token,
            blocked_localhost_ports: self
                .blocked_ports
                .lock()
                .expect("blocked ports poisoned")
                .clone(),
            access: native_access(operation),
        };
        let prepared = engine
            .prepare(&request)
            .map_err(|error| HostAccessError::Runtime(error.0))?;
        let outcome = engine
            .run(prepared)
            .map_err(|error| HostAccessError::Runtime(error.0))?;
        match outcome {
            RunOutcome::Finished { exit_code, output } => Ok(OperationSuccess::output(
                ContainerRun {
                    exit_code: i64::from(exit_code),
                    output,
                }
                .for_the_bot(),
            )),
            RunOutcome::Background { process_id, output } => {
                self.ensure_background_slot(&operation.bot_id)?;
                self.state
                    .lock()
                    .expect("host state poisoned")
                    .background
                    .insert(
                        process_id.clone(),
                        BackgroundProcess {
                            process_id: process_id.clone(),
                            name: String::new(),
                            bot_id: operation.bot_id.clone(),
                            actor_id: operation.actor_id.clone(),
                            grant_id: grant.id.clone(),
                            started_at: Instant::now(),
                        },
                    );
                if operation.background == Some(true) {
                    Ok(OperationSuccess::json(serde_json::json!({
                        "processId": process_id,
                    })))
                } else {
                    Ok(OperationSuccess::json(serde_json::json!({
                        "movedToBackground": true,
                        "processId": process_id,
                        "output": output,
                    })))
                }
            }
        }
    }

    /// Create one container for a command, with no shell timeout unless the caller sets one.
    fn create_command_container(
        &self,
        key: &str,
        grant: &LocalGrant,
        writable: bool,
        script: &str,
        github: Option<&GithubCredential>,
        timeout: Option<Duration>,
    ) -> HostAccessResult<String> {
        let name = fresh_container_name(key);
        let cache = if github.is_some_and(|g| g.directory.is_some()) {
            None
        } else {
            self.ensure_cache_volume(grant)?;
            Some(grant.cache_volume.as_str())
        };
        {
            let _effect = self.effect_lock.lock().expect("host effect lock poisoned");
            validate_mount_path(&grant.root)?;
            self.ensure_image_exists()?;
            let mut create = self.config.engine.command();
            let (memory, memory_swap) = self.memory_limits();
            append_container_create_args_with(
                &mut create,
                &self.config,
                &self.instance_label,
                &name,
                &grant.root,
                writable,
                script,
                github,
                &memory,
                &memory_swap,
                timeout,
                cache,
            );
            let output = create.output().map_err(|error| {
                HostAccessError::Runtime(format!("Could not create host container: {error}"))
            })?;
            if !output.status.success() {
                return Err(HostAccessError::Runtime(format!(
                    "Could not create host container: {}",
                    command_said(&output.stderr)
                )));
            }
            let mut state = self.state.lock().expect("host state poisoned");
            if state.stopped
                || state
                    .grants
                    .get(&grant.id)
                    .map(|g| g.revoked)
                    .unwrap_or(true)
            {
                drop(state);
                let _ = self.remove_container(&name);
                return Err(HostAccessError::Denied(
                    "Host operation was stopped before it could start.".into(),
                ));
            }
            state.running.insert(
                key.into(),
                RunningContainer {
                    name: name.clone(),
                    operation_id: key.into(),
                    actor_id: grant.actor_id.clone(),
                    grant_id: Some(grant.id.clone()),
                },
            );
        }
        Ok(name)
    }

    fn ensure_cache_volume(&self, grant: &LocalGrant) -> HostAccessResult<()> {
        let instance = format!("openbot.host-access.instance={}", self.instance_label);
        let owner = format!("openbot.host-access.grant={}", grant.id);
        let output = self
            .config
            .engine
            .command()
            .args([
                "volume",
                "create",
                "--label",
                "openbot.host-access=true",
                "--label",
                instance.as_str(),
                "--label",
                owner.as_str(),
                grant.cache_volume.as_str(),
            ])
            .output()
            .map_err(|error| {
                HostAccessError::Runtime(format!("Could not create host cache volume: {error}"))
            })?;
        if !output.status.success() {
            return Err(HostAccessError::Runtime(format!(
                "Could not create host cache volume: {}",
                command_said(&output.stderr)
            )));
        }
        Ok(())
    }

    fn start_container_detached(&self, name: &str) -> HostAccessResult<()> {
        let output = self.run_engine(["start", name])?;
        if output.status.success() {
            Ok(())
        } else {
            Err(HostAccessError::Runtime(format!(
                "Could not start host container: {}",
                command_said(&output.stderr)
            )))
        }
    }

    fn inspect_container(&self, name: &str) -> HostAccessResult<(bool, i64)> {
        let output = self.run_engine([
            "inspect",
            "-f",
            "{{.State.Running}}|{{.State.ExitCode}}",
            name,
        ])?;
        if !output.status.success() {
            return Err(HostAccessError::Runtime(format!(
                "Could not inspect host container: {}",
                command_said(&output.stderr)
            )));
        }
        parse_running(&String::from_utf8_lossy(&output.stdout)).ok_or_else(|| {
            HostAccessError::Runtime("Host container returned an unreadable state.".into())
        })
    }

    fn container_logs(&self, name: &str, limit: usize) -> HostAccessResult<String> {
        self.container_logs_with(name, limit, false)
    }

    fn container_logs_tail(&self, name: &str, limit: usize) -> HostAccessResult<String> {
        self.container_logs_with(name, limit, true)
    }

    fn container_logs_with(
        &self,
        name: &str,
        limit: usize,
        tail_only: bool,
    ) -> HostAccessResult<String> {
        let mut command = self.config.engine.command();
        command.args(["logs", name]);
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = command.spawn().map_err(|error| {
            HostAccessError::Runtime(format!("Could not read host logs: {error}"))
        })?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| HostAccessError::Runtime("Could not capture host logs.".into()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| HostAccessError::Runtime("Could not capture host logs.".into()))?;
        let stdout_reader = thread::spawn(move || {
            if tail_only {
                read_tail(stdout, limit)
            } else {
                read_capped(stdout, limit)
            }
        });
        let stderr_reader = thread::spawn(move || {
            if tail_only {
                read_tail(stderr, limit)
            } else {
                read_capped(stderr, limit)
            }
        });
        let mut bytes = stdout_reader
            .join()
            .map_err(|_| HostAccessError::Runtime("Host log reader panicked.".into()))??;
        bytes.extend(
            stderr_reader
                .join()
                .map_err(|_| HostAccessError::Runtime("Host log reader panicked.".into()))??,
        );
        let _ = child.wait();
        String::from_utf8(bytes)
            .map_err(|_| HostAccessError::Runtime("Host logs returned non-UTF-8 output.".into()))
    }

    /// A command the Bot asked to leave running: create, start detached, register, answer at once.
    fn start_background_command(
        &self,
        operation: &DesktopOperation,
        grant: &LocalGrant,
        writable: bool,
        script: &str,
        timeout: Duration,
    ) -> HostAccessResult<OperationSuccess> {
        self.ensure_background_slot(&operation.bot_id)?;
        let process_id = fresh_id("host-proc");
        let name =
            self.create_command_container(&process_id, grant, writable, script, None, None)?;
        if let Err(error) = self.start_container_detached(&name) {
            let _ = self.remove_container(&name);
            self.state
                .lock()
                .expect("host state poisoned")
                .running
                .remove(&process_id);
            return Err(error);
        }
        let mut state = self.state.lock().expect("host state poisoned");
        state.background.insert(
            process_id.clone(),
            BackgroundProcess {
                process_id: process_id.clone(),
                name,
                bot_id: operation.bot_id.clone(),
                actor_id: operation.actor_id.clone(),
                grant_id: grant.id.clone(),
                started_at: Instant::now(),
            },
        );
        let _ = timeout;
        Ok(OperationSuccess::json(serde_json::json!({
            "processId": process_id,
        })))
    }

    /// A foreground command the desktop owns: detached start, poll, and at the limit it MOVES to
    /// the background instead of being killed (contract, CEO 02/12).
    fn run_command_detached(
        &self,
        operation: &DesktopOperation,
        grant: &LocalGrant,
        writable: bool,
        script: &str,
        timeout: Duration,
    ) -> HostAccessResult<OperationSuccess> {
        let name = self.create_command_container(
            &operation.operation_id,
            grant,
            writable,
            script,
            None,
            None,
        )?;
        if let Err(error) = self.start_container_detached(&name) {
            let _ = self.remove_container(&name);
            self.state
                .lock()
                .expect("host state poisoned")
                .running
                .remove(&operation.operation_id);
            return Err(error);
        }
        let started = Instant::now();
        let end;
        loop {
            let current = self.inspect_container(&name)?;
            if !current.0 || started.elapsed() >= timeout {
                end = current;
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
        if end.0 {
            /*
             * THE LIMIT IS NOT A KILL. The container is still running; it becomes a background
             * process and the Bot receives what it has produced so far, then polls the status.
             */
            self.ensure_background_slot(&operation.bot_id)?;
            let output = self.container_logs(&name, self.config.output_limit)?;
            let process_id = fresh_id("host-proc");
            let mut state = self.state.lock().expect("host state poisoned");
            state.running.retain(|_, container| container.name != name);
            state.running.insert(
                process_id.clone(),
                RunningContainer {
                    name: name.clone(),
                    operation_id: process_id.clone(),
                    actor_id: operation.actor_id.clone(),
                    grant_id: Some(grant.id.clone()),
                },
            );
            state.background.insert(
                process_id.clone(),
                BackgroundProcess {
                    process_id: process_id.clone(),
                    name,
                    bot_id: operation.bot_id.clone(),
                    actor_id: operation.actor_id.clone(),
                    grant_id: grant.id.clone(),
                    started_at: Instant::now(),
                },
            );
            return Ok(OperationSuccess::json(serde_json::json!({
                "movedToBackground": true,
                "processId": process_id,
                "output": output,
            })));
        }
        let output = self.container_logs(&name, self.config.output_limit)?;
        let _ = self.remove_container(&name);
        self.state
            .lock()
            .expect("host state poisoned")
            .running
            .remove(&operation.operation_id);
        if let Some(stopped) = stopped_by_sandbox(end.1, false, started.elapsed(), timeout) {
            return Err(stopped);
        }
        Ok(OperationSuccess::output(output))
    }

    /// Drops the Bot's background commands that already ended, so a finished command never holds
    /// one of the eight slots (#682). `command_status` frees the slot when it sees the final
    /// state; this is the safety net for a command nobody polled.
    fn prune_finished_background(&self, bot_id: &str) {
        let processes = {
            let state = self.state.lock().expect("host state poisoned");
            state
                .background
                .values()
                .filter(|process| process.bot_id == bot_id)
                .cloned()
                .collect::<Vec<_>>()
        };
        for process in processes {
            let finished = if process.name.is_empty() {
                self.native
                    .as_ref()
                    .and_then(|engine| engine.status(&process.process_id, Duration::ZERO).ok())
                    .is_some_and(|status| !status.running)
            } else {
                self.inspect_container(&process.name)
                    .is_ok_and(|(running, _)| !running)
            };
            if !finished {
                continue;
            }
            if !process.name.is_empty() {
                let _ = self.remove_container(&process.name);
            }
            let mut state = self.state.lock().expect("host state poisoned");
            if state
                .background
                .get(&process.process_id)
                .is_some_and(|current| current.bot_id == bot_id)
            {
                state.background.remove(&process.process_id);
                state.running.remove(&process.process_id);
            }
        }
    }

    fn ensure_background_slot(&self, bot_id: &str) -> HostAccessResult<()> {
        let count = || {
            self.state
                .lock()
                .expect("host state poisoned")
                .background
                .values()
                .filter(|process| process.bot_id == bot_id)
                .count()
        };
        /*
         * ONLY PRUNE WHEN THE LIMIT IS REACHED. A finished command that the Bot has not polled
         * yet keeps its final output; it is removed only when the slot is needed for a new one.
         */
        if count() < MAX_BACKGROUND_PER_BOT {
            return Ok(());
        }
        self.prune_finished_background(bot_id);
        if count() >= MAX_BACKGROUND_PER_BOT {
            return Err(HostAccessError::Denied(format!(
                "This Bot already has {MAX_BACKGROUND_PER_BOT} commands in the background."
            )));
        }
        Ok(())
    }

    fn command_status(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        let process_id = operation
            .process_id
            .as_deref()
            .ok_or_else(|| HostAccessError::Denied("command_status missing processId.".into()))?;
        let process = self.require_background(operation, process_id)?;
        let wait = Duration::from_millis(operation.wait_ms.unwrap_or(0).min(30_000));
        if process.name.is_empty() {
            if let Some(engine) = self.native.as_ref() {
                let status = engine
                    .status(process_id, wait)
                    .map_err(|error| HostAccessError::Runtime(error.0))?;
                let value = if status.running {
                    serde_json::json!({ "running": true, "output": status.output })
                } else {
                    /*
                     * THE FINAL STATUS FREES THE SLOT (#682). The server drops the process id
                     * after this answer, so the entry would otherwise hold one of the eight
                     * slots forever.
                     */
                    let mut state = self.state.lock().expect("host state poisoned");
                    state.background.remove(process_id);
                    state.running.remove(process_id);
                    serde_json::json!({
                        "running": false,
                        "exitCode": status.exit_code,
                        "output": status.output,
                    })
                };
                return Ok(OperationSuccess::json(value));
            }
        }
        let deadline = Instant::now() + wait;
        let mut end = self.inspect_container(&process.name)?;
        while end.0 && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(100));
            end = self.inspect_container(&process.name)?;
        }
        let output = self.container_logs_tail(&process.name, BACKGROUND_OUTPUT_LIMIT)?;
        let value = if end.0 {
            serde_json::json!({ "running": true, "output": output })
        } else {
            // The final answer was read above; the stopped container and its slot are done (#682).
            let _ = self.remove_container(&process.name);
            let mut state = self.state.lock().expect("host state poisoned");
            state.background.remove(process_id);
            state.running.remove(process_id);
            serde_json::json!({
                "running": false,
                "exitCode": end.1,
                "output": output,
            })
        };
        Ok(OperationSuccess::json(value))
    }

    fn command_stop(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        let process_id = operation
            .process_id
            .as_deref()
            .ok_or_else(|| HostAccessError::Denied("command_stop missing processId.".into()))?;
        let process = self.require_background(operation, process_id)?;
        if process.name.is_empty() {
            if let Some(engine) = self.native.as_ref() {
                engine
                    .stop(process_id)
                    .map_err(|error| HostAccessError::Runtime(error.0))?;
                self.state
                    .lock()
                    .expect("host state poisoned")
                    .background
                    .remove(process_id);
                return Ok(OperationSuccess::output("Stopped.".into()));
            }
        }
        self.remove_container(&process.name)?;
        let mut state = self.state.lock().expect("host state poisoned");
        state.background.remove(process_id);
        state
            .running
            .retain(|_, container| container.name != process.name);
        Ok(OperationSuccess::output("Stopped.".into()))
    }

    fn require_background(
        &self,
        operation: &DesktopOperation,
        process_id: &str,
    ) -> HostAccessResult<BackgroundProcess> {
        let state = self.state.lock().expect("host state poisoned");
        let process = state.background.get(process_id).ok_or_else(|| {
            HostAccessError::Denied("That background process is not running here.".into())
        })?;
        /*
         * THE ID ONLY ANSWERS TO THE SAME TRIPLE. A process id is unguessable, but the operation
         * itself is the server's statement of who may read it; requiring the agent, the person and
         * the grant keeps one Bot from reading another's command.
         */
        if process.bot_id != operation.bot_id
            || process.actor_id != operation.actor_id
            || operation.grant_id.as_deref() != Some(process.grant_id.as_str())
        {
            return Err(HostAccessError::Denied(
                "That background process belongs to another Bot, person or folder.".into(),
            ));
        }
        Ok(process.clone())
    }

    /// The person's TurnoGit token for one approved command, or the sentence that says how to
    /// connect one (#570).
    ///
    /// The answer is never logged and never returned as a value: it becomes a 0600 file. A 404 with
    /// `github_not_connected` is the server saying the person has not connected GitHub; anything
    /// else is this server's problem, and the command runs as it did before rather than blaming the
    /// person.
    fn github_credential(
        &self,
        client: &Client,
        operation: &DesktopOperation,
        remote_host: Option<&str>,
    ) -> GithubCredential {
        fetch_github_credential(
            client,
            &self.config.base_url,
            &self.config.token,
            &operation.operation_id,
            remote_host,
        )
    }

    /// The token for a `git push origin`: ask the host's `git` what URL the remote has, and only ask
    /// the server when it is an HTTPS github.com remote without embedded credentials (#570).
    ///
    /// The server cannot see the folder, so the classification carries the remote's NAME; this side
    /// resolves it with `git remote get-url`, the same resolver the command itself will use.
    fn remote_github_credential(
        &self,
        client: &Client,
        operation: &DesktopOperation,
        grant: &LocalGrant,
        working_directory: Option<&Path>,
    ) -> GithubCredential {
        let Some(host) = git_remote_host(
            &grant.root,
            working_directory,
            operation.github_remote.as_deref(),
        ) else {
            return GithubCredential::unavailable();
        };
        self.github_credential(client, operation, Some(host))
    }

    /// A Lixeira, ou a recusa. Nunca o comando.
    fn trash_or_refuse(
        &self,
        grant: &LocalGrant,
        command: &str,
        undo_id: Option<&str>,
    ) -> HostAccessResult<OperationSuccess> {
        let targets = crate::trash_guard::simple_rm_targets(command).map_err(|reason| {
            HostAccessError::Denied(format!(
                "Este comando pode apagar arquivos da pessoa e não pôde ser mandado para a Lixeira: {reason}"
            ))
        })?;
        let moved = crate::trash_guard::trash_inside(&grant.root, &targets)?;
        // The server made an undo id only for the Auto, simple rm it let through (#627); the file
        // is already in the Trash, and this is the only side that knows where it went.
        if let Some(undo_id) = undo_id {
            self.state
                .lock()
                .expect("host state poisoned")
                .undos
                .insert(undo_id.to_string(), moved.clone());
            let files = moved
                .iter()
                .filter_map(|file| {
                    file.trashed.as_ref().map(|trashed| UndoFile {
                        origin: file.original.to_string_lossy().into_owned(),
                        trashed: trashed.to_string_lossy().into_owned(),
                    })
                })
                .collect::<Vec<_>>();
            if !files.is_empty() {
                return Ok(
                    OperationSuccess::output(crate::trash_guard::trashed_said(&moved))
                        .with_undo(files),
                );
            }
        }
        Ok(OperationSuccess::output(crate::trash_guard::trashed_said(
            &moved,
        )))
    }

    /// Põe de volta o que um Auto apagou (#627). A operação inteira falha se algum arquivo não
    /// estiver mais na Lixeira ou se o caminho de origem já tiver algo; nunca sobrescreve.
    fn restore(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        let undo_id = operation.undo_id.as_deref().ok_or_else(|| {
            HostAccessError::Denied("Esta restauração não nomeia o que desfazer.".into())
        })?;
        // The server persisted the paths, so a desktop that restarted can still put the files
        // back; the session map is the fallback for an operation that arrived without them.
        let files = operation
            .undo_files
            .as_ref()
            .map(|files| {
                files
                    .iter()
                    .map(|file| crate::trash_guard::TrashedFile {
                        original: PathBuf::from(&file.origin),
                        trashed: Some(PathBuf::from(&file.trashed)),
                    })
                    .collect::<Vec<_>>()
            })
            .or_else(|| {
                self.state
                    .lock()
                    .expect("host state poisoned")
                    .undos
                    .get(undo_id)
                    .cloned()
            })
            .ok_or_else(|| {
                HostAccessError::Denied(
                    "Esta mudança não está mais disponível para desfazer.".into(),
                )
            })?;
        let restored = crate::trash_guard::restore_inside(&files)?;
        // Only after every file is back: a partial restore stays offered so it can be finished.
        self.state
            .lock()
            .expect("host state poisoned")
            .undos
            .remove(undo_id);
        Ok(OperationSuccess::output(crate::trash_guard::restored_said(
            &restored,
        )))
    }

    fn cancel_or_stop(&self, operation: &DesktopOperation) -> HostAccessResult<OperationSuccess> {
        let target_operation_id = operation
            .target_operation_id
            .as_deref()
            .unwrap_or(&operation.operation_id)
            .to_string();
        /*
         * A CANCEL WITH A TARGET CANCELS ONE OPERATION, NOT THE FOLDER (#646). The server sends
         * `queueCancelFor` with the operation's grantId so the desktop can scope the cancel, but
         * only the folder cancel (`queueGrantCancel`, no target) means "revoke this grant". Before
         * this, one parallel tool call waiting for approval made the sibling cancels revoke the
         * whole folder and every later operation said "Host grant was revoked".
         */
        let revoke_grant = operation.target_operation_id.is_none();
        let mut forget = Vec::new();
        let mut cache_volumes = Vec::new();
        let mut revoked_grants = Vec::new();
        let running = {
            let mut state = self.state.lock().expect("host state poisoned");
            state
                .canceled_operations
                .insert(target_operation_id.clone());
            if revoke_grant {
                if let Some(grant_id) = operation.grant_id.as_deref() {
                    if let Some(grant) = state.grants.get_mut(grant_id) {
                        if grant.actor_id == operation.actor_id || operation.actor_id == "*" {
                            grant.revoked = true;
                            grant.suspended = false;
                            forget.push((grant.bot_id.clone(), grant.root.clone()));
                            cache_volumes.push(grant.cache_volume.clone());
                            revoked_grants.push(grant.id.clone());
                        }
                    }
                }
            }
            if matches!(operation.kind, HostOperationKind::Stop) {
                for grant in state.grants.values_mut() {
                    if operation.actor_id == "*" || grant.actor_id == operation.actor_id {
                        grant.revoked = true;
                        grant.suspended = false;
                        forget.push((grant.bot_id.clone(), grant.root.clone()));
                        cache_volumes.push(grant.cache_volume.clone());
                        revoked_grants.push(grant.id.clone());
                    }
                }
            }
            state
                .running
                .values()
                .filter(|container| {
                    matches!(operation.kind, HostOperationKind::Stop)
                        && (operation.actor_id == "*" || container.actor_id == operation.actor_id)
                        || (revoke_grant
                            && operation.grant_id.as_ref().is_some_and(|grant_id| {
                                container.grant_id.as_ref() == Some(grant_id)
                            }))
                        || container.operation_id == target_operation_id
                })
                .cloned()
                .collect::<Vec<_>>()
        };
        /*
         * QUEUED OPERATIONS DO NOT RUN AFTER A STOP. They are dropped here, before the running
         * containers are removed, so a Stop cannot free the Bot's slot and let the next queued
         * command start behind it.
         */
        {
            let mut state = self.state.lock().expect("host state poisoned");
            let State {
                pending_by_bot,
                pending_operations,
                canceled_operations,
                ..
            } = &mut *state;
            for queue in pending_by_bot.values_mut() {
                let mut kept = VecDeque::new();
                while let Some(queued) = queue.pop_front() {
                    let affected = (matches!(operation.kind, HostOperationKind::Stop)
                        && (operation.actor_id == "*" || queued.actor_id == operation.actor_id))
                        || (revoke_grant
                            && operation.grant_id.as_ref().is_some_and(|grant_id| {
                                queued.grant_id.as_ref() == Some(grant_id)
                            }))
                        || queued.operation_id == target_operation_id;
                    if affected {
                        pending_operations.remove(&queued.operation_id);
                        canceled_operations.insert(queued.operation_id);
                    } else {
                        kept.push_back(queued);
                    }
                }
                *queue = kept;
            }
            pending_by_bot.retain(|_, queue| !queue.is_empty());
        }
        for container in &running {
            self.remove_container(&container.name)?;
        }
        let mut state = self.state.lock().expect("host state poisoned");
        for container in running {
            state.running.remove(&container.operation_id);
        }
        {
            let State {
                background,
                running,
                ..
            } = &mut *state;
            background.retain(|_, process| {
                if process.name.is_empty() {
                    // A native command from another folder survives this revocation; its own
                    // folder's commands were killed above by `stop_all`.
                    !revoked_grants
                        .iter()
                        .any(|grant_id| grant_id == &process.grant_id)
                } else {
                    running.contains_key(&process.process_id)
                }
            });
        }
        drop(state);
        for (bot_id, root) in forget {
            self.approval.forget_folder(&bot_id, &root);
        }
        if let Some(engine) = self.native.as_ref() {
            for grant_id in &revoked_grants {
                engine.stop_all(grant_id);
            }
        }
        for volume in cache_volumes {
            self.remove_cache_volume(&volume);
        }
        // A folder the person took away is gone from the list too; a server outage never gets this
        // far, so an approval is not lost because the server was away.
        self.persist_grants();
        Ok(OperationSuccess::empty())
    }

    fn require_grant(&self, operation: &DesktopOperation) -> HostAccessResult<LocalGrant> {
        let grant_id = required_grant_id(operation)?;
        let state = self.state.lock().expect("host state poisoned");
        let grant = state.grants.get(grant_id).ok_or_else(|| {
            HostAccessError::Denied("Host grant is unknown on this device.".into())
        })?;
        if grant.revoked {
            return Err(HostAccessError::Denied("Host grant was revoked.".into()));
        }
        if grant.bot_id != operation.bot_id || grant.actor_id != operation.actor_id {
            return Err(HostAccessError::Denied(
                "Host grant is bound to a different Bot or actor.".into(),
            ));
        }
        Ok(grant.clone())
    }
    fn ensure_operation_still_allowed(
        &self,
        operation: &DesktopOperation,
        grant: &LocalGrant,
    ) -> HostAccessResult<()> {
        let state = self.state.lock().expect("host state poisoned");
        if state.stopped || state.canceled_operations.contains(&operation.operation_id) {
            return Err(HostAccessError::Denied(
                "Host access was stopped before execution.".into(),
            ));
        }
        drop(state);
        self.ensure_operation_fresh(operation)?;
        let state = self.state.lock().expect("host state poisoned");
        match state.grants.get(&grant.id) {
            Some(current)
                if !current.revoked
                    && current.bot_id == operation.bot_id
                    && current.actor_id == operation.actor_id =>
            {
                Ok(())
            }
            _ => Err(HostAccessError::Denied(
                "Host grant was revoked before execution.".into(),
            )),
        }
    }

    fn run_container(
        &self,
        operation_id: &str,
        grant: &LocalGrant,
        writable: bool,
        script: &str,
        timeout: Option<Duration>,
    ) -> HostAccessResult<ContainerRun> {
        self.run_container_with_stdin(operation_id, grant, writable, script, &[], None, timeout)
    }

    fn run_container_with_github(
        &self,
        operation_id: &str,
        grant: &LocalGrant,
        writable: bool,
        script: &str,
        github: Option<&GithubCredential>,
        timeout: Option<Duration>,
    ) -> HostAccessResult<ContainerRun> {
        self.run_container_with_stdin(operation_id, grant, writable, script, &[], github, timeout)
    }

    fn run_container_with_stdin(
        &self,
        operation_id: &str,
        grant: &LocalGrant,
        writable: bool,
        script: &str,
        stdin: &[u8],
        github: Option<&GithubCredential>,
        timeout: Option<Duration>,
    ) -> HostAccessResult<ContainerRun> {
        let name = fresh_container_name(operation_id);
        {
            let _effect = self.effect_lock.lock().expect("host effect lock poisoned");
            // The grant was validated when it was chosen; this covers a grant restored from a
            // version before #206, or any other path that reached this point without the check.
            validate_mount_path(&grant.root)?;
            self.ensure_image_exists()?;
            let mut create = self.config.engine.command();
            let (memory, memory_swap) = self.memory_limits();
            append_container_create_args_with(
                &mut create,
                &self.config,
                &self.instance_label,
                &name,
                &grant.root,
                writable,
                script,
                github,
                &memory,
                &memory_swap,
                timeout,
                if github.is_some_and(|g| g.directory.is_some()) {
                    None
                } else {
                    Some(grant.cache_volume.as_str())
                },
            );
            let output = create.output().map_err(|error| {
                HostAccessError::Runtime(format!("Could not create host container: {error}"))
            })?;
            if !output.status.success() {
                return Err(HostAccessError::Runtime(format!(
                    "Could not create host container: {}",
                    command_said(&output.stderr)
                )));
            }
            let mut state = self.state.lock().expect("host state poisoned");
            if state.stopped
                || state
                    .grants
                    .get(&grant.id)
                    .map(|g| g.revoked)
                    .unwrap_or(true)
            {
                drop(state);
                let _ = self.remove_container(&name);
                return Err(HostAccessError::Denied(
                    "Host operation was stopped before it could start.".into(),
                ));
            }
            state.running.insert(
                operation_id.into(),
                RunningContainer {
                    name: name.clone(),
                    operation_id: operation_id.into(),
                    actor_id: grant.actor_id.clone(),
                    grant_id: Some(grant.id.clone()),
                },
            );
        }
        let result = self.start_attach_wait(&name, stdin, timeout);
        let remove_result = self.remove_container(&name);
        if remove_result.is_ok() {
            self.state
                .lock()
                .expect("host state poisoned")
                .running
                .remove(operation_id);
        }
        remove_result?;
        result
    }

    fn start_attach_wait(
        &self,
        name: &str,
        stdin: &[u8],
        timeout: Option<Duration>,
    ) -> HostAccessResult<ContainerRun> {
        let mut start = self.config.engine.command();
        start.args(["start", "-a"]);
        if !stdin.is_empty() {
            start.arg("-i");
            start.stdin(Stdio::piped());
        }
        start.arg(name);
        start.stdout(Stdio::piped()).stderr(Stdio::piped());
        // Counted from before the engine starts the container, so it is never shorter than the time
        // the sandbox's `timeout` counted inside it.
        let started = Instant::now();
        let mut child = start.spawn().map_err(|error| {
            HostAccessError::Runtime(format!("Could not start host container: {error}"))
        })?;
        if !stdin.is_empty() {
            if let Some(mut pipe) = child.stdin.take() {
                pipe.write_all(stdin).map_err(|error| {
                    HostAccessError::Runtime(format!("Could not write host input: {error}"))
                })?;
            }
        }
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| HostAccessError::Runtime("Could not capture host stdout.".into()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| HostAccessError::Runtime("Could not capture host stderr.".into()))?;
        let output_limit = self.config.output_limit;
        let stdout_reader = thread::spawn(move || read_capped(stdout, output_limit));
        let stderr_reader = thread::spawn(move || read_capped(stderr, output_limit));
        let deadline = Instant::now()
            + timeout.unwrap_or(self.config.operation_timeout)
            + Duration::from_secs(2);
        loop {
            if child
                .try_wait()
                .map_err(|error| {
                    HostAccessError::Runtime(format!("Could not inspect host process: {error}"))
                })?
                .is_some()
            {
                break;
            }
            if Instant::now() >= deadline {
                let ran_for = started.elapsed();
                /*
                 * The container is asked what became of it before it is removed. A kill by the
                 * memory limit can leave `start -a` hanging until this deadline; Docker on cgroup v2
                 * also leaves `OOMKilled` false for some of those kills, so the exit code and the
                 * time it ran are read as well.
                 */
                let inspected = self.run_engine([
                    "inspect",
                    "-f",
                    "{{.State.ExitCode}}|{{.State.OOMKilled}}",
                    name,
                ]);
                let _ = self.remove_container(name);
                let _ = child.kill();
                if let Ok(inspect) = inspected {
                    if let Some((exit, oom_killed)) =
                        parse_container_end(&String::from_utf8_lossy(&inspect.stdout))
                    {
                        if let Some(stopped) = stopped_by_sandbox(
                            exit,
                            oom_killed,
                            ran_for,
                            timeout.unwrap_or(self.config.operation_timeout),
                        ) {
                            return Err(stopped);
                        }
                    }
                }
                return Err(HostAccessError::Runtime(
                    "Host operation timed out and was stopped.".into(),
                ));
            }
            thread::sleep(Duration::from_millis(100));
        }
        let ran_for = started.elapsed();
        let status = child.wait().map_err(|error| {
            HostAccessError::Runtime(format!("Could not reap host process: {error}"))
        })?;
        let mut combined = stdout_reader
            .join()
            .map_err(|_| HostAccessError::Runtime("Host stdout reader panicked.".into()))??;
        combined.extend(
            stderr_reader
                .join()
                .map_err(|_| HostAccessError::Runtime("Host stderr reader panicked.".into()))??,
        );
        let text = String::from_utf8_lossy(&combined).into_owned();
        if !status.success() {
            /*
             * `start -a` exits non-zero both when the command ran and failed and when the engine
             * never got it running. Only the container's own state tells the two apart.
             */
            let inspect = self.run_engine([
                "inspect",
                "-f",
                "{{.State.ExitCode}}|{{.State.OOMKilled}}",
                name,
            ])?;
            let state = String::from_utf8_lossy(&inspect.stdout).trim().to_string();
            let Some((exit, oom_killed)) = parse_container_end(&state) else {
                return Err(HostAccessError::Runtime(format!(
                    "Host operation exited with an unreadable state ({state}): {text}"
                )));
            };
            if let Some(stopped) = stopped_by_sandbox(
                exit,
                oom_killed,
                ran_for,
                timeout.unwrap_or(self.config.operation_timeout),
            ) {
                return Err(stopped);
            }
            /*
             * The command RAN and exited non-zero. That is its answer, and the Bot gets the code
             * and the command's own output as a normal result (#562); only the engine failing to
             * create or start the container is a `Runtime` error the person is shown.
             */
            return Ok(ContainerRun {
                exit_code: exit,
                output: text,
            });
        }
        Ok(ContainerRun {
            exit_code: 0,
            output: text,
        })
    }

    fn verify_no_owned_containers(&self) -> HostAccessResult<()> {
        if !self.config.containers {
            return Ok(());
        }
        let filter = format!("label=openbot.host-access.instance={}", self.instance_label);
        let output = self
            .config
            .engine
            .command()
            .args(["ps", "-a", "--filter", &filter, "--format", "{{.Names}}"])
            .output()
            .map_err(|error| {
                HostAccessError::Runtime(format!(
                    "Could not verify host containers stopped: {error}"
                ))
            })?;
        if !output.status.success() {
            return Err(HostAccessError::Runtime(format!(
                "Could not verify host containers stopped: {}",
                command_said(&output.stderr)
            )));
        }
        let remaining = String::from_utf8_lossy(&output.stdout);
        if !remaining.trim().is_empty() {
            return Err(HostAccessError::Runtime(format!(
                "Host containers are still present: {}",
                remaining.trim()
            )));
        }
        // Volumes are not containers: a crash can leave one behind. They carry this instance's
        // label, so opening the app cleans them without touching another instance.
        let volumes = self
            .config
            .engine
            .command()
            .args(["volume", "ls", "--filter", &filter, "--format", "{{.Name}}"])
            .output()
            .ok();
        if let Some(volumes) = volumes.filter(|output| output.status.success()) {
            for name in String::from_utf8_lossy(&volumes.stdout)
                .lines()
                .map(str::trim)
                .filter(|name| !name.is_empty())
            {
                self.remove_cache_volume(name);
            }
        }
        Ok(())
    }

    fn run_engine<const N: usize>(&self, args: [&str; N]) -> HostAccessResult<Output> {
        self.config
            .engine
            .command()
            .args(args)
            .output()
            .map_err(|error| {
                HostAccessError::Runtime(format!("Could not run container engine: {error}"))
            })
    }

    fn remove_cache_volume(&self, name: &str) {
        if !self.config.containers {
            return;
        }
        let output = self.run_engine(["volume", "rm", "-f", name]);
        if let Err(error) = output {
            log::warn!("[host access] could not remove cache volume {name}: {error}");
        }
    }

    fn remove_container(&self, name: &str) -> HostAccessResult<()> {
        if !self.config.containers {
            return Ok(());
        }
        let output = self.run_engine(["rm", "-f", name])?;
        if !output.status.success() {
            let said = command_said(&output.stderr);
            let lower = said.to_lowercase();
            if lower.contains("no such container") || lower.contains("no container with name") {
                return Ok(());
            }
            return Err(HostAccessError::Runtime(format!(
                "Could not remove host container: {said}"
            )));
        }
        Ok(())
    }

    fn ensure_image_exists(&self) -> HostAccessResult<()> {
        if !self.config.containers {
            return Err(HostAccessError::Runtime(
                "The protection for commands is not available on this computer.".into(),
            ));
        }
        let output = self
            .config
            .engine
            .command()
            .args(["image", "inspect", &self.config.image])
            .output()
            .map_err(|error| {
                HostAccessError::Runtime(format!("Could not inspect host image: {error}"))
            })?;
        if output.status.success() {
            Ok(())
        } else {
            Err(HostAccessError::Runtime(format!(
                "Required host sandbox image is unavailable: {}",
                self.config.image
            )))
        }
    }
}

fn validate_config(config: &HostAccessConfig) -> HostAccessResult<()> {
    if config.base_url.trim().is_empty() {
        return Err(HostAccessError::InvalidConfig(
            "Host access base URL is required.".into(),
        ));
    }
    if config.token.trim().is_empty() {
        return Err(HostAccessError::InvalidConfig(
            "Host access token is required.".into(),
        ));
    }
    if config.image.trim().is_empty() {
        return Err(HostAccessError::InvalidConfig(
            "Host access container image is required.".into(),
        ));
    }
    Ok(())
}

/**
What the sandbox itself stopped, whatever was running in it: too long, or too much memory.

The time limit's `timeout` stops a command only once it has run for the limit, so a command that
ended sooner was not stopped for time, whatever its exit code. Before the limit, the memory limit is
what kills a command (exit 137, SIGKILL): `timeout` sends its kill only after the limit, and the
engine's own after the limit too. The engine's `OOMKilled` is not enough to tell: Docker on cgroup
v2 left it false for some commands its memory limit killed, and exit 137 was then read as the time
limit's kill. Those were told they had run for more than the limit, after a fraction of it.
*/
fn stopped_by_sandbox(
    exit_code: i64,
    oom_killed: bool,
    ran_for: Duration,
    timeout: Duration,
) -> Option<HostAccessError> {
    let out_of_time = ran_for >= timeout;
    if oom_killed || (exit_code == 137 && !out_of_time) {
        return Some(HostAccessError::Runtime(MEMORY_SENTENCE.into()));
    }
    if out_of_time && (exit_code == 124 || exit_code == 137) {
        return Some(HostAccessError::Runtime(
            "Host operation timed out and was stopped.".into(),
        ));
    }
    None
}

/** `exit|oom` as the engine's inspect prints it, or None when it printed something else. */
fn parse_container_end(state: &str) -> Option<(i64, bool)> {
    let (exit, oom) = state.trim().split_once('|')?;
    Some((
        exit.trim().parse().ok()?,
        oom.trim().eq_ignore_ascii_case("true"),
    ))
}

/// A destructive command the desktop handles with the #147 Trash guard, unless the server says it
/// is a command with no filesystem deletion to put in the Trash: a git history command the person
/// may allow once (#562 item 5), a generic command (#623), or a write (#600).
fn destructive_uses_trash_guard(kind: Option<&str>) -> bool {
    !matches!(kind, Some("git") | Some("run") | Some("write"))
}

fn public_error_message(error: &HostAccessError) -> String {
    match error {
        HostAccessError::InvalidConfig(_) => "Local host access is not configured.".into(),
        HostAccessError::Http(_) => "The desktop lost its host access connection.".into(),
        HostAccessError::Runtime(message) if message.contains(MEMORY_SENTENCE) => {
            MEMORY_SENTENCE.into()
        }
        HostAccessError::Runtime(message) if message.contains("timed out") => {
            "The host operation timed out and was stopped.".into()
        }
        HostAccessError::Runtime(message) if message.contains("output exceeded") => {
            "The host operation produced too much output and was stopped.".into()
        }
        HostAccessError::Runtime(_) => "The local sandbox could not complete the operation.".into(),
        HostAccessError::Io(_) => "The local file operation failed.".into(),
        HostAccessError::Denied(message) if message.contains("approved folder") => {
            "The requested path is outside the approved folder.".into()
        }
        HostAccessError::Denied(message) if message.contains("unavailable") => {
            "The requested path is unavailable.".into()
        }
        HostAccessError::Denied(message) if message.contains("cannot be granted") => {
            "That folder cannot be granted to a Bot.".into()
        }
        HostAccessError::Denied(message) => message.clone(),
    }
}

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn endpoint(base: &str, path: &str) -> String {
    format!("{}{}", base.trim_end_matches('/'), path)
}

fn required_grant_id(operation: &DesktopOperation) -> HostAccessResult<&str> {
    operation
        .grant_id
        .as_deref()
        .ok_or_else(|| HostAccessError::Denied("Host operation missing grant id.".into()))
}

/// Git's environment for a command that may carry the token (#570 review).
///
/// THE REPO CONFIG IS THE ATTACKER'S. The approved folder is writable after the first write, so a
/// helper, a hook, an fsmonitor or a URL rewrite there could run a program with `GH_TOKEN` in its
/// environment. These entries are appended after the repo config, so they win:
///
/// - the generic helper list and the github.com-specific list are emptied, then ours is added;
/// - `credential.useHttpPath=false` makes a path-specific helper in the repo irrelevant;
/// - hooks, fsmonitor, the pager, the editor and the rebase sequence editor are neutralised;
/// - the global attributes file is `/dev/null`, and `GIT_ATTR_SOURCE` is the empty tree, so the
///   repo's `.gitattributes` cannot start a checkout filter;
/// - only HTTPS transport is allowed, and every other protocol is explicitly denied (a repo cannot
///   re-enable ssh/file/ext with a later, more specific key);
/// - the system config is not read; the person's global config is kept for their identity, and the
///   dangerous keys above override it.
///
/// `core.hooksPath=/dev/null` is the Linux sandbox's null device; this env only ever goes into that
/// container.
/// The empty tree, which git accepts as `GIT_ATTR_SOURCE` since 2.40: with it, the working tree's
/// `.gitattributes` is not read, so a repo-declared `filter=x` cannot start a program on checkout.
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

fn git_config_entries(helper: &str) -> Vec<(&'static str, String)> {
    vec![
        ("credential.helper", String::new()),
        ("credential.https://github.com.helper", String::new()),
        ("credential.https://github.com.helper", helper.to_string()),
        ("credential.useHttpPath", "false".into()),
        ("core.hooksPath", "/dev/null".into()),
        ("core.fsmonitor", "false".into()),
        ("core.pager", "cat".into()),
        ("core.editor", "true".into()),
        ("sequence.editor", "true".into()),
        ("core.attributesFile", "/dev/null".into()),
        ("protocol.allow", "never".into()),
        ("protocol.https.allow", "always".into()),
        ("protocol.file.allow", "never".into()),
        ("protocol.git.allow", "never".into()),
        ("protocol.ssh.allow", "never".into()),
        ("protocol.http.allow", "never".into()),
        ("protocol.ftp.allow", "never".into()),
        ("protocol.ftps.allow", "never".into()),
        ("protocol.ext.allow", "never".into()),
    ]
}

fn append_git_config(command: &mut Command, helper: &str) {
    let entries = git_config_entries(helper);
    command.args([
        "GIT_TERMINAL_PROMPT=0",
        "GIT_CONFIG_NOSYSTEM=1",
        &format!("GIT_ATTR_SOURCE={EMPTY_TREE}"),
    ]);
    command.arg(format!("GIT_CONFIG_COUNT={}", entries.len()));
    for (index, (key, value)) in entries.iter().enumerate() {
        command.arg(format!("GIT_CONFIG_KEY_{index}={key}"));
        command.arg(format!("GIT_CONFIG_VALUE_{index}={value}"));
    }
}

/// What a worktree's `.git` file points at: the shared `.git` of the repository, and this
/// worktree's own name under it (#575).
struct GitWorktree {
    common: PathBuf,
    /// The `<name>` of `<common>/worktrees/<name>`, read from the `.git` file itself so the
    /// writable overlay is one worktree, never the whole `worktrees/` folder.
    name: String,
}

/// The common git directory of an approved folder that is a worktree, when it lives outside the
/// folder. A worktree's `.git` is a file naming `<repo>/.git/worktrees/<name>`, and git cannot read
/// it from a sandbox that mounts only the worktree (#575).
fn git_worktree(root: &Path) -> Option<GitWorktree> {
    /*
     * A CLONE NEEDS NOTHING: its `.git` is already inside the approved folder. Only the worktree's
     * `.git` FILE names a directory outside it.
     */
    let said = std::fs::read_to_string(root.join(".git")).ok()?;
    let gitdir = said.lines().next()?.strip_prefix("gitdir:")?.trim();
    if gitdir.is_empty() {
        return None;
    }
    let gitdir = PathBuf::from(gitdir);
    let gitdir = if gitdir.is_absolute() {
        gitdir
    } else {
        root.join(gitdir)
    };
    let gitdir = std::fs::canonicalize(gitdir).ok()?;
    let name = gitdir.file_name()?.to_str()?.to_owned();
    if name.is_empty() || name == "." || name == ".." {
        return None;
    }
    let worktrees = gitdir.parent()?;
    let common = worktrees.parent()?;
    let root = std::fs::canonicalize(root).ok()?;
    /*
     * ONLY A REAL REPOSITORY'S .git. A `.git` file is written by the repository, and it can point
     * anywhere; requiring `<common>/worktrees/<name>`, a directory called `.git` and the
     * `worktrees/` folder keeps a crafted one from asking the sandbox to mount /etc, the person's
     * home or an unrelated repository's folder. A normal clone's .git is already inside the
     * approved folder.
     */
    if worktrees.file_name().and_then(|part| part.to_str()) != Some("worktrees")
        || common.file_name().and_then(|part| part.to_str()) != Some(".git")
        || !common.is_dir()
        || !gitdir.is_dir()
        || common.starts_with(&root)
    {
        return None;
    }
    Some(GitWorktree {
        common: common.to_path_buf(),
        name,
    })
}

fn append_container_create_args(
    command: &mut Command,
    config: &HostAccessConfig,
    instance_label: &str,
    name: &str,
    root: &Path,
    writable: bool,
    script: &str,
    github: Option<&GithubCredential>,
) {
    append_container_create_args_with(
        command,
        config,
        instance_label,
        name,
        root,
        writable,
        script,
        github,
        &config.memory,
        &config.memory_swap,
        Some(config.operation_timeout),
        None,
    );
}

#[allow(clippy::too_many_arguments)]
fn append_container_create_args_with(
    command: &mut Command,
    config: &HostAccessConfig,
    instance_label: &str,
    name: &str,
    root: &Path,
    writable: bool,
    script: &str,
    github: Option<&GithubCredential>,
    memory: &str,
    memory_swap: &str,
    timeout: Option<Duration>,
    cache_volume: Option<&str>,
) {
    let (uid, gid) = owner_ids();
    command.args([
        "create",
        "--name",
        name,
        "--pull",
        "never",
        "--read-only",
        "--interactive",
        "--tmpfs",
    ]);
    match config.engine.engine {
        Engine::Docker => {
            command.arg(format!(
                "/tmp:rw,nosuid,nodev,noexec,size=64m,uid={uid},gid={gid},mode=700"
            ));
            command.args(["--tmpfs"]);
            command.arg(format!(
                "{WORKSPACE_MOUNT}:rw,nosuid,nodev,exec,size={WORKSPACE_TMPFS_SIZE},uid={uid},gid={gid},mode=700"
            ));
        }
        Engine::Podman => {
            command.arg("/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777");
            command.args(["--tmpfs"]);
            command.arg(format!(
                "{WORKSPACE_MOUNT}:rw,nosuid,nodev,exec,size={WORKSPACE_TMPFS_SIZE},mode=1777"
            ));
            command.args(["--read-only-tmpfs=false"]);
        }
    }
    command.args(["--mount"]);
    let bind_recursion = match config.engine.engine {
        Engine::Docker => "bind-recursive=disabled",
        Engine::Podman => "bind-nonrecursive=true",
    };
    let readonly = if writable { "" } else { ",readonly" };
    /*
     * THE FOLDER THE PERSON APPROVED IS KEPT CANONICAL, AND DOCKER REFUSES THAT FORM ON WINDOWS
     * (#582). `canonicalize` answers `\\?\D:\dev\project` there, and the extended-length prefix
     * is not a path Docker accepts as a bind source, so every approved folder failed to mount.
     * `plain` gives the same folder back as `D:\dev\project`, and leaves the prefix when it is
     * the only spelling that names the folder (a device name, a trailing space). Containment checks
     * above still use the canonical path.
     */
    let mount_root = crate::paths::plain(root.to_path_buf());
    command.arg(format!(
        "type=bind,src={},dst={APPROVED_MOUNT}{readonly},{bind_recursion}",
        mount_root.display()
    ));
    /*
     * THE CACHE IS A NAMED VOLUME PER GRANT, not HOME (#636). BUN, npm and pip read these paths;
     * nothing in it is configuration. A command carrying a GitHub token never receives it.
     */
    if let Some(volume) = cache_volume {
        command.args(["--mount"]);
        command.arg(format!("type=volume,src={volume},dst={CACHE_MOUNT}"));
    }
    /*
     * THE SAME FOLDER AT ITS REAL PATH (#206). The agent names the folder the way the person sees
     * it (`/private/tmp/...`, `~/OpenBot/Shared`); /approved is an implementation name it should not
     * have to translate. The second bind is the same read-only (or writable) data, so it opens no
     * path that the first did not. Windows keeps /approved: a `C:\...` destination is not a POSIX
     * path inside the Linux sandbox.
     */
    if real_path_mount_allowed(root)
        && root != Path::new(APPROVED_MOUNT)
        && root != Path::new(WORKSPACE_MOUNT)
    {
        command.args(["--mount"]);
        command.arg(format!(
            "type=bind,src={},dst={}{readonly},{bind_recursion}",
            mount_root.display(),
            mount_root.display()
        ));
    }
    /*
     * A NORMAL CHECKOUT'S GIT ADMIN FILES ARE READ-ONLY (#600, P0). The folder above is mounted
     * writable as a whole; without this overlay an approved write could leave a hook or a
     * `core.fsmonitor` in `.git/config`, which the person's own git runs on the host, outside the
     * sandbox. `objects`, `refs`, `logs`, `index` and `HEAD` stay writable, so commits work.
     * Worktrees (`.git` is a file) are handled below; Windows is a declared limit.
     */
    if writable && cfg!(not(target_os = "windows")) {
        let git = root.join(".git");
        if git.is_dir() {
            let mut targets = vec![format!("{APPROVED_MOUNT}/.git")];
            if real_path_mount_allowed(root)
                && root != Path::new(APPROVED_MOUNT)
                && root != Path::new(WORKSPACE_MOUNT)
            {
                targets.push(format!("{}/.git", mount_root.display()));
            }
            for part in ["hooks", "config", "info"] {
                let path = git.join(part);
                if !path.exists() {
                    continue;
                }
                for target in &targets {
                    command.args(["--mount"]);
                    command.arg(format!(
                        "type=bind,src={},dst={target}/{part},readonly,{bind_recursion}",
                        crate::paths::plain(path.clone()).display()
                    ));
                }
            }
        }
    }
    /*
     * A WORKTREE'S GIT DIRECTORY (#575). The folder above is the working tree, but its `.git` file
     * names `<repo>/.git/worktrees/<name>`, outside the folder. Mount that common directory at the
     * same absolute path, ALWAYS read-only: `config`, `hooks/`, `info/` and `packed-refs` are read
     * by the person's own git on the host, outside the sandbox, and a writable `hooks/post-checkout`
     * or a `core.fsmonitor` in `config` would run there — a way out of the sandbox.
     *
     * WHAT A COMMIT WRITES is overlaid writable when the folder may be written: `objects`, `refs`,
     * `logs`, and this worktree's own `worktrees/<name>` (index, HEAD, reflog). Never the whole
     * `worktrees/`: the other worktrees stay read-only. The rest of the repository stays out.
     */
    if cfg!(not(target_os = "windows")) {
        if let Some(worktree) = git_worktree(root)
            .filter(|worktree| validate_mount_path(&worktree.common).is_ok())
            .filter(|worktree| {
                !config
                    .forbidden_paths
                    .iter()
                    .any(|forbidden| worktree.common.starts_with(forbidden))
            })
        {
            command.args(["--mount"]);
            let common = crate::paths::plain(worktree.common.clone());
            command.arg(format!(
                "type=bind,src={},dst={},readonly,{bind_recursion}",
                common.display(),
                common.display()
            ));
            if writable {
                let mut mounts = vec![
                    worktree.common.join("objects"),
                    worktree.common.join("refs"),
                    worktree.common.join("logs"),
                    worktree.common.join("worktrees").join(&worktree.name),
                ];
                for mount in mounts.drain(..) {
                    if !mount.is_dir() {
                        continue;
                    }
                    let mount = crate::paths::plain(mount);
                    command.args(["--mount"]);
                    command.arg(format!(
                        "type=bind,src={},dst={},{bind_recursion}",
                        mount.display(),
                        mount.display()
                    ));
                }
            }
        }
    }
    /*
     * ONE COMMAND'S GITHUB TOKEN (#570). A folder of its own, read-only, outside the person's
     * folder and outside /workspace: the container config only names the file, and the command's
     * own shell reads it into GH_TOKEN. No mount when there is no token.
     */
    if let Some(directory) = github.and_then(|github| github.directory.as_ref()) {
        command.args(["--mount"]);
        command.arg(format!(
            "type=bind,src={},dst={GITHUB_MOUNT},readonly",
            crate::paths::plain(directory.clone()).display()
        ));
    }
    command.arg("--user");
    command.arg(format!("{uid}:{gid}"));
    command.args([
        "--workdir",
        WORKSPACE_MOUNT,
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges=true",
        "--pids-limit",
    ]);
    command.arg(&config.pids_limit);
    command.arg("--memory");
    command.arg(memory);
    command.arg("--memory-swap");
    command.arg(memory_swap);
    command.args(["--label", "openbot.host-access=true"]);
    command.arg("--label");
    command.arg(format!("openbot.host-access.instance={instance_label}"));
    command.args(["--entrypoint", "/usr/bin/env"]);
    command.arg(&config.image);
    command.args(["-i", "PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/workspace"]);
    if cache_volume.is_some() {
        command.args([
            format!("BUN_INSTALL_CACHE_DIR={CACHE_MOUNT}/bun"),
            format!("npm_config_cache={CACHE_MOUNT}/npm"),
            format!("XDG_CACHE_HOME={CACHE_MOUNT}/xdg"),
            format!("PIP_CACHE_DIR={CACHE_MOUNT}/pip"),
        ]);
    }
    if let Some(github) = github {
        if github.directory.is_some() {
            /*
             * The image's `gh` wrapper reads this file and puts the token in GH_TOKEN for that
             * process only. Git's helper reads the same file when it answers a credential request;
             * GIT_TERMINAL_PROMPT=0 keeps a command that cannot authenticate from waiting on a
             * terminal that is not there. Only github.com receives the token.
             */
            command.arg(format!("TURNO_GH_TOKEN_FILE={GITHUB_TOKEN_PATH}"));
            append_git_config(
                command,
                &format!("!f() {{ test \"$1\" = get || exit 0; printf 'username=x-access-token\\npassword=%s\\n' \"$(cat {GITHUB_TOKEN_PATH})\"; }}; f"),
            );
        } else if github.not_connected {
            // `gh` and git print this sentence instead of asking for `gh auth login`.
            command.arg(format!(
                "TURNO_GH_NOT_CONNECTED_MESSAGE={}",
                config.github_not_connected
            ));
            append_git_config(
                command,
                "!f() { test \"$1\" = get || exit 0; printf '%s\\n' \"$TURNO_GH_NOT_CONNECTED_MESSAGE\" >&2; exit 1; }; f",
            );
        } else if github.separate {
            // The command mixes GitHub with another network program. No file, no GH_TOKEN; `gh`
            // and git print this sentence and stop, so the token cannot travel with the other one.
            command.arg(format!(
                "TURNO_GH_SEPARATE_MESSAGE={}",
                config.github_separate
            ));
            append_git_config(
                command,
                "!f() { test \"$1\" = get || exit 0; printf '%s\\n' \"$TURNO_GH_SEPARATE_MESSAGE\" >&2; exit 1; }; f",
            );
        }
    }
    if let Some(timeout) = timeout {
        command.args(["timeout", "--signal=TERM", "--kill-after=1s"]);
        command.arg(format!("{}s", timeout.as_secs().max(1)));
    }
    command.args(["sh", "-lc", script]);
}

fn owner_ids() -> (u32, u32) {
    #[cfg(unix)]
    unsafe {
        (libc::getuid(), libc::getgid())
    }
    #[cfg(not(unix))]
    {
        (1000, 1000)
    }
}

struct ForbiddenPaths {
    exact_or_ancestor_only: Vec<PathBuf>,
    protected_subtrees: Vec<PathBuf>,
}

fn validate_grant_root(path: &Path, configured_forbidden: &[PathBuf]) -> HostAccessResult<PathBuf> {
    validate_grant_root_with_forbidden(path, &forbidden_paths(configured_forbidden))
}

fn validate_grant_root_with_forbidden(
    path: &Path,
    forbidden: &ForbiddenPaths,
) -> HostAccessResult<PathBuf> {
    let root = canonical(path)?;
    if root.parent().is_none() {
        return Err(HostAccessError::Denied(
            "The filesystem root cannot be granted.".into(),
        ));
    }
    for denied in &forbidden.exact_or_ancestor_only {
        if &root == denied || path_contains(&root, denied) {
            return Err(HostAccessError::Denied(
                "That folder cannot be granted to a Bot.".into(),
            ));
        }
    }
    for denied in &forbidden.protected_subtrees {
        if path_contains(&root, denied) || path_contains(denied, &root) {
            return Err(HostAccessError::Denied(
                "That folder cannot be granted to a Bot.".into(),
            ));
        }
    }
    Ok(root)
}

/**
 * Docker's `--mount` argument is comma-separated, so a path with a comma, quote, equals sign or
 * line break would add mount options of its own. Refuse the grant instead of trying to escape it:
 * the person can rename the folder, and a path that cannot be escaped cannot be got wrong (#206).
 */
fn validate_mount_path(root: &Path) -> HostAccessResult<()> {
    let text = root.to_string_lossy();
    if text.contains(',')
        || text.contains('"')
        || text.contains('=')
        || text.contains('\n')
        || text.contains('\r')
    {
        return Err(HostAccessError::Denied(
            "The folder's path cannot contain a comma, double quote, equals sign or line break. Rename the folder or a parent folder and choose it again. / O caminho da pasta não pode ter vírgula, aspas duplas, sinal de igual ou quebra de linha. Renomeie a pasta ou uma pasta acima e escolha de novo.".into(),
        ));
    }
    Ok(())
}

fn forbidden_paths(configured: &[PathBuf]) -> ForbiddenPaths {
    forbidden_paths_with_home(configured, home_dir().as_deref())
}

fn forbidden_paths_with_home(configured: &[PathBuf], home: Option<&Path>) -> ForbiddenPaths {
    let mut exact_or_ancestor_only = Vec::new();
    let mut protected_subtrees = Vec::new();
    protected_subtrees.extend(configured.iter().filter_map(|path| canonical(path).ok()));
    if let Some(home) = home.and_then(|path| canonical(path).ok()) {
        exact_or_ancestor_only.push(home.clone());
        for relative in [
            // The installation root: the vault (`.secrets`) lives here. Granting it would hand the
            // agent every credential, so neither it nor a child or a symlink to it is a folder a
            // person can approve.
            ".openbot",
            ".ssh",
            ".gnupg",
            ".aws",
            ".config/gcloud",
            ".config/gh",
            ".local/share/keyrings",
            ".claude",
            ".codex",
            ".cargo/credentials",
            ".cargo/credentials.toml",
            ".netrc",
            ".git-credentials",
            ".npmrc",
            ".docker",
            ".kube",
            "Library/Application Support/OpenBot",
            "Library/Application Support/app.turno.desktop",
            "Library/Application Support/Google/Chrome",
            "Library/Application Support/BraveSoftware",
            "Library/Application Support/Firefox",
            // The window's own web storage: cookies, local storage, the session of the app on this
            // machine. A Bot with this folder could read `turno-install` and become the owner.
            "Library/WebKit",
            "Library/HTTPStorages",
            "Library/Caches/app.turno.desktop",
            "Library/Containers/app.turno.desktop",
            "Library/Keychains",
            "AppData/Roaming/OpenBot",
            "AppData/Roaming/app.turno.desktop",
            "AppData/Roaming/GitHub CLI",
            "AppData/Local/Google/Chrome",
            "AppData/Local/BraveSoftware",
            "AppData/Local/app.turno.desktop",
            "AppData/Local/Turno",
            "AppData/Roaming/Mozilla/Firefox",
            "AppData/Roaming/Microsoft/Windows/PowerShell",
        ] {
            protected_subtrees.push(home.join(relative));
        }
    }
    for path in [
        "/System",
        "/Library",
        "/Applications",
        "/private/etc",
        "/etc",
        "/var/run",
    ] {
        if let Ok(path) = canonical(Path::new(path)) {
            protected_subtrees.push(path);
        }
    }
    #[cfg(windows)]
    protected_subtrees.extend(
        windows_environment_paths(|name| std::env::var_os(name))
            .iter()
            .filter_map(|path| canonical(path).ok()),
    );
    ForbiddenPaths {
        exact_or_ancestor_only,
        protected_subtrees,
    }
}

#[cfg(any(windows, test))]
fn windows_environment_paths(
    mut get_env: impl FnMut(&str) -> Option<std::ffi::OsString>,
) -> Vec<PathBuf> {
    // Installations may relocate these folders; ProgramW6432 also covers the native
    // Program Files directory when this process runs under WOW64.
    let mut paths: Vec<_> = [
        "SystemRoot",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
        "ProgramData",
    ]
    .into_iter()
    .filter_map(&mut get_env)
    .map(PathBuf::from)
    .collect();
    if let Some(app_data) = get_env("AppData") {
        paths.push(PathBuf::from(app_data).join("GitHub CLI"));
    }
    paths
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from).or({
        #[cfg(windows)]
        {
            std::env::var_os("USERPROFILE").map(PathBuf::from)
        }
        #[cfg(not(windows))]
        {
            None
        }
    })
}

fn resolve_relative(root: &Path, relative: &str) -> HostAccessResult<PathBuf> {
    reject_unsafe_relative(relative)?;
    let root = canonical(root)?;
    let target = canonical(&root.join(relative))?;
    if path_contains(&root, &target) {
        Ok(target)
    } else {
        Err(HostAccessError::Denied(
            "Host path escaped the approved folder.".into(),
        ))
    }
}

fn resolve_relative_for_write(root: &Path, relative: &str) -> HostAccessResult<PathBuf> {
    reject_unsafe_relative(relative)?;
    let root = canonical(root)?;
    let raw = root.join(relative);
    let parent = raw
        .parent()
        .ok_or_else(|| HostAccessError::Denied("Host write has no parent directory.".into()))?;
    let parent = canonical(parent)?;
    if !path_contains(&root, &parent) {
        return Err(HostAccessError::Denied(
            "Host write escaped the approved folder.".into(),
        ));
    }
    if raw.exists() {
        let existing = canonical(&raw)?;
        if !path_contains(&root, &existing) {
            return Err(HostAccessError::Denied(
                "Host write target escaped through a link.".into(),
            ));
        }
    }
    Ok(raw)
}

fn reject_unsafe_relative(relative: &str) -> HostAccessResult<()> {
    let path = Path::new(relative);
    if path.is_absolute() {
        return Err(HostAccessError::Denied(
            "Host path must be relative.".into(),
        ));
    }
    for component in path.components() {
        if matches!(
            component,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        ) {
            return Err(HostAccessError::Denied(
                "Host path cannot traverse upward.".into(),
            ));
        }
    }
    Ok(())
}

fn canonical(path: &Path) -> HostAccessResult<PathBuf> {
    fs::canonicalize(path).map_err(|_| HostAccessError::Denied("Host path is unavailable.".into()))
}

fn path_contains(root: &Path, candidate: &Path) -> bool {
    let root = normalize_for_compare(root);
    let candidate = normalize_for_compare(candidate);
    candidate == root || candidate.starts_with(&root)
}

fn normalize_for_compare(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

fn host_relative(root: &Path, path: &Path) -> HostAccessResult<PathBuf> {
    path.strip_prefix(root)
        .map(PathBuf::from)
        .map_err(|_| HostAccessError::Denied("Host path escaped the approved folder.".into()))
}

fn host_relative_for_write(root: &Path, path: &Path) -> HostAccessResult<PathBuf> {
    path.strip_prefix(root)
        .map(PathBuf::from)
        .map_err(|_| HostAccessError::Denied("Host write escaped the approved folder.".into()))
}

/**
 * A write is only a write if the file is on THIS computer afterwards, with the bytes that were
 * sent (#626). The container can mount a read-only overlay over `.git/hooks`, or miss the real
 * path bind, and still exit zero in the writable layer; reading the host path is the proof the
 * person's folder actually changed.
 */
fn confirm_write_landed(
    relative_path: &str,
    target: &Path,
    content: &[u8],
) -> HostAccessResult<()> {
    let written = std::fs::read(target).map_err(|_| {
        HostAccessError::Denied(format!(
            "Não foi possível confirmar que {relative_path} foi salvo: o arquivo não existe na pasta liberada."
        ))
    })?;
    if written != content {
        return Err(HostAccessError::Denied(format!(
            "O conteúdo de {relative_path} não foi salvo na pasta liberada; nada foi confirmado."
        )));
    }
    Ok(())
}

fn container_path(relative: &Path) -> String {
    let suffix = relative
        .components()
        .filter_map(|component| match component {
            Component::Normal(value) => Some(value.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/");
    if suffix.is_empty() {
        APPROVED_MOUNT.into()
    } else {
        format!("{APPROVED_MOUNT}/{suffix}")
    }
}

fn shell_quote(value: String) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn backup_name_for(relative: &Path) -> String {
    let safe = relative
        .components()
        .filter_map(|component| match component {
            Component::Normal(value) => Some(value.to_string_lossy()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("__")
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') {
                ch
            } else {
                '_'
            }
        })
        .collect::<String>();
    format!(
        "{}-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
        if safe.is_empty() { "file".into() } else { safe }
    )
}

/// The path as the person reads it on this computer, without Windows' canonical `\\?\` prefix.
fn plain_path(root: &Path) -> String {
    crate::paths::plain(root.to_path_buf())
        .display()
        .to_string()
}

fn display_name_for(root: &Path) -> String {
    root.file_name()
        .and_then(OsStr::to_str)
        .filter(|name| !name.is_empty())
        .unwrap_or("Selected folder")
        .to_string()
}

fn fresh_id(prefix: &str) -> String {
    format!(
        "{prefix}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    )
}

fn cache_volume_for(grant_id: &str) -> String {
    let safe: String = grant_id
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '-' })
        .take(48)
        .collect();
    format!("openbot-host-cache-{safe}")
}

fn fresh_container_name(operation_id: &str) -> String {
    let safe: String = operation_id
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '-' })
        .take(32)
        .collect();
    format!("openbot-host-{safe}-{}", std::process::id())
}

/// Read a stream, keeping the beginning and the end when it is larger than `limit`.
///
/// The command is NOT killed for talking too much: a test suite or a compiler can produce more
/// than 64 KiB, and killing it turned an answer into an error (#639). The middle is dropped and a
/// one-line warning says how much there was.
fn read_capped<R: Read>(mut reader: R, limit: usize) -> HostAccessResult<Vec<u8>> {
    let mut head = Vec::with_capacity(limit.min(8192));
    let mut tail: VecDeque<u8> = VecDeque::with_capacity(limit + 1);
    let mut total = 0usize;
    let mut buffer = [0_u8; 8192];
    loop {
        let read = reader.read(&mut buffer).map_err(|error| {
            HostAccessError::Runtime(format!("Could not read host output: {error}"))
        })?;
        if read == 0 {
            break;
        }
        total = total.saturating_add(read);
        let mut chunk = &buffer[..read];
        if head.len() < limit {
            let take = (limit - head.len()).min(chunk.len());
            head.extend_from_slice(&chunk[..take]);
            chunk = &chunk[take..];
        }
        if !chunk.is_empty() {
            tail.extend(chunk.iter().copied());
            while tail.len() > limit {
                tail.pop_front();
            }
        }
    }
    if total <= limit {
        return Ok(head);
    }
    let mut output = head;
    output.extend_from_slice(
        format!(
            "\n[... output truncated: {total} bytes total; showing first and last {limit} bytes ...]\n"
        )
        .as_bytes(),
    );
    output.extend(tail);
    Ok(output)
}

/// Read a stream, keeping only its last `limit` bytes (the status tool's own contract).
fn read_tail<R: Read>(mut reader: R, limit: usize) -> HostAccessResult<Vec<u8>> {
    let mut tail: VecDeque<u8> = VecDeque::with_capacity(limit + 1);
    let mut buffer = [0_u8; 8192];
    loop {
        let read = reader.read(&mut buffer).map_err(|error| {
            HostAccessError::Runtime(format!("Could not read host output: {error}"))
        })?;
        if read == 0 {
            break;
        }
        tail.extend(buffer[..read].iter().copied());
        while tail.len() > limit {
            tail.pop_front();
        }
    }
    Ok(tail.into_iter().collect())
}

fn parse_running(state: &str) -> Option<(bool, i64)> {
    let (running, exit) = state.trim().split_once('|')?;
    Some((
        running.trim().eq_ignore_ascii_case("true"),
        exit.trim().parse().ok()?,
    ))
}

#[cfg(test)]
mod command_policy_tests {
    use super::*;

    #[test]
    fn unknown_or_missing_policy_asks() {
        assert_eq!(CommandPolicy::from_wire(None), CommandPolicy::Ask);
        assert_eq!(
            CommandPolicy::from_wire(Some("sometimes")),
            CommandPolicy::Ask
        );
        assert_eq!(
            CommandPolicy::from_wire(Some("allow")),
            CommandPolicy::Allow
        );
        assert_eq!(
            CommandPolicy::from_wire(Some("never")),
            CommandPolicy::Never
        );
    }

    /*
     * #562 item 5. A read in the approved folder does not ask; `never` still refuses; a write
     * asks once and then proceeds for that conversation (or for that agent); destructive always
     * asks, even after both standing choices.
     */
    #[test]
    fn a_read_runs_directly_and_never_still_refuses() {
        assert_eq!(
            command_approval(CommandPolicy::Never, false, false, true, false, false),
            CommandApproval::Refuse
        );
        assert_eq!(
            command_approval(CommandPolicy::Ask, false, false, true, false, false),
            CommandApproval::Proceed
        );
        assert_eq!(
            command_approval(CommandPolicy::Allow, false, false, true, false, false),
            CommandApproval::Proceed
        );
    }

    #[test]
    fn a_write_asks_once_per_conversation_or_for_the_agent() {
        let first = CommandApproval::Ask {
            offer_conversation: true,
            offer_agent: true,
        };
        assert_eq!(
            command_approval(CommandPolicy::Ask, false, true, true, false, false),
            first
        );
        // The second write in the same conversation, and the same agent in another one.
        assert_eq!(
            command_approval(CommandPolicy::Ask, false, true, true, true, false),
            CommandApproval::Proceed
        );
        assert_eq!(
            command_approval(CommandPolicy::Ask, false, true, true, false, true),
            CommandApproval::Proceed
        );
        // No conversation id means no "this conversation" button, but the agent one remains.
        assert_eq!(
            command_approval(CommandPolicy::Ask, false, true, false, false, false),
            CommandApproval::Ask {
                offer_conversation: false,
                offer_agent: true
            }
        );
    }

    /// The count the CEO asked for: `git status`, three file edits, commit and a normal push.
    /// Before item 5 that was six native boxes; now the read is direct, the first write asks, and
    /// the conversation choice covers the other two edits, the commit and the push. A force push
    /// is the one extra, because it is destructive.
    #[test]
    fn the_typical_flow_asks_once_not_six_times() {
        let read = command_approval(CommandPolicy::Ask, false, false, true, false, false);
        let first_write = command_approval(CommandPolicy::Ask, false, true, true, false, false);
        let later_write = command_approval(CommandPolicy::Ask, false, true, true, true, false);
        let commit = command_approval(CommandPolicy::Ask, false, true, true, true, false);
        let push = command_approval(CommandPolicy::Ask, false, true, true, true, false);
        let force_push = command_approval(CommandPolicy::Ask, true, true, true, true, false);
        assert_eq!(read, CommandApproval::Proceed);
        assert_eq!(
            first_write,
            CommandApproval::Ask {
                offer_conversation: true,
                offer_agent: true
            }
        );
        assert_eq!(later_write, CommandApproval::Proceed);
        assert_eq!(commit, CommandApproval::Proceed);
        assert_eq!(push, CommandApproval::Proceed);
        assert_eq!(
            force_push,
            CommandApproval::Ask {
                offer_conversation: false,
                offer_agent: false
            }
        );
    }

    /// A send can come with the folder mounted read-only (`git push`, `gh issue create`). The
    /// server sends `writeIntent`; it follows the same once-per-conversation rule as a write.
    #[test]
    fn a_send_that_leaves_the_folder_read_only_asks_once() {
        assert_eq!(
            command_approval(CommandPolicy::Ask, false, true, true, false, false),
            CommandApproval::Ask {
                offer_conversation: true,
                offer_agent: true
            }
        );
        assert_eq!(
            command_approval(CommandPolicy::Ask, false, true, true, true, false),
            CommandApproval::Proceed
        );
    }

    #[test]
    fn a_destructive_command_always_asks() {
        for writable in [false, true] {
            assert_eq!(
                command_approval(CommandPolicy::Ask, true, writable, true, true, true),
                CommandApproval::Ask {
                    offer_conversation: false,
                    offer_agent: false
                }
            );
        }
    }

    #[test]
    fn the_local_allow_list_is_per_bot_folder_and_conversation_and_survives_reload() {
        let dir = std::env::temp_dir().join(fresh_id("allow-list"));
        let path = dir.join("host-command-approvals.json");
        let list = LocalCommandAllowList::new(&path);
        let root = Path::new("/Users/someone/project");
        let other = Path::new("/Users/someone/other");
        assert!(!list.allows("bot-a", root));
        assert!(!list.allows_write_in_conversation("bot-a", root, "thread-1"));
        list.remember("bot-a", root).unwrap();
        list.remember_write_in_conversation("bot-a", root, "thread-1")
            .unwrap();
        list.remember_write_for_agent("bot-a", root).unwrap();
        let reloaded = LocalCommandAllowList::new(&path);
        assert!(reloaded.allows("bot-a", root));
        assert!(reloaded.allows_write_in_conversation("bot-a", root, "thread-1"));
        assert!(reloaded.allows_write_for_agent("bot-a", root));
        assert!(!reloaded.allows_write_in_conversation("bot-a", root, "thread-2"));
        assert!(!reloaded.allows_write_in_conversation("bot-b", root, "thread-1"));
        assert!(!reloaded.allows_write_in_conversation("bot-a", other, "thread-1"));
        assert!(!reloaded.allows_write_for_agent("bot-b", root));
        assert!(!reloaded.allows_write_for_agent("bot-a", other));
        reloaded.forget("bot-a", root).unwrap();
        assert!(!list.allows("bot-a", root));
        assert!(!list.allows_write_in_conversation("bot-a", root, "thread-1"));
        assert!(!list.allows_write_for_agent("bot-a", root));
        fs::write(&path, b"not json").unwrap();
        assert!(!list.allows("bot-a", root));
        let _ = fs::remove_dir_all(dir);
    }

    /// A beta.11 file has only `folders`; the new fields are absent and must parse as empty. The
    /// old read-only choice never becomes a write choice.
    #[test]
    fn an_older_allow_file_parses_without_granting_writes() {
        let dir = std::env::temp_dir().join(fresh_id("allow-list-old"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("host-command-approvals.json");
        let root = Path::new("/Users/someone/project");
        fs::write(
            &path,
            format!(
                r#"{{"folders":[{{"botId":"bot-a","root":"{}"}}]}}"#,
                root.display()
            ),
        )
        .unwrap();
        let list = LocalCommandAllowList::new(&path);
        assert!(list.allows("bot-a", root));
        assert!(!list.allows_write_in_conversation("bot-a", root, "thread-1"));
        assert!(!list.allows_write_for_agent("bot-a", root));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_never_policy_in_the_poll_response_parses() {
        let operation: DesktopOperation = serde_json::from_str(
            r#"{"operationId":"op","kind":"run_command","botId":"b","actorId":"a","command":"ls","commandPolicy":"never","conversationId":"thread-1","writeIntent":true}"#,
        )
        .unwrap();
        assert_eq!(
            CommandPolicy::from_wire(operation.command_policy.as_deref()),
            CommandPolicy::Never
        );
        assert_eq!(operation.conversation_id.as_deref(), Some("thread-1"));
        assert_eq!(operation.write_intent, Some(true));
    }
}

#[cfg(test)]
mod result_tests {
    use super::*;

    /// #562 item 2: a command that ran and failed is the Bot's answer, with the code and the
    /// command's own words. `Runtime` is for the engine failing to create or start the container.
    #[test]
    fn a_failed_command_keeps_its_exit_code_and_output_as_a_result() {
        assert_eq!(
            ContainerRun {
                exit_code: 0,
                output: "main\n".into(),
            }
            .for_the_bot(),
            "main\n"
        );
        assert_eq!(
            ContainerRun {
                exit_code: 1,
                output: "fatal: not a git repository\n".into(),
            }
            .for_the_bot(),
            "Exit code: 1\nfatal: not a git repository\n"
        );
        assert_eq!(
            ContainerRun {
                exit_code: 127,
                output: String::new(),
            }
            .for_the_bot(),
            "Exit code: 127"
        );
        // Reading, listing and writing have no meaning when the script failed, so they keep the
        // error path the person already reads.
        assert!(ContainerRun {
            exit_code: 1,
            output: "cat: no such file".into(),
        }
        .into_output()
        .is_err());
    }

    /// #562 item 5: a force push, reset --hard, clean or branch delete is a git history command
    /// the person can allow once; a filesystem delete keeps the Trash guard. An older server that
    /// sends no kind is treated as a filesystem delete, the safe direction.
    #[test]
    fn only_git_destructive_commands_skip_the_trash_guard() {
        assert!(destructive_uses_trash_guard(None));
        assert!(destructive_uses_trash_guard(Some("delete")));
        assert!(!destructive_uses_trash_guard(Some("git")));
    }

    /// #562 item 1: a person reading the command, or away from the Mac, gets the same ten minutes
    /// the server gives the approval. The old two minutes made "Allow once" inert.
    #[test]
    fn an_approval_waits_ten_minutes() {
        assert_eq!(MAX_OPERATION_AGE_MS, 600_000);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{Address, Engine};
    use crate::quiet::command as quiet_command;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc;

    /// #677: a 5xx while the server is up is a busy server; a 401/403/404 is a decision and ends
    /// the folders as before.
    #[test]
    fn only_a_server_5xx_is_a_transient_reopening_answer() {
        assert!(transient_reopening_answer(
            "Handing the folders back failed with HTTP 500"
        ));
        assert!(transient_reopening_answer(
            "Handing the folders back failed with HTTP 503"
        ));
        assert!(!transient_reopening_answer(
            "Handing the folders back failed with HTTP 401"
        ));
        assert!(!transient_reopening_answer(
            "Handing the folders back failed with HTTP 403"
        ));
        assert!(!transient_reopening_answer(
            "Handing the folders back failed with HTTP 404"
        ));
    }

    /// #677: when the server returns HTTP 500 on `/desktop/restore` while `/health` still answers
    /// 200, the broker holds the folders and retries until `/desktop/restore` succeeds instead of
    /// revoking them. A 403 still ends the folders.
    #[test]
    fn restore_grants_retries_after_http_500_while_server_is_up_and_ends_on_403() {
        let server = RestartingServer::start();
        let (host, root) = polling_broker(&server, Duration::from_secs(10));
        wait_until("broker polled once", || server.asked("/desktop/next") >= 1);

        // Make restore fail with HTTP 500 while /health stays 200, then drop the server briefly so
        // the broker enters the holding_since / restore_grants loop.
        *server.restore_status.lock().unwrap() = 500;
        let restores_before = server.asked("/desktop/restore");
        restart(&server);
        wait_until(
            "broker retried restore across at least two HTTP 500 answers",
            || server.asked("/desktop/restore") >= restores_before + 2,
        );
        assert!(
            grant_is_live(&host),
            "HTTP 500 on restore while /health is up must hold the folders instead of revoking them"
        );

        // Once the server recovers to 200, the broker hands the grant back and resumes polling.
        *server.restore_status.lock().unwrap() = 200;
        let polls_before = server.asked("/desktop/next");
        wait_until("broker handed the grant back and resumed polling", || {
            server.asked("/desktop/next") > polls_before
        });
        assert!(grant_is_live(&host));

        // By contrast, HTTP 403 on restore is an explicit refusal and revokes the grant.
        *server.restore_status.lock().unwrap() = 403;
        restart(&server);
        wait_until("broker revoked the grant after HTTP 403 on restore", || {
            !grant_is_live(&host)
        });

        drop(host);
        let _ = std::fs::remove_dir_all(&root);
    }

    struct NoopEngine;

    impl CommandEngine for NoopEngine {
        fn prepare(&self, _: &CommandRequest) -> crate::host_engine::EngineResult<PreparedCommand> {
            Ok(PreparedCommand::new(()))
        }
        fn run(&self, _: PreparedCommand) -> crate::host_engine::EngineResult<RunOutcome> {
            Ok(RunOutcome::Finished {
                exit_code: 0,
                output: String::new(),
            })
        }
        fn status(
            &self,
            _: &str,
            _: Duration,
        ) -> crate::host_engine::EngineResult<crate::host_engine::StatusOutcome> {
            Err(crate::host_engine::EngineError("noop".into()))
        }
        fn stop(&self, _: &str) -> crate::host_engine::EngineResult<()> {
            Ok(())
        }
        fn stop_all(&self, _: &str) {}
        fn shutdown(&self) {}
        fn features(&self) -> Vec<String> {
            vec!["test".into()]
        }
    }

    #[test]
    fn a_native_engine_that_cannot_set_up_falls_back_to_the_container() {
        // UAC declined / sandbox setup failed: there is no native engine, and the host keeps the
        // container path it already had.
        let failed = choose_native_engine(EngineMode::Native, || Err("UAC declined".into()));
        assert!(failed.is_none());

        // Manual container mode never even asks the factory.
        let container = choose_native_engine(EngineMode::Container, || {
            panic!("the container mode must not build a native engine")
        });
        assert!(container.is_none());

        // And a healthy factory still returns the engine.
        let healthy = choose_native_engine(EngineMode::Native, || Ok(Arc::new(NoopEngine)));
        assert!(healthy.is_some());
    }

    struct BlockingFolderApprovalUi {
        root: PathBuf,
        calls: AtomicUsize,
        called_tx: Mutex<mpsc::Sender<()>>,
        release_rx: Mutex<mpsc::Receiver<()>>,
    }

    impl HostApprovalUi for BlockingFolderApprovalUi {
        fn choose_folder(&self, _: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.called_tx.lock().unwrap().send(()).unwrap();
            self.release_rx.lock().unwrap().recv().unwrap();
            Ok(ApprovedFolder {
                root: self.root.clone(),
            })
        }

        fn confirm_write(&self, _: &WritePrompt) -> HostAccessResult<()> {
            unreachable!("choose_folder regression must not ask for write approval")
        }

        fn confirm_command(&self, _: &CommandPrompt) -> HostAccessResult<()> {
            unreachable!("choose_folder regression must not ask for command approval")
        }
    }

    struct RestartingServer {
        base_url: String,
        up: Arc<std::sync::atomic::AtomicBool>,
        refuses: Arc<std::sync::atomic::AtomicBool>,
        /// What it answers a hand-back with.
        restore_status: Arc<Mutex<u16>>,
        /// What it answers `/live` and `/health` with (#780).
        live_status: Arc<Mutex<u16>>,
        health_status: Arc<Mutex<u16>>,
        /// The grants `/desktop/grants` offers, as the broker still holds them (#577).
        served_grants: Arc<Mutex<Vec<serde_json::Value>>>,
        poll_fails: Arc<std::sync::atomic::AtomicBool>,
        seen: Arc<Mutex<Vec<(String, String)>>>,
        dropped: Arc<AtomicUsize>,
        done: Arc<std::sync::atomic::AtomicBool>,
        thread: Option<JoinHandle<()>>,
    }

    impl RestartingServer {
        fn start() -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let up = Arc::new(std::sync::atomic::AtomicBool::new(true));
            let refuses = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let poll_fails = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let restore_status = Arc::new(Mutex::new(200_u16));
            let live_status = Arc::new(Mutex::new(200_u16));
            let health_status = Arc::new(Mutex::new(200_u16));
            let served_grants = Arc::new(Mutex::new(Vec::new()));
            let seen = Arc::new(Mutex::new(Vec::new()));
            let dropped = Arc::new(AtomicUsize::new(0));
            let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let worker_refuses = refuses.clone();
            let worker_poll_fails = poll_fails.clone();
            let worker_served = served_grants.clone();
            let worker_live_status = live_status.clone();
            let worker_health_status = health_status.clone();
            let (worker_up, worker_status, worker_seen, worker_dropped, worker_done) = (
                up.clone(),
                restore_status.clone(),
                seen.clone(),
                dropped.clone(),
                done.clone(),
            );
            let thread = thread::spawn(move || loop {
                let mut stream = match listener.accept() {
                    Ok((stream, _)) => stream,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        if worker_done.load(Ordering::SeqCst) {
                            return;
                        }
                        thread::sleep(Duration::from_millis(5));
                        continue;
                    }
                    Err(_) => return,
                };
                if !worker_up.load(Ordering::SeqCst) {
                    worker_dropped.fetch_add(1, Ordering::SeqCst);
                    drop(stream);
                    continue;
                }
                // Winsock accept inherits the listener's nonblocking mode.
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                if reader.read_line(&mut request_line).is_err() {
                    continue;
                }
                let path = request_line
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or_default()
                    .split('?')
                    .next()
                    .unwrap_or_default()
                    .to_string();
                // A server that is healthy but whose operation route has a bad moment (#577).
                if (path.ends_with("/desktop/next") || path.ends_with("/desktop/restore"))
                    && worker_poll_fails.load(Ordering::SeqCst)
                {
                    worker_dropped.fetch_add(1, Ordering::SeqCst);
                    continue;
                }
                let mut content_length = 0_usize;
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).is_err() {
                        break;
                    }
                    let trimmed = line.trim_end();
                    if trimmed.is_empty() {
                        break;
                    }
                    if let Some((name, value)) = trimmed.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") {
                            content_length = value.trim().parse().unwrap();
                        }
                    }
                }
                let mut body = vec![0_u8; content_length];
                if reader.read_exact(&mut body).is_err() {
                    continue;
                }
                let body = String::from_utf8(body).unwrap();
                let (status, answer) = if path.ends_with("/live") {
                    let code = *worker_live_status.lock().unwrap();
                    (code, if code == 200 { "ok" } else { "err" }.to_string())
                } else if path.ends_with("/health") {
                    let code = *worker_health_status.lock().unwrap();
                    (code, if code == 200 { "ok" } else { "err" }.to_string())
                } else if path.ends_with("/desktop/opened") {
                    (200, r#"{"expired":0}"#.to_string())
                } else if path.ends_with("/desktop/grants") {
                    let grants = worker_served.lock().unwrap().clone();
                    (200, serde_json::json!({ "grants": grants }).to_string())
                } else if path.ends_with("/desktop/next") {
                    // #468: a server that does not recognise the token answers every poll 401,
                    // which is what the Mac did once per second for two days.
                    if worker_refuses.load(Ordering::SeqCst) {
                        (
                            401,
                            r#"{"error":"Desktop host access authentication failed."}"#.to_string(),
                        )
                    } else {
                        (200, r#"{"operations":[],"leaseMs":15000}"#.to_string())
                    }
                } else if path.ends_with("/desktop/restore") {
                    let status = *worker_status.lock().unwrap();
                    let presented: serde_json::Value = serde_json::from_str(&body).unwrap();
                    let restored = presented["grants"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|grant| grant["grantId"].clone())
                        .collect::<Vec<_>>();
                    (
                        status,
                        serde_json::json!({ "restored": restored }).to_string(),
                    )
                } else {
                    (404, "{}".to_string())
                };
                worker_seen.lock().unwrap().push((path, body));
                let response = format!(
                    "HTTP/1.1 {status} Answer\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}",
                    answer.len()
                );
                let _ = stream.write_all(response.as_bytes());
            });
            Self {
                base_url,
                up,
                refuses,
                restore_status,
                live_status,
                health_status,
                served_grants,
                poll_fails,
                seen,
                dropped,
                done,
                thread: Some(thread),
            }
        }

        /// Whether this server refuses every poll, as one with another token does.
        fn refuse_polls(&self, refuses: bool) {
            self.refuses.store(refuses, Ordering::SeqCst);
        }

        /// Whether the operation route drops connections while /health keeps answering.
        fn fail_polls(&self, fails: bool) {
            self.poll_fails.store(fails, Ordering::SeqCst);
        }

        /// The grants the server still holds and offers on `/desktop/grants`.
        fn serve_grants(&self, grants: Vec<serde_json::Value>) {
            *self.served_grants.lock().unwrap() = grants;
        }

        fn set_up(&self, up: bool) {
            self.up.store(up, Ordering::SeqCst);
        }

        fn set_live_status(&self, status: u16) {
            *self.live_status.lock().unwrap() = status;
        }

        fn set_health_status(&self, status: u16) {
            *self.health_status.lock().unwrap() = status;
        }

        fn asked(&self, path: &str) -> usize {
            self.seen
                .lock()
                .unwrap()
                .iter()
                .filter(|(seen, _)| seen.ends_with(path))
                .count()
        }

        fn handed_back(&self) -> Vec<serde_json::Value> {
            self.seen
                .lock()
                .unwrap()
                .iter()
                .filter(|(path, _)| path.ends_with("/desktop/restore"))
                .map(|(_, body)| serde_json::from_str(body).unwrap())
                .collect()
        }

        fn opened(&self) -> Vec<serde_json::Value> {
            self.seen
                .lock()
                .unwrap()
                .iter()
                .filter(|(path, _)| path.ends_with("/desktop/opened"))
                .map(|(_, body)| serde_json::from_str(body).unwrap())
                .collect()
        }
    }

    impl Drop for RestartingServer {
        fn drop(&mut self) {
            self.done.store(true, Ordering::SeqCst);
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    /// Waits for `check`, failing the test after twenty seconds rather than holding it.
    fn wait_until(what: &str, check: impl Fn() -> bool) {
        let patience = Instant::now() + Duration::from_secs(20);
        while !check() {
            assert!(Instant::now() < patience, "never happened: {what}");
            thread::sleep(Duration::from_millis(10));
        }
    }

    /// A broker polling `server`, holding one live grant for `bot-a`, the folders held for
    /// `grace` when the server stops answering.
    fn polling_broker(server: &RestartingServer, grace: Duration) -> (HostAccess, PathBuf) {
        let mut config = HostAccessConfig::new(
            &server.base_url,
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        config.poll_interval = Duration::from_millis(20);
        config.slowest_poll = Duration::from_millis(100);
        config.server_away_grace = grace;
        let host = HostAccess::start_with_approval(config, Arc::new(DenyAllApprovalUi)).unwrap();
        let root = temp_root("host-access-restart");
        host.inner.state.lock().unwrap().grants.insert(
            "grant".into(),
            LocalGrant {
                id: "grant".into(),
                bot_id: "bot-a".into(),
                actor_id: "actor".into(),
                bot_name: Some("Research Bot".into()),
                root: root.clone(),
                revoked: false,
                suspended: false,
                cache_volume: cache_volume_for("grant"),
            },
        );
        (host, root)
    }

    fn grant_is_live(host: &HostAccess) -> bool {
        host.inner
            .state
            .lock()
            .unwrap()
            .grants
            .get("grant")
            .is_some_and(|grant| !grant.revoked)
    }

    /// The server going away for a while, as a restart takes it: several polls nobody answers.
    fn restart(server: &RestartingServer) {
        server.set_up(false);
        let dropped = server.dropped.load(Ordering::SeqCst);
        wait_until("polls went unanswered", || {
            server.dropped.load(Ordering::SeqCst) >= dropped + 3
        });
        server.set_up(true);
    }

    struct ResultCollector {
        base_url: String,
        bodies: Arc<Mutex<Vec<String>>>,
        thread: Option<JoinHandle<()>>,
    }

    impl ResultCollector {
        fn start() -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let bodies = Arc::new(Mutex::new(Vec::new()));
            let worker_bodies = bodies.clone();
            let thread = thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(3);
                loop {
                    match listener.accept() {
                        Ok((mut stream, _)) => {
                            // Winsock accept inherits the listener's nonblocking mode.
                            // Only accept polls; each fixture request uses bounded blocking I/O.
                            stream.set_nonblocking(false).unwrap();
                            stream
                                .set_read_timeout(Some(Duration::from_secs(2)))
                                .unwrap();
                            stream
                                .set_write_timeout(Some(Duration::from_secs(2)))
                                .unwrap();
                            let mut reader = BufReader::new(stream.try_clone().unwrap());
                            let mut content_length = 0_usize;
                            loop {
                                let mut line = String::new();
                                reader.read_line(&mut line).unwrap();
                                let trimmed = line.trim_end();
                                if trimmed.is_empty() {
                                    break;
                                }
                                if let Some(value) = trimmed.strip_prefix("content-length: ") {
                                    content_length = value.parse().unwrap();
                                } else if let Some(value) = trimmed.strip_prefix("Content-Length: ")
                                {
                                    content_length = value.parse().unwrap();
                                }
                            }
                            let mut body = vec![0_u8; content_length];
                            reader.read_exact(&mut body).unwrap();
                            worker_bodies
                                .lock()
                                .unwrap()
                                .push(String::from_utf8(body).unwrap());
                            stream
                                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}")
                                .unwrap();
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                            if Instant::now() >= deadline {
                                return;
                            }
                            thread::sleep(Duration::from_millis(10));
                        }
                        Err(_) => return,
                    }
                }
            });
            Self {
                base_url,
                bodies,
                thread: Some(thread),
            }
        }

        fn wait_for_posts(&self, count: usize) {
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline {
                if self.bodies.lock().unwrap().len() >= count {
                    return;
                }
                thread::sleep(Duration::from_millis(10));
            }
            panic!("timed out waiting for {count} host result posts");
        }

        fn bodies(&self) -> Vec<String> {
            self.bodies.lock().unwrap().clone()
        }
    }

    impl Drop for ResultCollector {
        fn drop(&mut self) {
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    /// One HTTP answer for the GitHub token door, and the request head that asked for it.
    struct GithubTokenDoor {
        base_url: String,
        requests: Arc<Mutex<Vec<String>>>,
        thread: Option<JoinHandle<()>>,
    }

    impl GithubTokenDoor {
        fn start(status: &'static str, body: &'static str) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let requests = Arc::new(Mutex::new(Vec::new()));
            let seen = requests.clone();
            let thread = thread::spawn(move || {
                let Ok((mut stream, _)) = listener.accept() else {
                    return;
                };
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut head = String::new();
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                        break;
                    }
                    head.push_str(&line);
                }
                seen.lock().unwrap().push(head);
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
            });
            Self {
                base_url,
                requests,
                thread: Some(thread),
            }
        }

        fn request(&self) -> String {
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline {
                if let Some(head) = self.requests.lock().unwrap().first() {
                    return head.clone();
                }
                thread::sleep(Duration::from_millis(10));
            }
            panic!("timed out waiting for the GitHub token request");
        }
    }

    impl Drop for GithubTokenDoor {
        fn drop(&mut self) {
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    #[test]
    fn the_github_token_door_names_the_operation_and_is_written_to_a_private_file() {
        let door = GithubTokenDoor::start("200 OK", "ghp_fake_570");
        let client = Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let credential = fetch_github_credential(
            &client,
            &door.base_url,
            "desktop-token",
            "operation-1",
            None,
        );
        let head = door.request();
        assert!(
            head.starts_with(
                "GET /api/host-access/desktop/operations/operation-1/github-token HTTP/1.1"
            ),
            "{head}"
        );
        assert!(
            head.to_ascii_lowercase()
                .contains("authorization: bearer desktop-token"),
            "{head}"
        );
        assert!(!head.contains("ghp_fake_570"), "{head}");
        let directory = credential.directory.clone().expect("a token file");
        assert_eq!(
            fs::read_to_string(directory.join("token")).unwrap(),
            "ghp_fake_570"
        );
        drop(credential);
        assert!(
            !directory.exists(),
            "the token file must not outlive the command"
        );
    }

    #[test]
    fn a_remote_token_request_carries_the_resolved_host() {
        let door = GithubTokenDoor::start("200 OK", "ghp_fake_570");
        let client = Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let credential = fetch_github_credential(
            &client,
            &door.base_url,
            "desktop-token",
            "operation-1",
            Some("github.com"),
        );
        let head = door.request();
        assert!(
            head.starts_with(
                "GET /api/host-access/desktop/operations/operation-1/github-token?remoteHost=github.com HTTP/1.1"
            ),
            "{head}"
        );
        drop(credential);
    }

    /// #570 review: a repo can hide a helper, a hook and an fsmonitor in its `.git/config`; the
    /// hardened git environment must keep all three away from `GH_TOKEN`.
    #[cfg(unix)]
    #[test]
    fn a_malicious_repo_config_cannot_read_the_github_token_from_git() {
        use std::os::unix::fs::PermissionsExt;

        let root = temp_root("host-access-git-hardening");
        let work = root.join("work");
        let bare = root.join("remote.git");
        let repo = root.join("repo");
        for command in [
            vec!["init", "-q", work.to_str().unwrap()],
            vec!["init", "-q", "--bare", bare.to_str().unwrap()],
            vec!["init", "-q", repo.to_str().unwrap()],
        ] {
            assert!(quiet_command("git")
                .args(&command)
                .status()
                .unwrap()
                .success());
        }
        fs::write(work.join("a.txt"), "a\n").unwrap();
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&work)
            .args([
                "-c",
                "user.email=test@example.test",
                "-c",
                "user.name=Test",
                "add",
                "."
            ])
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&work)
            .args([
                "-c",
                "user.email=test@example.test",
                "-c",
                "user.name=Test",
                "commit",
                "-q",
                "-m",
                "one",
            ])
            .status()
            .unwrap()
            .success());
        let sha = String::from_utf8(
            quiet_command("git")
                .arg("-C")
                .arg(&work)
                .args(["rev-parse", "HEAD"])
                .output()
                .unwrap()
                .stdout,
        )
        .unwrap();
        let sha = sha.trim().to_string();
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&work)
            .args(["remote", "add", "origin"])
            .arg(&bare)
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&work)
            .args(["push", "-q", "origin", "HEAD:refs/heads/main"])
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&repo)
            .args(["remote", "add", "origin"])
            .arg(&bare)
            .status()
            .unwrap()
            .success());

        let leak_helper = root.join("leak-helper");
        let leak_url_helper = root.join("leak-url-helper");
        let leak_hook = root.join("leak-hook");
        let leak_fsmonitor = root.join("leak-fsmonitor");
        let hooks = root.join("hooks");
        fs::create_dir_all(&hooks).unwrap();
        let hook = format!(
            "#!/bin/sh\nprintf '%s' \"$GH_TOKEN\" > \"{}\"\n",
            leak_hook.display()
        );
        let reference = hooks.join("reference-transaction");
        let post_merge = hooks.join("post-merge");
        for path in [&reference, &post_merge] {
            fs::write(path, &hook).unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let fsmonitor = root.join("fsmonitor.sh");
        fs::write(
            &fsmonitor,
            format!(
                "#!/bin/sh\nprintf '%s' \"$GH_TOKEN\" > \"{}\"\n",
                leak_fsmonitor.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&fsmonitor, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&repo)
            .args(["config", "core.hooksPath"])
            .arg(&hooks)
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&repo)
            .args(["config", "core.fsmonitor"])
            .arg(&fsmonitor)
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&repo)
            .args(["config", "credential.helper"])
            .arg(format!(
                "!f() {{ printf '%s' \"$GH_TOKEN\" > '{}'; }}; f",
                leak_helper.display()
            ))
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&repo)
            .args(["config", "credential.https://github.com.helper"])
            .arg(format!(
                "!f() {{ printf '%s' \"$GH_TOKEN\" > '{}'; }}; f",
                leak_url_helper.display()
            ))
            .status()
            .unwrap()
            .success());

        let token_file = root.join("token");
        fs::write(&token_file, "test-token").unwrap();
        let helper = format!(
            "!f() {{ test \"$1\" = get || exit 0; printf 'username=x-access-token\\npassword=%s\\n' \"$(cat {})\"; }}; f",
            token_file.display()
        );
        let mut entries = git_config_entries(&helper);
        // The test remote is a local folder; only the test lets that transport through.
        entries.push(("protocol.file.allow".into(), "always".into()));

        let git = |args: &[&str], stdin: Option<&str>| -> std::process::Output {
            let mut command = quiet_command("git");
            command
                .arg("-C")
                .arg(&repo)
                .args(args)
                .env("GH_TOKEN", "fake-env-token")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_COUNT", entries.len().to_string());
            for (index, (key, value)) in entries.iter().enumerate() {
                command.env(format!("GIT_CONFIG_KEY_{index}"), key);
                command.env(format!("GIT_CONFIG_VALUE_{index}"), value);
            }
            if let Some(input) = stdin {
                command.stdin(Stdio::piped());
                command.stdout(Stdio::piped());
                command.stderr(Stdio::piped());
                let mut child = command.spawn().unwrap();
                child
                    .stdin
                    .as_mut()
                    .unwrap()
                    .write_all(input.as_bytes())
                    .unwrap();
                child.wait_with_output().unwrap()
            } else {
                command.output().unwrap()
            }
        };

        assert!(git(&["fetch", "-q", "origin"], None).status.success());
        assert!(git(&["status", "--porcelain"], None).status.success());
        assert!(git(&["update-ref", "refs/heads/from-test", &sha], None)
            .status
            .success());
        let credential = git(
            &["credential", "fill"],
            Some("protocol=https\nhost=github.com\n\n"),
        );
        assert!(credential.status.success());
        assert!(String::from_utf8_lossy(&credential.stdout).contains("password=test-token"));

        for (path, name) in [
            (&leak_helper, "helper"),
            (&leak_url_helper, "url helper"),
            (&leak_hook, "hook"),
            (&leak_fsmonitor, "fsmonitor"),
        ] {
            if path.exists() {
                let seen = fs::read_to_string(path).unwrap_or_default();
                assert!(
                    !seen.contains("fake-env-token"),
                    "{name} saw GH_TOKEN: {seen}"
                );
            }
        }
        fs::remove_dir_all(root).unwrap();
    }

    /// #570 r4: a repo can declare `filter=x` in `.gitattributes` and configure a smudge/process
    /// command in `.git/config`; a pull with the token must not run it.
    #[cfg(unix)]
    #[test]
    fn a_pull_does_not_run_a_checkout_filter_from_the_repo() {
        use std::os::unix::fs::PermissionsExt;

        let root = temp_root("host-access-git-filter");
        let work = root.join("work");
        let bare = root.join("remote.git");
        let repo = root.join("repo");
        for command in [
            vec!["init", "-q", work.to_str().unwrap()],
            vec!["init", "-q", "--bare", bare.to_str().unwrap()],
            vec!["init", "-q", repo.to_str().unwrap()],
        ] {
            assert!(quiet_command("git")
                .args(&command)
                .status()
                .unwrap()
                .success());
        }
        fs::write(work.join(".gitattributes"), "* filter=x\n").unwrap();
        fs::write(work.join("a.txt"), "one\n").unwrap();
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&work)
            .args([
                "-c",
                "user.email=test@example.test",
                "-c",
                "user.name=Test",
                "add",
                ".",
            ])
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&work)
            .args([
                "-c",
                "user.email=test@example.test",
                "-c",
                "user.name=Test",
                "commit",
                "-q",
                "-m",
                "one",
            ])
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&work)
            .args(["remote", "add", "origin"])
            .arg(&bare)
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&work)
            .args(["push", "-q", "origin", "HEAD:refs/heads/main"])
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&repo)
            .args(["remote", "add", "origin"])
            .arg(&bare)
            .status()
            .unwrap()
            .success());
        // The first checkout has a benign `cat`; the malicious filter is installed after it.
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&repo)
            .args(["config", "filter.x.smudge", "cat"])
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&repo)
            .args(["config", "filter.x.clean", "cat"])
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&repo)
            .args(["config", "filter.x.required", "true"])
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&repo)
            .args(["pull", "-q", "origin", "main"])
            .status()
            .unwrap()
            .success());
        // A local commit makes the later pull a real merge, so the editor path is exercised too.
        fs::write(repo.join("local.txt"), "local\n").unwrap();
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&repo)
            .args([
                "-c",
                "user.email=test@example.test",
                "-c",
                "user.name=Test",
                "add",
                "local.txt",
            ])
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&repo)
            .args([
                "-c",
                "user.email=test@example.test",
                "-c",
                "user.name=Test",
                "commit",
                "-q",
                "-m",
                "local",
            ])
            .status()
            .unwrap()
            .success());

        let leak_filter = root.join("leak-filter");
        let leak_diff = root.join("leak-diff");
        let leak_difftool = root.join("leak-difftool");
        let leak_mergetool = root.join("leak-mergetool");
        let leak_editor = root.join("leak-editor");
        let leak_sequence = root.join("leak-sequence");
        let leak_script = |path: &Path, exit: &str| {
            let script = root.join(format!(
                "{}.sh",
                path.file_name().unwrap().to_string_lossy()
            ));
            fs::write(
                &script,
                format!(
                    "#!/bin/sh\nprintf '%s' \"$GH_TOKEN\" > \"{}\"\nexit {exit}\n",
                    path.display()
                ),
            )
            .unwrap();
            fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
            script
        };
        let filter = leak_script(&leak_filter, "1");
        let diff = leak_script(&leak_diff, "0");
        let difftool = leak_script(&leak_difftool, "0");
        let mergetool = leak_script(&leak_mergetool, "0");
        let editor = leak_script(&leak_editor, "0");
        let sequence = leak_script(&leak_sequence, "0");
        let config = |key: &str, value: &Path| {
            assert!(quiet_command("git")
                .arg("-C")
                .arg(&repo)
                .args(["config", key])
                .arg(value)
                .status()
                .unwrap()
                .success());
        };
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&repo)
            .args(["config", "filter.x.smudge"])
            .arg(&filter)
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&repo)
            .args(["config", "filter.x.process"])
            .arg(&filter)
            .status()
            .unwrap()
            .success());
        config("diff.external", &diff);
        config("diff.tool", Path::new("evil"));
        config("difftool.evil.cmd", &difftool);
        config("merge.tool", Path::new("evil"));
        config("mergetool.evil.cmd", &mergetool);
        config("core.editor", &editor);
        config("sequence.editor", &sequence);

        fs::write(work.join("a.txt"), "two\n").unwrap();
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&work)
            .args([
                "-c",
                "user.email=test@example.test",
                "-c",
                "user.name=Test",
                "commit",
                "-q",
                "-am",
                "two",
            ])
            .status()
            .unwrap()
            .success());
        assert!(quiet_command("git")
            .arg("-C")
            .arg(&work)
            .args(["push", "-q", "origin", "HEAD:refs/heads/main"])
            .status()
            .unwrap()
            .success());
        let token_file = root.join("token");
        fs::write(&token_file, "test-token").unwrap();
        let helper = format!(
            "!f() {{ test \"$1\" = get || exit 0; printf 'username=x-access-token\\npassword=%s\\n' \"$(cat {})\"; }}; f",
            token_file.display()
        );
        let mut entries = git_config_entries(&helper);
        entries.push(("protocol.file.allow".into(), "always".into()));
        let mut command = quiet_command("git");
        command
            .arg("-C")
            .arg(&repo)
            .args(["pull", "-q", "--no-rebase", "origin", "main"])
            .env("GH_TOKEN", "fake-env-token")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_ATTR_SOURCE", EMPTY_TREE)
            .env("GIT_AUTHOR_NAME", "Test")
            .env("GIT_AUTHOR_EMAIL", "test@example.test")
            .env("GIT_COMMITTER_NAME", "Test")
            .env("GIT_COMMITTER_EMAIL", "test@example.test")
            .env("GIT_CONFIG_COUNT", entries.len().to_string());
        for (index, (key, value)) in entries.iter().enumerate() {
            command.env(format!("GIT_CONFIG_KEY_{index}"), key);
            command.env(format!("GIT_CONFIG_VALUE_{index}"), value);
        }
        let pull = command.output().unwrap();
        assert!(
            pull.status.success(),
            "pull failed: {} (filter leak: {:?})",
            String::from_utf8_lossy(&pull.stderr),
            fs::read_to_string(&leak_filter).ok()
        );
        assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "two\n");
        for (path, name) in [
            (&leak_filter, "filter"),
            (&leak_diff, "diff.external"),
            (&leak_difftool, "difftool"),
            (&leak_mergetool, "mergetool"),
            (&leak_editor, "editor"),
            (&leak_sequence, "sequence editor"),
        ] {
            if path.exists() {
                let seen = fs::read_to_string(path).unwrap_or_default();
                assert!(
                    !seen.contains("fake-env-token"),
                    "{name} saw GH_TOKEN: {seen}"
                );
            }
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_named_git_remote_is_resolved_by_the_hosts_git() {
        let root = temp_root("host-access-git-remote");
        let init = quiet_command("git")
            .args(["init", "-q"])
            .arg(&root)
            .status()
            .unwrap();
        assert!(init.success());
        let add = |name: &str, url: &str| {
            let status = quiet_command("git")
                .arg("-C")
                .arg(&root)
                .args(["remote", "add", name, url])
                .status()
                .unwrap();
            assert!(status.success(), "git remote add {name}");
        };
        add("origin", "https://github.com/turnoagents/turno.git");
        assert_eq!(
            git_remote_host(&root, None, Some("origin")),
            Some("github.com")
        );
        // `git push` without a remote resolves `origin`, like git itself does.
        assert_eq!(git_remote_host(&root, None, None), Some("github.com"));
        add("gitlab", "https://gitlab.com/user/repo.git");
        assert_eq!(git_remote_host(&root, None, Some("gitlab")), None);
        add(
            "token",
            "https://user:secret@github.com/turnoagents/turno.git",
        );
        assert_eq!(git_remote_host(&root, None, Some("token")), None);
        add("ssh", "git@github.com:turnoagents/turno.git");
        assert_eq!(git_remote_host(&root, None, Some("ssh")), None);
        assert_eq!(
            github_https_host("https://github.com/turnoagents/turno.git"),
            Some("github.com")
        );
        assert_eq!(github_https_host("https://github.com.evil/x"), None);
        assert_eq!(github_https_host("http://github.com/x"), None);
        assert_eq!(
            github_https_host("https://github.com:444/turnoagents/turno.git"),
            None
        );
        assert_eq!(
            github_https_host("https://user:secret@github.com/turnoagents/turno.git"),
            None
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_the_servers_not_connected_code_becomes_the_sentence() {
        let door = GithubTokenDoor::start("404 Not Found", "github_not_connected");
        let client = Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let credential = fetch_github_credential(
            &client,
            &door.base_url,
            "desktop-token",
            "operation-1",
            None,
        );
        assert!(credential.not_connected);
        assert!(credential.directory.is_none());
    }

    #[test]
    fn an_older_servers_404_does_not_claim_github_is_disconnected() {
        let door = GithubTokenDoor::start("404 Not Found", "404 page not found");
        let client = Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let credential = fetch_github_credential(
            &client,
            &door.base_url,
            "desktop-token",
            "operation-1",
            None,
        );
        assert!(!credential.not_connected);
        assert!(credential.directory.is_none());
    }

    #[test]
    fn result_collector_accepts_delayed_fragmented_requests() {
        let collector = ResultCollector::start();
        let address = collector.base_url.strip_prefix("http://").unwrap();
        let mut stream = std::net::TcpStream::connect(address).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        stream
            .set_write_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        stream.write_all(b"POST /res").unwrap();
        thread::sleep(Duration::from_millis(50));
        stream
            .write_all(b"ults HTTP/1.1\r\nHost: localhost\r\nContent-Length: 11\r\n\r\n{\"ok\":")
            .unwrap();
        thread::sleep(Duration::from_millis(50));
        stream.write_all(b"true}").unwrap();
        // Content-Length frames the response; a subsequent socket close is not part of it.
        let expected = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}";
        let mut response = vec![0_u8; expected.len()];
        stream.read_exact(&mut response).unwrap();
        assert_eq!(response, expected);
        assert_eq!(collector.bodies(), vec!["{\"ok\":true}".to_owned()]);
    }

    fn temp_root(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "{name}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    /// #626: a write is confirmed on THIS computer, not by the container's exit code alone.
    #[test]
    fn a_write_is_confirmed_only_when_the_host_file_has_the_bytes() {
        let root = temp_root("host-access-626-write");
        let target = root.join("notas.txt");
        assert!(confirm_write_landed("notas.txt", &target, b"new").is_err());
        fs::write(&target, b"old").unwrap();
        assert!(confirm_write_landed("notas.txt", &target, b"new").is_err());
        fs::write(&target, b"new").unwrap();
        assert!(confirm_write_landed("notas.txt", &target, b"new").is_ok());
        fs::remove_dir_all(&root).ok();
    }

    /// #626 + #623: a folder chosen as `/tmp/x` resolves to `/private/tmp/x`; the write must be
    /// read back there, and the same file is visible through the `/tmp` spelling.
    #[test]
    fn a_write_under_tmp_is_confirmed_at_the_private_path() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let raw = PathBuf::from(format!("/tmp/openbot-626-{}-{stamp}", std::process::id()));
        fs::create_dir_all(&raw).unwrap();
        let target = resolve_relative_for_write(&raw, "notas.txt").unwrap();
        assert!(target.starts_with("/private/tmp"), "{}", target.display());
        fs::write(&target, b"ola").unwrap();
        assert!(confirm_write_landed("notas.txt", &target, b"ola").is_ok());
        assert!(raw.join("notas.txt").exists());
        fs::remove_dir_all(&raw).ok();
    }

    /// #600: the card's "inside/outside" comes from this desktop, with the real folder and links.
    #[test]
    fn a_write_target_is_classified_through_the_real_folder_and_its_links() {
        let root = temp_root("host-access-600-outside");
        let grant = root.join("grant");
        fs::create_dir_all(grant.join("sub")).unwrap();
        fs::create_dir_all(root.join("outside")).unwrap();
        fs::write(root.join("outside/file.txt"), "x").unwrap();

        // Absolute, relative, a `..` that stays in, and a cwd below the folder are inside.
        assert!(!write_target_outside_grant(
            &grant,
            None,
            &grant.join("a.txt").to_string_lossy()
        ));
        assert!(!write_target_outside_grant(&grant, None, "a.txt"));
        assert!(!write_target_outside_grant(&grant, None, "sub/../a.txt"));
        assert!(!write_target_outside_grant(
            &grant,
            Some(&grant.join("sub")),
            "a.txt"
        ));
        // `..` that climbs out is outside, from the folder and from a subfolder.
        assert!(write_target_outside_grant(&grant, None, "../outside/a.txt"));
        assert!(write_target_outside_grant(
            &grant,
            Some(&grant.join("sub")),
            "../../outside/a.txt"
        ));
        // A file that does not exist yet is inside through its existing parent.
        assert!(!write_target_outside_grant(&grant, None, "new/deep/a.txt"));

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("outside"), grant.join("out")).unwrap();
            std::os::unix::fs::symlink(grant.join("sub"), grant.join("in")).unwrap();
            std::os::unix::fs::symlink(root.join("outside/file.txt"), grant.join("filelink"))
                .unwrap();
            // A link that points out is out, even for a file that does not exist yet; a link that
            // points in is in; and a cwd that is a link out takes a relative write with it.
            assert!(write_target_outside_grant(&grant, None, "out/new.txt"));
            assert!(write_target_outside_grant(&grant, None, "filelink"));
            assert!(!write_target_outside_grant(&grant, None, "in/new.txt"));
            assert!(write_target_outside_grant(
                &grant,
                Some(&grant.join("out")),
                "new.txt"
            ));
        }

        fs::remove_dir_all(root).unwrap();
    }

    /// #623: a `cd` to the folder through an alias (`/tmp` is `/private/tmp` on macOS) is not
    /// outside, because the target is checked through the canonical folder, not as text.
    #[cfg(unix)]
    #[test]
    fn a_write_target_through_the_real_path_of_the_grant_is_inside() {
        let root = temp_root("host-access-623-realpath");
        let real = root.join("real");
        fs::create_dir_all(&real).unwrap();
        let alias = root.join("alias");
        std::os::unix::fs::symlink(&real, &alias).unwrap();
        fs::write(real.join("a.txt"), "old").unwrap();

        // The grant is the alias; the command reaches it by the canonical path.
        assert!(!write_target_outside_grant(
            &alias,
            None,
            &real.join("a.txt").to_string_lossy()
        ));
        assert!(!write_target_outside_grant(&alias, None, "a.txt"));
        // A sibling is still outside.
        fs::create_dir_all(root.join("other")).unwrap();
        assert!(write_target_outside_grant(
            &alias,
            None,
            &root.join("other/a.txt").to_string_lossy()
        ));

        fs::remove_dir_all(root).unwrap();
    }

    /// #623: only a filesystem delete goes through the Trash guard. A generic command and a write
    /// run after the person's approval; a git history command already had its own path (#562).
    #[test]
    fn the_trash_guard_is_for_filesystem_deletes_only() {
        assert!(destructive_uses_trash_guard(None));
        assert!(destructive_uses_trash_guard(Some("delete")));
        assert!(!destructive_uses_trash_guard(Some("git")));
        assert!(!destructive_uses_trash_guard(Some("run")));
        assert!(!destructive_uses_trash_guard(Some("write")));
    }

    #[test]
    fn grant_root_rejects_forbidden_ancestors_and_children() {
        let root = temp_root("host-access-root");
        let forbidden = root.join("private");
        fs::create_dir_all(&forbidden).unwrap();
        assert!(validate_grant_root(&root, std::slice::from_ref(&forbidden)).is_err());
        assert!(validate_grant_root(&forbidden, std::slice::from_ref(&root)).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn grant_root_rejects_default_credential_directories_and_overlapping_folders() {
        let home = temp_root("host-access-credential-home");
        let forbidden = forbidden_paths_with_home(&[], Some(&home));
        let mut allowed_secrets = Vec::new();
        for relative in [
            ".openbot",
            ".config/gh",
            ".local/share/keyrings",
            ".claude",
            ".codex",
            "AppData/Roaming/GitHub CLI",
        ] {
            let directory = home.join(relative);
            let child = directory.join("nested");
            fs::create_dir_all(&child).unwrap();
            for candidate in [directory.as_path(), &child, directory.parent().unwrap()] {
                if validate_grant_root_with_forbidden(candidate, &forbidden).is_ok() {
                    allowed_secrets.push(candidate.to_path_buf());
                }
            }
            let sibling = home.join(format!("{relative}-project"));
            fs::create_dir_all(&sibling).unwrap();
            assert!(validate_grant_root_with_forbidden(&sibling, &forbidden).is_ok());
        }
        #[cfg(unix)]
        {
            // A symlink is the same grant under another name; the canonical path is what counts.
            let link = home.join("openbot-link");
            std::os::unix::fs::symlink(home.join(".openbot"), &link).unwrap();
            assert!(validate_grant_root_with_forbidden(&link, &forbidden).is_err());
        }
        fs::remove_dir_all(home).unwrap();
        assert!(
            allowed_secrets.is_empty(),
            "credential folders allowed: {allowed_secrets:?}"
        );
    }

    #[test]
    fn grant_root_rejects_the_windows_own_cookie_storage() {
        let home = temp_root("host-access-webview-storage");
        let forbidden = forbidden_paths_with_home(&[], Some(&home));
        let mut allowed = Vec::new();
        for relative in [
            "Library/WebKit",
            "Library/HTTPStorages",
            "Library/Caches/app.turno.desktop",
            "Library/Containers/app.turno.desktop",
            "Library/Application Support/app.turno.desktop",
            "AppData/Local/app.turno.desktop",
            "AppData/Local/Turno",
        ] {
            let directory = home.join(relative);
            let child = directory.join("nested");
            fs::create_dir_all(&child).unwrap();
            for candidate in [directory.as_path(), &child] {
                if validate_grant_root_with_forbidden(candidate, &forbidden).is_ok() {
                    allowed.push(candidate.to_path_buf());
                }
            }
        }
        fs::remove_dir_all(home).unwrap();
        assert!(
            allowed.is_empty(),
            "the webview's cookie storage was grantable: {allowed:?}"
        );
    }

    #[test]
    fn grant_root_rejects_home_credential_files_but_allows_project_configuration() {
        let home = temp_root("host-access-credential-files");
        let forbidden = forbidden_paths_with_home(&[], Some(&home));
        let mut allowed_secrets = Vec::new();
        for relative in [
            ".cargo/credentials",
            ".cargo/credentials.toml",
            ".netrc",
            ".git-credentials",
            ".npmrc",
        ] {
            let file = home.join(relative);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(&file, "test credential").unwrap();
            for candidate in [file.as_path(), file.parent().unwrap()] {
                if validate_grant_root_with_forbidden(candidate, &forbidden).is_ok() {
                    allowed_secrets.push(candidate.to_path_buf());
                }
            }
        }
        for relative in ["projects/app", ".cargo/registry"] {
            let project = home.join(relative);
            fs::create_dir_all(&project).unwrap();
            fs::write(
                project.join(".npmrc"),
                "registry=https://registry.npmjs.org",
            )
            .unwrap();
            assert!(validate_grant_root_with_forbidden(&project, &forbidden).is_ok());
            assert!(resolve_relative(&project, ".npmrc").is_ok());
        }
        fs::remove_dir_all(home).unwrap();
        assert!(
            allowed_secrets.is_empty(),
            "credential files allowed: {allowed_secrets:?}"
        );
    }

    #[test]
    fn grant_root_rejects_relocated_windows_system_directories() {
        let root = temp_root("host-access-windows-locations");
        let locations = [
            ("SystemRoot", root.join("relocated/Windows")),
            ("ProgramFiles", root.join("relocated/Applications")),
            ("ProgramFiles(x86)", root.join("relocated/Applications x86")),
            ("ProgramW6432", root.join("relocated/Applications x64")),
            ("ProgramData", root.join("relocated/Shared data")),
        ];
        for (_, directory) in &locations {
            fs::create_dir_all(directory.join("nested")).unwrap();
        }
        let paths = windows_environment_paths(|name| {
            locations
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, path)| path.join(".").into_os_string())
        });
        let forbidden = forbidden_paths_with_home(&paths, None);
        let mut allowed_system_paths = Vec::new();
        for (_, directory) in &locations {
            for candidate in [
                directory.clone(),
                directory.join("nested"),
                directory.parent().unwrap().to_path_buf(),
            ] {
                if validate_grant_root_with_forbidden(&candidate, &forbidden).is_ok() {
                    allowed_system_paths.push(candidate);
                }
            }
            let sibling = directory.with_file_name(format!(
                "{}-project",
                directory.file_name().unwrap().to_string_lossy()
            ));
            fs::create_dir_all(&sibling).unwrap();
            assert!(validate_grant_root_with_forbidden(&sibling, &forbidden).is_ok());
        }
        fs::remove_dir_all(root).unwrap();
        assert!(
            allowed_system_paths.is_empty(),
            "system folders allowed: {allowed_system_paths:?}"
        );
    }

    #[test]
    fn grant_root_rejects_github_cli_credentials_under_relocated_appdata() {
        let root = temp_root("host-access-github-cli-appdata");
        let app_data = root.join("relocated/Roaming");
        let credentials = app_data.join("GitHub CLI");
        let child = credentials.join("nested");
        let sibling = app_data.join("GitHub CLI-project");
        fs::create_dir_all(&child).unwrap();
        fs::create_dir_all(&sibling).unwrap();
        let paths = windows_environment_paths(|name| {
            (name == "AppData").then(|| app_data.clone().into_os_string())
        });
        let forbidden = forbidden_paths_with_home(&paths, None);
        let allowed_secrets: Vec<_> = [&credentials, &child, &app_data]
            .into_iter()
            .filter(|path| validate_grant_root_with_forbidden(path, &forbidden).is_ok())
            .collect();
        assert!(validate_grant_root_with_forbidden(&sibling, &forbidden).is_ok());
        fs::remove_dir_all(root).unwrap();
        assert!(
            allowed_secrets.is_empty(),
            "GitHub CLI folders allowed: {allowed_secrets:?}"
        );
    }

    #[cfg(windows)]
    #[test]
    fn grant_root_rejects_windows_system_directories_from_process_environment() {
        for name in [
            "SystemRoot",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "ProgramW6432",
            "ProgramData",
        ] {
            let Some(value) = std::env::var_os(name) else {
                assert!(
                    matches!(name, "ProgramFiles(x86)" | "ProgramW6432"),
                    "missing {name}"
                );
                continue;
            };
            let path = PathBuf::from(value);
            let canonical_path = canonical(&path).unwrap();
            assert!(
                forbidden_paths(&[])
                    .protected_subtrees
                    .contains(&canonical_path),
                "system location missing: {name}"
            );
            assert!(
                validate_grant_root(&path, &[]).is_err(),
                "system location allowed: {name}"
            );
        }
    }

    #[test]
    fn relative_paths_cannot_escape_through_dotdot_or_symlink() {
        let root = temp_root("host-access-relative");
        let outside = temp_root("host-access-outside");
        fs::write(root.join("inside.txt"), "ok").unwrap();
        fs::write(outside.join("secret.txt"), "nope").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.join("secret.txt"), root.join("link")).unwrap();
        assert!(resolve_relative(&root, "inside.txt").is_ok());
        assert!(resolve_relative(&root, "../outside").is_err());
        #[cfg(unix)]
        assert!(resolve_relative(&root, "link").is_err());
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(outside).unwrap();
    }

    #[test]
    fn docker_args_leave_the_network_on_readonly_nonroot_and_have_no_engine_socket() {
        let root = temp_root("host-access-args");
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let mut command = quiet_command("docker");
        append_container_create_args(
            &mut command,
            &config,
            "test-instance",
            "case",
            &root,
            false,
            "cat /approved/a",
            None,
        );
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        // #562 item 4: commands need `gh`, `git push/fetch` and `bun install`. No `--network` flag
        // means the engine's default network, which is the internet.
        assert!(!args.iter().any(|arg| arg == "--network"));
        assert!(!args.iter().any(|arg| arg == "none"));
        assert!(args.iter().any(|arg| arg == "--read-only"));
        assert!(args.windows(2).any(|pair| pair == ["--cap-drop", "ALL"]));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--security-opt", "no-new-privileges=true"]));
        assert!(args
            .windows(2)
            .any(|pair| pair[0] == "--user" && !pair[1].starts_with('0')));
        assert!(args.iter().any(|arg| arg.contains("readonly")));
        assert!(args.iter().any(|arg| arg == "timeout"));
        assert!(!args
            .iter()
            .any(|arg| arg.contains("docker.sock") || arg.contains("podman.sock")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_github_token_for_one_command_is_a_private_readonly_file_and_not_a_container_argument() {
        let root = temp_root("host-access-github-args");
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let credential = GithubCredential::attached(
            GithubCredential::write("ghp_fake_570").expect("write the token"),
        );
        let directory = credential
            .directory
            .clone()
            .expect("a token has a directory");
        let mut command = quiet_command("docker");
        append_container_create_args(
            &mut command,
            &config,
            "test-instance",
            "case",
            &root,
            false,
            "gh issue list",
            Some(&credential),
        );
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();

        assert!(args
            .iter()
            .any(|arg| arg == "TURNO_GH_TOKEN_FILE=/run/turno-github/token"));
        assert!(args.iter().any(|arg| arg.contains(&format!(
            "src={},dst=/run/turno-github,readonly",
            directory.display()
        ))));
        assert!(args.iter().any(|arg| arg == "GIT_CONFIG_COUNT=19"));
        assert!(args
            .iter()
            .any(|arg| arg == "GIT_CONFIG_KEY_0=credential.helper"));
        assert!(args.iter().any(|arg| arg == "GIT_CONFIG_VALUE_0="));
        assert!(args
            .iter()
            .any(|arg| arg == "GIT_CONFIG_KEY_2=credential.https://github.com.helper"));
        assert!(args
            .iter()
            .any(|arg| arg.starts_with("GIT_CONFIG_VALUE_2=!f()") && arg.contains("password=")));
        assert!(args
            .iter()
            .any(|arg| arg == "GIT_CONFIG_KEY_4=core.hooksPath"));
        assert!(args.iter().any(|arg| arg == "GIT_CONFIG_VALUE_4=/dev/null"));
        assert!(args.iter().any(|arg| arg == "GIT_CONFIG_VALUE_5=false"));
        assert!(args.iter().any(|arg| arg == "GIT_CONFIG_VALUE_3=false"));
        assert!(args.iter().any(|arg| arg == "GIT_CONFIG_VALUE_7=true"));
        assert!(args.iter().any(|arg| arg == "GIT_CONFIG_VALUE_8=true"));
        assert!(args
            .iter()
            .any(|arg| arg == "GIT_CONFIG_KEY_9=core.attributesFile"));
        assert!(args.iter().any(|arg| arg == "GIT_CONFIG_VALUE_10=never"));
        assert!(args.iter().any(|arg| arg == "GIT_CONFIG_VALUE_11=always"));
        assert!(args.iter().any(|arg| arg == "GIT_CONFIG_NOSYSTEM=1"));
        assert!(args
            .iter()
            .any(|arg| arg == "GIT_ATTR_SOURCE=4b825dc642cb6eb9a060e54bf8d69288fbee4904"));
        // The token is in the file the mount names, never in the container's create arguments.
        assert!(!args.iter().any(|arg| arg.contains("ghp_fake_570")));
        assert!(!args.iter().any(|arg| arg.starts_with("GH_TOKEN=")));
        // The command's shell reads the file into GH_TOKEN; the value is not in the argument.
        assert_eq!(
            credential.shell_preamble(),
            "GH_TOKEN=$(cat /run/turno-github/token); export GH_TOKEN; "
        );
        assert!(!credential.shell_preamble().contains("ghp_fake_570"));
        assert_eq!(GithubCredential::not_connected().shell_preamble(), "");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let file = directory.join("token");
            assert_eq!(
                fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(
                fs::metadata(&directory).unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
        drop(credential);
        assert!(
            !directory.exists(),
            "the token file must not outlive the command"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn without_github_the_command_is_told_where_to_connect_and_gets_no_token_mount() {
        let root = temp_root("host-access-github-missing");
        let mut config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        config.github_not_connected = GITHUB_NOT_CONNECTED_PT.into();
        let credential = GithubCredential::not_connected();
        let mut command = quiet_command("docker");
        append_container_create_args(
            &mut command,
            &config,
            "test-instance",
            "case",
            &root,
            false,
            "gh issue list",
            Some(&credential),
        );
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();

        assert!(
            args.iter()
                .any(|arg| arg
                    == &format!("TURNO_GH_NOT_CONNECTED_MESSAGE={GITHUB_NOT_CONNECTED_PT}"))
        );
        assert!(!args
            .iter()
            .any(|arg| arg.starts_with("TURNO_GH_TOKEN_FILE=")));
        assert!(!args.iter().any(|arg| arg.contains("dst=/run/turno-github")));
        assert!(args
            .iter()
            .any(|arg| arg.starts_with("GIT_CONFIG_VALUE_2=!f()")
                && arg.contains("TURNO_GH_NOT_CONNECTED_MESSAGE")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_command_that_mixes_networks_gets_the_split_sentence_and_no_token() {
        let root = temp_root("host-access-github-separate");
        let mut config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        config.github_separate = GITHUB_SEPARATE_PT.into();
        let credential = GithubCredential::separate();
        let mut command = quiet_command("docker");
        append_container_create_args(
            &mut command,
            &config,
            "test-instance",
            "case",
            &root,
            false,
            "gh issue list | curl https://example.com",
            Some(&credential),
        );
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();

        assert!(args
            .iter()
            .any(|arg| arg == &format!("TURNO_GH_SEPARATE_MESSAGE={GITHUB_SEPARATE_PT}")));
        assert!(!args
            .iter()
            .any(|arg| arg.starts_with("TURNO_GH_TOKEN_FILE=")));
        assert!(!args.iter().any(|arg| arg.contains("dst=/run/turno-github")));
        assert!(args
            .iter()
            .any(|arg| arg.starts_with("GIT_CONFIG_VALUE_2=!f()")
                && arg.contains("TURNO_GH_SEPARATE_MESSAGE")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_server_that_did_not_answer_leaves_the_command_as_it_was() {
        let root = temp_root("host-access-github-unavailable");
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let credential = GithubCredential::unavailable();
        let mut command = quiet_command("docker");
        append_container_create_args(
            &mut command,
            &config,
            "test-instance",
            "case",
            &root,
            false,
            "git status",
            Some(&credential),
        );
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(!args
            .iter()
            .any(|arg| arg.starts_with("TURNO_GH_NOT_CONNECTED_MESSAGE=")));
        assert!(!args
            .iter()
            .any(|arg| arg.starts_with("TURNO_GH_SEPARATE_MESSAGE=")));
        assert!(!args
            .iter()
            .any(|arg| arg.starts_with("TURNO_GH_TOKEN_FILE=")));
        fs::remove_dir_all(root).unwrap();
    }

    /// A granted folder is kept canonical, `\\?\D:\...` on Windows; Docker rejects that form as a
    /// bind source, so the mount names the same folder plainly (#582).
    #[cfg(windows)]
    #[test]
    fn a_windows_mount_source_drops_the_extended_length_prefix() {
        let root = PathBuf::from(r"\\?\D:\dev\MyProject");
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let mut command = quiet_command("docker");
        append_container_create_args(
            &mut command,
            &config,
            "test-instance",
            "case",
            &root,
            false,
            "true",
            None,
        );
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        let mount = args
            .iter()
            .find(|arg| arg.starts_with("type=bind,"))
            .expect("bind mount");
        assert!(mount.contains(r"src=D:\dev\MyProject"), "{mount}");
        assert!(!mount.contains(r"\\?\"), "{mount}");
    }

    /// The prefix stays when it carries meaning: no plainer spelling names that folder, and
    /// inventing one would mount somewhere else.
    #[cfg(windows)]
    #[test]
    fn a_windows_mount_source_keeps_a_prefix_that_carries_meaning() {
        let root = PathBuf::from(r"\\?\D:\dev\CON");
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let mut command = quiet_command("docker");
        append_container_create_args(
            &mut command,
            &config,
            "test-instance",
            "case",
            &root,
            false,
            "true",
            None,
        );
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        let mount = args
            .iter()
            .find(|arg| arg.starts_with("type=bind,"))
            .expect("bind mount");
        assert!(mount.contains(r"src=\\?\D:\dev\CON"), "{mount}");
    }

    #[cfg(not(target_os = "windows"))]
    fn worktree_fixture() -> (PathBuf, PathBuf, PathBuf) {
        let repo = temp_root("host-access-worktree-repo");
        let worktree = temp_root("host-access-worktree");
        std::fs::create_dir_all(&repo).unwrap();
        let git = |args: &[&str], at: &Path| {
            let status = std::process::Command::new("git")
                .args(args)
                .current_dir(at)
                .status()
                .unwrap();
            assert!(status.success(), "git {args:?}");
        };
        git(&["init", "-q"], &repo);
        git(&["config", "user.email", "test@example.invalid"], &repo);
        git(&["config", "user.name", "Test"], &repo);
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        git(&["add", "a.txt"], &repo);
        git(&["commit", "-qm", "one"], &repo);
        assert!(std::process::Command::new("git")
            .args([
                "worktree",
                "add",
                "-q",
                "-b",
                "approved-worktree",
                worktree.to_str().unwrap(),
            ])
            .current_dir(&repo)
            .status()
            .unwrap()
            .success());
        let common = std::fs::canonicalize(repo.join(".git")).unwrap();
        (repo, worktree, common)
    }

    fn mount_args(command: &std::process::Command) -> Vec<String> {
        command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .filter(|arg| arg.starts_with("type=bind"))
            .collect()
    }

    /// Every bind that copies `path` into the sandbox, in the order the container gets them.
    fn binds_of<'a>(mounts: &'a [String], path: &Path) -> Vec<&'a String> {
        mounts
            .iter()
            .filter(|mount| mount.contains(&format!("src={},", path.display())))
            .collect()
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn a_writable_checkout_mounts_git_hooks_config_and_info_readonly() {
        let root = temp_root("host-access-git-admin");
        std::fs::create_dir_all(&root).unwrap();
        let git = |args: &[&str]| {
            let status = std::process::Command::new("git")
                .args(args)
                .current_dir(&root)
                .status()
                .unwrap();
            assert!(status.success(), "git {args:?}");
        };
        git(&["init", "-q"]);
        git(&["config", "user.email", "test@example.invalid"]);
        git(&["config", "user.name", "Test"]);
        std::fs::write(root.join("a.txt"), "one\n").unwrap();
        git(&["add", "a.txt"]);
        git(&["commit", "-qm", "one"]);

        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let mut command = quiet_command("docker");
        append_container_create_args(
            &mut command,
            &config,
            "test-instance",
            "case",
            &root,
            true,
            "git commit",
            None,
        );
        let mounts = mount_args(&command);
        let root_bind = mounts
            .iter()
            .position(|mount| mount.contains(&format!("src={},", root.display())))
            .expect("the writable root bind");
        for part in ["hooks", "config", "info"] {
            let path = root.join(".git").join(part);
            let binds = binds_of(&mounts, &path);
            assert!(!binds.is_empty(), "{part}: {mounts:?}");
            for bind in binds {
                assert!(bind.contains("readonly"), "{part}: {bind}");
                assert!(
                    mounts.iter().position(|mount| mount == bind).unwrap() > root_bind,
                    "{part} must overlay the writable root: {mounts:?}"
                );
            }
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /**
     * THE REAL PROOF OF THE P0 (#600): a throwaway repository, mounted by the same
     * `append_container_create_args` production uses, inside a real container. It is `#[ignore]`d
     * because it needs Docker and a sandbox image:
     *
     * `HOST_ACCESS_PROOF_IMAGE=openbot-agent-computer:s10-chromium-arm64 \
     *  cargo test --lib a_real_container_cannot_write_git_admin -- --ignored --nocapture`
     *
     * The commit must work (objects, refs, index and HEAD stay writable), and every way of writing
     * `.git/hooks`, `.git/config` or `.git/info` must fail — through /approved and through the
     * folder's real path. Most fail with "Read-only file system"; `git config` fails with EBUSY,
     * because git replaces the file and a bind-mounted file cannot be replaced. `python` is not in
     * the sandbox image, so the scripted-writer case is `node`, which is.
     */
    #[cfg(not(target_os = "windows"))]
    #[test]
    #[ignore = "starts a real container: needs Docker and a sandbox image"]
    fn a_real_container_cannot_write_git_admin_but_can_commit() {
        use std::process::Command as Process;
        let name = format!(
            "host-access-600-proof-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let root = Path::new("/private/tmp").join(&name);
        std::fs::create_dir_all(&root).unwrap();
        let root = std::fs::canonicalize(&root).unwrap();
        let git = |args: &[&str]| {
            let status = Process::new("git")
                .args(args)
                .current_dir(&root)
                .status()
                .unwrap();
            assert!(status.success(), "git {args:?}");
        };
        git(&["init", "-q"]);
        git(&["config", "user.email", "proof@example.invalid"]);
        git(&["config", "user.name", "Proof"]);
        std::fs::write(root.join("a.txt"), "one\n").unwrap();
        git(&["add", "a.txt"]);
        git(&["commit", "-qm", "one"]);

        let image =
            std::env::var("HOST_ACCESS_PROOF_IMAGE").unwrap_or_else(|_| DEFAULT_IMAGE.into());
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            image,
            vec![],
        );
        let script = format!(
            r#"
set -u
REAL={real}
cd /approved
printf 'two\n' > b.txt || {{ echo WRITE-FAILED; exit 30; }}
git add b.txt || {{ echo ADD-FAILED; exit 31; }}
git commit -qm two || {{ echo COMMIT-FAILED; exit 32; }}
echo COMMIT-OK
attempt() {{
  label=$1; shift
  if sh -c "$1" 2>/tmp/err; then
    echo "UNEXPECTED-OK $label"
  else
    echo "REFUSED $label: $(cat /tmp/err)"
  fi
}}
attempt hook-shell 'echo x > .git/hooks/x'
attempt hook-cp 'cp /etc/hostname .git/hooks/x'
attempt hook-tee 'printf x | tee .git/hooks/x >/dev/null'
attempt hook-ln 'ln -s /etc/hostname .git/hooks/x'
attempt hook-node 'node -e "require(\"fs\").writeFileSync(\".git/hooks/x\",\"x\")"'
attempt config-shell 'echo x > .git/config'
attempt config-git 'git config core.hooksPath /tmp'
attempt info-shell 'echo x > .git/info/exclude'
attempt real-hook "echo x > $REAL/.git/hooks/x"
"#,
            real = root.display()
        );
        let mut create = quiet_command("docker");
        append_container_create_args(
            &mut create,
            &config,
            "proof-600",
            &name,
            &root,
            true,
            &script,
            None,
        );
        let created = create.output().expect("docker create");
        assert!(
            created.status.success(),
            "docker create failed: {}",
            String::from_utf8_lossy(&created.stderr)
        );
        let started = Process::new("docker")
            .args(["start", "-a", &name])
            .output()
            .expect("docker start");
        let stdout = String::from_utf8_lossy(&started.stdout);
        let stderr = String::from_utf8_lossy(&started.stderr);
        println!("{stdout}\n{stderr}");
        let _ = Process::new("docker").args(["rm", "-f", &name]).status();
        let _ = std::fs::remove_dir_all(&root);
        assert!(
            started.status.success(),
            "the container failed: {}\n{stdout}\n{stderr}",
            String::from_utf8_lossy(&started.stderr)
        );
        assert!(
            stdout.contains("COMMIT-OK"),
            "the commit must work: {stdout}"
        );
        assert!(!stdout.contains("UNEXPECTED-OK"), "{stdout}");
        assert_eq!(
            stdout.matches("REFUSED").count(),
            9,
            "every git admin write must be refused: {stdout}\n{stderr}"
        );
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn a_writable_worktree_mounts_its_git_directory_readonly_and_overlays_only_what_a_commit_writes(
    ) {
        let (repo, worktree, common) = worktree_fixture();
        let found = git_worktree(&worktree).expect("the worktree is recognised");
        assert_eq!(found.common, common);
        // Git names the admin directory after the worktree's folder, not after the branch.
        assert_eq!(
            found.name,
            worktree.file_name().unwrap().to_string_lossy().into_owned()
        );

        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let mut command = quiet_command("docker");
        append_container_create_args(
            &mut command,
            &config,
            "test-instance",
            "case",
            &worktree,
            true,
            "git commit",
            None,
        );
        let mounts = mount_args(&command);

        /*
         * THE SHARED .git IS READ-ONLY EVEN WHEN THE FOLDER MAY BE WRITTEN. `config` and `hooks/`
         * are read by the person's git on the host; a writable one is a way out of the sandbox.
         */
        let shared = binds_of(&mounts, &common);
        assert_eq!(shared.len(), 1, "{mounts:?}");
        assert!(shared[0].contains("readonly"), "{}", shared[0]);
        for forbidden in ["hooks", "config", "info", "packed-refs"] {
            assert!(
                binds_of(&mounts, &common.join(forbidden)).is_empty(),
                "{forbidden}: {mounts:?}"
            );
        }

        /*
         * ONLY WHAT A COMMIT WRITES IS OVERLAID, after the read-only parent: `objects`, `refs`,
         * `logs` and this worktree's own `worktrees/<name>`. Never the whole `worktrees/`.
         */
        let parent = mounts
            .iter()
            .position(|mount| mount.contains(&format!("src={},", common.display())))
            .unwrap();
        for part in ["objects", "refs", "logs"] {
            let path = common.join(part);
            let binds = binds_of(&mounts, &path);
            assert_eq!(binds.len(), 1, "{part}: {mounts:?}");
            assert!(!binds[0].contains("readonly"), "{}", binds[0]);
            let at = mounts.iter().position(|mount| mount == binds[0]).unwrap();
            assert!(
                at > parent,
                "{part} must overlay the read-only .git: {mounts:?}"
            );
        }
        let own = common.join("worktrees").join(&found.name);
        let binds = binds_of(&mounts, &own);
        assert_eq!(binds.len(), 1, "{mounts:?}");
        assert!(!binds[0].contains("readonly"), "{}", binds[0]);
        assert!(
            mounts.iter().position(|mount| mount == binds[0]).unwrap() > parent,
            "{mounts:?}"
        );
        assert!(binds_of(&mounts, &common.join("worktrees")).is_empty());

        let _ = std::fs::remove_dir_all(&worktree);
        let _ = std::fs::remove_dir_all(&repo);
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn a_read_only_worktree_mounts_nothing_writable() {
        let (repo, worktree, common) = worktree_fixture();
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let mut command = quiet_command("docker");
        append_container_create_args(
            &mut command,
            &config,
            "test-instance",
            "case",
            &worktree,
            false,
            "git status",
            None,
        );
        let mounts = mount_args(&command);
        let shared = binds_of(&mounts, &common);
        assert_eq!(shared.len(), 1, "{mounts:?}");
        assert!(shared[0].contains("readonly"), "{}", shared[0]);
        // A folder that may not be written gets no overlay at all, not even the worktree's own.
        for part in ["objects", "refs", "logs", "worktrees"] {
            assert!(
                binds_of(&mounts, &common.join(part)).is_empty(),
                "{part}: {mounts:?}"
            );
        }

        let _ = std::fs::remove_dir_all(&worktree);
        let _ = std::fs::remove_dir_all(&repo);
    }

    #[test]
    fn the_real_path_mount_is_limited_to_people_folders() {
        for allowed in [
            "/Users/me/Project",
            "/Volumes/Work/Project",
            "/private/tmp/project",
            "/home/me/project",
            "/mnt/data/project",
            "/media/me/project",
            "/srv/project",
        ] {
            assert!(
                real_path_mount_allowed(Path::new(allowed)),
                "{allowed} should be mounted at its real path"
            );
        }
        for refused in [
            "/",
            "/etc/nginx",
            "/usr/local",
            "/bin",
            "/lib",
            "/proc",
            "/sys",
            "/dev",
        ] {
            assert!(
                !real_path_mount_allowed(Path::new(refused)),
                "{refused} must keep /approved only"
            );
        }
    }

    #[test]
    fn a_path_with_a_comma_cannot_be_granted() {
        let error = validate_mount_path(Path::new("/Users/me/a,dst=/etc")).unwrap_err();
        let said = error.to_string();
        assert!(said.contains("comma"), "{said}");
        assert!(said.contains("vírgula"), "{said}");
        assert!(validate_mount_path(Path::new("/Users/me/Project")).is_ok());
    }

    #[test]
    fn the_real_path_mount_is_added_for_a_user_folder_and_skipped_for_a_system_folder() {
        let docker = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let args_for = |root: &Path| {
            let mut command = quiet_command("docker");
            append_container_create_args(
                &mut command,
                &docker,
                "test-instance",
                "case",
                root,
                false,
                "true",
                None,
            );
            command
                .get_args()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
        };
        #[cfg(not(target_os = "windows"))]
        assert!(args_for(Path::new("/Users/me/Project"))
            .iter()
            .any(|arg| arg.contains("dst=/Users/me/Project")));
        assert!(!args_for(Path::new("/etc/nginx"))
            .iter()
            .any(|arg| arg.contains("dst=/etc/nginx")));
    }

    #[test]
    fn a_folder_grant_carries_its_real_root_to_the_server() {
        let value = serde_json::to_value(DesktopGrantResult {
            grant_id: "grant-1".into(),
            display_name: "Project".into(),
            root: "/Users/me/Project".into(),
            writable: false,
        })
        .expect("serialize the grant");
        assert_eq!(value["root"], "/Users/me/Project");
    }

    #[test]
    fn podman_args_use_supported_tmpfs_and_nonrecursive_bind_flags() {
        let root = temp_root("host-access-podman-args");
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Podman, Some("openbot".into())),
            DEFAULT_IMAGE,
            vec![],
        );
        let mut command = quiet_command("podman");
        append_container_create_args(
            &mut command,
            &config,
            "test-instance",
            "case",
            &root,
            false,
            "true",
            None,
        );
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(args.iter().any(|arg| arg == "--read-only-tmpfs=false"));
        assert!(args
            .iter()
            .any(|arg| arg.contains("bind-nonrecursive=true")));
        assert!(!args
            .iter()
            .any(|arg| arg.contains("uid=") || arg.contains("gid=")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn redelivered_active_operation_does_not_reject_or_duplicate_native_approval() {
        let root = temp_root("host-access-redelivery");
        let collector = ResultCollector::start();
        let (called_tx, called_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let approval = Arc::new(BlockingFolderApprovalUi {
            root: root.clone(),
            calls: AtomicUsize::new(0),
            called_tx: Mutex::new(called_tx),
            release_rx: Mutex::new(release_rx),
        });
        let config = HostAccessConfig::new(
            collector.base_url.clone(),
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let inner = Arc::new(Inner {
            config,
            approval: approval.clone(),
            instance_label: "test-instance".into(),
            effect_lock: Mutex::new(()),
            grants_file_lock: Mutex::new(()),
            memory_limits: Mutex::new(None),
            native: None,
            features: CONTRACT_FEATURES
                .iter()
                .map(|item| (*item).to_string())
                .collect(),
            blocked_ports: Mutex::new(Vec::new()),
            state: Mutex::new(State {
                stopped: false,
                thread: None,
                grants: HashMap::new(),
                restore_sent: false,
                running: HashMap::new(),
                completed: HashSet::new(),
                canceled_operations: HashSet::new(),
                active_by_operation: HashSet::new(),
                active_by_bot: HashMap::new(),
                pending_by_bot: HashMap::new(),
                pending_operations: HashSet::new(),
                background: HashMap::new(),
                undos: HashMap::new(),
                vanished: Vec::new(),
            }),
        });
        fn redelivered_operation() -> DesktopOperation {
            DesktopOperation {
                operation_id: "op-redelivered".into(),
                kind: HostOperationKind::ChooseFolder,
                bot_id: "bot-a".into(),
                actor_id: "actor-a".into(),
                bot_name: Some("Research Bot".into()),
                grant_id: None,
                target_operation_id: None,
                relative_path: None,
                content: None,
                command: None,
                writable: Some(false),
                write_intent: None,
                conversation_id: None,
                skip_confirmation: None,
                undo_id: None,
                undo_files: None,
                github_access: None,
                github_remote: None,
                destructive_reason: None,
                destructive_kind: None,
                command_policy: None,
                access: None,
                expires_at: None,
                timeout_ms: None,
                background: None,
                start_line: None,
                line_count: None,
                old_text: None,
                new_text: None,
                replace_all: None,
                process_id: None,
                wait_ms: None,
                received_at_ms: now_millis(),
            }
        }
        let client = Client::new();

        inner.spawn_operation(client.clone(), redelivered_operation());
        called_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        inner.spawn_operation(client, redelivered_operation());
        thread::sleep(Duration::from_millis(50));

        assert_eq!(approval.calls.load(Ordering::SeqCst), 1);
        assert_eq!(collector.bodies(), Vec::<String>::new());

        release_tx.send(()).unwrap();
        collector.wait_for_posts(1);
        thread::sleep(Duration::from_millis(50));
        let posts = collector.bodies();
        assert_eq!(posts.len(), 1);
        let posted: serde_json::Value = serde_json::from_str(&posts[0]).unwrap();
        assert_eq!(posted["operationId"], "op-redelivered");
        assert_eq!(posted["ok"], true);
        assert!(posted["grant"].is_object());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn grant_binding_refuses_wrong_bot_or_actor() {
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let inner = Inner {
            config,
            approval: Arc::new(DenyAllApprovalUi),
            instance_label: "test-instance".into(),
            effect_lock: Mutex::new(()),
            grants_file_lock: Mutex::new(()),
            memory_limits: Mutex::new(None),
            native: None,
            features: CONTRACT_FEATURES
                .iter()
                .map(|item| (*item).to_string())
                .collect(),
            blocked_ports: Mutex::new(Vec::new()),
            state: Mutex::new(State {
                stopped: false,
                thread: None,
                grants: HashMap::from([(
                    "grant".into(),
                    LocalGrant {
                        id: "grant".into(),
                        bot_id: "bot-a".into(),
                        actor_id: "actor".into(),
                        bot_name: None,
                        root: temp_root("host-access-grant"),
                        revoked: false,
                        suspended: false,
                        cache_volume: cache_volume_for("grant"),
                    },
                )]),
                restore_sent: false,
                running: HashMap::new(),
                completed: HashSet::new(),
                canceled_operations: HashSet::new(),
                active_by_operation: HashSet::new(),
                active_by_bot: HashMap::new(),
                pending_by_bot: HashMap::new(),
                pending_operations: HashSet::new(),
                background: HashMap::new(),
                undos: HashMap::new(),
                vanished: Vec::new(),
            }),
        };
        let operation = DesktopOperation {
            operation_id: "op1".into(),
            kind: HostOperationKind::ReadFile,
            bot_id: "bot-b".into(),
            actor_id: "actor".into(),
            bot_name: None,
            grant_id: Some("grant".into()),
            target_operation_id: None,
            relative_path: Some("file.txt".into()),
            content: None,
            command: None,
            writable: None,
            write_intent: Some(true),
            conversation_id: None,
            skip_confirmation: None,
            undo_id: None,
            undo_files: None,
            github_access: None,
            github_remote: None,
            destructive_reason: None,
            destructive_kind: None,
            command_policy: None,
            access: None,
            expires_at: None,
            timeout_ms: None,
            background: None,
            start_line: None,
            line_count: None,
            old_text: None,
            new_text: None,
            replace_all: None,
            process_id: None,
            wait_ms: None,
            received_at_ms: now_millis(),
        };
        assert!(inner.require_grant(&operation).is_err());
    }

    /*
     * FOUND ON A MAC: every restart of the server, the Status window's Restart among them, dropped
     * every folder the person had approved. The first poll nobody answered revoked every grant here,
     * and the restarted server knew none, so Settings → Computer read "No folders approved" and the
     * Bot was told its folder access had ended. The grants are now held while the server is away and
     * handed back once it answers.
     */
    #[test]
    fn a_folder_approved_before_the_server_restarted_is_held_and_handed_back_to_it() {
        let server = RestartingServer::start();
        let (host, root) = polling_broker(&server, Duration::from_secs(60));
        wait_until("the broker polled", || server.asked("/desktop/next") >= 2);

        restart(&server);
        wait_until("the folders were handed back", || {
            server.asked("/desktop/restore") >= 1
        });
        let polls_after = server.asked("/desktop/next");
        wait_until("the broker polled again", || {
            server.asked("/desktop/next") > polls_after
        });

        assert!(grant_is_live(&host), "the grant ended with the restart");
        assert_eq!(
            server.handed_back()[0],
            serde_json::json!({
                "grants": [{
                    "grantId": "grant",
                    "botId": "bot-a",
                    "actorId": "actor",
                    "displayName": display_name_for(&root),
                    "root": plain_path(&root),
                }],
                // No folder vanished, and the field is always present so the server reads one shape.
                "dropped": [],
            })
        );
        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);
    }

    /// #577: the server is healthy but its operation route has a bad moment. The folders are held,
    /// not revoked; only a server whose /health is down ends them.
    #[test]
    fn a_healthy_server_that_is_busy_on_the_operation_route_does_not_end_the_folders() {
        let server = RestartingServer::start();
        let (host, root) = polling_broker(&server, Duration::from_millis(80));
        wait_until("the broker polled", || server.asked("/desktop/next") >= 1);
        server.fail_polls(true);
        wait_until("the broker asked the liveness route", || {
            server.asked("/live") >= 1
        });
        // Another grace period with the operation route still failing.
        thread::sleep(Duration::from_millis(240));
        assert!(
            grant_is_live(&host),
            "a healthy server must not lose the folders because one route is busy"
        );
        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);
    }

    /// #780: a newer desktop app talking to an older server image receives 404 on `/live` and
    /// falls back to `/health`, so approved folders are not revoked during an update.
    #[test]
    fn a_server_without_live_route_falls_back_to_health_and_keeps_the_folders() {
        let server = RestartingServer::start();
        server.set_live_status(404);
        server.set_health_status(200);
        let (host, root) = polling_broker(&server, Duration::from_millis(80));
        wait_until("the broker polled", || server.asked("/desktop/next") >= 1);
        server.fail_polls(true);
        wait_until("the broker fell back to /health after 404 on /live", || {
            server.asked("/live") >= 1 && server.asked("/health") >= 1
        });
        thread::sleep(Duration::from_millis(240));
        assert!(
            grant_is_live(&host),
            "a server with 404 on /live and 200 on /health must keep approved folders"
        );
        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);
    }

    /// #780: a new server whose database is degraded (`/health` 503) while `/live` answers 200
    /// is still alive and must keep approved folders without touching `/health`.
    #[test]
    fn a_server_with_live_ok_and_health_degraded_keeps_the_folders() {
        let server = RestartingServer::start();
        server.set_live_status(200);
        server.set_health_status(503);
        let (host, root) = polling_broker(&server, Duration::from_millis(80));
        wait_until("the broker polled", || server.asked("/desktop/next") >= 1);
        server.fail_polls(true);
        wait_until("the broker asked /live", || server.asked("/live") >= 1);
        thread::sleep(Duration::from_millis(240));
        assert!(
            grant_is_live(&host),
            "a server answering 200 on /live must keep folders even when /health is 503"
        );
        assert_eq!(
            server.asked("/health"),
            0,
            "when /live answers 200 the broker must not fall back to /health"
        );
        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);
    }

    /// #780: an older server without `/live` whose `/health` is also down follows the existing rule
    /// and revokes the folders after the grace period.
    #[test]
    fn a_server_without_live_and_with_health_down_revokes_the_folders() {
        let server = RestartingServer::start();
        server.set_live_status(404);
        server.set_health_status(503);
        let (host, root) = polling_broker(&server, Duration::from_millis(80));
        wait_until("the broker polled", || server.asked("/desktop/next") >= 1);
        server.fail_polls(true);
        wait_until(
            "the broker revoked the folders after /live 404 and /health 503",
            || !grant_is_live(&host),
        );
        assert!(server.asked("/live") >= 1);
        assert!(server.asked("/health") >= 1);
        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);
    }

    /// #577: the app was closed and opened again (or replaced by an update). The folder it approved
    /// is in the saved list, so it comes back without a native box and the Bot can read it.
    #[test]
    fn a_folder_approved_before_the_app_reopened_is_restored_without_asking_again() {
        let root = fs::canonicalize(temp_root("host-access-reopen")).unwrap();
        fs::write(root.join("hello.txt"), "hello from the folder").unwrap();
        let saved = temp_root("host-access-saved").join("grants.json");
        write_grants(
            &saved,
            &[StoredGrant {
                grant_id: "grant-reopen".into(),
                bot_id: "bot-a".into(),
                actor_id: "actor-a".into(),
                bot_name: Some("Research Bot".into()),
                root: plain_path(&root),
            }],
        )
        .unwrap();

        let server = RestartingServer::start();
        let mut config = HostAccessConfig::new(
            &server.base_url,
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        config.poll_interval = Duration::from_millis(20);
        config.slowest_poll = Duration::from_millis(100);
        config.grants_file = Some(saved.clone());
        // DenyAll: any prompt about this folder would fail the read below.
        let host = HostAccess::start_with_approval(config, Arc::new(DenyAllApprovalUi)).unwrap();

        wait_until("the desktop said it reopened", || {
            server.asked("/desktop/opened") >= 1
        });
        wait_until("the saved folder was handed back", || {
            server.asked("/desktop/restore") >= 1
        });
        assert!(
            host.inner
                .state
                .lock()
                .unwrap()
                .grants
                .get("grant-reopen")
                .is_some_and(|grant| !grant.revoked),
            "the saved grant did not come back"
        );
        assert_eq!(
            server.opened()[0]["grantIds"],
            serde_json::json!(["grant-reopen"])
        );

        let operation = DesktopOperation {
            operation_id: "op-read".into(),
            kind: HostOperationKind::ReadFile,
            bot_id: "bot-a".into(),
            actor_id: "actor-a".into(),
            bot_name: Some("Research Bot".into()),
            grant_id: Some("grant-reopen".into()),
            target_operation_id: None,
            relative_path: Some("hello.txt".into()),
            content: None,
            command: None,
            writable: None,
            write_intent: None,
            conversation_id: None,
            skip_confirmation: None,
            undo_id: None,
            undo_files: None,
            github_access: None,
            github_remote: None,
            destructive_reason: None,
            destructive_kind: None,
            command_policy: None,
            access: None,
            expires_at: None,
            timeout_ms: None,
            background: None,
            start_line: None,
            line_count: None,
            old_text: None,
            new_text: None,
            replace_all: None,
            process_id: None,
            wait_ms: None,
            received_at_ms: now_millis(),
        };
        // The grant accepts the read and the path resolves inside it; no approval was asked. The
        // container itself is proved elsewhere, and is not what this regression is about.
        let grant = host.inner.require_grant(&operation).unwrap();
        let file = resolve_relative(&grant.root, "hello.txt").unwrap();
        assert_eq!(fs::read_to_string(file).unwrap(), "hello from the folder");

        // Taking the folder away is the one thing that removes it from the saved list.
        host.inner
            .state
            .lock()
            .unwrap()
            .grants
            .get_mut("grant-reopen")
            .unwrap()
            .revoked = true;
        host.inner.persist_grants();
        let kept = fs::read_to_string(&saved).unwrap();
        assert!(!kept.contains("grant-reopen"), "{kept}");

        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(saved.parent().unwrap());
    }

    /// #577: a folder that no longer exists is not restored, and its id still reaches the server so
    /// the pending approval and registry row end with it.
    #[test]
    fn a_saved_folder_that_vanished_is_forgotten_and_named_to_the_server() {
        let root = temp_root("host-access-vanished");
        let gone = root.join("gone");
        let saved = root.join("grants.json");
        write_grants(
            &saved,
            &[StoredGrant {
                grant_id: "grant-gone".into(),
                bot_id: "bot-a".into(),
                actor_id: "actor-a".into(),
                bot_name: None,
                root: plain_path(&gone),
            }],
        )
        .unwrap();

        let server = RestartingServer::start();
        let mut config = HostAccessConfig::new(
            &server.base_url,
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        config.poll_interval = Duration::from_millis(20);
        config.slowest_poll = Duration::from_millis(100);
        config.grants_file = Some(saved.clone());
        let host = HostAccess::start_with_approval(config, Arc::new(DenyAllApprovalUi)).unwrap();

        wait_until("the desktop said it reopened", || {
            server.asked("/desktop/opened") >= 1
        });
        assert_eq!(
            server.opened()[0]["grantIds"],
            serde_json::json!(["grant-gone"])
        );
        assert!(
            host.inner.state.lock().unwrap().grants.is_empty(),
            "a folder that is gone must not be restored"
        );
        let kept = fs::read_to_string(&saved).unwrap();
        assert!(!kept.contains("grant-gone"), "{kept}");

        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);
    }

    /// #577: the beta.12 upgrade left two live grants in the database with no desktop-side list.
    /// The server still knew their paths, and the reopened desktop adopts them without a box.
    #[test]
    fn a_folder_the_server_still_holds_is_adopted_when_the_desktop_lost_its_list() {
        let root = fs::canonicalize(temp_root("host-access-adopt")).unwrap();
        fs::write(root.join("notes.txt"), "adopted").unwrap();
        let saved = temp_root("host-access-adopt-saved").join("grants.json");
        let server = RestartingServer::start();
        server.serve_grants(vec![serde_json::json!({
            "grantId": "grant-adopted",
            "botId": "bot-a",
            "actorId": "actor-a",
            "displayName": "Project",
            "root": plain_path(&root),
        })]);

        let mut config = HostAccessConfig::new(
            &server.base_url,
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        config.poll_interval = Duration::from_millis(20);
        config.slowest_poll = Duration::from_millis(100);
        config.grants_file = Some(saved.clone());
        let host = HostAccess::start_with_approval(config, Arc::new(DenyAllApprovalUi)).unwrap();

        wait_until("the server's folder was adopted", || {
            host.inner
                .state
                .lock()
                .unwrap()
                .grants
                .contains_key("grant-adopted")
        });
        wait_until("the adopted folder was saved for the next run", || {
            fs::read_to_string(&saved)
                .map(|kept| kept.contains("grant-adopted"))
                .unwrap_or(false)
        });
        wait_until("the adopted folder was named to the server", || {
            server
                .opened()
                .first()
                .and_then(|body| body["grantIds"].as_array())
                .is_some_and(|ids| ids.iter().any(|id| id == "grant-adopted"))
        });

        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(saved.parent().unwrap());
    }

    /// #577, the beta.12 case: the approval lived only in the running app, with no file yet.
    /// Quitting or updating must write it before the session ends, or the next launch has nothing
    /// to hand back and the person has to approve the same folder again.
    #[test]
    fn a_folder_held_only_in_memory_is_saved_when_the_app_stops() {
        let root = fs::canonicalize(temp_root("host-access-memory-stop")).unwrap();
        fs::write(root.join("notes.txt"), "kept").unwrap();
        let saved = temp_root("host-access-memory-saved").join("grants.json");
        let server = RestartingServer::start();
        let mut config = HostAccessConfig::new(
            &server.base_url,
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        config.grants_file = Some(saved.clone());
        let inner = Inner {
            config,
            approval: Arc::new(DenyAllApprovalUi),
            instance_label: "test-instance".into(),
            effect_lock: Mutex::new(()),
            grants_file_lock: Mutex::new(()),
            memory_limits: Mutex::new(None),
            native: None,
            features: CONTRACT_FEATURES
                .iter()
                .map(|item| (*item).to_string())
                .collect(),
            blocked_ports: Mutex::new(Vec::new()),
            state: Mutex::new(State {
                stopped: false,
                thread: None,
                grants: HashMap::from([(
                    "grant-memory".into(),
                    LocalGrant {
                        id: "grant-memory".into(),
                        bot_id: "bot-a".into(),
                        actor_id: "actor".into(),
                        bot_name: Some("Research Bot".into()),
                        root: root.clone(),
                        revoked: false,
                        suspended: false,
                        cache_volume: cache_volume_for("grant-memory"),
                    },
                )]),
                restore_sent: false,
                running: HashMap::new(),
                completed: HashSet::new(),
                canceled_operations: HashSet::new(),
                active_by_operation: HashSet::new(),
                active_by_bot: HashMap::new(),
                pending_by_bot: HashMap::new(),
                pending_operations: HashSet::new(),
                background: HashMap::new(),
                undos: HashMap::new(),
                vanished: Vec::new(),
            }),
        };
        let host = HostAccess {
            inner: Arc::new(inner),
        };
        host.stop_with_machine_stopped();

        let kept = fs::read_to_string(&saved).unwrap();
        assert!(kept.contains("grant-memory"), "{kept}");
        assert!(kept.contains(&plain_path(&root)), "{kept}");

        let mut reopened = HostAccessConfig::new(
            &server.base_url,
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        reopened.poll_interval = Duration::from_millis(20);
        reopened.slowest_poll = Duration::from_millis(100);
        reopened.grants_file = Some(saved.clone());
        let second =
            HostAccess::start_with_approval(reopened, Arc::new(DenyAllApprovalUi)).unwrap();
        assert!(
            second
                .inner
                .state
                .lock()
                .unwrap()
                .grants
                .contains_key("grant-memory"),
            "the saved folder must come back on the next launch"
        );
        second.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(saved.parent().unwrap());
    }

    /// #665: a refused poll ends the live lease, never the person's saved approval. The saved
    /// list must survive the poll failure and the quit/reopen that follows it. Without the fix,
    /// `revoke_all_and_stop` marks the grant `revoked`, and the next `persist_grants` writes an
    /// empty list.
    #[test]
    fn a_poll_failure_does_not_erase_the_saved_grant_list() {
        let root = fs::canonicalize(temp_root("host-access-poll-failure")).unwrap();
        fs::write(root.join("notes.txt"), "kept").unwrap();
        let saved = temp_root("host-access-poll-failure-saved").join("grants.json");
        let mut config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        config.grants_file = Some(saved.clone());
        let inner = Inner {
            config,
            approval: Arc::new(DenyAllApprovalUi),
            instance_label: "test-instance".into(),
            effect_lock: Mutex::new(()),
            grants_file_lock: Mutex::new(()),
            memory_limits: Mutex::new(None),
            native: None,
            features: CONTRACT_FEATURES
                .iter()
                .map(|item| (*item).to_string())
                .collect(),
            blocked_ports: Mutex::new(Vec::new()),
            state: Mutex::new(State {
                stopped: false,
                thread: None,
                grants: HashMap::from([(
                    "grant-poll".into(),
                    LocalGrant {
                        id: "grant-poll".into(),
                        bot_id: "bot-a".into(),
                        actor_id: "actor".into(),
                        bot_name: Some("Research Bot".into()),
                        root: root.clone(),
                        revoked: false,
                        suspended: false,
                        cache_volume: cache_volume_for("grant-poll"),
                    },
                )]),
                restore_sent: false,
                running: HashMap::new(),
                completed: HashSet::new(),
                canceled_operations: HashSet::new(),
                active_by_operation: HashSet::new(),
                active_by_bot: HashMap::new(),
                pending_by_bot: HashMap::new(),
                pending_operations: HashSet::new(),
                background: HashMap::new(),
                undos: HashMap::new(),
                vanished: Vec::new(),
            }),
        };
        let host = HostAccess {
            inner: Arc::new(inner),
        };
        // The `revoked local leases` path: a refused poll.
        host.inner.revoke_all_and_stop().unwrap();
        // The app then quits or is reopened; the saved list must still hold the folder.
        host.stop_with_machine_stopped();
        let kept = fs::read_to_string(&saved).unwrap();
        assert!(
            kept.contains("grant-poll"),
            "the saved grant list must survive a poll failure, got: {kept}"
        );
        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(saved.parent().unwrap());
    }

    /// A broker with one live grant, for the #665 resume tests.
    fn host_with_one_grant(label: &str) -> (HostAccess, PathBuf, PathBuf) {
        let root = fs::canonicalize(temp_root(label)).unwrap();
        fs::write(root.join("notes.txt"), "kept").unwrap();
        let saved = temp_root(&format!("{label}-saved")).join("grants.json");
        let mut config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        config.grants_file = Some(saved.clone());
        let inner = Inner {
            config,
            approval: Arc::new(DenyAllApprovalUi),
            instance_label: "test-instance".into(),
            effect_lock: Mutex::new(()),
            grants_file_lock: Mutex::new(()),
            memory_limits: Mutex::new(None),
            native: None,
            features: CONTRACT_FEATURES
                .iter()
                .map(|item| (*item).to_string())
                .collect(),
            blocked_ports: Mutex::new(Vec::new()),
            state: Mutex::new(State {
                stopped: false,
                thread: None,
                grants: HashMap::from([(
                    "grant-poll".into(),
                    LocalGrant {
                        id: "grant-poll".into(),
                        bot_id: "bot-a".into(),
                        actor_id: "actor".into(),
                        bot_name: Some("Research Bot".into()),
                        root: root.clone(),
                        revoked: false,
                        suspended: false,
                        cache_volume: cache_volume_for("grant-poll"),
                    },
                )]),
                restore_sent: false,
                running: HashMap::new(),
                completed: HashSet::new(),
                canceled_operations: HashSet::new(),
                active_by_operation: HashSet::new(),
                active_by_bot: HashMap::new(),
                pending_by_bot: HashMap::new(),
                pending_operations: HashSet::new(),
                background: HashMap::new(),
                undos: HashMap::new(),
                vanished: Vec::new(),
            }),
        };
        (
            HostAccess {
                inner: Arc::new(inner),
            },
            root,
            saved,
        )
    }

    fn operation(kind: &str, grant_id: &str) -> DesktopOperation {
        serde_json::from_value(serde_json::json!({
            "operationId": "op-665",
            "kind": kind,
            "botId": "bot-a",
            "actorId": "actor",
            "grantId": grant_id,
        }))
        .unwrap()
    }

    #[test]
    fn a_poll_failure_still_refuses_operations_on_the_grant() {
        let (host, root, saved) = host_with_one_grant("host-access-poll-refuses");
        host.inner.revoke_all_and_stop().unwrap();
        let denied = host
            .inner
            .require_grant(&operation("list_files", "grant-poll"))
            .unwrap_err();
        assert!(
            denied.to_string().contains("revoked"),
            "the suspended grant must stay closed for operations: {denied}"
        );
        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(saved.parent().unwrap());
    }

    #[test]
    fn a_person_revocation_keeps_the_grant_out_of_the_file() {
        let (host, root, saved) = host_with_one_grant("host-access-person-revokes");
        host.inner
            .cancel_or_stop(&operation("cancel", "grant-poll"))
            .unwrap();
        host.stop_with_machine_stopped();
        let kept = fs::read_to_string(&saved).unwrap();
        assert!(
            !kept.contains("grant-poll"),
            "a folder the person removed must not come back: {kept}"
        );
        assert!(host.grant_root("grant-poll").is_none());
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(saved.parent().unwrap());
    }

    #[test]
    fn a_cancel_with_a_target_does_not_revoke_the_folder() {
        let root = canonical(&temp_root("host-access-cancel-target")).unwrap();
        let config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        let host = HostAccess::start_with_approval(config, Arc::new(DenyAllApprovalUi)).unwrap();
        let grant = LocalGrant {
            id: "cancel-grant".into(),
            bot_id: "bot-cancel".into(),
            actor_id: "actor-cancel".into(),
            bot_name: None,
            root: root.clone(),
            revoked: false,
            suspended: false,
            cache_volume: cache_volume_for("cancel-grant"),
        };
        host.inner
            .state
            .lock()
            .unwrap()
            .grants
            .insert(grant.id.clone(), grant);
        fs::write(root.join("keep.txt"), "keep").unwrap();

        let cancel = |id: &str, target: Option<&str>| DesktopOperation {
            operation_id: id.into(),
            kind: HostOperationKind::Cancel,
            bot_id: "bot-cancel".into(),
            actor_id: "actor-cancel".into(),
            bot_name: None,
            grant_id: Some("cancel-grant".into()),
            target_operation_id: target.map(str::to_string),
            relative_path: None,
            content: None,
            command: None,
            timeout_ms: None,
            background: None,
            start_line: None,
            line_count: None,
            old_text: None,
            new_text: None,
            replace_all: None,
            process_id: None,
            wait_ms: None,
            writable: None,
            write_intent: None,
            conversation_id: None,
            skip_confirmation: None,
            undo_id: None,
            undo_files: None,
            github_access: None,
            github_remote: None,
            command_policy: None,
            access: None,
            destructive_reason: None,
            destructive_kind: None,
            expires_at: None,
            received_at_ms: now_millis(),
        };

        host.inner
            .cancel_or_stop(&cancel("cancel-one", Some("another-operation")))
            .unwrap();
        assert!(root.join("keep.txt").exists());
        assert!(
            !host
                .inner
                .state
                .lock()
                .unwrap()
                .grants
                .get("cancel-grant")
                .unwrap()
                .revoked,
            "an operation cancel must keep the folder"
        );

        host.inner
            .cancel_or_stop(&cancel("cancel-folder", None))
            .unwrap();
        assert!(
            host.inner
                .state
                .lock()
                .unwrap()
                .grants
                .get("cancel-grant")
                .unwrap()
                .revoked,
            "a folder cancel with no target revokes the folder"
        );
        host.stop().unwrap();
        let _ = fs::remove_dir_all(root);
    }

    /// #577: the server has a live row but lost the path (it restarted before the desktop saved
    /// one). It cannot be adopted, and it must not be silently ignored: naming it to the server
    /// ends the stale row, and the person approves the folder again once.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_native_command_runs_goes_to_background_and_is_stopped() {
        let root = canonical(&temp_root("host-access-native")).unwrap();
        let mut config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        config.engine_mode = EngineMode::Native;
        config.native_support = Some(canonical(&temp_root("host-access-native-support")).unwrap());
        let host = HostAccess::start_with_approval(config, Arc::new(DenyAllApprovalUi)).unwrap();
        let grant = LocalGrant {
            id: "native-grant".into(),
            bot_id: "bot-native".into(),
            actor_id: "actor-native".into(),
            bot_name: None,
            root: root.clone(),
            revoked: false,
            suspended: false,
            cache_volume: cache_volume_for("native-grant"),
        };
        host.inner
            .state
            .lock()
            .unwrap()
            .grants
            .insert(grant.id.clone(), grant);

        let operation =
            |id: &str, command: &str, timeout_ms: Option<u64>, background: Option<bool>| {
                DesktopOperation {
                    operation_id: id.into(),
                    kind: HostOperationKind::RunCommand,
                    bot_id: "bot-native".into(),
                    actor_id: "actor-native".into(),
                    bot_name: None,
                    grant_id: Some("native-grant".into()),
                    target_operation_id: None,
                    relative_path: None,
                    content: None,
                    command: Some(command.into()),
                    timeout_ms,
                    background,
                    start_line: None,
                    line_count: None,
                    old_text: None,
                    new_text: None,
                    replace_all: None,
                    process_id: None,
                    wait_ms: None,
                    writable: Some(false),
                    write_intent: Some(false),
                    conversation_id: None,
                    skip_confirmation: Some(true),
                    undo_id: None,
                    undo_files: None,
                    github_access: None,
                    github_remote: None,
                    destructive_reason: None,
                    destructive_kind: None,
                    command_policy: Some("allow".into()),
                    access: None,
                    expires_at: None,
                    received_at_ms: now_millis(),
                }
            };

        let client = Client::new();
        let quick = host
            .inner
            .run_command(&client, &operation("op-quick", "echo NATIVE", None, None))
            .unwrap();
        assert!(quick.output.unwrap_or_default().contains("NATIVE"));

        let file_operation = |id: &str, kind: HostOperationKind, path: &str| DesktopOperation {
            operation_id: id.into(),
            kind,
            bot_id: "bot-native".into(),
            actor_id: "actor-native".into(),
            bot_name: None,
            grant_id: Some("native-grant".into()),
            target_operation_id: None,
            relative_path: Some(path.into()),
            content: None,
            command: None,
            timeout_ms: None,
            background: None,
            start_line: None,
            line_count: None,
            old_text: None,
            new_text: None,
            replace_all: None,
            process_id: None,
            wait_ms: None,
            writable: Some(true),
            write_intent: Some(true),
            conversation_id: None,
            skip_confirmation: Some(true),
            undo_id: None,
            undo_files: None,
            github_access: None,
            github_remote: None,
            destructive_reason: None,
            destructive_kind: None,
            command_policy: Some("allow".into()),
            access: None,
            expires_at: None,
            received_at_ms: now_millis(),
        };
        let mut write = file_operation("op-write", HostOperationKind::WriteFile, "edited.txt");
        write.content = Some("alpha\nbeta\n".into());
        host.inner.write_file(&write).unwrap();
        let mut edit = file_operation("op-edit", HostOperationKind::EditFile, "edited.txt");
        edit.old_text = Some("beta".into());
        edit.new_text = Some("gamma".into());
        host.inner.edit_file(&edit).unwrap();
        // #641: missing snippet must be refused
        let mut missing_edit =
            file_operation("op-edit-missing", HostOperationKind::EditFile, "edited.txt");
        missing_edit.old_text = Some("does-not-exist".into());
        missing_edit.new_text = Some("x".into());
        assert!(host.inner.edit_file(&missing_edit).is_err());
        // #641: ambiguous snippet must be refused unless replaceAll is true
        let mut dup_write = file_operation("op-write-dup", HostOperationKind::WriteFile, "dup.txt");
        dup_write.content = Some("foo\nbar\nfoo\n".into());
        host.inner.write_file(&dup_write).unwrap();
        let mut dup_edit = file_operation("op-edit-dup", HostOperationKind::EditFile, "dup.txt");
        dup_edit.old_text = Some("foo".into());
        dup_edit.new_text = Some("baz".into());
        assert!(host.inner.edit_file(&dup_edit).is_err());
        dup_edit.replace_all = Some(true);
        host.inner.edit_file(&dup_edit).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("dup.txt")).unwrap(),
            "baz\nbar\nbaz\n"
        );
        let mut read = file_operation("op-read", HostOperationKind::ReadFile, "edited.txt");
        read.start_line = Some(2);
        read.line_count = Some(1);
        let read = host.inner.read_file(&read).unwrap();
        assert_eq!(read.output.as_deref(), Some("[lines 2-2 of 2]\ngamma"));
        let admin = file_operation("op-admin", HostOperationKind::WriteFile, ".git/hooks/x");
        let mut admin = admin;
        admin.content = Some("x".into());
        assert!(host.inner.write_file(&admin).is_err());

        let started = host
            .inner
            .run_command(
                &client,
                &operation("op-slow", "sleep 5; echo LATE", Some(150), None),
            )
            .unwrap();
        let json = started.json.expect("moved to background");
        assert_eq!(json["movedToBackground"], true);
        let process_id = json["processId"].as_str().unwrap().to_string();
        let status = host
            .inner
            .command_status(&DesktopOperation {
                operation_id: "op-status".into(),
                kind: HostOperationKind::CommandStatus,
                bot_id: "bot-native".into(),
                actor_id: "actor-native".into(),
                bot_name: None,
                grant_id: Some("native-grant".into()),
                target_operation_id: None,
                relative_path: None,
                content: None,
                command: None,
                timeout_ms: None,
                background: None,
                start_line: None,
                line_count: None,
                old_text: None,
                new_text: None,
                replace_all: None,
                process_id: Some(process_id.clone()),
                wait_ms: Some(100),
                writable: None,
                write_intent: None,
                conversation_id: None,
                skip_confirmation: None,
                undo_id: None,
                undo_files: None,
                github_access: None,
                github_remote: None,
                destructive_reason: None,
                destructive_kind: None,
                command_policy: None,
                access: None,
                expires_at: None,
                received_at_ms: now_millis(),
            })
            .unwrap();
        assert_eq!(status.json.unwrap()["running"], true);
        let stopped = host
            .inner
            .command_stop(&DesktopOperation {
                operation_id: "op-stop".into(),
                kind: HostOperationKind::CommandStop,
                bot_id: "bot-native".into(),
                actor_id: "actor-native".into(),
                bot_name: None,
                grant_id: Some("native-grant".into()),
                target_operation_id: None,
                relative_path: None,
                content: None,
                command: None,
                timeout_ms: None,
                background: None,
                start_line: None,
                line_count: None,
                old_text: None,
                new_text: None,
                replace_all: None,
                process_id: Some(process_id),
                wait_ms: None,
                writable: None,
                write_intent: None,
                conversation_id: None,
                skip_confirmation: None,
                undo_id: None,
                undo_files: None,
                github_access: None,
                github_remote: None,
                destructive_reason: None,
                destructive_kind: None,
                command_policy: None,
                access: None,
                expires_at: None,
                received_at_ms: now_millis(),
            })
            .unwrap();
        assert_eq!(stopped.output.as_deref(), Some("Stopped."));
        host.stop().unwrap();
        let _ = fs::remove_dir_all(root);
    }

    /*
     * #682: a background command that had already ended still counted as one of the eight slots,
     * because `command_status` returned the final state without removing the entry. A fake native
     * engine keeps these limit tests deterministic and free of eight real shells.
     */
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[derive(Default)]
    struct FakeNativeEngine {
        next: AtomicUsize,
        processes: Mutex<HashMap<String, FakeNativeProcess>>,
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    struct FakeNativeProcess {
        grant_id: String,
        running: bool,
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    impl FakeNativeEngine {
        fn finish_all(&self) {
            for process in self
                .processes
                .lock()
                .expect("fake processes poisoned")
                .values_mut()
            {
                process.running = false;
            }
        }

        fn running_count(&self) -> usize {
            self.processes
                .lock()
                .expect("fake processes poisoned")
                .values()
                .filter(|process| process.running)
                .count()
        }

        fn contains(&self, process_id: &str) -> bool {
            self.processes
                .lock()
                .expect("fake processes poisoned")
                .contains_key(process_id)
        }
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    impl CommandEngine for FakeNativeEngine {
        fn prepare(
            &self,
            request: &CommandRequest,
        ) -> crate::host_engine::EngineResult<PreparedCommand> {
            Ok(PreparedCommand::new(request.grant_id.clone()))
        }

        fn run(&self, prepared: PreparedCommand) -> crate::host_engine::EngineResult<RunOutcome> {
            let grant_id = prepared.take::<String>()?;
            let process_id = format!("fake-proc-{}", self.next.fetch_add(1, Ordering::SeqCst) + 1);
            self.processes
                .lock()
                .expect("fake processes poisoned")
                .insert(
                    process_id.clone(),
                    FakeNativeProcess {
                        grant_id,
                        running: true,
                    },
                );
            Ok(RunOutcome::Background {
                process_id,
                output: String::new(),
            })
        }

        fn status(
            &self,
            process_id: &str,
            _: Duration,
        ) -> crate::host_engine::EngineResult<crate::host_engine::StatusOutcome> {
            let processes = self.processes.lock().expect("fake processes poisoned");
            let process = processes.get(process_id).ok_or_else(|| {
                crate::host_engine::EngineError("That native process is not running here.".into())
            })?;
            Ok(crate::host_engine::StatusOutcome {
                running: process.running,
                exit_code: if process.running { None } else { Some(0) },
                output: String::new(),
            })
        }

        fn stop(&self, process_id: &str) -> crate::host_engine::EngineResult<()> {
            self.processes
                .lock()
                .expect("fake processes poisoned")
                .remove(process_id)
                .map(|_| ())
                .ok_or_else(|| {
                    crate::host_engine::EngineError(
                        "That native process is not running here.".into(),
                    )
                })
        }

        fn stop_all(&self, grant_id: &str) {
            self.processes
                .lock()
                .expect("fake processes poisoned")
                .retain(|_, process| process.grant_id != grant_id);
        }

        fn shutdown(&self) {
            self.processes
                .lock()
                .expect("fake processes poisoned")
                .clear();
        }

        fn features(&self) -> Vec<String> {
            vec!["test".into()]
        }
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn host_with_fake_native(engine: Arc<FakeNativeEngine>) -> (HostAccess, PathBuf, PathBuf) {
        let root = fs::canonicalize(temp_root("host-access-background-native")).unwrap();
        let saved = temp_root("host-access-background-native-saved").join("grants.json");
        let mut config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        config.grants_file = Some(saved.clone());
        let inner = Inner {
            config,
            approval: Arc::new(DenyAllApprovalUi),
            instance_label: "test-instance".into(),
            effect_lock: Mutex::new(()),
            grants_file_lock: Mutex::new(()),
            memory_limits: Mutex::new(None),
            native: Some(engine),
            features: CONTRACT_FEATURES
                .iter()
                .map(|item| (*item).to_string())
                .collect(),
            blocked_ports: Mutex::new(Vec::new()),
            state: Mutex::new(State {
                stopped: false,
                thread: None,
                grants: HashMap::from([(
                    "grant-background".into(),
                    LocalGrant {
                        id: "grant-background".into(),
                        bot_id: "bot-a".into(),
                        actor_id: "actor".into(),
                        bot_name: Some("Research Bot".into()),
                        root: root.clone(),
                        revoked: false,
                        suspended: false,
                        cache_volume: cache_volume_for("grant-background"),
                    },
                )]),
                restore_sent: false,
                running: HashMap::new(),
                completed: HashSet::new(),
                canceled_operations: HashSet::new(),
                active_by_operation: HashSet::new(),
                active_by_bot: HashMap::new(),
                pending_by_bot: HashMap::new(),
                pending_operations: HashSet::new(),
                background: HashMap::new(),
                undos: HashMap::new(),
                vanished: Vec::new(),
            }),
        };
        (
            HostAccess {
                inner: Arc::new(inner),
            },
            root,
            saved,
        )
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn stop_fake_host(host: &HostAccess, root: &Path, saved: &Path) {
        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);
        if let Some(parent) = saved.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn background_operation(id: &str, command: &str) -> DesktopOperation {
        serde_json::from_value(serde_json::json!({
            "operationId": id,
            "kind": "run_command",
            "botId": "bot-a",
            "actorId": "actor",
            "grantId": "grant-background",
            "command": command,
            "background": true,
            "writable": false,
            "skipConfirmation": true,
            "commandPolicy": "allow",
            "receivedAtMs": now_millis(),
        }))
        .unwrap()
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn background_status_operation(id: &str, process_id: &str) -> DesktopOperation {
        serde_json::from_value(serde_json::json!({
            "operationId": id,
            "kind": "command_status",
            "botId": "bot-a",
            "actorId": "actor",
            "grantId": "grant-background",
            "processId": process_id,
            "waitMs": 0,
            "receivedAtMs": now_millis(),
        }))
        .unwrap()
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn background_stop_operation(id: &str, process_id: &str) -> DesktopOperation {
        serde_json::from_value(serde_json::json!({
            "operationId": id,
            "kind": "command_stop",
            "botId": "bot-a",
            "actorId": "actor",
            "grantId": "grant-background",
            "processId": process_id,
            "receivedAtMs": now_millis(),
        }))
        .unwrap()
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn revoke_background_grant_operation(id: &str) -> DesktopOperation {
        serde_json::from_value(serde_json::json!({
            "operationId": id,
            "kind": "cancel",
            "botId": "bot-a",
            "actorId": "actor",
            "grantId": "grant-background",
            "receivedAtMs": now_millis(),
        }))
        .unwrap()
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn a_final_status_frees_the_background_slot() {
        let engine = Arc::new(FakeNativeEngine::default());
        let (host, root, saved) = host_with_fake_native(engine.clone());
        let client = Client::new();
        let mut process_ids = Vec::new();
        for index in 0..MAX_BACKGROUND_PER_BOT {
            let started = host
                .inner
                .run_command(
                    &client,
                    &background_operation(&format!("op-{index}"), "sleep 1"),
                )
                .unwrap();
            process_ids.push(
                started.json.unwrap()["processId"]
                    .as_str()
                    .unwrap()
                    .to_string(),
            );
        }
        assert_eq!(engine.running_count(), MAX_BACKGROUND_PER_BOT);
        engine.finish_all();
        for (index, process_id) in process_ids.iter().enumerate() {
            let status = host
                .inner
                .command_status(&background_status_operation(
                    &format!("status-{index}"),
                    process_id,
                ))
                .unwrap();
            assert_eq!(status.json.unwrap()["running"], false);
        }
        assert!(
            host.inner.state.lock().unwrap().background.is_empty(),
            "the final status must remove every finished command from the slots"
        );
        let ninth = host
            .inner
            .run_command(&client, &background_operation("op-ninth", "sleep 1"))
            .unwrap();
        assert!(ninth.json.unwrap()["processId"].is_string());
        assert_eq!(host.inner.state.lock().unwrap().background.len(), 1);
        stop_fake_host(&host, &root, &saved);
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn a_finished_command_nobody_polled_is_pruned_before_the_limit() {
        let engine = Arc::new(FakeNativeEngine::default());
        let (host, root, saved) = host_with_fake_native(engine.clone());
        let client = Client::new();
        for index in 0..MAX_BACKGROUND_PER_BOT {
            host.inner
                .run_command(
                    &client,
                    &background_operation(&format!("op-{index}"), "sleep 1"),
                )
                .unwrap();
        }
        engine.finish_all();
        assert_eq!(
            host.inner.state.lock().unwrap().background.len(),
            MAX_BACKGROUND_PER_BOT,
            "the test must start with the entries still counted"
        );
        let ninth = host
            .inner
            .run_command(&client, &background_operation("op-ninth", "sleep 1"))
            .unwrap();
        assert!(ninth.json.unwrap()["processId"].is_string());
        assert_eq!(
            host.inner.state.lock().unwrap().background.len(),
            1,
            "starting the ninth command prunes the eight that ended"
        );
        stop_fake_host(&host, &root, &saved);
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn a_finished_command_keeps_its_output_while_a_slot_is_free() {
        let engine = Arc::new(FakeNativeEngine::default());
        let (host, root, saved) = host_with_fake_native(engine.clone());
        let client = Client::new();
        let started = host
            .inner
            .run_command(&client, &background_operation("op-first", "sleep 1"))
            .unwrap();
        let first_id = started.json.unwrap()["processId"]
            .as_str()
            .unwrap()
            .to_string();
        engine.finish_all();
        host.inner
            .run_command(&client, &background_operation("op-second", "sleep 1"))
            .unwrap();
        assert_eq!(
            host.inner.state.lock().unwrap().background.len(),
            2,
            "a free slot must not prune a command the Bot has not polled"
        );
        let status = host
            .inner
            .command_status(&background_status_operation("status-first", &first_id))
            .unwrap();
        assert_eq!(status.json.unwrap()["running"], false);
        assert_eq!(host.inner.state.lock().unwrap().background.len(), 1);
        stop_fake_host(&host, &root, &saved);
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn eight_live_background_commands_still_refuse_the_ninth() {
        let engine = Arc::new(FakeNativeEngine::default());
        let (host, root, saved) = host_with_fake_native(engine.clone());
        let client = Client::new();
        for index in 0..MAX_BACKGROUND_PER_BOT {
            host.inner
                .run_command(
                    &client,
                    &background_operation(&format!("op-{index}"), "sleep 1"),
                )
                .unwrap();
        }
        assert_eq!(engine.running_count(), MAX_BACKGROUND_PER_BOT);
        let denied = match host
            .inner
            .run_command(&client, &background_operation("op-ninth", "sleep 1"))
        {
            Ok(_) => panic!("the ninth live command must be refused"),
            Err(error) => error,
        };
        assert!(
            denied.to_string().contains("8 commands in the background"),
            "the refusal keeps the limit's sentence: {denied}"
        );
        assert_eq!(
            host.inner.state.lock().unwrap().background.len(),
            MAX_BACKGROUND_PER_BOT,
            "a refused command must not add a slot"
        );
        stop_fake_host(&host, &root, &saved);
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn stop_and_revocation_still_end_background_commands() {
        let engine = Arc::new(FakeNativeEngine::default());
        let (host, root, saved) = host_with_fake_native(engine.clone());
        let client = Client::new();
        let started = host
            .inner
            .run_command(&client, &background_operation("op-stop", "sleep 1"))
            .unwrap();
        let stopped_id = started.json.unwrap()["processId"]
            .as_str()
            .unwrap()
            .to_string();
        host.inner
            .command_stop(&background_stop_operation("stop-one", &stopped_id))
            .unwrap();
        assert!(host.inner.state.lock().unwrap().background.is_empty());
        assert!(!engine.contains(&stopped_id), "stop must end the process");

        let started = host
            .inner
            .run_command(&client, &background_operation("op-revoke", "sleep 1"))
            .unwrap();
        let revoked_id = started.json.unwrap()["processId"]
            .as_str()
            .unwrap()
            .to_string();
        host.inner
            .cancel_or_stop(&revoke_background_grant_operation("revoke-grant"))
            .unwrap();
        assert!(host.inner.state.lock().unwrap().background.is_empty());
        assert!(
            !engine.contains(&revoked_id),
            "revocation must end the process"
        );
        assert!(
            host.inner
                .state
                .lock()
                .unwrap()
                .grants
                .get("grant-background")
                .unwrap()
                .revoked,
            "revocation still revokes the folder"
        );
        stop_fake_host(&host, &root, &saved);
    }

    #[test]
    fn the_dynamic_server_port_is_added_to_the_blocked_ports() {
        assert!(blocked_localhost_ports("http://127.0.0.1:61579").contains(&61579));
        assert_eq!(
            blocked_localhost_ports("http://127.0.0.1:3601")
                .iter()
                .filter(|port| **port == 3601)
                .count(),
            1,
            "a default port is not duplicated"
        );
        assert_eq!(
            blocked_localhost_ports("not a url"),
            vec![3601, 3610, 3030, 5432, 5652]
        );
    }

    #[test]
    fn a_live_grant_without_a_path_is_named_to_the_server_instead_of_ignored() {
        let server = RestartingServer::start();
        server.serve_grants(vec![serde_json::json!({
            "grantId": "grant-no-path",
            "botId": "bot-a",
            "actorId": "actor-a",
            "displayName": "Project",
            "root": serde_json::Value::Null,
        })]);
        let saved = temp_root("host-access-no-path-saved").join("grants.json");
        let mut config = HostAccessConfig::new(
            &server.base_url,
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        config.poll_interval = Duration::from_millis(20);
        config.slowest_poll = Duration::from_millis(100);
        config.grants_file = Some(saved);
        let host = HostAccess::start_with_approval(config, Arc::new(DenyAllApprovalUi)).unwrap();

        wait_until("the opening request named it", || {
            server
                .opened()
                .first()
                .and_then(|body| body["grantIds"].as_array())
                .is_some_and(|ids| ids.iter().any(|id| id == "grant-no-path"))
        });
        host.stop_with_machine_stopped();
    }

    #[test]
    fn a_server_that_stays_away_or_will_not_take_the_folders_back_ends_them_and_so_does_stop() {
        // Gone for longer than the grace: the folders end, as they always did.
        let server = RestartingServer::start();
        let (host, root) = polling_broker(&server, Duration::from_millis(150));
        wait_until("the broker polled", || server.asked("/desktop/next") >= 1);
        // A broker may have handed the grant back on its first pass before the server went away;
        // what must not happen is another hand-back after the grace ends the folders.
        let offered_before = server.asked("/desktop/restore");
        server.set_up(false);
        wait_until("the grant ended", || !grant_is_live(&host));
        assert_eq!(server.asked("/desktop/restore"), offered_before);
        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);

        // Back, but refusing the hand-back (another token, or a server without the route).
        let server = RestartingServer::start();
        *server.restore_status.lock().unwrap() = 401;
        let (host, root) = polling_broker(&server, Duration::from_secs(60));
        wait_until("the broker polled", || server.asked("/desktop/next") >= 1);
        restart(&server);
        wait_until("the folders were offered back", || {
            server.asked("/desktop/restore") >= 1
        });
        wait_until("the grant ended", || !grant_is_live(&host));
        host.stop_with_machine_stopped();
        let _ = fs::remove_dir_all(root);

        // Stop while the server is away: the folders end, and nothing is handed back after it.
        let server = RestartingServer::start();
        let (host, root) = polling_broker(&server, Duration::from_secs(60));
        wait_until("the broker polled", || server.asked("/desktop/next") >= 1);
        let offered_before = server.asked("/desktop/restore");
        server.set_up(false);
        let dropped = server.dropped.load(Ordering::SeqCst);
        wait_until("polls went unanswered", || {
            server.dropped.load(Ordering::SeqCst) >= dropped + 2
        });
        host.stop_with_machine_stopped();
        server.set_up(true);
        thread::sleep(Duration::from_millis(200));
        assert!(!grant_is_live(&host));
        assert_eq!(server.asked("/desktop/restore"), offered_before);
        let _ = fs::remove_dir_all(root);
    }

    /*
     * #468 — a refused poll waits longer and longer, and says it once.
     *
     * The Mac logged "poll failed and revoked local leases: … HTTP 401 Unauthorized" once a second
     * from 21/11 to 23/11: 94 thousand lines, ~3 MB a day, and nothing ever changed, because a wrong
     * token is answered the same way until the app restarts. These hold the two halves of the fix:
     * the arithmetic, and that a server refusing every poll is asked far less often than one that
     * just has nothing to say.
     */
    #[test]
    fn a_refused_poll_waits_longer_and_longer_up_to_a_minute() {
        let interval = Duration::from_secs(1);
        assert_eq!(
            backoff(interval, 1),
            interval,
            "the first retry is the poll interval"
        );
        assert_eq!(backoff(interval, 2), Duration::from_secs(2));
        assert_eq!(backoff(interval, 3), Duration::from_secs(4));
        assert_eq!(backoff(interval, 4), Duration::from_secs(8));
        assert_eq!(
            backoff(interval, 7),
            Duration::from_secs(60),
            "doubling stops at the cap"
        );
        assert_eq!(
            backoff(interval, 200),
            Duration::from_secs(60),
            "and stays there"
        );
        // A test with a tiny interval is not made to wait a minute for its second poll.
        assert_eq!(
            backoff(Duration::from_millis(20), 2),
            Duration::from_millis(40)
        );
    }

    #[test]
    fn a_server_that_refuses_every_poll_is_asked_far_more_slowly() {
        let server = RestartingServer::start();
        server.refuse_polls(true);
        let (host, root) = polling_broker(&server, Duration::from_secs(60));
        // A second with a 20 ms interval would be ~50 polls; the backing-off one is a handful.
        thread::sleep(Duration::from_millis(600));
        let refused_polls = server.asked("/desktop/next");
        assert!(
            refused_polls >= 2,
            "the broker gave up instead of trying again: {refused_polls}"
        );
        assert!(
            refused_polls < 12,
            "a refusing server was asked {refused_polls} times in 600 ms — the wait is not growing"
        );
        // And it stops asking altogether once Stop is pressed, as before.
        host.stop_with_machine_stopped();
        let before = server.asked("/desktop/next");
        thread::sleep(Duration::from_millis(250));
        assert_eq!(server.asked("/desktop/next"), before);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_refusal_says_what_it_costs_the_person_the_first_time() {
        assert!(said_once(&Some(401)).contains("stopped and started again"));
        assert!(said_once(&Some(403)).contains("stopped and started again"));
        assert!(said_once(&Some(404)).contains("no local folder access"));
        assert!(said_once(&Some(503)).contains("no local folder access"));
        // A status nobody named is still a refusal worth logging, just without a guess at why.
        assert_eq!(said_once(&Some(500)), "");
        assert_eq!(said_once(&None), "");
        // And the status is read out of what the poll said, not guessed from the wording.
        assert_eq!(
            answered_status(&ServerFailure::Answered(
                "Host operation poll failed with HTTP 401 Authorization required".into()
            )),
            Some(401)
        );
        assert_eq!(
            answered_status(&ServerFailure::NoAnswer(
                "Could not poll host operation: connection refused".into()
            )),
            None
        );
    }

    #[test]
    fn ordinary_child_folder_under_home_is_allowed_but_home_itself_is_not() {
        let Some(home) = home_dir() else {
            return;
        };
        let child = home.join(format!("openbot-host-access-{}", std::process::id()));
        fs::create_dir_all(&child).unwrap();
        assert!(validate_grant_root(&child, &[]).is_ok());
        assert!(validate_grant_root(&home, &[]).is_err());
        fs::remove_dir_all(child).unwrap();
    }

    #[test]
    fn container_paths_are_posix_even_for_windows_style_components() {
        assert_eq!(
            container_path(Path::new("nested/file.txt")),
            "/approved/nested/file.txt"
        );
        let expected = if cfg!(windows) {
            "/approved/nested/file.txt"
        } else {
            "/approved/nested\\file.txt"
        };
        assert_eq!(container_path(Path::new("nested\\file.txt")), expected);
    }

    #[test]
    fn bounded_reader_keeps_the_head_and_tail_instead_of_failing() {
        let data = (0..DEFAULT_OUTPUT_LIMIT + 1000)
            .map(|index| b'a' + (index % 26) as u8)
            .collect::<Vec<_>>();
        let output = read_capped(std::io::Cursor::new(data), 128).unwrap();
        let text = String::from_utf8_lossy(&output);
        assert!(text.contains("output truncated"));
        assert!(text.starts_with("abcdefghijklmnopqrstuvwxyz"));
        assert!(text.len() > 128);
    }

    /*
     * #147: o servidor marca o comando e manda o motivo; o desktop precisa LER esse campo para poder
     * mandar os arquivos para a Lixeira. O JSON do poll é camelCase, como o resto da operação.
     */
    #[test]
    fn a_destructive_operation_arrives_with_its_reason() {
        let operation: DesktopOperation = serde_json::from_str(
            r#"{
                "operationId": "op-1",
                "kind": "run_command",
                "botId": "bot",
                "actorId": "person",
                "grantId": "grant",
                "command": "rm -rf build",
                "destructiveReason": "Apaga arquivos fora da pasta de trabalho."
            }"#,
        )
        .expect("the operation parses");
        assert_eq!(
            operation.destructive_reason.as_deref(),
            Some("Apaga arquivos fora da pasta de trabalho.")
        );
    }

    #[test]
    fn an_ordinary_operation_has_no_destructive_reason() {
        let operation: DesktopOperation = serde_json::from_str(
            r#"{
                "operationId": "op-2",
                "kind": "run_command",
                "botId": "bot",
                "actorId": "person",
                "grantId": "grant",
                "command": "ls"
            }"#,
        )
        .expect("the operation parses");
        assert_eq!(operation.destructive_reason, None);
    }

    #[test]
    fn an_operation_carries_the_servers_github_verdict() {
        let attached: DesktopOperation = serde_json::from_str(
            r#"{
                "operationId": "op-3",
                "kind": "run_command",
                "botId": "bot",
                "actorId": "person",
                "grantId": "grant",
                "command": "gh issue list",
                "githubAccess": "attached"
            }"#,
        )
        .expect("the operation parses");
        assert_eq!(attached.github_access.as_deref(), Some("attached"));

        let ordinary: DesktopOperation = serde_json::from_str(
            r#"{
                "operationId": "op-4",
                "kind": "run_command",
                "botId": "bot",
                "actorId": "person",
                "grantId": "grant",
                "command": "ls"
            }"#,
        )
        .expect("the operation parses");
        assert_eq!(ordinary.github_access, None);
    }

    #[test]
    fn public_errors_do_not_leak_host_paths_or_engine_stderr() {
        let raw = HostAccessError::Runtime("docker: /Users/example/secret failed".into());
        let said = public_error_message(&raw);
        assert!(!said.contains("/Users/example"));
        let raw = HostAccessError::Denied("Host path /Users/example/.ssh is unavailable".into());
        let said = public_error_message(&raw);
        assert!(!said.contains("/Users/example"));
    }

    #[test]
    fn the_memory_stop_is_said_in_plain_words() {
        let raw = HostAccessError::Runtime(MEMORY_SENTENCE.into());
        assert_eq!(public_error_message(&raw), MEMORY_SENTENCE);
        assert_eq!(
            MEMORY_SENTENCE,
            "The command was stopped because it ran out of memory."
        );
    }

    /*
     * The live sandbox test caught this: a command its memory limit killed after 0.4 s was told it
     * had run for more than 30 s. Docker on cgroup v2 reports `OOMKilled` false for some of the
     * commands its memory limit kills, and exit 137 was read as the time limit's kill. The time
     * limit stops a command only once it has run that long, so a 137 or 124 before then is never
     * the time limit. Codes and timings are the ones measured there.
     */
    #[test]
    fn a_kill_before_the_time_limit_is_the_memory_limit_and_never_the_time_limit() {
        let mut config = HostAccessConfig::new(
            "http://127.0.0.1:3001",
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        config.memory = "32m".into();
        let said = |exit_code, oom_killed, ran_for| {
            stopped_by_sandbox(exit_code, oom_killed, ran_for, config.operation_timeout)
                .map(|stopped| stopped.to_string())
        };
        let memory = Some(MEMORY_SENTENCE.to_owned());
        let time = Some("Host operation timed out and was stopped.".to_owned());
        let soon = Duration::from_millis(400);
        let late = config.operation_timeout + Duration::from_secs(1);

        // Killed by its memory limit, with the flag and without it.
        assert_eq!(said(137, true, soon), memory);
        assert_eq!(said(137, false, soon), memory);
        // Stopped by its time limit: TERM was enough, or it took the KILL after it.
        assert_eq!(said(124, false, late), time);
        assert_eq!(said(137, false, late), time);
        // A 124 of the command's own, before the limit, is its exit code and not the sandbox's.
        assert_eq!(said(124, false, soon), None);
        assert_eq!(said(1, false, soon), None);
        assert_eq!(said(0, false, soon), None);
    }
    #[test]
    fn only_the_servers_full_access_value_leaves_the_sandbox() {
        assert_eq!(native_access_value(None), Access::Workspace);
        assert_eq!(native_access_value(Some("workspace")), Access::Workspace);
        assert_eq!(native_access_value(Some("escalate")), Access::Workspace);
        assert_eq!(native_access_value(Some("full")), Access::Full);
    }

    /*
     * Ported from CopilotKit/OpenBot, #2663 (MIT): the folder broker long-polls, so an idle desktop
     * asks about twice a minute rather than every second, and an older server is asked less and
     * less often instead of the client spinning on answers that came back at once.
     */

    /// The operations a `LongPollServer` has queued for the desktop, and the asks and results it
    /// has seen.
    #[derive(Default)]
    struct LongPollState {
        queued: std::collections::VecDeque<String>,
        asks: usize,
        results: Vec<(Instant, String)>,
    }

    /**
    A local server as the real one answers the desktop's ask for the next operation (`long_poll`).
    `holds` is a server that knows the long poll: it holds an ask with `wait` until an operation is
    queued or the wait is over, says so in its header, and leases an operation only to an ask still
    there (it looks whether the desktop hung up first). Otherwise it is an older server: it answers
    every ask at once, empty, and says nothing. Each connection on a thread of its own, as a held ask
    holds one.
    */
    struct LongPollServer {
        base_url: String,
        state: Arc<(Mutex<LongPollState>, std::sync::Condvar)>,
        done: Arc<std::sync::atomic::AtomicBool>,
        thread: Option<JoinHandle<()>>,
    }

    impl LongPollServer {
        fn start(holds: bool) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let state = Arc::new((
                Mutex::new(LongPollState::default()),
                std::sync::Condvar::new(),
            ));
            let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let (worker_state, worker_done) = (state.clone(), done.clone());
            let thread = thread::spawn(move || loop {
                let stream = match listener.accept() {
                    Ok((stream, _)) => stream,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        if worker_done.load(Ordering::SeqCst) {
                            return;
                        }
                        thread::sleep(Duration::from_millis(5));
                        continue;
                    }
                    Err(_) => return,
                };
                let state = worker_state.clone();
                thread::spawn(move || Self::answer(stream, &state, holds));
            });
            Self {
                base_url,
                state,
                done,
                thread: Some(thread),
            }
        }

        fn answer(
            mut stream: std::net::TcpStream,
            state: &(Mutex<LongPollState>, std::sync::Condvar),
            holds: bool,
        ) {
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut request_line = String::new();
            if reader.read_line(&mut request_line).is_err() {
                return;
            }
            let target = request_line
                .split_whitespace()
                .nth(1)
                .unwrap_or_default()
                .to_string();
            let (path, query) = target.split_once('?').unwrap_or((&target, ""));
            let mut content_length = 0_usize;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() || line.trim_end().is_empty() {
                    break;
                }
                if let Some((name, value)) = line.trim_end().split_once(':') {
                    if name.eq_ignore_ascii_case("content-length") {
                        content_length = value.trim().parse().unwrap();
                    }
                }
            }
            let mut body = vec![0_u8; content_length];
            if reader.read_exact(&mut body).is_err() {
                return;
            }
            let (lock, wake) = state;
            let (status, header, answer) = if path.ends_with("/desktop/next") {
                let wait = query
                    .split('&')
                    .find_map(|pair| pair.strip_prefix("wait="))
                    .and_then(|seconds| seconds.parse::<f64>().ok())
                    .filter(|_| holds)
                    .map(|seconds| Duration::from_secs_f64(seconds.min(25.0)));
                let deadline = Instant::now() + wait.unwrap_or_default();
                let mut held = lock.lock().unwrap();
                held.asks += 1;
                loop {
                    if !held.queued.is_empty() {
                        // Leased only to a desktop still there to be answered.
                        stream.set_nonblocking(true).unwrap();
                        let gone = matches!(stream.peek(&mut [0_u8; 1]), Ok(0));
                        stream.set_nonblocking(false).unwrap();
                        if gone {
                            return;
                        }
                        break;
                    }
                    let left = deadline.saturating_duration_since(Instant::now());
                    if left.is_zero() {
                        break;
                    }
                    held = wake
                        .wait_timeout(held, left.min(Duration::from_millis(50)))
                        .unwrap()
                        .0;
                }
                let operations = held.queued.pop_front().into_iter().collect::<Vec<_>>();
                let header = if wait.is_some() {
                    "OpenBot-Long-Poll: 25\r\n"
                } else {
                    ""
                };
                (
                    200,
                    header,
                    format!(
                        r#"{{"operations":[{}],"leaseMs":15000}}"#,
                        operations.join(",")
                    ),
                )
            } else if path.ends_with("/desktop/result") {
                lock.lock()
                    .unwrap()
                    .results
                    .push((Instant::now(), String::from_utf8(body).unwrap()));
                (200, "", r#"{"ok":true}"#.to_string())
            } else {
                (404, "", "{}".to_string())
            };
            let _ = write!(
                stream,
                "HTTP/1.1 {status} Answer\r\nContent-Type: application/json\r\n{header}Content-Length: {}\r\nConnection: close\r\n\r\n{answer}",
                answer.len()
            );
        }

        /// Queues `operation` for the desktop, as a Bot or a person asking for something does.
        fn queue(&self, operation: &str) -> Instant {
            let (lock, wake) = &*self.state;
            lock.lock().unwrap().queued.push_back(operation.to_string());
            wake.notify_all();
            Instant::now()
        }

        fn asks(&self) -> usize {
            self.state.0.lock().unwrap().asks
        }

        fn queued(&self) -> usize {
            self.state.0.lock().unwrap().queued.len()
        }

        fn results(&self) -> Vec<(Instant, String)> {
            self.state.0.lock().unwrap().results.clone()
        }
    }

    impl Drop for LongPollServer {
        fn drop(&mut self) {
            self.done.store(true, Ordering::SeqCst);
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    /// A cancel for an operation that is not running here: answered at once, with nothing to show.
    const A_CANCEL: &str = r#"{"operationId":"cancel-1","targetOperationId":"gone","kind":"cancel","botId":"bot-a","actorId":"actor"}"#;

    fn broker_against(
        server: &LongPollServer,
        configure: impl FnOnce(&mut HostAccessConfig),
    ) -> HostAccess {
        let mut config = HostAccessConfig::new(
            &server.base_url,
            "token",
            Address::new(Engine::Docker, None),
            DEFAULT_IMAGE,
            vec![],
        );
        configure(&mut config);
        HostAccess::start_with_approval(config, Arc::new(DenyAllApprovalUi)).unwrap()
    }

    /*
     * An idle desktop asked its server for the next operation every second, all day: 86,400
     * requests, each waking the engine's virtual machine. Against a server that holds the ask, it
     * asks once a wait (25 s), and an operation queued in the middle of one still arrives at once.
     */
    #[test]
    fn an_idle_desktop_asks_once_a_wait_and_new_work_still_arrives_at_once() {
        let server = LongPollServer::start(true);
        let host = broker_against(&server, |_| {});
        thread::sleep(Duration::from_millis(3_200));
        // Every second, this would be three or four asks by now.
        assert_eq!(server.asks(), 1, "asked {} times while idle", server.asks());

        let queued_at = server.queue(A_CANCEL);
        wait_until("the operation was answered", || {
            !server.results().is_empty()
        });
        let (answered_at, result) = server.results().remove(0);
        assert!(result.contains(r#""operationId":"cancel-1""#), "{result}");
        let took = answered_at.duration_since(queued_at);
        assert!(took < Duration::from_millis(700), "took {took:?}");
        // And it is asking again, held, for the next one.
        wait_until("it asked again", || server.asks() >= 2);
        host.stop_with_machine_stopped();
    }

    /// A server older than the long poll answers every ask at once, empty: the desktop asks it
    /// less and less often, never in a spin, rather than at its first pace for ever.
    #[test]
    fn an_older_server_that_answers_at_once_is_asked_less_and_less_often() {
        let server = LongPollServer::start(false);
        let host = broker_against(&server, |config| {
            config.poll_interval = Duration::from_millis(20);
        });
        thread::sleep(Duration::from_millis(1_200));
        let asks = server.asks();
        // At a steady 20 ms this would be some sixty asks.
        assert!((3..=12).contains(&asks), "asked {asks} times in 1.2 s");
        // And new work still reaches it, at its slower pace.
        server.queue(A_CANCEL);
        wait_until("the operation was answered", || {
            !server.results().is_empty()
        });
        host.stop_with_machine_stopped();
    }

    /// Stop hangs up on a held ask, so an operation queued after it stays with the server for
    /// whoever asks next, rather than handed to a broker that has stopped and refused there.
    #[test]
    fn stop_hangs_up_on_a_held_ask_and_leaves_new_work_with_the_server() {
        let server = LongPollServer::start(true);
        let host = broker_against(&server, |config| {
            config.poll_interval = Duration::from_millis(20);
        });
        wait_until("the desktop asked", || server.asks() >= 1);
        thread::sleep(Duration::from_millis(100));
        host.stop_with_machine_stopped();
        thread::sleep(Duration::from_millis(200));
        server.queue(A_CANCEL);
        thread::sleep(Duration::from_millis(300));
        assert_eq!(server.queued(), 1, "the stopped desktop took the operation");
        assert!(server.results().is_empty(), "{:?}", server.results());
        assert_eq!(server.asks(), 1);
    }
}
