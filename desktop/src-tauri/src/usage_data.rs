//! Settings' Share usage data switch, kept for the next launch in the app's configuration folder.
//!
//! Off is the same opt-out as launching with `COPILOTKIT_TELEMETRY_DISABLED=1`: the desktop's own
//! emitter forgets its identity and queue (`telemetry::Telemetry::stop_sharing`), the bundled CLI
//! is given the variable on every call (`local_eval::cli_environment`), the server is started with
//! it (`stack.rs`'s suppression override), and `telemetry link` is never asked for. The variable in
//! the app's own environment still wins: Settings cannot turn sharing on over it.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

/// Where the choice is kept, beside `zoom.json`.
pub const FILE: &str = "usage-data.json";

/// Turned off in Settings, for this launch. Read by every CLI call.
static OFF: AtomicBool = AtomicBool::new(false);

/// Whether this installation shares usage data, as Settings last saved it.
///
/// OFF UNLESS SOMEBODY SAID OTHERWISE (`UPSTREAM-2`). Sharing used to be the default, which meant a
/// fresh installation began sending usage to a third party before the person had seen the switch.
/// A record that cannot be read is off too: the failure has to fall in the direction of sending
/// nothing. Only an explicit `{"share": true}` — Settings' own switch — turns it on.
pub fn saved(directory: &Path) -> bool {
    std::fs::read_to_string(directory.join(FILE))
        .ok()
        .and_then(|record| serde_json::from_str::<serde_json::Value>(&record).ok())
        .and_then(|record| record.get("share")?.as_bool())
        .unwrap_or(false)
}

/// Keep the choice for the next launch. `set_off` applies it to this one.
pub fn save(directory: &Path, share: bool) -> std::io::Result<()> {
    std::fs::create_dir_all(directory)?;
    std::fs::write(
        directory.join(FILE),
        serde_json::json!({ "share": share }).to_string(),
    )
}

/// What this launch does, read once from the saved choice at startup and again on each change.
pub fn set_off(off: bool) {
    OFF.store(off, Ordering::SeqCst);
}

/// Turned off in Settings. The environment opt-outs are read separately, where they are inherited.
pub fn off() -> bool {
    OFF.load(Ordering::SeqCst)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sharing_is_off_until_the_person_turns_it_on_and_the_choice_is_kept() {
        /*
         * `UPSTREAM-2`, inverted on purpose: sharing used to be the default, so a fresh install
         * exported usage before anybody saw the switch. Nothing saved, and nothing readable, is
         * now OFF — the failure falls in the direction of sending nothing.
         */
        let directory = crate::test_support::temp_root("usage-data-choice");
        assert!(
            !saved(&directory),
            "nothing saved yet must not share"
        );
        save(&directory, true).unwrap();
        assert!(saved(&directory), "an explicit yes shares");
        save(&directory, false).unwrap();
        assert!(!saved(&directory));
        std::fs::write(directory.join(FILE), "not json").unwrap();
        assert!(!saved(&directory), "an unreadable record must not share");
        std::fs::remove_file(directory.join(FILE)).unwrap();
        save(&directory, true).unwrap();
        assert!(saved(&directory));
        let _ = std::fs::remove_dir_all(directory);
    }
}
