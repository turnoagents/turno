// Adapted from CopilotKit/OpenBot v1.1.0 (MIT), desktop/src-tauri/src/connected/account.rs.
// Copyright (c) 2026 CopilotKit. See LICENSE-MIT-COPILOTKIT and THIRD_PARTY_NOTICES.md.

/*!
The Turno account this Mac is signed in to, which is not a server it is connected to (#391).

A person runs Turno on their own Mac and signs in with their Turno account. The account identifies
them — the name the window shows, the e-mail the menu carries — and it is what the web app and the
license work from. It is NOT a connection: signing in does not move the window to the web app, does
not stop the installation here, and does not change `choice`. The two are kept apart on purpose:

- `connection.json`'s `choice` says where the window shows Turno (this computer, or a server).
- `account.json` says which Turno account is signed in on this Mac.

Signing out of one does not touch the other, and their tokens live under two entries in the
credential store: the account's under `ACCOUNT_KEY`, a sign-in to a server under its address. That
is the security review's first point: in `Mode::Local` nobody is `connected_to()`, so signing out by
the address on record would leave the account's token alive.

The account needs little: read the person's own identity. Its token asks for the least that does
that (`ACCOUNT_SCOPES`) rather than every scope of the API, and the identity lives here, on this
computer: nothing of it is handed to a server's environment or to a dev-actor.

THE MIGRATION, SIMPLIFIED (CEO, 22/11). An app that was connected to the official account's server
now shows the Turno it runs, once: the choice becomes this computer, the server stays in the list,
and `migrated.json` says it happened. Nothing is carried over and nothing is read in the background:
after the update the person clicks Entrar once, and the account exists because of that sign-in, in
its own namespace. The old server sign-in is left where it was, in the server's namespace, and
signing out of the account does not touch it.
*/

use super::address::{self, Metadata};
use super::choice;
use super::credentials::Store;
use super::sign_in::{self, Attempt, Session};
use super::{host_of, Kind};
use crate::problem::Problem;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Where the official Turno account is: a constant, never something a page passes in. A sign-in
/// that could name its own server would be a way to send a person's account token elsewhere.
pub const OFFICIAL_ACCOUNT: &str = "https://app.turnoagents.com";

/// The account's own key in the credential store. An address can never be this, so it cannot
/// collide with a server's sign-in.
const ACCOUNT_KEY: &str = "account:official";

/// The scope that reads a person's own identity. The narrowest one there is for it.
pub const IDENTITY_SCOPE: &str = "people:read";

/// What the account's token is for: the identity, and a token that outlives the hour.
pub const ACCOUNT_SCOPES: [&str; 2] = [IDENTITY_SCOPE, "offline_access"];

/// `account.json`: which Turno account this Mac is signed in to, never a token.
pub const FILE: &str = "account.json";

/// The account, as the menu and the account screen show it. Only these three fields are kept:
/// never a token, never an image URL, never anything the server said about permissions.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Identity {
    pub id: String,
    pub email: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

impl Identity {
    /// The name to show: the person's, then their e-mail, then the id. Never `dev@openbot.local`,
    /// which is the single-person server's own placeholder.
    pub fn label(&self) -> String {
        if let Some(name) = self.name.as_deref().map(str::trim).filter(|name| !name.is_empty()) {
            return name.to_owned();
        }
        let email = self.email.trim();
        if !email.is_empty() && !email.ends_with("@openbot.local") {
            return email.to_owned();
        }
        self.id.clone()
    }
}

/// The account signed in on this Mac, as `account.json` has it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Account {
    /// The official address the account is signed in at. Kept so a sign-out can revoke by it.
    pub address: String,
    pub identity: Identity,
}

/// Path of `account.json` inside a configuration folder.
pub fn path(config_dir: &Path) -> PathBuf {
    config_dir.join(FILE)
}

