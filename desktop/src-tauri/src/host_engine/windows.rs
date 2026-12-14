//! Native Windows command engine.
//!
//! The command runs as a separate local account (`TurnoSandbox`), created once by the app's own
//! elevated `--turno-sandbox-setup` launch. That identity is the system's protection: it can read
//! the person's tools (the setup grants `.bun`, `.cargo`, npm and friends), can write only the
//! granted folder and its own cache, and cannot read the person's profile, Credential Manager or
//! browser data. The server's classifier and the person's approval are still the first barrier.
//!
//! Background commands own a Job Object with `KILL_ON_JOB_CLOSE`, so Stop, revocation, leaving the
//! app or a crash kills the whole tree, including a `setsid`-style escape. A command that outlives
//! its foreground time is moved to the background, not killed; a GitHub-token command is the one
//! exception and is stopped at the limit, as on macOS.
//!
//! Output goes to a per-command log file (the sandbox account writes it, the person reads it), so
//! the process needs no inherited pipes; status reads the last 32 KiB. The token, when there is one,
//! travels through a named pipe read by the app's own `--turno-git-askpass` mode, never the
//! environment.

use std::collections::HashMap;
use std::ffi::c_void;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_PIPE_CONNECTED, HANDLE};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SetSecurityInfo, SDDL_REVISION_1,
    SE_WINDOW_OBJECT,
};
use windows_sys::Win32::Security::{
    GetSecurityDescriptorDacl, GetTokenInformation, TokenLogonSid, SECURITY_ATTRIBUTES,
    TOKEN_GROUPS, TOKEN_QUERY,
};
use windows_sys::Win32::Storage::FileSystem::{
    ReadFile, WriteFile, FILE_SHARE_READ, FILE_SHARE_WRITE, PIPE_ACCESS_OUTBOUND,
};
use windows_sys::Win32::System::JobObjects::{
    CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
    TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_READMODE_BYTE, PIPE_TYPE_BYTE,
    PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};
use windows_sys::Win32::System::StationsAndDesktops::{
    CloseDesktop, CreateDesktopW, GetProcessWindowStation, GetUserObjectInformationW, UOI_NAME,
};
use windows_sys::Win32::System::SystemServices::SE_GROUP_LOGON_ID;
use windows_sys::Win32::System::Threading::OpenProcessToken;
use windows_sys::Win32::System::Threading::INFINITE;
use windows_sys::Win32::System::Threading::{
    CreateProcessW, CreateProcessWithLogonW, GetExitCodeProcess, ResumeThread, WaitForSingleObject,
    CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
    LOGON_WITH_PROFILE, PROCESS_INFORMATION, STARTUPINFOW,
};
use windows_sys::Win32::UI::Shell::{
    IsUserAnAdmin, ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

use super::{
    Access, CommandEngine, CommandRequest, EngineError, EngineResult, PreparedCommand, RunOutcome,
    StatusOutcome,
};

#[path = "windows_firewall.rs"]
mod firewall;
#[path = "windows_wfp.rs"]
mod wfp;

/// `DESKTOP_ALL_ACCESS`, the value `windows-sys` does not export.
const DESKTOP_ALL_ACCESS: u32 = 0x000F_01FF;

const OUTPUT_LIMIT: usize = 64 * 1024;
const STATUS_LIMIT: usize = 32 * 1024;
const STATUS_WAIT_LIMIT: Duration = Duration::from_secs(30);
const CREATE_NO_WINDOW_FLAG: u32 = CREATE_NO_WINDOW;
const INFINITE_WAIT: u32 = INFINITE;

/// The two Win32 errors that mean the person declined the UAC prompt: `ERROR_CANCELLED` (1223)
/// and `ERROR_ACCESS_DENIED` (5, the service/session has no interactive consent).
fn setup_error_is_declined(error: u32) -> bool {
    error == 1223 || error == 5
}

/// Start this same executable elevated with `parameters`, wait for it, and report the Win32 error
/// when the person declines or the launch fails.
fn elevate_self(parameters: &str) -> Result<(), u32> {
    let exe = std::env::current_exe().map_err(|_| 5u32)?;
    let file = wide(exe.to_string_lossy().as_ref());
    let parameters = wide(parameters);
    let verb = wide("runas");
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS,
        hwnd: std::ptr::null_mut(),
        lpVerb: verb.as_ptr(),
        lpFile: file.as_ptr(),
        lpParameters: parameters.as_ptr(),
        lpDirectory: std::ptr::null(),
        nShow: SW_HIDE as i32,
        hInstApp: std::ptr::null_mut(),
        lpIDList: std::ptr::null_mut(),
        lpClass: std::ptr::null(),
        hkeyClass: std::ptr::null_mut(),
        dwHotKey: 0,
        Anonymous: windows_sys::Win32::UI::Shell::SHELLEXECUTEINFOW_0 {
            hIcon: std::ptr::null_mut(),
        },
        hProcess: std::ptr::null_mut(),
    };
    let ok = unsafe { ShellExecuteExW(&mut info) };
    if ok == 0 {
        return Err(unsafe { GetLastError() });
    }
    if !info.hProcess.is_null() {
        unsafe {
            WaitForSingleObject(info.hProcess, 600_000);
            CloseHandle(info.hProcess);
        }
    }
    Ok(())
}

/// A command the sandbox account can run. The host only passes it back to [`WindowsEngine::run`].
pub struct WindowsPrepared {
    command_line: String,
    cwd: PathBuf,
    env: Vec<(String, String)>,
    timeout: Duration,
    background: bool,
    github_token: Option<String>,
    grant_id: String,
    process_id: String,
    log_path: PathBuf,
    /// The per-command token pipe, created only after the process has its own logon session.
    token_pipe: Option<(String, String)>,
    /// The server's blocked localhost ports; the elevated setup installs the WFP filters.
    blocked_ports: Vec<u16>,
    /// Full access: the person's own token, no sandbox account or desktop.
    full: bool,
}

struct NativeProcess {
    job: usize,
    process: usize,
    grant_id: String,
    running: bool,
    exit_code: Option<i32>,
    finished_at: Option<Instant>,
    log_path: PathBuf,
    desktop: usize,
}

impl Drop for NativeProcess {
    fn drop(&mut self) {
        unsafe {
            if self.process != 0 {
                CloseHandle(self.process as HANDLE);
                self.process = 0;
            }
            if self.job != 0 {
                // KILL_ON_JOB_CLOSE means closing the last handle kills anything still alive.
                CloseHandle(self.job as HANDLE);
                self.job = 0;
            }
            if self.desktop != 0 {
                CloseDesktop(self.desktop as *mut c_void);
                self.desktop = 0;
            }
        }
    }
}

pub struct WindowsEngine {
    processes: Mutex<HashMap<String, Arc<Mutex<NativeProcess>>>>,
    setup: Mutex<Option<setup::SandboxCredential>>,
    declined: AtomicBool,
    shell: Shell,
    person_home: PathBuf,
    git_name: String,
    git_email: String,
    /// Grant roots seen here, so revoking a grant can remove the sandbox ACEs.
    grants: Mutex<HashMap<String, PathBuf>>,
    /// How many times this engine asked for elevation; a Full command must leave it at zero.
    setup_attempts: std::sync::atomic::AtomicUsize,
}

#[derive(Clone, Debug)]
enum Shell {
    Bash(PathBuf),
    PowerShell(PathBuf),
}

impl WindowsEngine {
    pub fn new() -> EngineResult<Self> {
        if std::env::var_os("USERPROFILE").is_none() {
            return Err(EngineError("USERPROFILE is not set.".into()));
        }
        let shell = find_shell().ok_or_else(|| {
            EngineError("No Git Bash or PowerShell was found for the host engine.".into())
        })?;
        let person_home = std::env::var_os("USERPROFILE")
            .map(PathBuf::from)
            .unwrap_or_default();
        let (git_name, git_email) = person_git_identity();
        Ok(Self {
            processes: Mutex::new(HashMap::new()),
            setup: Mutex::new(None),
            declined: AtomicBool::new(false),
            shell,
            person_home,
            git_name,
            git_email,
            grants: Mutex::new(HashMap::new()),
            setup_attempts: std::sync::atomic::AtomicUsize::new(0),
        })
    }

    fn credential(&self, ports: &[u16]) -> EngineResult<setup::SandboxCredential> {
        if let Some(found) = self.setup.lock().expect("sandbox setup poisoned").clone() {
            if ports.iter().all(|port| found.ports.contains(port)) {
                return Ok(found);
            }
        }
        if let Some(found) = setup::load() {
            if ports.iter().all(|port| found.ports.contains(port)) {
                *self.setup.lock().expect("sandbox setup poisoned") = Some(found.clone());
                return Ok(found);
            }
        }
        if self.declined.load(Ordering::SeqCst) {
            return Err(EngineError(
                "The Windows sandbox setup was declined; the container is used instead.".into(),
            ));
        }
        self.run_setup(ports)?;
        let found = setup::load()
            .ok_or_else(|| EngineError("The Windows sandbox setup did not complete.".into()))?;
        *self.setup.lock().expect("sandbox setup poisoned") = Some(found.clone());
        Ok(found)
    }

    fn run_setup(&self, ports: &[u16]) -> EngineResult<()> {
        self.setup_attempts
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let ports = ports
            .iter()
            .map(u16::to_string)
            .collect::<Vec<_>>()
            .join(",");
        match elevate_self(&format!("--turno-sandbox-setup {ports}")) {
            Ok(()) => Ok(()),
            Err(error) if setup_error_is_declined(error) => {
                self.declined.store(true, Ordering::SeqCst);
                Err(EngineError(
                    "The person declined the Windows sandbox setup.".into(),
                ))
            }
            Err(error) => Err(EngineError(format!(
                "Could not start the Windows sandbox setup (error {error})."
            ))),
        }
    }

