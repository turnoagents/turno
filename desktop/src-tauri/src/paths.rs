//! A folder as a person reads it.
//!
//! `std::fs::canonicalize` answers on Windows in the extended-length form,
//! `\\?\C:\Users\Ada\OpenBot`, which every Windows API accepts and nobody types. Kept, it reached
//! Settings as "Installed in \\?\C:\Users\Ada\OpenBot". `plain` gives the same folder back as
//! `C:\Users\Ada\OpenBot`, and `\\?\UNC\server\share\OpenBot` as `\\server\share\OpenBot`.
//!
//! Not the `dunce` crate, which does this for drive paths: its last release is from August 2024,
//! and it leaves a UNC path in its extended-length form.

use std::path::PathBuf;

/// `text` without its `\\?\` prefix when Windows reads what is left as the same place, and `None`
/// otherwise.
///
/// PURE AND PLATFORM-INDEPENDENT, so the Windows rules run in the suite on the Mac too: `std::path`
/// only parses a `\\?\` prefix on Windows, and the mount bug this exists for (#582) had no test
/// that could see it from another system.
///
/// What is left is the same place when the prefix is a drive followed by its root, or a UNC server
/// and share, and every name after it means itself without the prefix: no `.` or `..`, no reserved
/// character, no trailing space or period, no device name such as `CON`. The prefix also lifts the
/// 260-character limit, and the standard library puts it back by itself on a longer path it opens.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn windows_plain(text: &str) -> Option<String> {
    let (lead, rest) = if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        (r"\\", rest)
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        ("", rest)
    } else {
        return None;
    };
    let names = if lead.is_empty() {
        // `C:\Users\ada`: a drive letter, its colon and the root separator, then names.
        let mut characters = rest.chars();
        let drive = characters.next()?;
        if !drive.is_ascii_alphabetic() || characters.next()? != ':' || characters.next()? != '\\' {
            return None;
        }
        &rest[3..]
    } else {
        // `\\server\share`: two names of their own before the rest.
        let (server, tail) = rest.split_once('\\')?;
        let (share, names) = match tail.split_once('\\') {
            Some((share, names)) => (share, names),
            None => (tail, ""),
        };
        if !same_without_prefix(server) || !same_without_prefix(share) {
            return None;
        }
        names
    };
    let mut parts = names.split('\\').peekable();
    while let Some(part) = parts.next() {
        // A trailing separator is the folder itself; any other empty name Windows would drop.
        let last = parts.peek().is_none();
        if part.is_empty() && last {
            break;
        }
        if !same_without_prefix(part) {
            return None;
        }
    }
    Some(format!("{lead}{rest}"))
}

/// `path` without its `\\?\` prefix when Windows reads what is left as the same place, and `path`
/// unchanged otherwise, and on every other system.
#[cfg(windows)]
pub fn plain(path: PathBuf) -> PathBuf {
    match path.to_str().and_then(windows_plain) {
        Some(plain) => PathBuf::from(plain),
        None => path,
    }
}

#[cfg(not(windows))]
pub fn plain(path: PathBuf) -> PathBuf {
    path
}

/// The device names Windows answers in every folder, from "Naming Files, Paths, and Namespaces".
const DEVICES: [&str; 28] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "COM¹", "COM²", "COM³", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8",
    "LPT9", "LPT¹", "LPT²", "LPT³",
];

