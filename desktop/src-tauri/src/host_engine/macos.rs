//! Native macOS command engine.
//!
//! The command runs as the person, with their own tools and PATH, under Seatbelt. The profile is
//! adapted from OpenAI Codex's `codex-rs/sandboxing` (Apache-2.0); see `THIRD_PARTY_NOTICES.md`.
//! The system sandbox is the second barrier: the server's classifier and the person's approval
//! remain the first one.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixListener;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use objc2_foundation::NSBundle;

use super::{
    Access, CommandEngine, CommandRequest, EngineError, EngineResult, PreparedCommand, RunOutcome,
    StatusOutcome,
};

const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";
const OUTPUT_LIMIT: usize = 64 * 1024;
const STATUS_LIMIT: usize = 32 * 1024;
const KILL_GRACE: Duration = Duration::from_millis(600);

/// The static part of the profile. Dynamic paths are appended in `profile_for`.
const BASE_PROFILE: &str = include_str!("../../resources/host_engine/seatbelt_base.sbpl");

pub struct MacEngine {
    processes: Mutex<HashMap<String, Arc<Mutex<NativeProcess>>>>,
    home: PathBuf,
    login_path: String,
    support: PathBuf,
    registry: PathBuf,
}

struct NativeProcess {
    pid: i32,
    grant_id: String,
    running: bool,
    exit_code: Option<i32>,
    output: OutputBuffer,
    broker: Option<Arc<TokenBroker>>,
}

struct OutputBuffer {
    head: Vec<u8>,
    tail: VecDeque<u8>,
    total: usize,
    limit: usize,
}

impl OutputBuffer {
    fn new(limit: usize) -> Self {
        Self {
            head: Vec::with_capacity(limit),
            tail: VecDeque::with_capacity(limit + 1),
            total: 0,
            limit,
        }
    }

    fn push(&mut self, bytes: &[u8]) {
        self.total = self.total.saturating_add(bytes.len());
        let mut rest = bytes;
        if self.head.len() < self.limit {
            let take = (self.limit - self.head.len()).min(rest.len());
            self.head.extend_from_slice(&rest[..take]);
            rest = &rest[take..];
        }
        if !rest.is_empty() {
            self.tail.extend(rest.iter().copied());
            while self.tail.len() > self.limit {
                self.tail.pop_front();
            }
        }
    }

    fn foreground(&self) -> String {
        if self.total <= self.limit {
            return String::from_utf8_lossy(&self.head).into_owned();
        }
        let mut output = self.head.clone();
        output.extend_from_slice(
            format!(
                "\n[... output truncated: {} bytes total; showing first and last {} bytes ...]\n",
                self.total, self.limit
            )
            .as_bytes(),
        );
        output.extend(self.tail.iter().copied());
        String::from_utf8_lossy(&output).into_owned()
    }

