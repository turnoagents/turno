//! What OpenBot's own Settings page ("This computer") may ask this desktop app.
//!
//! The same facts and actions as the Status window, reached from the app instead: what is running,
//! how much memory each part takes, Restart and Stop for OpenBot, and Start, Stop and status for
//! the local Intelligence stack. Also the update banner's offer, close and install, and Check for
//! updates. An inline plugin, so each command carries a permission of its own,
//! granted at runtime to the exact origin of the OpenBot this app started and to nothing else.
//!
//! And narration's speech recognition, on this computer (`speech`): the window's web view has none
//! that stays on the device, so the page's narration listens through these instead.
//!
//! And Open log folder (`open_logs`): the folder of this app's log file, in the system's file
//! manager. The page never names a path; the shell opens its own log folder and nothing else.
//!
//! And Settings' AI model row (`ai_connection`, `change_ai_connection`): which provider and sign-in
//! OpenBot starts with, never a key, and Change, which stops OpenBot and opens the setup window at
//! its AI screen.
//!
//! And Settings' Share usage data row (`usage_data`, `set_usage_data`): the opt-out the
//! environment variables give, as a switch kept for the next launch.
//!
//! And Quit (`quit`), for Ctrl+Q in the window on Windows (`QUIT_SHORTCUT_PAGE`), and Zoom
//! (`zoom`), for the zoom keys no menu carries (`zoom::SHORTCUT_PAGE`). The setup and Status pages
//! are granted both too (`capabilities/default.json`).
//!
//! And the Turno account this Mac is signed in to (`account`, `link_account`,
//! `sign_out_account`): its identity, read here, and the way in and out of it (#391). Not a
//! connection: linking does not move the window, stop what runs, or change where Turno shows.
//!
//! And where Turno runs (`connection`, `sign_out`, `change_connection`, `set_organization`): on
//! this computer, or at an address the app is connected to (`desktop_connected`). While it is
//! connected, `status` answers the app's own facts only, and what is about a Turno on this
//! computer (`restart`, `stop`, `intelligence`, `ai_connection`, `change_ai_connection`) is refused.

use crate::desktop_connected::problem_from_layer;
use openbot_desktop_lib::{app_update, local_eval, local_eval_state, speech, stack};
use tauri::Manager;

pub const PLUGIN: &str = "openbot-desktop";

/// Injected into the window's pages on Windows: Ctrl+Q asks `quit`. See the script.
pub const QUIT_SHORTCUT_PAGE: &str = include_str!("quit-shortcut.js");

/// The permissions a page needs for every command here.
pub const PERMISSIONS: [&str; 39] = [
    "openbot-desktop:allow-connection",
    "openbot-desktop:allow-connection-state",
    "openbot-desktop:allow-sign-out",
    "openbot-desktop:allow-change-connection",
    "openbot-desktop:allow-set-organization",
    "openbot-desktop:allow-account",
    "openbot-desktop:allow-link-account",
    "openbot-desktop:allow-cancel-link-account",
    "openbot-desktop:allow-sign-out-account",
    "openbot-desktop:allow-servers",
    "openbot-desktop:allow-choose-server",
    "openbot-desktop:allow-add-server",
    "openbot-desktop:allow-start-member-host-access",
    "openbot-desktop:allow-appearance",
    "openbot-desktop:allow-status",
    "openbot-desktop:allow-restart",
    "openbot-desktop:allow-stop",
    "openbot-desktop:allow-intelligence",
    "openbot-desktop:allow-update-offer",
    "openbot-desktop:allow-check-update",
    "openbot-desktop:allow-dismiss-update",
    "openbot-desktop:allow-install-update",
    "openbot-desktop:allow-speech-available",
    "openbot-desktop:allow-speech-start",
    "openbot-desktop:allow-speech-stop",
    "openbot-desktop:allow-speech-abort",
    "openbot-desktop:allow-open-logs",
    "openbot-desktop:allow-notify",
    "openbot-desktop:allow-ai-connection",
    "openbot-desktop:allow-change-ai-connection",
    "openbot-desktop:allow-usage-data",
    "openbot-desktop:allow-set-usage-data",
    "openbot-desktop:allow-quit",
    "openbot-desktop:allow-zoom",
    "openbot-desktop:allow-phone-connection",
    "openbot-desktop:allow-connector-start",
    "openbot-desktop:allow-connector-pause",
    "openbot-desktop:allow-connector-unpublish",
    "openbot-desktop:allow-show-download",
];