    fn grant_root(&self, grant_id: &str) -> PathBuf {
        setup::engine_root().join(safe_component(grant_id))
    }

    /// Full access still writes its script and log under the app's per-bundle folder, but adds no
    /// ACL and never touches the setup account.
    fn prepare_full_directories(&self, request: &CommandRequest) -> EngineResult<PathBuf> {
        let root = self.grant_root(&request.grant_id);
        let runs = root.join("runs");
        fs::create_dir_all(&runs)
            .map_err(|error| EngineError(format!("create {}: {error}", runs.display())))?;
        Ok(root)
    }

    fn prepare_directories(&self, request: &CommandRequest, sid: &str) -> EngineResult<PathBuf> {
        let root = self.grant_root(&request.grant_id);
        let cache = root.clone();
        let temp = setup::engine_root()
            .parent()
            .map(|turno| turno.join("host-tmp"))
            .unwrap_or_else(|| root.clone())
            .join(safe_component(&request.grant_id));
        let runs = root.join("runs");
        for directory in [
            cache.join("bun"),
            cache.join("npm"),
            cache.join("pip"),
            cache.join("xdg"),
            cache.join("cargo"),
            temp.clone(),
            runs.clone(),
            root.join("home"),
            root.join("home").join("AppData").join("Roaming"),
            root.join("home").join("AppData").join("Local"),
        ] {
            fs::create_dir_all(&directory)
                .map_err(|error| EngineError(format!("create {}: {error}", directory.display())))?;
        }
        // The app owns this tree; the sandbox account gets modify so it can write caches, scripts
        // and logs. The person keeps full control and can delete what the sandbox creates.
        let _ = setup::grant(&root, sid, "(OI)(CI)M");
        let _ = setup::grant(&temp, sid, "(OI)(CI)M");
        if let Some(parent) = temp.parent() {
            let _ = setup::grant(parent, sid, "(RX)");
        }
        if let Some(parent) = root.parent().and_then(Path::parent) {
            // `%LOCALAPPDATA%\Turno`: traverse to the two sandbox folders without reading the
            // app's own files (those keep their explicit deny ACEs).
            let _ = setup::grant(parent, sid, "(RX)");
        }
        // The writable ACL and the `.git` guard belong to the granted root, never to whichever
        // subfolder the command runs in (#642 addendum).
        if request.writable {
            let _ = setup::grant(&request.grant_root, sid, "(OI)(CI)M");
            for part in ["hooks", "config", "info"] {
                let path = request.grant_root.join(".git").join(part);
                if path.exists() {
                    let _ = setup::deny_write(&path, sid);
                }
            }
        } else {
            let _ = setup::grant(&request.grant_root, sid, "(OI)(CI)RX");
        }
        // The person's own OpenBot checkout is not readable unless it is the folder being granted.
        let openbot = self.person_home.join("OpenBot");
        if openbot.is_dir()
            && !request.grant_root.starts_with(&openbot)
            && !openbot.starts_with(&request.grant_root)
        {
            let _ = setup::deny_read(&openbot, sid);
        }
        // A per-grant git identity, only name and e-mail: no person's global config is read or
        // planted, and two grants do not share an identity file.
        let gitconfig = root.join(".gitconfig");
        let _ = fs::write(
            &gitconfig,
            format!(
                "[user]\n\tname = {}\n\temail = {}\n",
                self.git_name, self.git_email
            ),
        );
        let _ = setup::make_read_only(&gitconfig, sid);
        Ok(root)
    }

    fn askpass_path(&self, sid: Option<&str>) -> EngineResult<PathBuf> {
        let bin = setup::engine_root().join(".bin");
        fs::create_dir_all(&bin)
            .map_err(|error| EngineError(format!("create {}: {error}", bin.display())))?;
        let helper = bin.join("turno-git-askpass.exe");
        if helper.is_file() {
            return Ok(helper);
        }
        let current = std::env::current_exe()
            .map_err(|error| EngineError(format!("current executable: {error}")))?;
        // A hard link is the same file under the helper's name, no copy and no extra install step.
        if fs::hard_link(&current, &helper).is_err() {
            fs::copy(&current, &helper)
                .map_err(|error| EngineError(format!("copy the askpass helper: {error}")))?;
        }
        // A hard link keeps the source file's ACL; the sandbox account needs execute on it. Full
        // runs as the person, who already owns the helper.
        if let Some(sid) = sid {
            let _ = setup::grant(&helper, sid, "(RX)");
        }
        Ok(helper)
    }

    fn start_askpass_pipe(
        &self,
        pipe_name: &str,
        token: &str,
        logon_sid: &str,
    ) -> EngineResult<()> {
        let full = format!(r"\\.\pipe\{pipe_name}");
        let full_w = wide(&full);
        // SYSTEM and Administrators keep full control; only the command's own logon session (the
        // logon SID is unique per CreateProcessWithLogonW) may connect. Another command, even in
        // the same grant and as the same sandbox account, has a different logon SID.
        let sddl = format!("D:(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;{logon_sid})");
        let sddl_w = wide(&sddl);
        let mut descriptor: *mut c_void = std::ptr::null_mut();
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl_w.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err(EngineError(
                "Could not build the askpass pipe security.".into(),
            ));
        }
        let mut attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        let pipe = unsafe {
            CreateNamedPipeW(
                full_w.as_ptr(),
                PIPE_ACCESS_OUTBOUND,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
                PIPE_UNLIMITED_INSTANCES,
                4096,
                4096,
                0,
                &mut attributes,
            )
        };
        unsafe { windows_sys::Win32::Foundation::LocalFree(descriptor) };
        if pipe == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
            return Err(EngineError("Could not create the askpass pipe.".into()));
        }
        let handle = pipe as usize;
        let token = token.to_string();
        // One password prompt per command: Git handles the username itself. The helper connects
        // once, reads the token and exits; the server thread then closes the pipe.
        thread::spawn(move || {
            let connected = unsafe { ConnectNamedPipe(handle as HANDLE, std::ptr::null_mut()) };
            if connected == 0 {
                let error = unsafe { GetLastError() };
                if error != ERROR_PIPE_CONNECTED {
                    unsafe { CloseHandle(handle as HANDLE) };
                    return;
                }
            }
            let mut written = 0u32;
            unsafe {
                WriteFile(
                    handle as HANDLE,
                    token.as_ptr(),
                    token.len() as u32,
                    &mut written,
                    std::ptr::null_mut(),
                );
                DisconnectNamedPipe(handle as HANDLE);
                CloseHandle(handle as HANDLE);
            }
        });
        Ok(())
    }
}

impl CommandEngine for WindowsEngine {
    fn prepare(&self, request: &CommandRequest) -> EngineResult<PreparedCommand> {
        if request.background && request.github_token.is_some() {
            return Err(EngineError(
                "A command with the GitHub token cannot run in the background.".into(),
            ));
        }
        if !request.cwd.is_dir() {
            return Err(EngineError(format!(
                "The command's folder does not exist: {}",
                request.cwd.display()
            )));
        }
        let full = request.access == Access::Full;
        let (root, credential) = if full {
            // Full is the person's own token: no setup, no UAC, no sandbox folder ACLs, no private
            // desktop and no per-user firewall rule (those are scoped to TurnoSandbox).
            (self.prepare_full_directories(request)?, None)
        } else {
            let credential = self.credential(&request.blocked_localhost_ports)?;
            let root = self.prepare_directories(request, &credential.sid)?;
            self.grants
                .lock()
                .expect("grant roots poisoned")
                .insert(request.grant_id.clone(), request.grant_root.clone());
            (root, Some(credential))
        };
        let process_id = format!("host-win-{}-{}", std::process::id(), fresh_nanos());
        let runs = root.join("runs");
        let is_bash = matches!(self.shell, Shell::Bash(_));
        let script_path = runs.join(format!(
            "{process_id}.{}",
            if is_bash { "sh" } else { "ps1" }
        ));
        if is_bash {
            fs::write(&script_path, request.script.as_bytes()).map_err(|error| {
                EngineError(format!("write {}: {error}", script_path.display()))
            })?;
        } else {
            // Windows PowerShell 5 reads a BOM-less UTF-8 file as ANSI; the BOM keeps non-ASCII
            // script text intact.
            let mut bytes = vec![0xEF, 0xBB, 0xBF];
            bytes.extend_from_slice(request.script.as_bytes());
            fs::write(&script_path, bytes).map_err(|error| {
                EngineError(format!("write {}: {error}", script_path.display()))
            })?;
        }
        let log_path = runs.join(format!("{process_id}.log"));
        let _ = fs::remove_file(&log_path);

        let mut env = if full {
            self.environment_full(request)
        } else {
            self.environment(
                request,
                &root,
                &credential.as_ref().expect("workspace credential").username,
            )
        };
        let mut token_pipe = None;
        if let Some(token) = request.github_token.clone() {
            // The pipe does not exist yet: its DACL needs the process's own logon SID, which only
            // exists after CreateProcessWithLogonW. The child waits suspended until it is ready.
            let name = format!("turno-askpass-{}-{}", std::process::id(), fresh_nanos());
            let full = format!(r"\\.\pipe\{name}");
            let helper = self.askpass_path(credential.as_ref().map(|found| found.sid.as_str()))?;
            env.push(("GIT_ASKPASS".into(), helper.to_string_lossy().into_owned()));
            env.push(("TURNO_ASKPASS_PIPE".into(), full));
            // A token-bearing git must not run hooks from the folder it may write.
            env.push(("GIT_CONFIG_COUNT".into(), "2".into()));
            env.push(("GIT_CONFIG_KEY_0".into(), "core.hooksPath".into()));
            env.push((
                "GIT_CONFIG_VALUE_0".into(),
                if is_bash { "/dev/null" } else { "NUL" }.into(),
            ));
            // Empty the credential helper list for this command: a `.git/config` or a malicious
            // global file in the folder cannot name a program to receive the token.
            env.push(("GIT_CONFIG_KEY_1".into(), "credential.helper".into()));
            env.push(("GIT_CONFIG_VALUE_1".into(), String::new()));
            token_pipe = Some((name, token));
        }
        let command_line = command_line(&self.shell, &script_path, &log_path);
        Ok(PreparedCommand::new(WindowsPrepared {
            command_line,
            cwd: request.cwd.clone(),
            env,
            timeout: request.timeout,
            background: request.background,
            github_token: request.github_token.clone(),
            grant_id: request.grant_id.clone(),
            process_id,
            log_path,
            token_pipe,
            blocked_ports: request.blocked_localhost_ports.clone(),
            full,
        }))
    }

