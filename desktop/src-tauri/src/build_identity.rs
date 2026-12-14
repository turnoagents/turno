//! What a build says about the source it came from, and what it keeps for support.
//!
//! A channel build (a stable release or a beta) shows the person its version and the date it was
//! compiled, and nothing else: the commit, the branch and a `-dirty` mark are build-machine words
//! that only help whoever receives a bug report. Those stay in the log and in the technical details
//! a person can copy from About, and never in the sentence on the screen (#568).
//!
//! This file is shared by `build.rs`, which labels the binary, and by the app's own tests. It only
//! reads strings, so both can compile it: `build.rs` includes it, and `main.rs` declares it as a
//! module.

/// Files that change while a release is packaged, not while its code changes: a version written
/// into `package.json`, Cargo's lock or the generated build record. A build is still clean when
/// these are the only tracked files that differ from the commit (#568).
pub const VERSION_FILES: [&str; 4] = [
    "package.json",
    "desktop/src-tauri/Cargo.toml",
    "desktop/src-tauri/Cargo.lock",
    "desktop/build-version.json",
];

fn is_version_file(path: &str) -> bool {
    let path = path.trim().trim_matches('"');
    VERSION_FILES
        .iter()
        .any(|file| path == *file || path.ends_with(&format!("/{file}")))
}

/// Whether `git status --porcelain --untracked-files=no` found a change outside the version files.
///
/// `status` is the porcelain output, whose paths are relative to the repository root. A rename is
/// two paths separated by ` -> `; it counts as packaging only when both sides are version files.
pub fn dirty_outside_version_files(status: &str) -> bool {
    status
        .lines()
        .filter(|line| !line.trim().is_empty())
        .any(|line| {
            let paths = line.get(3..).unwrap_or(line);
            !paths.split(" -> ").all(is_version_file)
        })
}

/// Whether this packaged version is one the channel publishes: a stable release (`1.1.0`) or a beta
/// (`1.1.0-beta.11`). Release candidates and internal builds are not channel builds: they are made
/// from a branch or a candidate and keep their commit in front of whoever runs them.
pub fn is_channel_build(packaged: &str) -> bool {
    let version = packaged.strip_suffix("-dirty").unwrap_or(packaged);
    match version.split_once('-') {
        None => true,
        Some((_, pre)) => pre.starts_with("beta."),
    }
}

/// Seconds since 1970 as "YYYY-MM-DD HH:MM UTC", with no date library for one line.
pub fn utc_minute(seconds: u64) -> String {
    let days = (seconds / 86_400) as i64;
    let minute_of_day = seconds % 86_400 / 60;
    // Howard Hinnant's days_from_civil, inverted.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02} UTC",
        minute_of_day / 60,
        minute_of_day % 60
    )
}

/// What the screens say: a channel build shows only the date; an internal or candidate build keeps
/// its commit and branch, which is what tells one worktree's build from another on the same Mac.
pub fn build_description(packaged: &str, commit: &str, branch: &str, built: u64) -> String {
    if is_channel_build(packaged) {
        return format!("Compilado em {}", utc_minute(built));
    }
    build_identity(commit, branch, built)
}

/// What the log and the copied technical details say, always with the commit and the branch.
pub fn build_identity(commit: &str, branch: &str, built: u64) -> String {
    let on = if branch.is_empty() {
        String::new()
    } else {
        format!(" em {branch}")
    };
    format!("Compilado em {}, de {commit}{on}", utc_minute(built))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_files_alone_do_not_mark_a_tree_dirty() {
        assert!(!dirty_outside_version_files(""));
        assert!(!dirty_outside_version_files(
            " M package.json\n M desktop/src-tauri/Cargo.toml\n M desktop/src-tauri/Cargo.lock\n"
        ));
        // A change next to them still does, and so does a rename that moves one away.
        assert!(dirty_outside_version_files(
            " M package.json\n M desktop/src-tauri/src/main.rs\n"
        ));
        assert!(dirty_outside_version_files(
            "R  desktop/src-tauri/Cargo.lock -> desktop/src-tauri/old.lock\n"
        ));
    }

    #[test]
    fn a_channel_build_shows_the_date_without_the_commit_or_the_branch() {
        let day = 1_792_647_660;
        assert_eq!(
            build_description("1.1.0-beta.11", "513029960", "nexus/beta11", day),
            "Compilado em 2026-10-22 05:41 UTC"
        );
        assert_eq!(
            build_description("1.1.0", "513029960", "nexus/beta11", day),
            "Compilado em 2026-10-22 05:41 UTC"
        );
        // The dirty mark a channel build may carry does not change what it is.
        assert_eq!(
            build_description("1.1.0-beta.11-dirty", "513029960", "nexus/beta11", day),
            "Compilado em 2026-10-22 05:41 UTC"
        );
        // Internal builds still name the worktree they came from.
        assert_eq!(
            build_description(
                "1.1.0-internal.892.g0c140734ecf0",
                "0c140734ecf0",
                "vertice/568",
                day
            ),
            "Compilado em 2026-10-22 05:41 UTC, de 0c140734ecf0 em vertice/568"
        );
        assert_eq!(
            build_identity("0c140734ecf0", "vertice/568", day),
            "Compilado em 2026-10-22 05:41 UTC, de 0c140734ecf0 em vertice/568"
        );
    }

    #[test]
    fn the_date_is_utc_and_the_leap_day_is_right() {
        assert_eq!(utc_minute(0), "1970-01-01 00:00 UTC");
        assert_eq!(utc_minute(951_782_400), "2000-02-29 00:00 UTC");
        assert_eq!(utc_minute(1_792_647_660), "2026-10-22 05:41 UTC");
    }
}
