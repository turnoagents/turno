//! Ephemeral loopback OAuth callback relay for desktop OAuth flows on macOS (#77, #809).
//!
//! In Turno for Mac, the server runs inside a container that publishes only port 3001, while OAuth
//! flows (Gemini Plan / Antigravity, Claude Code CLI, and ChatGPT / OpenAI Codex) expect a browser
//! callback on `127.0.0.1:<port>` or `localhost:<port>`.
//! This module binds strictly to `127.0.0.1:<port>` on the Mac host for the lifetime of a single
//! login (max 10 minutes), forwards the first matching callback's path + query to the server relay
//! route derived from a closed target enum, and closes immediately.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use reqwest::header::{COOKIE, ORIGIN, SET_COOKIE};
use reqwest::Url;

use crate::install_token;

pub const DEFAULT_RELAY_TTL: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapturedCallback {
    pub path: String,
    pub query: String,
}

/// Outcome reported by the local Turno server after receiving a relayed callback (#809).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RelayOutcome {
    /// Callback accepted and confirmed (HTTP 200/201/204): show success page and close relay.
    Success,
    /// Callback accepted asynchronously (HTTP 202, e.g. ChatGPT token exchange pending): show
    /// "received, return to Turno to finish" page and close relay.
    AcceptedPending,
    /// Callback consumed by the login slot but rejected by the CLI (HTTP 422): show failure page
    /// and close relay.
    ConsumedRejected,
}

impl From<()> for RelayOutcome {
    fn from(_: ()) -> Self {
        Self::Success
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChatGptScope {
    Me,
    Company,
}

/// Closed set of allowed OAuth relay targets. The server relay path is always derived from this
/// enum — never from free-form text passed by the webview.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RelayTarget {
    Gemini { account_id: String, login_id: String },
    Claude { account_id: String, login_id: String },
    ChatGpt { scope: ChatGptScope, login_id: String },
}

fn valid_id(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= 128
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

impl RelayTarget {
    pub fn from_wire(
        target: &str,
        account_id: Option<&str>,
        login_id: &str,
        scope: Option<&str>,
    ) -> Result<Self, String> {
        let login_id = login_id.trim();
        if !valid_id(login_id) {
            return Err("Invalid login identifier.".to_string());
        }
        match target.trim() {
            "gemini" => {
                let account_id = account_id.map(str::trim).unwrap_or("");
                if !valid_id(account_id) {
                    return Err("Invalid account identifier.".to_string());
                }
                Ok(Self::Gemini {
                    account_id: account_id.to_string(),
                    login_id: login_id.to_string(),
                })
            }
            "claude" => {
                let account_id = account_id.map(str::trim).unwrap_or("");
                if !valid_id(account_id) {
                    return Err("Invalid account identifier.".to_string());
                }
                Ok(Self::Claude {
                    account_id: account_id.to_string(),
                    login_id: login_id.to_string(),
                })
            }
            "chatgpt" => {
                let parsed_scope = match scope.map(str::trim).unwrap_or("me") {
                    "me" | "" => ChatGptScope::Me,
                    "company" => ChatGptScope::Company,
                    _ => return Err("Invalid scope for ChatGPT callback relay.".to_string()),
                };
                Ok(Self::ChatGpt {
                    scope: parsed_scope,
                    login_id: login_id.to_string(),
                })
            }
            _ => Err("Unsupported callback relay target.".to_string()),
        }
    }

    pub fn server_path(&self) -> String {
        match self {
            Self::Gemini {
                account_id,
                login_id,
            } => format!("/api/me/antigravity-plan/{account_id}/login/{login_id}/callback"),
            Self::Claude {
                account_id,
                login_id,
            } => format!("/api/me/claude-code/{account_id}/login/{login_id}/callback"),
            Self::ChatGpt { scope, login_id } => {
                let prefix = match scope {
                    ChatGptScope::Me => "me",
                    ChatGptScope::Company => "admin",
                };
                format!("/api/{prefix}/model-accounts/subscriptions/{login_id}/callback")
            }
        }
    }

    pub fn expected_callback_path(&self) -> &'static str {
        match self {
            Self::Gemini { .. } => "/auth/callback",
            Self::Claude { .. } => "/callback",
            Self::ChatGpt { .. } => "/auth/callback",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RelayLanguage {
    PtBr,
    En,
}

impl RelayLanguage {
    pub fn from_wire(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            Some(lang) if lang.to_ascii_lowercase().starts_with("en") => Self::En,
            _ => Self::PtBr,
        }
    }

    fn success_html(self) -> &'static str {
        match self {
            Self::PtBr => {
                "<!doctype html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><title>Turno</title></head><body><p>Tudo certo. Você já pode voltar para o Turno.</p></body></html>"
            }
            Self::En => {
                "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Turno</title></head><body><p>All set. You can return to Turno now.</p></body></html>"
            }
        }
    }

    fn received_html(self) -> &'static str {
        match self {
            Self::PtBr => {
                "<!doctype html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><title>Turno</title></head><body><p>Recebido. Volte ao Turno para terminar.</p></body></html>"
            }
            Self::En => {
                "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Turno</title></head><body><p>Received. Go back to Turno to finish.</p></body></html>"
            }
        }
    }

    fn rejected_html(self) -> &'static str {
        match self {
            Self::PtBr => {
                "<!doctype html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><title>Turno</title></head><body><p>Não deu certo. Volte ao Turno e tente de novo.</p></body></html>"
            }
            Self::En => {
                "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Turno</title></head><body><p>That didn't work. Go back to Turno and try again.</p></body></html>"
            }
        }
    }

