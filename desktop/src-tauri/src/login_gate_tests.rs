// #449: the product gate. Included by main.rs's tests, like the other IPC harnesses.

mod login_gate {
    use super::*;
    use openbot_desktop_lib::connected::{account, choice};


    const SETUP: &str = if cfg!(any(windows, target_os = "android")) {
        "http://tauri.localhost/"
    } else {
        "tauri://localhost/"
    };

    struct Gate {
        app: tauri::App<tauri::test::MockRuntime>,
        window: tauri::WebviewWindow<tauri::test::MockRuntime>,
        config: PathBuf,
    }

    impl Gate {
        /// The app as it is built, with the page's plugin stood in for under its own name, and a
        /// configuration folder of the test's own — with an account, or without one.
        fn new(linked: bool) -> Self {
            let stand_in =
                tauri::plugin::Builder::<tauri::test::MockRuntime>::new(desktop_page::PLUGIN)
                    .invoke_handler(|invoke| {
                        invoke.resolver.resolve(());
                        true
                    })
                    .build();
            let app = tauri::test::mock_builder()
                .plugin(stand_in)
                .manage(Shell::default())
                .build(tauri::generate_context!(test = true))
                .unwrap();
            let window = app.get_webview_window("main").unwrap_or_else(|| {
                tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
                    .build()
                    .unwrap()
            });
            *app.state::<Shell>().setup_url.lock().unwrap() = Some(SETUP.into());
            let config = crate::test_support::temp_root(if linked {
                "login-gate-linked"
            } else {
                "login-gate-empty"
            });
            if linked {
                account::write(
                    &config,
                    Some(&account::Account {
                        address: account::OFFICIAL_ACCOUNT.into(),
                        identity: account::Identity {
                            id: "person-1".into(),
                            email: "ana@ensaio.local".into(),
                            name: Some("Ana do Ensaio".into()),
                        },
                    }),
                )
                .unwrap();
            }
            desktop_connected::use_for_test(
                app.handle(),
                config.clone(),
                openbot_desktop_lib::connected::credentials::Store::of(
                    keyring_core::mock::Store::new().unwrap(),
                ),
            );
            choice::write(
                &config,
                &choice::Choice {
                    mode: choice::Mode::Local,
                    address: None,
                    organization_id: None,
                    servers: Vec::new(),
                },
            )
            .unwrap();
            Self { app, window, config }
        }

        /// The same, with the page's commands registered for real: what Cancelar must go through.
        fn commands() -> Self {
            // The page's plugin is Wry's, and this runtime is the mock. What is tested instead is
            // the body it runs, through the one registration of the command: a copy with a name of
            // its own, so the command itself has a single registration in this build.
            let stand_in =
                tauri::plugin::Builder::<tauri::test::MockRuntime>::new(desktop_page::PLUGIN)
                    .invoke_handler(|invoke| {
                        invoke.resolver.resolve(());
                        true
                    })
                    .build();
            let shell = Shell::default();
            let app = tauri::test::mock_builder()
                .plugin(stand_in)
                .manage(shell)
                .invoke_handler(tauri::generate_handler![the_page_command])
                .build(tauri::generate_context!(test = true))
                .unwrap();
            let window = app.get_webview_window("main").unwrap_or_else(|| {
                tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
                    .build()
                    .unwrap()
            });
            *app.state::<Shell>().setup_url.lock().unwrap() = Some(SETUP.into());
            let config = crate::test_support::temp_root("login-gate-commands");
            desktop_connected::use_for_test(
                app.handle(),
                config.clone(),
                openbot_desktop_lib::connected::credentials::Store::of(
                    keyring_core::mock::Store::new().unwrap(),
                ),
            );
            choice::write(
                &config,
                &choice::Choice {
                    mode: choice::Mode::Local,
                    address: None,
                    organization_id: None,
                    servers: Vec::new(),
                },
            )
            .unwrap();
            Self { app, window, config }
        }

