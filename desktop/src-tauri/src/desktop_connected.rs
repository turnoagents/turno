// Adapted from CopilotKit/OpenBot v1.1.0 (MIT), desktop/src-tauri/src/desktop_connected.rs.
// Copyright (c) 2026 CopilotKit. See LICENSE-MIT-COPILOTKIT and THIRD_PARTY_NOTICES.md.

/*!
The app connected to an OpenBot that runs somewhere else: what the setup window and OpenBot's own
page may ask, and what the window, the menus and Quit do differently while it is.

The work is in `openbot_desktop_lib::connected`. This is the wiring: the choice read from
`connection.json`, the sign-in started and cancelled, the relay started and stopped with the window
pointed at it, and the sentence kept for the setup window when a sign-in ends.

While the choice is to be connected, nothing of an installation on this computer is started, read
or written: `is_connected` is what every such path asks first.
*/

use crate::{Problem, Shell};
use openbot_desktop_lib::connected::{
    account, address, choice, credentials, host_of, relay, sign_in, Kind,
};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

/// What a page that asks for something of this computer's own OpenBot is told while connected.
pub const NOTHING_HERE: &str = "This app is connected to a Turno that runs somewhere else, so \
                                there's nothing to do here on this computer.";

/// Told to the setup window while OpenBot shows in connected mode: `{ kind, message }`.
pub const ENDED_EVENT: &str = "connection-ended";

/// The connection this session holds, and what the setup window is to be told next.
#[derive(Default)]
pub struct State {
    /// The relay the window shows OpenBot through, and its sign-in. None while not showing.
    live: Mutex<Option<Live>>,
    /// A sign-in waiting for the browser, for Cancel.
    attempt: Mutex<Option<Arc<sign_in::Attempt>>>,
    /// The account's sign-in waiting for the browser, for Cancel (#391). Kept apart from the
    /// server's: the two are different sign-ins and neither cancels the other by accident.
    account_attempt: Mutex<Option<Arc<sign_in::Attempt>>>,
    /// Kept for the setup page that has not loaded yet, and given once (`take_connection_notice`).
    notice: Mutex<Option<Notice>>,
    /// When the window was last sent back through the relay's entry by itself, in the last minute
    /// (`enter_relay_again`).
    entered_again: Mutex<Vec<std::time::Instant>>,
    /// In place of the app's configuration folder, in a test.
    config_dir: Mutex<Option<PathBuf>>,
    /// In place of the system's credential store, in a test.
    store: Mutex<Option<credentials::Store>>,
    /// The origin of a relay taken to be showing, in a test of the window's own rules: a real one
    /// needs an OpenBot to sign in to, which the library's tests have and these do not.
    #[cfg(test)]
    relay_for_test: Mutex<Option<String>>,
}

struct Live {
    relay: relay::Relay,
    session: Arc<sign_in::Session>,
}

/// What the setup window shows when it loads after a connection ended, or after Settings asked to
/// change it (`choose`, with no sentence).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Notice {
    pub kind: &'static str,
    pub message: Option<String>,
}

/// The choice, as the setup window and OpenBot's page are told it.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub mode: choice::Mode,
    pub address: Option<String>,
    pub organization_id: Option<String>,
    /// Whether a sign-in for that address is in the credential store. Only the setup window asks.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signed_in: Option<bool>,
}

fn state<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::State<'_, Shell> {
    app.state::<Shell>()
}

fn config_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<PathBuf> {
    let given = state(app).connected.config_dir.lock().unwrap().clone();
    // A test never reads the choice of whoever runs it: only the folder it was given.
    if cfg!(test) {
        return given;
    }
    given.or_else(|| app.path().app_config_dir().ok())
}

fn store<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> credentials::Store {
    // A test names its own store and never touches this computer's credentials.
    if let Some(given) = state(app).connected.store.lock().unwrap().clone() {
        return given;
    }
    // The app's data folder: the Keychain in a signed release, a debug file in a development
    // build (`credentials::Store::system`). A folder that cannot be read leaves the file store in
    // the temporary folder rather than falling back to the person's Keychain.
    let data = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir());
    credentials::Store::system(&data)
}

/// The person's choice on record: on this computer unless `connection.json` says otherwise.
pub fn chosen<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> choice::Choice {
    config_dir(app)
        .map(|dir| choice::read(&dir))
        .unwrap_or_default()
}

fn keep<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    chosen: &choice::Choice,
) -> Result<(), Problem> {
    let written = config_dir(app)
        .ok_or_else(|| "the app has no configuration folder".to_owned())
        .and_then(|dir| choice::write(&dir, chosen).map_err(|error| error.to_string()));
    written.map_err(|detail| {
        Problem::with(
            "Turno couldn't save your choice on this computer. Try again.",
            detail,
        )
    })
}

/// Whether the app is connected to an OpenBot that runs elsewhere: it shows one now, or the choice
/// on record is to. Then nothing of this computer's own installation is touched.
pub fn is_connected<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    state(app).connected.live.lock().unwrap().is_some()
        || chosen(app).mode == choice::Mode::Connected
}

/// The relay's origin, `http://127.0.0.1:<port>`, while the window shows OpenBot through it.
pub fn relay_origin<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    #[cfg(test)]
    if let Some(origin) = state(app).connected.relay_for_test.lock().unwrap().clone() {
        return Some(origin);
    }
    state(app)
        .connected
        .live
        .lock()
        .unwrap()
        .as_ref()
        .map(|live| live.relay.origin())
}