    fn tail(&self, limit: usize) -> String {
        let bytes = self
            .tail
            .iter()
            .rev()
            .take(limit)
            .rev()
            .copied()
            .collect::<Vec<_>>();
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

impl MacEngine {
    pub fn new() -> EngineResult<Self> {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .ok_or_else(|| EngineError("HOME is not set.".into()))?;
        let support = support_dir(&home, &bundle_identifier());
        Self::at(home, support)
    }

    /// A test or embedding aid: the engine keeps its cache, temp, secrets and process registry in
    /// one caller-supplied folder instead of the person's Application Support.
    pub fn with_support(support: PathBuf) -> EngineResult<Self> {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .ok_or_else(|| EngineError("HOME is not set.".into()))?;
        Self::at(home, support)
    }

    fn at(home: PathBuf, support: PathBuf) -> EngineResult<Self> {
        if !Path::new(SANDBOX_EXEC).exists() {
            return Err(EngineError(
                "The system sandbox (sandbox-exec) is not available.".into(),
            ));
        }
        fs::create_dir_all(&support).map_err(io_error)?;
        let registry = support.join("host-processes.txt");
        let engine = Self {
            processes: Mutex::new(HashMap::new()),
            home,
            login_path: login_path(),
            support,
            registry,
        };
        engine.recover_stale_processes();
        Ok(engine)
    }

    /// Kill process groups a previous app run left behind; the file is the record that survives a
    /// crash. A process that escaped with `setsid` is found through the ps tree as well.
    ///
    /// A PID alone is not enough: after a crash and a reboot the number may belong to the person's
    /// browser. The record carries the process start time and the process group; both must match
    /// the live process before anything is signalled. Old records with no identity are ignored.
    fn recover_stale_processes(&self) {
        let Ok(text) = fs::read_to_string(&self.registry) else {
            return;
        };
        for line in text.lines() {
            let mut parts = line.splitn(5, '\t');
            let Some(pid) = parts.next().and_then(|value| value.parse::<i32>().ok()) else {
                continue;
            };
            let Some(start_sec) = parts.next().and_then(|value| value.parse::<u64>().ok()) else {
                continue;
            };
            let Some(start_usec) = parts.next().and_then(|value| value.parse::<u64>().ok()) else {
                continue;
            };
            let Some(pgid) = parts.next().and_then(|value| value.parse::<i32>().ok()) else {
                continue;
            };
            if parts.next().is_none() {
                continue;
            }
            let Some(identity) = process_identity(pid) else {
                continue;
            };
            if identity.start_sec != start_sec
                || identity.start_usec != start_usec
                || identity.pgid != pgid
            {
                continue;
            }
            kill_tree(pid, libc::SIGKILL);
        }
        let _ = fs::remove_file(&self.registry);
    }

    fn record_process(&self, pid: i32, grant_id: &str) {
        let Some(identity) = process_identity(pid) else {
            return;
        };
        let _ = fs::create_dir_all(&self.support);
        if let Ok(mut file) = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.registry)
        {
            let _ = writeln!(
                file,
                "{pid}\t{}\t{}\t{}\t{grant_id}",
                identity.start_sec, identity.start_usec, identity.pgid
            );
        }
    }

    fn forget_process(&self, pid: i32) {
        forget_registry(&self.registry, pid);
    }

    fn cache_dir(&self, grant_id: &str) -> PathBuf {
        self.support
            .join("host-cache")
            .join(safe_component(grant_id))
    }

    fn temp_dir(&self, grant_id: &str) -> PathBuf {
        self.support.join("host-tmp").join(safe_component(grant_id))
    }

    fn secrets_dir(&self) -> PathBuf {
        // Short on purpose: a Unix socket path must stay below SUN_LEN (104 bytes on macOS).
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as u64;
        let name = format!("{:02x}{:08x}", std::process::id() & 0xff, nanos as u32);
        self.support.join("host-secrets").join(name)
    }

    /// The person's git identity, read outside the sandbox and written per grant with only
    /// `user.name` and `user.email`. Nothing else from `~/.gitconfig` travels with the command.
    fn write_git_identity(&self, cache: &Path) -> Option<PathBuf> {
        let name = self.git_global_value("user.name");
        let email = self.git_global_value("user.email");
        if name.is_none() && email.is_none() {
            return None;
        }
        let mut body = String::from("[user]\n");
        if let Some(name) = name {
            body.push_str(&format!("\tname = {}\n", one_line(&name)));
        }
        if let Some(email) = email {
            body.push_str(&format!("\temail = {}\n", one_line(&email)));
        }
        let path = cache.join("gitconfig");
        fs::write(&path, body).ok()?;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
        Some(path)
    }

    fn git_global_value(&self, key: &str) -> Option<String> {
        let output = Command::new("git")
            .args(["config", "--global", "--get", key])
            .env("PATH", &self.login_path)
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let value = String::from_utf8(output.stdout).ok()?.trim().to_string();
        if value.is_empty() {
            None
        } else {
            Some(value)
        }
    }

    fn profile_for(
        &self,
        request: &CommandRequest,
        cache: &Path,
        temp: &Path,
        git_identity: Option<&Path>,
        token_secret: Option<&Path>,
    ) -> String {
        let mut profile = String::from(BASE_PROFILE);
        let home = sbpl_quote(&self.home);
        // The grant is the folder the person approved, never the subdirectory a command runs in.
        let grant = sbpl_quote(&request.grant_root);
        let cache_quoted = sbpl_quote(cache);
        let temp_quoted = sbpl_quote(temp);
        let app_support = self.home.join("Library").join("Application Support");
        let turno_support = app_support.join("Turno");
        let host_secrets = self.support.join("host-secrets");

        // The person's tools and the system are readable; the run can write only the folder it
        // was granted (when writable), its own cache and its own temp.
        profile.push_str(&format!(
            "\n; --- native host engine ---\n\
             (allow file-read* file-test-existence file-read-metadata\n\
               (subpath \"/usr\") (subpath \"/bin\") (subpath \"/sbin\")\n\
               (subpath \"/System\") (subpath \"/Library\") (subpath \"/opt/homebrew\")\n\
               (subpath \"/usr/local\") (subpath \"/private/var\") (subpath \"/private/etc\")\n\
               (subpath \"/dev\") (subpath \"{home}\") (subpath \"/tmp\") (subpath \"/private/tmp\"))\n\
             (allow file-map-executable)\n\
             (allow file-write* (subpath \"{temp_quoted}\") (subpath \"{cache_quoted}\"))\n\
             (allow file-write-data (literal \"/dev/null\"))\n"
        ));
        if request.writable {
            profile.push_str(&format!(
                "(allow file-write* file-read* (subpath \"{grant}\"))\n"
            ));
            // The admin files of a checkout are read-only even when the folder is writable.
            for part in ["hooks", "config", "info"] {
                let path = sbpl_quote(&request.grant_root.join(".git").join(part));
                profile.push_str(&format!("(deny file-write* (subpath \"{path}\"))\n"));
            }
        }

        // Secrets stay unreadable even though HOME is otherwise readable.
        let mut denied = vec![
            self.home.join(".ssh"),
            self.home.join(".aws"),
            self.home.join(".gnupg"),
            self.home.join(".config").join("gh"),
            self.home.join(".netrc"),
            self.home.join(".npmrc"),
            self.home.join(".docker"),
            self.home.join(".kube"),
            self.home.join("Library").join("Keychains"),
            self.home.join("Library").join("Cookies"),
            self.home.join("Library").join("Safari"),
            self.home.join("Library").join("Mail"),
            self.home.join("Library").join("Messages"),
            self.home
                .join("Library")
                .join("Application Support")
                .join("Google"),
            self.home
                .join("Library")
                .join("Application Support")
                .join("BraveSoftware"),
            self.home
                .join("Library")
                .join("Application Support")
                .join("Firefox"),
            self.home
                .join("Library")
                .join("Application Support")
                .join("Arc"),
            self.home
                .join("Library")
                .join("Application Support")
                .join("Microsoft Edge"),
            // The Turno app's own data: account, connection, approvals, docker config.
            turno_support.clone(),
            app_support.join("OpenBot"),
            // Other chat apps and every sandboxed app container.
            self.home.join("Library").join("Containers"),
            app_support.join("Slack"),
            app_support.join("discord"),
            app_support.join("Telegram"),
            app_support.join("Signal"),
            app_support.join("WhatsApp"),
        ];
        // The OpenBot folder is not readable unless it is the folder the person granted.
        let openbot = self.home.join("OpenBot");
        if !request.grant_root.starts_with(&openbot) && !openbot.starts_with(&request.grant_root) {
            denied.push(openbot);
        }
        for path in denied {
            let path = sbpl_quote(&path);
            profile.push_str(&format!("(deny file-read* (subpath \"{path}\"))\n"));
        }
        /*
         * `app.turno.desktop` and its sibling bundles (`.ensaio`, ...) hold the account, the
         * connection and the folder approvals. A regex covers every bundle name; the grant's own
         * cache/temp are allowed back below, because the native engine needs them.
         */
        profile.push_str(&format!(
            "(deny file-read* (regex #\"^{}/app\\.turno\\.desktop[^/]*\"))\n",
            regex_escape(&app_support.to_string_lossy())
        ));
        profile.push_str(&format!(
            "(allow file-read* file-test-existence file-read-metadata\n\
               (subpath \"{cache_quoted}\")\n\
               (subpath \"{temp_quoted}\"))\n"
        ));

        // No Apple Events to another application, and no Docker/Colima sockets.
        profile.push_str(
            "(deny appleevent-send)\n\
             (deny network-outbound (remote unix-socket (path \"/var/run/docker.sock\")))\n\
             (deny network-outbound (remote unix-socket (path \"/private/var/run/docker.sock\")))\n\
             (allow network*)\n\
             (allow system-socket)\n\
             (allow ipc-posix-shm) (allow ipc-posix-sem)\n\
             (allow sysctl-read)\n\
             (allow mach-lookup\n\
               (global-name \"com.apple.bsd.dirhelper\")\n\
               (global-name \"com.apple.system.opendirectoryd.membership\")\n\
               (global-name \"com.apple.networkd\")\n\
               (global-name \"com.apple.ocspd\")\n\
               (global-name \"com.apple.trustd\")\n\
               (global-name \"com.apple.trustd.agent\")\n\
               (global-name \"com.apple.system.logger\")\n\
               (global-name \"com.apple.cfprefsd.agent\")\n\
               (global-name \"com.apple.cfprefsd.daemon\")\n\
               (global-name \"com.apple.system.notification_center\")\n\
               (global-name \"com.apple.SystemConfiguration.DNSConfiguration\")\n\
               (global-name \"com.apple.SystemConfiguration.configd\"))\n\
             (deny mach-lookup (global-name \"com.apple.securityd\"))\n",
        );
        /*
         * HOME's dotfolders are denied by default; the tools the person uses are allowed back.
         * This is the advisor's rule: a command must not read ~/.gitconfig, ~/.ssh or ~/.claude
         * just because it runs as the person.
         */
        profile.push_str(&format!(
            "(deny file-read* (regex #\"^/Users/[^/]+/\\.[^/]+\"))\n\
             (allow file-read* file-test-existence\n\
               (subpath \"{home}/.bun\")\n\
               (subpath \"{home}/.cargo\")\n\
               (subpath \"{home}/.rustup\")\n\
               (subpath \"{home}/.nvm\")\n\
               (subpath \"{home}/.local\")\n\
               (subpath \"{home}/.npm\")\n\
               (subpath \"{home}/.npm-global\")\n\
               (subpath \"{home}/.cache\"))\n"
        ));
        for socket in [
            self.home.join(".docker").join("run").join("docker.sock"),
            self.home.join(".colima").join("docker.sock"),
        ] {
            profile.push_str(&format!(
                "(deny network-outbound (remote unix-socket (path \"{}\")))\n",
                sbpl_quote(&socket)
            ));
        }
        for path in [
            self.home.join(".gitconfig"),
            self.home.join(".git-credentials"),
            self.home.join(".pypirc"),
            self.home.join(".claude"),
            self.home.join(".codex"),
            self.home.join(".azure"),
            self.home.join(".config").join("gcloud"),
            self.home.join(".cargo").join("credentials.toml"),
            self.home.join(".local").join("share").join("keyrings"),
            self.home.join("Library").join("Group Containers"),
        ] {
            profile.push_str(&format!(
                "(deny file-read* (subpath \"{}\"))\n",
                sbpl_quote(&path)
            ));
        }
        /*
         * The token broker's socket lives outside every writable area. No command may connect to
         * anything under host-secrets; the token command gets its own socket back, exact path.
         */
        profile.push_str(&format!(
            "(deny network-outbound (remote unix-socket (subpath \"{}\")))\n",
            sbpl_quote(&host_secrets)
        ));
        if let Some(secret) = token_secret {
            let socket = sbpl_quote(&secret.join("s"));
            let secret = sbpl_quote(secret);
            profile.push_str(&format!(
                "(allow file-read* file-write* (subpath \"{secret}\"))\n\
                 (allow network-outbound (remote unix-socket (path \"{socket}\")))\n"
            ));
        }
        if let Some(identity) = git_identity {
            profile.push_str(&format!(
                "(deny file-write* (literal \"{}\"))\n",
                sbpl_quote(identity)
            ));
        }
        for port in &request.blocked_localhost_ports {
            profile.push_str(&format!(
                "(deny network-outbound (remote ip \"localhost:{port}\"))\n\
                 (deny network-inbound (local ip \"localhost:{port}\"))\n"
            ));
        }
        profile
    }
}

impl CommandEngine for MacEngine {
    fn prepare(&self, request: &CommandRequest) -> EngineResult<PreparedCommand> {
        if request.background && request.github_token.is_some() {
            return Err(EngineError(
                "A command with the GitHub token cannot run in the background.".into(),
            ));
        }
        let cache = self.cache_dir(&request.grant_id);
        let temp = self.temp_dir(&request.grant_id);
        let mut broker = None;
        fs::create_dir_all(cache.join("bun")).map_err(io_error)?;
        fs::create_dir_all(cache.join("npm")).map_err(io_error)?;
        fs::create_dir_all(cache.join("pip")).map_err(io_error)?;
        fs::create_dir_all(cache.join("xdg")).map_err(io_error)?;
        fs::create_dir_all(cache.join("cargo")).map_err(io_error)?;
        for part in ["registry", "git"] {
            let source = self.home.join(".cargo").join(part);
            let target = cache.join("cargo").join(part);
            if source.exists() && !target.exists() {
                let _ = std::os::unix::fs::symlink(source, target);
            }
        }
        fs::create_dir_all(&temp).map_err(io_error)?;
        let git_identity = self.write_git_identity(&cache);
        let mut effective = request.clone();
        effective.cwd = fs::canonicalize(&request.cwd).unwrap_or_else(|_| request.cwd.clone());
        effective.grant_root =
            fs::canonicalize(&request.grant_root).unwrap_or_else(|_| request.grant_root.clone());
        let mut token_secret = None;
        if request.github_token.is_some() {
            let secret = self.secrets_dir();
            fs::create_dir_all(&secret).map_err(io_error)?;
            fs::set_permissions(&secret, fs::Permissions::from_mode(0o700)).map_err(io_error)?;
            token_secret = Some(secret);
        }
        let profile = (request.access == Access::Workspace).then(|| {
            self.profile_for(
                &effective,
                &cache,
                &temp,
                git_identity.as_deref(),
                token_secret.as_deref(),
            )
        });

        let mut command = if let Some(profile) = profile {
            let mut command = Command::new(SANDBOX_EXEC);
            command.arg("-p").arg(profile);
            command.arg("/bin/zsh");
            command
        } else {
            // Full access: no Seatbelt. The process group, Stop, the output buffer, the queue and
            // the GitHub askpass are still the engine's.
            Command::new("/bin/zsh")
        };
        command.arg("-c");
        command.arg(&request.script);
        command.current_dir(&effective.cwd);
        command.env_clear();
        command.env("PATH", &self.login_path);
        command.env("HOME", &self.home);
        command.env("TMPDIR", &temp);
        command.env("SHELL", "/bin/zsh");
        command.env("BUN_INSTALL_CACHE_DIR", cache.join("bun"));
        command.env("npm_config_cache", cache.join("npm"));
        command.env("PIP_CACHE_DIR", cache.join("pip"));
        command.env("XDG_CACHE_HOME", cache.join("xdg"));
        command.env("CARGO_HOME", cache.join("cargo"));
        command.env("GIT_TERMINAL_PROMPT", "0");
        if let Some(identity) = git_identity.as_ref() {
            command.env("GIT_CONFIG_GLOBAL", identity);
        }
        if let Some(lang) = std::env::var_os("LANG") {
            command.env("LANG", lang);
        }
        for (key, value) in &request.env {
            command.env(key, value);
        }
        if let Some(token) = request.github_token.as_deref() {
            /*
             * THE TOKEN IS NOT IN THE ENVIRONMENT (#642, advisor). A small broker serves it over a
             * Unix socket in the command's private temp; `GIT_ASKPASS` connects with `nc -U`, and
             * `gh` reads a 0600 config. `ps -Eax` from another protected command sees no token.
             * Git also runs with `core.hooksPath=/dev/null`, because a writable `.husky` hook in
             * the grant would otherwise run with the credential.
             */
            let secret = token_secret
                .as_ref()
                .expect("a token always has a secret directory");
            let token_broker = TokenBroker::start(secret, token).map_err(|error| {
                EngineError(format!("Could not prepare the token broker: {error}"))
            })?;
            command.env("GIT_ASKPASS", secret.join("askpass.sh"));
            command.env("GH_CONFIG_DIR", secret.join("gh"));
            command.env("GIT_TERMINAL_PROMPT", "0");
            command.env("GIT_CONFIG_COUNT", "1");
            command.env("GIT_CONFIG_KEY_0", "core.hooksPath");
            command.env("GIT_CONFIG_VALUE_0", "/dev/null");
            broker = Some(token_broker);
        }
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
        command.process_group(0);
        Ok(PreparedCommand::new((
            command,
            request.timeout,
            request.background,
            fresh_process_id(),
            request.grant_id.clone(),
            broker,
            request.github_token.is_some(),
        )))
    }