    fn failure_html(self) -> &'static str {
        match self {
            Self::PtBr => {
                "<!doctype html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><title>Turno</title></head><body><p>Não foi possível concluir o retorno do login automaticamente. Volte ao Turno e cole este endereco da barra do navegador ou use um código para concluir o login.</p></body></html>"
            }
            Self::En => {
                "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Turno</title></head><body><p>Could not finish the sign-in return automatically. Return to Turno and use a code to finish signing in.</p></body></html>"
            }
        }
    }

    fn bad_request_html(self) -> &'static str {
        match self {
            Self::PtBr => {
                "<!doctype html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><title>Turno</title></head><body><p>Requisição inválida.</p></body></html>"
            }
            Self::En => {
                "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Turno</title></head><body><p>Invalid request.</p></body></html>"
            }
        }
    }
}

#[derive(Debug, Clone)]
pub struct RelayOptions {
    pub expected_path: Option<String>,
    pub expected_state: Option<String>,
    pub language: RelayLanguage,
}

impl Default for RelayOptions {
    fn default() -> Self {
        Self {
            expected_path: None,
            expected_state: None,
            language: RelayLanguage::PtBr,
        }
    }
}

pub struct CallbackRelayHandle {
    bound_addr: SocketAddr,
    stop_flag: Arc<AtomicBool>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl CallbackRelayHandle {
    pub fn bound_addr(&self) -> SocketAddr {
        self.bound_addr
    }

    pub fn stop(&self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = self.worker.lock() {
            if let Some(handle) = guard.take() {
                let _ = handle.join();
            }
        }
    }
}

impl Drop for CallbackRelayHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Parse the HTTP request target (`GET /auth/callback?code=...&state=... HTTP/1.1`) into path + query.
pub fn parse_http_request_target(raw: &str) -> Option<CapturedCallback> {
    let first_line = raw.lines().next()?;
    let mut parts = first_line.split_whitespace();
    let method = parts.next()?;
    if method != "GET" {
        return None;
    }
    let target = parts.next()?;
    if !target.starts_with('/') {
        return None;
    }
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), q.to_string()),
        None => (target.to_string(), String::new()),
    };
    Some(CapturedCallback { path, query })
}

/// Extract a single query parameter from a raw query string.
pub fn extract_query_param(query: &str, name: &str) -> Option<String> {
    let url = Url::parse(&format!("http://127.0.0.1/?{query}")).ok()?;
    url.query_pairs()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.into_owned())
}

/// Extract `name=value` pairs from HTTP `Set-Cookie` header values into a single `Cookie` header.
pub fn extract_cookie_header<'a, I>(set_cookies: I) -> Option<String>
where
    I: IntoIterator<Item = &'a str>,
{
    let pairs: Vec<&str> = set_cookies
        .into_iter()
        .filter_map(|raw| raw.split(';').next().map(str::trim))
        .filter(|pair| !pair.is_empty() && pair.contains('='))
        .collect();
    if pairs.is_empty() {
        None
    } else {
        Some(pairs.join("; "))
    }
}

