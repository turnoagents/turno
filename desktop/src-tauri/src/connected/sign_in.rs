// Adapted from CopilotKit/OpenBot v1.1.0 (MIT), desktop/src-tauri/src/connected/sign_in.rs.
// Copyright (c) 2026 CopilotKit. See LICENSE-MIT-COPILOTKIT and THIRD_PARTY_NOTICES.md.

/*!
Signing in to an OpenBot that runs elsewhere, and staying signed in.

OAuth 2.1 authorization code with PKCE (S256), as a public client with a loopback redirect
(RFC 8252): a listener on `127.0.0.1` at a port the system picks, the system browser sent to the
OpenBot's authorization endpoint, and the code it sends back to `/callback` exchanged for tokens.
The PKCE verifier, the `state` and the callback's first line are read with what
`provider_oauth` already has; nothing new is done with a hash or a random number here.

A `Session` is what comes out: the access token in memory for its hour, and the refresh token in
the system's credential store (`credentials`). Refresh tokens rotate on every use and an old one
fails if it is used again, so one refresh runs at a time and the new token is stored before the old
one is let go.

Nothing here logs or returns a token, a code or a verifier. A failure's detail is a status, an
OAuth error code or a transport error.
*/

use super::address::Metadata;
use super::credentials::Store;
use super::{host_of, http, kind_of, transport, Kind, CLIENT_ID};
use crate::problem::Problem;
use crate::provider_oauth::{pkce_challenge, random};
use std::io::Write;
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// One refresh at a time PER SIGN-IN, across every `Session` of it (#391, review 3.4).
///
/// Refresh tokens rotate on every use, and an old one fails if it is used again. Two sessions of
/// the same sign-in — the window's reading the name in the background, and the person choosing that
/// server — both find the token stale, both refresh, and the loser is answered `invalid_grant`;
/// dropping the token then erased the winner's new one. Sair during a refresh was the same race the
/// other way round: the revocation removed the token and the refresh wrote it back.
///
/// So a sign-in is serialised by a `Mutex<()>` of its own, handed out by a registry and keyed by
/// (namespace, key). It is held for the whole of the network call, and a waiter blocks on the
/// condvar rather than spinning (#391, review 3.6).
struct Turnstile {
    held: std::sync::Mutex<bool>,
    free: std::sync::Condvar,
}

fn turnstiles() -> &'static std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<Turnstile>>> {
    static REGISTRY: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<Turnstile>>>,
    > = std::sync::OnceLock::new();
    REGISTRY.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// The name a sign-in is serialised by: the credential store it lives in, and the key it is filed
/// under. Two sessions of one sign-in share both; two sign-ins never do.
fn refresh_key(store: &Store, address: &str) -> String {
    format!("{}|{}", store.namespace_name(), store.key_for(address))
}

/// Which sign-in each address currently holds, in this process: the token the family was born of.
///
/// A refresh token is replaced on every rotation, so two tokens cannot be compared to tell "the same
/// sign-in, rotated" from "a different sign-in at the same address". The family root can: a session
/// remembers the token it was born of, and signing out closes the family (#391, review 3.8).
fn families() -> &'static std::sync::Mutex<std::collections::HashMap<String, String>> {
    static FAMILIES: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, String>>> =
        std::sync::OnceLock::new();
    FAMILIES.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// The family root registered for `key`, or None when no sign-in is open there.
fn family_root(key: &str) -> Option<String> {
    families().lock().unwrap().get(key).cloned()
}

/// Open a family for `key` if none is open, and answer the root this session belongs to. A session
/// started while another one is open joins it: that is a rotation, not a new sign-in.
fn join_family(key: &str, born: &str) -> String {
    families()
        .lock()
        .unwrap()
        .entry(key.to_owned())
        .or_insert_with(|| born.to_owned())
        .clone()
}

/// Close it: the next Entrar at this address is a different sign-in.
fn close_family(key: &str) {
    families().lock().unwrap().remove(key);
}

/// A sign-in's turnstile, turned: the guard holds it until it goes.
struct RefreshGuard(std::sync::Arc<Turnstile>);

impl RefreshGuard {
    fn hold(key: &str) -> Self {
        let turnstile = {
            let mut registry = turnstiles().lock().unwrap();
            // Entries stay once made: a sign-in in use may refresh again, and a turnstile nobody
            // holds costs a bool.
            registry
                .entry(key.to_owned())
                .or_insert_with(|| {
                    std::sync::Arc::new(Turnstile {
                        held: std::sync::Mutex::new(false),
                        free: std::sync::Condvar::new(),
                    })
                })
                .clone()
        };
        let mut held = turnstile.held.lock().unwrap();
        while *held {
            held = turnstile.free.wait(held).unwrap();
        }
        *held = true;
        // The guard is the turnstile, not this borrow of its bool: it is released, and the turnstile
        // is handed over.
        drop(held);
        Self(turnstile)
    }
}

impl Drop for RefreshGuard {
    fn drop(&mut self) {
        let mut held = self.0.held.lock().unwrap();
        *held = false;
        self.0.free.notify_one();
    }
}

/// The redirect's path. The OpenBot accepts exactly `http://127.0.0.1:<port>/callback`.
pub const CALLBACK_PATH: &str = "/callback";

/// The route whose answer proves a sign-in to a SERVER is good: the app's own screens.
pub const SERVES_THE_APP_PATH: &str = "/api/runtime/info";

/// The route whose answer proves the ACCOUNT's narrow sign-in is good: the person's identity.
/// Its token is refused on the app's screens by design (#391, security review point 5).
pub const ACCOUNT_CHECK_PATH: &str = "/api/me";

/// How long the browser has to come back.
pub const WAIT: Duration = Duration::from_secs(600);

/// An access token this close to its end is replaced before it is used.
const REFRESH_BEFORE_END: Duration = Duration::from_secs(60);

/// An access token the OpenBot refused is replaced at most this often. Without it, an address
/// that answers 401 whatever the token would use a refresh token on every request.
const REFUSED_REFRESH_EVERY: Duration = Duration::from_secs(30);

/// The browser tab's heading once the sign-in has come back.
pub const SIGNED_IN_HEADING: &str = "You're signed in";
/// And its sentence. Windows may keep the browser in front of the app (`come_forward` in the
/// app), so it says where to go next.
pub const SIGNED_IN_PAGE: &str = "Go back to the Turno app to keep going. You can close this tab.";
/// The heading when the sign-in was refused or was not this app's.
pub const NOT_SIGNED_IN_HEADING: &str = "Sign-in didn't finish";
/// And its sentence.
pub const NOT_SIGNED_IN_PAGE: &str =
    "Go back to the Turno app to try again. You can close this tab.";
/// The heading when the person signed in and that OpenBot then refused the app (`access-refused`).
pub const NOT_LET_IN_HEADING: &str = "You signed in, but Turno didn't let the app in";
/// And its sentence: the app says the same, with the address.
pub const NOT_LET_IN_PAGE: &str =
    "Ask whoever runs your Turno to give you access, then sign in again. You can close this tab.";

/// The page's words in Portuguese, for a browser that prefers it (`Lang`).
pub const SIGNED_IN_HEADING_PT: &str = "Pronto, você entrou";
pub const SIGNED_IN_PAGE_PT: &str = "Volte ao Turno. Pode fechar esta aba.";
pub const NOT_SIGNED_IN_HEADING_PT: &str = "O login não foi concluído";
pub const NOT_SIGNED_IN_PAGE_PT: &str = "Volte ao Turno para tentar de novo. Pode fechar esta aba.";
pub const NOT_LET_IN_HEADING_PT: &str = "Você entrou, mas o Turno não liberou o app";
pub const NOT_LET_IN_PAGE_PT: &str =
    "Peça acesso a quem administra o seu Turno e entre de novo. Pode fechar esta aba.";

/// The language of the tab's page: the browser's first preference between Portuguese and English
/// in its `Accept-Language`, and English when it names neither (as the authorization server's
/// consent page decides it).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lang {
    En,
    Pt,
}

impl Lang {
    /// From a request's head, the request line and its headers.
    pub fn from_head(head: &str) -> Lang {
        let value = head
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.trim()
                    .eq_ignore_ascii_case("accept-language")
                    .then(|| value.trim().to_ascii_lowercase())
            })
            .unwrap_or_default();
        match (value.find("pt"), value.find("en")) {
            (Some(pt), Some(en)) if pt > en => Lang::En,
            (Some(_), _) => Lang::Pt,
            _ => Lang::En,
        }
    }
}

/// How the browser tab's page ends the sign-in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ending {
    /// Signed in, and the OpenBot serves the app to the new sign-in.
    SignedIn,
    /// Signed in, and the OpenBot then refused the app.
    NotLetIn,
    /// Refused, cancelled, not this sign-in's answer, or anything else that went wrong.
    NotSignedIn,
}

/// What the tab's answer allows the page to load: its own inline styles, and nothing else.
pub const END_PAGE_POLICY: &str = "default-src 'none'; style-src 'unsafe-inline'";

/// A sign-in that is waiting for the browser, so Cancel can end it.
#[derive(Default)]
pub struct Attempt {
    cancelled: AtomicBool,
}

impl Attempt {
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    /// Whether somebody pressed Cancelar: the wait a sign-in does answers with
    /// `Kind::SignInCancelled` when this is true, and this is what says so without a browser.
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    fn cancelled(&self) -> bool {
        self.is_cancelled()
    }
}

/// A sign-in to one OpenBot.
pub struct Session {
    address: String,
    host: String,
    token_endpoint: String,
    revocation_endpoint: Option<String>,
    store: Store,
    live: Mutex<Live>,
}

struct Live {
    access: String,
    refresh: String,
    /// The sign-in family this session belongs to (#391, review 3.8): the root registered for its
    /// address when it was created. A rotation keeps it; Sair closes it and a new Entrar opens another.
    born_of: String,
    expires: Instant,
    /// When a refused access token last led to a refresh (`REFUSED_REFRESH_EVERY`).
    refreshed_after_refusal: Option<Instant>,
    ended: bool,
}

