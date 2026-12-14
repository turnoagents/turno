// Adapted from CopilotKit/OpenBot v1.1.0 (MIT), desktop/src-tauri/src/connected/choice.rs.
// Copyright (c) 2026 CopilotKit. See LICENSE-MIT-COPILOTKIT and THIRD_PARTY_NOTICES.md.

//! Where the person's choice is kept: `connection.json` in the app's configuration folder.
//!
//! `{ "mode": "local" | "connected", "address": "https://..." }`. No file means local, which is
//! what every installation from before this choice is. Never a secret: the sign-in is in the
//! system's credential store (`credentials`).

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const FILE: &str = "connection.json";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// OpenBot runs on this computer.
    #[default]
    Local,
    /// The app is connected to an OpenBot at an address.
    Connected,
}

/// One Turno that runs elsewhere, as the person added it: the address, and the organisation picked
/// there, which the relay names on every request.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Server {
    pub address: String,
    /// Whether a sign-in for this server is kept on this computer. A NON-SECRET MARKER, written
    /// when a sign-in succeeds and cleared when it is forgotten (#604). The menu reads this instead
    /// of the credential store, so drawing a page cannot make macOS ask for the Keychain password.
    #[serde(
        default,
        rename = "signedIn",
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub signed_in: bool,
    #[serde(
        default,
        rename = "organizationId",
        skip_serializing_if = "Option::is_none"
    )]
    pub organization_id: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Choice {
    #[serde(default)]
    pub mode: Mode,
    /// The normalised address last connected to. Kept through a sign-out and a switch back to
    /// this computer, so it can be offered again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    /// Every Turno that runs elsewhere which the person has added, the current one among them.
    /// Older files have only `address`; `read` moves it in here.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub servers: Vec<Server>,
    /// The organisation the person picked in the app at that address, which the relay names on
    /// every request. Not a secret. Kept through a sign-out, so signing in again at the same
    /// address works where the person left off (an app's token carries no memory of it, so the
    /// app is what remembers). Gone with a new address and back on this computer.
    #[serde(
        default,
        rename = "organizationId",
        skip_serializing_if = "Option::is_none"
    )]
    pub organization_id: Option<String>,
}

/// Whether `id` can be an organisation's id: letters, digits, `_` and `-`, at most 128.
pub fn valid_organization(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

impl Choice {
    /// The address, when the choice is to be connected to it.
    pub fn connected_to(&self) -> Option<&str> {
        match self.mode {
            Mode::Connected => self.address.as_deref(),
            Mode::Local => None,
        }
    }

    /// The organisation picked at `address`, if one was.
    pub fn organization_at(&self, address: &str) -> Option<String> {
        self.servers
            .iter()
            .find(|server| server.address == address)
            .and_then(|server| server.organization_id.clone())
    }

    /// `address` added, or its organisation replaced. The list keeps the order it was added in.
    pub fn remember_server(&mut self, address: &str, organization: Option<String>) {
        match self
            .servers
            .iter_mut()
            .find(|server| server.address == address)
        {
            Some(server) => server.organization_id = organization,
            None => self.servers.push(Server {
                address: address.to_owned(),
                signed_in: false,
                organization_id: organization,
            }),
        }
    }

    /// Mark whether a sign-in for `address` is kept here. A marker, never a token: it exists so
    /// the menu never has to read the credential store to draw itself (#604).
    pub fn set_signed_in(&mut self, address: &str, signed_in: bool) {
        if let Some(server) = self
            .servers
            .iter_mut()
            .find(|server| server.address == address)
        {
            server.signed_in = signed_in;
        }
    }

    /// `address` gone from the list. The current connection is left as it is: removing a server
    /// is about the menu, not about ending a sign-in.
    pub fn forget_server(&mut self, address: &str) {
        self.servers.retain(|server| server.address != address);
    }
}

/// The choice once signed in at `address`: connected there, with the organisation picked earlier
/// kept only when it was picked at that same address. An organisation belongs to the OpenBot it
/// was picked at, and one the person has since left is answered as not found there, which the app
/// turns back into their own.
pub fn signed_in_at(earlier: &Choice, address: &str) -> Choice {
    let organization_id = earlier.organization_at(address);
    let mut choice = Choice {
        mode: Mode::Connected,
        address: Some(address.to_owned()),
        organization_id: organization_id.clone(),
        servers: earlier.servers.clone(),
    };
    choice.remember_server(address, organization_id);
    choice.set_signed_in(address, true);
    choice
}

pub fn path(config_dir: &Path) -> PathBuf {
    config_dir.join(FILE)
}

/// The choice on record. No file, or one that cannot be read, is local: the app then behaves as
/// it did before there was a choice.
///
/// A file from before the list of servers has only `address`; it becomes the one server in the
/// list, so the menu offers it and the connection it names is kept. The organisation is kept with
/// it, which is what a sign-in at that address went on from.
pub fn read(config_dir: &Path) -> Choice {
    std::fs::read(path(config_dir))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Choice>(&bytes).ok())
        // Connected to nothing is not connected.
        .filter(|choice| choice.mode == Mode::Local || choice.address.is_some())
        .map(|mut choice| {
            // The file can be edited by hand; an id that is not one is not sent anywhere.
            choice.organization_id = choice.organization_id.filter(|id| valid_organization(id));
            for server in &mut choice.servers {
                server.organization_id = server.organization_id.take().filter(|id| valid_organization(id));
            }
            // One entry per address, even in a file written by hand: the first one wins.
            let mut seen = std::collections::BTreeSet::new();
            choice.servers.retain(|server| seen.insert(server.address.clone()));
            // An older file's one address is the first server in the list, with the organisation
            // that was kept beside it. One already listed keeps what the list says about it.
            if let Some(address) = choice.address.clone() {
                if !seen.contains(&address) {
                    let organization = choice.organization_id.clone();
                    choice.remember_server(&address, organization);
                }
            }
            choice
        })
        .unwrap_or_default()
}

