//! The environment the server inside the VM boots with (#491 M3).
//!
//! THE SAME INSTALLATION, A DIFFERENT MACHINE. The Docker path gets its environment from
//! `env::compose_with` and Compose; the VM gets its own server, its own Postgres, and a loopback
//! proxy. This module reuses the Docker builder for everything that is the person's (the model
//! credential, the generated keys, the telemetry), removes what only the container stack has
//! (Compose ports, the Hermes and computer services, the image names), and adds the identity the VM
//! needs to be a real deployment rather than the bench's single-user administrator.
//!
//! THE PERSONAL EDITION, AS ON THE DOCKER PATH. One person on their own Mac: `OPENBOT_EDITION=personal`
//! and `OPENBOT_SINGLE_USER`, with the app's install secret as the only door (#425). The machine ran
//! the team edition with a generated password until 13/12, and the person got another product in it:
//! no one-click Claude/ChatGPT/Google, no Mac folders, no personal onboarding. Every value the server
//! container gets in `deploy/desktop/docker-compose.yml` is written here under the same name, so the
//! two ways of running Turno stay the same Turno. A local process without the secret is refused by
//! the server, exactly as on the port the container publishes.
//!
//! NOTHING HERE IS LOGGED. The map holds keys and the generated secrets; `payload` is the only
//! serialisation, and it goes over the vsock to the guest, never to a log or the console.

use std::collections::BTreeMap;

use crate::engine::EngineStatus;
use crate::env::{self, Intelligence, Model, ModelCredential, Ports};

/// What the VM's server listens on inside the guest. The host reaches it through the proxy.
const VM_SERVER_PORT: u16 = 3001;
const VM_POSTGRES_PORT: u16 = 5432;
const VM_COMPUTER_PORT: u16 = 4100;