/// Never the tokens.
impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("address", &self.address)
            .finish_non_exhaustive()
    }
}

struct Granted {
    access: String,
    refresh: Option<String>,
    expires_in: u64,
}

enum Refused {
    /// The request never got an answer.
    Transport(String),
    /// The OpenBot answered no: its status and its OAuth error code.
    Answer { status: u16, error: String },
}

impl Refused {
    fn detail(&self, what: &str) -> String {
        match self {
            Refused::Transport(error) => format!("{what}: {error}"),
            Refused::Answer { status, error } => format!("{what} answered {status} {error}"),
        }
    }
}

/**
Sign in to the OpenBot at `address` in the person's browser.

`open` is handed the address to open, the system browser in the app. The wait ends when the browser
comes back with a code, when the person refuses, when `attempt` is cancelled, or after `wait`.
Returns once the code is exchanged, the OpenBot has answered `/api/runtime/info` with the new
token, and the refresh token is in `store`. The browser tab is answered only then, with the page
for how it ended (`Ending`).
*/
pub fn sign_in(
    address: &str,
    metadata: &Metadata,
    store: Store,
    attempt: &Attempt,
    wait: Duration,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<Session, Problem> {
    sign_in_with_provider(address, metadata, store, attempt, wait, None, open)
}

/// The two buttons the setup window offers. Anything else is not a hint to carry: the sign-in
/// page starts only a provider this server has configured, and the authorize request must keep
/// its normal shape for every other case.
pub fn provider_hint(value: Option<&str>) -> Option<&'static str> {
    match value {
        Some("google") => Some("google"),
        Some("microsoft") => Some("microsoft"),
        _ => None,
    }
}