    fn run(&self, prepared: PreparedCommand) -> EngineResult<RunOutcome> {
        let prepared = prepared.take::<WindowsPrepared>()?;
        let credential = if prepared.full {
            None
        } else {
            Some(self.credential(&prepared.blocked_ports)?)
        };
        let mut command_line_w = wide(&prepared.command_line);
        let cwd_w = wide(prepared.cwd.to_string_lossy().as_ref());
        let env_block = environment_block(&prepared.env);
        let (desktop_name, desktop_handle) = if let Some(credential) = credential.as_ref() {
            let (name, handle) = create_private_desktop(&credential.sid)?;
            (name, handle)
        } else {
            (String::new(), std::ptr::null_mut())
        };
        let desktop_w = wide(&desktop_name);
        let startup = STARTUPINFOW {
            cb: std::mem::size_of::<STARTUPINFOW>() as u32,
            lpReserved: std::ptr::null_mut(),
            // Full access inherits the person's own desktop: null, not an empty name.
            lpDesktop: if prepared.full {
                std::ptr::null_mut()
            } else {
                desktop_w.as_ptr() as *mut u16
            },
            lpTitle: std::ptr::null_mut(),
            dwX: 0,
            dwY: 0,
            dwXSize: 0,
            dwYSize: 0,
            dwXCountChars: 0,
            dwYCountChars: 0,
            dwFillAttribute: 0,
            dwFlags: 0,
            wShowWindow: 0,
            cbReserved2: 0,
            lpReserved2: std::ptr::null_mut(),
            hStdInput: std::ptr::null_mut(),
            hStdOutput: std::ptr::null_mut(),
            hStdError: std::ptr::null_mut(),
        };
        let mut process_info: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
        let cmd = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
            .join("System32")
            .join("cmd.exe");
        let cmd_w = wide(cmd.to_string_lossy().as_ref());
        let ok = if let Some(credential) = credential.as_ref() {
            let username = wide(&credential.username);
            let password = wide(&credential.password);
            unsafe {
                CreateProcessWithLogonW(
                    username.as_ptr(),
                    std::ptr::null(),
                    password.as_ptr(),
                    LOGON_WITH_PROFILE,
                    cmd_w.as_ptr(),
                    command_line_w.as_mut_ptr(),
                    CREATE_NO_WINDOW_FLAG
                        | CREATE_UNICODE_ENVIRONMENT
                        | CREATE_SUSPENDED
                        | CREATE_NEW_PROCESS_GROUP,
                    env_block.as_ptr().cast(),
                    cwd_w.as_ptr(),
                    &startup,
                    &mut process_info,
                )
            }
        } else {
            unsafe {
                CreateProcessW(
                    std::ptr::null(),
                    command_line_w.as_mut_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    0,
                    CREATE_NO_WINDOW_FLAG
                        | CREATE_UNICODE_ENVIRONMENT
                        | CREATE_SUSPENDED
                        | CREATE_NEW_PROCESS_GROUP,
                    env_block.as_ptr().cast(),
                    cwd_w.as_ptr(),
                    &startup,
                    &mut process_info,
                )
            }
        };
        if ok == 0 {
            if !desktop_handle.is_null() {
                unsafe { CloseDesktop(desktop_handle) };
            }
            return Err(EngineError(format!(
                "Could not start the {} command (Windows error {}).",
                if prepared.full {
                    "full-access"
                } else {
                    "sandbox"
                },
                unsafe { GetLastError() }
            )));
        }
        if let Some((pipe_name, token)) = prepared.token_pipe.clone() {
            match process_logon_sid(process_info.hProcess) {
                Ok(logon_sid) => {
                    if let Err(error) = self.start_askpass_pipe(&pipe_name, &token, &logon_sid) {
                        unsafe {
                            windows_sys::Win32::System::Threading::TerminateProcess(
                                process_info.hProcess,
                                1,
                            );
                            CloseHandle(process_info.hProcess);
                            CloseHandle(process_info.hThread);
                        }
                        return Err(error);
                    }
                }
                Err(error) => {
                    unsafe {
                        windows_sys::Win32::System::Threading::TerminateProcess(
                            process_info.hProcess,
                            1,
                        );
                        CloseHandle(process_info.hProcess);
                        CloseHandle(process_info.hThread);
                    }
                    return Err(error);
                }
            }
        }
        let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if job.is_null() {
            unsafe {
                CloseHandle(process_info.hProcess);
                CloseHandle(process_info.hThread);
            }
            return Err(EngineError(
                "Could not create the command's Job Object.".into(),
            ));
        }
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let configured = unsafe {
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if configured == 0 {
            unsafe {
                CloseHandle(job);
                CloseHandle(process_info.hProcess);
                CloseHandle(process_info.hThread);
            }
            return Err(EngineError(
                "Could not configure the command's Job Object.".into(),
            ));
        }
        let assigned = unsafe {
            windows_sys::Win32::System::JobObjects::AssignProcessToJobObject(
                job,
                process_info.hProcess,
            )
        };
        if assigned == 0 {
            unsafe {
                TerminateJobObject(job, 1);
                CloseHandle(job);
                CloseHandle(process_info.hProcess);
                CloseHandle(process_info.hThread);
            }
            return Err(EngineError(
                "Could not put the command in its Job Object.".into(),
            ));
        }
        unsafe {
            ResumeThread(process_info.hThread);
            CloseHandle(process_info.hThread);
        }
        let state = Arc::new(Mutex::new(NativeProcess {
            job: job as usize,
            process: process_info.hProcess as usize,
            grant_id: prepared.grant_id,
            running: true,
            exit_code: None,
            finished_at: None,
            log_path: prepared.log_path.clone(),
            desktop: desktop_handle as usize,
        }));
        self.processes
            .lock()
            .expect("native processes poisoned")
            .insert(prepared.process_id.clone(), state.clone());
        {
            let waiter = state.clone();
            thread::spawn(move || {
                let handle = waiter.lock().expect("native process poisoned").process as HANDLE;
                wait_for_exit(handle, INFINITE_WAIT);
                let mut code = 0u32;
                unsafe { GetExitCodeProcess(handle, &mut code) };
                let mut process = waiter.lock().expect("native process poisoned");
                process.exit_code = Some(code as i32);
                process.running = false;
                process.finished_at = Some(Instant::now());
                unsafe { CloseHandle(handle) };
                process.process = 0;
                if process.desktop != 0 {
                    unsafe { CloseDesktop(process.desktop as *mut c_void) };
                    process.desktop = 0;
                }
            });
        }

        if prepared.background {
            return Ok(RunOutcome::Background {
                process_id: prepared.process_id,
                output: read_output(&prepared.log_path, OUTPUT_LIMIT, 0),
            });
        }
        let started = Instant::now();
        loop {
            let running = state.lock().expect("native process poisoned").running;
            if !running {
                break;
            }
            if started.elapsed() >= prepared.timeout {
                if prepared.github_token.is_some() {
                    // The token command is the one exception: it is stopped at the limit.
                    unsafe { TerminateJobObject(job, 124) };
                    let handle = state.lock().expect("native process poisoned").process as HANDLE;
                    if !handle.is_null() {
                        wait_for_exit(handle, 2_000);
                    }
                    let output = read_output(&prepared.log_path, OUTPUT_LIMIT, OUTPUT_LIMIT);
                    self.processes
                        .lock()
                        .expect("native processes poisoned")
                        .remove(&prepared.process_id);
                    return Ok(RunOutcome::Finished {
                        exit_code: 124,
                        output,
                    });
                }
                return Ok(RunOutcome::Background {
                    process_id: prepared.process_id,
                    output: read_output(&prepared.log_path, OUTPUT_LIMIT, 0),
                });
            }
            let handle = state.lock().expect("native process poisoned").process as HANDLE;
            if !handle.is_null() {
                wait_for_exit(handle, 100);
            } else {
                thread::sleep(Duration::from_millis(50));
            }
        }
        let output = read_output(&prepared.log_path, OUTPUT_LIMIT, OUTPUT_LIMIT);
        let exit_code = state
            .lock()
            .expect("native process poisoned")
            .exit_code
            .unwrap_or(1);
        self.processes
            .lock()
            .expect("native processes poisoned")
            .remove(&prepared.process_id);
        Ok(RunOutcome::Finished { exit_code, output })
    }

    fn status(&self, process_id: &str, wait: Duration) -> EngineResult<StatusOutcome> {
        let state = self
            .processes
            .lock()
            .expect("native processes poisoned")
            .get(process_id)
            .cloned()
            .ok_or_else(|| EngineError("That native process is not running here.".into()))?;
        let deadline = Instant::now() + wait.min(STATUS_WAIT_LIMIT);
        loop {
            let running = state.lock().expect("native process poisoned").running;
            if !running || Instant::now() >= deadline {
                break;
            }
            let handle = state.lock().expect("native process poisoned").process as HANDLE;
            if !handle.is_null() {
                wait_for_exit(handle, 100);
            } else {
                thread::sleep(Duration::from_millis(50));
            }
        }
        let process = state.lock().expect("native process poisoned");
        Ok(StatusOutcome {
            running: process.running,
            exit_code: process.exit_code,
            output: read_output(&process.log_path, 0, STATUS_LIMIT),
        })
    }

    fn stop(&self, process_id: &str) -> EngineResult<()> {
        let state = self
            .processes
            .lock()
            .expect("native processes poisoned")
            .remove(process_id)
            .ok_or_else(|| EngineError("That native process is not running here.".into()))?;
        let process = state.lock().expect("native process poisoned");
        unsafe {
            TerminateJobObject(process.job as HANDLE, 1);
        }
        Ok(())
    }

    fn features(&self) -> Vec<String> {
        vec![
            "os.windows".into(),
            match self.shell {
                Shell::Bash(_) => "shell.bash".into(),
                Shell::PowerShell(_) => "shell.powershell".into(),
            },
            "host_engine.native".into(),
        ]
    }

    fn stop_all(&self, grant_id: &str) {
        let ids = {
            let processes = self.processes.lock().expect("native processes poisoned");
            processes
                .iter()
                .filter(|(_, state)| {
                    state.lock().expect("native process poisoned").grant_id == grant_id
                })
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>()
        };
        for id in ids {
            let _ = self.stop(&id);
        }
        let root = self
            .grants
            .lock()
            .expect("grant roots poisoned")
            .remove(grant_id);
        if let (Some(root), Some(credential)) = (root, setup::load()) {
            let _ = setup::remove_grant_acls(&root, &credential.sid);
        }
    }

    fn shutdown(&self) {
        let ids = self
            .processes
            .lock()
            .expect("native processes poisoned")
            .keys()
            .cloned()
            .collect::<Vec<_>>();
        for id in ids {
            let _ = self.stop(&id);
        }
    }
}

impl WindowsEngine {
    fn environment(
        &self,
        request: &CommandRequest,
        root: &Path,
        sandbox_user: &str,
    ) -> Vec<(String, String)> {
        let cache = root.join("cache");
        let temp = root.join("tmp");
        let mut env = Vec::new();
        let shell_path = match &self.shell {
            Shell::Bash(path) | Shell::PowerShell(path) => path,
        };
        let mut path = Vec::new();
        if let Shell::Bash(bash) = &self.shell {
            if let Some(parent) = bash.parent().and_then(Path::parent) {
                path_to_vec(&mut path, &parent.join("bin"));
                path_to_vec(&mut path, &parent.join("cmd"));
            }
        }
        for key in ["USERPROFILE", "APPDATA", "LOCALAPPDATA"] {
            if let Some(value) = std::env::var_os(key) {
                let base = PathBuf::from(value);
                path_to_vec(&mut path, &base.join(".bun").join("bin"));
                path_to_vec(&mut path, &base.join(".cargo").join("bin"));
                path_to_vec(&mut path, &base.join(".local").join("bin"));
                path_to_vec(&mut path, &base.join("npm"));
            }
        }
        for part in [
            r"C:\Program Files\Git\bin",
            r"C:\Program Files\Git\cmd",
            r"C:\Program Files\nodejs",
        ] {
            path_to_vec(&mut path, Path::new(part));
        }
        if let Some(system_root) = std::env::var_os("SystemRoot") {
            let system_root = PathBuf::from(system_root);
            path_to_vec(&mut path, &system_root.join("System32"));
            path_to_vec(
                &mut path,
                &system_root
                    .join("System32")
                    .join("WindowsPowerShell")
                    .join("v1.0"),
            );
            path_to_vec(&mut path, &system_root);
        }
        env.push(("PATH".into(), path.join(";")));
        let profile = root.join("home");
        let _ = sandbox_user;
        env.push(("HOME".into(), profile.to_string_lossy().into_owned()));
        env.push(("USERPROFILE".into(), profile.to_string_lossy().into_owned()));
        env.push((
            "APPDATA".into(),
            profile
                .join("AppData")
                .join("Roaming")
                .to_string_lossy()
                .into_owned(),
        ));
        env.push((
            "LOCALAPPDATA".into(),
            profile
                .join("AppData")
                .join("Local")
                .to_string_lossy()
                .into_owned(),
        ));
        env.push(("TEMP".into(), temp.to_string_lossy().into_owned()));
        env.push(("TMP".into(), temp.to_string_lossy().into_owned()));
        env.push(("TMPDIR".into(), temp.to_string_lossy().into_owned()));
        env.push((
            "BUN_INSTALL_CACHE_DIR".into(),
            cache.join("bun").to_string_lossy().into_owned(),
        ));
        env.push((
            "npm_config_cache".into(),
            cache.join("npm").to_string_lossy().into_owned(),
        ));
        env.push((
            "PIP_CACHE_DIR".into(),
            cache.join("pip").to_string_lossy().into_owned(),
        ));
        env.push((
            "XDG_CACHE_HOME".into(),
            cache.join("xdg").to_string_lossy().into_owned(),
        ));
        env.push((
            "CARGO_HOME".into(),
            cache.join("cargo").to_string_lossy().into_owned(),
        ));
        if let Some(system_root) = std::env::var_os("SystemRoot") {
            let system_root = system_root.to_string_lossy().into_owned();
            env.push(("SystemRoot".into(), system_root.clone()));
            env.push(("windir".into(), system_root.clone()));
            env.push((
                "ComSpec".into(),
                format!("{system_root}\\System32\\cmd.exe"),
            ));
        }
        env.push(("PATHEXT".into(), ".COM;.EXE;.BAT;.CMD".into()));
        if let Some(program_data) = std::env::var_os("ProgramData") {
            env.push((
                "ProgramData".into(),
                program_data.to_string_lossy().into_owned(),
            ));
        }
        if let Some(program_files) = std::env::var_os("ProgramFiles") {
            env.push((
                "ProgramFiles".into(),
                program_files.to_string_lossy().into_owned(),
            ));
        }
        env.push(("GIT_TERMINAL_PROMPT".into(), "0".into()));
        env.push((
            "GIT_CONFIG_GLOBAL".into(),
            root.join(".gitconfig").to_string_lossy().into_owned(),
        ));
        env.push(("GIT_CONFIG_NOSYSTEM".into(), "1".into()));
        env.push(("SHELL".into(), shell_path.to_string_lossy().into_owned()));
        for (key, value) in &request.env {
            env.push((key.clone(), value.clone()));
        }
        env
    }

