//! Per-run authentication failures reported by the owned server, never guessed from logs.
//!
//! Ported from CopilotKit/OpenBot, #2663 (MIT): asks are paced by `Watch`, so an idle desktop asks
//! about once a wait instead of every two seconds, and a server older than the long poll is asked
//! less and less often rather than in a spin.
use std::time::Duration;

use openbot_desktop_lib::long_poll;
use openbot_desktop_lib::problem::Connection;
use reqwest::blocking::Client;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Failure {
    connection: String,
    code: String,
}

pub fn client() -> Result<Client, String> {
    Client::builder()
        .timeout(std::time::Duration::from_secs(1))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| format!("Could not create connection status client: {error}"))
}

/// How soon the watcher asks again after an ask that failed, or that a server older than the long
/// poll answered at once with nothing: the two seconds it used to ask at.
pub const FIRST_WAIT: Duration = Duration::from_secs(2);
/// The longest it waits between asks to such a server. A refused connection is shown up to this
/// much later there; a server that holds the ask shows it at once.
pub const SLOWEST_WAIT: Duration = Duration::from_secs(30);
/// The longest it waits between asks that fail. Short, because a failing ask is how the watcher
/// finds a server that stopped (`SERVER_GONE_AFTER` in main.rs): the window goes to setup at the
/// first failure past that, so within this much of it.
pub const SLOWEST_RETRY: Duration = Duration::from_secs(5);

/// What one ask found.
#[derive(Debug, PartialEq, Eq)]
pub struct Asked {
    /// The connection the server reports refused, if any.
    pub refused: Option<Connection>,
    /// Whether that was news, an empty answer held, or one at once (`long_poll::Answer`).
    pub answer: long_poll::Answer,
}

/**
The watcher's asks for a refused connection, and when to make the next one.

It asked every two seconds, all day. Now each ask is held by the server until a connection is
refused or `long_poll::WAIT` is over, and the next is made at once: about two a minute while
nothing happens, and a refused connection shown the moment the server finds it. A server older
than that answers at once with nothing; it is asked less and less often, from [`FIRST_WAIT`] up to
[`SLOWEST_WAIT`]. Asks that fail are made again less and less often too, up to [`SLOWEST_RETRY`].
*/
pub struct Watch {
    client: Client,
    port: u16,
    token: String,
    wait: Duration,
    pace: long_poll::Pace,
    retry: long_poll::Pace,
}

impl Watch {
    pub fn new(client: Client, port: u16, token: String) -> Self {
        Self::holding_for(client, port, token, long_poll::WAIT)
    }

    /// A watch whose asks the server is asked to hold for `wait`.
    pub fn holding_for(client: Client, port: u16, token: String, wait: Duration) -> Self {
        Self {
            client,
            port,
            token,
            wait,
            pace: long_poll::Pace::new(FIRST_WAIT, SLOWEST_WAIT),
            retry: long_poll::Pace::new(FIRST_WAIT, SLOWEST_RETRY),
        }
    }

    /// Asks once: what it found, and how long to wait before the next ask.
    pub fn ask(&mut self) -> (Result<Option<Connection>, String>, Duration) {
        match ask(&self.client, self.port, &self.token, self.wait) {
            Ok(asked) => {
                // It answered: the next failure starts over at the first wait.
                self.retry.after(long_poll::Answer::News);
                (Ok(asked.refused), self.pace.after(asked.answer))
            }
            Err(failed) => (Err(failed), self.retry.after_failure(None)),
        }
    }
}

/// One ask, held by the server for up to `wait`.
pub fn ask(client: &Client, port: u16, token: &str, wait: Duration) -> Result<Asked, String> {
    let started = std::time::Instant::now();
    let response = client
        .get(format!(
            "http://127.0.0.1:{port}/api/desktop/connection-failure"
        ))
        .query(&long_poll::query(wait))
        .header("x-openbot-desktop-host-token", token)
        .timeout(long_poll::timeout(wait))
        .send()
        .map_err(|error| format!("Connection status request failed: {error}"))?;
    let says_held = long_poll::says_held(response.headers());
    let status = response.status();
    let body = response
        .bytes()
        .map_err(|error| format!("Connection status response could not be read: {error}"))?;
    parse_asked(status, says_held, &body, started, wait)
}

