//! Headless proof of the VM runtime and its boot environment (#491 M3).
//!
//! It is the same `VmRuntime` the app's Start uses, with the same `vm_env` builder and the same
//! data disk, without a window. A script starts it, reads the proxy port, opens the app's own door
//! with the install secret, has a conversation, stops it, starts it again and checks the account and data
//! survived. The app itself is compiled with the same paths; a headless proof exists because a
//! window cannot be clicked from here.
//!
//! Env:
//!   TURNO_VM_BASE          assets (vfkit, kernel.raw, initrd-vsock.img, rootfs.img)
//!   TURNO_VM_ROOT          installation root (data disk and vault secrets live here)
//!   TURNO_VM_MODEL_KEY     optional API key for the Bot model
//!   TURNO_VM_MODEL_BASE_URL / TURNO_VM_MODEL_NAME  optional compatible endpoint
//!   TURNO_VM_PORT_FILE     where to write the proxy port
//!   TURNO_VM_STOP_FILE     when this file appears, stop cleanly
//!   TURNO_VM_ENTRY_FILE    optional file for the one-use address the app's window would open
//!
//! Never logs a secret.

#![cfg(feature = "vm-runtime")]

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use openbot_desktop_lib::env::{Intelligence, Model, ModelCredential};
use openbot_desktop_lib::install_token;
use openbot_desktop_lib::vm_env;
use openbot_desktop_lib::vm_runtime::{VmConfig, VmPaths, VmRuntime};

static STOP: AtomicBool = AtomicBool::new(false);

extern "C" fn stop(_: libc::c_int) {
    STOP.store(true, Ordering::SeqCst);
}

/// The runtime's own log, on stderr with the time, so a slow or failed boot says where it was.
struct Said(std::time::Instant);

impl log::Log for Said {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.target().starts_with("openbot_desktop")
    }
    fn log(&self, record: &log::Record) {
        if self.enabled(record.metadata()) {
            eprintln!("{:7.2}s {}", self.0.elapsed().as_secs_f64(), record.args());
        }
    }
    fn flush(&self) {}
}

fn main() {
    let _ = log::set_boxed_logger(Box::new(Said(std::time::Instant::now())));
    log::set_max_level(log::LevelFilter::Info);
    unsafe {
        libc::signal(libc::SIGTERM, stop as libc::sighandler_t);
        libc::signal(libc::SIGINT, stop as libc::sighandler_t);
    }
    let base = std::env::var("TURNO_VM_BASE").expect("TURNO_VM_BASE");
    let root = PathBuf::from(std::env::var("TURNO_VM_ROOT").expect("TURNO_VM_ROOT"));
    let port_file = std::env::var("TURNO_VM_PORT_FILE").expect("TURNO_VM_PORT_FILE");
    let stop_file = std::env::var("TURNO_VM_STOP_FILE").ok();
    let entry_file = std::env::var("TURNO_VM_ENTRY_FILE").ok();

    std::fs::create_dir_all(&root).expect("root");
    let data = vm_env::data_disk(&root).expect("data disk");
    let kept = openbot_desktop_lib::vault::already_given_no_ui(
        &root,
        &root.join(".env"),
        &openbot_desktop_lib::env::MINTED,
    )
    .expect("vault");
    let credential = match (
        std::env::var("TURNO_VM_MODEL_KEY").ok(),
        std::env::var("TURNO_VM_MODEL_BASE_URL").ok(),
        std::env::var("TURNO_VM_MODEL_NAME").ok(),
    ) {
        (Some(api_key), Some(base_url), Some(model)) => ModelCredential::Compatible {
            base_url: base_url.clone(),
            container_base_url: Some(base_url),
            api_key,
            model,
        },
        (Some(api_key), _, _) => ModelCredential::OpenAi { api_key },
        _ => ModelCredential::None,
    };
    let guest_env = vm_env::build(
        &Intelligence {
            api_url: String::new(),
            gateway_ws_url: String::new(),
            api_key: String::new(),
        },
        true,
        &Model { credential },
        &kept,
        0,
        "vm-proof-host-token",
    )
    .expect("environment");
    let generated = vm_env::secrets_to_keep(&guest_env);
    openbot_desktop_lib::vault::remember_all(&root, &generated).expect("save secrets");
    let token = generated
        .get(install_token::NAME)
        .cloned()
        .expect("install secret");

    let mut runtime = VmRuntime::new(
        VmPaths::new(PathBuf::from(base)),
        VmConfig {
            memory_mib: std::env::var("TURNO_VM_MEMORY_MIB")
                .ok()
                .and_then(|value| value.parse().ok())
                .unwrap_or(2048),
            data_disk: Some(data),
            format_data_disk: vm_env::data_disk_needs_format(&root),
            migration_disk: vm_env::migration_disk(&root),
            health_timeout: Duration::from_secs(120),
            ..VmConfig::default()
        },
    );
    runtime.set_env(guest_env);
    runtime.start().expect("VM start");
    vm_env::data_disk_ready(&root).expect("format marker");
    let port = runtime.proxy_port().expect("proxy port");
    std::fs::write(&port_file, format!("{port}\n")).expect("port file");
    println!("VM_READY port={port}");
    if let Some(path) = entry_file {
        // The one-use address a window opens, owner-only: the proof opens it in a browser.
        let base: reqwest::Url = format!("http://127.0.0.1:{port}").parse().expect("base");
        let client = install_token::client().expect("client");
        let entry =
            install_token::entry(&client, &base, Some(&token), &base).map_err(|error| error.said);
        match entry {
            Ok(url) => {
                #[cfg(unix)]
                {
                    use std::io::Write as _;
                    use std::os::unix::fs::OpenOptionsExt as _;
                    let mut file = std::fs::OpenOptions::new()
                        .create(true)
                        .write(true)
                        .truncate(true)
                        .mode(0o600)
                        .open(&path)
                        .expect("entry file");
                    file.write_all(url.as_str().as_bytes()).expect("entry");
                }
                println!("VM_ENTRY ready");
            }
            Err(said) => println!("VM_ENTRY failed: {said}"),
        }
    }
    use std::io::Write as _;
    let _ = std::io::stdout().flush();

    while !STOP.load(Ordering::SeqCst) {
        if let Some(file) = &stop_file {
            if std::path::Path::new(file).is_file() {
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    let _ = runtime.shutdown(Duration::from_secs(20));
}