/// The address of the OpenBot the window shows through the relay, while it does.
pub fn connected_address<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    state(app)
        .connected
        .live
        .lock()
        .unwrap()
        .as_ref()
        .map(|live| live.session.address().to_owned())
}

/// How many conversations are currently answering for the signed-in person on the connected
/// OpenBot (#762), or `None` when not connected or the server cannot be asked.
pub fn active_conversations<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<usize> {
    let session = state(app)
        .connected
        .live
        .lock()
        .unwrap()
        .as_ref()
        .map(|live| live.session.clone())?;
    let organization = chosen(app).organization_id;
    let token = session.access().ok()?;
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .ok()?;
    let mut request = client
        .get(format!(
            "{}{}",
            session.address().trim_end_matches('/'),
            openbot_desktop_lib::app_update::ACTIVE_RUNS_PATH
        ))
        .bearer_auth(token)
        .header(reqwest::header::ACCEPT, "application/json");
    if let Some(org) = organization.as_deref() {
        request = request.header("X-OpenBot-Organization", org);
    }
    let response = request.send().ok()?;
    if !response.status().is_success() {
        return None;
    }
    let bytes = response.bytes().ok()?;
    openbot_desktop_lib::app_update::parse_active_runs(&bytes)
}

/// Whether the window at `url` sits on the relay's refusal: on the relay's origin, at the page load
/// the relay refused last (`relay::Relay::refused_page`).
fn on_the_relays_refusal<R: tauri::Runtime>(app: &tauri::AppHandle<R>, url: &tauri::Url) -> bool {
    state(app)
        .connected
        .live
        .lock()
        .unwrap()
        .as_ref()
        .filter(|live| live.relay.origin() == url.origin().ascii_serialization())
        .and_then(|live| live.relay.refused_page())
        .is_some_and(|refused| refused == url.path())
}

/// How many times a minute the window is sent back through the relay's entry by itself, at most,
/// and how long after the last time, at least. A window whose cookie never sticks is not sent round
/// in circles; opening it again (`show_window`) always enters again.
const ENTERED_AGAIN_AT_MOST: usize = 3;
const ENTERED_AGAIN_AFTER: std::time::Duration = std::time::Duration::from_secs(5);

/**
The relay refused the window's page, or a request of its page, for want of the run's cookie: the
window goes back through the relay's entry, at the page `at` it was on, and the entry hands it the
cookie again, so the page loads. Before, the window stayed on the relay's refusal, "This relay is
for the Turno window.", a page with no script, until the app quit. `why` is for the log. Whether
the window was sent.
*/
fn enter_relay_again<R: tauri::Runtime>(app: &tauri::AppHandle<R>, at: &str, why: &str) -> bool {
    let Some(entry) = state(app)
        .connected
        .live
        .lock()
        .unwrap()
        .as_ref()
        .map(|live| live.relay.entry_to(at))
    else {
        return false;
    };
    {
        let shell = state(app);
        let mut entered = shell.connected.entered_again.lock().unwrap();
        let now = std::time::Instant::now();
        entered.retain(|at| now.duration_since(*at) < std::time::Duration::from_secs(60));
        if entered
            .last()
            .is_some_and(|last| now.duration_since(*last) < ENTERED_AGAIN_AFTER)
        {
            return false;
        }
        if entered.len() >= ENTERED_AGAIN_AT_MOST {
            log::warn!(
                "[connect] the relay refused {why} again after the window entered {} times in a \
                 minute; it stays as it is until it is opened again",
                entered.len()
            );
            return false;
        }
        entered.push(now);
    }
    log::info!("[connect] the relay refused {why}; the window enters it again");
    // The entry holds the run's secret: never logged.
    navigate(app, &entry).is_ok()
}

/// A page load in the main window ended. On the relay's refusal (`on_the_relays_refusal`), the
/// window goes back through the entry at that page by itself (`enter_relay_again`).
pub fn watch_relay_load<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    url: &tauri::Url,
    finished: bool,
) {
    if finished && on_the_relays_refusal(app, url) {
        enter_relay_again(app, url.path(), "the window's page load");
    }
}

/// The relay heard the window's page ask without the run's cookie (`Ended::WindowLostItsCookie`):
/// while the window shows a page on the relay's origin, it enters again at that page.
fn window_lost_its_cookie<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Some(at) = app
        .get_webview_window("main")
        .and_then(|window| window.url().ok())
        .filter(|url| relay_origin(app).as_deref() == Some(&*url.origin().ascii_serialization()))
    else {
        return;
    };
    enter_relay_again(app, at.path(), "a request of the window's page");
}

/// Whether `url` is a page the relay serves: OpenBot's own, from the OpenBot it is connected to.
pub fn is_relay_page<R: tauri::Runtime>(app: &tauri::AppHandle<R>, url: &tauri::Url) -> bool {
    relay_origin(app).is_some_and(|origin| origin == url.origin().ascii_serialization())
}

/**
Where a navigation or a new window asked for from the main window goes, while the window shows an
OpenBot through the relay: true for the person's browser, false for the window itself. None while
no relay is showing, and then the rule for an OpenBot on this computer decides, as it always has.

The relay's own origin is OpenBot in the window, and stays. So do the setup page, the frames
OpenBot's pages embed, and anything that is not `http` or `https`. Every other address is outside,
whatever its host: the OpenBot the app is connected to has pages meant for the person's own browser,
where they hold a session of their own, and its address can be on this computer (`127.0.0.1` behind
a port forward). By its host alone that address looked like part of the window, and would have
loaded there with no sign-in at all.
*/
pub fn leaves_for_browser<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    destination: &tauri::Url,
) -> Option<bool> {
    let relay = relay_origin(app)?;
    let stays = !matches!(destination.scheme(), "http" | "https")
        || destination.origin().ascii_serialization() == relay
        || crate::on_setup_page(app, destination)
        || crate::outside_links::loads_in_a_frame(destination);
    Some(!stays)
}