/**
The page's own light or dark, for the window: macOS draws a window's outline from the window's
appearance, and a dark one is a black line around a light page.

Its own command rather than the window plugin's `set_theme`: granted to this origin, that call was
refused (the window stayed dark), and this one is ours to see.

Async, like every command here: on Windows a sync one deadlocked the window (see the test below).
*/
#[tauri::command]
async fn appearance(window: tauri::Window, dark: bool) -> Result<(), String> {
    window
        .set_theme(Some(if dark {
            tauri::Theme::Dark
        } else {
            tauri::Theme::Light
        }))
        .map_err(|error| error.to_string())?;
    crate::page_appearance(&window, dark);
    Ok(())
}

/// `memory` false answers in milliseconds without container memory; see `read_desktop_status`.
#[tauri::command]
async fn status(
    app: tauri::AppHandle,
    memory: Option<bool>,
) -> Result<crate::DesktopStatus, String> {
    crate::desktop_status(app, memory).await
}

/// Whether the connection watcher is between status polls (#577): the page draws "Reconnecting…"
/// instead of going to setup on one late answer.
#[tauri::command]
async fn connection_state<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> bool {
    crate::desktop_connection_state(app)
}

#[tauri::command]
pub async fn restart<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    crate::desktop_connected::nothing_here(&app)?;
    crate::restart_openbot_from(app, crate::AskedFrom::Settings).await
}

/// Stops everything, as the menu's Stop did. The page asking goes with it; the window shows setup.
/// Refused while the app is connected to a Turno that runs elsewhere: there is none here.
#[tauri::command]
pub async fn stop<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), String> {
    crate::desktop_connected::nothing_here(&app)?;
    crate::stop_from_menu(app, crate::AskedFrom::Settings);
    Ok(())
}

/// Where Turno runs: on this computer, or at an address this app is connected to, with the
/// organisation picked there. Never a token.
#[tauri::command]
async fn connection(app: tauri::AppHandle) -> crate::desktop_connected::Connection {
    crate::desktop_connected::connection_now(&app, false)
}

/// Settings' Sign out, while connected: signed out of that Turno, and the setup window. The
/// page asking goes with it.
#[tauri::command]
async fn sign_out(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_connected::sign_out_now(&app);
        crate::show_setup(app)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Settings' Change on where Turno runs: the setup window at that choice, after it stops showing
/// the Turno the app is connected to (its sign-in kept, #391), or after stopping the one on this
/// computer.
#[tauri::command]
async fn change_connection(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_connected::change_connection_now(&app)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// The organisation the person picked in the switcher, which every request names from now on.
/// None for no choice. Something that is not an organisation's id is refused.
#[tauri::command]
async fn set_organization(
    app: tauri::AppHandle,
    organization_id: Option<String>,
) -> Result<(), String> {
    crate::desktop_connected::set_organization_now(&app, organization_id)
}

/// The Turno account this Mac is signed in to (#391), read here on this computer.
#[tauri::command]
async fn account(app: tauri::AppHandle) -> crate::desktop_connected::AccountState {
    crate::desktop_connected::account_now(&app)
}

/// Sign in to the official Turno account, in the browser, and keep it on this Mac. Takes no
/// address: the page cannot choose where the person's account token goes. It does not move the
/// window, stop what runs, or change where Turno shows.
#[tauri::command]
async fn link_account(app: tauri::AppHandle) -> Result<(), crate::desktop_connected::PageProblem> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_connected::link_account_now(&app).map(|_| ())
    })
    .await
    .map_err(problem_from_layer)?
    .map_err(|problem| problem.into())
}

/// Cancelar, while the account's sign-in waits for the browser (#449): answers at once, and the
/// screen goes back to Entrar without waiting for the browser to come back.
#[tauri::command]
async fn cancel_link_account(app: tauri::AppHandle) -> Result<(), crate::desktop_connected::PageProblem> {
    cancel_account_now(app).await
}