/// Build the guest environment from the installation's real choices.
///
/// `postgres` is the same decision the Docker path made: a local PostgreSQL, with no Intelligence
/// persistence. `proxy_port` is the loopback port the app opens, and the address the server knows
/// itself by. `host_token` is this run's token for the Mac's folders and connection watcher.
pub fn build(
    intelligence: &Intelligence,
    postgres: bool,
    model: &Model,
    kept: &BTreeMap<String, String>,
    proxy_port: u16,
    host_token: &str,
) -> Result<BTreeMap<String, String>, String> {
    if matches!(
        model.credential,
        ModelCredential::ChatGptPlan { .. } | ModelCredential::ProviderOAuth { .. }
    ) {
        return Err(
            "This sign-in keeps its tokens in a file on this computer, which the VM cannot read. Open Turno and connect the account there."
                .into(),
        );
    }

    let ports = Ports {
        app: proxy_port,
        server: VM_SERVER_PORT,
        postgres: VM_POSTGRES_PORT,
        computer: 0,
        bot: 0,
        langgraph: 0,
        supervisor: 0,
        harness: None,
    };
    /*
     * THE DOCKER BUILDER, THEN THE DIFFERENCES. Reusing it is what keeps the model keys, the
     * generated `KEY_ENCRYPTION_KEY`/`WORKER_SHARED_SECRET`, the telemetry and every future setting
     * in step. The removals below are the container stack, not the product.
     */
    let engine = EngineStatus {
        engine: None,
        address: None,
        responding: false,
        engine_socket: None,
        detail: String::new(),
    };
    let mut env = env::compose_with(
        intelligence,
        postgres,
        model,
        &engine,
        &ports,
        &[],
        None,
        kept,
    );

    for key in [
        "APP_PORT",
        "SERVER_PORT",
        "POSTGRES_PORT",
        "COMPUTER_PORT",
        "BOT_PORT",
        "LANGGRAPH_PORT",
        "SUPERVISOR_PORT",
        "TENANT_PACKAGE_DIR",
        "OPENBOT_TOOL_URL",
        "OPENBOT_SERVER_USER",
        "OPENBOT_BROWSER_URL",
        "OPENBOT_DESKTOP_HOST_TOKEN",
        "OPENBOT_THIS_MACHINE_CONTAINER_HOST",
        "OPENBOT_MODEL_OAUTH_FILE",
        "CHATGPT_AUTH_FILE",
        "ENGINE_SOCKET",
        "HOST_GATEWAY",
        "AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS",
        "PICKED_HARNESS_PORT",
        "PICKED_HARNESS_SOURCE",
        "PICKED_HARNESS_CONTAINER_URL",
        "COMPOSE_PROJECT_NAME",
        "COMPOSE_PROFILES",
        "COMPOSE_FILE",
        "IMAGE_PULL_POLICY",
        "SERVER_IMAGE",
        "SUPERVISOR_IMAGE",
        "COMPUTER_IMAGE",
        "BOT_IMAGE",
        "LANGGRAPH_IMAGE",
    ] {
        env.remove(key);
    }
    env.retain(|key, _| {
        !key.starts_with("COMPUTER_")
            && !key.starts_with("HERMES_")
            && !key.starts_with("IMAGE_")
            && !key.starts_with("COMPOSE_")
            && !key.starts_with("PICKED_HARNESS_")
            && key != "SUPERVISOR_TOKEN"
    });

    /*
     * A model endpoint the person runs on this Mac is reached from a container through
     * `host.docker.internal`; the guest's NAT gateway is the same machine. The server reads
     * `OPENAI_BASE_URL`, so the container address becomes that, with the gateway named.
     */
    if let Some(container) = env.remove("OPENAI_CONTAINER_BASE_URL") {
        env.insert(
            "OPENAI_BASE_URL".into(),
            container.replace("host.docker.internal", "192.168.64.1"),
        );
    }

    /*
     * The guest's own addresses. The server and Postgres are on the guest's loopback; the person's
     * browser reaches the same server through the host proxy, and that is the address password
     * sign-in returns to. `localhost` is trusted beside the numeric address because both resolve
     * here and the browser may have been sent to either.
     */
    env.insert("PORT".into(), VM_SERVER_PORT.to_string());
    env.insert("HOST".into(), "127.0.0.1".into());
    // The guest has an interface the Mac can reach; the API answers only its loopback (#491 B-03).
    env.insert("TURNO_BIND_HOST".into(), "127.0.0.1".into());
    env.insert(
        "SERVER_INTERNAL_URL".into(),
        format!("http://127.0.0.1:{VM_SERVER_PORT}"),
    );
    if postgres {
        env.insert("OPENBOT_PERSISTENCE".into(), "postgres".into());
        env.insert(
            "DATABASE_URL".into(),
            "postgres://openbot@127.0.0.1:5432/openbot".into(),
        );
    }
    /*
     * THE REST OF THE CONTAINER'S ENVIRONMENT (`deploy/desktop/docker-compose.yml`, x-shared-environment).
     * The Hermes runtime, the model accounts and the assistant all run inside the server's own
     * machine, so each address is the guest's loopback and the gateway is none.
     */
    let secret_of = |env: &BTreeMap<String, String>, key: &str| {
        env.get(key)
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    };
    let managed = secret_of(&env, "MANAGED_AGENT_TOKEN").unwrap_or_else(env::secret);
    env.insert("MANAGED_AGENT_TOKEN".into(), managed.clone());
    env.insert("HERMES_MCP_TOKEN".into(), managed);
    env.insert("HERMES_BASE_URL".into(), String::new());
    env.insert("HERMES_BRIDGE_HOST".into(), "127.0.0.1".into());
    env.insert("HERMES_PROFILES_HOME".into(), "/opt/data".into());
    env.insert(
        "HERMES_MODEL_ACCOUNTS_HOME".into(),
        "/opt/data/model-accounts".into(),
    );
    env.insert("MANAGED_AGENT_AG_UI_URL".into(), String::new());
    env.insert("TENANT_PACKAGE_DIR".into(), "/app/examples/empresa".into());
    env.insert(
        "OPENBOT_TOOL_URL".into(),
        format!("http://127.0.0.1:{VM_SERVER_PORT}/api/agent-tools/call"),
    );
    if let Some(token) = env.remove(crate::learning_model::TOKEN) {
        env.insert("OPENBOT_LEARNING_MODEL_TOKEN".into(), token);
    }
    if let Some(token) = secret_of(kept, crate::install_token::NAME) {
        env.insert(crate::install_token::NAME.into(), token);
    }
    if secret_of(&env, crate::install_token::NAME).is_none() {
        return Err("The VM environment has no install secret.".into());
    }
    env.insert("OPENBOT_DESKTOP_HOST_TOKEN".into(), host_token.into());
    if let Some(secret) = env::GOOGLE_CLIENT_SECRET.filter(|value| !value.trim().is_empty()) {
        env.insert("TURNO_GOOGLE_OAUTH_CLIENT_SECRET".into(), secret.into());
    }
    /*
     * The VM runs its own `agent-computer` service on guest loopback :4100 (#749).
     * The token travels over vsock into `/run/turno-env` (0600 root:root) and is handed to
     * `agent-computer` via a one-shot file (removed on startup), never exposed to the agent shell.
     */
    env.insert(
        "AGENT_COMPUTER_URL".into(),
        format!("http://127.0.0.1:{VM_COMPUTER_PORT}"),
    );
    env.insert(
        "COMPUTER_TOKEN".into(),
        kept.get("COMPUTER_TOKEN")
            .map(|value| value.trim().to_string())
            .filter(|value| value.len() >= 16)
            .unwrap_or_else(env::secret),
    );
    /*
     * THE APP AND THE API IN ONE PROCESS. The server image carries the built app at this path; the
     * VM has no separate nginx, and the desktop window loads the same origin it calls `/api` on.
     */
    env.insert("APP_DIST_DIR".into(), "/app/app/dist".into());
    for_port(&mut env, proxy_port);

    // The worker refuses to start without these; they are generated once per installation.
    for key in ["KEY_ENCRYPTION_KEY", "WORKER_SHARED_SECRET"] {
        if env.get(key).is_none_or(|value| value.trim().is_empty()) {
            return Err(format!("The VM environment has no {key}."));
        }
    }
    Ok(env)
}

