// Adapted from CopilotKit/OpenBot v1.1.0 (MIT), desktop/src-tauri/src/connected/credentials.rs.
// Copyright (c) 2026 CopilotKit. See LICENSE-MIT-COPILOTKIT and THIRD_PARTY_NOTICES.md.

//! The sign-in to a Turno that runs elsewhere, kept in the operating system's credential store.
//!
//! Keychain on macOS, Credential Manager on Windows, the Secret Service on Linux, through the
//! `keyring` crate. One entry per Turno: the service is this app's identifier and the account is
//! the normalised address. Only the refresh token is kept. The access token lives in memory for
//! its hour and is never written anywhere; nothing token-shaped is written to a log.
//!
//! A DEBUG BUILD NEVER OPENS THE REAL CREDENTIAL STORE. Every unsigned dev build is a new binary
//! identity to macOS, so the Keychain asks for the login password again for an item the previous
//! build wrote. Debug builds keep the same refresh token in `DEBUG_FILE` inside the app's data
//! folder instead, and a signed release uses the Keychain. `TURNO_CREDENTIAL_STORE=file` forces
//! the file store anywhere, for a test machine.

use super::{host_of, Kind};
use crate::problem::Problem;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

/// The service every entry is filed under: the app's identifier, as `tauri.conf.json` has it.
pub const SERVICE: &str = "app.turno.desktop";

/// Where a debug build keeps its sign-ins, inside the app's data folder. Never the Keychain.
pub const DEBUG_FILE: &str = "connection-credentials-debug.json";

type MakeEntry = dyn Fn(&str) -> keyring_core::Result<keyring_core::Entry> + Send + Sync;

#[derive(Clone)]
enum Backend {
    Keyring(Arc<MakeEntry>),
    File(PathBuf),
}

/// Where a [`Store`] files its items: the person's sign-ins to servers, which are filed under
/// their address, and anything kept under a key of its own — the Turno account (#391). One
/// namespace never reads, writes or forgets another's.
#[derive(Clone, PartialEq, Eq)]
enum Namespace {
    /// Sign-ins to OpenBots at an address. An address, which `normalise` always gives back with a
    /// scheme, can never be a bare key like `account:official`.
    Servers,
    /// Items filed under one key, whatever address a caller passes.
    Named(String),
}

/// Where sign-ins are kept. Cheap to clone; every clone is the same store.
#[derive(Clone)]
pub struct Store {
    backend: Arc<Backend>,
    /// How many reads were asked of it. A test proves the launch gate asks nothing before the
    /// choice says the app is connected.
    reads: Arc<AtomicUsize>,
    namespace: Namespace,
}

impl Store {
    /**
    The store this build uses: the operating system's own in a signed release, a file in the app's
    data folder in a debug build. The file is chosen before anything is read, so a development run
    never asks macOS for the Keychain.
    */
    pub fn system(data_dir: &Path) -> Self {
        let forced = std::env::var("TURNO_CREDENTIAL_STORE")
            .is_ok_and(|value| value.eq_ignore_ascii_case("file"));
        if cfg!(debug_assertions) || forced {
            return Self::at_file(data_dir.join(DEBUG_FILE));
        }
        Self::keyring(|address| keyring::Entry::new(SERVICE, address).map(|entry| entry.inner))
    }

    /// A store of the caller's choosing: `keyring`'s in-memory one, in tests.
    pub fn of(store: Arc<keyring_core::CredentialStore>) -> Self {
        Self::keyring(move |address| store.build(SERVICE, address, None))
    }

    fn keyring<F>(make: F) -> Self
    where
        F: Fn(&str) -> keyring_core::Result<keyring_core::Entry> + Send + Sync + 'static,
    {
        Self {
            backend: Arc::new(Backend::Keyring(Arc::new(make))),
            reads: Arc::new(AtomicUsize::new(0)),
            namespace: Namespace::Servers,
        }
    }

    /// A file store at `path`, inside the app's data folder. Tests use it directly.
    fn at_file(path: PathBuf) -> Self {
        static SAID: std::sync::Once = std::sync::Once::new();
        SAID.call_once(|| {
            log::info!(
                "[connect] sign-ins for this build are kept in {}",
                path.display()
            );
        });
        Self {
            backend: Arc::new(Backend::File(path)),
            reads: Arc::new(AtomicUsize::new(0)),
            namespace: Namespace::Servers,
        }
    }

    /// The same physical store, filing its items under `key` whatever address a caller gives
    /// (#391). A clone shares the backend, so both see the same Keychain entry or file; neither
    /// sees the other's items, because one namespace has one key and the other has addresses.
    pub fn namespaced(&self, key: &str) -> Self {
        Self {
            backend: self.backend.clone(),
            reads: self.reads.clone(),
            namespace: Namespace::Named(key.to_owned()),
        }
    }

