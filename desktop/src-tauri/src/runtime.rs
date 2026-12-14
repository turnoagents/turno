//! Which runtime this launch uses.
//!
//! The VM path is compiled only with the `vm-runtime` cargo feature. With the feature off this
//! module never reads `TURNO_RUNTIME`: the variable is a switch of the feature, not a runtime
//! setting of the released app.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Selected {
    Containers,
    Vm,
}

/// The runtime selected for this launch.
pub fn selected() -> Selected {
    #[cfg(feature = "vm-runtime")]
    {
        let asked = std::env::var("TURNO_RUNTIME").ok();
        if asked.is_none() {
            return choose(None, machine_prepared());
        }
        return choose(asked.as_deref(), false);
    }
    #[allow(unreachable_code)]
    Selected::Containers
}

/// The rule, apart from the machine it reads (#654 M5, beta 20).
///
/// `TURNO_RUNTIME` wins when set: `vm` for the machine, anything else for the containers, which is
/// the way back to Docker for a proof or a person who needs it. Unset, the machine is used once its
/// files are prepared on this Mac (the Docker-to-machine move puts them in
/// `<cache>/local`); a Mac without them keeps the containers it already runs.
#[cfg(feature = "vm-runtime")]
pub fn choose(asked: Option<&str>, prepared: bool) -> Selected {
    match asked {
        Some("vm") => Selected::Vm,
        Some(_) => Selected::Containers,
        None if prepared => Selected::Vm,
        None => Selected::Containers,
    }
}

/// The machine's four files are in the prepared folder and none is empty.
#[cfg(feature = "vm-runtime")]
fn machine_prepared() -> bool {
    let Ok(cache) = crate::vm_assets::default_cache_root() else {
        return false;
    };
    crate::vm_assets::prepared_base_dir(None, &cache).is_some_and(|base| {
        crate::vm_runtime::VmPaths::new(&base)
            .missing_files()
            .is_empty()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// The environment is process-wide; these tests are the only ones that change this name.
    static ENV: Mutex<()> = Mutex::new(());

    fn with_turno_runtime(value: Option<&str>, run: impl FnOnce()) {
        let _guard = ENV.lock().unwrap();
        let previous = std::env::var_os("TURNO_RUNTIME");
        match value {
            Some(value) => std::env::set_var("TURNO_RUNTIME", value),
            None => std::env::remove_var("TURNO_RUNTIME"),
        }
        run();
        match previous {
            Some(value) => std::env::set_var("TURNO_RUNTIME", value),
            None => std::env::remove_var("TURNO_RUNTIME"),
        }
    }

    #[test]
    fn the_environment_switch_is_ignored_without_the_feature() {
        #[cfg(not(feature = "vm-runtime"))]
        with_turno_runtime(Some("vm"), || {
            assert_eq!(selected(), Selected::Containers);
        });
    }

    #[test]
    fn the_feature_selects_the_vm_only_when_asked() {
        #[cfg(feature = "vm-runtime")]
        {
            with_turno_runtime(Some("vm"), || assert_eq!(selected(), Selected::Vm));
            with_turno_runtime(Some("docker"), || {
                assert_eq!(selected(), Selected::Containers)
            });
        }
    }

    #[cfg(feature = "vm-runtime")]
    #[test]
    fn prepared_machine_files_select_the_machine_unless_the_variable_says_otherwise() {
        assert_eq!(choose(None, true), Selected::Vm);
        assert_eq!(choose(None, false), Selected::Containers);
        assert_eq!(choose(Some("vm"), false), Selected::Vm);
        assert_eq!(choose(Some("docker"), true), Selected::Containers);
        assert_eq!(choose(Some("containers"), true), Selected::Containers);
    }

    #[cfg(not(feature = "vm-runtime"))]
    #[test]
    fn containers_is_the_default() {
        with_turno_runtime(None, || assert_eq!(selected(), Selected::Containers));
    }
}