/// The secrets a later Start must find again, read back from what was built.
pub fn secrets_to_keep(env: &BTreeMap<String, String>) -> BTreeMap<String, String> {
    env::MINTED
        .iter()
        .filter_map(|key| {
            let written = if *key == crate::learning_model::TOKEN {
                "OPENBOT_LEARNING_MODEL_TOKEN"
            } else {
                key
            };
            env.get(written)
                .filter(|value| !value.trim().is_empty())
                .map(|value| (key.to_string(), value.clone()))
        })
        .collect()
}

/// The proxy port is known only after the runtime binds it; the URL keys are the only ones that
/// depend on it. The app builds the rest first, then this patches the address the window uses.
pub fn for_port(env: &mut BTreeMap<String, String>, proxy_port: u16) {
    let public = format!("http://127.0.0.1:{proxy_port}");
    env.insert("OPENBOT_PUBLIC_URL".into(), public.clone());
    env.insert(
        "TRUSTED_ORIGINS".into(),
        format!("{public},http://localhost:{proxy_port}"),
    );
}

/// The size the guest sees for its data disk. The file is sparse: only what the guest writes takes
/// room on the Mac, so the number is a ceiling, not a reservation.
pub const DATA_DISK_BYTES: u64 = 64 * 1024 * 1024 * 1024;

const DATA_DISK_FILE: &str = "vm-data.img";
const DATA_DISK_FORMAT_MARKER: &str = "vm-data.img.format";
/// Written by `scripts/vm/migrate-docker-to-vm.sh` (#654 M5); the guest restores it once.
const MIGRATION_DISK_FILE: &str = "vm-migration.img";