/// The same sign-in, carrying the setup window's provider hint to the web sign-in page. The hint
/// is an extra query parameter on the authorization request; the server's OAuth endpoint ignores
/// it and passes it on to `/sign`, which starts that provider itself. The OAuth parameters, state
/// and PKCE are untouched.
pub fn sign_in_with_provider(
    address: &str,
    metadata: &Metadata,
    store: Store,
    attempt: &Attempt,
    wait: Duration,
    provider: Option<&str>,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<Session, Problem> {
    sign_in_asking(
        address,
        metadata,
        store,
        attempt,
        wait,
        &metadata.scopes,
        provider_hint(provider),
        None,
        open,
    )
}

/// The same sign-in, asking for exactly `scopes` instead of everything the metadata lists, and
/// proving the new token on `check_path` (#391).
pub fn sign_in_with_scopes(
    address: &str,
    metadata: &Metadata,
    store: Store,
    attempt: &Attempt,
    wait: Duration,
    scopes: &[String],
    check_path: &str,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<Session, Problem> {
    sign_in_asking(
        address,
        metadata,
        store,
        attempt,
        wait,
        scopes,
        None,
        Some(check_path),
        open,
    )
}

fn sign_in_asking(
    address: &str,
    metadata: &Metadata,
    store: Store,
    attempt: &Attempt,
    wait: Duration,
    scopes: &[String],
    provider: Option<&'static str>,
    check_path: Option<&str>,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<Session, Problem> {
    let host = host_of(address);
    let failed = |detail: String| Kind::SignInFailed.problem(&host, detail);
    // 127.0.0.1 only: the redirect names it, and nothing off this computer can reach it.
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .and_then(|listener| listener.set_nonblocking(true).map(|()| listener))
        .map_err(|error| failed(format!("could not listen for the browser: {error}")))?;
    let port = listener
        .local_addr()
        .map_err(|error| failed(error.to_string()))?
        .port();
    let redirect = format!("http://127.0.0.1:{port}{CALLBACK_PATH}");
    let verifier = random();
    let state = random();
    let challenge = pkce_challenge(&verifier);
    let scope = scopes.join(" ");
    let mut authorize = reqwest::Url::parse(&metadata.authorization_endpoint)
        .map_err(|error| failed(error.to_string()))?;
    authorize.query_pairs_mut().extend_pairs([
        ("response_type", "code"),
        ("client_id", CLIENT_ID),
        ("redirect_uri", redirect.as_str()),
        ("scope", scope.as_str()),
        ("state", state.as_str()),
        ("code_challenge", challenge.as_str()),
        ("code_challenge_method", "S256"),
    ]);
    if let Some(provider) = provider_hint(provider) {
        authorize
            .query_pairs_mut()
            .append_pair("provider", provider);
    }
    open(authorize.as_str())
        .map_err(|error| failed(format!("could not open the browser: {error}")))?;

    let (code, mut tab, lang) = wait_for_code(&listener, &state, address, attempt, wait, &host)?;
    drop(listener);

    // The browser's request is held while the code is exchanged and the OpenBot is asked whether
    // it lets the app in, so the tab says what the app is about to say, not "signed in" before
    // the app knows. That takes a moment; the browser shows it as loading.
    let signed_in = finish(
        address, &host, metadata, store, &code, &redirect, &verifier, check_path,
    );
    let ending = match &signed_in {
        Ok(_) => Ending::SignedIn,
        Err(problem) if kind_of(problem) == Some(Kind::AccessRefused) => Ending::NotLetIn,
        Err(_) => Ending::NotSignedIn,
    };
    answer_browser(&mut tab, address, "200 OK", ending, lang, true);
    signed_in
}

/// The rest of a sign-in once the browser is back with a code: the exchange, the check that the
/// OpenBot serves the app to the new sign-in, and the refresh token kept. Tokens the app will not
/// use are revoked.
fn finish(
    address: &str,
    host: &str,
    metadata: &Metadata,
    store: Store,
    code: &str,
    redirect: &str,
    verifier: &str,
    check_path: Option<&str>,
) -> Result<Session, Problem> {
    let host = host.to_owned();
    let failed = |detail: String| Kind::SignInFailed.problem(&host, detail);
    let granted = token_request(
        &metadata.token_endpoint,
        &[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", redirect),
            ("client_id", CLIENT_ID),
            ("code_verifier", verifier),
        ],
    )
    .map_err(|refused| match refused {
        Refused::Transport(_) => {
            Kind::Unreachable.problem(&host, refused.detail("the token exchange"))
        }
        Refused::Answer { .. } => failed(refused.detail("the token exchange")),
    })?;
    let Some(refresh) = granted.refresh else {
        return Err(Kind::TooOld.problem(&host, "the token exchange gave no refresh token"));
    };
    let born_of = join_family(&refresh_key(&store, address), &refresh);
    let session = Session {
        address: address.to_owned(),
        host: host.clone(),
        token_endpoint: metadata.token_endpoint.clone(),
        revocation_endpoint: metadata.revocation_endpoint.clone(),
        store,
        live: Mutex::new(Live {
            access: granted.access,
            born_of,
            refresh,
            expires: Instant::now() + Duration::from_secs(granted.expires_in),
            refreshed_after_refusal: None,
            ended: false,
        }),
    };
    // The route that proves the token is good for what it was asked for. A sign-in to a server
    // proves it on the app's screens; the account's narrow token is refused there by design, and
    // proves itself on the person's identity (#391, block 1).
    let proving = check_path.unwrap_or(SERVES_THE_APP_PATH);
    if let Err(problem) = session.proves(proving) {
        session.revoke();
        return Err(problem);
    }
    let kept = {
        let live = session.live.lock().unwrap();
        session.store.set(&session.address, &live.refresh)
    };
    if let Err(problem) = kept {
        session.revoke();
        return Err(problem);
    }
    log::info!("[connect] signed in to {host}");
    Ok(session)
}

/// The saved sign-in for `address`, made current: the stored refresh token exchanged for a new
/// access token. `session-ended` when there is none or the OpenBot no longer takes it.
pub fn resume(address: &str, metadata: &Metadata, store: Store) -> Result<Session, Problem> {
    let host = host_of(address);
    let Some(refresh) = store.get(address)? else {
        return Err(Kind::SessionEnded.problem(&host, "no sign-in is saved for this address"));
    };
    let born_of = join_family(&refresh_key(&store, address), &refresh);
    let session = Session {
        address: address.to_owned(),
        host,
        token_endpoint: metadata.token_endpoint.clone(),
        revocation_endpoint: metadata.revocation_endpoint.clone(),
        store,
        live: Mutex::new(Live {
            access: String::new(),
            born_of,
            refresh,
            // Already over, so the first use refreshes.
            expires: Instant::now(),
            refreshed_after_refusal: None,
            ended: false,
        }),
    };
    session.access()?;
    Ok(session)
}

impl Session {
    /// A session over the sign-in already on record, without spending it (#391, review 3.4): what
    /// two live sessions of one sign-in hold. A test only, which is why it is here.
    #[cfg(test)]
    fn for_test(address: &str, metadata: &Metadata, store: Store) -> Self {
        let refresh = store.get(address).unwrap().unwrap();
        // A session opened over a sign-in already in use belongs to its family: that is the whole
        // point of two live sessions of one sign-in (#391, review 3.4).
        let key = refresh_key(&store, address);
        let born_of = family_root(&key).unwrap_or(refresh.clone());
        join_family(&key, &born_of);
        Session {
            address: address.to_owned(),
            host: host_of(address),
            token_endpoint: metadata.token_endpoint.clone(),
            revocation_endpoint: metadata.revocation_endpoint.clone(),
            store,
            live: Mutex::new(Live {
                access: String::new(),
                born_of,
                refresh,
                expires: Instant::now(),
                refreshed_after_refusal: None,
                ended: false,
            }),
            }
    }

    /// The normalised address this is a sign-in to.
    pub fn address(&self) -> &str {
        &self.address
    }

    /// The address's host, as the sentences name it.
    pub fn host(&self) -> &str {
        &self.host
    }

    /// An access token good for at least the next minute, refreshed first when it is not.
    pub fn access(&self) -> Result<String, Problem> {
        self.current(None)
    }

    /// The OpenBot answered 401 to `used`: a newer access token, from a refresh unless another
    /// request already made one or one was made for a refusal moments ago.
    pub fn after_refused(&self, used: &str) -> Result<String, Problem> {
        self.current(Some(used))
    }

    fn ended(&self, detail: impl Into<String>) -> Problem {
        Kind::SessionEnded.problem(&self.host, detail)
    }

    fn current(&self, refused: Option<&str>) -> Result<String, Problem> {
        // The token in hand first: a valid one needs no turnstile at all (#391, review 3.6).
        if let Some(access) = self.usable(refused)? {
            return Ok(access);
        }
        // A refresh is a network call that spends the token it holds, so it takes the sign-in's
        // turnstile for its whole length. Sair takes the same one, which is what stops a token
        // written after the revocation (#391, review 3.4).
        let turnstile = RefreshGuard::hold(&refresh_key(&self.store, &self.address));
        // Whoever held it before may have rotated the token, and `resume` reads the store before it
        // takes the turnstile: re-read it, and use what is there now.
        let ours = {
            let stored = self.store.get(&self.address)?;
            let mut live = self.live.lock().unwrap();
            match stored {
                // The sign-in ended while this session waited: not a token to refresh, an ending.
                None => {
                    live.ended = true;
                    return Err(self.ended("the sign-in has ended"));
                }
                Some(now) if now != live.refresh => {
                    // A DIFFERENT sign-in under the same address: Sair here, Entrar again, and the
                    // store holds a fresh token this session never had. Adopting it would make an
                    // ended session spend somebody's new sign-in (#391, review 3.8) — the one
                    // exception is a refresh by another session of the SAME sign-in, which is what
                    // the turnstile prevents while it is held.
                    live.ended = true;
                    return Err(self.ended("the sign-in has ended"));
                }
                _ => {}
            }
            live.refresh.clone()
        };
        // The wait may have produced a usable access token: another session refreshed and this one
        // has not seen it (a reload of the same sign-in, say).
        if let Some(access) = self.usable(refused)? {
            drop(turnstile);
            return Ok(access);
        }
        let old = ours;
        let granted = token_request(
            &self.token_endpoint,
            &[
                ("grant_type", "refresh_token"),
                ("refresh_token", &old),
                ("client_id", CLIENT_ID),
            ],
        );
        let granted = match granted {
            Ok(granted) => granted,
            Err(Refused::Transport(error)) => {
                return Err(Kind::Unreachable.problem(&self.host, format!("the refresh: {error}")))
            }
            // The OpenBot could not answer: the sign-in may still be good.
            Err(Refused::Answer { status, error }) if status >= 500 => {
                return Err(Kind::Unreachable
                    .problem(&self.host, format!("the refresh answered {status} {error}")))
            }
            Err(answer) => {
                // Signed out elsewhere, removed, or expired. Only an ending when the token that
                // failed is STILL the one on record: if it was rotated meanwhile, the new one is
                // good and forgetting it would sign the person out.
                let still_ours = self.store.get(&self.address).ok().flatten() == Some(old.clone());
                if !still_ours {
                    return Err(Kind::Unreachable.problem(
                        &self.host,
                        format!("the refresh: {}", answer.detail("the refresh")),
                    ));
                }
                self.live.lock().unwrap().ended = true;
                if let Err(problem) = self.store.forget(&self.address) {
                    log::warn!(
                        "[connect] could not forget the ended sign-in: {}",
                        problem.detail.unwrap_or(problem.said)
                    );
                }
                log::info!("[connect] the sign-in to {} has ended", self.host);
                return Err(self.ended(answer.detail("the refresh")));
            }
        };
        // The new refresh token is kept before the old one is let go: the old one is already dead at
        // the OpenBot, and losing the new one here would lose the sign-in. Sair cannot be in the
        // middle of this: it waits on the same turnstile.
        let refresh = granted.refresh.unwrap_or(old);
        if let Err(problem) = self.store.set(&self.address, &refresh) {
            // Still signed in for as long as the app runs; the next launch asks again.
            log::warn!(
                "[connect] could not keep the refreshed sign-in: {}",
                problem.detail.unwrap_or(problem.said)
            );
        }
        let mut live = self.live.lock().unwrap();
        live.access = granted.access.clone();
        live.refresh = refresh;
        live.expires = Instant::now() + Duration::from_secs(granted.expires_in);
        if refused.is_some() {
            live.refreshed_after_refusal = Some(Instant::now());
        }
        Ok(granted.access)
    }

    /// The access token in hand, when it can be used as it is.
    fn usable(&self, refused: Option<&str>) -> Result<Option<String>, Problem> {
        let live = self.live.lock().unwrap();
        if live.ended {
            return Err(self.ended("the sign-in has ended"));
        }
        // The token in memory was issued for one rotation of this sign-in, and the store may hold a
        // newer one (#391, review 3.4): another session refreshed, and this access token was issued
        // with a refresh token that no longer exists. It is not "ended" — it is stale, and
        // `current` re-reads the store and refreshes with what is there. Only an empty store is an
        // ending (#391, review 3.8: Sair and a fresh Entrar leave a DIFFERENT sign-in).
        match self.store.get(&self.address)? {
            None => return Err(self.ended("the sign-in has ended")),
            // A token this session has not seen. If it descends from the one this session was born
            // of, another session of the SAME sign-in rotated it, and this access token is merely
            // stale: `current` re-reads and refreshes. If it is a different sign-in, this one is over
            // (#391, review 3.8) — and the family is what tells them apart, since rotations replace
            // the token and nothing keeps the old one.
            Some(stored) if stored != live.refresh => {
                match family_root(&refresh_key(&self.store, &self.address)) {
                    // Another session of the SAME sign-in rotated it: stale, not ended — `current`
                    // re-reads and refreshes with what is there.
                    Some(root) if root == live.born_of => return Ok(None),
                    // A different sign-in at this address: this one is over.
                    _ => return Err(self.ended("the sign-in has ended")),
                }
            }
            Some(_) => {}
        }
        let fresh = live.expires > Instant::now() + REFRESH_BEFORE_END;
        Ok(match refused {
            None => fresh.then(|| live.access.clone()),
            // Another request has replaced the refused one since.
            Some(used) if live.access != used => Some(live.access.clone()),
            Some(_) => live
                .refreshed_after_refusal
                .is_some_and(|at| at.elapsed() < REFUSED_REFRESH_EVERY)
                .then(|| live.access.clone()),
        })
    }

    /**
    Whether the OpenBot serves the app's screens to this sign-in: `GET /api/runtime/info` with
    the token.

    - 401 or 403: the person signed in, and that OpenBot does not let this sign-in in on the app's
      screens (`access-refused`). Updating OpenBot is not the way on, so it is not `too-old`.
    - 404: its release does not serve that address (`too-old`).
    - Anything else that is not a success: `sign-in-failed`.
    */
    pub(crate) fn serves_the_app(&self) -> Result<(), Problem> {
        self.proves(SERVES_THE_APP_PATH)
    }

    /// The same, on `path`: `/api/runtime/info` for a server, `/api/me` for the account (#391).
    pub(crate) fn proves(&self, path: &str) -> Result<(), Problem> {
        let access = self.live.lock().unwrap().access.clone();
        let answered = http()
            .map_err(|error| Kind::Unreachable.problem(&self.host, error))?
            .get(format!("{}{path}", self.address))
            .bearer_auth(access)
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .map_err(|error| Kind::Unreachable.problem(&self.host, transport(error)))?;
        let said = || format!("GET {path} answered {} to a new sign-in", answered.status());
        match answered.status().as_u16() {
            200..=299 => Ok(()),
            401 | 403 => Err(Kind::AccessRefused.problem(&self.host, said())),
            404 => Err(Kind::TooOld.problem(&self.host, said())),
            status => {
                Err(Kind::SignInFailed.problem(&self.host, format!("GET {path} answered {status}")))
            }
        }
    }

    /// Sign out: both tokens revoked at the OpenBot (RFC 7009), as far as it answers, then the
    /// sign-in forgotten on this computer whatever it answered.
    pub fn sign_out(&self) -> Result<(), Problem> {
        // The sign-in's turnstile, which a refresh in flight holds: after this, no refresh may put
        // the token back (#391, review 3.4).
        let _turnstile = RefreshGuard::hold(&refresh_key(&self.store, &self.address));
        self.revoke();
        self.live.lock().unwrap().ended = true;
        log::info!("[connect] signed out of {}", self.host);
        self.store.forget(&self.address)?;
        close_family(&refresh_key(&self.store, &self.address));
        Ok(())
    }

    /**
    Best effort: a token that could not be revoked ends by itself, the access token within the
    hour.

    The access token first. Revoking the refresh token also ends every access token issued with
    it (RFC 7009 §2.1; OpenBot deletes them), and OpenBot answers 400 `invalid_request` to the
    revocation of a token it no longer has, so the other order always failed on the second one.
    */
    fn revoke(&self) {
        let Some(endpoint) = &self.revocation_endpoint else {
            return;
        };
        let (access, refresh) = {
            let live = self.live.lock().unwrap();
            (live.access.clone(), live.refresh.clone())
        };
        let mut answered = true;
        for (token, hint) in [(access, "access_token"), (refresh, "refresh_token")] {
            if token.is_empty() {
                continue;
            }
            if let Err(error) = revoke_token(endpoint, &token, hint) {
                answered = false;
                log::warn!(
                    "[connect] could not revoke the {hint} at {}: {error}",
                    self.host
                );
            }
        }
        // The host only: never a token.
        if answered {
            log::info!("[connect] revoked the sign-in at {}", self.host);
        }
    }
}

/// Revoke a saved sign-in with no session around it: the stored refresh token, when the OpenBot
/// can be asked, and then forgotten either way.
pub fn sign_out_saved(
    address: &str,
    metadata: Option<&Metadata>,
    store: &Store,
) -> Result<(), Problem> {
    // The sign-in's turnstile, which a refresh in flight holds: a revocation must not be undone by
    // a refresh that writes the token back after it (#391, review 3.4).
    let _turnstile = RefreshGuard::hold(&refresh_key(store, address));
    if let (Some(endpoint), Ok(Some(refresh))) = (
        metadata.and_then(|metadata| metadata.revocation_endpoint.as_deref()),
        store.get(address),
    ) {
        match revoke_token(endpoint, &refresh, "refresh_token") {
            Ok(()) => log::info!("[connect] revoked the sign-in at {}", host_of(address)),
            Err(error) => log::warn!(
                "[connect] could not revoke the saved sign-in at {}: {error}",
                host_of(address)
            ),
        }
    }
    store.forget(address)?;
    // The family is closed: the next Entrar at this address is a different sign-in.
    close_family(&refresh_key(store, address));
    Ok(())
}

/// One revocation (RFC 7009): form-encoded, `client_id` in the body as a public client sends it.
/// A failure says the status and the OAuth error code, and nothing the request carried.
fn revoke_token(endpoint: &str, token: &str, hint: &str) -> Result<(), String> {
    let answered = http()?
        .post(endpoint)
        .header(reqwest::header::ACCEPT, "application/json")
        .form(&[
            ("token", token),
            ("token_type_hint", hint),
            ("client_id", CLIENT_ID),
        ])
        .send()
        .map_err(transport)?;
    let status = answered.status();
    if status.is_success() {
        return Ok(());
    }
    let body: serde_json::Value = answered.json().unwrap_or(serde_json::Value::Null);
    // The error code only, and only its own characters: a description may quote what was sent.
    let code: String = body
        .get("error")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(64)
        .collect();
    Err(if code.is_empty() {
        format!("it answered {status}")
    } else {
        format!("it answered {status} {code}")
    })
}

/// One request to the token endpoint: form-encoded, with the client's id in the body.
fn token_request(endpoint: &str, form: &[(&str, &str)]) -> Result<Granted, Refused> {
    let answered = http()
        .map_err(Refused::Transport)?
        .post(endpoint)
        .header(reqwest::header::ACCEPT, "application/json")
        .form(form)
        .send()
        .map_err(|error| Refused::Transport(transport(error)))?;
    let status = answered.status();
    let body: serde_json::Value = answered.json().unwrap_or(serde_json::Value::Null);
    let text = |name: &str| {
        body.get(name)
            .and_then(serde_json::Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    };
    if !status.is_success() {
        return Err(Refused::Answer {
            status: status.as_u16(),
            // The error code only (RFC 6749 §5.2): a description may quote what was sent.
            error: text("error").unwrap_or_else(|| "with no error code".into()),
        });
    }
    let Some(access) = text("access_token") else {
        return Err(Refused::Answer {
            status: status.as_u16(),
            error: "with no access token".into(),
        });
    };
    Ok(Granted {
        access,
        refresh: text("refresh_token"),
        expires_in: body
            .get("expires_in")
            .and_then(serde_json::Value::as_u64)
            .filter(|seconds| *seconds > 0)
            .unwrap_or(3600),
    })
}

/// Wait for the browser to come back to the listener with this sign-in's code. The code comes
/// with the browser's request, still unanswered: the tab's page is chosen once the app knows how
/// the sign-in ended.
fn wait_for_code(
    listener: &TcpListener,
    state: &str,
    address: &str,
    attempt: &Attempt,
    wait: Duration,
    host: &str,
) -> Result<(String, TcpStream, Lang), Problem> {
    let deadline = Instant::now() + wait;
    loop {
        if attempt.cancelled() {
            return Err(Kind::SignInCancelled.problem(host, "cancelled in the app"));
        }
        if Instant::now() >= deadline {
            return Err(
                Kind::SignInCancelled.problem(host, "the browser did not come back in time")
            );
        }
        match listener.accept() {
            Ok((mut stream, _)) => match callback(&mut stream, state, address) {
                Callback::Code(code, lang) => return Ok((code, stream, lang)),
                Callback::Refused(error) if error == "access_denied" => {
                    return Err(Kind::SignInCancelled.problem(host, "consent was not given"))
                }
                Callback::Refused(error) => {
                    return Err(Kind::SignInFailed
                        .problem(host, format!("the sign-in came back with {error}")))
                }
                // Not this sign-in's answer. Whoever sent it does not get to end the wait.
                Callback::NotOurs => {}
            },
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(error) => {
                return Err(Kind::SignInFailed
                    .problem(host, format!("could not hear from the browser: {error}")))
            }
        }
    }
}

enum Callback {
    /// This sign-in's code, and the language its browser asked for. The browser's request is not
    /// answered yet.
    Code(String, Lang),
    /// The OpenBot sent the browser back with an OAuth error code.
    Refused(String),
    NotOurs,
}

/// Read one request to the listener, and answer the browser tab unless it brought this sign-in's
/// code (`sign_in` answers that one). `address` is the server this sign-in is to: the tab is only
/// sent to the official site when that is the official account and the sign-in finished (#442).
fn callback(stream: &mut TcpStream, state: &str, address: &str) -> Callback {
    let Ok(request) = read_head(stream, Duration::from_secs(2)) else {
        return Callback::NotOurs;
    };
    let lang = Lang::from_head(&request);
    let mut parts = request.lines().next().unwrap_or("").split_whitespace();
    let (method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    let parsed = reqwest::Url::parse(&format!("http://127.0.0.1{target}")).ok();
    let Some(parsed) = parsed.filter(|url| method == "GET" && url.path() == CALLBACK_PATH) else {
        answer_browser(
            stream,
            address,
            "404 Not Found",
            Ending::NotSignedIn,
            lang,
            false,
        );
        return Callback::NotOurs;
    };
    let query: std::collections::HashMap<_, _> = parsed.query_pairs().into_owned().collect();
    if query.get("state").map(String::as_str) != Some(state) {
        // A state that is not this sign-in's stays here, whatever the address: it must never reach
        // an official page as if a sign-in had happened (#442).
        answer_browser(
            stream,
            address,
            "400 Bad Request",
            Ending::NotSignedIn,
            lang,
            false,
        );
        return Callback::NotOurs;
    }
    if let Some(error) = query.get("error") {
        answer_browser(stream, address, "200 OK", Ending::NotSignedIn, lang, true);
        // Only the code's own characters: it goes into the log.
        return Callback::Refused(
            error
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
                .take(64)
                .collect(),
        );
    }
    match query.get("code").filter(|code| !code.is_empty()) {
        Some(code) => Callback::Code(code.clone(), lang),
        None => {
            answer_browser(
                stream,
                address,
                "400 Bad Request",
                Ending::NotSignedIn,
                lang,
                false,
            );
            Callback::NotOurs
        }
    }
}

/// Read the request's whole head, the request line and the headers, as far as the blank line that
/// ends them, so the page can answer in the language the browser asked for. The same limits as the
/// provider callbacks: a few seconds, a few kilobytes.
fn read_head(stream: &mut TcpStream, timeout: Duration) -> std::io::Result<String> {
    use std::io::Read;
    // Winsock accept inherits the listener's nonblocking mode; a timeout does not clear it.
    stream.set_nonblocking(false)?;
    let deadline = Instant::now() + timeout;
    let mut bytes = [0; 8192];
    let mut length = 0;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "Sign-in callback timed out.",
            ));
        }
        stream.set_read_timeout(Some(remaining))?;
        let count = stream.read(&mut bytes[length..])?;
        if count == 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "Incomplete sign-in callback.",
            ));
        }
        length += count;
        let head = &bytes[..length];
        if let Some(end) = head.windows(4).position(|window| window == b"\r\n\r\n") {
            return Ok(String::from_utf8_lossy(&head[..end]).into_owned());
        }
        if length == bytes.len() {
            // A head this large is not a browser's: answer with the part that holds the request line.
            return Ok(String::from_utf8_lossy(head).into_owned());
        }
    }
}