/// Refuse something that is about this computer's own OpenBot, while connected to another.
pub fn nothing_here<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    if is_connected(app) {
        Err(NOTHING_HERE.into())
    } else {
        Ok(())
    }
}

/// The same refusal, for the setup window's commands that start or install something here.
pub fn local_only<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), Problem> {
    nothing_here(app).map_err(Problem::plain)
}

pub fn connection_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>, for_setup: bool) -> Connection {
    let chosen = chosen(app);
    let connected = chosen.mode == choice::Mode::Connected;
    /*
     * THE MARKER, NOT THE CREDENTIAL STORE (#604). The setup window is the first page after an
     * update, and asking the Keychain here made that page ask for the login password before the
     * person could do anything. The marker says whether a sign-in is kept; the store is read only
     * when they choose that server.
     */
    let signed_in = for_setup.then(|| {
        state(app).connected.live.lock().unwrap().is_some()
            || chosen.connected_to().is_some_and(|address| {
                chosen
                    .servers
                    .iter()
                    .any(|server| server.address == address && server.signed_in)
            })
    });
    Connection {
        mode: chosen.mode,
        // The setup window is given a remembered address to offer again; OpenBot's page is told
        // of one only while connected to it.
        address: chosen.address.filter(|_| connected || for_setup),
        organization_id: chosen.organization_id.filter(|_| connected),
        signed_in,
    }
}

/// The setup window's first question: which of the two, where, and whether it is signed in.
#[tauri::command]
pub async fn connection<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Connection {
    tauri::async_runtime::spawn_blocking(move || connection_now(&app, true))
        .await
        .unwrap_or(Connection {
            mode: choice::Mode::Local,
            address: None,
            organization_id: None,
            signed_in: Some(false),
        })
}

#[derive(Serialize)]
pub struct Checked {
    address: String,
}

/// Whether there is an OpenBot this app can connect to at `address`, and the address as kept.
#[tauri::command]
pub async fn check_openbot_address(address: String) -> Result<Checked, Problem> {
    let asked = std::time::Instant::now();
    let checked =
        blocking(move || address::check(&address).map(|(address, _)| Checked { address })).await;
    openbot_desktop_lib::logging::outcome("connect check", asked, &checked);
    checked
}

/// Connect: check the address, sign in through the browser, start the relay and show OpenBot.
/// The choice is kept only once all of that has worked.
#[tauri::command]
pub async fn connect_to_openbot<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    address: String,
    // The setup window's sign-in button: `google` or `microsoft`. A hint for the web sign-in
    // page, never an authorization parameter of its own; anything else is ignored.
    provider: Option<String>,
) -> Result<(), Problem> {
    let asked = std::time::Instant::now();
    log::info!("[connect] asked");
    // Whether the browser was opened for the sign-in: from then on the person is in the browser,
    // and the app comes forward however it ends.
    let opened = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let opening = opened.clone();
    let forward = app.clone();
    let connected =
        blocking(move || connect_now(&app, &address, provider.as_deref(), &opening)).await;
    openbot_desktop_lib::logging::outcome("connect", asked, &connected);
    come_forward_after_sign_in(
        &forward,
        opened.load(std::sync::atomic::Ordering::SeqCst),
        &connected,
    );
    connected
}

/// Why the app comes forward once a sign-in has ended, for the log: whenever the browser was
/// opened for it, however it ended. None when it never was (the address was refused first), and
/// the app is in front already.
pub fn forward_after_sign_in(opened: bool, outcome: &Result<(), Problem>) -> Option<String> {
    opened.then(|| {
        let ended = match outcome {
            Ok(()) => "signed in",
            Err(problem) => problem.kind.unwrap_or("failed"),
        };
        format!("the browser sign-in ended: {ended}")
    })
}

/**
The app in front once a sign-in that opened the browser has ended, however it ended: the same
routine every other moment that needs the person uses (`bring_to_front`), which shows, restores and
focuses the window and, where the system refuses, flashes its taskbar button. On the Mac a sign-in
whose save to the Keychain failed left the app behind Safari, and the person saw only the browser's
line, not the app's sentence about it.
*/
pub fn come_forward_after_sign_in<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    opened: bool,
    outcome: &Result<(), Problem>,
) {
    if let Some(why) = forward_after_sign_in(opened, outcome) {
        crate::bring_to_front(app, &why);
    }
}

/// Stop a sign-in that is waiting for the browser.
#[tauri::command]
pub async fn cancel_connect<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    if let Some(attempt) = state(&app).connected.attempt.lock().unwrap().as_ref() {
        attempt.cancel();
    }
}

/// Stop the ACCOUNT's sign-in that is waiting for the browser (#391), leaving a server's alone.
#[tauri::command]
pub async fn cancel_link_account<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    if let Some(attempt) = state(&app)
        .connected
        .account_attempt
        .lock()
        .unwrap()
        .as_ref()
    {
        attempt.cancel();
    }
}

/// Plant the sign-in a test's browser is "waiting on", as `link_account` leaves it (#449).
#[cfg(test)]
pub fn plant_account_attempt_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    attempt: std::sync::Arc<sign_in::Attempt>,
) {
    *state(app).connected.account_attempt.lock().unwrap() = Some(attempt);
}

