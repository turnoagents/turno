//! Two rootfs slots for the VM (#491 M6, issue #655).
//!
//! The active slot is named by a small marker file written after the candidate has answered
//! `/health` 200 and `/release` with a supported `apiCompat`. The data disk is separate and never
//! touched here, so a failed update only leaves an inactive slot to discard; the next Start reads
//! the old marker and boots the old image without asking.
//!
//! A candidate is copied to `<slot>.part` first. An app that closes mid-copy leaves that file
//! behind, which nothing reads; the active slot and its marker are untouched.

use std::fs;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

pub const LEGACY_ROOTFS: &str = "rootfs.img";
pub const SLOT_A: &str = "rootfs-a.img";
pub const SLOT_B: &str = "rootfs-b.img";
pub const MARKER: &str = "active-rootfs";

/// Extra free space required beyond the candidate image size itself before copying (#491 M6).
pub const INSTALL_HEADROOM_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Slot {
    A,
    B,
}

impl Slot {
    pub fn file_name(self) -> &'static str {
        match self {
            Slot::A => SLOT_A,
            Slot::B => SLOT_B,
        }
    }

    fn marker(self) -> &'static str {
        match self {
            Slot::A => "A",
            Slot::B => "B",
        }
    }

    fn other(self) -> Self {
        match self {
            Slot::A => Slot::B,
            Slot::B => Slot::A,
        }
    }
}

/// Refusal message when free disk space is smaller than `size + 512 MB`.
pub fn disk_install_error(size: u64, free: Option<u64>) -> Option<String> {
    let free = free?;
    let required = size.saturating_add(INSTALL_HEADROOM_BYTES);
    (free < required).then(|| {
        format!(
            "not enough free space for the new machine: it needs {:.1} GB and this computer has {:.1} GB free. Free up space and try again.",
            required as f64 / (1024.0 * 1024.0 * 1024.0),
            free as f64 / (1024.0 * 1024.0 * 1024.0)
        )
    })
}

#[derive(Clone, Debug)]
pub struct Slots {
    base: PathBuf,
}

impl Slots {
    pub fn new(base: impl Into<PathBuf>) -> Self {
        Self { base: base.into() }
    }

    pub fn path(&self, slot: Slot) -> PathBuf {
        self.base.join(slot.file_name())
    }

    pub fn marker_path(&self) -> PathBuf {
        self.base.join(MARKER)
    }

    /// The slot the marker names. A missing or unreadable marker defaults to A.
    pub fn active(&self) -> Slot {
        let Ok(text) = fs::read_to_string(self.marker_path()) else {
            return Slot::A;
        };
        if text.trim().eq_ignore_ascii_case("B") {
            Slot::B
        } else {
            Slot::A
        }
    }

    /// The slot a candidate goes into: never the active one.
    pub fn candidate(&self) -> Slot {
        if self.marker_path().is_file() {
            return self.active().other();
        }
        // No marker yet: a legacy rootfs.img is the active image, so the first update goes to A.
        if self.base.join(LEGACY_ROOTFS).is_file() {
            return Slot::A;
        }
        if self.path(Slot::A).is_file() {
            return Slot::B;
        }
        Slot::A
    }

    /// The image the next Start boots.
    ///
    /// - When the A/B marker exists, the marked slot wins if present; otherwise it falls back to
    ///   the legacy `rootfs.img`, then slot A, and finally the marked slot path (so missing-file
    ///   checks name the broken slot).
    /// - When no marker exists (beta 20 / pre-A/B install or empty directory), `rootfs.img` wins
    ///   when present (no manual migration needed), then `rootfs-a.img` if already staged, and
    ///   otherwise `rootfs.img` so first-open checks keep naming `rootfs.img`.
    pub fn active_rootfs(&self) -> PathBuf {
        let legacy = self.base.join(LEGACY_ROOTFS);
        if self.marker_path().is_file() {
            let active = self.path(self.active());
            if active.is_file() {
                return active;
            }
            if legacy.is_file() {
                return legacy;
            }
            let slot_a = self.path(Slot::A);
            if slot_a.is_file() {
                return slot_a;
            }
            return active;
        }
        if legacy.is_file() {
            return legacy;
        }
        let slot_a = self.path(Slot::A);
        if slot_a.is_file() {
            return slot_a;
        }
        legacy
    }

    /// Copy `source` into the candidate slot, atomically. The final name appears only after the
    /// whole file is there. Checks `size + 512 MB` free before copying.
    pub fn install(&self, slot: Slot, source: &Path) -> Result<PathBuf, String> {
        if !source.is_file() {
            return Err(format!(
                "the VM image to install is not a file: {}",
                source.display()
            ));
        }
        fs::create_dir_all(&self.base)
            .map_err(|error| format!("could not create the VM directory: {error}"))?;
        let size = fs::metadata(source)
            .map_err(|error| format!("could not measure the new VM image: {error}"))?
            .len();
        if let Some(error) = disk_install_error(size, super::free_disk_bytes(&self.base)) {
            return Err(error);
        }
        let destination = self.path(slot);
        let mut partial = destination.clone();
        partial.set_extension("img.part");
        fs::copy(source, &partial).map_err(|error| {
            let _ = fs::remove_file(&partial);
            format!(
                "could not copy the new VM image to {}: {error}",
                partial.display()
            )
        })?;
        fs::set_permissions(&partial, fs::Permissions::from_mode(0o600)).map_err(|error| {
            let _ = fs::remove_file(&partial);
            format!("could not protect the new VM image: {error}")
        })?;
        fs::rename(&partial, &destination).map_err(|error| {
            let _ = fs::remove_file(&partial);
            format!(
                "could not publish the new VM image at {}: {error}",
                destination.display()
            )
        })?;
        Ok(destination)
    }

