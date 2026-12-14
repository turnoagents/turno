//! Native desktop bridge for "Open in Excel / Word / PowerPoint" (#359).
//!
//! Writes a temporary copy of an Office document under a safe per-app temp directory,
//! launches the system default application (or a requested macOS bundle) without shell
//! interpolation, and watches the file's modification time so Turno can detect when the
//! person saves changes externally and offer to import them back as a new version.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Allowed Office file extensions for native launch.
const ALLOWED_EXTENSIONS: &[&str] = &["xlsx", "csv", "docx", "pptx"];

/// Maximum allowed payload size (25 MiB, matching shared/office.ts).
pub const MAX_NATIVE_OFFICE_BYTES: usize = 25 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NativeOfficeSession {
    pub doc_id: String,
    pub path: String,
    pub initial_mtime_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NativeOfficeChange {
    pub doc_id: String,
    pub path: String,
    pub mtime_ms: u64,
    pub size_bytes: u64,
}

/// Sanitize an untrusted document title/filename into a safe basename with a valid extension.
pub fn sanitize_office_filename(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Office filename cannot be empty.".into());
    }
    let path = Path::new(trimmed);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .ok_or_else(|| "Office filename must include an extension.".to_string())?;

    if !ALLOWED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!("Unsupported Office extension: .{ext}"));
    }

    let stem_raw = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("document");
    let stem: String = stem_raw
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | '\0' | ':') && !c.is_control())
        .take(120)
        .collect();
    let clean_stem = stem.trim().trim_matches('.');
    let final_stem = if clean_stem.is_empty() {
        "document"
    } else {
        clean_stem
    };
    Ok(format!("{final_stem}.{ext}"))
}

/// Compute a safe temporary path inside `<temp_dir>/turno-office/<doc_id>/<filename>`.
pub fn safe_temp_office_path(
    base_temp_dir: &Path,
    doc_id: &str,
    filename: &str,
) -> Result<PathBuf, String> {
    let clean_id: String = doc_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(80)
        .collect();
    if clean_id.is_empty() {
        return Err("Invalid document id.".into());
    }
    let safe_name = sanitize_office_filename(filename)?;
    let dir = base_temp_dir.join("turno-office").join(&clean_id);
    Ok(dir.join(safe_name))
}

/// Write bytes to the safe temporary path and return its initial modification timestamp.
pub fn stage_office_file(
    base_temp_dir: &Path,
    doc_id: &str,
    filename: &str,
    bytes: &[u8],
) -> Result<NativeOfficeSession, String> {
    if bytes.len() > MAX_NATIVE_OFFICE_BYTES {
        return Err(format!(
            "File exceeds maximum size of {} bytes.",
            MAX_NATIVE_OFFICE_BYTES
        ));
    }
    let target = safe_temp_office_path(base_temp_dir, doc_id, filename)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create temporary Office folder: {e}"))?;
    }
    fs::write(&target, bytes).map_err(|e| format!("Failed to write temporary Office file: {e}"))?;
    let initial_mtime_ms = file_mtime_ms(&target)?;
    Ok(NativeOfficeSession {
        doc_id: doc_id.to_string(),
        path: target.to_string_lossy().into_owned(),
        initial_mtime_ms,
    })
}

/// Read the modification time of a path in milliseconds since UNIX epoch.
pub fn file_mtime_ms(path: &Path) -> Result<u64, String> {
    let meta = fs::metadata(path).map_err(|e| format!("Failed to stat file: {e}"))?;
    let modified = meta
        .modified()
        .map_err(|e| format!("Failed to read mtime: {e}"))?;
    let duration = modified
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::from_secs(0));
    Ok(duration.as_millis() as u64)
}