/// Whether the planted sign-in was cancelled — the whole of what Cancelar promises.
#[cfg(test)]
pub fn account_attempt_cancelled_for_test<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    state(app)
        .connected
        .account_attempt
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|attempt| attempt.is_cancelled())
}

/// At launch, connected and signed in: the saved sign-in made current, the relay started, and the
/// window on OpenBot. `session-ended` when the saved sign-in no longer works.
#[tauri::command]
pub async fn show_connected<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), Problem> {
    let asked = std::time::Instant::now();
    log::info!("[connect] asked to show the connected Turno");
    let shown = blocking(move || show_connected_now(&app)).await;
    openbot_desktop_lib::logging::outcome("connect show", asked, &shown);
    shown
}

/// Sign out, and the setup window. The address stays remembered.
#[tauri::command]
pub async fn sign_out_of_openbot<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<(), Problem> {
    blocking(move || {
        sign_out_now(&app);
        crate::show_setup(app).map_err(Problem::from)
    })
    .await
}

/// Back to OpenBot on this computer: the server stops being shown, the choice switched, and the
/// setup window, which carries on as it does for an installation here. The server's sign-in is
/// kept (#391): switching back is not signing out of it.
#[tauri::command]
pub async fn use_this_computer<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), Problem> {
    blocking(move || {
        stop_showing(&app);
        let mut chosen = chosen(&app);
        chosen.mode = choice::Mode::Local;
        chosen.organization_id = None;
        keep(&app, &chosen)?;
        log::info!("[connect] the choice is Turno on this computer");
        crate::refresh_menus(&app);
        crate::show_setup(app).map_err(Problem::from)
    })
    .await
}

/// What the setup window is to show after a connection ended or was asked to change. Once.
#[tauri::command]
pub async fn take_connection_notice<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Option<Notice> {
    state(&app).connected.notice.lock().unwrap().take()
}

/// The setup window's next `take_connection_notice` says to open at the choice of where OpenBot
/// runs, showing no failure.
pub fn ask_to_choose<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    *state(app).connected.notice.lock().unwrap() = Some(Notice {
        kind: "choose",
        message: None,
    });
}

/// Settings' Change on where OpenBot runs, and the setup window at that choice.
///
/// Connected: the server stops being shown, still on record. On this computer: OpenBot stopped,
/// exactly as Settings' Stop stops it, and the choice on record left as it is. Neither revokes a
/// sign-in (#391).
pub fn change_connection_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    if !is_connected(app) {
        crate::change_connection_from_settings(app.clone());
        return Ok(());
    }
    stop_showing(app);
    ask_to_choose(app);
    crate::show_setup(app.clone())
}

/// Open the account's sign-in page in the person's browser, and sign in to the official Turno
/// account under the narrow scopes (#391). Only link_account does this; nothing here moves the
/// window, stops what runs, or changes where Turno shows.
///
/// A sign-in kept for the account is used first, with no browser: that is what makes the migration
/// from an app connected to the official address (#391, review point 7) show the person's name on
/// the first press, the token having been carried over by `migrate_connected_to_local`.
pub fn link_account_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<account::Identity, Problem> {
    let directory = config_dir(app)
        .ok_or_else(|| Problem::plain("Turno has no configuration folder on this computer."))?;
    let shell_store = store(app);
    let account_store = account::account_store(&shell_store);
    let resumed = account::resume(&directory, account_store.clone());
    let (session, identity) = match resumed {
        // A sign-in the account already had: the same one, made current.
        Ok((session, identity)) => (session, identity),
        Err(_) => {
            // Nothing kept: the person's own browser, where they are signed in to their accounts.
            let attempt = Arc::new(sign_in::Attempt::default());
            if let Some(earlier) = state(app)
                .connected
                .account_attempt
                .lock()
                .unwrap()
                .replace(attempt.clone())
            {
                earlier.cancel();
            }
            let opened = std::sync::atomic::AtomicBool::new(false);
            let signed_in = account::sign_in(account_store, &attempt, sign_in::WAIT, |authorize| {
                opened.store(true, std::sync::atomic::Ordering::SeqCst);
                tauri_plugin_opener::open_url(authorize, None::<&str>)
                    .map_err(|error| error.to_string())
            });
            {
                let shell = state(app);
                let mut waiting = shell.connected.account_attempt.lock().unwrap();
                if waiting
                    .as_ref()
                    .is_some_and(|waiting| Arc::ptr_eq(waiting, &attempt))
                {
                    *waiting = None;
                }
            }
            match signed_in {
                Ok(signed) => signed,
                Err(problem) => {
                    if opened.load(std::sync::atomic::Ordering::SeqCst) {
                        crate::bring_to_front(app, "the account sign-in ended");
                    }
                    return Err(problem);
                }
            }
        }
    };
    // The token is in the account's store already; the record is what the window shows, and it is
    // written only after the sign-in worked, so a failure leaves no half account on screen.
    let kept = account::write(
        &directory,
        Some(&account::Account {
            address: account::OFFICIAL_ACCOUNT.to_owned(),
            identity: identity.clone(),
        }),
    )
    .map_err(|error| {
        Problem::with(
            "Turno couldn't keep your account on this computer. Try again.",
            error.to_string(),
        )
    });
    if let Err(problem) = kept {
        let _ = session.sign_out();
        return Err(problem);
    }
    log::info!("[account] linked the Turno account");
    crate::refresh_menus(app);
    crate::bring_to_front(app, "your Turno account is linked");
    Ok(identity)
}