    /// Full access runs as the person, with their own environment: no sandbox HOME, cache or
    /// git config. The token additions (askpass, hooksPath, empty helper) are appended by
    /// `prepare`, exactly as in Workspace.
    fn environment_full(&self, request: &CommandRequest) -> Vec<(String, String)> {
        /*
         * The person's environment, minus what looks like a secret the app itself was started with,
         * as Codex's default `shell_environment_policy` does (KEY, SECRET, TOKEN), plus PASSWORD;
         * and minus inherited GIT_CONFIG_* pairs, which would collide with the token's own below.
         */
        let mut env = std::env::vars()
            .filter(|(key, _)| !secret_like_variable(key))
            .collect::<Vec<_>>();
        let shell_path = match &self.shell {
            Shell::Bash(path) | Shell::PowerShell(path) => path,
        };
        let mut path = std::env::var("PATH").unwrap_or_default();
        if let Shell::Bash(bash) = &self.shell {
            if let Some(parent) = bash.parent().and_then(Path::parent) {
                for part in [parent.join("bin"), parent.join("cmd")] {
                    let text = part.to_string_lossy().into_owned();
                    if !path
                        .split(';')
                        .any(|entry| entry.eq_ignore_ascii_case(&text))
                    {
                        path = format!("{text};{path}");
                    }
                }
            }
        }
        env.retain(|(key, _)| !key.eq_ignore_ascii_case("PATH"));
        env.push(("PATH".into(), path));
        env.push(("GIT_TERMINAL_PROMPT".into(), "0".into()));
        env.push(("SHELL".into(), shell_path.to_string_lossy().into_owned()));
        for (key, value) in &request.env {
            env.retain(|(existing, _)| !existing.eq_ignore_ascii_case(key));
            env.push((key.clone(), value.clone()));
        }
        env
    }
}

/// A variable Full access does not pass on from the app's own environment.
fn secret_like_variable(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    ["KEY", "SECRET", "TOKEN", "PASSWORD"]
        .iter()
        .any(|word| upper.contains(word))
        || upper.starts_with("GIT_CONFIG_")
}

/// The app's `--turno-git-askpass` mode: answer Git's prompt from the named pipe.
pub fn git_askpass_main() -> i32 {
    use windows_sys::Win32::Storage::FileSystem::{FILE_GENERIC_READ, OPEN_EXISTING};
    let prompt = std::env::args().nth(1).unwrap_or_default();
    if prompt.to_ascii_lowercase().contains("username") {
        println!("x-access-token");
        return 0;
    }
    let Ok(pipe) = std::env::var("TURNO_ASKPASS_PIPE") else {
        return 1;
    };
    let pipe_w = wide(&pipe);
    let _ = unsafe { windows_sys::Win32::System::Pipes::WaitNamedPipeW(pipe_w.as_ptr(), 5_000) };
    let handle = unsafe {
        windows_sys::Win32::Storage::FileSystem::CreateFileW(
            pipe_w.as_ptr(),
            FILE_GENERIC_READ,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            std::ptr::null(),
            OPEN_EXISTING,
            0,
            std::ptr::null_mut(),
        )
    };
    if handle == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
        return 1;
    }
    let mut buffer = [0u8; 8192];
    let mut read = 0u32;
    let ok = unsafe {
        ReadFile(
            handle,
            buffer.as_mut_ptr(),
            buffer.len() as u32,
            &mut read,
            std::ptr::null_mut(),
        )
    };
    unsafe { CloseHandle(handle) };
    if ok == 0 {
        return 1;
    }
    let token = String::from_utf8_lossy(&buffer[..read as usize]);
    println!("{}", token.trim_end_matches(['\r', '\n']));
    0
}