/// The answer of one ask, from what the server sent. Shared by the blocking and the cancellable
/// watchers, so both accept exactly the same typed failures.
fn parse_asked(
    status: reqwest::StatusCode,
    says_held: bool,
    body: &[u8],
    started: std::time::Instant,
    wait: Duration,
) -> Result<Asked, String> {
    let asked = |refused: Option<Connection>| Asked {
        answer: long_poll::Answer::of(refused.is_some(), says_held, started.elapsed(), wait),
        refused,
    };
    // Older installed payloads have no status endpoint. This is a capability check, not auth.
    if status == reqwest::StatusCode::NOT_FOUND {
        return Ok(asked(None));
    }
    if !status.is_success() {
        return Err(format!(
            "Connection status request returned HTTP {status}."
        ));
    }
    let failure = serde_json::from_slice::<Option<Failure>>(body)
        .map_err(|_| "Connection status response was invalid.".to_string())?;
    match failure {
        None => Ok(asked(None)),
        Some(Failure { connection, code }) => match (connection.as_str(), code.as_str()) {
            ("model", "provider_authentication_failed") => Ok(asked(Some(Connection::Model))),
            ("intelligence", "intelligence_authentication_failed") => {
                Ok(asked(Some(Connection::Intelligence)))
            }
            _ => Err("Connection status response contained an unsupported failure.".into()),
        },
    }
}

/// The async client the cancellable watcher uses. No global timeout: each ask carries the long
/// poll's own, so a held ask is not cut at a second as the blocking client's health route is.
pub fn async_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| format!("Could not create connection status client: {error}"))
}

/**
The watcher's asks for a refused connection, cancelable at Stop (#2663 review, Pixel).

The blocking `Watch` cannot hang up on a held ask: a Stop waits out the 25 s the server holds it.
This one races the ask against `stop`, so dropping the future closes the request and the server
releases the wait at once.
*/
pub struct AsyncWatch {
    client: reqwest::Client,
    port: u16,
    token: String,
    wait: Duration,
    pace: long_poll::Pace,
    retry: long_poll::Pace,
}

impl AsyncWatch {
    pub fn new(client: reqwest::Client, port: u16, token: String) -> Self {
        Self {
            client,
            port,
            token,
            wait: long_poll::WAIT,
            pace: long_poll::Pace::new(FIRST_WAIT, SLOWEST_WAIT),
            retry: long_poll::Pace::new(FIRST_WAIT, SLOWEST_RETRY),
        }
    }

    /// Asks once. None when `stop` became true while the ask was held: the request is dropped, so
    /// the server sees the disconnect and no answer is published for a run that has stopped.
    pub async fn ask<F>(&mut self, stop: &F) -> Option<(Result<Option<Connection>, String>, Duration)>
    where
        F: Fn() -> bool,
    {
        let started = std::time::Instant::now();
        let ask = self
            .client
            .get(format!(
                "http://127.0.0.1:{}/api/desktop/connection-failure",
                self.port
            ))
            .query(&long_poll::query(self.wait))
            .header("x-openbot-desktop-host-token", &self.token)
            .timeout(long_poll::timeout(self.wait))
            .send();
        let answered = tokio::select! {
            answered = ask => Some(answered),
            () = stopped_while(stop) => None,
        };
        let Some(answered) = answered else {
            return None;
        };
        let response = match answered {
            Ok(response) => response,
            Err(error) => {
                return Some((
                    Err(format!("Connection status request failed: {error}")),
                    self.retry.after_failure(None),
                ))
            }
        };
        let says_held = long_poll::says_held(response.headers());
        let status = response.status();
        let body = match response.bytes().await {
            Ok(body) => body,
            Err(error) => {
                return Some((
                    Err(format!(
                        "Connection status response could not be read: {error}"
                    )),
                    self.retry.after_failure(None),
                ))
            }
        };
        match parse_asked(status, says_held, &body, started, self.wait) {
            Ok(asked) => {
                self.retry.after(long_poll::Answer::News);
                Some((Ok(asked.refused), self.pace.after(asked.answer)))
            }
            Err(failed) => Some((Err(failed), self.retry.after_failure(None))),
        }
    }
}

