//! The macOS VM runtime, behind the `vm-runtime` cargo feature.
//!
//! This is the product-shaped version of the phase-1 supervisor prototype: it starts vfkit with
//! the Turno rootfs, exposes the guest API on loopback through a vsock relay, and can stop, kill
//! and recover the VM. The relay only copies bytes: it never adds the installation token. The
//! guest's second vsock channel carries the host clock after a wake.
//!
//! Nothing here is called by the app yet. The feature is off in release builds; the `TURNO_RUNTIME`
//! switch and the `up`/`down`/status integration belong to phase 2c.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;

pub mod slots;

pub const VSOCK_API_PORT: u16 = 1024;
pub const VSOCK_CLOCK_PORT: u16 = 1025;

/// The least free space the Mac must have before the VM is started (#491 M3).
pub const MIN_FREE_DISK_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// Below this the Status window says the machine is out of disk space; the guest's own data disk
/// filling first shows up as the host volume filling, because the disk is a sparse file there.
pub const LOW_DISK_BYTES: u64 = 512 * 1024 * 1024;

/// Free bytes on the volume holding `path`, or `None` when it cannot be asked.
pub fn free_disk_bytes(path: &Path) -> Option<u64> {
    let path = std::ffi::CString::new(path.as_os_str().as_encoded_bytes()).ok()?;
    let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: `statvfs` writes one `statvfs` into the provided pointer, and the path is a valid
    // NUL-terminated C string for the call.
    let answered = unsafe { libc::statvfs(path.as_ptr(), stats.as_mut_ptr()) };
    if answered != 0 {
        return None;
    }
    // SAFETY: `statvfs` returned success, so it initialised the struct.
    let stats = unsafe { stats.assume_init() };
    Some(stats.f_bavail as u64 * stats.f_frsize as u64)
}

/// The sentence before starting when the Mac has less than two gigabytes free.
pub fn disk_start_error(free: Option<u64>) -> Option<String> {
    let free = free?;
    (free < MIN_FREE_DISK_BYTES).then(|| {
        format!(
            "Turno's virtual machine needs at least 2 GB free on this computer, and only {:.1} GB are free. Free up space and try again.",
            free as f64 / (1024.0 * 1024.0 * 1024.0)
        )
    })
}

/// Whether the Status window should say the machine is out of disk space.
pub fn vm_disk_full(free: Option<u64>) -> bool {
    free.is_some_and(|bytes| bytes < LOW_DISK_BYTES)
}

/// Everything vfkit needs from disk, under one directory.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VmPaths {
    pub base: PathBuf,
}

impl VmPaths {
    pub fn new(base: impl Into<PathBuf>) -> Self {
        Self { base: base.into() }
    }

    pub fn vfkit(&self) -> PathBuf {
        self.base.join("vfkit")
    }

    pub fn kernel(&self) -> PathBuf {
        self.base.join("kernel.raw")
    }

    pub fn initrd(&self) -> PathBuf {
        self.base.join("initrd-vsock.img")
    }

    pub fn rootfs(&self) -> PathBuf {
        self.base.join("rootfs.img")
    }

    /// The rootfs this installation will boot: the active A/B slot when present, or the legacy
    /// `rootfs.img` when no A/B marker has been written yet (#491 M6).
    pub fn active_rootfs(&self) -> PathBuf {
        slots::Slots::new(&self.base).active_rootfs()
    }

    pub fn vsock_api(&self) -> PathBuf {
        self.socket_dir().join("vsock.sock")
    }

    pub fn vsock_clock(&self) -> PathBuf {
        self.socket_dir().join("clock.sock")
    }

    /// Where vfkit's two Unix sockets live.
    ///
    /// VFKIT READS `socketURL` AS A URL. A base with a space (the app's own
    /// `~/Library/Application Support/Turno/vm/local`) reached vfkit as `Application%20Support`, the
    /// bind failed and the machine never started (#491, beta 20 on the CEO's Mac). A base made only
    /// of URL-safe characters keeps its sockets beside the files, as before; any other base gets a
    /// folder in the temporary directory, named after the base so two installations never share one.
    pub fn socket_dir(&self) -> PathBuf {
        let text = self.base.to_string_lossy();
        if text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '-'))
        {
            return self.base.clone();
        }
        // FNV-1a: stable across runs and Rust versions, unlike the std hasher.
        let mut hash: u32 = 0x811c_9dc5;
        for byte in text.as_bytes() {
            hash ^= u32::from(*byte);
            hash = hash.wrapping_mul(0x0100_0193);
        }
        std::env::temp_dir().join(format!("turno-vm-{hash:08x}"))
    }

    pub fn console_log(&self) -> PathBuf {
        self.base.join("guest-console.log")
    }

    /// The running machine's process, so a later run can end one that was left behind.
    pub fn pid_file(&self) -> PathBuf {
        self.base.join("vfkit.pid")
    }

    pub fn vfkit_log(&self) -> PathBuf {
        self.base.join("vfkit.log")
    }

    /// The prepared files the machine cannot start without that are missing or empty, by name.
    /// The first-open screen's "Checking the Turno files" step (#653 M4, Figma E): a folder that
    /// exists but was copied half-way stops here, in words, not later inside vfkit.
    pub fn missing_files(&self) -> Vec<String> {
        [
            self.vfkit(),
            self.kernel(),
            self.initrd(),
            self.active_rootfs(),
        ]
        .into_iter()
        .filter(|path| !std::fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() > 0))
        .map(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default()
        })
        .collect()
    }
}

/// The limits of one VM. The defaults are the phase-1 bench values.
#[derive(Clone, Debug)]
pub struct VmConfig {
    pub cpus: u8,
    pub memory_mib: u32,
    pub health_timeout: Duration,
    /// An optional ext4 data disk, passed as a second virtio-blk device.
    pub data_disk: Option<PathBuf>,
    /// The data disk was just created empty: this boot asks the guest to format it
    /// (`turno.format_data=1`). The guest refuses when the device already holds a filesystem.
    pub format_data_disk: bool,
    /// A read-only ext4 disk labelled TURNO-MIGRATE with a Docker install's database dump and
    /// folders (#654 M5). The guest restores it once, into an empty database, before migrations.
    pub migration_disk: Option<PathBuf>,
    /// A specific rootfs to boot, instead of the active A/B slot. Used to prove a candidate (#491 M6).
    pub rootfs: Option<PathBuf>,
}

impl Default for VmConfig {
    fn default() -> Self {
        Self {
            cpus: 2,
            memory_mib: 2048,
            health_timeout: Duration::from_secs(30),
            data_disk: None,
            format_data_disk: false,
            migration_disk: None,
            rootfs: None,
        }
    }
}

/// The block devices in the order the guest sees them: the rootfs is vda, the data disk vdb and a
/// migration disk the next one. The guest finds the migration disk by its label, not its name.
fn disk_devices(rootfs: &Path, config: &VmConfig) -> Vec<String> {
    let mut args = vec![
        "--device".to_string(),
        format!("virtio-blk,path={}", rootfs.display()),
    ];
    for disk in [&config.data_disk, &config.migration_disk]
        .into_iter()
        .flatten()
    {
        args.push("--device".into());
        args.push(format!("virtio-blk,path={}", disk.display()));
    }
    args
}

/// The guest's kernel command line. `turno.format_data=1` is the one-shot format request.
fn kernel_cmdline(format_data_disk: bool) -> String {
    let mut line = String::from(
        "console=hvc0 root=/dev/vda rootfstype=ext4 rootflags=rw rw init=/sbin/turno-init \
         modules=vsock,vmw_vsock_virtio_transport_common,vmw_vsock_virtio_transport",
    );
    if format_data_disk {
        line.push_str(" turno.format_data=1");
    }
    line
}