/// Keep `choice`, replacing the file whole so a reader never sees half of one.
pub fn write(config_dir: &Path, choice: &Choice) -> std::io::Result<()> {
    std::fs::create_dir_all(config_dir)?;
    let target = path(config_dir);
    let partial = config_dir.join(format!("{FILE}.partial"));
    std::fs::write(&partial, serde_json::to_vec_pretty(choice)?)?;
    std::fs::rename(&partial, &target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::temp_root;

    #[test]
    fn no_file_is_local_and_a_written_choice_reads_back() {
        let dir = temp_root("connection-choice");
        assert_eq!(read(&dir), Choice::default());
        assert_eq!(read(&dir).mode, Mode::Local);

        let connected = Choice {
            mode: Mode::Connected,
            address: Some("https://openbot.example.com".into()),
            organization_id: None,
            servers: Vec::new(),
        };
        write(&dir, &connected).unwrap();
        // Read back, the address is also the list's one server: an upgrade reads the same file.
        assert_eq!(
            read(&dir),
            Choice {
                servers: vec![Server {
                    address: "https://openbot.example.com".into(),
                    signed_in: false,
                    organization_id: None,
                }],
                ..connected.clone()
            }
        );
        assert_eq!(
            read(&dir).connected_to(),
            Some("https://openbot.example.com")
        );
        // The file is the agreed shape, and nothing else is written beside it. A file written
        // before the list keeps its shape; `read` adds the address to the list in memory.
        let file: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.join(FILE)).unwrap()).unwrap();
        assert_eq!(
            file,
            serde_json::json!({ "mode": "connected", "address": "https://openbot.example.com" })
        );
        let names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, [std::ffi::OsString::from(FILE)]);

        // Back on this computer, the address is remembered and not connected to.
        let local = Choice {
            mode: Mode::Local,
            ..connected
        };
        write(&dir, &local).unwrap();
        assert_eq!(read(&dir).connected_to(), None);
        assert_eq!(
            read(&dir).address.as_deref(),
            Some("https://openbot.example.com")
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_organisation_is_kept_beside_the_address_and_a_bad_id_is_not() {
        let dir = temp_root("connection-choice-organisation");
        let chosen = Choice {
            mode: Mode::Connected,
            address: Some("https://openbot.example.com".into()),
            organization_id: Some("org_9fK2-a".into()),
            servers: Vec::new(),
        };
        write(&dir, &chosen).unwrap();
        // The organisation is kept in both places, so either reader finds it.
        let read_back = read(&dir);
        assert_eq!(read_back.organization_id, Some("org_9fK2-a".into()));
        assert_eq!(
            read_back.organization_at("https://openbot.example.com"),
            Some("org_9fK2-a".into())
        );
        let file: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.join(FILE)).unwrap()).unwrap();
        assert_eq!(file["organizationId"], "org_9fK2-a");

        for bad in ["", "two words", "a/b", "line\nbreak", &"x".repeat(129)] {
            assert!(!valid_organization(bad), "{bad:?}");
        }
        assert!(valid_organization(&"x".repeat(128)));
        std::fs::write(
            dir.join(FILE),
            r#"{"mode":"connected","address":"https://openbot.example.com","organizationId":"a b"}"#,
        )
        .unwrap();
        assert_eq!(read(&dir).organization_id, None);
        assert_eq!(
            read(&dir).connected_to(),
            Some("https://openbot.example.com")
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_file_that_cannot_be_read_or_names_no_address_is_local() {
        let dir = temp_root("connection-choice-bad");
        std::fs::create_dir_all(&dir).unwrap();
        for bad in [
            "",
            "not json",
            r#"{"mode":"connected"}"#,
            r#"{"mode":"elsewhere"}"#,
        ] {
            std::fs::write(dir.join(FILE), bad).unwrap();
            assert_eq!(read(&dir), Choice::default(), "{bad}");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The file every installation has today names one address and no list. Reading it is what an
    /// upgrade does on the first launch: the address becomes the one server, so the menu offers it
    /// and the app stays connected where it was.
    #[test]
    fn an_older_file_with_one_address_becomes_the_first_server() {
        let dir = temp_root("connection-choice-migration");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join(FILE),
            r#"{"mode":"connected","address":"https://openbot.example.com","organizationId":"org_9fK2-a"}"#,
        )
        .unwrap();

        let migrated = read(&dir);
        assert_eq!(migrated.mode, Mode::Connected);
        assert_eq!(
            migrated.connected_to(),
            Some("https://openbot.example.com")
        );
        assert_eq!(
            migrated.servers,
            [Server {
                address: "https://openbot.example.com".into(),
                signed_in: false,
                organization_id: Some("org_9fK2-a".into()),
            }]
        );
        // The organisation is the server's, so signing in there again goes on where it left off.
        assert_eq!(
            signed_in_at(&migrated, "https://openbot.example.com").organization_id,
            Some("org_9fK2-a".into())
        );

        // Back on this computer, the address stays in the list and is offered again.
        let mut local = migrated.clone();
        local.mode = Mode::Local;
        local.organization_id = None;
        write(&dir, &local).unwrap();
        let read_back = read(&dir);
        assert_eq!(read_back.connected_to(), None);
        assert_eq!(read_back.servers, migrated.servers);

        // Written again, the file has both, so the next read is the same list and not a new one.
        let file: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.join(FILE)).unwrap()).unwrap();
        assert_eq!(
            file["servers"],
            serde_json::json!([{
                "address": "https://openbot.example.com",
                "organizationId": "org_9fK2-a",
            }])
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Two servers stay two, each with its own organisation, and the one signed in to is the one
    /// the app shows. A file that names `address` and also a list keeps one entry per address.
    #[test]
    fn the_list_keeps_each_server_and_its_own_organisation() {
        let dir = temp_root("connection-choice-list");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join(FILE),
            r#"{"mode":"connected","address":"https://a.example.com","servers":[{"address":"https://a.example.com","organizationId":"org_a"},{"address":"https://b.example.com","organizationId":"org_b"}]}"#,
        )
        .unwrap();
        let chosen = read(&dir);
        assert_eq!(chosen.servers.len(), 2, "{chosen:?}");
        assert_eq!(chosen.connected_to(), Some("https://a.example.com"));
        assert_eq!(
            chosen.organization_at("https://b.example.com"),
            Some("org_b".into())
        );

        // Signing in at the second keeps the first and makes the second current.
        let at_b = signed_in_at(&chosen, "https://b.example.com");
        assert_eq!(at_b.connected_to(), Some("https://b.example.com"));
        assert_eq!(at_b.organization_id, Some("org_b".into()));
        assert_eq!(at_b.servers.len(), 2);
        assert_eq!(
            at_b.organization_at("https://a.example.com"),
            Some("org_a".into())
        );

        // A new address is added, not put in place of the others.
        let at_c = signed_in_at(&at_b, "https://c.example.com");
        assert_eq!(
            at_c
                .servers
                .iter()
                .map(|server| server.address.as_str())
                .collect::<Vec<_>>(),
            [
                "https://a.example.com",
                "https://b.example.com",
                "https://c.example.com"
            ]
        );
        assert_eq!(at_c.organization_id, None);

        // Removing one leaves the others, and the current connection untouched.
        let mut without_b = at_b.clone();
        without_b.forget_server("https://b.example.com");
        assert_eq!(without_b.servers.len(), 1);
        assert_eq!(without_b.connected_to(), Some("https://b.example.com"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_hand_written_list_drops_a_bad_organisation_and_a_repeated_address() {
        let dir = temp_root("connection-choice-list-bad");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join(FILE),
            r#"{"mode":"local","servers":[{"address":"https://a.example.com","organizationId":"a b"},{"address":"https://a.example.com"},{"address":"https://b.example.com"}]}"#,
        )
        .unwrap();
        let chosen = read(&dir);
        assert_eq!(
            chosen
                .servers
                .iter()
                .map(|server| (server.address.as_str(), server.organization_id.as_deref()))
                .collect::<Vec<_>>(),
            [
                ("https://a.example.com", None),
                ("https://b.example.com", None)
            ]
        );
        let _ = std::fs::remove_dir_all(dir);
    }
}