/// What this Mac's account is, for the menu and Settings (#391): read here, on this computer,
/// never asked of a server. `linked` false is what an installation without one shows.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountState {
    pub linked: bool,
    pub identity: Option<account::Identity>,
}

/// #449: the product gate. Without a Turno account linked on this Mac the app does not open the
/// Turno it runs — the screen of preparation asks the person to sign in first. It is DISK ONLY: no
/// network, no token to renew, so it answers in the same millisecond at launch and offline.
pub fn account_required<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    config_dir(app).is_none_or(|dir| account::read(&dir).is_none())
}

/// The refusal every path that would open the app answers while there is no account (#449). The
/// screen treats this `kind` as its own state, not as a failure: "Entre na sua conta Turno".
/// What a page's command answers when it failed: the `Problem` whole, not its sentence.
///
/// The screen chooses what to offer next by `kind` — cancelled, offline, refused, and the gate's own
/// `account-required` — and a string has lost it by the time it arrives (#449, review 4).
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageProblem {
    pub said: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// The `Kind` id: `sign-in-cancelled`, `unreachable`, `access-refused`, `account-required`…
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

impl From<Problem> for PageProblem {
    fn from(problem: Problem) -> Self {
        Self {
            said: problem.said,
            detail: problem.detail,
            kind: problem.kind.map(str::to_owned),
        }
    }
}

/// A failure inside the command's own machinery (the blocking task died): never a `Kind`, because
/// it is not one of the sign-in's outcomes.
pub fn problem_from_layer(error: impl std::fmt::Display) -> PageProblem {
    PageProblem {
        said: "Turno couldn't do that. Try again.".to_owned(),
        detail: Some(error.to_string()),
        kind: None,
    }
}

pub fn account_required_problem() -> Problem {
    let mut problem = Problem::plain(
        "Sign in to your Turno account to open the app. It is only once: after that, Turno opens \
         without the internet.",
    );
    problem.kind = Some("account-required");
    problem
}

pub fn account_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> AccountState {
    let identity = config_dir(app).and_then(|dir| account::read(&dir));
    AccountState {
        linked: identity.is_some(),
        identity: identity.map(|account| account.identity),
    }
}

/// Sair, for the account: revoke the account's token at the official address and forget it here.
/// The installation, its data and the server's own sign-in are left exactly as they are.
pub fn sign_out_account_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), Problem> {
    let dir = config_dir(app)
        .ok_or_else(|| Problem::plain("Turno has no configuration folder on this computer."))?;
    account::sign_out(&dir, &store(app))?;
    crate::refresh_menus(app);
    Ok(())
}

/// Sair, as the app's own menu does it (#449): the account is revoked, the window goes back to the
/// screen of preparation — where the sign-in lives — and NOTHING is stopped. The Turno this Mac
/// runs, its routines and its data are exactly as they were; the gate is what asks for a sign-in,
/// not the service. The person enters again and the app is where they left it.
pub fn sign_out_account_and_leave<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(), Problem> {
    sign_out_account_now(app)?;
    crate::show_setup(app.clone()).map_err(Problem::from)
}

/// The one-time migration of #391 (review points 3 and 7), at launch, before anything reads the
/// choice, and WITHOUT THE NETWORK: it only changes the choice to this computer and leaves the
/// server's sign-in where it is. Reading the identity is a separate, later step.
///
/// The marker is written only after the choice is on disk (review 3.3): a marker written first
/// would leave the person on a server the app has migrated away from, for ever.
pub fn migrate_official_connection<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Some(directory) = config_dir(app) else {
        return;
    };
    let mut chosen = chosen(app);
    if account::migrate_connected_to_local(&directory, &mut chosen) != account::Migrated::Linked {
        return;
    }
    if keep(app, &chosen).is_err() {
        log::warn!("[account] the migration could not keep the choice on this computer");
        return;
    }
    if account::mark_migrated(&directory).is_err() {
        log::warn!("[account] could not mark the migration on this computer");
    }
    crate::refresh_menus(app);
}

/// Add server, from OpenBot's own page while it is open: check the address, sign in through the
/// browser, and show that Turno. The same work as the setup window's `connect_to_openbot`; the
/// address becomes a server in the menu only once all of it has worked.
pub fn add_server_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    typed: &str,
) -> Result<(), Problem> {
    let opened = std::sync::atomic::AtomicBool::new(false);
    let connected = connect_now(app, typed, None, &opened);
    connect_to_openbot_come_forward(
        app,
        opened.load(std::sync::atomic::Ordering::SeqCst),
        &connected,
    );
    connected
}

/// The app in front once a sign-in that opened the browser has ended, however it ended. Shared by
/// the setup window's command and the page's Add server, so both come forward alike.
fn connect_to_openbot_come_forward<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    opened: bool,
    outcome: &Result<(), Problem>,
) {
    come_forward_after_sign_in(app, opened, outcome);
}

/// The organisation the person picked in OpenBot's switcher, kept beside the address and named by
/// the relay on every request from now on. None clears it.
pub fn set_organization_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    organization_id: Option<String>,
) -> Result<(), String> {
    if let Some(id) = &organization_id {
        if !choice::valid_organization(id) {
            return Err("That isn't an organization Turno knows.".into());
        }
    }
    let mut chosen = chosen(app);
    if chosen.connected_to().is_none() {
        return Err("Turno isn't connected to an address.".into());
    }
    chosen.organization_id = organization_id;
    if let Some(address) = chosen.address.clone() {
        chosen.remember_server(&address, chosen.organization_id.clone());
    }
    keep(app, &chosen).map_err(|problem| problem.said)?;
    if let Some(live) = state(app).connected.live.lock().unwrap().as_ref() {
        live.relay
            .set_organization(chosen.organization_id.as_deref());
    }
    Ok(())
}

