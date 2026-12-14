//! Docker → VM migration, behind `vm-runtime`.
//!
//! The rule is copy, never move: the Docker volumes are the source of truth until the person accepts
//! the VM. This module works on directories so the installer can point it at a read-only snapshot
//! of the volume and a prepared VM data disk; the tests use fixtures and never touch Docker.
//!
//! The module deliberately refuses symlinks. A symlink in a data volume can point outside the
//! snapshot, and following it would copy something the person did not approve.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopiedFile {
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationReport {
    pub source: String,
    pub destination: String,
    pub files: Vec<CopiedFile>,
    pub bytes: u64,
}

impl MigrationReport {
    pub fn file(&self, path: &str) -> Option<&CopiedFile> {
        self.files.iter().find(|file| file.path == path)
    }
}

/// Copy a snapshot into an empty destination, hashing every file. The source is never modified.
pub fn migrate(source: &Path, destination: &Path) -> Result<MigrationReport, String> {
    let source = source
        .canonicalize()
        .map_err(|error| format!("the Docker snapshot {} cannot be read: {error}", source.display()))?;
    if !source.is_dir() {
        return Err(format!("{} is not a directory", source.display()));
    }
    if destination.exists() {
        let mut entries = fs::read_dir(destination)
            .map_err(|error| format!("could not inspect {}: {error}", destination.display()))?;
        if entries.next().is_some() {
            return Err(format!(
                "{} is not empty; migration never overwrites a destination",
                destination.display()
            ));
        }
    }
    fs::create_dir_all(destination)
        .map_err(|error| format!("could not create {}: {error}", destination.display()))?;
    let mut files = Vec::new();
    let mut bytes = 0_u64;
    copy_dir(&source, destination, Path::new(""), &mut files, &mut bytes)?;
    Ok(MigrationReport {
        source: source.display().to_string(),
        destination: destination.display().to_string(),
        files,
        bytes,
    })
}

/// The same copy in reverse, for a person returning to Docker after using the VM. The VM source is
/// left intact; the caller decides whether to promote the destination.
pub fn copy_back(vm_data: &Path, destination: &Path) -> Result<MigrationReport, String> {
    migrate(vm_data, destination)
}

fn copy_dir(
    source: &Path,
    destination: &Path,
    relative: &Path,
    files: &mut Vec<CopiedFile>,
    bytes: &mut u64,
) -> Result<(), String> {
    let mut entries: Vec<_> = fs::read_dir(source)
        .map_err(|error| format!("could not read {}: {error}", source.display()))?
        .collect::<Result<_, _>>()
        .map_err(|error| format!("could not read {}: {error}", source.display()))?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let from = entry.path();
        let to = destination.join(entry.file_name());
        let next = relative.join(entry.file_name());
        let metadata = fs::symlink_metadata(&from)
            .map_err(|error| format!("could not inspect {}: {error}", from.display()))?;
        if metadata.file_type().is_symlink() {
            return Err(format!(
                "{} is a symlink; migration refuses links that could point outside the snapshot",
                from.display()
            ));
        }
        if metadata.is_dir() {
            fs::create_dir(&to)
                .map_err(|error| format!("could not create {}: {error}", to.display()))?;
            copy_dir(&from, &to, &next, files, bytes)?;
            continue;
        }
        if !metadata.is_file() {
            return Err(format!("{} is not a regular file", from.display()));
        }
        fs::copy(&from, &to)
            .map_err(|error| format!("could not copy {} to {}: {error}", from.display(), to.display()))?;
        let copied = fs::metadata(&to)
            .map_err(|error| format!("could not read {}: {error}", to.display()))?;
        let digest = hash_file(&to)?;
        *bytes += copied.len();
        files.push(CopiedFile {
            path: path_text(&next),
            bytes: copied.len(),
            sha256: digest,
        });
    }
    Ok(())
}