/// The machine this process started and has not stopped: vfkit's pid and the machine's folder. The
/// runtime belongs to the app only once it answers; an app that quits before that has nothing else
/// to stop it by.
static LEFT_RUNNING: std::sync::Mutex<Option<(u32, VmPaths)>> = std::sync::Mutex::new(None);

/// Stop the machine this process started, if it is still running. For the app's last moment.
pub fn end_left_running(timeout: Duration) {
    let left = LEFT_RUNNING.lock().ok().and_then(|mut left| left.take());
    if let Some((pid, paths)) = left {
        end_machine(pid, &paths, timeout);
    }
}

/// Stop a machine an app that crashed or was ended by force left running: it keeps the disks, so no
/// other can start, and 2 GB of memory. Only the process recorded in this folder, and only while it
/// is still this folder's vfkit: a pid the system gave to another program is never touched.
fn end_previous(paths: &VmPaths, timeout: Duration) -> bool {
    let record = paths.pid_file();
    let Some(pid) = fs::read_to_string(&record)
        .ok()
        .and_then(|text| text.trim().parse::<u32>().ok())
    else {
        return false;
    };
    let ended = is_this_vfkit(pid, paths);
    if ended {
        log::warn!("[vm] a machine from an earlier run is still on; turning it off");
        end_machine(pid, paths, timeout);
    }
    let _ = fs::remove_file(&record);
    ended
}

fn is_this_vfkit(pid: u32, paths: &VmPaths) -> bool {
    Command::new("/bin/ps")
        .args(["-ww", "-o", "command=", "-p", &pid.to_string()])
        .output()
        .ok()
        .is_some_and(|said| {
            String::from_utf8_lossy(&said.stdout)
                .trim_start()
                .starts_with(&paths.vfkit().display().to_string())
        })
}

/// Ask the guest to power off, which flushes its disks; then end vfkit, by force if it must.
fn end_machine(pid: u32, paths: &VmPaths, timeout: Duration) {
    let gone = |wait: Duration| {
        let deadline = Instant::now() + wait;
        while Instant::now() < deadline {
            // Reaps it when it is this process's child; for any other, the question below answers.
            unsafe { libc::waitpid(pid as libc::pid_t, std::ptr::null_mut(), libc::WNOHANG) };
            if !is_this_vfkit(pid, paths) {
                return true;
            }
            thread::sleep(Duration::from_millis(200));
        }
        false
    };
    let asked = clock_request_with_timeout(
        &paths.vsock_clock(),
        "SHUTDOWN\n",
        Duration::from_secs(1),
    );
    // A guest already on its way down answers nothing; only an unreachable one is not waited for.
    let heard = !asked.is_err_and(|error| error.contains("could not reach"));
    if heard && gone(timeout) {
        return;
    }
    for signal in [libc::SIGTERM, libc::SIGKILL] {
        if !is_this_vfkit(pid, paths) {
            return;
        }
        unsafe { libc::kill(pid as libc::pid_t, signal) };
        if gone(Duration::from_secs(7)) {
            return;
        }
    }
}

/// What Virtualization.framework says about a disk another process still holds.
const DISK_BUSY: &str = "storage device attachment is invalid";

/// A running vfkit process and the local proxy in front of its API.
///
/// `start` is idempotent while the guest answers health. A process that died is replaced by
/// `recover_after_crash`; `stop` and `kill9` are separate so a test or a future watchdog can pick
/// the signal.
pub struct VmRuntime {
    paths: VmPaths,
    config: VmConfig,
    /// The image this runtime boots: the active slot, the legacy rootfs, or a candidate.
    rootfs: PathBuf,
    /// The loopback port the last proxy used. A restart asks for it again, so the window's URL
    /// survives a watchdog recovery (#491 M3 r3).
    last_proxy_port: Option<u16>,
    child: Option<Child>,
    proxy: Option<Proxy>,
    started: Option<Instant>,
    /// The environment the guest is written at boot. It holds secrets and is never logged.
    env: Option<std::collections::BTreeMap<String, String>>,
}

impl VmRuntime {
    pub fn new(paths: VmPaths, config: VmConfig) -> Self {
        let rootfs = config
            .rootfs
            .clone()
            .unwrap_or_else(|| paths.active_rootfs());
        Self {
            paths,
            config,
            rootfs,
            last_proxy_port: None,
            child: None,
            proxy: None,
            started: None,
            env: None,
        }
    }

    /// The loopback port to ask for first, so the app keeps one address between starts.
    pub fn prefer_port(&mut self, port: u16) {
        self.last_proxy_port = Some(port);
    }

    /// The guest environment, written to `/opt/turno-env` before the server starts. Required: a VM
    /// that boots without it would run on whatever the image baked, which is the bench's single-user
    /// administrator. See `vm_env`.
    pub fn set_env(&mut self, env: std::collections::BTreeMap<String, String>) {
        self.env = Some(env);
    }

    pub fn paths(&self) -> &VmPaths {
        &self.paths
    }

    pub fn rootfs(&self) -> &Path {
        &self.rootfs
    }

    pub fn config(&self) -> &VmConfig {
        &self.config
    }

    /// Start the machine, waiting out a previous one that is still letting go of the disks.
    ///
    /// vfkit refuses a disk another process holds and exits within a second. That happens when the
    /// app is opened right after it was closed or ended by force, and the last machine is still
    /// shutting down. The refusal used to be read as silence, and the person waited two minutes for a
    /// failure; now it is seen at once and tried again for up to ten seconds.
    pub fn start(&mut self) -> Result<(), String> {
        for _ in 0..4 {
            match self.start_once() {
                Err(error) if error.contains(DISK_BUSY) => {
                    log::warn!("[vm] the disks are still in use; trying again");
                    thread::sleep(Duration::from_millis(2500));
                }
                answer => return answer,
            }
        }
        self.start_once()
    }

    fn start_once(&mut self) -> Result<(), String> {
        if self.child.is_some() && self.health() {
            return Ok(());
        }
        self.stop();
        end_previous(&self.paths, Duration::from_secs(15));
        for path in [
            self.paths.vsock_api(),
            self.paths.vsock_clock(),
            self.paths.console_log(),
            self.paths.vfkit_log(),
        ] {
            let _ = fs::remove_file(path);
        }
        // The sockets' folder may be outside the base (`socket_dir`); it must exist before vfkit binds.
        let _ = fs::create_dir_all(self.paths.socket_dir());
        fs::create_dir_all(&self.paths.base).map_err(|error| {
            format!(
                "could not create the VM directory {}: {error}",
                self.paths.base.display()
            )
        })?;
        if let Some(error) = disk_start_error(free_disk_bytes(&self.paths.base)) {
            return Err(error);
        }
        if !self.paths.vfkit().is_file() {
            return Err(format!(
                "the vfkit binary is missing at {}",
                self.paths.vfkit().display()
            ));
        }
        if !self.paths.kernel().is_file() {
            return Err(format!(
                "the Linux kernel is missing at {}",
                self.paths.kernel().display()
            ));
        }
        if !self.paths.initrd().is_file() {
            return Err(format!(
                "the initrd is missing at {}",
                self.paths.initrd().display()
            ));
        }
        if self.config.rootfs.is_none() {
            let slots = slots::Slots::new(&self.paths.base);
            slots.recover_interrupted();
            self.rootfs = slots.active_rootfs();
        }
        if !self.rootfs.is_file() {
            return Err(format!(
                "the rootfs is missing at {}",
                self.rootfs.display()
            ));
        }

        let log = File::create(self.paths.vfkit_log()).map_err(|error| {
            format!(
                "could not create the vfkit log {}: {error}",
                self.paths.vfkit_log().display()
            )
        })?;
        let log_err = log
            .try_clone()
            .map_err(|error| format!("could not duplicate the vfkit log: {error}"))?;

        let mut args: Vec<String> = vec![
            "--cpus".into(),
            self.config.cpus.to_string(),
            "--memory".into(),
            self.config.memory_mib.to_string(),
            "--kernel".into(),
            self.paths.kernel().display().to_string(),
            "--initrd".into(),
            self.paths.initrd().display().to_string(),
            "--kernel-cmdline".into(),
            kernel_cmdline(self.config.data_disk.is_some() && self.config.format_data_disk),
        ];
        args.extend(disk_devices(&self.rootfs, &self.config));
        args.extend([
            "--device".into(),
            "virtio-net,nat".into(),
            "--device".into(),
            format!(
                "virtio-vsock,port={VSOCK_API_PORT},socketURL={},connect",
                self.paths.vsock_api().display()
            ),
            "--device".into(),
            format!(
                "virtio-vsock,port={VSOCK_CLOCK_PORT},socketURL={},connect",
                self.paths.vsock_clock().display()
            ),
            "--device".into(),
            format!(
                "virtio-serial,logFilePath={}",
                self.paths.console_log().display()
            ),
            "--log-level".into(),
            "info".into(),
        ]);

        let child = Command::new(self.paths.vfkit())
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::from(log))
            .stderr(Stdio::from(log_err))
            .spawn()
            .map_err(|error| format!("could not start vfkit: {error}"))?;
        if let Err(error) = fs::write(self.paths.pid_file(), child.id().to_string()) {
            log::warn!("[vm] could not record the machine's process: {error}");
        }
        if let Ok(mut left) = LEFT_RUNNING.lock() {
            *left = Some((child.id(), self.paths.clone()));
        }