/// The Docker install's dump and folders, when the migration script left them for the next boot.
pub fn migration_disk(root: &std::path::Path) -> Option<std::path::PathBuf> {
    let path = root.join(MIGRATION_DISK_FILE);
    path.is_file().then_some(path)
}

/// Create the VM's data disk once, under the installation root, and grow an older, smaller one.
///
/// NO TOOL ON THE MAC. The file is created sparse and empty; the guest formats it with its own
/// `mkfs.ext4`, and only when this app asks for it: the marker beside the file is written BEFORE the
/// file, and while it exists the boot carries `turno.format_data=1`. The guest still refuses to
/// format a device that already holds a filesystem, so a marker left by a crash cannot wipe data.
/// The marker goes away when the VM answers healthy ([`data_disk_ready`]). An older disk smaller
/// than [`DATA_DISK_BYTES`] is only ever grown; the guest grows the filesystem online at mount.
pub fn data_disk(root: &std::path::Path) -> Result<std::path::PathBuf, String> {
    let path = root.join(DATA_DISK_FILE);
    if path.is_file() {
        let file = std::fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .map_err(|error| format!("{}: {error}", path.display()))?;
        let length = file
            .metadata()
            .map_err(|error| format!("{}: {error}", path.display()))?
            .len();
        if length < DATA_DISK_BYTES {
            file.set_len(DATA_DISK_BYTES)
                .map_err(|error| format!("{}: {error}", path.display()))?;
        }
        return Ok(path);
    }
    std::fs::create_dir_all(root).map_err(|error| format!("{}: {error}", root.display()))?;
    std::fs::write(root.join(DATA_DISK_FORMAT_MARKER), b"")
        .map_err(|error| format!("{}: {error}", root.display()))?;
    let file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|error| format!("{}: {error}", path.display()))?;
    file.set_len(DATA_DISK_BYTES)
        .map_err(|error| format!("{}: {error}", path.display()))?;
    Ok(path)
}

/// The machine's first opening on this computer: no data disk yet, or one never formatted. The
/// setup window then says "Preparing this computer" (#653 M4) instead of "Starting Turno".
pub fn first_boot(root: &std::path::Path) -> bool {
    !root.join(DATA_DISK_FILE).is_file() || data_disk_needs_format(root)
}

/// Whether the next boot must ask the guest to format the data disk.
pub fn data_disk_needs_format(root: &std::path::Path) -> bool {
    root.join(DATA_DISK_FORMAT_MARKER).is_file()
}

/// The guest formatted and mounted the data disk (the server answered): stop asking for a format.
pub fn data_disk_ready(root: &std::path::Path) -> Result<(), String> {
    match std::fs::remove_file(root.join(DATA_DISK_FORMAT_MARKER)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("{}: {error}", root.display())),
    }
}

#[cfg(test)]
mod data_disk_tests {
    use super::*;