/// Forward a captured loopback callback to the local Turno server's authenticated relay route
/// derived from `target`, reusing the desktop shell's existing install-token -> entry-code ->
/// session-cookie exchange (never a second auth path).
pub fn post_target_callback_to_local_server(
    base: &Url,
    install_token_secret: Option<&str>,
    target_route: &RelayTarget,
    captured: &CapturedCallback,
) -> Result<RelayOutcome, String> {
    let client = install_token::client()
        .map_err(|error| format!("Could not create local HTTP client: {error}"))?;
    let no_redirect_client = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|error| format!("Could not create local redirect client: {error}"))?;

    let mut cookie_header: Option<String> = None;
    if let Some(secret) = install_token_secret {
        install_token::reconcile(&client, base, secret)
            .map_err(|p| p.detail.clone().unwrap_or(p.said))?;
        if let Some(code) = install_token::entry_code(&client, base, secret)
            .map_err(|p| p.detail.clone().unwrap_or(p.said))?
        {
            let enter = install_token::enter_url(base, &code, base);
            let enter_response = no_redirect_client
                .get(enter)
                .send()
                .map_err(|error| format!("Could not exchange entry code: {error}"))?;
            let raw_cookies: Vec<&str> = enter_response
                .headers()
                .get_all(SET_COOKIE)
                .iter()
                .filter_map(|v| v.to_str().ok())
                .collect();
            cookie_header = extract_cookie_header(raw_cookies);
        }
    }

    let mut target = base.clone();
    target.set_path(&target_route.server_path());
    target.set_query(None);
    target.set_fragment(None);

    let origin = base.origin().ascii_serialization();
    let mut req = client
        .post(target)
        .header(ORIGIN, origin)
        .json(&serde_json::json!({
            "path": captured.path,
            "query": captured.query,
        }));
    if let Some(cookie) = cookie_header {
        req = req.header(COOKIE, cookie);
    }

    let response = req
        .send()
        .map_err(|error| format!("Could not reach local Turno server: {error}"))?;
    let status = response.status().as_u16();
    if status == 202 {
        return Ok(RelayOutcome::AcceptedPending);
    }
    if response.status().is_success() {
        return Ok(RelayOutcome::Success);
    }
    if status == 422 {
        return Ok(RelayOutcome::ConsumedRejected);
    }
    Err(format!(
        "Local Turno server rejected callback relay with HTTP {status}"
    ))
}

/// Backward-compatible Gemini / Antigravity wrapper around `post_target_callback_to_local_server`.
pub fn post_callback_to_local_server(
    base: &Url,
    install_token_secret: Option<&str>,
    account_id: &str,
    login_id: &str,
    captured: &CapturedCallback,
) -> Result<RelayOutcome, String> {
    let target = RelayTarget::Gemini {
        account_id: account_id.to_string(),
        login_id: login_id.to_string(),
    };
    post_target_callback_to_local_server(base, install_token_secret, &target, captured)
}