    /// Mark `slot` active, atomically.
    pub fn activate(&self, slot: Slot) -> Result<(), String> {
        fs::create_dir_all(&self.base)
            .map_err(|error| format!("could not create the VM directory: {error}"))?;
        let temporary = self.marker_path().with_extension("tmp");
        let mut file = fs::File::create(&temporary)
            .map_err(|error| format!("could not write the active slot: {error}"))?;
        file.write_all(format!("{}\n", slot.marker()).as_bytes())
            .map_err(|error| format!("could not write the active slot: {error}"))?;
        fs::set_permissions(&temporary, fs::Permissions::from_mode(0o600))
            .map_err(|error| format!("could not protect the active slot: {error}"))?;
        fs::rename(&temporary, self.marker_path())
            .map_err(|error| format!("could not publish the active slot: {error}"))?;
        Ok(())
    }

    pub fn discard(&self, slot: Slot) {
        let _ = fs::remove_file(self.path(slot));
        let mut partial = self.path(slot);
        partial.set_extension("img.part");
        let _ = fs::remove_file(partial);
    }

    /// Remove leftovers from an interrupted update. Never touches the active slot or its marker.
    pub fn recover_interrupted(&self) {
        for slot in [Slot::A, Slot::B] {
            let mut partial = self.path(slot);
            partial.set_extension("img.part");
            let _ = fs::remove_file(partial);
        }
    }

    /// Install a candidate, let the caller prove it boots and speaks the supported API, and only
    /// then make it active. A refused candidate is discarded and the old marker stays.
    pub fn promote<F>(&self, source: &Path, verify: F) -> Result<Slot, String>
    where
        F: FnOnce(&Path) -> Result<(), String>,
    {
        let slot = self.candidate();
        let installed = self.install(slot, source)?;
        match verify(&installed) {
            Ok(()) => {
                self.activate(slot)?;
                Ok(slot)
            }
            Err(error) => {
                self.discard(slot);
                Err(error)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temporary(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "turno-slots-{label}-{}-{}",
            std::process::id(),
            rand::random::<u32>()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn image(path: &Path, bytes: &[u8]) {
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn a_legacy_installation_installs_into_a_first_and_switches_the_marker() {
        let base = temporary("legacy");
        image(&base.join(LEGACY_ROOTFS), b"old");
        let slots = Slots::new(&base);
        assert_eq!(slots.active_rootfs(), base.join(LEGACY_ROOTFS));
        assert_eq!(slots.candidate(), Slot::A);

        let source = base.join("candidate");
        image(&source, b"new");
        let slot = slots
            .promote(&source, |candidate| {
                assert_eq!(fs::read(candidate).unwrap(), b"new");
                Ok(())
            })
            .unwrap();
        assert_eq!(slot, Slot::A);
        assert_eq!(slots.active(), Slot::A);
        assert_eq!(slots.active_rootfs(), base.join(SLOT_A));
        assert_eq!(fs::read(base.join(SLOT_A)).unwrap(), b"new");
        fs::remove_dir_all(base).ok();
    }

    #[test]
    fn a_refused_candidate_is_discarded_and_the_old_slot_stays_active() {
        let base = temporary("refused");
        image(&base.join(SLOT_A), b"good");
        let slots = Slots::new(&base);
        slots.activate(Slot::A).unwrap();
        let source = base.join("candidate");
        image(&source, b"broken");

        let error = slots
            .promote(&source, |_| Err("health never answered".into()))
            .unwrap_err();
        assert_eq!(error, "health never answered");
        assert_eq!(slots.active(), Slot::A);
        assert_eq!(slots.active_rootfs(), base.join(SLOT_A));
        assert!(!base.join(SLOT_B).exists());
        fs::remove_dir_all(base).ok();
    }

    #[test]
    fn an_interrupted_copy_is_ignored_and_next_start_keeps_the_active_slot() {
        let base = temporary("interrupted");
        image(&base.join(SLOT_A), b"good");
        let slots = Slots::new(&base);
        slots.activate(Slot::A).unwrap();
        // What a process killed while copying leaves behind.
        image(&base.join("rootfs-b.img.part"), b"half");

        assert_eq!(slots.active_rootfs(), base.join(SLOT_A));
        slots.recover_interrupted();
        assert!(!base.join("rootfs-b.img.part").exists());
        assert_eq!(fs::read(base.join(SLOT_A)).unwrap(), b"good");
        fs::remove_dir_all(base).ok();
    }

    #[test]
    fn the_slots_alternate_and_the_marker_survives_a_new_reader() {
        let base = temporary("alternate");
        let slots = Slots::new(&base);
        image(&base.join(SLOT_A), b"a");
        slots.activate(Slot::A).unwrap();
        assert_eq!(Slots::new(&base).active(), Slot::A);
        assert_eq!(slots.candidate(), Slot::B);
        image(&base.join(SLOT_B), b"b");
        slots.activate(Slot::B).unwrap();
        assert_eq!(Slots::new(&base).active(), Slot::B);
        assert_eq!(slots.active_rootfs(), base.join(SLOT_B));
        fs::remove_dir_all(base).ok();
    }

    #[test]
    fn disk_install_error_requires_image_size_plus_512_mb_headroom() {
        let one_gb = 1024 * 1024 * 1024;
        let exact = one_gb + INSTALL_HEADROOM_BYTES;
        assert!(disk_install_error(one_gb, Some(exact)).is_none());
        let short = disk_install_error(one_gb, Some(exact - 1)).unwrap();
        assert!(short.contains("not enough free space"), "{short}");
        assert!(disk_install_error(one_gb, None).is_none());
    }
}