        let proxy = match Proxy::start(self.paths.vsock_api(), self.last_proxy_port) {
            Ok(proxy) => proxy,
            Err(error) => {
                let mut child = child;
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        };
        let proxy_port = proxy.port;
        self.last_proxy_port = Some(proxy.port);
        self.child = Some(child);
        self.proxy = Some(proxy);
        self.started = Some(Instant::now());

        /*
         * THE ENVIRONMENT COMES BEFORE THE SERVER. The guest's env service is a oneshot ahead of
         * Postgres and the API, so nothing starts on the old baked values. The host connects to the
         * guest's vsock listener through vfkit's Unix socket; a retry covers the guest booting.
         */
        let Some(env) = &self.env else {
            self.stop();
            return Err("the VM has no environment to boot with".into());
        };
        let mut env = env.clone();
        crate::vm_env::for_port(&mut env, proxy_port);
        let payload = crate::vm_env::payload(&env)?;
        let clock = self.paths.vsock_clock();
        let sent = send_env(&clock, &payload, Duration::from_secs(30), || {
            self.is_running()
        });
        if let Err(error) = sent {
            if !self.is_running() {
                let said = self.last_vfkit_line();
                self.stop();
                return Err(format!("the VM ended while starting: {said}"));
            }
            self.stop();
            return Err(format!("the VM did not take its environment: {error}"));
        }

        let deadline = Instant::now() + self.config.health_timeout;
        while Instant::now() < deadline {
            if self.health() {
                return Ok(());
            }
            if !self.is_running() {
                break;
            }
            thread::sleep(Duration::from_millis(250));
        }
        let detail = self.last_console_lines(8);
        self.stop();
        Err(if detail.is_empty() {
            "the VM did not answer /health in time".into()
        } else {
            format!("the VM did not answer /health in time; last console lines:\n{detail}")
        })
    }

    pub fn health(&self) -> bool {
        self.proxy.as_ref().is_some_and(|proxy| {
            http_status(proxy.port, "/health", Duration::from_secs(2)) == Some(200)
        })
    }

    pub fn is_running(&mut self) -> bool {
        self.child
            .as_mut()
            .and_then(|child| child.try_wait().ok().flatten())
            .is_none()
            && self.child.is_some()
    }

    pub fn elapsed_seconds(&self) -> Option<f64> {
        self.started.map(|start| start.elapsed().as_secs_f64())
    }

    /// Stop with SIGTERM, then wait for vfkit. Safe to call when nothing is running.
    pub fn stop(&mut self) {
        self.stop_with(libc::SIGTERM);
    }

    /// Ask the guest to power off over the clock channel, then wait for vfkit. The guest agent
    /// answers `SHUTDOWN` on a current image; an older one ignores it, and after `timeout` the
    /// vfkit process this runtime started is ended by its recorded PID. No other process is touched.
    pub fn shutdown(&mut self, timeout: Duration) -> Result<(), String> {
        if self.child.is_none() {
            return Ok(());
        }
        let _ = clock_request_with_timeout(
            &self.paths.vsock_clock(),
            "SHUTDOWN\n",
            Duration::from_secs(1),
        );
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            let exited = self
                .child
                .as_mut()
                .and_then(|child| child.try_wait().ok().flatten())
                .is_some();
            if exited {
                self.stop();
                return Ok(());
            }
            thread::sleep(Duration::from_millis(100));
        }
        self.stop();
        Ok(())
    }

    /// Stop with SIGKILL, the crash the supervisor has to recover from.
    pub fn kill9(&mut self) {
        self.stop_with(libc::SIGKILL);
    }

    fn stop_with(&mut self, signal: i32) {
        if let Some(mut child) = self.child.take() {
            // A process that already exited is a normal stop, not an error. Reap it first: sending
            // a signal to a PID the OS already reused would hit somebody else's process.
            if child.try_wait().ok().flatten().is_none() {
                let pid = child.id() as libc::pid_t;
                unsafe {
                    libc::kill(pid, signal);
                }
            }
            let pid = child.id();
            let _ = child.wait();
            if let Ok(mut left) = LEFT_RUNNING.lock() {
                if left.as_ref().is_some_and(|(held, _)| *held == pid) {
                    *left = None;
                }
            }
            let _ = fs::remove_file(self.paths.pid_file());
        }
        if let Some(mut proxy) = self.proxy.take() {
            self.last_proxy_port = Some(proxy.port);
            proxy.stop();
        }
        self.started = None;
    }

    /// If the guest stopped answering, start it again. Returns whether a restart happened.
    pub fn recover_after_crash(&mut self) -> Result<bool, String> {
        if self.health() {
            return Ok(false);
        }
        self.stop();
        self.start()?;
        Ok(true)
    }

    /// The restart decision, separated from the process so its loop is tested without a VM.
    pub fn recover_with<H, R>(
        mut healthy: H,
        mut restart: R,
        attempts: usize,
    ) -> Result<bool, String>
    where
        H: FnMut() -> bool,
        R: FnMut() -> Result<(), String>,
    {
        if healthy() {
            return Ok(false);
        }
        let mut last = None;
        for _ in 0..attempts.max(1) {
            match restart() {
                Ok(()) => {
                    if healthy() {
                        return Ok(true);
                    }
                }
                Err(error) => last = Some(error),
            }
        }
        Err(last.unwrap_or_else(|| "the VM did not answer after a restart".into()))
    }

    /// The host-side port the app talks to. `None` until the proxy is up.
    pub fn proxy_port(&self) -> Option<u16> {
        self.proxy.as_ref().map(|proxy| proxy.port)
    }

    pub fn server_url(&self) -> Option<String> {
        self.proxy_port()
            .map(|port| format!("http://127.0.0.1:{port}"))
    }

    /// Send the host epoch to the guest clock channel after a wake.
    pub fn sync_clock_after_wake(&self, epoch: i64) -> Result<i64, String> {
        let response = clock_request(&self.paths.vsock_clock(), &format!("SET {epoch}\n"))?;
        response
            .strip_prefix("OK ")
            .and_then(|value| value.parse().ok())
            .ok_or_else(|| format!("the guest clock answered {response:?}"))
    }

    pub fn guest_time(&self) -> Result<i64, String> {
        let response = clock_request(&self.paths.vsock_clock(), "GET\n")?;
        response
            .strip_prefix("TIME ")
            .and_then(|value| value.parse().ok())
            .ok_or_else(|| format!("the guest clock answered {response:?}"))
    }

    pub fn wait_clock(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if self.guest_time().is_ok() {
                return true;
            }
            thread::sleep(Duration::from_millis(250));
        }
        false
    }

    /// vfkit's own last error, without the addresses and paths around it.
    fn last_vfkit_line(&self) -> String {
        let text = fs::read_to_string(self.paths.vfkit_log()).unwrap_or_default();
        text.lines()
            .rev()
            .find(|line| line.contains("Description=") || line.contains("level=error"))
            .unwrap_or("vfkit left no message")
            .chars()
            .take(300)
            .collect()
    }

    fn last_console_lines(&self, count: usize) -> String {
        let Ok(text) = fs::read_to_string(self.paths.console_log()) else {
            return String::new();
        };
        let lines: Vec<&str> = text.lines().rev().take(count).collect();
        lines.into_iter().rev().collect::<Vec<_>>().join("\n")
    }
}