/// The person's git identity, read once as the person and copied into each grant's own
/// `GIT_CONFIG_GLOBAL`. Only name and e-mail: no credential helper, no include, no global file.
fn person_git_identity() -> (String, String) {
    let read = |key: &str| -> Option<String> {
        let output = Command::new("git")
            .args(["config", "--global", "--get", key])
            .creation_flags(CREATE_NO_WINDOW_FLAG)
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let value = String::from_utf8_lossy(&output.stdout).trim().to_string();
        (!value.is_empty()).then_some(value)
    };
    (
        read("user.name").unwrap_or_else(|| "Turno".into()),
        read("user.email").unwrap_or_else(|| "turno@localhost".into()),
    )
}

/// The logon SID of the process's token: unique to the logon session `CreateProcessWithLogonW`
/// created for this command. Another command gets another one, so it cannot open the token pipe.
/// A private desktop on the current window station, with an ACL for the sandbox account. Without
/// one, PowerShell and some DLLs fail with `STATUS_DLL_INIT_FAILED` when launched by a restricted
/// token or a service (Codex found the same).
fn create_private_desktop(sid: &str) -> EngineResult<(String, *mut c_void)> {
    let sddl = format!("D:(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;{sid})");
    let sddl_w = wide(&sddl);
    let mut descriptor: *mut c_void = std::ptr::null_mut();
    let ok = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl_w.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        return Err(EngineError("Could not build the desktop security.".into()));
    }
    let attributes = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor,
        bInheritHandle: 0,
    };
    grant_station_access();
    let desktop_name = format!("turno-desktop-{}", fresh_nanos());
    let name_w = wide(&desktop_name);
    let station = current_window_station_name();
    let handle = unsafe {
        CreateDesktopW(
            name_w.as_ptr(),
            std::ptr::null(),
            std::ptr::null_mut(),
            0,
            DESKTOP_ALL_ACCESS,
            &attributes,
        )
    };
    unsafe { windows_sys::Win32::Foundation::LocalFree(descriptor) };
    if handle.is_null() {
        return Err(EngineError(format!(
            "Could not create the sandbox desktop (Windows error {}).",
            unsafe { GetLastError() }
        )));
    }
    Ok((format!("{station}\\{desktop_name}"), handle))
}

/// The service window station (session 0) is not open to the sandbox account; its **desktop** ACL
/// alone is not enough, because the process needs the station first. This adds a DACL that lets
/// Everyone use the station; the private desktop keeps the real boundary (SYSTEM, Administrators
/// and the sandbox account only).
fn grant_station_access() {
    use windows_sys::Win32::Security::DACL_SECURITY_INFORMATION;
    let station = unsafe { GetProcessWindowStation() };
    if station.is_null() {
        return;
    }
    let sddl = wide("D:(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;WD)");
    let mut descriptor: *mut c_void = std::ptr::null_mut();
    let ok = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        return;
    }
    let mut present = 0;
    let mut dacl: *mut windows_sys::Win32::Security::ACL = std::ptr::null_mut();
    let mut defaulted = 0;
    let got =
        unsafe { GetSecurityDescriptorDacl(descriptor, &mut present, &mut dacl, &mut defaulted) };
    if got != 0 && present != 0 {
        unsafe {
            SetSecurityInfo(
                station,
                SE_WINDOW_OBJECT,
                DACL_SECURITY_INFORMATION,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                dacl as *const windows_sys::Win32::Security::ACL,
                std::ptr::null_mut(),
            );
        }
    }
    unsafe { windows_sys::Win32::Foundation::LocalFree(descriptor) };
}

fn current_window_station_name() -> String {
    let station = unsafe { GetProcessWindowStation() };
    if station.is_null() {
        return "winsta0".into();
    }
    let mut buffer = [0u16; 256];
    let mut needed = 0u32;
    let ok = unsafe {
        GetUserObjectInformationW(
            station,
            UOI_NAME,
            buffer.as_mut_ptr().cast(),
            (buffer.len() * 2) as u32,
            &mut needed,
        )
    };
    if ok == 0 || needed < 2 {
        return "winsta0".into();
    }
    let length = (needed as usize / 2).saturating_sub(1);
    String::from_utf16_lossy(&buffer[..length])
}

fn process_logon_sid(process: HANDLE) -> EngineResult<String> {
    let mut token: HANDLE = std::ptr::null_mut();
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
        return Err(EngineError("Could not open the command's token.".into()));
    }
    let mut size = 0u32;
    unsafe { GetTokenInformation(token, TokenLogonSid, std::ptr::null_mut(), 0, &mut size) };
    let mut buffer = vec![0u8; size.max(1) as usize];
    let ok = unsafe {
        GetTokenInformation(
            token,
            TokenLogonSid,
            buffer.as_mut_ptr().cast(),
            size,
            &mut size,
        )
    };
    unsafe { CloseHandle(token) };
    if ok == 0 {
        return Err(EngineError(
            "Could not read the command's logon SID.".into(),
        ));
    }
    let groups = unsafe { &*(buffer.as_ptr() as *const TOKEN_GROUPS) };
    for index in 0..groups.GroupCount as usize {
        let group = unsafe { &*groups.Groups.as_ptr().add(index) };
        if (group.Attributes as i32) & SE_GROUP_LOGON_ID != SE_GROUP_LOGON_ID {
            continue;
        }
        let mut string_sid: *mut u16 = std::ptr::null_mut();
        if unsafe {
            windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW(
                group.Sid,
                &mut string_sid,
            )
        } == 0
            || string_sid.is_null()
        {
            continue;
        }
        let mut length = 0usize;
        unsafe {
            while *string_sid.add(length) != 0 {
                length += 1;
            }
        }
        let value =
            String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(string_sid, length) });
        unsafe { windows_sys::Win32::Foundation::LocalFree(string_sid.cast()) };
        return Ok(value);
    }
    Err(EngineError("The command's token has no logon SID.".into()))
}

fn find_shell() -> Option<Shell> {
    let candidates = [
        r"C:\Program Files\Git\bin\bash.exe",
        r"C:\Program Files (x86)\Git\bin\bash.exe",
        r"C:\Git\bin\bash.exe",
    ];
    for candidate in candidates {
        if Path::new(candidate).is_file() {
            return Some(Shell::Bash(PathBuf::from(candidate)));
        }
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let path = PathBuf::from(local)
            .join("Programs")
            .join("Git")
            .join("bin")
            .join("bash.exe");
        if path.is_file() {
            return Some(Shell::Bash(path));
        }
    }
    for candidate in [
        r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
        r"C:\Program Files\PowerShell\7\pwsh.exe",
    ] {
        if Path::new(candidate).is_file() {
            return Some(Shell::PowerShell(PathBuf::from(candidate)));
        }
    }
    None
}

fn command_line(shell: &Shell, script: &Path, log: &Path) -> String {
    let script = quote(&script.to_string_lossy());
    let log = quote(&log.to_string_lossy());
    match shell {
        Shell::Bash(path) => format!(
            "\"{}\" /d /s /c \"\"{}\" --noprofile --norc {} > {} 2>&1\"",
            cmd_path(),
            quote(&path.to_string_lossy()),
            script,
            log
        ),
        Shell::PowerShell(path) => format!(
            "\"{}\" /d /s /c \"\"{}\" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File {} 1> {} 2>&1\"",
            cmd_path(),
            quote(&path.to_string_lossy()),
            script,
            log
        ),
    }
}

fn cmd_path() -> String {
    std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
        .join("System32")
        .join("cmd.exe")
        .to_string_lossy()
        .into_owned()
}

fn quote(value: &str) -> String {
    let mut out = String::from("\"");
    let mut backslashes = 0;
    for ch in value.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                out.push_str(&"\\".repeat(backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                if backslashes > 0 {
                    out.push_str(&"\\".repeat(backslashes));
                    backslashes = 0;
                }
                out.push(ch);
            }
        }
    }
    out.push_str(&"\\".repeat(backslashes * 2));
    out.push('"');
    out
}

fn environment_block(env: &[(String, String)]) -> Vec<u16> {
    let mut sorted = env.to_vec();
    sorted.sort_by(|a, b| a.0.to_ascii_uppercase().cmp(&b.0.to_ascii_uppercase()));
    let mut block = Vec::new();
    for (key, value) in sorted {
        for unit in key
            .encode_utf16()
            .chain(std::iter::once('=' as u16))
            .chain(value.encode_utf16())
        {
            block.push(unit);
        }
        block.push(0);
    }
    block.push(0);
    block
}

fn path_to_vec(path: &mut Vec<String>, value: &Path) {
    let text = value.to_string_lossy().into_owned();
    if !text.is_empty() && !path.contains(&text) {
        path.push(text);
    }
}

fn read_output(path: &Path, head_limit: usize, tail_limit: usize) -> String {
    let Ok(mut file) = fs::File::open(path) else {
        return String::new();
    };
    let Ok(length) = file.metadata().map(|meta| meta.len()) else {
        return String::new();
    };
    if head_limit == 0 {
        let from = length.saturating_sub(tail_limit as u64);
        if file.seek(SeekFrom::Start(from)).is_err() {
            return String::new();
        }
        let mut buffer = Vec::new();
        let _ = file.read_to_end(&mut buffer);
        return lossy_tail(&buffer, tail_limit);
    }
    let mut head = vec![0u8; head_limit.min(length as usize)];
    if file.read_exact(&mut head).is_err() {
        return String::new();
    }
    if length <= head_limit as u64 || tail_limit == 0 {
        return String::from_utf8_lossy(&head).into_owned();
    }
    let from = length
        .saturating_sub(tail_limit as u64)
        .max(head_limit as u64);
    if file.seek(SeekFrom::Start(from)).is_err() {
        return String::from_utf8_lossy(&head).into_owned();
    }
    let mut tail = Vec::new();
    let _ = file.read_to_end(&mut tail);
    format!(
        "{}\n[... output truncated: {} bytes total; showing first and last {} bytes ...]\n{}",
        String::from_utf8_lossy(&head),
        length,
        head_limit.min(tail_limit),
        lossy_tail(&tail, tail_limit)
    )
}

