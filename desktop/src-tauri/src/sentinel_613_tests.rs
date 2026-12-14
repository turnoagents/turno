// Sentinel, #613 r3 adversarial round. Tests only; included by main.rs inside `mod tests`.
//
// A hole is written as a test of the CORRECT behavior. The r4 closed both holes, so these are
// ordinary tests now; if one regresses, the suite fails.
//
// Run: cargo test --bin openbot-desktop sentinel_613 -- --nocapture

const VALID_KEY: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";

fn valid_key() -> stack::Secrets {
    stack::Secrets::from([("KEY_ENCRYPTION_KEY".into(), VALID_KEY.into())])
}

/// Item 1: a usable key is a returning installation. Even with a rewritten or partial `.env`, it
/// must not probe volumes or leftovers, and must never reach an offer to start fresh.
#[test]
fn sentinel_613_a_valid_key_with_a_rewritten_env_never_offers_start_fresh() {
    for (label, env) in [
        ("database-url", "DATABASE_URL=postgres://fixture\n"),
        ("partial", "OPENAI_API_KEY=\n"),
        ("empty", ""),
    ] {
        let root = temp_root(&format!("sentinel-613-valid-key-{label}"));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join(".env"), env).unwrap();
        assert!(
            require_existing_encryption_key_with_recovery(
                &root,
                &valid_key(),
                || panic!("{label}: a valid key must not probe the database volume"),
                || panic!("{label}: a valid key must not probe leftovers"),
            )
            .is_ok(),
            "{label}: a valid key is a normal resume"
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}

/// Item 2: a protected-store refusal is not an absent key. The app must keep the error and show a
/// failure, not conclude "key unavailable" and offer to move data aside.
#[test]
fn sentinel_613_a_vault_refusal_is_not_a_missing_key() {
    let root = temp_root("sentinel-613-vault-refusal");
    std::fs::create_dir_all(root.join(".secrets")).unwrap();
    std::fs::write(root.join(".env"), "").unwrap();
    // A directory where the secret file belongs makes the read fail, like a locked or refused store.
    std::fs::create_dir(root.join(".secrets/KEY_ENCRYPTION_KEY.secret")).unwrap();
    assert!(
        openbot_desktop_lib::vault::already_given_no_ui(
            &root,
            &root.join(".env"),
            &["KEY_ENCRYPTION_KEY"],
        )
        .is_err(),
        "a refused store must surface as an error, never as an empty map"
    );
    std::fs::remove_dir(root.join(".secrets/KEY_ENCRYPTION_KEY.secret")).unwrap();
    let missing = openbot_desktop_lib::vault::already_given_no_ui(
        &root,
        &root.join(".env"),
        &["KEY_ENCRYPTION_KEY"],
    )
    .unwrap();
    assert!(missing.get("KEY_ENCRYPTION_KEY").is_none());
    std::fs::remove_dir_all(root).unwrap();
}

/// Item 3, native half: for a configured reinstall (`.env` with DATABASE_URL) the r3 names the
/// database in `database_reset`. The front draws Start fresh from that field, so the native offer
/// (`leftover_offer`, built from `leftover_volumes`) must include it too; the r4 pins it.
#[test]
fn sentinel_613_env_configured_database_reset_is_in_the_offer() {
            let root = temp_root("sentinel-613-env-offer");
            std::fs::create_dir_all(&root).unwrap();
            std::fs::write(root.join(".env"), "DATABASE_URL=postgres://fixture\n").unwrap();
            let error = require_existing_encryption_key_with_recovery(
                &root,
                &stack::Secrets::new(),
                || Ok(true),
                || Ok(database_leftovers(&[])),
            )
            .unwrap_err();
            assert_eq!(
                error.database_reset.as_deref(),
                Some("openbot_postgres-data"),
                "the r3 is expected to name the verified database"
            );
            assert!(
                error
                    .leftover_volumes()
                    .iter()
                    .any(|volume| volume == "openbot_postgres-data"),
                "the Start fresh card is drawn from database_reset; the reset offer is built from \
                 leftover_volumes, which is empty here, so the card's action cannot be bound"
            );
            std::fs::remove_dir_all(root).unwrap();
}

/// Item 3, reset half: a configured `.env` with the database alone and a truly absent key must
/// reach the reset; the card has to be able to complete.
#[test]
fn sentinel_613_env_configured_reset_reaches_the_backup() {
            let root = temp_root("sentinel-613-env-reset");
            std::fs::create_dir_all(&root).unwrap();
            std::fs::write(root.join(".env"), "DATABASE_URL=postgres://fixture\n").unwrap();
            let shell = Shell::default();
            *shell.leftover_database.lock().unwrap() = Some(LeftoverDatabase {
                root: root.clone(),
                volumes: vec!["openbot_postgres-data".into()],
                containers: Vec::new(),
                address: engine::Address::new(engine::Engine::Docker, None),
                database: Some("openbot_postgres-data".into()),
            });
            let mut reset_called = false;
            let result = reset_leftover_database_with(
                &shell,
                &root,
                &["openbot_postgres-data".into()],
                &[],
                true,
                || Ok(stack::Secrets::new()),
                |_, _| {
                    reset_called = true;
                    Ok(())
                },
            );
            assert!(
                reset_called,
                "the Start fresh card must be able to keep the database in a dated backup; got \
                 {result:?}"
            );
            std::fs::remove_dir_all(root).unwrap();
}