impl Drop for VmRuntime {
    fn drop(&mut self) {
        self.stop();
    }
}

/// A sleep/wake watchdog for the guest clock.
///
/// macOS has no AF_VSOCK notification for a VM pause; the host clock jumps across a system sleep
/// while the monotonic clock does not. This watcher notices that difference and sends the host epoch
/// through the guest clock channel. It is a fallback for the system wake, not an NTP client.
pub struct WakeMonitor {
    stop: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
}

impl WakeMonitor {
    pub fn start(clock_socket: PathBuf, interval: Duration) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let thread = thread::spawn(move || {
            let mut last_system = SystemTime::now();
            let mut last_instant = Instant::now();
            while !flag.load(Ordering::SeqCst) {
                thread::sleep(interval);
                let now_system = SystemTime::now();
                let now_instant = Instant::now();
                let system_delta = now_system
                    .duration_since(last_system)
                    .unwrap_or(Duration::ZERO);
                let monotonic_delta = now_instant.duration_since(last_instant);
                if wake_detected(system_delta, monotonic_delta) {
                    let _ = clock_request(&clock_socket, &format!("SET {}\n", host_epoch()));
                }
                last_system = now_system;
                last_instant = now_instant;
            }
        });
        Self {
            stop,
            thread: Some(thread),
        }
    }

    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for WakeMonitor {
    fn drop(&mut self) {
        self.stop();
    }
}

/// A wake is a system-clock jump much larger than the monotonic one. Five seconds absorbs scheduler
/// noise and the first slow tick after a busy period; a real sleep is tens of seconds or more.
pub fn wake_detected(system_delta: Duration, monotonic_delta: Duration) -> bool {
    system_delta > monotonic_delta.saturating_add(Duration::from_secs(5))
}

/// Send the current host epoch through a clock socket; exposed for the wake tests.
pub fn sync_clock_now(clock_socket: &Path) -> Result<i64, String> {
    let response = clock_request(clock_socket, &format!("SET {}\n", host_epoch()))?;
    response
        .strip_prefix("OK ")
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| format!("the guest clock answered {response:?}"))
}

/// The build identity the guest's `/release` route answers, loopback only.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct ReleaseIdentity {
    pub version: String,
    pub commit: String,
    /// The desktop/VM boundary version. Present on every current build; absent on an old one.
    #[serde(rename = "apiCompat")]
    pub api_compat: Option<i32>,
}

/// The API compatibility this app speaks with the server inside the VM (#491 M3).
///
/// The app no longer requires the same commit: a VM one build ahead or behind can serve it. The
/// number changes only when the boundary does; the server's `/release` names it and the app
/// refuses anything outside this range.
pub const SUPPORTED_API_COMPAT_MIN: i32 = 1;
pub const SUPPORTED_API_COMPAT_MAX: i32 = 1;

/// Ask the running server on `port` for its build identity. `/release` is loopback-only; the proxy
/// connects to the guest's loopback, so this is the same fact the Docker rule reads from the image
/// plus `OPENBOT_BUILD_*` inside the container.
pub fn release_identity(port: u16) -> Result<ReleaseIdentity, String> {
    let body = http_get_body(port, "/release")?;
    serde_json::from_str(&body)
        .map_err(|error| format!("the server's /release is not JSON: {error}"))
}

/// The app×server check: the server must speak an API compatibility this app supports. Version and
/// commit are logged, never the reason to refuse: a VM from another build is the normal case.
pub fn check_release(port: u16) -> Result<(), String> {
    let found = release_identity(port)?;
    log::info!(
        "[vm] app build {} {}; server build {} {} apiCompat {:?}",
        env!("CARGO_PKG_VERSION"),
        env!("OPENBOT_BUILD_COMMIT"),
        found.version,
        found.commit,
        found.api_compat
    );
    match found.api_compat {
        Some(value) if (SUPPORTED_API_COMPAT_MIN..=SUPPORTED_API_COMPAT_MAX).contains(&value) => {
            Ok(())
        }
        Some(value) => Err(format!(
            "The server in Turno's virtual machine speaks API compatibility {value}, and this app supports {} to {}. Update the machine before starting.",
            SUPPORTED_API_COMPAT_MIN, SUPPORTED_API_COMPAT_MAX
        )),
        None => Err(
            "The server in Turno's virtual machine does not report API compatibility (apiCompat). Update the machine before starting."
                .into(),
        ),
    }
}

/// Install a new rootfs into the inactive slot and prove it before making it active (#491 M6).
///
/// The caller stops the running VM first. The candidate is copied to `<slot>.part` after checking
/// `size + 512 MB` free, booted with the same assets, data disk and guest environment, and must
/// answer `/health` 200 (waited on by `start`) and `/release` with a supported `apiCompat`. Only
/// then is the active-slot marker switched. Any failure stops the candidate, discards it, and
/// leaves the previous slot active without asking.
pub fn install_and_promote(
    paths: &VmPaths,
    config: &VmConfig,
    env: &std::collections::BTreeMap<String, String>,
    source: &Path,
) -> Result<slots::Slot, String> {
    let slots = slots::Slots::new(&paths.base);
    slots.promote(source, |candidate| {
        let mut candidate_config = config.clone();
        candidate_config.rootfs = Some(candidate.to_path_buf());
        let mut runtime = VmRuntime::new(paths.clone(), candidate_config);
        runtime.set_env(env.clone());
        runtime.start()?;
        let check = runtime
            .proxy_port()
            .ok_or_else(|| "the candidate VM opened no local port".to_string())
            .and_then(check_release);
        runtime.stop();
        check
    })
}

fn http_get_body(port: u16, path: &str) -> Result<String, String> {
    let mut stream = TcpStream::connect(("127.0.0.1", port))
        .map_err(|error| format!("could not reach the server on {port}: {error}"))?;
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .map_err(|error| format!("could not set the server timeout: {error}"))?;
    let request =
        format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    stream
        .write_all(request.as_bytes())
        .map_err(|error| format!("could not ask the server: {error}"))?;
    let mut response = Vec::new();
    let mut buffer = [0_u8; 4096];
    loop {
        match stream.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => response.extend_from_slice(&buffer[..count]),
            Err(error) => return Err(format!("could not read the server: {error}")),
        }
    }
    let text = String::from_utf8_lossy(&response);
    text.split_once("\r\n\r\n")
        .map(|(_, body)| body.to_string())
        .ok_or_else(|| "the server answered without a body".into())
}