/// One row of the Servers menu: this computer, or a Turno that runs elsewhere.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerRow {
    /// The normalised address for a server; None for this computer.
    pub address: Option<String>,
    /// Whether this is the one the app shows now.
    pub current: bool,
    /// Whether a sign-in for it is kept on this computer, so choosing it needs no sign-in.
    pub signed_in: bool,
}

/// Every server the Servers menu offers: this computer first and always, then each one added, in
/// the order they were added. The current connection is marked. Read only: a credential store that
/// fails answers `signed_in: false` rather than failing the whole menu — the row still works, it
/// just asks for the sign-in again.
pub fn servers_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Vec<ServerRow> {
    let chosen = chosen(app);
    let current = chosen.connected_to().map(str::to_owned);
    let mut rows = vec![ServerRow {
        address: None,
        current: current.is_none(),
        signed_in: true,
    }];
    /*
     * A MARKER, NOT THE KEYCHAIN (#604). Drawing the menu used to call `Store::get` once per added
     * server on every page. On a signed build that is the Keychain, and after an update the item's
     * ACL can no longer trust the new binary: the first page asked for the login password and each
     * later page asked again. The marker is written when a sign-in succeeds and cleared when it is
     * forgotten; choosing the server is what reads the store, which is also where a missing or
     * refused item already opens the browser sign-in.
     */
    rows.extend(chosen.servers.iter().map(|server| ServerRow {
        address: Some(server.address.clone()),
        current: current.as_deref() == Some(server.address.as_str()),
        signed_in: server.signed_in,
    }));
    rows
}

/// Choosing a server in the menu: this computer, or a Turno at `address`.
///
/// This computer stops SHOWING the server and starts what runs here, the way its own menu's Start
/// does, without the setup window. It does NOT revoke the server's sign-in (#391): that is Sign out,
/// and a person who comes back to a server must find their sign-in where they left it. A server with
/// a sign-in kept is shown again at once, the same sign-in made current; without one, the browser
/// sign-in for that address opens, as Add server does. The choice is kept only once that worked.
pub fn choose_server_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    address: Option<String>,
) -> Result<(), Problem> {
    match address {
        None => {
            stop_showing(app);
            let mut chosen = chosen(app);
            chosen.mode = choice::Mode::Local;
            chosen.organization_id = None;
            keep(app, &chosen)?;
            log::info!("[connect] the choice is this computer");
            crate::refresh_menus(app);
            // The app this computer runs, when one does; setup when nothing runs here yet, which
            // is the same answer the menu's Open Turno gives.
            match crate::show_this_computer_from_menu(app) {
                Ok(()) => Ok(()),
                Err(problem) => {
                    log::info!("[connect] nothing runs on this computer: showing setup");
                    crate::show_setup(app.clone()).map_err(Problem::plain)?;
                    Err(problem)
                }
            }
        }
        Some(address) => {
            let metadata = address::probe(&address)?;
            let result = match sign_in::resume(&address, &metadata, store(app)) {
                // A sign-in is kept here: the same one, made current, and OpenBot shows at once.
                Ok(session) => {
                    let next = choice::signed_in_at(&chosen(app), &address);
                    show(app, Arc::new(session), next.organization_id.as_deref())?;
                    keep(app, &next)?;
                    log::info!("[connect] switched to the Turno at {}", host_of(&address));
                    Ok(())
                }
                // None kept, or one the Turno no longer takes: the browser signs in again, as
                // Add server does.
                Err(_) => {
                    let opened = std::sync::atomic::AtomicBool::new(false);
                    connect_now(app, &address, None, &opened)?;
                    log::info!("[connect] signed in and switched to {}", host_of(&address));
                    Ok(())
                }
            };
            result
        }
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, Problem> + Send + 'static,
) -> Result<T, Problem> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| Problem::with("Turno couldn't do that. Try again.", error.to_string()))
        .and_then(|done| done)
}

fn connect_now<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    typed: &str,
    provider: Option<&str>,
    opened: &std::sync::atomic::AtomicBool,
) -> Result<(), Problem> {
    let (address, metadata) = address::check(typed)?;
    let attempt = Arc::new(sign_in::Attempt::default());
    if let Some(earlier) = state(app)
        .connected
        .attempt
        .lock()
        .unwrap()
        .replace(attempt.clone())
    {
        earlier.cancel();
    }
    let signed_in = sign_in::sign_in_with_provider(
        &address,
        &metadata,
        store(app),
        &attempt,
        sign_in::WAIT,
        provider,
        // The person's own browser, where they are signed in to their accounts.
        |authorize| {
            opened.store(true, std::sync::atomic::Ordering::SeqCst);
            tauri_plugin_opener::open_url(authorize, None::<&str>)
                .map_err(|error| error.to_string())
        },
    );
    {
        let shell = state(app);
        let mut waiting = shell.connected.attempt.lock().unwrap();
        if waiting
            .as_ref()
            .is_some_and(|waiting| Arc::ptr_eq(waiting, &attempt))
        {
            *waiting = None;
        }
    }
    let session = Arc::new(signed_in?);

    // An OpenBot running on this computer is stopped first, as Stop stops it.
    if let Err(problem) = stop_local_first(app) {
        let _ = session.sign_out();
        return Err(problem);
    }
    // The organisation picked at this address before, through a sign-out; none at a new address.
    let chosen = choice::signed_in_at(&chosen(app), &address);
    let shown = show(app, session.clone(), chosen.organization_id.as_deref())
        .and_then(|()| keep(app, &chosen));
    if shown.is_err() {
        stop_relay(app);
        let _ = session.sign_out();
    }
    shown
}