    fn temp_root(name: &str) -> std::path::PathBuf {
        let root =
            std::env::temp_dir().join(format!("turno-data-disk-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        root
    }

    #[test]
    fn a_new_disk_is_sparse_needs_no_mac_tool_and_asks_the_guest_to_format_once() {
        let root = temp_root("new");
        let path = data_disk(&root).unwrap();
        let meta = std::fs::metadata(&path).unwrap();
        assert_eq!(meta.len(), DATA_DISK_BYTES);
        // Sparse: 64 GiB announced, almost nothing stored.
        use std::os::unix::fs::MetadataExt;
        assert!(meta.blocks() * 512 < 16 * 1024 * 1024);
        assert!(data_disk_needs_format(&root));
        data_disk_ready(&root).unwrap();
        assert!(!data_disk_needs_format(&root));
        // A second start keeps the same disk and asks for nothing.
        assert_eq!(data_disk(&root).unwrap(), path);
        assert!(!data_disk_needs_format(&root));
        data_disk_ready(&root).unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_older_smaller_disk_is_grown_and_never_formatted_again() {
        let root = temp_root("old");
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("vm-data.img");
        std::fs::write(&path, b"ext4 data the person owns").unwrap();
        let file = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
        file.set_len(2 * 1024 * 1024 * 1024).unwrap();
        drop(file);
        data_disk(&root).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().len(), DATA_DISK_BYTES);
        assert!(!data_disk_needs_format(&root));
        let start = std::fs::read(&path)
            .map(|bytes| bytes[..25].to_vec())
            .unwrap();
        assert_eq!(start, b"ext4 data the person owns");
        let _ = std::fs::remove_dir_all(&root);
    }
}

/// The bytes the guest writes to `/opt/turno-env`, owner-only.
///
/// A shell-sourced file, one `KEY='value'` per line. Values are single-quoted and any quote is
/// escaped the way a POSIX shell reads it back, so a key with punctuation cannot become a second
/// command. Newlines are refused: a value that spans lines is not a shell assignment.
pub fn payload(env: &BTreeMap<String, String>) -> Result<Vec<u8>, String> {
    let mut out = String::from(
        "# Written by Turno at boot through the vsock; owner-only. Never log this file.\n",
    );
    for (key, value) in env {
        if key.is_empty()
            || !key
                .chars()
                .all(|character| character.is_ascii_alphanumeric() || character == '_')
        {
            return Err(format!("not a shell variable name: {key:?}"));
        }
        if value.contains('\n') || value.contains('\r') {
            return Err(format!("{key} has a newline"));
        }
        out.push_str(key);
        out.push('=');
        out.push('\'');
        out.push_str(&value.replace('\'', "'\\''"));
        out.push_str("'\n");
    }
    Ok(out.into_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_boot_until_the_data_disk_is_formatted() {
        let root = std::env::temp_dir().join(format!("turno-vm-first-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        assert!(first_boot(&root));
        data_disk(&root).unwrap();
        assert!(first_boot(&root), "created but not yet formatted");
        data_disk_ready(&root).unwrap();
        assert!(!first_boot(&root));
        std::fs::remove_dir_all(&root).unwrap();
    }

    fn intelligence() -> Intelligence {
        Intelligence {
            api_url: "http://127.0.0.1:64770".into(),
            gateway_ws_url: "ws://127.0.0.1:64772".into(),
            api_key: "real-intelligence-key".into(),
        }
    }

    fn kept() -> BTreeMap<String, String> {
        BTreeMap::from([
            (
                "KEY_ENCRYPTION_KEY".into(),
                "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=".into(),
            ),
            ("WORKER_SHARED_SECRET".into(), "w".repeat(44)),
            (
                "OPENBOT_INSTALL_TOKEN".into(),
                "install-secret-of-this-mac-0123456789abcdef".into(),
            ),
        ])
    }

    fn model() -> Model {
        Model {
            credential: ModelCredential::OpenAi {
                api_key: "sk-real-model-key".into(),
            },
        }
    }

    #[test]
    fn the_machine_runs_the_personal_edition_behind_the_install_secret() {
        let env = build(
            &intelligence(),
            true,
            &model(),
            &kept(),
            51423,
            "host-token",
        )
        .unwrap();
        for (key, value) in [
            ("OPENBOT_EDITION", "personal"),
            ("OPENBOT_SINGLE_USER", "true"),
            ("INITIAL_ADMIN_EMAILS", "dev@openbot.local"),
            (
                "OPENBOT_INSTALL_TOKEN",
                "install-secret-of-this-mac-0123456789abcdef",
            ),
            ("OPENBOT_DESKTOP_HOST_TOKEN", "host-token"),
            ("OPENBOT_PUBLIC_URL", "http://127.0.0.1:51423"),
            (
                "TRUSTED_ORIGINS",
                "http://127.0.0.1:51423,http://localhost:51423",
            ),
        ] {
            assert_eq!(env.get(key).map(String::as_str), Some(value), "{key}");
        }
        // The personal edition refuses to start beside any sign-in provider.
        assert_eq!(env.get("OPENBOT_PASSWORD_AUTH"), None);
        assert_eq!(env.get("BETTER_AUTH_URL"), None);
        assert_eq!(env.get("BETTER_AUTH_SECRET"), None);
    }

    /// The machine and the container are one product: every setting the published Compose file gives
    /// the server has to reach the guest too, or a feature quietly disappears on one of them.
    #[test]
    fn every_setting_the_server_container_gets_reaches_the_machine() {
        let compose = include_str!("../../../deploy/desktop/docker-compose.yml");
        let block = compose
            .split("x-shared-environment:")
            .nth(1)
            .and_then(|rest| rest.split("\nservices:").next())
            .unwrap();
        let env = build(
            &intelligence(),
            true,
            &model(),
            &kept(),
            51423,
            "host-token",
        )
        .unwrap();
        // What only a container has, or what is empty unless the person chose it.
        let not_here = [
            "EMBEDDED_POSTGRES",
            "EMBEDDED_COMPUTER",
            "SERVER_PORT",
            "COMPUTER_SUPERVISOR_URL",
            "AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS",
            "SUPERVISOR_TOKEN",
            "OPENBOT_THIS_MACHINE_HOST",
            "HERMES_API_KEY",
            "COMPOSIO_API_KEY",
            "ARCADE_API_KEY",
            "OPENBOT_BROKER_PROVIDER",
            "TURNO_GOOGLE_OAUTH_CLIENT_SECRET",
        ];
        let mut checked = 0;
        for line in block.lines() {
            let line = line.trim();
            let Some((key, _)) = line.split_once(':') else {
                continue;
            };
            if line.starts_with('#')
                || !key
                    .chars()
                    .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
                || not_here.contains(&key)
            {
                continue;
            }
            assert!(env.contains_key(key), "{key} does not reach the machine");
            checked += 1;
        }
        assert!(checked > 15, "only {checked} settings were read");
    }

    #[test]
    fn the_secrets_to_keep_are_the_minted_ones_and_nothing_of_the_run() {
        let env = build(
            &intelligence(),
            true,
            &model(),
            &kept(),
            51423,
            "host-token",
        )
        .unwrap();
        let keep = secrets_to_keep(&env);
        for key in [
            "KEY_ENCRYPTION_KEY",
            "WORKER_SHARED_SECRET",
            "COMPUTER_TOKEN",
            "MANAGED_AGENT_TOKEN",
            "AGENT_TOOL_TOKEN",
            "OPENBOT_INSTALL_TOKEN",
        ] {
            assert!(keep.contains_key(key), "{key}");
        }
        assert!(!keep.values().any(|value| value == "host-token"));
        assert_eq!(keep.get("OPENAI_API_KEY"), None);
    }

    #[test]
    fn the_real_model_key_and_generated_secrets_travel() {
        let env = build(
            &intelligence(),
            true,
            &model(),
            &kept(),
            51423,
            "host-token",
        )
        .unwrap();
        assert_eq!(env.get("OPENAI_API_KEY"), Some(&"sk-real-model-key".into()));
        assert_eq!(
            env.get("KEY_ENCRYPTION_KEY"),
            Some(&"MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=".into())
        );
        assert_eq!(env.get("WORKER_SHARED_SECRET"), Some(&"w".repeat(44)));
        assert_eq!(env.get("OPENBOT_PERSISTENCE"), Some(&"postgres".into()));
        assert_eq!(env.get("PORT"), Some(&"3001".into()));
        assert_eq!(env.get("HOST"), Some(&"127.0.0.1".into()));
        // The API listens only on the guest's loopback (#491 B-03).
        assert_eq!(env.get("TURNO_BIND_HOST"), Some(&"127.0.0.1".into()));
        assert_eq!(
            env.get("DATABASE_URL"),
            Some(&"postgres://openbot@127.0.0.1:5432/openbot".into())
        );
        // The container stack is not part of the guest.
        assert_eq!(env.get("COMPUTER_SUPERVISOR_URL"), None);
        assert_eq!(env.get("HERMES_BASE_URL"), Some(&String::new()));
        assert_eq!(env.get("IMAGE_PULL_POLICY"), None);
        assert_eq!(env.get("SERVER_IMAGE"), None);
        assert_eq!(
            env.get("OPENBOT_TOOL_URL"),
            Some(&"http://127.0.0.1:3001/api/agent-tools/call".into())
        );
    }

    #[test]
    fn a_model_on_this_mac_is_reached_through_the_guest_gateway() {
        let model = Model {
            credential: ModelCredential::Compatible {
                base_url: "http://127.0.0.1:1234/v1".into(),
                container_base_url: Some("http://host.docker.internal:1234/v1".into()),
                api_key: "fake-key".into(),
                model: "local-model".into(),
            },
        };
        let env = build(&intelligence(), true, &model, &kept(), 51423, "host-token").unwrap();
        assert_eq!(
            env.get("OPENAI_BASE_URL"),
            Some(&"http://192.168.64.1:1234/v1".into())
        );
        assert_eq!(env.get("OPENAI_CONTAINER_BASE_URL"), None);
    }

    #[test]
    fn no_intelligence_placeholders_in_postgres_mode() {
        let env = build(
            &intelligence(),
            true,
            &model(),
            &kept(),
            51423,
            "host-token",
        )
        .unwrap();
        assert!(!env.keys().any(|key| key.starts_with("INTELLIGENCE_")));
        assert!(!env.keys().any(|key| key.starts_with("CPK_")));
        assert!(!env.values().any(|value| value.contains("bench-")));
    }

    #[test]
    fn a_chatgpt_plan_is_refused_rather_than_starting_without_its_file() {
        let model = Model {
            credential: ModelCredential::ChatGptPlan {
                store: "/Users/somebody/.codex/auth.json".into(),
            },
        };
        assert!(build(&intelligence(), true, &model, &kept(), 51423, "host-token").is_err());
    }

    #[test]
    fn the_proxy_port_patches_the_sign_in_addresses() {
        let mut env = BTreeMap::new();
        for_port(&mut env, 51423);
        assert_eq!(
            env.get("OPENBOT_PUBLIC_URL"),
            Some(&"http://127.0.0.1:51423".into())
        );
        assert_eq!(
            env.get("TRUSTED_ORIGINS"),
            Some(&"http://127.0.0.1:51423,http://localhost:51423".into())
        );
    }

    #[test]
    fn the_payload_is_shell_safe_and_never_spans_lines() {
        let mut env = BTreeMap::new();
        env.insert("PLAIN".into(), "value".into());
        env.insert("QUOTED".into(), "it's here".into());
        let text = String::from_utf8(payload(&env).unwrap()).unwrap();
        assert!(text.contains("PLAIN='value'"));
        assert!(text.contains("QUOTED='it'\\''s here'"));
        env.insert("BAD".into(), "two\nlines".into());
        assert!(payload(&env).is_err());
    }

    #[test]
    fn vm_env_sets_agent_computer_url_and_persists_computer_token() {
        let model = Model {
            credential: ModelCredential::None,
        };
        let env = build(&intelligence(), true, &model, &kept(), 51423, "host-token").unwrap();
        assert_eq!(
            env.get("AGENT_COMPUTER_URL"),
            Some(&"http://127.0.0.1:4100".into())
        );
        let minted = env.get("COMPUTER_TOKEN").expect("COMPUTER_TOKEN minted");
        assert!(minted.len() >= 16);

        let mut with_kept = kept();
        with_kept.insert(
            "COMPUTER_TOKEN".into(),
            "vault-kept-computer-token-123456".into(),
        );
        let env2 = build(
            &intelligence(),
            true,
            &model,
            &with_kept,
            51423,
            "host-token",
        )
        .unwrap();
        assert_eq!(
            env2.get("COMPUTER_TOKEN"),
            Some(&"vault-kept-computer-token-123456".into())
        );
    }
}