/// Write the environment to the guest's boot listener, once it is up.
///
/// vfkit owns the Unix socket and bridges it to the guest's AF_VSOCK listener. The host connects,
/// writes the payload, closes its write half, and waits for the guest's `OK`; a connection refused
/// while the guest is still booting is retried until the deadline.
fn send_env(
    socket: &Path,
    payload: &[u8],
    timeout: Duration,
    mut alive: impl FnMut() -> bool,
) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    let mut last = "the guest did not open the environment channel".to_string();
    loop {
        match UnixStream::connect(socket) {
            Ok(mut stream) => {
                let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                /*
                 * THE CLOCK CHANNEL CARRIES IT. The guest's clock agent is the one vsock service
                 * already proven to work at boot; the command names the payload's exact length so
                 * the agent reads bytes, not a line. The host writes the line and the bytes
                 * separately, and the guest reads the line one byte at a time.
                 */
                writeln!(stream, "ENV {}", payload.len()).map_err(|error| {
                    format!("could not ask the guest for the environment: {error}")
                })?;
                stream
                    .write_all(payload)
                    .map_err(|error| format!("could not write the environment: {error}"))?;
                let _ = stream.shutdown(Shutdown::Write);
                let mut answer = String::new();
                let _ = stream.read_to_string(&mut answer);
                if answer.trim() == "OK" {
                    return Ok(());
                }
                /*
                 * A REFUSAL IS FINAL. "ERR env" means the guest already took its environment this
                 * boot; sending it again would not become accepted by waiting.
                 */
                if answer.trim() == "ERR env" {
                    return Err("the guest already took its environment this boot".into());
                }
                last = if answer.trim().is_empty() {
                    "the guest closed without answering".into()
                } else {
                    format!(
                        "the guest answered {:?}",
                        answer.trim().chars().take(80).collect::<String>()
                    )
                };
            }
            Err(error) => last = error.to_string(),
        }
        log::info!("[vm] environment not taken yet: {last}");
        if Instant::now() >= deadline || !alive() {
            return Err(last);
        }
        thread::sleep(Duration::from_millis(200));
    }
}

/// A loopback TCP listener that copies bytes to the guest's Unix socket, both ways.
struct Proxy {
    port: u16,
    stop: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
}

impl Proxy {
    fn start(vsock: PathBuf, preferred: Option<u16>) -> Result<Self, String> {
        // A restart asks for the last port first, so the window's URL keeps working. Only when
        // another process holds it does the proxy take a fresh one, and the caller navigates the
        // window to it.
        let listener = match preferred {
            Some(port) => {
                TcpListener::bind(("127.0.0.1", port)).or_else(|_| TcpListener::bind("127.0.0.1:0"))
            }
            None => TcpListener::bind("127.0.0.1:0"),
        }
        .map_err(|error| format!("could not bind the VM proxy: {error}"))?;
        let port = listener
            .local_addr()
            .map_err(|error| format!("could not read the VM proxy address: {error}"))?
            .port();
        listener
            .set_nonblocking(true)
            .map_err(|error| format!("could not make the VM proxy nonblocking: {error}"))?;
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let thread = thread::spawn(move || {
            while !flag.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((client, _)) => {
                        /*
                         * THE LISTENER IS NONBLOCKING; THE CONNECTION IS NOT. On macOS an accepted
                         * socket inherits the listener's O_NONBLOCK, so the read that waits for a
                         * second request on a keep-alive connection returned WouldBlock and the
                         * relay dropped it. A browser then waited for ever for its next asset.
                         */
                        let _ = client.set_nonblocking(false);
                        let path = vsock.clone();
                        thread::spawn(move || relay(client, &path));
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(50));
                    }
                    Err(_) => break,
                }
            }
        });
        Ok(Self {
            port,
            stop,
            thread: Some(thread),
        })
    }

    fn stop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }
}

fn relay(client: TcpStream, vsock: &Path) {
    let Ok(upstream) = UnixStream::connect(vsock) else {
        let mut client = client;
        let _ = client.write_all(
            b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        );
        return;
    };
    let Ok(mut client_read) = client.try_clone() else {
        return;
    };
    let Ok(mut upstream_write) = upstream.try_clone() else {
        return;
    };
    let mut upstream_read = upstream;
    let mut client_write = client;
    let to_upstream = thread::spawn(move || {
        pipe(&mut client_read, &mut upstream_write);
        /*
         * HALF-CLOSE, NOT A DROPPED BYTE. The browser has no more of this request to send; the
         * guest still has a response to write. Shutting only the write side says that without
         * throwing away the read side the other thread is using.
         */
        let _ = upstream_write.shutdown(Shutdown::Write);
    });
    pipe(&mut upstream_read, &mut client_write);
    /*
     * THE GUEST CLOSED FIRST. This is the idle keep-alive connection being retired, or the guest
     * going down; either way the browser must see EOF instead of waiting for ever. Shutting both
     * sides also makes the inbound thread's read return, so this relay ends with the session
     * rather than holding one thread per closed connection for the life of the app.
     */
    let _ = client_write.shutdown(Shutdown::Both);
    let _ = to_upstream.join();
}

/// Copy until EOF, one read at a time.
///
/// NOT `io::copy`. On a cloned socket it stopped forwarding after the first HTTP response in the VM
/// proxy, so a browser reusing a keep-alive connection waited for ever; the per-request loop is the
/// shape the Python relay that proved the path uses, and a second request on one connection is the
/// regression test below.
fn pipe<R: Read, W: Write>(from: &mut R, to: &mut W) {
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        match from.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                if to.write_all(&buffer[..count]).is_err() {
                    break;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    let _ = to.flush();
}

fn http_status(port: u16, path: &str, timeout: Duration) -> Option<u16> {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).ok()?;
    stream.set_read_timeout(Some(timeout)).ok()?;
    let request =
        format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).ok()?;
    let mut response = Vec::new();
    let mut buffer = [0_u8; 4096];
    loop {
        match stream.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                response.extend_from_slice(&buffer[..count]);
                if response.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let text = String::from_utf8_lossy(&response);
    text.split_whitespace().nth(1)?.parse().ok()
}

fn clock_request(path: &Path, request: &str) -> Result<String, String> {
    clock_request_with_timeout(path, request, Duration::from_secs(5))
}

fn clock_request_with_timeout(
    path: &Path,
    request: &str,
    timeout: Duration,
) -> Result<String, String> {
    let mut stream = UnixStream::connect(path)
        .map_err(|error| format!("could not reach the guest clock: {error}"))?;
    stream
        .set_read_timeout(Some(timeout))
        .map_err(|error| format!("could not set the clock timeout: {error}"))?;
    stream
        .set_write_timeout(Some(timeout))
        .map_err(|error| format!("could not set the clock timeout: {error}"))?;
    stream
        .write_all(request.as_bytes())
        .map_err(|error| format!("could not write to the guest clock: {error}"))?;
    let mut response = String::new();
    stream
        .read_to_string(&mut response)
        .map_err(|error| format!("could not read the guest clock: {error}"))?;
    Ok(response.trim().to_string())
}