fn path_text(path: &Path) -> String {
    path.components()
        .map(|component| component.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

pub fn hash_file(path: &Path) -> Result<String, String> {
    let bytes =
        fs::read(path).map_err(|error| format!("could not read {}: {error}", path.display()))?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    Ok(format!("{:x}", hasher.finalize()))
}

/// Compare a copied destination with the source report, so a partial copy is never promoted.
pub fn verify(report: &MigrationReport) -> Result<(), String> {
    let destination = PathBuf::from(&report.destination);
    for file in &report.files {
        let path = destination.join(&file.path);
        let actual = hash_file(&path)?;
        if actual != file.sha256 {
            return Err(format!(
                "{} does not match the source (expected {}, got {actual})",
                path.display(),
                file.sha256
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "turno-vm-migration-{label}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn fixture(root: &Path) {
        fs::create_dir_all(root.join("opt-data/models")).unwrap();
        fs::create_dir_all(root.join("workspace/project")).unwrap();
        fs::create_dir_all(root.join("profiles")).unwrap();
        fs::write(root.join("postgres.dump"), b"postgres-dump").unwrap();
        fs::write(root.join("opt-data/models/account.json"), b"account").unwrap();
        fs::write(root.join("workspace/project/file.txt"), b"file").unwrap();
        fs::write(root.join("profiles/person"), b"profile").unwrap();
    }

    #[test]
    fn migration_copies_every_file_and_leaves_the_docker_source_untouched() {
        let base = temp("copy");
        let source = base.join("docker");
        let destination = base.join("vm");
        fixture(&source);
        let before: Vec<_> = ["postgres.dump", "opt-data/models/account.json", "workspace/project/file.txt", "profiles/person"]
            .iter()
            .map(|path| hash_file(&source.join(path)).unwrap())
            .collect();
        let report = migrate(&source, &destination).unwrap();
        assert_eq!(report.files.len(), 4);
        verify(&report).unwrap();
        for path in ["postgres.dump", "opt-data/models/account.json", "workspace/project/file.txt", "profiles/person"] {
            assert!(source.join(path).is_file(), "the source lost {path}");
            assert_eq!(hash_file(&source.join(path)).unwrap(), hash_file(&destination.join(path)).unwrap());
        }
        assert_eq!(before[0], hash_file(&source.join("postgres.dump")).unwrap());
        fs::remove_dir_all(base).ok();
    }

    #[test]
    fn migration_refuses_a_non_empty_destination() {
        let base = temp("nonempty");
        let source = base.join("docker");
        let destination = base.join("vm");
        fixture(&source);
        fs::create_dir_all(&destination).unwrap();
        fs::write(destination.join("old"), b"old").unwrap();
        let error = migrate(&source, &destination).unwrap_err();
        assert!(error.contains("not empty"), "{error}");
        assert!(source.join("postgres.dump").is_file());
        fs::remove_dir_all(base).ok();
    }

    #[test]
    fn migration_refuses_a_symlink_in_the_snapshot() {
        let base = temp("symlink");
        let source = base.join("docker");
        let destination = base.join("vm");
        fixture(&source);
        std::os::unix::fs::symlink("/etc/hosts", source.join("escape")).unwrap();
        let error = migrate(&source, &destination).unwrap_err();
        assert!(error.contains("symlink"), "{error}");
        fs::remove_dir_all(base).ok();
    }

    #[test]
    fn copy_back_keeps_the_vm_source() {
        let base = temp("back");
        let vm = base.join("vm");
        let docker = base.join("docker-back");
        fixture(&vm);
        let report = copy_back(&vm, &docker).unwrap();
        verify(&report).unwrap();
        assert!(vm.join("postgres.dump").is_file());
        assert!(docker.join("postgres.dump").is_file());
        fs::remove_dir_all(base).ok();
    }

    #[test]
    fn verify_rejects_a_changed_destination() {
        let base = temp("changed");
        let source = base.join("docker");
        let destination = base.join("vm");
        fixture(&source);
        let report = migrate(&source, &destination).unwrap();
        fs::write(destination.join("postgres.dump"), b"changed").unwrap();
        assert!(verify(&report).is_err());
        fs::remove_dir_all(base).ok();
    }
}