/// Wait until `stop` is true, in short steps, so a Stop ends a held ask promptly.
async fn stopped_while<F>(stop: &F)
where
    F: Fn() -> bool,
{
    while !stop() {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// Asks once for a refused connection, held by the server for up to `long_poll::WAIT`.
#[cfg(test)]
pub fn poll(client: &Client, port: u16, token: &str) -> Result<Option<Connection>, String> {
    ask(client, port, token, long_poll::WAIT).map(|asked| asked.refused)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    #[test]
    fn runtime_connection_poll_accepts_only_authenticated_typed_provider_failures() {
        for (status, body, expected) in [
            (200, "null", Ok(None)),
            (
                200,
                r#"{"connection":"model","code":"provider_authentication_failed"}"#,
                Ok(Some(Connection::Model)),
            ),
            (
                200,
                r#"{"connection":"intelligence","code":"intelligence_authentication_failed"}"#,
                Ok(Some(Connection::Intelligence)),
            ),
            (
                200,
                r#"{"connection":"organization","code":"organization_authentication_failed"}"#,
                Err(()),
            ),
            (404, "", Ok(None)),
            (401, "provider auth failed", Err(())),
            (403, "provider auth failed", Err(())),
            (500, "provider auth failed", Err(())),
            (
                200,
                r#"{"connection":"model","code":"rate_limit"}"#,
                Err(()),
            ),
            (
                200,
                r#"{"connection":"model","code":"provider_authentication_failed","secret":"unexpected"}"#,
                Err(()),
            ),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut headers = String::new();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    headers.push_str(&line);
                }
                assert!(headers.starts_with("GET /api/desktop/connection-failure?wait=25 "));
                assert!(headers
                    .to_lowercase()
                    .contains("x-openbot-desktop-host-token: synthetic-run-token\r\n"));
                write!(stream, "HTTP/1.1 {status} Fixture\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            });
            let result = poll(&client().unwrap(), port, "synthetic-run-token");
            server.join().unwrap();
            assert_eq!(result.map_err(|_| ()), expected);
        }
    }

    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Instant;

    /// A local server as the real one answers the watcher (`long_poll`). `holds`: one that knows
    /// the long poll, holding an ask with `wait` until `refused` is set or the wait is over, and
    /// saying so in its header. Otherwise an older one, which answers at once and says nothing.
    struct StatusServer {
        port: u16,
        asks: Arc<AtomicUsize>,
        refused: Arc<AtomicBool>,
    }

    impl StatusServer {
        fn start(holds: bool) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let asks = Arc::new(AtomicUsize::new(0));
            let refused = Arc::new(AtomicBool::new(false));
            let (counted, refusal) = (asks.clone(), refused.clone());
            std::thread::spawn(move || {
                for stream in listener.incoming() {
                    let Ok(mut stream) = stream else { return };
                    let (counted, refusal) = (counted.clone(), refusal.clone());
                    std::thread::spawn(move || {
                        let mut reader = BufReader::new(stream.try_clone().unwrap());
                        let mut request_line = String::new();
                        reader.read_line(&mut request_line).unwrap();
                        loop {
                            let mut line = String::new();
                            reader.read_line(&mut line).unwrap();
                            if line == "\r\n" || line.is_empty() {
                                break;
                            }
                        }
                        counted.fetch_add(1, Ordering::SeqCst);
                        let wait = request_line
                            .split_whitespace()
                            .nth(1)
                            .and_then(|target| target.split_once("?wait="))
                            .and_then(|(_, seconds)| seconds.parse::<f64>().ok())
                            .filter(|_| holds)
                            .map(|seconds| Duration::from_secs_f64(seconds.min(25.0)));
                        let deadline = Instant::now() + wait.unwrap_or_default();
                        while !refusal.load(Ordering::SeqCst) && Instant::now() < deadline {
                            std::thread::sleep(Duration::from_millis(5));
                        }
                        let body = if refusal.load(Ordering::SeqCst) {
                            r#"{"connection":"model","code":"provider_authentication_failed"}"#
                        } else {
                            "null"
                        };
                        let header = if wait.is_some() {
                            "OpenBot-Long-Poll: 25\r\n"
                        } else {
                            ""
                        };
                        let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n{header}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                    });
                }
            });
            Self {
                port,
                asks,
                refused,
            }
        }
    }

    /// The watcher's ask is held by the server, and a connection refused while it waits reaches
    /// the desktop then, not at its next ask.
    #[test]
    fn a_connection_refused_while_the_ask_is_held_reaches_the_desktop_at_once() {
        let server = StatusServer::start(true);
        let refuse = server.refused.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(400));
            refuse.store(true, Ordering::SeqCst);
        });
        let asked_at = Instant::now();
        let result = poll(&client().unwrap(), server.port, "synthetic-run-token");
        let took = asked_at.elapsed();
        assert_eq!(result, Ok(Some(Connection::Model)));
        assert!(
            took >= Duration::from_millis(350),
            "answered after {took:?}"
        );
        assert!(took < Duration::from_secs(5), "answered after {took:?}");
        assert_eq!(server.asks.load(Ordering::SeqCst), 1);
    }

    /// An idle watch asked every two seconds, all day. Against a server that holds its ask, it
    /// asks again at once after each held answer: one ask a wait, and never one in between.
    #[test]
    fn an_idle_watch_asks_once_a_wait_against_a_server_that_holds() {
        let server = StatusServer::start(true);
        let wait = Duration::from_millis(200);
        let mut watch = Watch::holding_for(client().unwrap(), server.port, "token".into(), wait);
        let started = Instant::now();
        for _ in 0..5 {
            let (found, next) = watch.ask();
            assert_eq!(found, Ok(None));
            assert_eq!(next, Duration::ZERO);
        }
        assert!(started.elapsed() >= wait * 5);
        assert_eq!(server.asks.load(Ordering::SeqCst), 5);
    }

    /// A Stop drops a held ask at once, instead of keeping the thread and the request for the rest
    /// of the server's 25 s (#2663 review, Pixel).
    #[test]
    fn a_stop_drops_a_held_ask_at_once() {
        let server = StatusServer::start(true);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let mut watch = AsyncWatch::new(async_client().unwrap(), server.port, "token".into());
        let stopped = Arc::new(AtomicBool::new(false));
        let flag = stopped.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            flag.store(true, Ordering::SeqCst);
        });
        let started = Instant::now();
        let result = runtime.block_on(watch.ask(&|| stopped.load(Ordering::SeqCst)));
        assert!(result.is_none(), "a stopped ask published an answer");
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "took {:?}",
            started.elapsed()
        );
    }

    /// A server older than the long poll answers at once with nothing: the watch waits longer
    /// after each such answer, from two seconds to thirty, rather than asking again at once. The
    /// waits are added up rather than slept: an hour of them is a few hundred asks, not 1,800.
    #[test]
    fn an_older_server_is_asked_less_and_less_often() {
        let server = StatusServer::start(false);
        let mut watch = Watch::new(client().unwrap(), server.port, "token".into());
        let mut waited = Duration::ZERO;
        let mut waits = Vec::new();
        while waited < Duration::from_secs(3600) {
            let (found, next) = watch.ask();
            assert_eq!(found, Ok(None));
            assert!(next >= Duration::from_secs(1), "asked again after {next:?}");
            assert!(next <= SLOWEST_WAIT);
            waited += next;
            waits.push(next);
        }
        assert!(waits.len() <= 250, "{} asks in an hour", waits.len());
        assert!(waits.last().unwrap() >= &(SLOWEST_WAIT / 2));
        assert_eq!(server.asks.load(Ordering::SeqCst), waits.len());
    }
}