/// The account on record, or None. A file that cannot be read is no account: the credential store
/// is what decides whether a sign-in is still there.
pub fn read(config_dir: &Path) -> Option<Account> {
    std::fs::read(path(config_dir))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Account>(&bytes).ok())
        .filter(|account| !account.address.is_empty() && !account.identity.id.is_empty())
}

/// Keep `account`, or forget it when None, mode 0600: an e-mail and a name are the person's.
pub fn write(config_dir: &Path, account: Option<&Account>) -> std::io::Result<()> {
    let target = path(config_dir);
    let Some(account) = account else {
        return match std::fs::remove_file(&target) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        };
    };
    std::fs::create_dir_all(config_dir)?;
    let partial = config_dir.join(format!("{FILE}.partial"));
    std::fs::write(&partial, serde_json::to_vec_pretty(account)?)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&partial, std::fs::Permissions::from_mode(0o600))?;
    }
    std::fs::rename(&partial, &target)
}

/**
The one-time migration, simplified by the CEO on 22/11.

An app that was CONNECTED to the official account's server (`Mode::Connected`, `OFFICIAL_ACCOUNT`)
now has to show the Turno it runs: the choice becomes this computer, the server stays in `servers`
with the organisation it had, and that is ALL. No token moves, no identity is read, the network is
not touched, and nothing happens on a later launch. After the update the person clicks Entrar once,
and the account exists because of that sign-in.

Only the official address is migrated: any other server is somebody's Turno, connected to on purpose,
and stays as it is.
*/
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Migrated {
    /// Nothing to migrate: already on this computer, not connected to the official address, or the
    /// migration already happened.
    Nothing,
    /// The choice is now this computer. The caller writes it, and then marks it.
    Linked,
}

/// `migrated.json`: the marker that the one-time migration of #391 happened. Its CONTENT means
/// nothing, and nothing ever deletes it — the file existing is the whole of it (#391, review 4).
pub const MARKER_FILE: &str = "migrated.json";

/// Whether the one-time migration already happened: the marker exists.
pub fn migrated(config_dir: &Path) -> bool {
    config_dir.join(MARKER_FILE).is_file()
}

/// Mark it, once the caller's choice is on disk.
pub fn mark_migrated(config_dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(config_dir)?;
    let partial = config_dir.join(format!("{MARKER_FILE}.partial"));
    std::fs::write(&partial, b"{}\n")?;
    std::fs::rename(&partial, config_dir.join(MARKER_FILE))
}

pub fn migrate_connected_to_local(config_dir: &Path, choice: &mut choice::Choice) -> Migrated {
    migrate_at(config_dir, choice, OFFICIAL_ACCOUNT)
}

/// [`migrate_connected_to_local`] for `official`: the official address in the app, a stand-in in a
/// test. Nothing else about the migration changes.
///
/// It marks, and it does NOT write the choice: `keep` is the caller's, and a marker written before
/// the choice was kept would leave a person on a server the app has already migrated away from. The
/// caller marks only once the choice is on disk.
fn migrate_at(config_dir: &Path, choice: &mut choice::Choice, official: &str) -> Migrated {
    if migrated(config_dir) {
        return Migrated::Nothing;
    }
    if choice.mode != choice::Mode::Connected {
        return Migrated::Nothing;
    }
    if choice.address.as_deref() != Some(official) {
        return Migrated::Nothing;
    }
    // The server stays in the list, with the organisation it had, and the choice is this computer.
    let organization = choice.organization_id.clone();
    choice.remember_server(official, organization);
    choice.mode = choice::Mode::Local;
    choice.organization_id = None;
    choice.address = Some(official.to_owned());
    log::info!("[account] the connected app is now on this computer, with its server sign-in kept");
    Migrated::Linked
}

/// Where the account's token lives: its own namespace in the store, apart from every server's
/// sign-in. `store` is the store the shell already uses.
pub fn account_store(store: &Store) -> Store {
    store.namespaced(ACCOUNT_KEY)
}