/// The host epoch, for the wake-time sync.
pub fn host_epoch() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {

    /// An app ended by force left its machine on: the next start could not have the disks.
    #[test]
    fn a_machine_left_on_is_turned_off_and_another_program_never_is() {
        let base = std::env::temp_dir().join(format!("turno-left on-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let paths = VmPaths::new(&base);
        let copied = std::process::Command::new("/bin/cp")
            .arg("/bin/sleep")
            .arg(paths.vfkit())
            .status()
            .unwrap();
        assert!(copied.success());
        let mut left = std::process::Command::new(paths.vfkit())
            .arg("60")
            .spawn()
            .unwrap();
        std::fs::write(paths.pid_file(), left.id().to_string()).unwrap();
        assert!(end_previous(&paths, Duration::from_secs(1)));
        assert!(!is_this_vfkit(left.id(), &paths));
        assert!(!paths.pid_file().exists());
        let _ = left.wait();
        // The recorded number now belongs to somebody else's program.
        std::fs::write(paths.pid_file(), std::process::id().to_string()).unwrap();
        assert!(!end_previous(&paths, Duration::from_secs(1)));
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn sockets_leave_a_base_with_a_space_and_stay_beside_a_plain_one() {
        let plain = VmPaths::new("/tmp/turno-vm/local");
        assert_eq!(
            plain.vsock_api(),
            Path::new("/tmp/turno-vm/local/vsock.sock")
        );
        let spaced = VmPaths::new("/Users/a/Library/Application Support/Turno/vm/local");
        let api = spaced.vsock_api().to_string_lossy().into_owned();
        assert!(!api.contains(' '), "{api}");
        assert!(api.ends_with("/vsock.sock"));
        assert_eq!(spaced.vsock_api().parent(), spaced.vsock_clock().parent());
        // Stable for the same base, different for another.
        assert_eq!(
            spaced.socket_dir(),
            VmPaths::new("/Users/a/Library/Application Support/Turno/vm/local").socket_dir()
        );
        assert_ne!(
            spaced.socket_dir(),
            VmPaths::new("/Users/b/Library/Application Support/Turno/vm/local").socket_dir()
        );
        // A Unix socket path must fit sun_path (104 bytes on macOS).
        assert!(api.len() < 104, "{api}");
    }

    #[test]
    fn a_migration_disk_follows_the_data_disk_and_is_absent_by_default() {
        let rootfs = Path::new("/vm/rootfs.img");
        let plain = disk_devices(rootfs, &VmConfig::default());
        assert_eq!(plain, vec!["--device", "virtio-blk,path=/vm/rootfs.img"]);
        let config = VmConfig {
            data_disk: Some(PathBuf::from("/t/vm-data.img")),
            migration_disk: Some(PathBuf::from("/t/vm-migration.img")),
            ..VmConfig::default()
        };
        assert_eq!(
            disk_devices(rootfs, &config),
            vec![
                "--device",
                "virtio-blk,path=/vm/rootfs.img",
                "--device",
                "virtio-blk,path=/t/vm-data.img",
                "--device",
                "virtio-blk,path=/t/vm-migration.img",
            ]
        );
    }
    use super::*;
    use std::os::unix::net::UnixListener;

    #[test]
    fn missing_files_names_what_is_absent_or_empty() {
        let base = std::env::temp_dir().join(format!("turno-vm-missing-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let paths = VmPaths::new(&base);
        assert_eq!(
            paths.missing_files(),
            ["vfkit", "kernel.raw", "initrd-vsock.img", "rootfs.img"]
        );
        for path in [paths.vfkit(), paths.kernel(), paths.initrd()] {
            std::fs::write(path, b"x").unwrap();
        }
        std::fs::write(paths.rootfs(), b"").unwrap();
        assert_eq!(paths.missing_files(), ["rootfs.img"]);
        std::fs::write(paths.rootfs(), b"x").unwrap();
        assert!(paths.missing_files().is_empty());
        std::fs::remove_dir_all(&base).unwrap();
    }

    use std::sync::atomic::AtomicUsize;
    use std::sync::Mutex;

    fn temporary(label: &str) -> PathBuf {
        let root = if Path::new("/private/tmp").is_dir() {
            PathBuf::from("/private/tmp")
        } else {
            std::env::temp_dir()
        };
        let path = root.join(format!(
            "turno-vm-{label}-{}-{}",
            std::process::id(),
            rand::random::<u32>()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn the_guest_is_asked_to_format_only_when_the_app_just_created_the_disk() {
        assert!(!kernel_cmdline(false).contains("turno.format_data"));
        assert!(kernel_cmdline(true).ends_with(" turno.format_data=1"));
        assert!(kernel_cmdline(true).starts_with("console=hvc0 root=/dev/vda"));
    }

    #[test]
    fn a_keep_alive_connection_carries_more_than_one_request() {
        let directory = temporary("keepalive");
        let socket = directory.join("guest.sock");
        let guest = UnixListener::bind(&socket).unwrap();
        let guest_thread = thread::spawn(move || {
            let (mut stream, _) = guest.accept().unwrap();
            let mut pending = Vec::new();
            let mut requests = 0;
            let mut buffer = [0_u8; 4096];
            while requests < 2 {
                let count = stream.read(&mut buffer).unwrap();
                if count == 0 {
                    break;
                }
                pending.extend_from_slice(&buffer[..count]);
                while requests < 2 {
                    let Some(position) =
                        pending.windows(4).position(|window| window == b"\r\n\r\n")
                    else {
                        break;
                    };
                    pending.drain(..position + 4);
                    requests += 1;
                    stream
                        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
                        .unwrap();
                }
            }
            requests
        });
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let path = socket.clone();
        let proxy = thread::spawn(move || {
            let (client, _) = listener.accept().unwrap();
            relay(client, &path);
        });
        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        for _ in 0..2 {
            client
                .write_all(b"GET /health HTTP/1.1\r\nHost: x\r\nConnection: keep-alive\r\n\r\n")
                .unwrap();
            let mut response = Vec::new();
            let mut byte = [0_u8; 1];
            while !response.ends_with(b"ok") {
                if client.read(&mut byte).unwrap() == 0 {
                    break;
                }
                response.push(byte[0]);
            }
            assert!(response.ends_with(b"ok"));
        }
        assert_eq!(guest_thread.join().unwrap(), 2);
        proxy.join().unwrap();
    }

    #[test]
    fn the_boot_environment_reaches_the_guest_socket_and_is_acknowledged() {
        let directory = temporary("env");
        let socket = directory.join("env.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let guest = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut seen = Vec::new();
            stream.read_to_end(&mut seen).unwrap();
            stream.write_all(b"OK\n").unwrap();
            seen
        });
        let payload = b"IDENTITY='ana@ensaio.local'\nSECRET='not-in-a-log'\n";
        send_env(&socket, payload, Duration::from_secs(2), || true).unwrap();
        let seen = guest.join().unwrap();
        let expected = format!("ENV {}\n", payload.len());
        assert!(seen.starts_with(expected.as_bytes()));
        assert!(seen.ends_with(payload));
    }

    #[test]
    fn a_second_boot_environment_is_refused_by_the_guest() {
        let directory = temporary("env-once");
        let socket = directory.join("env.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let guest = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut seen = Vec::new();
            stream.read_to_end(&mut seen).unwrap();
            stream.write_all(b"ERR env\n").unwrap();
            seen
        });
        let payload = b"SECOND='1'\n";
        let error = send_env(&socket, payload, Duration::from_secs(2), || true).unwrap_err();
        assert!(error.contains("already took its environment"), "{error}");
        assert!(!error.contains("SECOND"));
        let seen = guest.join().unwrap();
        let mut expected = format!("ENV {}\n", payload.len()).into_bytes();
        expected.extend_from_slice(payload);
        assert_eq!(seen, expected);
    }

    #[test]
    fn the_proxy_relays_the_request_without_adding_a_token() {
        let directory = temporary("proxy");
        let socket = directory.join("guest.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let seen = recorded.clone();
        let guest = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut buffer = [0_u8; 1024];
            loop {
                let count = stream.read(&mut buffer).unwrap();
                if count == 0 {
                    break;
                }
                request.extend_from_slice(&buffer[..count]);
                if request.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
            }
            *seen.lock().unwrap() = request;
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                .unwrap();
            let _ = stream.shutdown(Shutdown::Write);
        });
        let mut proxy = Proxy::start(socket, None).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let request = b"GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer session-token\r\nConnection: close\r\n\r\n";
        client.write_all(request).unwrap();
        let mut response = Vec::new();
        let mut buffer = [0_u8; 64];
        loop {
            match client.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => response.extend_from_slice(&buffer[..count]),
                Err(_) => break,
            }
        }
        guest.join().unwrap();
        assert!(String::from_utf8_lossy(&response).contains("200 OK"));
        assert_eq!(*recorded.lock().unwrap(), request.to_vec());
        proxy.stop();
        fs::remove_dir_all(directory).ok();
    }

    #[test]
    fn health_reads_the_status_line() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0_u8; 512];
            let _ = stream.read(&mut buffer);
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                .unwrap();
        });
        assert_eq!(
            http_status(port, "/health", Duration::from_secs(2)),
            Some(200)
        );
        server.join().unwrap();

        let empty = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = empty.local_addr().unwrap().port();
        drop(empty);
        assert_eq!(
            http_status(port, "/health", Duration::from_millis(200)),
            None
        );
    }

    #[test]
    fn recovery_restarts_once_after_a_crash() {
        let healthy = Arc::new(AtomicBool::new(false));
        let restarts = Arc::new(AtomicUsize::new(0));
        let h = healthy.clone();
        let r = restarts.clone();
        let recovered = VmRuntime::recover_with(
            || h.load(Ordering::SeqCst),
            || {
                r.fetch_add(1, Ordering::SeqCst);
                h.store(true, Ordering::SeqCst);
                Ok(())
            },
            3,
        )
        .unwrap();
        assert!(recovered);
        assert_eq!(restarts.load(Ordering::SeqCst), 1);

        let already_up =
            VmRuntime::recover_with(|| true, || panic!("a healthy VM must not be restarted"), 3)
                .unwrap();
        assert!(!already_up);
    }

    #[test]
    fn recovery_reports_a_restart_that_never_answers() {
        let error = VmRuntime::recover_with(|| false, || Ok(()), 2).unwrap_err();
        assert!(error.contains("did not answer"), "{error}");
    }

    #[test]
    fn clock_channel_sends_the_host_epoch_and_reads_the_answer() {
        let directory = temporary("clock");
        let socket = directory.join("clock.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let recorded = Arc::new(Mutex::new(String::new()));
        let seen = recorded.clone();
        let guest = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0_u8; 128];
            let count = stream.read(&mut buffer).unwrap();
            *seen.lock().unwrap() = String::from_utf8_lossy(&buffer[..count]).to_string();
            stream.write_all(b"OK 1800000001\n").unwrap();
            let _ = stream.shutdown(Shutdown::Write);
        });
        let response = clock_request(&socket, "SET 1800000000\n").unwrap();
        guest.join().unwrap();
        assert_eq!(response, "OK 1800000001");
        assert_eq!(*recorded.lock().unwrap(), "SET 1800000000\n");
        fs::remove_dir_all(directory).ok();
    }

    #[test]
    fn paths_are_all_under_the_base_directory() {
        let paths = VmPaths::new("/tmp/turno-vm");
        assert_eq!(paths.vfkit(), Path::new("/tmp/turno-vm/vfkit"));
        assert_eq!(paths.vsock_api(), Path::new("/tmp/turno-vm/vsock.sock"));
        assert_eq!(paths.vsock_clock(), Path::new("/tmp/turno-vm/clock.sock"));
    }

    #[test]
    fn the_proxy_prefers_its_last_port_and_falls_back_when_taken() {
        let directory = temporary("proxy-port");
        let socket = directory.join("guest.sock");
        let mut first = Proxy::start(socket.clone(), None).unwrap();
        let port = first.port;
        first.stop();

        let mut second = Proxy::start(socket.clone(), Some(port)).unwrap();
        assert_eq!(second.port, port, "a restart must keep the window's port");
        second.stop();

        let held = TcpListener::bind(("127.0.0.1", port)).unwrap();
        let mut third = Proxy::start(socket, Some(port)).unwrap();
        assert_ne!(third.port, port, "an occupied port must fall back");
        third.stop();
        drop(held);
        fs::remove_dir_all(directory).ok();
    }

    #[test]
    fn host_epoch_is_in_the_present() {
        assert!(host_epoch() > 1_700_000_000);
    }

    #[test]
    fn the_disk_must_have_two_gigabytes_before_starting() {
        assert!(disk_start_error(Some(MIN_FREE_DISK_BYTES - 1)).is_some());
        assert!(disk_start_error(Some(MIN_FREE_DISK_BYTES)).is_none());
        assert!(disk_start_error(None).is_none());
        assert!(vm_disk_full(Some(LOW_DISK_BYTES - 1)));
        assert!(!vm_disk_full(Some(LOW_DISK_BYTES)));
    }

    #[test]
    fn free_disk_bytes_reads_a_real_volume() {
        assert!(free_disk_bytes(&std::env::temp_dir()).is_some());
    }

    #[test]
    fn shutdown_ends_the_process_it_started() {
        let directory = temporary("shutdown");
        let child = Command::new("sleep").arg("60").spawn().unwrap();
        let mut runtime = VmRuntime::new(VmPaths::new(&directory), VmConfig::default());
        runtime.child = Some(child);
        runtime
            .shutdown(Duration::from_millis(50))
            .expect("a shutdown must not hang");
        assert!(runtime.child.is_none());
        fs::remove_dir_all(directory).ok();
    }

    #[test]
    fn a_system_clock_jump_is_a_wake() {
        assert!(wake_detected(
            Duration::from_secs(30),
            Duration::from_secs(1)
        ));
        assert!(!wake_detected(
            Duration::from_secs(2),
            Duration::from_secs(1)
        ));
        assert!(!wake_detected(
            Duration::from_secs(6),
            Duration::from_secs(1)
        ));
        assert!(wake_detected(
            Duration::from_secs(12),
            Duration::from_secs(1)
        ));
    }

    fn release_server(body: &'static str) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0_u8; 512];
            let _ = stream.read(&mut buffer);
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(response.as_bytes());
        });
        port
    }

    #[test]
    fn the_server_speaks_a_supported_api_compatibility() {
        let compatible = release_server(r#"{"version":"1.1.0","commit":"abc123","apiCompat":1}"#);
        check_release(compatible).unwrap();

        // A different commit is fine: the boundary is what apiCompat names.
        let other_commit = release_server(r#"{"version":"1.2.0","commit":"other","apiCompat":1}"#);
        check_release(other_commit).unwrap();

        let too_new = release_server(r#"{"version":"2.0.0","commit":"abc123","apiCompat":2}"#);
        let error = check_release(too_new).unwrap_err();
        assert!(error.contains("API compatibility 2"), "{error}");

        let missing = release_server(r#"{"version":"1.1.0","commit":"abc123"}"#);
        let error = check_release(missing).unwrap_err();
        assert!(
            error.contains("does not report API compatibility"),
            "{error}"
        );
    }

    #[test]
    fn missing_files_respects_ab_slots_and_legacy_rootfs() {
        let base = temporary("missing-ab");
        let paths = VmPaths::new(&base);
        for path in [paths.vfkit(), paths.kernel(), paths.initrd()] {
            fs::write(path, b"x").unwrap();
        }
        // Empty dir still reports legacy rootfs.img.
        assert_eq!(paths.missing_files(), ["rootfs.img"]);

        // Legacy beta 20 install (rootfs.img only) passes without manual migration.
        fs::write(paths.rootfs(), b"legacy").unwrap();
        assert!(paths.missing_files().is_empty());

        // After migrating to A/B (even if legacy rootfs.img is gone), active slot satisfies check.
        fs::remove_file(paths.rootfs()).unwrap();
        let slots = slots::Slots::new(&base);
        fs::write(slots.path(slots::Slot::B), b"slot-b").unwrap();
        slots.activate(slots::Slot::B).unwrap();
        assert!(paths.missing_files().is_empty());

        // An interrupted .part file does not break missing_files.
        fs::write(base.join("rootfs-a.img.part"), b"half").unwrap();
        assert!(paths.missing_files().is_empty());

        // If the marked slot is missing and no fallback exists, missing_files names that slot.
        fs::remove_file(slots.path(slots::Slot::B)).unwrap();
        assert_eq!(paths.missing_files(), ["rootfs-b.img"]);
        fs::remove_dir_all(base).ok();
    }

    #[test]
    fn the_runtime_boots_the_active_slot_and_a_candidate_when_asked() {
        let base = temporary("active-rootfs");
        fs::write(base.join("rootfs.img"), b"legacy").unwrap();
        let runtime = VmRuntime::new(VmPaths::new(&base), VmConfig::default());
        assert_eq!(runtime.rootfs(), base.join("rootfs.img"));

        fs::write(base.join("rootfs-b.img"), b"new").unwrap();
        fs::write(base.join("active-rootfs"), b"B\n").unwrap();
        let runtime = VmRuntime::new(VmPaths::new(&base), VmConfig::default());
        assert_eq!(runtime.rootfs(), base.join("rootfs-b.img"));

        let candidate = base.join("candidate.img");
        fs::write(&candidate, b"candidate").unwrap();
        let config = VmConfig {
            rootfs: Some(candidate.clone()),
            ..VmConfig::default()
        };
        let runtime = VmRuntime::new(VmPaths::new(&base), config);
        assert_eq!(runtime.rootfs(), candidate);
        fs::remove_dir_all(base).ok();
    }

    #[test]
    fn a_candidate_that_speaks_the_wrong_api_is_not_activated() {
        let base = temporary("candidate-api-bad");
        fs::write(base.join("rootfs.img"), b"old").unwrap();
        let slots = slots::Slots::new(&base);
        let source = base.join("candidate.img");
        fs::write(&source, b"new").unwrap();
        let port = release_server(r#"{"version":"2.0.0","commit":"abc123","apiCompat":2}"#);

        let error = slots.promote(&source, |_| check_release(port)).unwrap_err();
        assert!(error.contains("API compatibility 2"), "{error}");
        assert_eq!(slots.active_rootfs(), base.join("rootfs.img"));
        assert!(!base.join("rootfs-a.img").exists());
        fs::remove_dir_all(base).ok();
    }

    #[test]
    fn a_compatible_candidate_becomes_the_active_slot() {
        let base = temporary("candidate-api-good");
        fs::write(base.join("rootfs.img"), b"old").unwrap();
        let slots = slots::Slots::new(&base);
        let source = base.join("candidate.img");
        fs::write(&source, b"new").unwrap();
        let port = release_server(r#"{"version":"1.2.0","commit":"other","apiCompat":1}"#);

        let slot = slots.promote(&source, |_| check_release(port)).unwrap();
        assert_eq!(slot, slots::Slot::A);
        assert_eq!(slots.active_rootfs(), base.join("rootfs-a.img"));
        assert_eq!(fs::read(base.join("rootfs-a.img")).unwrap(), b"new");
        fs::remove_dir_all(base).ok();
    }

    fn write_fake_vfkit(base: &Path) {
        use std::os::unix::fs::PermissionsExt;
        let python = base.join("fake_vfkit.py");
        fs::write(
            &python,
            r#"
import json, os, socketserver, sys, threading
from http.server import BaseHTTPRequestHandler

api_sock = None
clock_sock = None
image = None
args = sys.argv[1:]
for i, value in enumerate(args):
    if value == "--device" and i + 1 < len(args):
        dev = args[i + 1]
        if dev.startswith("virtio-vsock,port=1024"):
            for part in dev.split(","):
                if part.startswith("socketURL="):
                    api_sock = part[len("socketURL="):]
        if dev.startswith("virtio-vsock,port=1025"):
            for part in dev.split(","):
                if part.startswith("socketURL="):
                    clock_sock = part[len("socketURL="):]
        if dev.startswith("virtio-blk,path=") and image is None:
            image = dev[len("virtio-blk,path="):]

content = b""
if image and os.path.exists(image):
    with open(image, "rb") as handle:
        content = handle.read(64)
broken = b"broken" in content
bad_compat = b"bad-compat" in content

class ClockHandler(socketserver.StreamRequestHandler):
    def handle(self):
        line = self.rfile.readline()
        if line.startswith(b"ENV "):
            length = int(line.split()[1])
            _ = self.rfile.read(length)
            self.wfile.write(b"OK\n")
        elif line.startswith(b"GET"):
            self.wfile.write(b"TIME 1796556000\n")
        else:
            self.wfile.write(b"ERR bad-request\n")

class ApiHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        if broken:
            self.send_response(503)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if self.path == "/release":
            compat = 2 if bad_compat else 1
            body = json.dumps({"version": "fake", "commit": "0" * 40, "apiCompat": compat}).encode()
        else:
            body = b'{"status":"ok"}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *args):
        pass

class UnixServer(socketserver.ThreadingUnixStreamServer):
    allow_reuse_address = True

for sock in (api_sock, clock_sock):
    if sock:
        try:
            os.unlink(sock)
        except FileNotFoundError:
            pass

clock_server = UnixServer(clock_sock, ClockHandler)
threading.Thread(target=clock_server.serve_forever, daemon=True).start()
UnixServer(api_sock, ApiHandler).serve_forever()
"#,
        )
        .unwrap();
        let script = base.join("vfkit");
        fs::write(
            &script,
            format!(
                "#!/bin/sh\nexec /usr/bin/python3 '{}' \"$@\"\n",
                python.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(base.join("kernel.raw"), b"kernel").unwrap();
        fs::write(base.join("initrd-vsock.img"), b"initrd").unwrap();
        fs::write(base.join("rootfs.img"), b"legacy").unwrap();
    }

    fn fake_vm_env() -> std::collections::BTreeMap<String, String> {
        let mut env = std::collections::BTreeMap::new();
        env.insert("OPENBOT_SEED_EMAIL".into(), "prova@turno.local".into());
        env
    }

    #[test]
    fn a_real_fake_vfkit_process_promotes_a_to_b_and_reverts_broken_or_incompatible_candidates() {
        let base = temporary("ab-fake");
        write_fake_vfkit(&base);
        let paths = VmPaths::new(&base);
        let slots = slots::Slots::new(&base);
        let source = base.join("candidate.img");
        let env = fake_vm_env();
        let config = VmConfig {
            health_timeout: Duration::from_millis(800),
            ..VmConfig::default()
        };

        // 1. Legacy rootfs.img -> Slot A.
        fs::write(&source, b"image-a").unwrap();
        let promoted = install_and_promote(&paths, &config, &env, &source).unwrap();
        assert_eq!(promoted, slots::Slot::A);
        assert_eq!(slots.active_rootfs(), base.join("rootfs-a.img"));

        // 2. Broken candidate in Slot B (503 on /health) -> discarded, stays on Slot A.
        fs::write(&source, b"broken image").unwrap();
        let error = install_and_promote(&paths, &config, &env, &source).unwrap_err();
        assert!(error.contains("/health"), "{error}");
        assert_eq!(slots.active_rootfs(), base.join("rootfs-a.img"));
        assert!(!base.join("rootfs-b.img").exists());

        // 3. Incompatible apiCompat (2) in Slot B -> discarded, stays on Slot A.
        fs::write(&source, b"bad-compat image").unwrap();
        let error = install_and_promote(&paths, &config, &env, &source).unwrap_err();
        assert!(error.contains("API compatibility 2"), "{error}");
        assert_eq!(slots.active_rootfs(), base.join("rootfs-a.img"));
        assert!(!base.join("rootfs-b.img").exists());

        // 4. Good candidate -> Slot A promotes to Slot B.
        fs::write(&source, b"image-b").unwrap();
        let promoted = install_and_promote(&paths, &config, &env, &source).unwrap();
        assert_eq!(promoted, slots::Slot::B);
        assert_eq!(slots.active_rootfs(), base.join("rootfs-b.img"));

        // 5. Interrupted .part leftover is cleaned on next normal boot and Slot B boots cleanly.
        fs::write(base.join("rootfs-a.img.part"), b"half").unwrap();
        let mut runtime = VmRuntime::new(paths.clone(), config.clone());
        runtime.set_env(env);
        runtime.start().unwrap();
        assert_eq!(runtime.rootfs(), base.join("rootfs-b.img"));
        assert!(!base.join("rootfs-a.img.part").exists());
        runtime.stop();

        fs::remove_dir_all(base).ok();
    }
}