/// Check if a staged file has been modified since `since_mtime_ms`.
pub fn detect_mtime_change(
    doc_id: &str,
    path: &Path,
    since_mtime_ms: u64,
) -> Result<Option<NativeOfficeChange>, String> {
    let meta = fs::metadata(path).map_err(|e| format!("Failed to stat file: {e}"))?;
    let mtime = meta
        .modified()
        .map_err(|e| format!("Failed to read mtime: {e}"))?
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::from_secs(0))
        .as_millis() as u64;
    if mtime > since_mtime_ms {
        Ok(Some(NativeOfficeChange {
            doc_id: doc_id.to_string(),
            path: path.to_string_lossy().into_owned(),
            mtime_ms: mtime,
            size_bytes: meta.len(),
        }))
    } else {
        Ok(None)
    }
}

/// Launch a file in the system default desktop app without invoking a shell.
pub fn launch_native_office_app(path: &Path, app_name: Option<&str>) -> Result<(), String> {
    if !path.is_file() {
        return Err("Staged Office file does not exist.".into());
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("/usr/bin/open");
        if let Some(app) = app_name.map(str::trim).filter(|a| !a.is_empty()) {
            // Allow only plain application names without path traversal.
            if app.contains('/') || app.contains('\\') || app.contains('\0') {
                return Err("Invalid native application name.".into());
            }
            cmd.arg("-a").arg(app);
        }
        cmd.arg(path);
        let status = cmd
            .status()
            .map_err(|e| format!("Failed to invoke macOS open: {e}"))?;
        if !status.success() {
            return Err(format!("macOS open exited with status {status}"));
        }
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        let _ = app_name;
        let status = std::process::Command::new("explorer")
            .arg(path)
            .status()
            .map_err(|e| format!("Failed to open file on Windows: {e}"))?;
        if !status.success() {
            return Err(format!("Windows open exited with status {status}"));
        }
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = app_name;
        let status = std::process::Command::new("xdg-open")
            .arg(path)
            .status()
            .map_err(|e| format!("Failed to invoke xdg-open: {e}"))?;
        if !status.success() {
            return Err(format!("xdg-open exited with status {status}"));
        }
        return Ok(());
    }
}

/// Poll a staged file in a background thread and invoke `on_change` when the file is saved.
pub fn spawn_mtime_watcher<F>(
    doc_id: String,
    path: PathBuf,
    initial_mtime_ms: u64,
    max_duration: Duration,
    mut on_change: F,
) where
    F: FnMut(NativeOfficeChange) + Send + 'static,
{
    std::thread::spawn(move || {
        let start = SystemTime::now();
        let mut last_mtime = initial_mtime_ms;
        loop {
            std::thread::sleep(Duration::from_secs(2));
            if start.elapsed().unwrap_or(max_duration) >= max_duration {
                break;
            }
            if !path.is_file() {
                break;
            }
            if let Ok(Some(change)) = detect_mtime_change(&doc_id, &path, last_mtime) {
                last_mtime = change.mtime_ms;
                on_change(change);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_office_filename_strips_traversal_and_checks_extension() {
        assert_eq!(
            sanitize_office_filename("../../orcamento-q2.xlsx").unwrap(),
            "orcamento-q2.xlsx"
        );
        assert_eq!(
            sanitize_office_filename("Relatorio:Final.docx").unwrap(),
            "RelatorioFinal.docx"
        );
        assert!(sanitize_office_filename("malware.exe").is_err());
        assert!(sanitize_office_filename("noext").is_err());
    }

    #[test]
    fn stage_and_detect_mtime_change_works() {
        let dir = std::env::temp_dir().join(format!(
            "turno-office-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        let session = stage_office_file(&dir, "doc_123", "planilha.xlsx", b"v1").unwrap();
        let path = PathBuf::from(&session.path);
        assert!(path.is_file());
        assert!(detect_mtime_change("doc_123", &path, session.initial_mtime_ms)
            .unwrap()
            .is_none());

        std::thread::sleep(Duration::from_millis(20));
        fs::write(&path, b"v2-updated").unwrap();
        let changed =
            detect_mtime_change("doc_123", &path, session.initial_mtime_ms.saturating_sub(1000))
                .unwrap();
        assert!(changed.is_some());
        assert_eq!(changed.unwrap().size_bytes, 10);
        let _ = fs::remove_dir_all(&dir);
    }
}