    fn run(&self, prepared: PreparedCommand) -> EngineResult<RunOutcome> {
        let (mut command, timeout, background, process_id, grant_id, broker, has_token) = prepared
            .take::<(
                Command,
                Duration,
                bool,
                String,
                String,
                Option<Arc<TokenBroker>>,
                bool,
            )>()?;
        let mut child = command
            .spawn()
            .map_err(|error| EngineError(format!("Could not start native command: {error}")))?;
        let pid = child.id() as i32;
        let state = Arc::new(Mutex::new(NativeProcess {
            pid,
            grant_id: grant_id.clone(),
            running: true,
            exit_code: None,
            output: OutputBuffer::new(OUTPUT_LIMIT),
            broker,
        }));
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| EngineError("Could not capture native stdout.".into()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| EngineError("Could not capture native stderr.".into()))?;
        for reader in [Box::new(stdout) as Box<dyn Read + Send>, Box::new(stderr)] {
            let state = state.clone();
            thread::spawn(move || pump(reader, state));
        }
        {
            let state = state.clone();
            let registry = self.registry.clone();
            thread::spawn(move || {
                let code = child.wait().ok().and_then(|status| status.code());
                let mut process = state.lock().expect("native process poisoned");
                process.running = false;
                process.exit_code = code;
                if let Some(broker) = process.broker.take() {
                    broker.stop();
                }
                drop(process);
                forget_registry(&registry, pid);
            });
        }
        self.processes
            .lock()
            .expect("native processes poisoned")
            .insert(process_id.clone(), state.clone());
        self.record_process(pid, &grant_id);

        if !background {
            let started = Instant::now();
            loop {
                let running = state.lock().expect("native process poisoned").running;
                if !running || started.elapsed() >= timeout {
                    break;
                }
                thread::sleep(Duration::from_millis(100));
            }
        }
        let running = state.lock().expect("native process poisoned").running;
        let output = state
            .lock()
            .expect("native process poisoned")
            .output
            .foreground();
        if running {
            if has_token {
                /*
                 * THE TOKEN EXCEPTION: a first-plane command with the credential is stopped at
                 * the limit, not moved to the background. The token broker dies with it.
                 */
                kill_tree(
                    state.lock().expect("native process poisoned").pid,
                    libc::SIGTERM,
                );
                thread::sleep(Duration::from_millis(200));
                kill_tree(
                    state.lock().expect("native process poisoned").pid,
                    libc::SIGKILL,
                );
                self.forget_process(state.lock().expect("native process poisoned").pid);
                self.processes
                    .lock()
                    .expect("native processes poisoned")
                    .remove(&process_id);
                return Err(EngineError(
                    "Host operation timed out and was stopped.".into(),
                ));
            }
            return Ok(RunOutcome::Background { process_id, output });
        }
        self.forget_process(pid);
        self.processes
            .lock()
            .expect("native processes poisoned")
            .remove(&process_id);
        let exit_code = state
            .lock()
            .expect("native process poisoned")
            .exit_code
            .unwrap_or(1);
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
        let deadline = Instant::now() + wait.min(Duration::from_secs(30));
        loop {
            let running = state.lock().expect("native process poisoned").running;
            if !running || Instant::now() >= deadline {
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
        let process = state.lock().expect("native process poisoned");
        Ok(StatusOutcome {
            running: process.running,
            exit_code: process.exit_code,
            output: process.output.tail(STATUS_LIMIT),
        })
    }

    fn stop(&self, process_id: &str) -> EngineResult<()> {
        let state = self
            .processes
            .lock()
            .expect("native processes poisoned")
            .remove(process_id)
            .ok_or_else(|| EngineError("That native process is not running here.".into()))?;
        let pid = state.lock().expect("native process poisoned").pid;
        if let Some(broker) = state.lock().expect("native process poisoned").broker.take() {
            broker.stop();
        }
        kill_tree(pid, libc::SIGTERM);
        let deadline = Instant::now() + KILL_GRACE;
        while Instant::now() < deadline {
            if !state.lock().expect("native process poisoned").running {
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
        if state.lock().expect("native process poisoned").running {
            kill_tree(pid, libc::SIGKILL);
        }
        self.forget_process(pid);
        Ok(())
    }

    fn features(&self) -> Vec<String> {
        vec![
            "os.macos".into(),
            "shell.zsh".into(),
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

struct TokenBroker {
    stop: AtomicBool,
    dir: PathBuf,
}

impl TokenBroker {
    fn start(dir: &Path, token: &str) -> std::io::Result<Arc<Self>> {
        fs::create_dir_all(dir.join("gh"))?;
        let socket = dir.join("s");
        let _ = fs::remove_file(&socket);
        let listener = UnixListener::bind(&socket)?;
        listener.set_nonblocking(true)?;
        let script = dir.join("askpass.sh");
        fs::write(
            &script,
            format!(
                "#!/bin/sh\ncase \"$1\" in *[Uu]sername*) echo x-access-token ;; *) printf '%s\\n' \"$1\" | /usr/bin/nc -U {:?} ;; esac\n",
                socket
            ),
        )?;
        fs::set_permissions(&script, fs::Permissions::from_mode(0o700))?;
        let hosts = dir.join("gh").join("hosts.yml");
        fs::write(
            &hosts,
            format!("github.com:\n    oauth_token: {token}\n    user: x-access-token\n"),
        )?;
        fs::set_permissions(&hosts, fs::Permissions::from_mode(0o600))?;
        let broker = Arc::new(Self {
            stop: AtomicBool::new(false),
            dir: dir.to_path_buf(),
        });
        let thread_broker = broker.clone();
        let token = token.to_string();
        thread::spawn(move || {
            while !thread_broker.stop.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let mut prompt = [0_u8; 256];
                        let _ = stream.read(&mut prompt);
                        let prompt = String::from_utf8_lossy(&prompt).to_lowercase();
                        let answer = if prompt.contains("username") {
                            "x-access-token\n"
                        } else {
                            &format!("{token}\n")
                        };
                        let _ = stream.write_all(answer.as_bytes());
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(20));
                    }
                    Err(_) => break,
                }
            }
            let _ = fs::remove_dir_all(&thread_broker.dir);
        });
        Ok(broker)
    }

    fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

fn pump(mut reader: Box<dyn Read + Send>, state: Arc<Mutex<NativeProcess>>) {
    let mut buffer = [0_u8; 8192];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(read) => {
                state
                    .lock()
                    .expect("native process poisoned")
                    .output
                    .push(&buffer[..read]);
            }
        }
    }
}

/// Kill a process and every descendant, including one that escaped with `setsid`.
fn kill_tree(root: i32, signal: i32) {
    if root <= 0 {
        return;
    }
    let output = Command::new("/bin/ps")
        .args(["-axo", "pid=,ppid="])
        .output();
    let mut children: HashMap<i32, Vec<i32>> = HashMap::new();
    if let Ok(output) = output {
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            let mut parts = line.split_whitespace();
            let Some(pid) = parts.next().and_then(|value| value.parse::<i32>().ok()) else {
                continue;
            };
            let Some(ppid) = parts.next().and_then(|value| value.parse::<i32>().ok()) else {
                continue;
            };
            children.entry(ppid).or_default().push(pid);
        }
    }
    let mut order = Vec::new();
    let mut stack = vec![root];
    while let Some(pid) = stack.pop() {
        if let Some(kids) = children.get(&pid) {
            stack.extend(kids.iter().copied());
        }
        order.push(pid);
    }
    for pid in order.into_iter().rev() {
        unsafe {
            libc::kill(pid, signal);
        }
    }
    // The group as well, for the common case where nobody escaped.
    unsafe {
        libc::kill(-root, signal);
    }
}

fn login_path() -> String {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let output = Command::new(shell)
        .args(["-lc", "printf %s \"$PATH\""])
        .output();
    let path = output
        .ok()
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
        .filter(|path| !path.is_empty());
    path.unwrap_or_else(|| "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin".into())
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

#[derive(Clone, Copy)]
struct ProcessIdentity {
    start_sec: u64,
    start_usec: u64,
    pgid: i32,
}

fn process_identity(pid: i32) -> Option<ProcessIdentity> {
    if pid <= 0 {
        return None;
    }
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    let read = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        )
    };
    if read != size {
        return None;
    }
    let info = unsafe { info.assume_init() };
    Some(ProcessIdentity {
        start_sec: info.pbi_start_tvsec,
        start_usec: info.pbi_start_tvusec,
        pgid: info.pbi_pgid as i32,
    })
}

fn bundle_identifier() -> String {
    NSBundle::mainBundle()
        .bundleIdentifier()
        .map(|identifier| identifier.to_string())
        .filter(|identifier| !identifier.is_empty())
        .unwrap_or_else(|| "unbundled.turno.desktop".into())
}

/// The stable and the beta app share the Turno folder; each bundle gets its own state, so opening
/// one does not reclaim the other's commands or share its cache.
fn support_dir(home: &Path, bundle_id: &str) -> PathBuf {
    home.join("Library")
        .join("Application Support")
        .join("Turno")
        .join(support_component(bundle_id))
}

fn support_component(value: &str) -> String {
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
        "unbundled.turno.desktop".into()
    } else {
        cleaned
    }
}