fn show_connected_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), Problem> {
    // Already showing in this session: the window goes back to it.
    if let Some(origin) = relay_origin(app) {
        return navigate(app, &origin);
    }
    let chosen = chosen(app);
    let Some(address) = chosen.connected_to() else {
        return Err(Problem::plain(
            "Turno isn't connected to an address. Choose where Turno runs.",
        ));
    };
    let metadata = address::probe(address)?;
    let session = sign_in::resume(address, &metadata, store(app))?;
    show(app, Arc::new(session), chosen.organization_id.as_deref())
}

/// Start the relay for `session` and point the window at it.
fn show<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    session: Arc<sign_in::Session>,
    organization: Option<&str>,
) -> Result<(), Problem> {
    let host = session.host().to_owned();
    let listening = app.clone();
    let listening_host = host.clone();
    let relay = relay::Relay::start(session.clone(), organization, move |why| match why {
        relay::Ended::SessionEnded => session_ended(&listening, &listening_host),
        relay::Ended::Unreachable => {
            let _ = listening.emit(
                ENDED_EVENT,
                Notice {
                    kind: Kind::Unreachable.id(),
                    message: Some(Kind::Unreachable.said(&listening_host)),
                },
            );
        }
        relay::Ended::WindowLostItsCookie => window_lost_its_cookie(&listening),
    })
    .map_err(|detail| {
        Problem::with(
            "Turno couldn't open its connection on this computer. Try again.",
            detail,
        )
    })?;
    let origin = relay.origin();
    let entry = relay.entry();
    stop_relay(app);
    *state(app).connected.live.lock().unwrap() = Some(Live { relay, session });
    // The relay's pages are OpenBot's own: the window's controls, theme, notifications and the
    // rest, exactly as for an OpenBot this computer runs.
    crate::trust_owned_app(app, &origin);
    crate::refresh_menus(app);
    log::info!("[connect] showing the Turno at {host}");
    // First to the relay's entry, which gives the window this run's cookie and sends it on.
    navigate(app, &entry)?;
    crate::bring_to_front(app, "Turno is showing");
    Ok(())
}

fn navigate<R: tauri::Runtime>(app: &tauri::AppHandle<R>, to: &str) -> Result<(), Problem> {
    let window = app
        .get_webview_window("main")
        .ok_or("the Turno window is not there to show it in")?;
    let destination: tauri::Url = to
        .parse()
        .map_err(|_| Problem::plain("Turno could not navigate to its app."))?;
    window
        .navigate(destination)
        .map_err(|_| Problem::plain("Turno could not navigate to its app."))
}

/// Stop the relay, if one runs. The sign-in is left as it is.
pub fn stop_relay<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let live = state(app).connected.live.lock().unwrap().take();
    if let Some(live) = live {
        forget_origin(app, &live.relay.origin());
        drop(live);
    }
}

/// Stop showing the OpenBot at the address on record WITHOUT revoking its sign-in (#391).
///
/// Leaving a server, or switching back to this computer, is not signing out: the person may come
/// back to it, and a refresh token that was revoked there is gone for good. The relay stops and the
/// session is dropped, which forgets the access token in memory; the refresh token stays in the
/// store, so choosing that server again resumes it without the browser. Signing out of a server is
/// its own action (`sign_out_now`), and of the account another (`sign_out_account`).
fn stop_showing<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    // A sign-in the person started and then walked away from must not carry on: the browser comes
    // back later and, with the relay gone, `connect_now` would take the person to the server and
    // stop what runs here, although they chose this computer (#391, review 3.1).
    if let Some(attempt) = state(app).connected.attempt.lock().unwrap().take() {
        attempt.cancel();
    }
    let live = state(app).connected.live.lock().unwrap().take();
    if let Some(live) = live {
        forget_origin(app, &live.relay.origin());
        drop(live);
    }
    crate::refresh_menus(app);
}

/// A relay that has stopped is no longer OpenBot's page: its port is anybody's again.
fn forget_origin<R: tauri::Runtime>(app: &tauri::AppHandle<R>, origin: &str) {
    state(app)
        .owned_app_origins
        .lock()
        .unwrap()
        .retain(|trusted| trusted != origin);
}

/// Sign out of the OpenBot on record: revoked there as far as it answers, forgotten here, and the
/// relay stopped. The address stays, and so does the organisation picked there: a token remembers
/// nothing, so this is what lets the next sign-in at that address go on where the person left off.
/// It goes only with a new address (`choice::signed_in_at`) and back on this computer.
pub fn sign_out_now<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(attempt) = state(app).connected.attempt.lock().unwrap().take() {
        attempt.cancel();
    }
    let live = state(app).connected.live.lock().unwrap().take();
    let chosen = chosen(app);
    match live {
        Some(live) => {
            forget_origin(app, &live.relay.origin());
            if let Err(problem) = live.session.sign_out() {
                log::warn!(
                    "[connect] could not forget the sign-in: {}",
                    problem.detail.unwrap_or(problem.said)
                );
            }
        }
        None => {
            if let Some(address) = chosen.connected_to() {
                let metadata = address::probe(address).ok();
                if let Err(problem) =
                    sign_in::sign_out_saved(address, metadata.as_ref(), &store(app))
                {
                    log::warn!(
                        "[connect] could not forget the sign-in: {}",
                        problem.detail.unwrap_or(problem.said)
                    );
                }
            }
        }
    }
    // The sign-in is gone; the menu must not promise it from a marker left behind.
    if let Some(address) = chosen.connected_to().map(str::to_owned) {
        let mut next = chosen;
        next.set_signed_in(&address, false);
        if let Err(problem) = keep(app, &next) {
            log::warn!(
                "[connect] could not clear the sign-in marker: {}",
                problem.detail.unwrap_or(problem.said)
            );
        }
    }
    crate::refresh_menus(app);
}