    /// The key this store files `address` under: the address itself, or the namespace's one key.
    /// Public so the refresh lock can name (namespace, key), which is the thing two sessions of
    /// the same sign-in share (#391, review 3.4).
    pub fn key_for(&self, address: &str) -> String {
        self.filed_as(address)
    }

    /// A name for THIS store's items, so two stores are never taken for one another: the same
    /// backend has one, and every clone of it has the same. Never a secret.
    pub fn namespace_name(&self) -> String {
        match &self.namespace {
            Namespace::Servers => "servers".to_owned(),
            Namespace::Named(key) => format!("named:{key}"),
        }
    }

    /// The key an item is filed under, in this namespace. A named namespace has one key and
    /// ignores the address a caller passes, which is what keeps a server's token out of its reach.
    fn filed_as(&self, address: &str) -> String {
        match &self.namespace {
            Namespace::Servers => address.to_owned(),
            Namespace::Named(key) => key.clone(),
        }
    }

    /// How many reads this store was asked for. The launch gate is tested with it; the count is
    /// never read by the app itself.
    pub fn reads(&self) -> usize {
        self.reads.load(Ordering::SeqCst)
    }

    /// The refresh token kept for `address`, or None when there is no sign-in for it.
    pub fn get(&self, address: &str) -> Result<Option<String>, Problem> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        let filed = self.filed_as(address);
        match self.backend.as_ref() {
            Backend::Keyring(entry) => match entry(&filed).and_then(|entry| entry.get_password()) {
                Ok(token) if token.is_empty() => Ok(None),
                Ok(token) => Ok(Some(token)),
                Err(keyring_core::Error::NoEntry) => Ok(None),
                Err(error) => Err(refused(&filed, "read", &error)),
            },
            Backend::File(path) => match read_file(path, &filed)? {
                Some(token) if token.is_empty() => Ok(None),
                saved => Ok(saved),
            },
        }
    }

    /// Keep `refresh_token` as the sign-in for `address`, in place of any earlier one.
    pub fn set(&self, address: &str, refresh_token: &str) -> Result<(), Problem> {
        let filed = self.filed_as(address);
        match self.backend.as_ref() {
            Backend::Keyring(entry) => entry(&filed)
                .and_then(|entry| entry.set_password(refresh_token))
                .map_err(|error| refused(&filed, "save", &error)),
            Backend::File(path) => {
                let mut saved =
                    read_all(path).map_err(|error| file_refused(&filed, "read", &error))?;
                saved.insert(filed.clone(), refresh_token.to_owned());
                write_file(path, &saved).map_err(|error| file_refused(&filed, "save", &error))
            }
        }
    }

    /// Forget the sign-in for `address`. Forgetting one that is not there is not a failure.
    pub fn forget(&self, address: &str) -> Result<(), Problem> {
        let filed = self.filed_as(address);
        match self.backend.as_ref() {
            Backend::Keyring(entry) => {
                match entry(&filed).and_then(|entry| entry.delete_credential()) {
                    Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
                    Err(error) => Err(refused(&filed, "remove", &error)),
                }
            }
            Backend::File(path) => {
                let mut saved =
                    read_all(path).map_err(|error| file_refused(&filed, "read", &error))?;
                if saved.remove(&filed).is_some() {
                    write_file(path, &saved)
                        .map_err(|error| file_refused(&filed, "remove", &error))?;
                }
                Ok(())
            }
        }
    }
}

/// The whole debug file, or an empty map when it does not exist yet.
fn read_all(path: &Path) -> Result<BTreeMap<String, String>, String> {
    match std::fs::read(path) {
        Ok(bytes) if bytes.is_empty() => Ok(BTreeMap::new()),
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| error.to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(error) => Err(error.to_string()),
    }
}

/// One address from the debug file.
fn read_file(path: &Path, address: &str) -> Result<Option<String>, Problem> {
    let saved = read_all(path).map_err(|error| file_refused(address, "read", &error))?;
    Ok(saved.get(address).cloned())
}

/// Replace the debug file whole, mode 0600, so a reader never sees half of one.
fn write_file(path: &Path, saved: &BTreeMap<String, String>) -> Result<(), String> {
    if let Some(directory) = path.parent() {
        std::fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    }
    let bytes = serde_json::to_vec_pretty(saved).map_err(|error| error.to_string())?;
    let partial = path.with_extension("partial");
    std::fs::write(&partial, bytes).map_err(|error| error.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&partial, std::fs::Permissions::from_mode(0o600))
            .map_err(|error| error.to_string())?;
    }
    std::fs::rename(&partial, path).map_err(|error| error.to_string())
}