/// The account's metadata, with the scopes narrowed to what the account needs. The scopes are
/// intersected with what the server lists, and the identity scope missing is a refusal that names
/// it rather than a fallback to the whole API.
pub fn metadata_for_account() -> Result<Metadata, Problem> {
    metadata_at(OFFICIAL_ACCOUNT)
}

/// [`metadata_for_account`], at `address`: the official one in the app, a stand-in in a test.
fn metadata_at(address: &str) -> Result<Metadata, Problem> {
    let mut metadata = address::probe(address)?;
    if !metadata.scopes.iter().any(|scope| scope == IDENTITY_SCOPE) {
        return Err(Kind::TooOld.problem(
            &host_of(address),
            format!(
                "the metadata lists no {IDENTITY_SCOPE} scope (it lists {})",
                metadata.scopes.join(" ")
            ),
        ));
    }
    metadata.scopes = ACCOUNT_SCOPES
        .iter()
        .filter(|scope| metadata.scopes.iter().any(|listed| listed == *scope))
        .map(|scope| (*scope).to_owned())
        .collect();
    Ok(metadata)
}

/// Sign in to the official Turno account with `ACCOUNT_SCOPES` and read the person's identity.
/// `store` is `account_store` of the shell's store; the refresh token is kept there. Nothing here
/// touches `choice`, the window, or anything this computer runs.
pub fn sign_in(
    store: Store,
    attempt: &Attempt,
    wait: Duration,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<(Session, Identity), Problem> {
    sign_in_at(OFFICIAL_ACCOUNT, store, attempt, wait, open)
}

/// [`sign_in`], at `address`: the official one in the app, a stand-in in a test.
fn sign_in_at(
    address: &str,
    store: Store,
    attempt: &Attempt,
    wait: Duration,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<(Session, Identity), Problem> {
    let metadata = metadata_at(address)?;
    let session = sign_in::sign_in_with_scopes(
        address,
        &metadata,
        store,
        attempt,
        wait,
        &metadata.scopes,
        // The account's token is refused on the app's screens by the server's scope rule, and
        // proves itself on the person's own identity (review 3.1).
        sign_in::ACCOUNT_CHECK_PATH,
        open,
    )?;
    let identity = identity_of(&session)?;
    Ok((session, identity))
}

/// The account's saved sign-in, made current: the stored refresh token exchanged for a new access
/// token, and the identity read again from `/api/me`. `SessionEnded` when there is none.
pub fn resume(config_dir: &Path, store: Store) -> Result<(Session, Identity), Problem> {
    let account = read(config_dir);
    let address = account
        .as_ref()
        .map(|account| account.address.clone())
        .unwrap_or_else(|| OFFICIAL_ACCOUNT.to_owned());
    let metadata = metadata_at(&address)?;
    let session = sign_in::resume(&address, &metadata, store)?;
    let identity = identity_of(&session)?;
    Ok((session, identity))
}

/// [`sign_in_at`], for an end-to-end proof: the same code, against a real deployment.
#[cfg(test)]
pub fn sign_in_at_for_test(
    address: &str,
    store: Store,
    attempt: &Attempt,
    wait: Duration,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<(Session, Identity), Problem> {
    sign_in_at(address, store, attempt, wait, open)
}

/// The person's own identity, read with the account's token from `/api/me`.
fn identity_of(session: &Session) -> Result<Identity, Problem> {
    let host = session.host().to_owned();
    let access = session.access()?;
    let answered = super::http()
        .map_err(|error| Kind::Unreachable.problem(&host, error))?
        .get(format!("{}/api/me", session.address()))
        .bearer_auth(&access)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .map_err(|error| Kind::Unreachable.problem(&host, super::transport(error)))?;
    let status = answered.status();
    let body: serde_json::Value = answered.json().unwrap_or(serde_json::Value::Null);
    if !status.is_success() {
        return Err(Kind::SignInFailed.problem(
            &host,
            format!("GET /api/me answered {status} for the account's token"),
        ));
    }
    let user = body.get("user").cloned().unwrap_or(serde_json::Value::Null);
    let text = |field: &str| {
        user.get(field)
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    };
    let Some(id) = text("id") else {
        return Err(Kind::SignInFailed.problem(
            &host,
            "GET /api/me answered no id for the account",
        ));
    };
    Ok(Identity {
        id,
        email: text("email").unwrap_or_default(),
        name: text("name"),
    })
}

/// Sign out of the account: revoke by its own key, then forget it and the file. Never by
/// `connected_to()`, which is None in `Mode::Local` and would have left the token alive.
///
/// The server's own sign-in is not touched: the account has its own namespace, and a migrated app's
/// server sign-in is the server's, not a stand-in for the account (#391, review 4).
pub fn sign_out(config_dir: &Path, store: &Store) -> Result<(), Problem> {
    let account = read(config_dir);
    let address = account
        .as_ref()
        .map(|account| account.address.clone())
        .unwrap_or_else(|| OFFICIAL_ACCOUNT.to_owned());
    let account_store = account_store(store);
    let metadata = address::probe(&address).ok();
    let said = sign_in::sign_out_saved(&address, metadata.as_ref(), &account_store);
    write(config_dir, None).map_err(|error| {
        Kind::CredentialStore.problem(
            &host_of(&address),
            format!("could not forget the account on this computer: {error}"),
        )
    })?;
    log::info!("[account] signed out of the Turno account");
    said
}

#[cfg(test)]
mod tests {
    use super::super::credentials::in_memory;
    use super::super::fake_openbot::{Browser, FakeOpenBot, Shape};
    use super::super::kind_of;
    use super::*;
    use crate::test_support::temp_root;

    fn identity() -> Identity {
        Identity {
            id: "person-1".into(),
            email: "ana@example.com".into(),
            name: Some("Ana".into()),
        }
    }

    fn account() -> Account {
        Account {
            address: OFFICIAL_ACCOUNT.into(),
            identity: identity(),
        }
    }

    #[test]
    fn an_account_reads_back_and_a_deleted_one_is_none() {
        let dir = temp_root("account-record");
        assert_eq!(read(&dir), None);
        write(&dir, Some(&account())).unwrap();
        assert_eq!(read(&dir), Some(account()));
        write(&dir, None).unwrap();
        assert_eq!(read(&dir), None);
        // Forgetting twice is not a failure.
        write(&dir, None).unwrap();
    }

    /// The file holds the identity, and nothing token-shaped: no access, no refresh, no URL inside.
    #[test]
    fn the_record_is_the_identity_and_never_a_token() {
        let dir = temp_root("account-record-secret");
        write(&dir, Some(&account())).unwrap();
        let written = std::fs::read_to_string(path(&dir)).unwrap();
        for absent in ["oba_", "obr_", "token", "refresh", "access"] {
            assert!(!written.contains(absent), "{absent} in {written}");
        }
        assert!(written.contains("ana@example.com"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(path(&dir)).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "{mode:o}");
        }
    }

    /// The account's token lives in its own namespace: signing out of it, or of a server, leaves the
    /// other where it was. This is the review's point 1.
    #[test]
    fn the_account_store_is_its_own_namespace() {
        let store = in_memory();
        let account = account_store(&store);
        let server = "https://openbot.example.com";
        account.set(ACCOUNT_KEY, "obr_accountToken").unwrap();
        store.set(server, "obr_serverToken").unwrap();
        assert_eq!(
            account.get(ACCOUNT_KEY).unwrap(),
            Some("obr_accountToken".to_owned())
        );
        assert_eq!(
            store.get(server).unwrap(),
            Some("obr_serverToken".to_owned())
        );
        account.forget(ACCOUNT_KEY).unwrap();
        assert_eq!(account.get(ACCOUNT_KEY).unwrap(), None);
        assert!(store.get(server).unwrap().is_some());
        // And the account's key is not readable as any address in the shell's own store.
        assert_eq!(store.get(ACCOUNT_KEY).unwrap(), None);
    }

    #[test]
    fn the_label_is_the_name_then_the_email_never_the_dev_address() {
        assert_eq!(identity().label(), "Ana");
        assert_eq!(
            Identity {
                name: None,
                ..identity()
            }
            .label(),
            "ana@example.com"
        );
        assert_eq!(
            Identity {
                id: "person-1".into(),
                name: None,
                email: "dev@openbot.local".into(),
            }
            .label(),
            "person-1"
        );
    }

    /// The account is a constant, and the scopes it asks for are the narrow ones.
    #[test]
    fn the_official_address_and_the_narrow_scopes_are_constants() {
        assert_eq!(OFFICIAL_ACCOUNT, "https://app.turnoagents.com");
        assert_eq!(ACCOUNT_SCOPES, [IDENTITY_SCOPE, "offline_access"]);
        assert_eq!(IDENTITY_SCOPE, "people:read");
    }

    /// Block 1 of the review: the account's token is refused on the app's screens, so the sign-in
    /// must prove itself on `/api/me`. Proving it on `/api/runtime/info` would answer 403 and revoke
    /// a perfectly good sign-in.
    #[test]
    fn the_account_sign_in_survives_the_servers_narrow_scope_rule() {
        let _ports = crate::test_support::hold_ports();
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let browser = Browser::approves();
        let (session, identity) = sign_in_at(
            &openbot.address(),
            store.clone(),
            &Attempt::default(),
            Duration::from_secs(20),
            browser.opener(),
        )
        .unwrap();
        // It went through: no revocation, and a refresh token is kept.
        assert!(openbot.revoke_requests().is_empty());
        assert_eq!(identity.label(), "Ana");
        let access = session.access().unwrap();
        assert!(openbot.honours(&access));
        // And the token is exactly as narrow as the review asked: /api/me, 403 everywhere else.
        let client = super::super::http().unwrap();
        let me = client
            .get(format!("{}/api/me", session.address()))
            .bearer_auth(&access)
            .send()
            .unwrap();
        assert_eq!(me.status(), 200);
        for path in ["/api/tasks", "/api/runtime/info", "/api/secrets"] {
            let refused = client
                .get(format!("{}{path}", session.address()))
                .bearer_auth(&access)
                .send()
                .unwrap();
            assert_eq!(refused.status(), 403, "{path}");
        }
        assert_eq!(openbot.asked_scopes()[0], ACCOUNT_SCOPES);
        // Proving it where it is refused would have revoked the sign-in: the account proves itself
        // on /api/me, which is what `sign_in_at` passed.
        let refused = client
            .get(format!("{}/api/runtime/info", session.address()))
            .bearer_auth(&access)
            .send()
            .unwrap();
        assert_eq!(refused.status(), 403);
    }

    /// Review point 5: the account's sign-in asks for `people:read` and `offline_access`, never the
    /// whole API, and it reads the person's identity with that token.
    #[test]
    fn the_account_asks_for_the_narrow_scopes_and_reads_its_identity() {
        let _ports = crate::test_support::hold_ports();
        let openbot = FakeOpenBot::start(Shape::Current);
        let browser = Browser::approves();
        let (session, identity) = sign_in_at(
            &openbot.address(),
            in_memory(),
            &Attempt::default(),
            Duration::from_secs(20),
            browser.opener(),
        )
        .unwrap();
        assert_eq!(openbot.asked_scopes().len(), 1);
        assert_eq!(openbot.asked_scopes()[0], ACCOUNT_SCOPES);
        assert_eq!(identity.id, "person-1");
        assert_eq!(identity.email, "ana@example.com");
        assert_eq!(identity.label(), "Ana");
        assert!(openbot.honours(&session.access().unwrap()));
    }

    /// Review point 1: Sair of the account revokes at the server and forgets it here, while a
    /// server's sign-in is untouched. The account is not `connected_to()` in `Mode::Local`, which is
    /// exactly the bug the review named.
    #[test]
    fn signing_out_of_the_account_revokes_it_and_leaves_a_servers_sign_in_alone() {
        let _ports = crate::test_support::hold_ports();
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let browser = Browser::approves();
        let (_session, identity) = sign_in_at(
            &openbot.address(),
            account_store(&store),
            &Attempt::default(),
            Duration::from_secs(20),
            browser.opener(),
        )
        .unwrap();
        // A server's sign-in, kept beside it under its own address.
        let server = "https://openbot.example.com";
        store.set(server, "obr_serverToken").unwrap();

        let dir = temp_root("account-sign-out");
        write(
            &dir,
            Some(&Account {
                address: openbot.address(),
                identity,
            }),
        )
        .unwrap();
        sign_out(&dir, &store).unwrap();
        // Revoked: a request reached the revocation endpoint and it ended a live token.
        assert!(!openbot.revoke_requests().is_empty(), "not revoked");
        assert!(openbot.revoke_ended().iter().any(|ended| *ended));
        // Forgotten here, and the record with it.
        assert_eq!(account_store(&store).get(ACCOUNT_KEY).unwrap(), None);
        assert_eq!(read(&dir), None);
        // The server's sign-in is where it was.
        assert_eq!(store.get(server).unwrap(), Some("obr_serverToken".to_owned()));
    }

    /// Blocks 2, 3 and 4 of the review: the migration is a marker and a choice, with NO NETWORK,
    /// and it leaves the server's sign-in exactly where it was.
    #[test]
    fn the_migration_needs_no_network_and_keeps_the_servers_sign_in() {
        let dir = temp_root("account-migration");
        let store = in_memory();
        let server = "https://openbot.example.com";
        let token = format!("obr_{}", "Kq7m".repeat(8));
        store.set(server, &token).unwrap();

        let mut chosen = choice::Choice {
            mode: choice::Mode::Connected,
            address: Some(server.into()),
            organization_id: Some("org_ana".into()),
            servers: Vec::new(),
        };
        // The migration reaches for the official address; any address does here, and the point is
        // that it never asks one anything: no server is running in this test at all.
        assert_eq!(migrate_at(&dir, &mut chosen, server), Migrated::Linked);
        // The choice is this computer, and the server stayed in the list with its organisation.
        assert_eq!(chosen.mode, choice::Mode::Local);
        assert!(chosen
            .servers
            .iter()
            .any(|row| row.address == server
                && row.organization_id.as_deref() == Some("org_ana")));
        // The sign-in is untouched, in the namespace it was, whole.
        assert_eq!(store.get(server).unwrap(), Some(token.clone()));
        assert_eq!(account_store(&store).get(ACCOUNT_KEY).unwrap(), None);
        // And nothing at all was recorded as an account: after the update the person clicks Entrar.
        assert_eq!(read(&dir), None);
    }

    /// Review 4, point 3: an existing marker means migrated, whatever it contains. A previous
    /// attempt wrote `{}`, and a marker that reads as "never migrated" would migrate for ever.
    #[test]
    fn an_existing_marker_is_migrated_and_nothing_deletes_it() {
        let dir = temp_root("account-marker");
        std::fs::create_dir_all(&dir).unwrap();
        for content in [
            b"{}\n".as_slice(),
            b"".as_slice(),
            b"{\"identity\":\"done\"}\n".as_slice(),
            b"not json at all".as_slice(),
        ] {
            std::fs::write(dir.join(MARKER_FILE), content).unwrap();
            assert!(migrated(&dir), "{content:?} read as never migrated");
            let mut chosen = choice::Choice {
                mode: choice::Mode::Connected,
                address: Some("https://app.example.com".into()),
                organization_id: None,
                servers: Vec::new(),
            };
            assert_eq!(
                migrate_at(&dir, &mut chosen, "https://app.example.com"),
                Migrated::Nothing,
                "{content:?}"
            );
        }
        // Sair of the account is not the migration's business: the marker stays.
        let store = in_memory();
        sign_out(&dir, &store).unwrap();
        assert!(migrated(&dir), "Sair made the one-time migration run again");
    }

    /// Review 4, point 2: a person who chooses the official server again after the migration stays
    /// on it — "once" is once, even through Sair, which does not delete the marker.
    #[test]
    fn sair_and_choosing_the_official_server_again_do_not_migrate_back() {
        let dir = temp_root("account-migration-once");
        let store = in_memory();
        let official = "https://app.example.com";
        let mut connected = choice::Choice {
            mode: choice::Mode::Connected,
            address: Some(official.into()),
            organization_id: None,
            servers: Vec::new(),
        };
        assert_eq!(migrate_at(&dir, &mut connected, official), Migrated::Linked);
        // The caller keeps the choice, then marks it — and the marker is written once.
        mark_migrated(&dir).unwrap();
        // The person links an account and signs out of it: the real `sign_out`, not a helper.
        write(
            &dir,
            Some(&Account {
                address: official.into(),
                identity: identity(),
            }),
        )
        .unwrap();
        sign_out(&dir, &store).unwrap();
        assert!(migrated(&dir));
        // They choose that server in the menu, and the app opens again.
        let mut chosen_again = choice::Choice {
            mode: choice::Mode::Connected,
            address: Some(official.into()),
            organization_id: None,
            servers: Vec::new(),
        };
        let untouched = chosen_again.clone();
        assert_eq!(
            migrate_at(&dir, &mut chosen_again, official),
            Migrated::Nothing
        );
        assert_eq!(chosen_again, untouched, "nothing is rewritten");
        assert_eq!(chosen_again.connected_to(), Some(official));
    }

    /// A connected app at any other address is somebody's Turno, connected to on purpose.
    #[test]
    fn a_connected_app_at_another_address_is_left_alone() {
        let dir = temp_root("account-migration-elsewhere");
        let store = in_memory();
        let mut elsewhere = choice::Choice {
            mode: choice::Mode::Connected,
            address: Some("https://someone-else.example.com".into()),
            organization_id: None,
            servers: Vec::new(),
        };
        let untouched = elsewhere.clone();
        assert_eq!(
            migrate_at(&dir, &mut elsewhere, "https://app.example.com"),
            Migrated::Nothing
        );
        assert_eq!(elsewhere, untouched);
        assert!(!migrated(&dir));
        assert_eq!(store.get("https://someone-else.example.com").unwrap(), None);
    }

    /// The sign-in the server kept is not the account's: after the migration the person clicks
    /// Entrar, and THAT is what the account is. Nothing here reads it in the background.
    #[test]
    fn a_migrated_app_starts_with_no_account_until_the_person_enters() {
        let dir = temp_root("account-migrated-empty");
        let store = in_memory();
        let server = "https://app.example.com";
        store.set(server, "obr_serverToken").unwrap();
        let mut chosen = choice::Choice {
            mode: choice::Mode::Connected,
            address: Some(server.into()),
            organization_id: None,
            servers: Vec::new(),
        };
        assert_eq!(migrate_at(&dir, &mut chosen, server), Migrated::Linked);
        mark_migrated(&dir).unwrap();
        // No account on record, and the server's sign-in is still the server's own.
        assert_eq!(read(&dir), None);
        assert_eq!(store.get(server).unwrap(), Some("obr_serverToken".to_owned()));
        assert_eq!(account_store(&store).get(ACCOUNT_KEY).unwrap(), None);
        // A refused refresh records no identity either: the menu keeps saying "Este Mac".
        let openbot = FakeOpenBot::start(Shape::Current);
        store.set(&openbot.address(), "obr_expiredToken").unwrap();
        let failed = sign_in::resume(&openbot.address(), &metadata_at(&openbot.address()).unwrap(), in_memory())
            .expect_err("expired");
        assert_eq!(kind_of(&failed), Some(Kind::SessionEnded));
        assert_eq!(read(&dir), None);
    }
}