fn write_html_response(stream: &mut std::net::TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        status,
        body.len(),
        body
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

/// Start a single-use callback listener strictly on `127.0.0.1:<port>` with optional path and
/// `state` filtering. Requests with the wrong path (such as `/favicon.ico`) or wrong `state`
/// receive an HTTP error and do NOT consume the single valid callback.
pub fn start_loopback_relay_with_options<F, R>(
    port: u16,
    ttl: Duration,
    options: RelayOptions,
    mut on_callback: F,
) -> std::io::Result<CallbackRelayHandle>
where
    F: FnMut(CapturedCallback) -> Result<R, String> + Send + 'static,
    R: Into<RelayOutcome>,
{
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let listener = TcpListener::bind(addr)?;
    let bound_addr = listener.local_addr()?;
    debug_assert_eq!(bound_addr.ip(), Ipv4Addr::LOCALHOST);
    listener.set_nonblocking(true)?;

    let stop_flag = Arc::new(AtomicBool::new(false));
    let stop_worker = Arc::clone(&stop_flag);

    let worker = thread::spawn(move || {
        let deadline = Instant::now() + ttl;
        while !stop_worker.load(Ordering::SeqCst) && Instant::now() < deadline {
            match listener.accept() {
                Ok((mut stream, _peer)) => {
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                    let mut buf = [0u8; 8192];
                    let n = stream.read(&mut buf).unwrap_or(0);
                    let raw = String::from_utf8_lossy(&buf[..n]);
                    let Some(captured) = parse_http_request_target(&raw) else {
                        write_html_response(
                            &mut stream,
                            "400 Bad Request",
                            options.language.bad_request_html(),
                        );
                        continue;
                    };

                    if let Some(ref expected_path) = options.expected_path {
                        if captured.path != *expected_path {
                            write_html_response(
                                &mut stream,
                                "404 Not Found",
                                "<!doctype html><html><body><p>Not found.</p></body></html>",
                            );
                            continue;
                        }
                    }

                    if let Some(ref expected_state) = options.expected_state {
                        let received_state = extract_query_param(&captured.query, "state");
                        if received_state.as_deref() != Some(expected_state.as_str()) {
                            write_html_response(
                                &mut stream,
                                "400 Bad Request",
                                options.language.bad_request_html(),
                            );
                            continue;
                        }
                    }

                    match on_callback(captured).map(Into::into) {
                        Ok(RelayOutcome::Success) => {
                            write_html_response(
                                &mut stream,
                                "200 OK",
                                options.language.success_html(),
                            );
                            // Single-use: close listener immediately once accepted.
                            break;
                        }
                        Ok(RelayOutcome::AcceptedPending) => {
                            write_html_response(
                                &mut stream,
                                "200 OK",
                                options.language.received_html(),
                            );
                            // Single-use: close listener immediately once queued.
                            break;
                        }
                        Ok(RelayOutcome::ConsumedRejected) => {
                            write_html_response(
                                &mut stream,
                                "422 Unprocessable Entity",
                                options.language.rejected_html(),
                            );
                            // Consumed by the CLI (4xx): close listener.
                            break;
                        }
                        Err(_) => {
                            // Server refused without consuming (403/409/410/5xx/network):
                            // keep the listener open until TTL for the real callback.
                            write_html_response(
                                &mut stream,
                                "502 Bad Gateway",
                                options.language.failure_html(),
                            );
                            continue;
                        }
                    }
                }
                Err(ref err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(25));
                }
                Err(_) => break,
            }
        }
    });

    Ok(CallbackRelayHandle {
        bound_addr,
        stop_flag,
        worker: Mutex::new(Some(worker)),
    })
}