/// The store's own words go to the log. They name the failure, never the secret: `keyring`'s
/// errors carry no credential except `BadEncoding`, whose bytes are left out here.
fn refused(address: &str, what: &str, error: &keyring_core::Error) -> Problem {
    let detail = match error {
        keyring_core::Error::BadEncoding(_) => "the stored sign-in is not text".to_owned(),
        keyring_core::Error::BadDataFormat(_, _) => "the stored sign-in is not readable".to_owned(),
        other => other.to_string(),
    };
    log::warn!(
        "[connect] could not {what} the sign-in for {} in the credential store: {detail}",
        host_of(address)
    );
    Kind::CredentialStore.problem(
        &host_of(address),
        format!("could not {what} the sign-in in the credential store: {detail}"),
    )
}

/// The file store's own failures, said the same way and never with the token.
fn file_refused(address: &str, what: &str, error: &str) -> Problem {
    log::warn!(
        "[connect] could not {what} the sign-in file for {}: {error}",
        host_of(address)
    );
    Kind::CredentialStore.problem(
        &host_of(address),
        format!("could not {what} the sign-in file: {error}"),
    )
}

#[cfg(test)]
pub(crate) fn in_memory() -> Store {
    Store::of(keyring_core::mock::Store::new().expect("keyring's in-memory store"))
}

#[cfg(test)]
mod tests {
    use super::super::kind_of;
    use super::*;

    const ADDRESS: &str = "https://openbot.example.com";

    // Built at run time, so no token-shaped literal sits in the source for a scanner to stop.
    fn refresh_token(body: &str) -> String {
        format!("obr_{}", body.repeat(8))
    }

    /// The service is the app's identifier, from the one place the app declares it.
    #[test]
    fn the_service_is_the_apps_identifier() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        assert_eq!(config["identifier"], SERVICE);
    }

    /// A debug build keeps the refresh token in a file in its data folder, never in the Keychain.
    #[test]
    fn the_debug_store_is_a_private_file_in_the_data_folder() {
        let directory = crate::test_support::temp_root("credential-file");
        let store = Store::at_file(directory.join(DEBUG_FILE));
        assert_eq!(store.get(ADDRESS).unwrap(), None);

        let token = refresh_token("F1le");
        store.set(ADDRESS, &token).unwrap();
        assert_eq!(store.get(ADDRESS).unwrap(), Some(token.clone()));
        // The file is the token's only home here, and nobody else can read it.
        let written = std::fs::read_to_string(directory.join(DEBUG_FILE)).unwrap();
        assert!(written.contains(&token));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(directory.join(DEBUG_FILE))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }
        // Another address is kept beside it, and forgetting one leaves the other.
        let other = refresh_token("0ther");
        store.set("https://other.example.com", &other).unwrap();
        store.forget(ADDRESS).unwrap();
        assert_eq!(store.get(ADDRESS).unwrap(), None);
        assert_eq!(store.get("https://other.example.com").unwrap(), Some(other));
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn a_sign_in_is_kept_per_address_replaced_and_forgotten() {
        let store = in_memory();
        assert_eq!(store.get(ADDRESS).unwrap(), None);
        store.forget(ADDRESS).expect("forgetting nothing is fine");

        let first = refresh_token("Ab3x");
        store.set(ADDRESS, &first).unwrap();
        assert_eq!(store.get(ADDRESS).unwrap(), Some(first));
        // Another OpenBot has a sign-in of its own.
        assert_eq!(store.get("https://other.example.com").unwrap(), None);

        let second = refresh_token("Zq9k");
        store.set(ADDRESS, &second).unwrap();
        assert_eq!(store.clone().get(ADDRESS).unwrap(), Some(second));

        store.forget(ADDRESS).unwrap();
        assert_eq!(store.get(ADDRESS).unwrap(), None);
    }

    /// A store that refuses (a locked keychain, a Credential Manager that is turned off) is said
    /// as that, with the next thing to do, and its failure never repeats the token.
    #[test]
    fn a_store_that_refuses_says_so_without_the_token() {
        let mock = keyring_core::mock::Store::new().unwrap();
        let store = Store::of(mock.clone());
        let entry = {
            use keyring_core::api::CredentialStoreApi;
            mock.build(SERVICE, ADDRESS, None).unwrap()
        };
        let cred: &keyring_core::mock::Cred = entry.as_any().downcast_ref().unwrap();
        cred.set_error(keyring_core::Error::NoStorageAccess(
            "the keychain is locked".into(),
        ));
        let token = refresh_token("Lm4p");
        let problem = store.set(ADDRESS, &token).expect_err("the store refused");
        assert_eq!(kind_of(&problem), Some(Kind::CredentialStore));
        assert_eq!(
            problem.said,
            if cfg!(windows) {
                "Turno couldn't save your sign-in on this computer. Check Windows Credential Manager, then try again."
            } else {
                "Turno couldn't save your sign-in on this computer. Unlock your keychain, then try again."
            }
        );
        let detail = problem.detail.unwrap();
        assert!(detail.contains("the keychain is locked"), "{detail}");
        assert!(!detail.contains(&token), "{detail}");
    }
}