/// The words of the page for how the sign-in ended: its heading and its sentence.
fn words(ending: Ending, lang: Lang) -> (&'static str, &'static str) {
    match (ending, lang) {
        (Ending::SignedIn, Lang::En) => (SIGNED_IN_HEADING, SIGNED_IN_PAGE),
        (Ending::SignedIn, Lang::Pt) => (SIGNED_IN_HEADING_PT, SIGNED_IN_PAGE_PT),
        (Ending::NotLetIn, Lang::En) => (NOT_LET_IN_HEADING, NOT_LET_IN_PAGE),
        (Ending::NotLetIn, Lang::Pt) => (NOT_LET_IN_HEADING_PT, NOT_LET_IN_PAGE_PT),
        (Ending::NotSignedIn, Lang::En) => (NOT_SIGNED_IN_HEADING, NOT_SIGNED_IN_PAGE),
        (Ending::NotSignedIn, Lang::Pt) => (NOT_SIGNED_IN_HEADING_PT, NOT_SIGNED_IN_PAGE_PT),
    }
}

/// The browser tab's page for how the sign-in ended, in English (`end_page_in`).
pub fn end_page_for(ending: Ending) -> String {
    end_page_in(ending, Lang::En)
}

/// The browser tab's page for how the sign-in ended, in the browser's language.
pub fn end_page_in(ending: Ending, lang: Lang) -> String {
    let (heading, sentence) = words(ending, lang);
    end_page(ending, lang, heading, sentence)
}