/// The body of Cancelar, callable by the test that proves it polls its future. It is async and only
/// flips a flag: inside `spawn_blocking` the future was built and never polled, so Cancelar answered
/// at once and cancelled nothing (#449).
pub(crate) async fn cancel_account_now<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<(), crate::desktop_connected::PageProblem> {
    crate::desktop_connected::cancel_link_account(app).await;
    Ok(())
}

/// Sair from the account: revoke it at the official address and forget it here, and the window
/// returns to preparation — where the sign-in lives — without stopping anything (#449).
#[tauri::command]
async fn sign_out_account(
    app: tauri::AppHandle,
) -> Result<(), crate::desktop_connected::PageProblem> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_connected::sign_out_account_and_leave(&app)
    })
    .await
    .map_err(problem_from_layer)?
    .map_err(|problem| problem.into())
}

/// The Servers menu: this computer, and every Turno added, with the current one marked and each
/// one saying whether a sign-in is kept here.
#[tauri::command]
async fn servers(app: tauri::AppHandle) -> Vec<crate::desktop_connected::ServerRow> {
    tauri::async_runtime::spawn_blocking(move || crate::desktop_connected::servers_now(&app))
        .await
        .unwrap_or_default()
}

/// Choosing one of them, from the menu: `None` is this computer. Switching to a server with a
/// sign-in kept needs no browser; one without opens the sign-in for it. The page goes with the
/// choice, as the window shows the other Turno.
#[tauri::command]
async fn choose_server(app: tauri::AppHandle, address: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_connected::choose_server_now(&app, address).map_err(|problem| problem.said)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Add server: the address is checked, the browser signs in, and the window shows that Turno.
/// The same sign-in the setup window's door starts, for a server added while OpenBot is open.
/**
Start the folder worker for a company member (#551).
 *
 * The webview has the member session and knows the active server; it mints the short-lived worker
 * token and passes it here. The command refuses a missing token instead of falling back to the
 * installation token, and keeps the token in the desktop's credential vault.
 */
#[tauri::command]
async fn start_member_host_access(
    app: tauri::AppHandle,
    base_url: String,
    token: String,
    desktop_id: String,
    member_name: Option<String>,
    company_name: Option<String>,
    locale: Option<String>,
) -> Result<(), String> {
    crate::start_member_host_access(
        &app,
        base_url,
        token,
        desktop_id,
        member_name,
        company_name,
        locale,
    )
    .map_err(|problem| problem.said)
}

#[tauri::command]
async fn add_server(app: tauri::AppHandle, address: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::desktop_connected::add_server_now(&app, &address).map_err(|problem| problem.said)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// `local status`, `start` or `stop` for the stack recorded for this installation.
#[tauri::command]
async fn intelligence(
    app: tauri::AppHandle,
    action: local_eval::Action,
) -> Result<local_eval::Report, local_eval::Failure> {
    // Connected to a Turno that runs elsewhere: there is no backend on this computer to ask.
    if crate::desktop_connected::is_connected(&app) {
        return Err(local_eval::Failure::Unavailable);
    }
    let root = crate::cleanup_root(&app.state::<crate::Shell>(), &stack::default_root());
    let stack = local_eval_state::read(&root, None)
        .ok_or(local_eval::Failure::Unavailable)?
        .stack_id();
    // Named so it cannot be mistaken for the setup window's own calls in the CLI's log.
    let attempt = format!(
        "page-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|since| since.as_nanos())
            .unwrap_or_default()
    );
    crate::run_local_eval(app, attempt, action, stack.as_str().to_owned()).await
}

/// The update banner: a newer OpenBot Desktop, as the shell last read its update feed, unless
/// this person closed it. Answered from memory; the page never reaches the feed itself.
#[tauri::command]
async fn update_offer(app: tauri::AppHandle) -> app_update::Status {
    crate::app_update_status(&app)
}

/// Settings → This computer's Check for updates: the update feed read now, and what it found.
#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<app_update::Asked, String> {
    crate::check_app_update_for_page(app)
        .await
        .map_err(|problem| problem.said)
}

/// The banner's close button: hidden until a newer version than `version` comes out.
#[tauri::command]
async fn dismiss_update(app: tauri::AppHandle, version: String) -> Result<(), String> {
    crate::dismiss_app_update_for(&app, &version).map_err(|problem| problem.said)
}

/// The banner's Update and restart (or Update now with `force: true`). Returns only when it failed:
/// on success the app restarts.
#[tauri::command]
async fn install_update(app: tauri::AppHandle, force: Option<bool>) -> Result<(), String> {
    crate::install_app_update_now(app, force.unwrap_or(false))
        .await
        .map_err(|problem| problem.said)
}

/// Whether `language` can be recognised on this computer, as `SpeechRecognition.available()`
/// answers. The first time, the system asks the person for the microphone and speech recognition,
/// and this says `downloading` until they have answered.
#[tauri::command]
async fn speech_available(language: String) -> speech::Availability {
    tauri::async_runtime::spawn_blocking(move || speech::available(&language))
        .await
        .unwrap_or(speech::Availability::Unavailable)
}

/// Start listening in `language`; what is heard arrives through `on_event`. Returns the session's
/// number, for `speech_stop` and `speech_abort`. A session already listening ends.
#[tauri::command]
async fn speech_start(
    language: String,
    refused: Option<Vec<String>>,
    on_event: tauri::ipc::Channel<speech::Event>,
) -> u64 {
    speech::start(&language, &refused.unwrap_or_default(), move |event| {
        on_event.send(event).is_ok()
    })
}

/// Hand over the phrase in progress, then end.
#[tauri::command]
async fn speech_stop(session: u64) {
    speech::control(session, speech::Control::Stop);
}

/// End now.
#[tauri::command]
async fn speech_abort(session: u64) {
    speech::control(session, speech::Control::Abort);
}

/// Settings → This computer's Open log folder: the shell's own log folder, which the page cannot
/// choose.
#[tauri::command]
async fn open_logs(app: tauri::AppHandle) -> Result<(), String> {
    crate::open_log_folder_now(&app)
}

/// A Bot's notification: shown by the system, and opening OpenBot at `path` when it is clicked,
/// from the notification centre too. See `notice.rs`.
#[tauri::command]
async fn notify(
    app: tauri::AppHandle,
    title: String,
    body: Option<String>,
    path: Option<String>,
    tag: Option<String>,
) -> Result<(), String> {
    crate::show_notice(
        &app,
        &title,
        body.as_deref().unwrap_or(""),
        path.as_deref(),
        tag.as_deref(),
    )
}

/// Settings' AI model row: the provider and sign-in OpenBot starts with, the model when one was
/// named, and a custom address's host. Never a key or a token.
#[tauri::command]
async fn ai_connection(
    app: tauri::AppHandle,
) -> Result<openbot_desktop_lib::ai_connection::AiConnection, String> {
    crate::desktop_connected::nothing_here(&app)?;
    Ok(crate::ai_connection_now(&app))
}

/// The AI model row's Change: Stop, then the setup window at its AI screen, the one its Change AI
/// connection opens. The page asking goes with Turno, as with Stop.
#[tauri::command]
async fn change_ai_connection(app: tauri::AppHandle) -> Result<(), String> {
    crate::desktop_connected::nothing_here(&app)?;
    crate::change_ai_connection_from_settings(app);
    Ok(())
}

/// Settings' Share usage data: whether this installation shares, and whether the app's own
/// environment turned it off.
#[tauri::command]
async fn usage_data() -> crate::desktop_telemetry::UsageData {
    crate::desktop_telemetry::usage_data_now()
}

/// Settings' Share usage data, switched. Off is the same opt-out as `COPILOTKIT_TELEMETRY_DISABLED`,
/// kept for the next launch. The desktop's own events and the CLI follow at once; the server, the
/// next time OpenBot starts. Refused when the environment turned sharing off.
#[tauri::command]
async fn set_usage_data(
    app: tauri::AppHandle,
    share: bool,
) -> Result<crate::desktop_telemetry::UsageData, String> {
    crate::desktop_telemetry::set_usage_data(&app, share)
}

/// The address a phone can reach this Turno at, from the person's own Tailscale, and a short guide
/// when there is none yet (`MOBILE-APP` #122). Reads only: it never starts or reconfigures Tailscale,
/// and never funnels, which would put Turno on the public internet.
#[tauri::command]
async fn connector_start(app: tauri::AppHandle) -> crate::connector::Status {
    crate::connector::start(&app)
}

#[tauri::command]
async fn connector_pause(app: tauri::AppHandle) -> crate::connector::Status {
    crate::connector::pause(&app)
}

#[tauri::command]
async fn connector_unpublish(app: tauri::AppHandle) -> Result<(), String> {
    crate::connector::unpublish(&app)
}

#[tauri::command]
async fn phone_connection() -> openbot_desktop_lib::phone::PhoneConnection {
    // A panicking read must not take the page down with it: "not installed" is the honest answer.
    tauri::async_runtime::spawn_blocking(
        openbot_desktop_lib::phone::phone_connection_for_this_machine,
    )
    .await
    .unwrap_or(openbot_desktop_lib::phone::PhoneConnection {
        installed: false,
        address: None,
        port: 3010,
        served: false,
        listen_port: openbot_desktop_lib::phone::FIRST_FREE_PORT,
        state: openbot_desktop_lib::phone::State::NotInstalled,
    })
}

/// Quit, by the same path as the tray's Quit: Ctrl+Q in the window on Windows, where no menu
/// carries the shortcut.
#[tauri::command]
async fn quit(app: tauri::AppHandle) {
    crate::chose(&app, "quit");
}

/// Zoom In, Zoom Out or Actual Size, by the same path as the View menu's: the zoom keys no menu
/// carries, every one on Windows and Command and + on macOS (`zoom-shortcut.js`).
#[tauri::command]
async fn zoom(app: tauri::AppHandle, step: crate::zoom::Step) {
    crate::zoom_windows(&app, step);
}

/// A downloaded file's Show in Finder (or File Explorer): the file this window saved as `id`, which
/// the page heard in `openbot:download`, selected in its folder. The page never names a path, and
/// nothing but a file this window downloaded can be shown (`downloads`). Refused with a sentence for
/// the page when it isn't there any more or the folder didn't open.
///
/// Ported from CopilotKit/OpenBot, #2825 (MIT).
#[tauri::command]
pub async fn show_download<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    id: u64,
) -> Result<(), String> {
    crate::show_download_now(app, id).await
}

pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new(PLUGIN)
        .invoke_handler(tauri::generate_handler![
            appearance,
            status,
            connection_state,
            restart,
            stop,
            intelligence,
            update_offer,
            check_update,
            dismiss_update,
            install_update,
            speech_available,
            speech_start,
            speech_stop,
            speech_abort,
            open_logs,
            notify,
            ai_connection,
            change_ai_connection,
            usage_data,
            set_usage_data,
            quit,
            zoom,
            connector_start,
            connector_pause,
            connector_unpublish,
            phone_connection,
            connection,
            sign_out,
            change_connection,
            account,
            link_account,
            cancel_link_account,
            sign_out_account,
            set_organization,
            servers,
            choose_server,
            add_server,
            start_member_host_access,
            show_download
        ])
        .build()
}

#[cfg(test)]
mod tests {
    /// Every command here is async. Tauri runs a plugin's command holding its plugin store, and a
    /// sync one runs on the main thread: a window change made there (the theme, a size, focus) is
    /// delivered on Windows as a window event before the call returns, and dispatching that event
    /// takes the plugin store again. `appearance` was sync, and the window stopped responding the
    /// first time OpenBot's page reported its theme. An async command runs on a worker, so the
    /// window change is queued for the main thread instead.
    #[test]
    fn every_command_runs_off_the_main_thread() {
        let source = include_str!("desktop_page.rs");
        let mut lines = source.lines();
        let mut commands = 0;
        while let Some(line) = lines.next() {
            if line.trim() != "#[tauri::command]" {
                continue;
            }
            let signature = lines.next().unwrap_or_default().trim();
            commands += 1;
            assert!(
                signature.starts_with("async fn ") || signature.starts_with("pub async fn "),
                "a plugin command must be async: {signature}"
            );
        }
        assert_eq!(
            commands,
            super::PERMISSIONS.len(),
            "one command per permission"
        );
    }
}