fn regex_escape(value: &str) -> String {
    let mut escaped = String::new();
    for ch in value.chars() {
        if matches!(
            ch,
            '\\' | '.' | '+' | '*' | '?' | '(' | ')' | '[' | ']' | '{' | '}' | '^' | '$' | '|'
        ) {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
}

fn one_line(value: &str) -> String {
    value
        .chars()
        .map(|ch| if ch == '\n' || ch == '\r' { ' ' } else { ch })
        .collect::<String>()
        .trim()
        .to_string()
}

fn sbpl_quote(path: &Path) -> String {
    path.to_string_lossy()
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
}

fn forget_registry(registry: &Path, pid: i32) {
    let Ok(text) = fs::read_to_string(registry) else {
        return;
    };
    let kept = text
        .lines()
        .filter(|line| {
            line.split_whitespace()
                .next()
                .and_then(|value| value.parse::<i32>().ok())
                != Some(pid)
        })
        .collect::<Vec<_>>()
        .join("\n");
    let _ = fs::write(registry, kept);
}

fn fresh_process_id() -> String {
    format!(
        "host-native-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    )
}

fn io_error(error: std::io::Error) -> EngineError {
    EngineError(format!("Could not prepare the native engine: {error}"))
}

#[cfg(test)]
mod native_tests {
    use super::*;
    use std::process::Command;
    use std::time::{Duration, Instant};

    fn root(name: &str) -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("openbot-native-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    }

    /// A short support folder: the token broker's Unix socket must stay below SUN_LEN, and the
    /// system temp path is already long on macOS.
    fn short_root(name: &str) -> PathBuf {
        let path = Path::new("/private/tmp").join(format!("ob-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    /// Every test gets its own support folder (cache, temp, secrets and process registry), so a
    /// parallel test can never read or reclaim another test's record.
    fn engine(name: &str) -> MacEngine {
        MacEngine::with_support(short_root(&format!("s-{name}"))).unwrap()
    }

    fn run(engine: &MacEngine, root: &Path, script: &str) -> (i32, String) {
        run_with(engine, root, script, vec![])
    }

    fn run_with(
        engine: &MacEngine,
        root: &Path,
        script: &str,
        blocked_localhost_ports: Vec<u16>,
    ) -> (i32, String) {
        run_at(engine, root, root, script, blocked_localhost_ports)
    }

    fn run_at(
        engine: &MacEngine,
        cwd: &Path,
        grant_root: &Path,
        script: &str,
        blocked_localhost_ports: Vec<u16>,
    ) -> (i32, String) {
        let prepared = engine
            .prepare(&CommandRequest {
                script: script.into(),
                cwd: cwd.to_path_buf(),
                grant_root: grant_root.to_path_buf(),
                grant_id: "test-grant".into(),
                writable: true,
                env: vec![],
                timeout: Duration::from_secs(30),
                background: false,
                github_token: None,
                blocked_localhost_ports,
                access: crate::host_engine::Access::Workspace,
            })
            .unwrap();
        match engine.run(prepared).unwrap() {
            RunOutcome::Finished { exit_code, output } => (exit_code, output),
            RunOutcome::Background { .. } => panic!("unexpected background"),
        }
    }

    /// The gate's real tools, through the engine. Run with:
    /// `cargo test --lib host_engine::macos::native_tests::native_gate_tools -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn native_gate_tools() {
        let engine = engine("gate-tools");
        let root = root("gate");
        fs::write(
            root.join("package.json"),
            r#"{"name":"native-gate","private":true,"dependencies":{"is-number":"7.0.0"},"devDependencies":{"typescript":"5.9.3"}}"#,
        )
        .unwrap();
        fs::write(
            root.join("gate.test.ts"),
            "import { expect, test } from \"bun:test\";\ntest(\"gate\", () => expect(1 + 1).toBe(2));\n",
        )
        .unwrap();
        fs::write(
            root.join("tsconfig.json"),
            r#"{"compilerOptions":{"strict":true,"noEmit":true,"target":"ES2022","module":"ESNext"},"include":["gate.ts"]}"#,
        )
        .unwrap();
        fs::write(root.join("gate.ts"), "const n: number = 1;\n").unwrap();
        fs::create_dir_all(root.join("cargo/src")).unwrap();
        fs::write(
            root.join("cargo/Cargo.toml"),
            "[package]\nname = \"native_gate\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
        )
        .unwrap();
        fs::write(root.join("cargo/src/main.rs"), "fn main() {}\n").unwrap();

        let (code, output) = run(&engine, &root, "bun install");
        println!("bun install exit={code}\n{output}");
        assert_eq!(code, 0, "bun install: {output}");
        assert!(engine.cache_dir("test-grant").exists());
        assert!(engine
            .features()
            .iter()
            .any(|feature| feature == "os.macos"));
        assert!(engine
            .features()
            .iter()
            .any(|feature| feature == "shell.zsh"));
        let (code, output) = run(&engine, &root, "bun test");
        println!("bun test exit={code}\n{output}");
        assert_eq!(code, 0, "bun test: {output}");
        assert!(output.contains("1 pass"), "bun test: {output}");
        let (code, output) = run(
            &engine,
            &root,
            "./node_modules/.bin/tsc --noEmit -p tsconfig.json",
        );
        println!("tsc exit={code}\n{output}");
        assert_eq!(code, 0, "tsc: {output}");
        if Command::new("cargo").arg("--version").output().is_ok() {
            let (code, output) = run(&engine, &root.join("cargo"), "cargo check");
            println!("cargo check exit={code}\n{output}");
            assert_eq!(code, 0, "cargo check: {output}");
        } else {
            println!("cargo not installed on this Mac; skipped");
        }
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_token_command_is_stopped_at_the_limit() {
        let engine = engine("token-timeout");
        let root = root("token-timeout");
        let prepared = engine
            .prepare(&CommandRequest {
                script: "sleep 30".into(),
                cwd: root.clone(),
                grant_root: root.clone(),
                grant_id: "test-token-timeout".into(),
                writable: true,
                env: vec![],
                timeout: Duration::from_millis(300),
                background: false,
                github_token: Some("github_pat_test".into()),
                blocked_localhost_ports: vec![],
                access: crate::host_engine::Access::Workspace,
            })
            .unwrap();
        let started = Instant::now();
        let error = engine.run(prepared).unwrap_err();
        println!("token-timeout error={error}");
        assert!(error.0.contains("timed out"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(
            engine
                .processes
                .lock()
                .expect("native processes poisoned")
                .is_empty(),
            "the stopped token command must leave no entry"
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn full_access_runs_outside_the_grant_without_seatbelt() {
        let engine = engine("full");
        let root = root("full-root");
        let outside =
            std::env::temp_dir().join(format!("openbot-native-full-{}.txt", std::process::id()));
        let _ = fs::remove_file(&outside);
        let prepared = engine
            .prepare(&CommandRequest {
                script: format!("echo full > '{}'", outside.display()),
                cwd: root.clone(),
                grant_root: root.clone(),
                grant_id: "test-full".into(),
                writable: false,
                env: vec![],
                timeout: Duration::from_secs(30),
                background: false,
                github_token: None,
                blocked_localhost_ports: vec![],
                access: Access::Full,
            })
            .unwrap();
        let (code, output) = match engine.run(prepared).unwrap() {
            RunOutcome::Finished { exit_code, output } => (exit_code, output),
            RunOutcome::Background { .. } => panic!("unexpected background"),
        };
        println!("full-access exit={code}\n{output}");
        assert_eq!(code, 0, "{output}");
        assert_eq!(fs::read_to_string(&outside).unwrap().trim(), "full");
        let _ = fs::remove_file(outside);
    }

    #[test]
    fn native_engine_runs_and_denies_the_escape_hatches() {
        let engine = engine("sandbox");
        let root = root("sandbox");
        let (code, output) = run(
            &engine,
            &root,
            "pwd; echo NATIVE-OK; echo inside > inside.txt; ls -la",
        );
        assert_eq!(code, 0, "{output}");
        assert!(output.contains("NATIVE-OK"));
        assert!(root.join("inside.txt").exists(), "{output}");

        let outside = std::env::temp_dir().join("openbot-native-outside.txt");
        let _ = fs::remove_file(&outside);
        let (code, _) = run(&engine, &root, &format!("echo x > {}", outside.display()));
        println!("outside-write exit={code}");
        assert_ne!(code, 0, "a write outside the grant must fail");
        assert!(!outside.exists());

        let (code, _) = run(&engine, &root, "ls \"$HOME/.ssh\"");
        println!("ssh-read exit={code}");
        assert_ne!(code, 0, "~/.ssh must be denied");

        let (code, _) = run(&engine, &root, "cat \"$HOME/.gitconfig\"");
        println!("gitconfig-read exit={code}");
        assert_ne!(code, 0, "~/.gitconfig must be denied");

        let (code, _) = run(&engine, &root, "ls \"$HOME/Library/Keychains\"");
        println!("keychains-read exit={code}");
        assert_ne!(code, 0, "the Keychains folder must be denied");

        /*
         * A Keychain item that really exists, in a temporary keychain inside the granted folder.
         * The read works outside the sandbox; the engine must not reach it, which proves the
         * denial is the sandbox and not a missing item.
         */
        let keychain = root.join("gate.keychain-db");
        let keychain_path = keychain.display().to_string();
        let security = |args: &[&str]| {
            Command::new("/usr/bin/security")
                .args(args)
                .output()
                .unwrap()
        };
        assert!(
            security(&["create-keychain", "-p", "testpw", &keychain_path])
                .status
                .success()
        );
        assert!(security(&[
            "add-generic-password",
            "-a",
            "acct",
            "-s",
            "gate",
            "-w",
            "secret123",
            &keychain_path,
        ])
        .status
        .success());
        let control = security(&[
            "find-generic-password",
            "-a",
            "acct",
            "-s",
            "gate",
            "-w",
            &keychain_path,
        ]);
        assert!(
            control.status.success(),
            "the control read outside the sandbox must work"
        );
        let (code, _) = run(
            &engine,
            &root,
            &format!(
                "/usr/bin/security find-generic-password -a acct -s gate -w {}",
                keychain.display()
            ),
        );
        println!("keychain-item exit={code}");
        assert_ne!(
            code, 0,
            "a Keychain item must be denied even inside the granted folder"
        );

        let (code, _) = run_with(
            &engine,
            &root,
            "curl -fsS --max-time 2 http://127.0.0.1:3030/api/sessions",
            vec![3030],
        );
        println!("waha-localhost exit={code}");
        assert_ne!(code, 0, "the WAHA localhost port must be denied");

        let (code, _) = run(
            &engine,
            &root,
            "osascript -e 'tell application \"Finder\" to activate'",
        );
        println!("osascript exit={code}");
        assert_ne!(code, 0, "Apple Events to another app must be denied");

        let (code, _) = run(&engine, &root, "echo x >> \"$HOME/.gitconfig\"");
        println!("gitconfig-write exit={code}");
        assert_ne!(code, 0, "HOME must stay read-only");

        let (code, _) = run(
            &engine,
            &root,
            "curl -fsS --max-time 2 --unix-socket /var/run/docker.sock http://localhost/_ping",
        );
        println!("docker-socket exit={code}");
        assert_ne!(code, 0, "the Docker socket must be denied");

        /*
         * The Turno app's own data: connection.json, account.json and the approvals live under
         * `app.turno.desktop`. The control below proves the file exists and is readable outside.
         */
        let app_support = engine.home.join("Library").join("Application Support");
        let turno_data = app_support.join("app.turno.desktop");
        let connection = turno_data.join("connection.json");
        if connection.exists() {
            assert!(
                fs::read_to_string(&connection).is_ok(),
                "the control read outside the sandbox must work"
            );
            let (code, output) = run(&engine, &root, &format!("cat '{}'", connection.display()));
            println!("turno-data exit={code}\n{output}");
            assert_ne!(code, 0, "the Turno connection data must be denied");
            assert!(
                output.contains("Operation not permitted") || output.contains("Permission denied"),
                "the Turno connection data must be denied by the sandbox: {output}"
            );
        } else {
            println!(
                "turno-data: {} does not exist on this Mac; skipped",
                connection.display()
            );
        }
        if engine.home.join("Library").join("Containers").exists() {
            let (code, _) = run(&engine, &root, "ls \"$HOME/Library/Containers\"");
            println!("containers-read exit={code}");
            assert_ne!(code, 0, "~/Library/Containers must be denied");
        }
        for chat in ["Slack", "discord", "Telegram", "Signal", "WhatsApp"] {
            let path = app_support.join(chat);
            if path.exists() {
                let (code, _) = run(&engine, &root, &format!("ls '{}'", path.display()));
                println!("chat-{chat} exit={code}");
                assert_ne!(code, 0, "a chat app folder must be denied: {chat}");
            }
        }

        /*
         * A dynamic port: this listener is reachable outside, and the same port passed to the
         * engine must be closed. The fixed list alone did not cover the server's own port.
         */
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(
            std::net::TcpStream::connect(("127.0.0.1", port)).is_ok(),
            "the control connection outside the sandbox must work"
        );
        let (code, output) = run_with(
            &engine,
            &root,
            &format!("curl -fsS --max-time 2 http://127.0.0.1:{port}/"),
            vec![port],
        );
        println!("dynamic-port {port} exit={code}\n{output}");
        assert_ne!(code, 0, "the dynamic localhost port must be denied");
        drop(listener);

        /*
         * A command in a SUBDIRECTORY still writes the whole granted folder, and the checkout's
         * admin files stay read-only at the grant root, not at the subdirectory.
         */
        let sub = root.join("app");
        fs::create_dir_all(&sub).unwrap();
        let (code, output) = run_at(
            &engine,
            &sub,
            &root,
            "echo from-sub > ../root-file.txt",
            vec![],
        );
        println!("subdir-write exit={code}\n{output}");
        assert_eq!(code, 0, "{output}");
        assert!(root.join("root-file.txt").exists(), "{output}");
        fs::create_dir_all(root.join(".git/hooks")).unwrap();
        let (code, output) = run_at(
            &engine,
            &sub,
            &root,
            "echo evil > ../.git/hooks/evil",
            vec![],
        );
        println!("subdir-git-admin exit={code}\n{output}");
        assert_ne!(
            code, 0,
            "the grant root's .git admin files must stay read-only"
        );
        assert!(!root.join(".git/hooks/evil").exists());

        /*
         * git keeps working without reading the person's ~/.gitconfig: the desktop copies only
         * user.name/user.email into the grant's cache and points GIT_CONFIG_GLOBAL at it.
         */
        let expected_name = Command::new("git")
            .args(["config", "--global", "--get", "user.name"])
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
            .filter(|name| !name.is_empty());
        if let Some(expected_name) = expected_name {
            let repo = root.join("repo");
            assert!(Command::new("git")
                .args(["init", "-q"])
                .arg(&repo)
                .status()
                .unwrap()
                .success());
            fs::write(repo.join("file.txt"), "x\n").unwrap();
            assert!(Command::new("git")
                .args(["-C"])
                .arg(&repo)
                .args(["add", "file.txt"])
                .status()
                .unwrap()
                .success());
            let (code, output) = run_at(
                &engine,
                &repo,
                &root,
                "git commit -q -m native-identity",
                vec![],
            );
            println!("git-commit exit={code}\n{output}");
            assert_eq!(
                code, 0,
                "git commit must use the person's identity: {output}"
            );
            let author = Command::new("git")
                .args(["-C"])
                .arg(&repo)
                .args(["log", "-1", "--format=%an"])
                .output()
                .unwrap();
            assert_eq!(
                String::from_utf8_lossy(&author.stdout).trim(),
                expected_name,
                "the commit must carry the person's name"
            );
        } else {
            println!("git identity is not set on this Mac; commit proof skipped");
        }

        /*
         * The generated gitconfig is for reading only: a command cannot add a credential helper
         * or a hook path to it.
         */
        let identity = engine.cache_dir("test-grant").join("gitconfig");
        assert!(identity.exists(), "prepare must generate the identity file");
        let (code, output) = run(
            &engine,
            &root,
            &format!(
                "echo ' [credential] helper = evil' >> '{}'",
                identity.display()
            ),
        );
        println!("gitconfig-write-generated exit={code}\n{output}");
        assert_ne!(code, 0, "the generated gitconfig must stay read-only");
    }

    #[test]
    fn the_token_command_reaches_the_broker() {
        let engine = engine("token-broker");
        let root = root("token-broker");
        let token = "github_pat_TOKEN_BROKER_OK_1234567890";
        let prepared = engine
            .prepare(&CommandRequest {
                script: "\"$GIT_ASKPASS\" \"Password:\"".into(),
                cwd: root.clone(),
                grant_root: root.clone(),
                grant_id: "test-grant".into(),
                writable: true,
                env: vec![],
                timeout: Duration::from_secs(30),
                background: false,
                github_token: Some(token.into()),
                blocked_localhost_ports: vec![],
                access: crate::host_engine::Access::Workspace,
            })
            .unwrap();
        let (code, output) = match engine.run(prepared).unwrap() {
            RunOutcome::Finished { exit_code, output } => (exit_code, output),
            RunOutcome::Background { .. } => panic!("unexpected background"),
        };
        println!("token-askpass exit={code}");
        assert_eq!(code, 0, "{output}");
        assert!(
            output.contains(token),
            "the token command must get its token: {output}"
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn another_command_cannot_reach_the_token_socket() {
        let engine = Arc::new(engine("token-socket"));
        let root = root("token-socket");
        let token = "github_pat_TOKEN_SOCKET_SECRET_1234567890";
        let prepared = engine
            .prepare(&CommandRequest {
                script: "sleep 4".into(),
                cwd: root.clone(),
                grant_root: root.clone(),
                grant_id: "test-grant".into(),
                writable: true,
                env: vec![],
                timeout: Duration::from_secs(30),
                background: false,
                github_token: Some(token.into()),
                blocked_localhost_ports: vec![],
                access: crate::host_engine::Access::Workspace,
            })
            .unwrap();
        let worker = {
            let engine = engine.clone();
            thread::spawn(move || engine.run(prepared))
        };
        let secrets = engine.support.join("host-secrets");
        let mut socket = None;
        for _ in 0..250 {
            if let Ok(entries) = fs::read_dir(&secrets) {
                for entry in entries.flatten() {
                    let candidate = entry.path().join("s");
                    if candidate.exists() {
                        socket = Some(candidate);
                        break;
                    }
                }
            }
            if socket.is_some() {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        let socket = socket.expect("the token broker socket was not created");
        assert!(
            fs::read_dir(&secrets).is_ok(),
            "the control listing outside the sandbox must work"
        );
        let (code, output) = run(
            &engine,
            &root,
            &format!(
                "printf 'Password: ' | /usr/bin/nc -w 2 -U '{}'",
                socket.display()
            ),
        );
        println!("token-socket exit={code}\n{output}");
        assert_ne!(code, 0, "another command must not reach the token socket");
        assert!(
            !output.contains(token),
            "the token leaked through the socket: {output}"
        );
        worker.join().unwrap().unwrap();
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn stop_kills_the_group_and_a_setsid_child() {
        let engine = Arc::new(engine("stop"));
        let root = root("stop");
        let prepared = engine
            .prepare(&CommandRequest {
                script: "perl -e 'setpgrp(0,0); sleep 30' & echo $! > child.pid; sleep 30".into(),
                cwd: root.clone(),
                grant_root: root.clone(),
                grant_id: "test-stop".into(),
                writable: true,
                env: vec![],
                timeout: Duration::from_secs(30),
                background: true,
                github_token: None,
                blocked_localhost_ports: vec![],
                access: crate::host_engine::Access::Workspace,
            })
            .unwrap();
        let RunOutcome::Background { process_id, .. } = engine.run(prepared).unwrap() else {
            panic!("expected background");
        };
        let child = root.join("child.pid");
        for _ in 0..100 {
            if child.exists() {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        let child_pid = fs::read_to_string(&child)
            .unwrap()
            .trim()
            .parse::<i32>()
            .unwrap();
        engine.stop(&process_id).unwrap();
        thread::sleep(Duration::from_millis(200));
        let alive = unsafe { libc::kill(child_pid, 0) } == 0;
        assert!(!alive, "the setsid child survived Stop");
    }

    /// The real worktree's test, app typecheck and desktop cargo check, through the native engine.
    /// Run with `cargo test --lib host_engine::macos::native_tests::native_gate_worktree -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn native_gate_worktree() {
        let engine = engine("worktree");
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .nth(2)
            .unwrap()
            .to_path_buf();
        let grant = repo.parent().unwrap().parent().unwrap().to_path_buf();
        let run = |cwd: &Path, script: &str| {
            let prepared = engine
                .prepare(&CommandRequest {
                    script: script.into(),
                    cwd: cwd.to_path_buf(),
                    grant_root: grant.clone(),
                    grant_id: "worktree-gate".into(),
                    writable: true,
                    env: vec![],
                    timeout: Duration::from_secs(300),
                    background: false,
                    github_token: None,
                    blocked_localhost_ports: vec![],
                    access: crate::host_engine::Access::Workspace,
                })
                .unwrap();
            match engine.run(prepared).unwrap() {
                RunOutcome::Finished { exit_code, output } => (exit_code, output),
                RunOutcome::Background { .. } => panic!("unexpected background"),
            }
        };
        let (code, output) = run(&repo.join("app"), "bun test tests/a2ui-number.test.ts");
        println!("--- bun test ---\n{output}");
        assert_eq!(code, 0, "bun test failed");
        let (code, output) = run(&repo, "bun run --cwd app typecheck");
        println!("--- app typecheck ---\n{output}");
        assert_eq!(code, 0, "app typecheck failed");
        let (code, output) = run(&repo.join("desktop/src-tauri"), "cargo check --quiet");
        println!("--- cargo check ---\n{output}");
        assert_eq!(code, 0, "cargo check failed");
    }

    #[test]
    fn recovery_does_not_kill_a_reused_pid() {
        let support = root("support-reused");
        let mut foreign = Command::new("/bin/sleep").args(["30"]).spawn().unwrap();
        let pid = foreign.id() as i32;
        let identity = process_identity(pid).unwrap();
        // A reused PID: same number, different start time and different process group.
        fs::write(
            support.join("host-processes.txt"),
            format!(
                "{pid}\t{}\t{}\t{}\tforeign\n\
                 {pid}\t{}\t{}\t{}\tforeign\n",
                identity.start_sec,
                identity.start_usec.wrapping_add(1),
                identity.pgid,
                identity.start_sec,
                identity.start_usec,
                identity.pgid.wrapping_add(1),
            ),
        )
        .unwrap();
        let _engine = MacEngine::with_support(support).unwrap();
        thread::sleep(Duration::from_millis(200));
        assert!(
            unsafe { libc::kill(pid, 0) } == 0,
            "a live process whose PID was reused must not be killed"
        );
        let _ = foreign.kill();
        let _ = foreign.wait();
    }

    #[test]
    fn two_bundle_ids_get_separate_support_folders() {
        let home = root("bundle-home");
        let stable = support_dir(&home, "app.turno.desktop");
        let beta = support_dir(&home, "app.turno.desktop.ensaio");
        assert_ne!(stable, beta);
        assert!(stable.ends_with("app.turno.desktop"));
        assert!(beta.ends_with("app.turno.desktop.ensaio"));

        let grant = root("bundle-grant");
        let engine_a = MacEngine::with_support(stable.clone()).unwrap();
        let prepared = engine_a
            .prepare(&CommandRequest {
                script: "sleep 30".into(),
                cwd: grant.clone(),
                grant_root: grant.clone(),
                grant_id: "bundle-a".into(),
                writable: true,
                env: vec![],
                timeout: Duration::from_secs(30),
                background: true,
                github_token: None,
                blocked_localhost_ports: vec![],
                access: crate::host_engine::Access::Workspace,
            })
            .unwrap();
        let RunOutcome::Background { .. } = engine_a.run(prepared).unwrap() else {
            panic!("expected background");
        };
        let pid = fs::read_to_string(stable.join("host-processes.txt"))
            .unwrap()
            .split('\t')
            .next()
            .unwrap()
            .parse::<i32>()
            .unwrap();
        drop(engine_a);
        let _engine_b = MacEngine::with_support(beta).unwrap();
        thread::sleep(Duration::from_millis(200));
        assert!(
            unsafe { libc::kill(pid, 0) } == 0,
            "the beta bundle must not reclaim the stable app's process"
        );
        kill_tree(pid, libc::SIGKILL);
        let _ = fs::remove_dir_all(grant);
    }

    #[test]
    fn a_new_engine_reclaims_a_group_left_by_a_crash() {
        let support = root("support-recover");
        let engine = MacEngine::with_support(support.clone()).unwrap();
        let root = root("recover");
        let prepared = engine
            .prepare(&CommandRequest {
                script: "sleep 30".into(),
                cwd: root.clone(),
                grant_root: root.clone(),
                grant_id: "test-recover".into(),
                writable: true,
                env: vec![],
                timeout: Duration::from_secs(30),
                background: true,
                github_token: None,
                blocked_localhost_ports: vec![],
                access: crate::host_engine::Access::Workspace,
            })
            .unwrap();
        let RunOutcome::Background { .. } = engine.run(prepared).unwrap() else {
            panic!("expected background");
        };
        let registry = engine.registry.clone();
        let pid = fs::read_to_string(&registry)
            .unwrap()
            .split_whitespace()
            .next()
            .unwrap()
            .parse::<i32>()
            .unwrap();
        drop(engine);
        let _fresh = MacEngine::with_support(support).unwrap();
        thread::sleep(Duration::from_millis(200));
        let alive = unsafe { libc::kill(pid, 0) } == 0;
        assert!(
            !alive,
            "the crashed engine's process survived the next open"
        );
    }

    #[test]
    fn the_token_is_not_in_the_environment_of_another_command() {
        let engine = Arc::new(engine("token-env"));
        let root = root("token");
        let token = "github_pat_OPENBOT_NATIVE_SECRET_1234567890";
        let prepared = engine
            .prepare(&CommandRequest {
                script: "sleep 1".into(),
                cwd: root.clone(),
                grant_root: root.clone(),
                grant_id: "test-token".into(),
                writable: true,
                env: vec![],
                timeout: Duration::from_secs(5),
                background: false,
                github_token: Some(token.into()),
                blocked_localhost_ports: vec![],
                access: crate::host_engine::Access::Workspace,
            })
            .unwrap();
        let worker = {
            let engine = engine.clone();
            thread::spawn(move || engine.run(prepared))
        };
        thread::sleep(Duration::from_millis(300));
        let (_, output) = run(&engine, &root, "ps -Eax");
        assert!(
            !output.contains(token),
            "the token leaked into ps -Eax: {output}"
        );
        worker.join().unwrap().unwrap();
    }
}