/**
The styles of the tab's page, inline: it is served by this app from 127.0.0.1 and loads nothing.
The same look as the page where the person allowed the app (`server/src/auth/consent-page.ts`): a
card on a soft ground, the app's own icon with a badge for how it ended, Turno's violet. Light and
dark follow the system. Inter when the computer has it, the system's own face otherwise: a font is a
file, and this page fetches none.
*/
const END_PAGE_STYLE: &str = r#"
:root {
  --bg: #f6f5fb; --card: #fff; --line: #e6e3f0; --text: #17151f; --muted: #6a667a;
  --brand: #6d5ae6; --ok: #16a34a; --warn: #d97706; --bad: #dc2626; --ground: #f6f5fb;
  --shadow: 0 12px 40px rgba(24, 16, 64, .08);
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #100f17; --card: #1a1825; --line: #2b2839; --text: #f1f0f7; --muted: #a29fb5;
    --brand: #8b7cf6; --ok: #22c55e; --warn: #f59e0b; --bad: #f87171; --ground: #1a1825;
    --shadow: 0 12px 40px rgba(0, 0, 0, .45);
    color-scheme: dark;
  }
}
* { box-sizing: border-box; }
html, body { height: 100%; }
body {
  margin: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 24px;
  padding: 24px 16px;
  background: var(--bg);
  color: var(--text);
  font-family: "Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 15px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}
.brand { font-size: 24px; font-weight: 600; letter-spacing: -0.04em; }
.brand i { display: inline-block; width: 8px; height: 8px; margin-left: 2px; border-radius: 50%; background: var(--brand); }
main {
  width: 100%;
  max-width: 26rem;
  padding: 40px 32px 36px;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 20px;
  box-shadow: var(--shadow);
  text-align: center;
}
.mark { position: relative; width: 72px; height: 72px; margin: 0 auto 22px; }
.app { width: 72px; height: 72px; display: block; border-radius: 18px; box-shadow: 0 4px 14px rgba(24, 16, 64, .22); }
.badge {
  position: absolute;
  right: -8px;
  bottom: -8px;
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  color: #fff;
  border: 3px solid var(--card);
}
.badge svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
.signed-in .badge { background: var(--ok); }
.not-let-in .badge { background: var(--warn); }
.not-signed-in .badge { background: var(--bad); }
h1 {
  margin: 0 0 8px;
  font-size: 1.5rem;
  line-height: 1.25;
  font-weight: 600;
  letter-spacing: -0.02em;
}
p {
  margin: 0;
  color: var(--muted);
}
@media (prefers-reduced-motion: no-preference) {
  main { animation: rise .4s ease-out both; }
  .badge { animation: pop .45s .15s cubic-bezier(.2, 1.4, .4, 1) both; }
  @keyframes rise { from { opacity: 0; transform: translateY(8px); } }
  @keyframes pop { from { opacity: 0; transform: scale(.4); } }
}
"#;

/// The app's own icon (the one in About), inline: this page loads nothing.
const END_PAGE_ICON: &str = r##"<svg class="app" viewBox="0 0 1024 1024" fill="none" aria-hidden="true"><defs><linearGradient id="ground" x1="512" y1="0" x2="512" y2="1024" gradientUnits="userSpaceOnUse"><stop stop-color="#3a4150"/><stop offset="0.55" stop-color="#272c39"/><stop offset="1" stop-color="#1d212c"/></linearGradient></defs><rect width="1024" height="1024" rx="228" fill="url(#ground)"/><circle cx="512" cy="512" r="378.2" stroke="#f2f5fb" stroke-width="44.6"/><circle cx="350.8" cy="394.2" r="54.6" fill="#a99cff"/><circle cx="512" cy="394.2" r="54.6" fill="#a99cff"/><path d="M350.8 555.4 H536.8 M443.8 524.4 V648.4 C443.8 735.2 487.2 747.6 561.6 747.6 C611.2 750.1 642.2 716.6 660.8 673.2" stroke="#f2f5fb" stroke-width="59.5" stroke-linecap="round" stroke-linejoin="round"/></svg>"##;

/// The badge on the icon: a check when it worked, a mark when it did not.
fn end_page_badge(ending: Ending) -> &'static str {
    match ending {
        Ending::SignedIn => r#"<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>"#,
        Ending::NotLetIn => r#"<svg viewBox="0 0 24 24"><path d="M12 6v7M12 18v.01"/></svg>"#,
        Ending::NotSignedIn => r#"<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>"#,
    }
}

/// The tab's page: Turno's icon with a badge on a card, a heading, and a sentence. No script,
/// and nothing loaded from anywhere (`END_PAGE_STYLE`, `END_PAGE_POLICY`).
pub fn end_page(ending: Ending, lang: Lang, heading: &str, sentence: &str) -> String {
    let code = match lang {
        Lang::En => "en",
        Lang::Pt => "pt-BR",
    };
    let kind = match ending {
        Ending::SignedIn => "signed-in",
        Ending::NotLetIn => "not-let-in",
        Ending::NotSignedIn => "not-signed-in",
    };
    format!(
        "<!doctype html><html lang=\"{code}\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <meta name=\"color-scheme\" content=\"light dark\"><title>Turno</title>\
         <style>{END_PAGE_STYLE}</style></head><body>\
         <div class=\"brand\">turno<i></i></div>\
         <main class=\"{kind}\"><div class=\"mark\">{END_PAGE_ICON}\
         <span class=\"badge\">{badge}</span></div>\
         <h1>{heading}</h1><p>{sentence}</p></main></body></html>",
        badge = end_page_badge(ending),
    )
}