/// The relay said the sign-in is over: it is stopped, the setup window comes back, and the
/// sentence waits for it.
pub(crate) fn session_ended<R: tauri::Runtime>(app: &tauri::AppHandle<R>, host: &str) {
    stop_relay(app);
    let mut chosen = chosen(app);
    if let Some(address) = chosen.connected_to().map(str::to_owned) {
        chosen.set_signed_in(&address, false);
        if let Err(problem) = keep(app, &chosen) {
            log::warn!(
                "[connect] could not clear the sign-in marker: {}",
                problem.detail.unwrap_or(problem.said)
            );
        }
    }
    let notice = Notice {
        kind: Kind::SessionEnded.id(),
        message: Some(Kind::SessionEnded.said(host)),
    };
    *state(app).connected.notice.lock().unwrap() = Some(notice.clone());
    crate::refresh_menus(app);
    if let Err(error) = crate::show_setup(app.clone()) {
        log::warn!("[connect] could not show setup after the sign-in ended: {error}");
    }
    let _ = app.emit(ENDED_EVENT, notice);
}

/// An OpenBot running on this computer when the person connects to another: stopped, the way Stop
/// stops it, before the app is connected. One that is not running is left exactly as it is.
fn stop_local_first<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), Problem> {
    let shell = state(app);
    let held = shell.root.lock().unwrap().is_some() || shell.containers.lock().unwrap().is_some();
    let root = crate::cleanup_root(&shell, &openbot_desktop_lib::stack::default_root());
    let running = held
        || (openbot_desktop_lib::deployment::installed(&root).is_some()
            && crate::already_running_now(app, &root.to_string_lossy()));
    if !running {
        return Ok(());
    }
    log::info!("[connect] stopping Turno on this computer first");
    crate::stop_everything(app, &root)
        .into_result()
        .map_err(|detail| {
            Problem::with(
                "Turno on this computer couldn't finish stopping, so the app didn't connect. \
                 Try again.",
                detail,
            )
        })
}

/// Show Window, from the tray or a second launch, while connected: OpenBot through the relay when
/// it is showing, and the setup window otherwise, which signs in or shows why it can't.
pub fn show_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let current = window.url().ok();
    let destination = match relay_origin(app) {
        Some(origin) => origin.parse::<tauri::Url>().ok(),
        None => crate::setup_destination(app).ok(),
    };
    if let Some(destination) = destination {
        let already_showing = current
            .as_ref()
            .is_some_and(|current| crate::same_window_app(current, &destination));
        // On the relay's origin is not always showing OpenBot: on the relay's refusal, the window
        // goes back through the entry at the page it was on. Before, it was left there, and opening
        // it again from the Dock never got the person back.
        let refused = current
            .as_ref()
            .filter(|current| on_the_relays_refusal(app, current));
        if let Some(refused) = refused {
            log::info!(
                "[connect] the window was on the relay's refusal; it enters the relay again"
            );
            let entry = state(app)
                .connected
                .live
                .lock()
                .unwrap()
                .as_ref()
                .map(|live| live.relay.entry_to(refused.path()))
                .and_then(|entry| entry.parse::<tauri::Url>().ok());
            if let Some(entry) = entry {
                let _ = window.navigate(entry);
            }
        } else if !already_showing {
            let _ = window.navigate(destination);
        }
    }
    let _ = window.show();
    let _ = window.unminimize();
    crate::focus(&window, "Turno is showing");
}

/// What `status` answers OpenBot's page while connected: the app's own version, build and log
/// folder, and nothing of this computer's own OpenBot, which is not asked.
pub fn status<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> crate::DesktopStatus {
    crate::DesktopStatus::of_the_app_alone(app)
}

/// Quit while connected: only the relay stops. Nothing on this computer runs because of it.
pub fn quit<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(attempt) = state(app).connected.attempt.lock().unwrap().take() {
        attempt.cancel();
    }
    stop_relay(app);
    log::info!("[quit] connected to an Turno that runs elsewhere; nothing to stop here");
}

/// Sign Out in the tray and the window menu.
pub fn sign_out_from_menu<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    std::thread::spawn(move || {
        sign_out_now(&app);
        if let Err(error) = crate::show_setup_and_focus(app) {
            log::warn!("[connect] could not show setup after signing out: {error}");
        }
    });
}

#[cfg(test)]
pub(crate) fn use_for_test<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    config_dir: PathBuf,
    store: credentials::Store,
) {
    *state(app).connected.config_dir.lock().unwrap() = Some(config_dir);
    *state(app).connected.store.lock().unwrap() = Some(store);
}

/// As `show` leaves things once a relay is up at `origin`: taken to be showing, and trusted.
#[cfg(test)]
pub(crate) fn showing_for_test<R: tauri::Runtime>(app: &tauri::AppHandle<R>, origin: &str) {
    *state(app).connected.relay_for_test.lock().unwrap() = Some(origin.to_owned());
    crate::trust_owned_app(app, origin);
}