        /// A command asked the way the page asks it: through the window's own IPC.
        fn ask(&self, command: &str) -> Result<serde_json::Value, serde_json::Value> {
            tauri::test::get_ipc_response(
                &self.window,
                tauri::webview::InvokeRequest {
                    cmd: command.into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: SETUP.parse().unwrap(),
                    body: tauri::ipc::InvokeBody::Json(serde_json::json!({})),
                    headers: Default::default(),
                    invoke_key: tauri::test::INVOKE_KEY.into(),
                },
            )
            .map(|body| body.deserialize().unwrap())
        }

        /// Whether the sign-in the plugin had planted is cancelled.
        fn cancelled(&self) -> bool {
            desktop_connected::account_attempt_cancelled_for_test(self.handle())
        }

        fn handle(&self) -> &tauri::AppHandle<tauri::test::MockRuntime> {
            self.app.handle()
        }

        /// Where the window is now, as the setup page spells it.
        fn at_setup(&self) -> bool {
            self.window
                .url()
                .map(|url| url.as_str().starts_with(SETUP))
                .unwrap_or(false)
        }
    }

    impl Drop for Gate {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.config);
        }
    }

    /// The gate itself: disk only, no network, and a linked account is what opens it.
    #[test]
    fn the_gate_reads_the_account_on_disk_and_nothing_else() {
        let empty = Gate::new(false);
        assert!(desktop_connected::account_required(empty.handle()));
        let linked = Gate::new(true);
        assert!(!desktop_connected::account_required(linked.handle()));
    }

    /// The refusal the screen knows by name, not by its sentence.
    #[test]
    fn the_refusal_is_its_own_kind_for_the_screen() {
        let problem = desktop_connected::account_required_problem();
        assert_eq!(problem.kind, Some("account-required"));
        // The source sentence is English (#449, review 8): the window's catalogue translates it.
        assert!(
            problem.said.contains("Sign in to your Turno account"),
            "{}",
            problem.said
        );
    }

    /// #449, the three navigations to the app: each asks for the account first, and each leaves the
    /// window on the screen of preparation, where the sign-in lives.
    ///
    /// They are three, and a gate on one of them is a gate the person walks around: the tray and the
    /// app's own address (`show_openbot_on`), the Status menu (`show_status_in_app`) and a window
    /// restored (`restore_window_on`).
    #[test]
    fn the_three_navigations_to_the_app_all_stop_at_the_sign_in() {
        let gate = Gate::new(false);
        let ports = openbot_env::Ports::default();

        // 1. The tray, and the app's own address: refused, and the window is let on preparation.
        let refused = show_openbot_on(gate.handle().clone(), &ports);
        assert!(refused.is_err(), "show_openbot_on opened the app");
        assert_eq!(
            refused.unwrap_err().kind,
            Some("account-required"),
            "not the kind the screen knows"
        );

        // 2. Status, from the tray menu: false, and the window let on preparation.
        let _ = gate.window.navigate(SETUP.parse().unwrap());
        assert!(
            !show_status_in_app(gate.handle()),
            "show_status_in_app opened the app"
        );
        assert!(gate.at_setup());

        // 3. A window restored: the destination is preparation, never the app.
        let _ = gate.window.navigate(SETUP.parse().unwrap());
        restore_window_on(gate.handle(), &ports);
        assert!(gate.at_setup(), "a window was restored into the app");

        // With an account, the gate no longer stands in the way: the answer changes, which is what
        // the check above watches.
        let linked = Gate::new(true);
        assert!(!desktop_connected::account_required(linked.handle()));
        assert_ne!(
            show_openbot_on(linked.handle().clone(), &ports)
                .err()
                .and_then(|problem| problem.kind),
            Some("account-required"),
            "the gate refused a Mac with an account"
        );
    }

    /// #449, review 5, for real: Cancelar cancels the sign-in that is waiting.
    ///
    /// The old command built the async future inside `spawn_blocking` and never polled it, so
    /// Cancelar answered at once and cancelled nothing — the compiler said so ("futures do
    /// nothing"), and the previous test hid it by calling the function directly and looking for text
    /// in the source. This one plants the attempt a real `link_account` leaves while the browser is
    /// open, runs the page's body through `the_page_command` — the wrapper below, not the plugin's
    /// own registration, which is Wry's and cannot be mounted on this runtime — and asks the attempt
    /// whether it was cancelled.
    #[test]
    fn cancelling_through_the_page_command_cancels_the_pending_sign_in() {
        let gate = Gate::commands();
        let waiting = std::sync::Arc::new(
            openbot_desktop_lib::connected::sign_in::Attempt::default(),
        );
        desktop_connected::plant_account_attempt_for_test(gate.handle(), waiting.clone());
        assert!(!gate.cancelled(), "the attempt started cancelled");

        let answered = gate.ask("the_page_command");
        assert!(answered.is_ok(), "refused: {answered:?}");
        assert!(
            gate.cancelled(),
            "Cancelar answered and left the sign-in waiting: the future was built and never polled"
        );
        assert!(
            wait_for_code_is_cancelled(&waiting),
            "the pending sign-in did not end as cancelled"
        );
    }

    /// The same command, with nothing waiting: Cancelar still answers, and says so once.
    #[test]
    fn cancelling_without_a_pending_sign_in_is_not_a_failure() {
        let gate = Gate::commands();
        let answered = gate.ask("the_page_command");
        assert!(answered.is_ok(), "refused: {answered:?}");
    }

    /// The page's own permission key. The page's `cancel_link_account` is `desktop_page`'s, private
    /// to its plugin and registered once there; this asks the same state through the public command,
    /// which is the body the page calls.
    #[tauri::command]
    async fn the_page_command<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
        // The page's own body, which is the wrapper under test.
        let _ = crate::desktop_page::cancel_account_now(app).await;
    }

    /// An attempt's own answer: cancelled, or not. The whole of what Cancelar promises.
    fn wait_for_code_is_cancelled(
        attempt: &openbot_desktop_lib::connected::sign_in::Attempt,
    ) -> bool {
        attempt.is_cancelled()
    }

    /// The window of preparation asks for the account and links it: the two commands the screen is
    /// built on answer their own shape, and no account is not an error.
    #[test]
    fn the_preparation_window_may_ask_for_the_account() {
        let gate = Gate::new(false);
        let state = desktop_connected::account_now(gate.handle());
        assert_eq!(state.linked, false);
        assert!(state.identity.is_none());
        // And with one: the same command, the identity the menu draws.
        let linked = Gate::new(true);
        let state = desktop_connected::account_now(linked.handle());
        assert_eq!(state.linked, true);
        assert_eq!(
            state.identity.as_ref().map(account::Identity::label),
            Some("Ana do Ensaio".to_owned())
        );
    }

    /// Sair, clicked inside the app (#449): the account is revoked, the window goes back to
    /// preparation, and NOTHING is stopped — the gate asks for a sign-in, not for the service.
    #[test]
    fn signing_out_returns_the_window_to_preparation_and_keeps_the_turno() {
        let gate = Gate::new(true);
        let root = crate::test_support::temp_root("login-gate-turno");
        *gate.app.state::<Shell>().root.lock().unwrap() = Some(root.clone());
        // Before: the app's own page or the setup one, and the gate is what moves it after Sair.

        desktop_connected::sign_out_account_and_leave(gate.handle()).unwrap();
        assert!(gate.at_setup(), "the window did not return to preparation");
        // The installation the app was showing is exactly as it was.
        assert_eq!(
            gate.app.state::<Shell>().root.lock().unwrap().as_deref(),
            Some(root.as_path())
        );
        // And the gate is closed again: the account is gone from disk.
        assert!(desktop_connected::account_required(gate.handle()));
        let _ = std::fs::remove_dir_all(root);
    }
}