/// Start a single-use callback listener strictly on `127.0.0.1:<port>`.
/// Never binds outside `127.0.0.1`. Closes after forwarding one accepted callback, on `stop()`, or after `ttl`.
pub fn start_loopback_relay<F, R>(
    port: u16,
    ttl: Duration,
    on_callback: F,
) -> std::io::Result<CallbackRelayHandle>
where
    F: FnMut(CapturedCallback) -> Result<R, String> + Send + 'static,
    R: Into<RelayOutcome>,
{
    start_loopback_relay_with_options(port, ttl, RelayOptions::default(), on_callback)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpStream;
    use std::sync::mpsc;

    #[test]
    fn default_ttl_is_ten_minutes() {
        assert_eq!(DEFAULT_RELAY_TTL, Duration::from_secs(10 * 60));
    }

    #[test]
    fn opens_on_ephemeral_loopback_only_forwards_once_and_closes() {
        let (tx, rx) = mpsc::channel();
        let handle = start_loopback_relay(0, Duration::from_secs(5), move |cb| {
            let _ = tx.send(cb);
            Ok(())
        })
        .expect("bind loopback relay");

        let addr = handle.bound_addr();
        assert_eq!(addr.ip(), Ipv4Addr::LOCALHOST);
        assert!(addr.ip().is_loopback());
        assert!(addr.port() > 0);

        let mut client = TcpStream::connect(addr).expect("connect to relay");
        client
            .write_all(
                b"GET /auth/callback?code=abc123&state=st99 HTTP/1.1\r\nHost: localhost\r\n\r\n",
            )
            .unwrap();
        let mut resp = String::new();
        client.read_to_string(&mut resp).unwrap();
        assert!(resp.starts_with("HTTP/1.1 200 OK"));
        assert!(resp.contains("Tudo certo. Você já pode voltar para o Turno."));
        assert!(!resp.contains("abc123"));
        assert!(!resp.contains("st99"));

        let captured = rx
            .recv_timeout(Duration::from_secs(2))
            .expect("received callback");
        assert_eq!(captured.path, "/auth/callback");
        assert_eq!(captured.query, "code=abc123&state=st99");

        // Ensure worker finishes and socket is closed (second connect fails).
        handle.stop();
        assert!(TcpStream::connect(addr).is_err());
    }

    #[test]
    fn wrong_path_and_wrong_state_do_not_consume_single_callback() {
        let (tx, rx) = mpsc::channel();
        let options = RelayOptions {
            expected_path: Some("/callback".to_string()),
            expected_state: Some("expected-state-42".to_string()),
            language: RelayLanguage::En,
        };
        let handle =
            start_loopback_relay_with_options(0, Duration::from_secs(5), options, move |cb| {
                let _ = tx.send(cb);
                Ok(())
            })
            .expect("bind loopback relay");
        let addr = handle.bound_addr();

        // 1. Browser requests /favicon.ico -> 404, relay stays open.
        let mut c1 = TcpStream::connect(addr).expect("connect favicon");
        c1.write_all(b"GET /favicon.ico HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .unwrap();
        let mut r1 = String::new();
        c1.read_to_string(&mut r1).unwrap();
        assert!(r1.starts_with("HTTP/1.1 404 Not Found"));
        assert!(rx.try_recv().is_err());

        // 2. Wrong state -> 400, relay stays open.
        let mut c2 = TcpStream::connect(addr).expect("connect wrong state");
        c2.write_all(
            b"GET /callback?code=secret999&state=wrong-state HTTP/1.1\r\nHost: localhost\r\n\r\n",
        )
        .unwrap();
        let mut r2 = String::new();
        c2.read_to_string(&mut r2).unwrap();
        assert!(r2.starts_with("HTTP/1.1 400 Bad Request"));
        assert!(!r2.contains("secret999"));
        assert!(!r2.contains("wrong-state"));
        assert!(rx.try_recv().is_err());

        // 3. Valid callback -> 200 OK in English, relay forwards once and closes.
        let mut c3 = TcpStream::connect(addr).expect("connect valid");
        c3.write_all(
            b"GET /callback?code=goodcode&state=expected-state-42 HTTP/1.1\r\nHost: localhost\r\n\r\n",
        )
        .unwrap();
        let mut r3 = String::new();
        c3.read_to_string(&mut r3).unwrap();
        assert!(r3.starts_with("HTTP/1.1 200 OK"));
        assert!(r3.contains("All set. You can return to Turno now."));
        assert!(!r3.contains("goodcode"));
        assert!(!r3.contains("expected-state-42"));

        let captured = rx
            .recv_timeout(Duration::from_secs(2))
            .expect("received valid callback");
        assert_eq!(captured.path, "/callback");
        assert_eq!(captured.query, "code=goodcode&state=expected-state-42");

        handle.stop();
        assert!(TcpStream::connect(addr).is_err());
    }

    #[test]
    fn busy_port_returns_error_without_disrupting_existing_listener() {
        let existing =
            TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0))).expect("bind existing");
        let port = existing.local_addr().unwrap().port();
        let err = start_loopback_relay(port, Duration::from_secs(5), |_| Ok(()));
        assert!(err.is_err());
        // Existing listener is still bound and untouched.
        assert_eq!(existing.local_addr().unwrap().port(), port);
    }

    #[test]
    fn relay_target_derives_server_path_strictly_from_closed_enum() {
        let gemini = RelayTarget::from_wire("gemini", Some("acc-1"), "log-1", None).unwrap();
        assert_eq!(
            gemini.server_path(),
            "/api/me/antigravity-plan/acc-1/login/log-1/callback"
        );
        assert_eq!(gemini.expected_callback_path(), "/auth/callback");

        let claude = RelayTarget::from_wire("claude", Some("acc-2"), "log-2", None).unwrap();
        assert_eq!(
            claude.server_path(),
            "/api/me/claude-code/acc-2/login/log-2/callback"
        );
        assert_eq!(claude.expected_callback_path(), "/callback");

        let chatgpt_me =
            RelayTarget::from_wire("chatgpt", None, "log-3", Some("me")).unwrap();
        assert_eq!(
            chatgpt_me.server_path(),
            "/api/me/model-accounts/subscriptions/log-3/callback"
        );
        assert_eq!(chatgpt_me.expected_callback_path(), "/auth/callback");

        let chatgpt_company =
            RelayTarget::from_wire("chatgpt", None, "log-4", Some("company")).unwrap();
        assert_eq!(
            chatgpt_company.server_path(),
            "/api/admin/model-accounts/subscriptions/log-4/callback"
        );

        assert!(RelayTarget::from_wire("unknown", Some("acc-1"), "log-1", None).is_err());
        assert!(RelayTarget::from_wire("claude", Some("../admin"), "log-1", None).is_err());
        assert!(RelayTarget::from_wire("chatgpt", None, "log-1", Some("other")).is_err());
        assert!(RelayTarget::from_wire("claude", None, "log-1", None).is_err());
    }

    #[test]
    fn expires_automatically_after_ttl_and_closes_socket() {
        let handle = start_loopback_relay(0, Duration::from_millis(80), |_| Ok(()))
            .expect("bind short-ttl relay");
        let addr = handle.bound_addr();
        assert_eq!(addr.ip(), Ipv4Addr::LOCALHOST);

        thread::sleep(Duration::from_millis(200));
        assert!(TcpStream::connect(addr).is_err());
    }

    #[test]
    fn stop_closes_listener_without_callback() {
        let handle =
            start_loopback_relay(0, Duration::from_secs(5), |_| Ok(())).expect("bind relay");
        let addr = handle.bound_addr();
        handle.stop();
        assert!(TcpStream::connect(addr).is_err());
    }

    #[test]
    fn main_registers_all_relay_commands_in_generate_handler() {
        // The commands exist only when `main.rs` also hands them to Tauri. Without this line the
        // window's `invoke` fails at runtime with "command not found" (the P1 of task 46).
        let main = include_str!("main.rs");
        let handler = &main[main
            .find("tauri::generate_handler![")
            .expect("main.rs builds the Tauri handler")..];
        assert!(handler.contains("start_antigravity_callback_relay,"));
        assert!(handler.contains("stop_antigravity_callback_relay,"));
        assert!(handler.contains("start_oauth_callback_relay,"));
        assert!(handler.contains("stop_oauth_callback_relay,"));
    }

    #[test]
    fn extracts_session_cookies_from_set_cookie_headers() {
        let cookie = extract_cookie_header([
            "openbot_session=abc123; Path=/; HttpOnly; SameSite=Lax",
            "csrf=xyz; Path=/",
        ]);
        assert_eq!(cookie.as_deref(), Some("openbot_session=abc123; csrf=xyz"));
        assert_eq!(extract_cookie_header(std::iter::empty::<&str>()), None);
    }

    #[test]
    fn failed_relay_returns_502_instructing_user_to_paste_url_in_turno() {
        let handle = start_loopback_relay(0, Duration::from_secs(5), |_| {
            Err::<RelayOutcome, _>("upstream 502".to_string())
        })
        .expect("bind loopback relay");

        let addr = handle.bound_addr();
        let mut client = TcpStream::connect(addr).expect("connect to relay");
        client
            .write_all(
                b"GET /auth/callback?code=abc123&state=st99 HTTP/1.1\r\nHost: localhost\r\n\r\n",
            )
            .unwrap();
        let mut resp = String::new();
        client.read_to_string(&mut resp).unwrap();
        assert!(resp.starts_with("HTTP/1.1 502 Bad Gateway"));
        assert!(resp.contains("Volte ao Turno"));
        assert!(resp.contains("cole este endereco"));
        handle.stop();
    }

    #[test]
    fn a_callback_the_server_refused_does_not_burn_the_single_use_relay() {
        let attempts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let attempts_worker = Arc::clone(&attempts);
        let options = RelayOptions {
            expected_path: Some("/callback".to_string()),
            expected_state: Some("st-ok".to_string()),
            language: RelayLanguage::PtBr,
        };
        let handle =
            start_loopback_relay_with_options(0, Duration::from_secs(5), options, move |_cb| {
                let n = attempts_worker.fetch_add(1, Ordering::SeqCst);
                if n == 0 {
                    Err("server refused".to_string())
                } else {
                    Ok(RelayOutcome::Success)
                }
            })
            .expect("bind loopback relay");
        let addr = handle.bound_addr();

        // 1. First attempt fails without consuming -> 502, relay stays open.
        let mut c1 = TcpStream::connect(addr).expect("connect first");
        c1.write_all(b"GET /callback?code=c1&state=st-ok HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .unwrap();
        let mut r1 = String::new();
        c1.read_to_string(&mut r1).unwrap();
        assert!(r1.starts_with("HTTP/1.1 502 Bad Gateway"));
        assert!(!r1.contains("c1"));
        assert!(!r1.contains("st-ok"));

        // 2. Second attempt succeeds -> 200 OK and closes the relay.
        let mut c2 = TcpStream::connect(addr).expect("connect second");
        c2.write_all(b"GET /callback?code=c2&state=st-ok HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .unwrap();
        let mut r2 = String::new();
        c2.read_to_string(&mut r2).unwrap();
        assert!(r2.starts_with("HTTP/1.1 200 OK"));
        assert!(r2.contains("Tudo certo. Você já pode voltar para o Turno."));
        assert_eq!(attempts.load(Ordering::SeqCst), 2);

        handle.stop();
        assert!(TcpStream::connect(addr).is_err());
    }

    #[test]
    fn consumed_rejection_shows_failure_and_closes_relay() {
        let options = RelayOptions {
            expected_path: Some("/callback".to_string()),
            expected_state: Some("st-422".to_string()),
            language: RelayLanguage::PtBr,
        };
        let handle =
            start_loopback_relay_with_options(0, Duration::from_secs(5), options, |_cb| {
                Ok::<RelayOutcome, String>(RelayOutcome::ConsumedRejected)
            })
            .expect("bind loopback relay");
        let addr = handle.bound_addr();

        let mut c1 = TcpStream::connect(addr).expect("connect rejected");
        c1.write_all(b"GET /callback?code=bad&state=st-422 HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .unwrap();
        let mut r1 = String::new();
        c1.read_to_string(&mut r1).unwrap();
        assert!(r1.starts_with("HTTP/1.1 422 Unprocessable Entity"));
        assert!(r1.contains("Não deu certo. Volte ao Turno e tente de novo."));
        assert!(!r1.contains("bad"));
        assert!(!r1.contains("st-422"));

        handle.stop();
        assert!(TcpStream::connect(addr).is_err());
    }

    #[test]
    fn accepted_pending_shows_received_page_and_closes_relay() {
        for (lang, expected_text) in [
            (RelayLanguage::PtBr, "Recebido. Volte ao Turno para terminar."),
            (RelayLanguage::En, "Received. Go back to Turno to finish."),
        ] {
            let options = RelayOptions {
                expected_path: Some("/auth/callback".to_string()),
                expected_state: Some("st-202".to_string()),
                language: lang,
            };
            let handle =
                start_loopback_relay_with_options(0, Duration::from_secs(5), options, |_cb| {
                    Ok::<RelayOutcome, String>(RelayOutcome::AcceptedPending)
                })
                .expect("bind loopback relay");
            let addr = handle.bound_addr();

            let mut c1 = TcpStream::connect(addr).expect("connect pending");
            c1.write_all(
                b"GET /auth/callback?code=codex&state=st-202 HTTP/1.1\r\nHost: localhost\r\n\r\n",
            )
            .unwrap();
            let mut r1 = String::new();
            c1.read_to_string(&mut r1).unwrap();
            assert!(r1.starts_with("HTTP/1.1 200 OK"));
            assert!(r1.contains(expected_text));
            assert!(!r1.contains("Tudo certo"));
            assert!(!r1.contains("All set"));
            assert!(!r1.contains("codex"));
            assert!(!r1.contains("st-202"));

            handle.stop();
            assert!(TcpStream::connect(addr).is_err());
        }
    }
}