fn lossy_tail(bytes: &[u8], limit: usize) -> String {
    let start = bytes.len().saturating_sub(limit);
    String::from_utf8_lossy(&bytes[start..]).into_owned()
}

fn wait_for_exit(process: HANDLE, milliseconds: u32) {
    unsafe {
        WaitForSingleObject(process, milliseconds);
    }
}

fn wide(value: &str) -> Vec<u16> {
    std::ffi::OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn fresh_nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
}

fn safe_component(value: &str) -> String {
    value
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                ch
            } else {
                '-'
            }
        })
        .take(80)
        .collect()
}

/// Whether the marker exists and its password still logs on. Used by the app to decide between
/// the native engine and the container, and by the VM harness to prove the setup.
pub fn sandbox_ready() -> bool {
    setup::load().is_some()
}

/// `--turno-sandbox-setup`: the elevated pass `main` runs before Tauri starts.
pub fn setup_main(ports: &[u16]) -> i32 {
    setup::run(ports)
}

/// `--turno-sandbox-uninstall`: remove the account, the ACEs and the WFP filters. Run elevated.
pub fn uninstall_main() -> i32 {
    if unsafe { IsUserAnAdmin() } == 0 {
        return match elevate_self("--turno-sandbox-uninstall") {
            Ok(()) => 0,
            Err(error) => {
                eprintln!("Turno sandbox uninstall needs elevation (error {error}).");
                1
            }
        };
    }
    match setup::uninstall() {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("Turno sandbox uninstall: {error}");
            1
        }
    }
}

mod setup {
    // The one-time Windows sandbox setup, run elevated by the app itself (`--turno-sandbox-setup`).
    //
    // A separate local account is the sandbox identity. It can read the person's tools because the
    // setup grants those folders; it cannot read the person's profile, so `.ssh`, `.aws`, the browser
    // profiles and the Turno data are outside it without a per-file deny list. The app creates one
    // account (`TurnoSandbox`) with a random password, stores it DPAPI-protected in the app's own
    // folder, and grants the folders the gate names. Idempotent: an update and a new folder do not
    // ask for UAC again.
    //
    // Windows only. The code lives beside `windows.rs` because both are the Windows engine; the app
    // calls [`run`] from `main` before Tauri starts.