/// Answer the browser tab with its page, which loads nothing (`END_PAGE_POLICY`).
fn page(stream: &mut TcpStream, status: &str, ending: Ending, lang: Lang) {
    let body = end_page_in(ending, lang);
    // A tab closed meanwhile does not hold the app up.
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let _ = stream.write_all(
        format!(
            "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
             Content-Security-Policy: {END_PAGE_POLICY}\r\n\
             Cache-Control: no-store\r\n\
             Referrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .as_bytes(),
    );
    let _ = stream.flush();
}

/// The account the app signs in to on this computer, by its constant address. #442 compares the
/// address a sign-in is for against it, whole.
pub const OFFICIAL_ACCOUNT: &str = "https://app.turnoagents.com";

/// The official account's site, where its own pages answer a finished sign-in (#442). A constant:
/// whatever a server or a page says, the tab is only ever sent here.
pub const OFFICIAL_ACCOUNT_PAGES: &str = "https://turnoagents.com";

/// The official page for a finished sign-in: one per ending, and one per language. Fixed, with no
/// query, no code, no state and nothing about the person.
pub fn official_page(ending: Ending, lang: Lang) -> String {
    let landing = match ending {
        Ending::SignedIn => "signed-in",
        Ending::NotLetIn => "not-let-in",
        Ending::NotSignedIn => "not-signed-in",
    };
    match lang {
        Lang::En => format!("{OFFICIAL_ACCOUNT_PAGES}/en/login-app/{landing}"),
        Lang::Pt => format!("{OFFICIAL_ACCOUNT_PAGES}/login-app/{landing}"),
    }
}

/// Answer the browser tab: the official page when this is the official account and the sign-in
/// FINISHED, and this app's own page otherwise.
///
/// The official account is the one app.turnoagents.com, whose pages are published for exactly
/// this. Any other server is somebody's Turno, and its person is sent nowhere: the tab stays on
/// this computer's page, which loads nothing and names nobody (#442, `OFFICIAL_ACCOUNT`).
///
/// `finished` is false for a callback that is not this sign-in's (a wrong `state`, another path,
/// no code): those are never sent to the official site, which would report a sign-in that did not
/// happen.
fn answer_browser(
    stream: &mut TcpStream,
    address: &str,
    status: &str,
    ending: Ending,
    lang: Lang,
    finished: bool,
) {
    if !finished || !is_official_account(address) {
        return page(stream, status, ending, lang);
    }
    redirect_to_official(stream, ending, lang);
}

/// `303 See Other` to the fixed official page. With no body and nothing of the request in it.
fn redirect_to_official(stream: &mut TcpStream, ending: Ending, lang: Lang) {
    let location = official_page(ending, lang);
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let _ = stream.write_all(
        format!(
            "HTTP/1.1 303 See Other\r\nLocation: {location}\r\nContent-Length: 0\r\n\
             Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n"
        )
        .as_bytes(),
    );
    let _ = stream.flush();
}

/// Whether `address` is the official Turno account, and only that: the same string, with the
/// scheme and the host as the constant has them, and no port or path of its own.
fn is_official_account(address: &str) -> bool {
    let Some(official) = reqwest::Url::parse(OFFICIAL_ACCOUNT).ok() else {
        return false;
    };
    let Ok(actual) = reqwest::Url::parse(address) else {
        return false;
    };
    actual.scheme() == official.scheme()
        && actual.host_str() == official.host_str()
        && actual.port_or_known_default() == official.port_or_known_default()
        && actual.path() == "/"
        && actual.query().is_none()
        && actual.fragment().is_none()
        && actual.username().is_empty()
        && actual.password().is_none()
}

#[cfg(test)]
mod tests {
    use super::super::credentials::in_memory;
    use super::super::fake_openbot::{Browser, FakeOpenBot, Shape};
    use super::super::kind_of;
    use super::*;
    use std::sync::Arc;

    fn check(openbot: &FakeOpenBot) -> (String, Metadata) {
        super::super::address::check(&openbot.address()).unwrap()
    }

    /// The whole sign-in, as a person does it: the browser goes to the OpenBot, they approve,
    /// the tab says they are signed in, and the app holds a sign-in that OpenBot honours.
    #[test]
    fn a_full_sign_in_ends_with_a_session_and_the_refresh_token_in_the_store() {
        let _ports = crate::test_support::hold_ports();
        let openbot = FakeOpenBot::start(Shape::Current);
        let (address, metadata) = check(&openbot);
        let store = in_memory();
        let browser = Browser::approves();
        let session = sign_in(
            &address,
            &metadata,
            store.clone(),
            &Attempt::default(),
            Duration::from_secs(20),
            browser.opener(),
        )
        .unwrap();

        // What the browser was sent to ask for.
        let asked = browser.asked();
        assert_eq!(asked["client_id"], "openbot-desktop-oauth");
        assert_eq!(asked["response_type"], "code");
        assert_eq!(asked["code_challenge_method"], "S256");
        assert!(asked["state"].len() >= 32);
        let redirect = reqwest::Url::parse(&asked["redirect_uri"]).unwrap();
        assert_eq!(redirect.host_str(), Some("127.0.0.1"));
        assert_eq!(redirect.path(), "/callback");
        assert!(redirect.port().is_some());
        let scopes: Vec<&str> = asked["scope"].split(' ').collect();
        assert_eq!(scopes, metadata.scopes);
        assert!(scopes.contains(&"offline_access"));
        // What the tab said, on a page that may load nothing but its own styles.
        let tab = browser.tab();
        assert!(tab.contains(SIGNED_IN_PAGE), "{tab}");
        assert!(
            tab.contains(&format!("<h1>{SIGNED_IN_HEADING}</h1>")),
            "{tab}"
        );
        assert!(
            tab.contains(&format!(
                "\r\nContent-Security-Policy: {END_PAGE_POLICY}\r\n"
            )),
            "{tab}"
        );

        // The access token is one that OpenBot honours, and only the refresh token is stored.
        let access = session.access().unwrap();
        assert!(access.starts_with("oba_"));
        assert!(openbot.honours(&access));
        let stored = store.get(&address).unwrap().unwrap();
        assert!(stored.starts_with("obr_"));
        assert_ne!(stored, access);
        // The exchange was form-encoded with the client's id in the body, and no secret.
        let exchange = openbot.token_requests().remove(0);
        assert_eq!(exchange["grant_type"], "authorization_code");
        assert_eq!(exchange["client_id"], "openbot-desktop-oauth");
        assert_eq!(exchange["redirect_uri"], asked["redirect_uri"]);
        assert!(!exchange.contains_key("client_secret"));
    }

    /// The setup window's provider hint rides to the authorization request only for the two
    /// providers it offers. No hint, or another value, leaves the OAuth request as it was.
    #[test]
    fn a_provider_hint_rides_to_the_authorize_url_only_for_google_and_microsoft() {
        let _ports = crate::test_support::hold_ports();
        let openbot = FakeOpenBot::start(Shape::Current);
        let (address, metadata) = check(&openbot);
        assert_eq!(provider_hint(None), None);
        assert_eq!(provider_hint(Some("google")), Some("google"));
        assert_eq!(provider_hint(Some("microsoft")), Some("microsoft"));
        for wrong in ["okta", "Google", "", "github", "google "] {
            assert_eq!(provider_hint(Some(wrong)), None, "{wrong:?}");
        }
        for (hint, expected) in [
            (Some("google"), Some("google")),
            (Some("microsoft"), Some("microsoft")),
            (None, None),
            (Some("okta"), None),
        ] {
            let browser = Browser::approves();
            sign_in_with_provider(
                &address,
                &metadata,
                in_memory(),
                &Attempt::default(),
                Duration::from_secs(20),
                hint,
                browser.opener(),
            )
            .unwrap();
            assert_eq!(
                browser.asked().get("provider").map(String::as_str),
                expected,
                "{hint:?}"
            );
        }
    }

    /// A request to the listener with another `state` is not this sign-in's answer: it is refused,
    /// no code is exchanged for it, and the real answer still completes the sign-in.
    #[test]
    fn a_callback_with_the_wrong_state_is_refused_and_exchanges_nothing() {
        let _ports = crate::test_support::hold_ports();
        let openbot = FakeOpenBot::start(Shape::Current);
        let (address, metadata) = check(&openbot);
        let browser = Browser::forges_state_first();
        let session = sign_in(
            &address,
            &metadata,
            in_memory(),
            &Attempt::default(),
            Duration::from_secs(20),
            browser.opener(),
        )
        .unwrap();
        let forged = browser.forged_answer();
        assert!(forged.starts_with("HTTP/1.1 400"), "{forged}");
        assert!(forged.contains(NOT_SIGNED_IN_PAGE), "{forged}");
        // One exchange, for the real code; the forged one never reached the token endpoint.
        assert_eq!(openbot.token_requests().len(), 1);
        assert!(openbot.honours(&session.access().unwrap()));
    }

    /// The tab's pages are OpenBot's: its orb and name on a card, in light and dark as the
    /// system is, saying what happened and what to do next. Served by this app from
    /// 127.0.0.1, so everything is inline: no script, no stylesheet, font or image from anywhere.
    #[test]
    fn the_tabs_pages_look_like_openbot_and_load_nothing_from_anywhere() {
        for (ending, heading, sentence) in [
            (Ending::SignedIn, SIGNED_IN_HEADING, SIGNED_IN_PAGE),
            (Ending::NotLetIn, NOT_LET_IN_HEADING, NOT_LET_IN_PAGE),
            (
                Ending::NotSignedIn,
                NOT_SIGNED_IN_HEADING,
                NOT_SIGNED_IN_PAGE,
            ),
        ] {
            let html = end_page_for(ending);
            assert!(html.starts_with("<!doctype html>"), "{html}");
            assert!(html.contains(&format!("<h1>{heading}</h1>")), "{html}");
            assert!(html.contains(&format!("<p>{sentence}</p>")), "{html}");
            if ending != Ending::NotLetIn {
                assert!(sentence.contains("Go back to the Turno app"), "{sentence}");
            }
            assert!(!heading.contains('\u{2014}') && !sentence.contains('\u{2014}'));
            assert!(html.contains("<title>Turno</title>"), "{html}");
            assert!(html.contains("class=\"app\""), "{html}");
            assert!(html.contains("class=\"badge\""), "{html}");
            assert!(!html.contains("orb"), "{html}");
            assert!(
                html.contains("@media (prefers-color-scheme: dark)"),
                "{html}"
            );
            // The icon's gradient is the page's own (`url(#...)`); no other `url(` is allowed.
            let local = html.replace("url(#", "");
            for outside in [
                "<script", "src=", "href=", "url(", "@import", "http:", "https:", "<link",
            ] {
                assert!(!local.contains(outside), "{outside} in {html}");
            }
        }
    }

    /// The page answers in the language the browser asked for: Portuguese when it prefers it,
    /// English otherwise and when it says nothing, with the same look and nothing loaded.
    #[test]
    fn the_tabs_page_answers_in_the_browsers_language() {
        let head = |value: &str| {
            format!("GET /callback HTTP/1.1\r\nHost: 127.0.0.1\r\nAccept-Language: {value}")
        };
        assert_eq!(Lang::from_head(&head("pt-BR,pt;q=0.9,en;q=0.8")), Lang::Pt);
        assert_eq!(Lang::from_head(&head("en-US,en;q=0.9,pt;q=0.5")), Lang::En);
        assert_eq!(Lang::from_head(&head("fr-FR")), Lang::En);
        assert_eq!(
            Lang::from_head("GET /callback HTTP/1.1\r\nHost: 127.0.0.1"),
            Lang::En
        );
        assert_eq!(
            Lang::from_head("GET /callback HTTP/1.1\r\naccept-language: PT"),
            Lang::Pt
        );

        for (ending, heading, sentence) in [
            (Ending::SignedIn, SIGNED_IN_HEADING_PT, SIGNED_IN_PAGE_PT),
            (Ending::NotLetIn, NOT_LET_IN_HEADING_PT, NOT_LET_IN_PAGE_PT),
            (
                Ending::NotSignedIn,
                NOT_SIGNED_IN_HEADING_PT,
                NOT_SIGNED_IN_PAGE_PT,
            ),
        ] {
            let html = end_page_in(ending, Lang::Pt);
            assert!(html.contains("<html lang=\"pt-BR\">"), "{html}");
            assert!(html.contains(&format!("<h1>{heading}</h1>")), "{html}");
            assert!(html.contains(&format!("<p>{sentence}</p>")), "{html}");
            assert!(!html.contains("Go back to"), "{html}");
            assert!(!heading.contains('\u{2014}') && !sentence.contains('\u{2014}'));
        }
        assert_eq!(SIGNED_IN_HEADING_PT, "Pronto, você entrou");
        assert_eq!(SIGNED_IN_PAGE_PT, "Volte ao Turno. Pode fechar esta aba.");
    }

    /// Writes the tab's pages, exactly as `page` serves them, under the build folder
    /// (`target/end-pages`) for a look in a browser. Run on purpose: `--ignored`.
    #[test]
    #[ignore]
    fn write_the_tabs_pages_for_a_look() {
        let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target/end-pages");
        std::fs::create_dir_all(&folder).unwrap();
        for (name, ending) in [
            ("signed-in.html", Ending::SignedIn),
            ("not-let-in.html", Ending::NotLetIn),
            ("not-signed-in.html", Ending::NotSignedIn),
        ] {
            std::fs::write(folder.join(name), end_page_for(ending)).unwrap();
            std::fs::write(
                folder.join(name.replace(".html", "-pt.html")),
                end_page_in(ending, Lang::Pt),
            )
            .unwrap();
        }
    }

    #[test]
    fn consent_denied_reads_as_a_sign_in_that_did_not_finish() {
        let _ports = crate::test_support::hold_ports();
        let openbot = FakeOpenBot::start(Shape::Current);
        let (address, metadata) = check(&openbot);
        let store = in_memory();
        let browser = Browser::denies();
        let problem = sign_in(
            &address,
            &metadata,
            store.clone(),
            &Attempt::default(),
            Duration::from_secs(20),
            browser.opener(),
        )
        .expect_err("consent was denied");
        assert_eq!(kind_of(&problem), Some(Kind::SignInCancelled));
        assert_eq!(
            problem.said,
            "Sign-in didn't finish. Try again when you're ready."
        );
        assert!(browser.tab().contains(NOT_SIGNED_IN_PAGE));
        assert_eq!(openbot.token_requests().len(), 0);
        assert_eq!(store.get(&address).unwrap(), None);
    }

    #[test]
    fn cancel_and_a_browser_that_never_comes_back_both_end_the_wait() {
        let _ports = crate::test_support::hold_ports();
        let openbot = FakeOpenBot::start(Shape::Current);
        let (address, metadata) = check(&openbot);
        // Cancel, while the browser is open and nothing has come back.
        let attempt = Arc::new(Attempt::default());
        let cancelling = attempt.clone();
        let started = Instant::now();
        let problem = sign_in(
            &address,
            &metadata,
            in_memory(),
            &attempt,
            Duration::from_secs(30),
            move |_| {
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(200));
                    cancelling.cancel();
                });
                Ok(())
            },
        )
        .expect_err("cancelled");
        assert_eq!(kind_of(&problem), Some(Kind::SignInCancelled));
        assert!(started.elapsed() < Duration::from_secs(10));

        // The wait running out, here after a moment in place of ten minutes.
        let problem = sign_in(
            &address,
            &metadata,
            in_memory(),
            &Attempt::default(),
            Duration::from_millis(300),
            |_| Ok(()),
        )
        .expect_err("timed out");
        assert_eq!(kind_of(&problem), Some(Kind::SignInCancelled));
        assert_eq!(WAIT, Duration::from_secs(600));
    }

    /// The OpenBot signs the person in, and then the app's first call with the new token
    /// (`/api/runtime/info`) is refused. 401 and 403 are that OpenBot not letting this sign-in
    /// in: the person is told so, with who to ask. Only 404, an address its release does not serve,
    /// is a release this app cannot connect to. Either way the browser tab says the same as the
    /// app, both tokens are revoked while they still work, and nothing is kept.
    #[test]
    fn a_new_sign_in_refused_on_the_first_call_says_why_in_the_app_and_the_tab() {
        let _ports = crate::test_support::hold_ports();
        for (status, kind, ending) in [
            (401, Kind::AccessRefused, Ending::NotLetIn),
            (403, Kind::AccessRefused, Ending::NotLetIn),
            (404, Kind::TooOld, Ending::NotSignedIn),
        ] {
            let openbot = FakeOpenBot::start(Shape::InfoAnswers(status));
            let (address, metadata) = check(&openbot);
            let store = in_memory();
            let browser = Browser::approves();
            let problem = sign_in(
                &address,
                &metadata,
                store.clone(),
                &Attempt::default(),
                Duration::from_secs(20),
                browser.opener(),
            )
            .expect_err("refused");
            assert_eq!(kind_of(&problem), Some(kind), "{status}");
            assert_eq!(problem.said, kind.said(&host_of(&address)), "{status}");
            assert!(
                problem
                    .detail
                    .as_deref()
                    .is_some_and(|detail| detail.contains(&status.to_string())),
                "{status}: {:?}",
                problem.detail
            );

            // The tab was answered once the app knew, and says what the app says.
            let tab = browser.tab();
            assert!(tab.starts_with("HTTP/1.1 200"), "{tab}");
            assert!(tab.contains(&end_page_for(ending)), "{status}: {tab}");
            assert!(!tab.contains(SIGNED_IN_HEADING), "{status}: {tab}");

            assert_eq!(store.get(&address).unwrap(), None);
            assert_eq!(openbot.live_tokens(), 0, "the unused sign-in was revoked");
            assert_eq!(
                openbot.revoke_ended(),
                [true, true],
                "{status}: each revocation ended a token that still worked"
            );
        }
    }

    /// Sign-out against an OpenBot whose revocation fails: the failure is only logged, and the
    /// sign-in is still forgotten on this computer.
    #[test]
    fn sign_out_forgets_the_sign_in_when_the_openbot_cannot_revoke_it() {
        let _ports = crate::test_support::hold_ports();
        let openbot = FakeOpenBot::start(Shape::RevokeBroken);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        assert!(store.get(&openbot.address()).unwrap().is_some());
        session.sign_out().unwrap();
        assert_eq!(openbot.revoke_requests().len(), 2);
        assert_eq!(store.get(&openbot.address()).unwrap(), None);
        assert!(session.access().is_err());
    }

    /// The fake checks S256 as the real one does: a code presented with another verifier is
    /// refused and burns, so the exchange that follows with the right one fails too.
    #[test]
    fn the_fake_openbot_really_checks_the_verifier_and_burns_the_code() {
        let _ports = crate::test_support::hold_ports();
        let openbot = FakeOpenBot::start(Shape::Current);
        let (_, metadata) = check(&openbot);
        let verifier = random();
        let redirect = "http://127.0.0.1:49152/callback";
        let code = openbot.issue_code(&pkce_challenge(&verifier), redirect);
        let exchange = |verifier: &str, redirect: &str| {
            token_request(
                &metadata.token_endpoint,
                &[
                    ("grant_type", "authorization_code"),
                    ("code", &code),
                    ("redirect_uri", redirect),
                    ("client_id", CLIENT_ID),
                    ("code_verifier", verifier),
                ],
            )
        };
        let refused = |result: Result<Granted, Refused>| match result {
            Err(Refused::Answer { status, error }) => (status, error),
            _ => panic!("the exchange was not refused"),
        };
        assert_eq!(
            refused(exchange(&random(), redirect)),
            (400, "invalid_grant".into())
        );
        assert_eq!(
            refused(exchange(&verifier, redirect)),
            (400, "invalid_grant".into()),
            "the code burned on the wrong verifier"
        );
        // Another redirect than the one the code was issued for, and a redirect by name.
        let code = openbot.issue_code(&pkce_challenge(&verifier), redirect);
        let other = token_request(
            &metadata.token_endpoint,
            &[
                ("grant_type", "authorization_code"),
                ("code", &code),
                ("redirect_uri", "http://127.0.0.1:49153/callback"),
                ("client_id", CLIENT_ID),
                ("code_verifier", &verifier),
            ],
        );
        assert_eq!(refused(other), (400, "invalid_grant".into()));
        assert!(openbot
            .authorize_refuses("http://localhost:49152/callback")
            .contains("redirect_uri"));
        assert!(openbot
            .authorize_refuses("http://127.0.0.1:49152/oauth/callback")
            .contains("redirect_uri"));
    }

    /// Refresh tokens rotate: after a refresh the store holds the new one, the old one no longer
    /// works, and OpenBot honours the new access token.
    #[test]
    fn a_refresh_rotates_and_the_store_holds_the_new_token() {
        let _ports = crate::test_support::hold_ports();
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        let address = openbot.address();
        let first_access = session.access().unwrap();
        let first_refresh = store.get(&address).unwrap().unwrap();

        openbot.expire_access_tokens();
        let second_access = session.after_refused(&first_access).unwrap();
        assert_ne!(second_access, first_access);
        assert!(openbot.honours(&second_access));
        let second_refresh = store.get(&address).unwrap().unwrap();
        assert_ne!(second_refresh, first_refresh);
        assert!(second_refresh.starts_with("obr_"));

        // The next launch picks the sign-in up from the store alone.
        let (_, metadata) = check(&openbot);
        let resumed = resume(&address, &metadata, store.clone()).unwrap();
        assert!(openbot.honours(&resumed.access().unwrap()));

        // The old refresh token, used again, is refused as the real OpenBot refuses it.
        let replayed = token_request(
            &metadata.token_endpoint,
            &[
                ("grant_type", "refresh_token"),
                ("refresh_token", &first_refresh),
                ("client_id", CLIENT_ID),
            ],
        );
        assert!(matches!(
            replayed,
            Err(Refused::Answer { status: 400, ref error }) if error == "invalid_grant"
        ));
    }

    /// Two requests find the same token refused at the same moment. One refresh is made: a second
    /// would present a refresh token the first already used up, and end the sign-in.
    #[test]
    fn two_refreshes_at_once_make_one_request() {
        let _ports = crate::test_support::hold_ports();
        let openbot = FakeOpenBot::start(Shape::Current);
        let session = Arc::new(openbot.sign_in(in_memory()));
        let stale = session.access().unwrap();
        openbot.expire_access_tokens();
        openbot.slow_token_endpoint(Duration::from_millis(300));
        let before = openbot.token_requests().len();

        let together = Arc::new(std::sync::Barrier::new(2));
        let refreshes: Vec<_> = (0..2)
            .map(|_| {
                let (session, stale, together) = (session.clone(), stale.clone(), together.clone());
                std::thread::spawn(move || {
                    together.wait();
                    session.after_refused(&stale).unwrap()
                })
            })
            .collect();
        let tokens: Vec<String> = refreshes
            .into_iter()
            .map(|refresh| refresh.join().unwrap())
            .collect();
        assert_eq!(tokens[0], tokens[1]);
        assert_ne!(tokens[0], stale);
        assert_eq!(openbot.token_requests().len() - before, 1);
        assert!(openbot.honours(&tokens[0]));
    }

    /// Review 3.4, the race the first attempt lost. The app has one live session at a time; what it
    /// does have is a SECOND session created while the first is refreshing — choosing that server
    /// again, or the background read — and `resume` reads the store before it takes the turnstile.
    /// The defeat was what came after the loser met `invalid_grant`: it FORGOT the token the winner
    /// had just written, and the person was signed out for good.
    ///
    /// Here the first session is refreshing (slow endpoint) when the second one is created. The
    /// second must not forget what the first wrote, and both must end with a token that works.
    #[test]
    fn a_session_created_during_a_refresh_does_not_erase_the_new_token() {
        let _ports = crate::test_support::hold_ports();
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let first = Arc::new(openbot.sign_in(store.clone()));
        let address = first.address().to_owned();
        let (_, metadata) = check(&openbot);
        let before = store.get(&address).unwrap();
        openbot.expire_access_tokens();
        openbot.slow_token_endpoint(Duration::from_millis(500));

        let refreshing = {
            let session = first.clone();
            std::thread::spawn(move || session.after_refused(""))
        };
        // The turnstile is held for the whole refresh: this waits for it, and reads what it wrote.
        std::thread::sleep(Duration::from_millis(100));
        let second = super::resume(&address, &metadata, store.clone());

        let refreshed = refreshing.join().expect("the thread");
        // Exactly one of the two rotations wins, and the sign-in survives it: the store keeps a
        // token the server still takes. Without the turnstile the loser forgot the winner's token
        // and the sign-in was gone (`the refresh answered 400 invalid_grant`).
        let kept = store.get(&address).expect("reading the store");
        let kept = kept.expect("the sign-in was forgotten");
        assert_ne!(kept, before.expect("the old token"), "the new token is the one kept");
        assert!(
            refreshed.is_ok() || second.is_ok(),
            "both requests lost: the sign-in has no working token"
        );
        let alive = second
            .ok()
            .map(|session| session.access().is_ok())
            .unwrap_or(false)
            || refreshed.is_ok();
        assert!(alive, "no live token after the race");
    }

    /// A refresh the OpenBot refuses ends the sign-in: the problem says so, and the stored token
    /// is forgotten, so the next launch asks the person to sign in.
    #[test]
    fn a_refused_refresh_ends_the_session_and_forgets_it() {
        let _ports = crate::test_support::hold_ports();
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        let access = session.access().unwrap();
        openbot.end_sessions();
        let problem = session.after_refused(&access).expect_err("ended");
        assert_eq!(kind_of(&problem), Some(Kind::SessionEnded));
        assert_eq!(
            problem.said,
            format!(
                "Your sign-in to {} has ended. Sign in again to keep going.",
                session.host()
            )
        );
        assert_eq!(store.get(&openbot.address()).unwrap(), None);
        assert_eq!(
            kind_of(&session.access().expect_err("still ended")),
            Some(Kind::SessionEnded)
        );
    }

    /// Sign-out revokes both tokens at the OpenBot, then forgets the sign-in here. The access
    /// token goes first: revoking the refresh token also ends the access tokens issued with it,
    /// and the OpenBot answers 400 to a revocation of a token it no longer has.
    #[test]
    fn sign_out_revokes_each_token_while_it_still_works_then_forgets() {
        let _ports = crate::test_support::hold_ports();
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        let access = session.access().unwrap();
        let refresh = store.get(&openbot.address()).unwrap().unwrap();
        assert_eq!(openbot.live_tokens(), 2);

        session.sign_out().unwrap();

        let revoked = openbot.revoke_requests();
        assert_eq!(revoked.len(), 2);
        assert_eq!(revoked[0]["token"], access);
        assert_eq!(revoked[0]["token_type_hint"], "access_token");
        assert_eq!(revoked[1]["token"], refresh);
        assert_eq!(revoked[1]["token_type_hint"], "refresh_token");
        assert_eq!(openbot.revoke_ended(), [true, true]);
        assert!(revoked
            .iter()
            .all(|request| request["client_id"] == "openbot-desktop-oauth"));
        assert_eq!(openbot.live_tokens(), 0);
        assert!(!openbot.honours(&access));
        assert_eq!(store.get(&openbot.address()).unwrap(), None);
        assert!(session.access().is_err());
    }

    /// Nothing shaped like a token reaches a file under the app's configuration folder or a line
    /// of the log, through a sign-in, a refresh, a refused refresh and a sign-out.
    #[test]
    fn no_token_is_written_to_the_configuration_folder_or_the_log() {
        let _ports = crate::test_support::hold_ports();
        if crate::test_support::isolated_process(
            "connected::sign_in::tests::no_token_is_written_to_the_configuration_folder_or_the_log",
        ) {
            return;
        }
        // Every line any crate logs in this process, as written, before any scrubbing.
        struct Captured(Mutex<Vec<String>>);
        impl log::Log for Captured {
            fn enabled(&self, _: &log::Metadata) -> bool {
                true
            }
            fn log(&self, record: &log::Record) {
                self.0.lock().unwrap().push(record.args().to_string());
            }
            fn flush(&self) {}
        }
        let captured: &'static Captured = Box::leak(Box::new(Captured(Mutex::new(Vec::new()))));
        log::set_logger(captured).expect("nothing else logs in this process");
        log::set_max_level(log::LevelFilter::Trace);

        let config = crate::test_support::temp_root("connected-no-token");
        let openbot = FakeOpenBot::start(Shape::Current);
        let store = in_memory();
        let session = openbot.sign_in(store.clone());
        let address = openbot.address();
        super::super::choice::write(
            &config,
            &super::super::choice::Choice {
                mode: super::super::choice::Mode::Connected,
                address: Some(address.clone()),
                organization_id: None,
                servers: Vec::new(),
            },
        )
        .unwrap();
        let mut tokens = vec![
            session.access().unwrap(),
            store.get(&address).unwrap().unwrap(),
        ];
        openbot.expire_access_tokens();
        tokens.push(session.after_refused(&tokens[0]).unwrap());
        tokens.push(store.get(&address).unwrap().unwrap());
        session.sign_out().unwrap();
        // And a sign-in that ends by being refused.
        let session = openbot.sign_in(store.clone());
        tokens.push(session.access().unwrap());
        tokens.push(store.get(&address).unwrap().unwrap());
        openbot.end_sessions();
        session.after_refused(&tokens[4]).expect_err("ended");
        // And a saved sign-in revoked with no session around it, as sign-out at launch does.
        let saved = openbot.sign_in(store.clone());
        tokens.push(saved.access().unwrap());
        tokens.push(store.get(&address).unwrap().unwrap());
        sign_out_saved(&address, Some(&openbot.metadata()), &store).unwrap();

        let lines = captured.0.lock().unwrap().join("\n");
        assert!(lines.contains("[connect] signed in to"), "{lines}");
        // Each revocation the OpenBot answered says so, once: the sign-out and the saved one.
        let revoked = format!("[connect] revoked the sign-in at {}", host_of(&address));
        assert_eq!(lines.matches(revoked.as_str()).count(), 2, "{lines}");
        for token in &tokens {
            assert!(!lines.contains(token.as_str()), "a token was logged");
        }
        assert!(
            !lines.contains("oba_") && !lines.contains("obr_"),
            "{lines}"
        );
        let mut files = 0;
        for entry in std::fs::read_dir(&config).unwrap() {
            let written = std::fs::read_to_string(entry.unwrap().path()).unwrap();
            files += 1;
            assert!(
                !written.contains("oba_") && !written.contains("obr_"),
                "{written}"
            );
        }
        assert_eq!(files, 1, "only connection.json is written");
        let _ = std::fs::remove_dir_all(config);
    }

    /// #442: a finished sign-in at the OFFICIAL account ends on the official site, with a fixed
    /// Location, one per ending and one per language, and nothing of the request in it.
    #[test]
    fn a_finished_sign_in_at_the_official_account_ends_on_the_official_site() {
        for (ending, page) in [
            (Ending::SignedIn, "signed-in"),
            (Ending::NotLetIn, "not-let-in"),
            (Ending::NotSignedIn, "not-signed-in"),
        ] {
            assert_eq!(
                official_page(ending, Lang::En),
                format!("https://turnoagents.com/en/login-app/{page}")
            );
            assert_eq!(
                official_page(ending, Lang::Pt),
                format!("https://turnoagents.com/login-app/{page}")
            );

            // The answer the browser gets: 303, that page, no body and nothing of the person.
            let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                answer_browser(
                    &mut stream,
                    OFFICIAL_ACCOUNT,
                    "200 OK",
                    ending,
                    Lang::Pt,
                    true,
                );
            });
            let answered = super::super::fake_openbot::raw_request(
                &format!("127.0.0.1:{port}"),
                "GET /callback HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
            );
            assert!(answered.starts_with("HTTP/1.1 303 See Other"), "{answered}");
            assert!(
                answered.contains(&format!(
                    "\r\nLocation: https://turnoagents.com/login-app/{page}\r\n"
                )),
                "{answered}"
            );
            assert!(answered.contains("Cache-Control: no-store"), "{answered}");
            assert!(
                answered.contains("Referrer-Policy: no-referrer"),
                "{answered}"
            );
            // No query, no code, no state: the Location is the constant, whole.
            assert!(
                !answered.contains("?") || !answered.contains("Location: "),
                "{answered}"
            );
            assert!(!answered.to_lowercase().contains("code="), "{answered}");
            assert!(!answered.contains("state="), "{answered}");
            assert!(!answered.contains("ana@"), "{answered}");
        }
    }

    /// #442: every other server keeps this computer's own page. Its person is sent nowhere, and a
    /// callback that is not this sign-in's never reaches the official site either.
    #[test]
    fn any_other_server_and_an_unfinished_callback_keep_the_page_local() {
        for (address, finished) in [
            ("http://127.0.0.1:4310", true),
            ("https://openbot.example.com", true),
            ("https://app.turnoagents.com.evil.example", true),
            ("https://app.turnoagents.com:8443", true),
            // The official account, but not a finished sign-in: wrong state, another path.
            (OFFICIAL_ACCOUNT, false),
        ] {
            let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                answer_browser(
                    &mut stream,
                    address,
                    "400 Bad Request",
                    Ending::NotSignedIn,
                    Lang::En,
                    finished,
                );
            });
            let answered = super::super::fake_openbot::raw_request(
                &format!("127.0.0.1:{port}"),
                "GET /callback HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
            );
            assert!(
                !answered.contains("Location:"),
                "{address} was redirected:\n{answered}"
            );
            assert!(
                answered.contains(NOT_SIGNED_IN_PAGE),
                "{address}: {answered}"
            );
        }
    }

    /// The official account is one exact address, compared whole: another scheme, port, path,
    /// user or query is another server.
    #[test]
    fn only_the_exact_official_account_counts_as_the_official_account() {
        assert!(is_official_account("https://app.turnoagents.com"));
        assert!(is_official_account("https://app.turnoagents.com/"));
        for other in [
            "http://app.turnoagents.com",
            "https://app.turnoagents.com:8443",
            "https://app.turnoagents.com/login",
            "https://app.turnoagents.com/?x=1",
            "https://user@app.turnoagents.com",
            "https://app.turnoagents.com.evil.example",
            "https://turnoagents.com",
            "",
        ] {
            assert!(!is_official_account(other), "{other}");
        }
    }
}