/// Whether Windows reads this one name the same with the `\\?\` prefix and without it. The prefix
/// sends a name to the file system as written; without it Windows trims a trailing space or period,
/// splits at a reserved character, and reads `NUL.txt` and `NUL .tar.gz` as the device `NUL`.
fn same_without_prefix(name: &str) -> bool {
    let base = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ');
    !name.is_empty()
        && !name.ends_with([' ', '.'])
        && !name
            .chars()
            .any(|c| c < ' ' || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
        && !DEVICES
            .iter()
            .any(|device| base.eq_ignore_ascii_case(device))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_means_itself_without_the_prefix_unless_windows_would_rewrite_it() {
        for name in [
            "OpenBot",
            "Administrator",
            "My Documents",
            ".openbot",
            "report.v2.txt",
            "Ünïcødé",
            "CONSOLE",
            "COM0",
            "COM10",
            "LPT",
            "con-fig",
            "aux_files",
        ] {
            assert!(same_without_prefix(name), "{name}");
        }
        for name in [
            "",
            "CON",
            "con",
            "Nul.txt",
            "NUL .tar.gz",
            "com1",
            "COM¹",
            "lpt9.log",
            "trailing.",
            "trailing ",
            "a/b",
            "a:b",
            "what?",
            "star*",
            "pipe|",
            "quote\"",
            "less<",
            "more>",
            "tab\there",
        ] {
            assert!(!same_without_prefix(name), "{name:?}");
        }
    }

    #[test]
    fn plain_drops_the_extended_length_prefix_from_drive_and_unc_paths() {
        for (verbatim, expected) in [
            (
                r"\\?\C:\Users\Administrator\OpenBot",
                r"C:\Users\Administrator\OpenBot",
            ),
            (r"\\?\c:\Users\ada\OpenBot", r"c:\Users\ada\OpenBot"),
            (r"\\?\D:\", r"D:\"),
            (
                r"\\?\C:\Users\RUNNER~1\AppData\Local\Temp\openbot-1",
                r"C:\Users\RUNNER~1\AppData\Local\Temp\openbot-1",
            ),
            (
                r"\\?\UNC\fileserver\homes\ada\OpenBot",
                r"\\fileserver\homes\ada\OpenBot",
            ),
            (r"\\?\UNC\fileserver\homes", r"\\fileserver\homes"),
        ] {
            assert_eq!(windows_plain(verbatim).as_deref(), Some(expected));
        }
    }

    #[test]
    fn plain_keeps_a_path_whose_meaning_the_prefix_carries() {
        for path in [
            // Already plain.
            r"C:\Users\Administrator\OpenBot",
            r"\\fileserver\homes\ada",
            // Names Windows would rewrite or read as a device.
            r"\\?\C:\Users\ada\CON",
            r"\\?\C:\Users\ada\nul.txt\OpenBot",
            r"\\?\C:\Users\ada\trailing.",
            r"\\?\C:\Users\ada\trailing ",
            r"\\?\C:\Users\ada\a/b",
            r"\\?\C:\Users\ada\..\bob",
            r"\\?\C:\Users\ada\.\OpenBot",
            r"\\?\UNC\fileserver\CON\ada",
            // A drive without its root is that drive's current folder.
            r"\\?\C:",
            // Not a drive or a share: no plain form names them.
            r"\\?\Volume{26a21bda-a627-11d7-9931-806e6f6e6963}\OpenBot",
            r"\\?\GLOBALROOT\Device\HarddiskVolume1\OpenBot",
            r"\\.\C:\OpenBot",
            r"\\?\UNC\fileserver",
        ] {
            assert_eq!(windows_plain(path), None, "{path}");
        }
    }

    /// The real shape: a folder `canonicalize` resolves on this runner, which answers in the
    /// extended-length form on Windows, comes back plain and still names the same folder.
    #[test]
    fn a_canonical_folder_comes_back_plain_and_still_the_same_folder() {
        let root = crate::test_support::temp_root("plain-path");
        std::fs::create_dir_all(root.join("OpenBot")).unwrap();
        let canonical = std::fs::canonicalize(root.join("OpenBot")).unwrap();
        let shown = plain(canonical.clone());
        assert!(
            !shown.to_string_lossy().starts_with(r"\\?\"),
            "{}",
            shown.display()
        );
        if cfg!(windows) {
            assert!(canonical.to_string_lossy().starts_with(r"\\?\"));
        }
        assert_eq!(std::fs::canonicalize(&shown).unwrap(), canonical);
        std::fs::remove_dir_all(root).unwrap();
    }
}