    use std::ffi::c_void;
    use std::fs;
    use std::io::Write;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::Command;

    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, LocalFree, BOOL};
    use windows_sys::Win32::NetworkManagement::NetManagement::{
        NERR_Success, NetLocalGroupAddMembers, NetUserAdd, NetUserSetInfo,
        LOCALGROUP_MEMBERS_INFO_3, UF_DONT_EXPIRE_PASSWD, UF_SCRIPT, USER_INFO_1, USER_INFO_1003,
        USER_PRIV_USER,
    };
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSidToSidW,
    };
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    use windows_sys::Win32::Security::{
        LogonUserW, LookupAccountNameW, LookupAccountSidW, LOGON32_LOGON_INTERACTIVE,
        LOGON32_PROVIDER_DEFAULT, SID_NAME_USE,
    };
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

    /// Bumped when the account, the grants or the marker change. A mismatch re-runs the setup.
    pub const SETUP_VERSION: u32 = 1;
    pub const SANDBOX_USER: &str = "TurnoSandbox";
    const CREATE_NO_WINDOW_FLAG: u32 = CREATE_NO_WINDOW;

    /// What the engine needs from the elevated setup.
    #[derive(Clone, Debug)]
    pub struct SandboxCredential {
        pub username: String,
        pub password: String,
        pub sid: String,
        /// The loopback ports whose WFP filters were installed with this marker.
        pub ports: Vec<u16>,
    }

    /// `%LOCALAPPDATA%\Turno\host-engine`.
    fn bundle_identifier() -> String {
        // The packaged identifier is known at compile time; the env override is for the test app
        // and for a side-by-side build next to the installed one.
        std::env::var("TURNO_BUNDLE_ID")
            .ok()
            .filter(|value| !value.is_empty())
            .or_else(|| option_env!("TURNO_BUNDLE_ID").map(str::to_string))
            .unwrap_or_else(|| "app.turno.desktop".into())
    }

    fn bundle_component(value: &str) -> String {
        let cleaned = value
            .chars()
            .map(|ch| {
                if ch.is_ascii_alphanumeric() || ch == '.' || ch == '-' || ch == '_' {
                    ch
                } else {
                    '-'
                }
            })
            .take(120)
            .collect::<String>();
        if cleaned.is_empty() {
            "app.turno.desktop".into()
        } else {
            cleaned
        }
    }

    pub fn engine_root() -> PathBuf {
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows\Temp"))
            .join("Turno")
            .join(bundle_component(&bundle_identifier()))
            .join("host-cache")
    }

    pub fn marker_path() -> PathBuf {
        engine_root().join(".sandbox.json")
    }

    fn to_wide(value: &str) -> Vec<u16> {
        std::ffi::OsStr::new(value)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn last_error(context: &str) -> String {
        format!("{context} (Windows error {})", unsafe { GetLastError() })
    }

    /// The marker as written, without testing the password. Uninstall needs this even when the
    /// account is locked or its password changed.
    fn marker() -> Option<SandboxCredential> {
        let text = fs::read_to_string(marker_path()).ok()?;
        let version = field(&text, "version")?.parse::<u32>().ok()?;
        if version != SETUP_VERSION {
            return None;
        }
        let username = field(&text, "username")?;
        let sid = field(&text, "sid")?;
        let encrypted = decode_hex(&field(&text, "password")?)?;
        let password = unprotect(&encrypted)?;
        let ports = field(&text, "ports")
            .map(|ports| {
                ports
                    .split(',')
                    .filter_map(|port| port.trim().parse::<u16>().ok())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        Some(SandboxCredential {
            username,
            password,
            sid,
            ports,
        })
    }

    /// The account the sandbox runs as, if the marker is present and the password still logs on.
    pub fn load() -> Option<SandboxCredential> {
        let credential = marker()?;
        logon_works(&credential).then_some(credential)
    }

    /// Called by `main` when the app was started with `--turno-sandbox-setup` by an elevated launch.
    pub fn run(ports: &[u16]) -> i32 {
        if load().is_some() {
            println!("SANDBOX_ALREADY");
            return 0;
        }
        match setup(ports) {
            Ok(()) => {
                println!("SANDBOX_SETUP_OK");
                0
            }
            Err(error) => {
                eprintln!("Turno sandbox setup: {error}");
                1
            }
        }
    }

    fn setup(ports: &[u16]) -> Result<(), String> {
        // Someone (an update, or a second launch racing the first) already did it with these
        // ports. A new dynamic port means the elevated pass must run again to add its filter.
        if let Some(existing) = load() {
            if ports.iter().all(|port| existing.ports.contains(port)) {
                return Ok(());
            }
        }
        let password = random_password()?;
        ensure_user(SANDBOX_USER, &password)?;
        let sid = user_sid(SANDBOX_USER)?;
        for directory in tool_directories() {
            if directory.is_dir() {
                // Read and execute, inherited by everything the person installed below it.
                let _ = grant(&directory, &sid, "(OI)(CI)RX");
            }
        }
        if let Some(home) = std::env::var_os("USERPROFILE").map(PathBuf::from) {
            // Traverse only: the sandbox reaches a granted folder below the profile, and cannot
            // list or read the profile itself. The secret paths keep their explicit deny ACEs.
            if home.is_dir() {
                let _ = grant(&home, &sid, "(X)");
            }
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let turno = PathBuf::from(local).join("Turno");
            if turno.is_dir() {
                let _ = grant(&turno, &sid, "(RX)");
            }
        }
        deny_person_data(&sid);
        let root = engine_root();
        fs::create_dir_all(&root).map_err(|error| format!("create {}: {error}", root.display()))?;
        grant(&root, &sid, "(OI)(CI)M")?;
        // WFP requires elevation, so it is installed here, with the fixed and dynamic loopback
        // ports the server told the desktop about.
        // The WFP filter from r2 is removed here so an upgrade does not keep its port-wide block;
        // the per-user firewall rule below is the loopback-only barrier.
        let _ = super::wfp::remove_all(ports);
        super::firewall::install(&sid, ports)?;

        let port_list = ports
            .iter()
            .map(u16::to_string)
            .collect::<Vec<_>>()
            .join(",");
        let encrypted = protect(password.as_bytes())?;
        let marker = format!(
            "{{\n  \"version\": {SETUP_VERSION},\n  \"username\": \"{}\",\n  \"sid\": \"{}\",\n  \"password\": \"{}\",\n  \"ports\": \"{}\"\n}}\n",
            SANDBOX_USER,
            sid,
            encode_hex(&encrypted),
            port_list
        );
        let temporary = marker_path().with_extension("tmp");
        let mut file = fs::File::create(&temporary)
            .map_err(|error| format!("create {}: {error}", temporary.display()))?;
        file.write_all(marker.as_bytes())
            .map_err(|error| format!("write {}: {error}", temporary.display()))?;
        file.sync_all().ok();
        fs::rename(&temporary, marker_path())
            .map_err(|error| format!("rename {}: {error}", temporary.display()))?;
        Ok(())
    }

    /// Remove every ACE for the sandbox account from one granted folder (revocation).
    pub fn remove_grant_acls(root: &Path, sid: &str) -> Result<(), String> {
        let icacls = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
            .join("System32")
            .join("icacls.exe");
        let output = Command::new(icacls)
            .arg(root)
            .arg("/remove")
            .arg(format!("*{sid}"))
            .arg("/T")
            .arg("/C")
            .arg("/Q")
            .creation_flags(CREATE_NO_WINDOW_FLAG)
            .output()
            .map_err(|error| format!("run icacls on {}: {error}", root.display()))?;
        if !output.status.success() {
            return Err(format!("icacls remove on {} failed", root.display()));
        }
        Ok(())
    }

    /// Uninstall: WFP filters, tool ACKs, the account and the engine folder. Elevated.
    pub fn uninstall() -> Result<(), String> {
        use windows_sys::Win32::NetworkManagement::NetManagement::NetUserDel;
        let Some(credential) = marker() else {
            return Ok(());
        };
        let _ = super::firewall::remove(&credential.ports);
        let _ = super::wfp::remove_all(&credential.ports);
        if let Some(home) = std::env::var_os("USERPROFILE").map(PathBuf::from) {
            for directory in tool_directories() {
                if directory.is_dir() {
                    let _ = remove_grant_acls(&directory, &credential.sid);
                }
            }
            let _ = home;
        }
        let _ = remove_grant_acls(&engine_root(), &credential.sid);
        let name = to_wide(SANDBOX_USER);
        unsafe {
            let _ = NetUserDel(std::ptr::null(), name.as_ptr());
        }
        let _ = fs::remove_file(marker_path());
        Ok(())
    }

    /// The folders the gate names: the person's own toolchain, read-only.
    fn tool_directories() -> Vec<PathBuf> {
        let mut directories = Vec::new();
        if let Some(home) = std::env::var_os("USERPROFILE") {
            let home = PathBuf::from(home);
            for part in [
                ".bun",
                ".cargo",
                ".rustup",
                ".nvm",
                ".local\\bin",
                ".npm-global",
            ] {
                directories.push(home.join(part));
            }
        }
        if let Some(appdata) = std::env::var_os("APPDATA") {
            directories.push(PathBuf::from(appdata).join("npm"));
        }
        directories
    }

    /// The person's own secrets, Turno/OpenBot data and the browser and messenger profiles. The
    /// sandbox account has no grant on any of them; the deny ACEs make that visible and survive a
    /// future grant that is too broad.
    fn deny_person_data(sid: &str) {
        let Some(home) = std::env::var_os("USERPROFILE").map(PathBuf::from) else {
            return;
        };
        let appdata = std::env::var_os("APPDATA").map(PathBuf::from);
        let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
        let mut paths = vec![
            home.join(".ssh"),
            home.join(".aws"),
            home.join(".gnupg"),
            home.join(".config").join("gh"),
            home.join(".netrc"),
            home.join(".npmrc"),
            home.join(".docker"),
            home.join(".kube"),
            home.join(".git-credentials"),
            home.join(".cargo").join("credentials.toml"),
            home.join(".pypirc"),
            home.join(".claude"),
            home.join(".codex"),
            home.join(".azure"),
            home.join(".config").join("gcloud"),
            home.join("OpenBot"),
        ];
        if let Some(appdata) = &appdata {
            for part in [
                "Turno",
                "OpenBot",
                "Slack",
                "discord",
                "Telegram Desktop",
                "Signal",
                "Opera Software",
                "Mozilla",
            ] {
                paths.push(appdata.join(part));
            }
        }
        if let Some(local) = &local {
            for part in ["OpenBot", "BraveSoftware", "Packages"] {
                paths.push(local.join(part));
            }
            paths.push(local.join("Google").join("Chrome").join("User Data"));
            paths.push(local.join("Microsoft").join("Edge").join("User Data"));
            // Turno's own state, but NOT the bundle folder: host-cache/host-tmp under it are the
            // sandbox's own writable folders.
            let turno = local.join("Turno");
            for part in [
                "connection.json",
                "account.json",
                "approvals",
                "docker-config",
                "logs",
                "updates",
                "install",
                "install-token",
            ] {
                paths.push(turno.join(part));
            }
        }
        for path in paths {
            if path.exists() {
                let _ = deny_read(&path, sid);
            }
        }
    }

    fn ensure_user(name: &str, password: &str) -> Result<(), String> {
        let name_w = to_wide(name);
        let password_w = to_wide(password);
        unsafe {
            let info = USER_INFO_1 {
                usri1_name: name_w.as_ptr() as *mut u16,
                usri1_password: password_w.as_ptr() as *mut u16,
                usri1_password_age: 0,
                usri1_priv: USER_PRIV_USER,
                usri1_home_dir: std::ptr::null_mut(),
                usri1_comment: std::ptr::null_mut(),
                usri1_flags: UF_SCRIPT | UF_DONT_EXPIRE_PASSWD,
                usri1_script_path: std::ptr::null_mut(),
            };
            let status = NetUserAdd(
                std::ptr::null(),
                1,
                &info as *const _ as *const u8,
                std::ptr::null_mut(),
            );
            if status != NERR_Success {
                // The account may exist from a previous version; only the password is reset.
                let password_info = USER_INFO_1003 {
                    usri1003_password: password_w.as_ptr() as *mut u16,
                };
                let updated = NetUserSetInfo(
                    std::ptr::null(),
                    name_w.as_ptr(),
                    1003,
                    &password_info as *const _ as *const u8,
                    std::ptr::null_mut(),
                );
                if updated != NERR_Success {
                    return Err(format!(
                        "could not create or update local user {name} (code {status}/{updated})"
                    ));
                }
            }
        }
        unlock_user(name);
        add_to_users_group(name);
        Ok(())
    }

    /// A previous failed logon must not leave the sandbox account locked forever. Setup is elevated,
    /// so it clears the lockout flag; the next command can try again after a password reset.
    fn unlock_user(name: &str) {
        use windows_sys::Win32::NetworkManagement::NetManagement::{
            NetUserGetInfo, USER_INFO_1008,
        };
        let name_w = to_wide(name);
        let mut buffer = std::ptr::null_mut();
        let status = unsafe { NetUserGetInfo(std::ptr::null(), name_w.as_ptr(), 1, &mut buffer) };
        if status != NERR_Success || buffer.is_null() {
            return;
        }
        let flags = unsafe { (*buffer.cast::<USER_INFO_1>()).usri1_flags };
        unsafe {
            windows_sys::Win32::NetworkManagement::NetManagement::NetApiBufferFree(buffer.cast())
        };
        let info = USER_INFO_1008 {
            usri1008_flags: flags & !0x0010,
        };
        unsafe {
            NetUserSetInfo(
                std::ptr::null(),
                name_w.as_ptr(),
                1008,
                &info as *const _ as *const u8,
                std::ptr::null_mut(),
            );
        }
    }

    /// The built-in Users group by its well-known SID, because its name is localized.
    fn add_to_users_group(name: &str) {
        let Some(group) = account_name_for_sid("S-1-5-32-545") else {
            return;
        };
        let group_w = to_wide(&group);
        let member_w = to_wide(name);
        unsafe {
            let member = LOCALGROUP_MEMBERS_INFO_3 {
                lgrmi3_domainandname: member_w.as_ptr() as *mut u16,
            };
            // Already a member is an error code, not a reason to fail the setup.
            let _ = NetLocalGroupAddMembers(
                std::ptr::null(),
                group_w.as_ptr(),
                3,
                &member as *const _ as *const u8,
                1,
            );
        }
    }

    fn account_name_for_sid(sid: &str) -> Option<String> {
        let sid_w = to_wide(sid);
        let mut psid: *mut c_void = std::ptr::null_mut();
        if unsafe { ConvertStringSidToSidW(sid_w.as_ptr(), &mut psid) } == 0 {
            return None;
        }
        let mut name_len = 0u32;
        let mut domain_len = 0u32;
        let mut kind: SID_NAME_USE = 0;
        unsafe {
            LookupAccountSidW(
                std::ptr::null(),
                psid,
                std::ptr::null_mut(),
                &mut name_len,
                std::ptr::null_mut(),
                &mut domain_len,
                &mut kind,
            );
        }
        let mut name = vec![0u16; name_len.max(1) as usize];
        let mut domain = vec![0u16; domain_len.max(1) as usize];
        let ok = unsafe {
            LookupAccountSidW(
                std::ptr::null(),
                psid,
                name.as_mut_ptr(),
                &mut name_len,
                domain.as_mut_ptr(),
                &mut domain_len,
                &mut kind,
            )
        };
        unsafe { LocalFree(psid) };
        if ok == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&name[..name_len as usize]))
    }

    fn user_sid(name: &str) -> Result<String, String> {
        let name_w = to_wide(name);
        let mut sid = vec![0u8; 68];
        let mut sid_len = sid.len() as u32;
        let mut domain = vec![0u16; 256];
        let mut domain_len = domain.len() as u32;
        let mut kind: SID_NAME_USE = 0;
        let ok = unsafe {
            LookupAccountNameW(
                std::ptr::null(),
                name_w.as_ptr(),
                sid.as_mut_ptr().cast(),
                &mut sid_len,
                domain.as_mut_ptr(),
                &mut domain_len,
                &mut kind,
            )
        };
        if ok == 0 {
            return Err(last_error(&format!("resolve the SID of {name}")));
        }
        sid.truncate(sid_len as usize);
        let mut string_sid: *mut u16 = std::ptr::null_mut();
        let ok = unsafe { ConvertSidToStringSidW(sid.as_ptr() as *mut c_void, &mut string_sid) };
        if ok == 0 || string_sid.is_null() {
            return Err(last_error("render the sandbox SID"));
        }
        let mut len = 0usize;
        unsafe {
            while *string_sid.add(len) != 0 {
                len += 1;
            }
        }
        let sid_string =
            String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(string_sid, len) });
        unsafe { LocalFree(string_sid.cast()) };
        Ok(sid_string)
    }

    /// Grant `rights` on `path` to the sandbox account with `icacls`.
    ///
    /// The app owns `%LOCALAPPDATA%\Turno`, and the person owns the granted folder, so the runtime
    /// grants need no elevation; only the setup (the user and the tool folders) does.
    pub fn grant(path: &Path, sid: &str, rights: &str) -> Result<(), String> {
        let icacls = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
            .join("System32")
            .join("icacls.exe");
        let output = Command::new(icacls)
            .arg(path)
            .arg("/grant")
            .arg(format!("*{sid}:{rights}"))
            .arg("/C")
            .arg("/Q")
            .creation_flags(CREATE_NO_WINDOW_FLAG)
            .output()
            .map_err(|error| format!("run icacls on {}: {error}", path.display()))?;
        if !output.status.success() {
            return Err(format!(
                "icacls on {} failed: {}",
                path.display(),
                String::from_utf16_lossy(
                    &output
                        .stderr
                        .chunks_exact(2)
                        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                        .collect::<Vec<_>>()
                )
            ));
        }
        Ok(())
    }

    fn strip_sid(path: &Path, sid: &str) {
        let icacls = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
            .join("System32")
            .join("icacls.exe");
        let _ = Command::new(icacls)
            .arg(path)
            .arg("/remove")
            .arg(format!("*{sid}"))
            .arg("/C")
            .arg("/Q")
            .creation_flags(CREATE_NO_WINDOW_FLAG)
            .output();
    }

    /// Deny the sandbox write access to a checkout's admin files (`.git/hooks`, `config`, `info`).
    pub fn deny_write(path: &Path, sid: &str) -> Result<(), String> {
        strip_sid(path, sid);
        let icacls = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
            .join("System32")
            .join("icacls.exe");
        let rights = if path.is_dir() {
            format!("*{sid}:(OI)(CI)(WD,AD,WEA,WA,DC)")
        } else {
            format!("*{sid}:(WD,AD,WEA,WA,DC)")
        };
        let output = Command::new(icacls)
            .arg(path)
            .arg("/deny")
            .arg(rights)
            .arg("/C")
            .arg("/Q")
            .creation_flags(CREATE_NO_WINDOW_FLAG)
            .output()
            .map_err(|error| format!("run icacls on {}: {error}", path.display()))?;
        if !output.status.success() {
            return Err(format!("icacls deny on {} failed", path.display()));
        }
        Ok(())
    }

    /// A file the sandbox may read but never write: no inherited ACE, SYSTEM/Administrators
    /// full control, Everyone read, the sandbox read. `deny (W)` also denied read on Windows, so
    /// the read-only state is an allow-list, not a deny.
    pub fn make_read_only(path: &Path, sid: &str) -> Result<(), String> {
        strip_sid(path, sid);
        let icacls = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
            .join("System32")
            .join("icacls.exe");
        let output = Command::new(icacls)
            .arg(path)
            .arg("/inheritance:r")
            .arg("/grant")
            .arg("*S-1-5-18:(F)")
            .arg("*S-1-5-32-544:(F)")
            .arg("*S-1-1-0:(R)")
            .arg(format!("*{sid}:(R)"))
            .arg("/C")
            .arg("/Q")
            .creation_flags(CREATE_NO_WINDOW_FLAG)
            .output()
            .map_err(|error| format!("run icacls on {}: {error}", path.display()))?;
        if !output.status.success() {
            return Err(format!("icacls read-only on {} failed", path.display()));
        }
        Ok(())
    }

    /// Deny the sandbox read access to a path. A separate account cannot read the person's profile
    /// anyway; the explicit ACE is the second lock and the audit trail for the paths the gate
    /// names.
    pub fn deny_read(path: &Path, sid: &str) -> Result<(), String> {
        let icacls = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
            .join("System32")
            .join("icacls.exe");
        let rights = if path.is_dir() {
            format!("*{sid}:(OI)(CI)(RX)")
        } else {
            format!("*{sid}:(RX)")
        };
        let output = Command::new(icacls)
            .arg(path)
            .arg("/deny")
            .arg(rights)
            .arg("/C")
            .arg("/Q")
            .creation_flags(CREATE_NO_WINDOW_FLAG)
            .output()
            .map_err(|error| format!("run icacls on {}: {error}", path.display()))?;
        if !output.status.success() {
            return Err(format!("icacls deny-read on {} failed", path.display()));
        }
        Ok(())
    }

    pub fn logon_works(credential: &SandboxCredential) -> bool {
        let username = to_wide(&credential.username);
        let password = to_wide(&credential.password);
        let mut token = std::ptr::null_mut();
        let ok = unsafe {
            LogonUserW(
                username.as_ptr(),
                std::ptr::null(),
                password.as_ptr(),
                LOGON32_LOGON_INTERACTIVE,
                LOGON32_PROVIDER_DEFAULT,
                &mut token,
            )
        };
        if !token.is_null() {
            unsafe { CloseHandle(token) };
        }
        ok != 0
    }

    fn protect(secret: &[u8]) -> Result<Vec<u8>, String> {
        let input = CRYPT_INTEGER_BLOB {
            cbData: secret.len() as u32,
            pbData: secret.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };
        let ok: BOOL = unsafe {
            CryptProtectData(
                &input,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(last_error("protect the sandbox password"));
        }
        let bytes =
            unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
        unsafe { LocalFree(output.pbData.cast()) };
        Ok(bytes)
    }

    fn unprotect(secret: &[u8]) -> Option<String> {
        let input = CRYPT_INTEGER_BLOB {
            cbData: secret.len() as u32,
            pbData: secret.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };
        let ok: BOOL = unsafe {
            CryptUnprotectData(
                &input,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return None;
        }
        let bytes = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) };
        let password = String::from_utf8(bytes.to_vec()).ok();
        unsafe { LocalFree(output.pbData.cast()) };
        password
    }

    fn random_password() -> Result<String, String> {
        // BCryptGenRandom is the system CSPRNG; it is already linked through the crypto module.
        use windows_sys::Win32::Security::Cryptography::{
            BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        };
        let mut bytes = [0u8; 32];
        let status = unsafe {
            BCryptGenRandom(
                std::ptr::null_mut(),
                bytes.as_mut_ptr(),
                bytes.len() as u32,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        };
        if status != 0 {
            return Err(format!("BCryptGenRandom failed: {status:#x}"));
        }
        const ALPHABET: &[u8] =
            b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%*-_";
        Ok(bytes
            .iter()
            .map(|byte| ALPHABET[*byte as usize % ALPHABET.len()] as char)
            .collect())
    }

    fn field(text: &str, name: &str) -> Option<String> {
        let key = format!("\"{name}\":");
        let start = text.find(&key)? + key.len();
        let rest = text[start..].trim_start();
        if let Some(quoted) = rest.strip_prefix('"') {
            let end = quoted.find('"')?;
            return Some(quoted[..end].to_string());
        }
        let end = rest
            .find(|ch: char| ch == ',' || ch == '}' || ch == '\n')
            .unwrap_or(rest.len());
        let value = rest[..end].trim();
        (!value.is_empty()).then(|| value.to_string())
    }

    fn encode_hex(bytes: &[u8]) -> String {
        const HEX: &[u8] = b"0123456789abcdef";
        let mut out = String::with_capacity(bytes.len() * 2);
        for byte in bytes {
            out.push(HEX[(byte >> 4) as usize] as char);
            out.push(HEX[(byte & 0x0f) as usize] as char);
        }
        out
    }

    fn decode_hex(text: &str) -> Option<Vec<u8>> {
        if text.len() % 2 != 0 {
            return None;
        }
        let mut out = Vec::with_capacity(text.len() / 2);
        let bytes = text.as_bytes();
        for pair in bytes.chunks_exact(2) {
            let high = (pair[0] as char).to_digit(16)?;
            let low = (pair[1] as char).to_digit(16)?;
            out.push(((high << 4) | low) as u8);
        }
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_access_does_not_pass_on_secret_like_variables() {
        assert!(secret_like_variable("OPENAI_API_KEY"));
        assert!(secret_like_variable("GITHUB_TOKEN"));
        assert!(secret_like_variable("client_secret"));
        assert!(secret_like_variable("DB_PASSWORD"));
        assert!(secret_like_variable("GIT_CONFIG_COUNT"));
        assert!(!secret_like_variable("PATH"));
        assert!(!secret_like_variable("USERPROFILE"));
        assert!(!secret_like_variable("APPDATA"));
    }

    #[test]
    fn full_access_prepares_without_setup_or_the_sandbox_token() {
        let engine = WindowsEngine::new().expect("a Windows shell is available");
        let root = std::env::temp_dir().join(format!("turno-full-{}", fresh_nanos()));
        std::fs::create_dir_all(&root).expect("test folder");
        let request = CommandRequest {
            script: "exit 0".into(),
            cwd: root.clone(),
            grant_root: root.clone(),
            grant_id: "full-test".into(),
            writable: true,
            env: Vec::new(),
            timeout: Duration::from_secs(30),
            background: false,
            github_token: None,
            blocked_localhost_ports: vec![],
            access: Access::Full,
        };
        let prepared = engine.prepare(&request).expect("full prepare");
        assert_eq!(engine.setup_attempts.load(Ordering::SeqCst), 0);
        let prepared = prepared.take::<WindowsPrepared>().expect("our prepared");
        assert!(prepared.full);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_declined_uac_is_the_two_windows_errors_that_mean_it() {
        assert!(setup_error_is_declined(1223));
        assert!(setup_error_is_declined(5));
        assert!(!setup_error_is_declined(87));
        assert!(!setup_error_is_declined(2));
    }
}
