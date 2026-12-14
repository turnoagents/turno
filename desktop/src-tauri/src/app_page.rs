//! Keeping the main window's app page alive across slow starts, 5xx replies and sleep/wake (#677).
//!
//! When the app page cannot load (server still starting, 502/503/500, or a dead socket after the
//! computer sleeps), the shell holds the window on `#reconnecting` instead of sending it back to
//! setup or leaving it blank:
//!
//! - retries with growing waits: 1, 2, 3, 5, 8, 13 and 20 s, then every 30 s;
//! - reports `Phase::Reconnecting` for the first 30 s, then `Phase::Failed` while still retrying;
//! - probes `/` with `HEAD` (falling back to `GET` on 405/501) bounded by 15 s, treating
//!   2xx/401/403 as loaded and 5xx/timeout/connection errors as not loaded;
//! - arms a 15 s watchdog on navigation so a hung load is cut and retried;
//! - detects wake from sleep by comparing wall-clock drift against the monotonic clock.

use std::time::{Duration, Instant, SystemTime};

use reqwest::blocking::Client;
use reqwest::redirect::Policy;
use reqwest::Url;
use serde::{Deserialize, Serialize};

/// Backoff delays (in seconds) before settling into the steady retry interval.
pub const RETRY_DELAYS_SECS: &[u64] = &[1, 2, 3, 5, 8, 13, 20];
/// Steady retry interval (in seconds) once the ramp finishes.
pub const STEADY_RETRY_SECS: u64 = 30;
/// How long the window stays in `Phase::Reconnecting` before surfacing `Phase::Failed`.
pub const FAIL_AFTER: Duration = Duration::from_secs(30);
/// Upper bound on a single `/` probe before it counts as unreachable.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
/// Upper bound on a webview navigation before it is treated as hung and retried.
pub const NAVIGATION_WATCHDOG: Duration = Duration::from_secs(15);
/// Wall-clock jump over monotonic time that indicates the machine slept and woke.
pub const WAKE_JUMP_THRESHOLD: Duration = Duration::from_secs(5);

/// Which state the local `#reconnecting` screen should display.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Reconnecting,
    Failed,
}

/// Snapshot emitted on `app-page:status` and returned by `reconnecting_status`.
///
/// `seq` rises monotonically so the window can ignore out-of-order events.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPageStatus {
    pub seq: u64,
    pub phase: Phase,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_in_secs: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_attempt_secs: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// Retry schedule and phase tracker for an app page that has not loaded yet.
#[derive(Clone, Debug, Default)]
pub struct Retry {
    since: Option<Instant>,
    attempts: usize,
}

impl Retry {
    pub fn new() -> Self {
        Self::default()
    }

    /// The wait duration for the `attempt`-th consecutive failure (0-indexed).
    pub fn delay_for_attempt(attempt: usize) -> Duration {
        let secs = RETRY_DELAYS_SECS
            .get(attempt)
            .copied()
            .unwrap_or(STEADY_RETRY_SECS);
        Duration::from_secs(secs)
    }

    /// Record a failed probe or timed-out navigation at `now`, returning the phase to display
    /// and how long to wait before the next automatic attempt.
    pub fn record_failure(&mut self, now: Instant) -> (Phase, Duration) {
        let started = *self.since.get_or_insert(now);
        let phase = Self::phase_since(started, now);
        let delay = Self::delay_for_attempt(self.attempts);
        self.attempts = self.attempts.saturating_add(1);
        (phase, delay)
    }

    /// Current display phase at `now`.
    pub fn phase_at(&self, now: Instant) -> Phase {
        match self.since {
            Some(started) => Self::phase_since(started, now),
            None => Phase::Reconnecting,
        }
    }

    fn phase_since(started: Instant, now: Instant) -> Phase {
        if now.saturating_duration_since(started) >= FAIL_AFTER {
            Phase::Failed
        } else {
            Phase::Reconnecting
        }
    }

    /// Reset the backoff ramp on wake or focus while preserving `since`, so a long outage does not
    /// hide its failure state if the server stays unreachable.
    pub fn reset_backoff(&mut self) {
        self.attempts = 0;
    }

    /// Reset both the backoff ramp and the outage start time after an explicit user retry, so the
    /// window shows "Reconnecting…" while trying again.
    pub fn restart(&mut self, now: Instant) {
        self.since = Some(now);
        self.attempts = 0;
    }

    /// Clear outage tracking once the page has loaded.
    pub fn settle(&mut self) {
        self.since = None;
        self.attempts = 0;
    }

    pub fn is_failing(&self) -> bool {
        self.since.is_some()
    }

    pub fn attempts(&self) -> usize {
        self.attempts
    }
}

/// Tracks an in-flight navigation so a hung connection does not leave the window blank.
#[derive(Clone, Debug, Default)]
pub struct Watchdog {
    started: Option<Instant>,
    target: Option<String>,
}

impl Watchdog {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn start(&mut self, target: impl Into<String>, now: Instant) {
        self.started = Some(now);
        self.target = Some(target.into());
    }

    pub fn clear(&mut self) {
        self.started = None;
        self.target = None;
    }

    pub fn is_navigating(&self) -> bool {
        self.started.is_some()
    }

    pub fn target(&self) -> Option<&str> {
        self.target.as_deref()
    }

    pub fn timed_out(&self, now: Instant, limit: Duration) -> bool {
        self.started
            .is_some_and(|started| now.saturating_duration_since(started) >= limit)
    }
}

/// A wake is a wall-clock jump noticeably larger than the monotonic clock advance.
pub fn wake_detected(system_delta: Duration, monotonic_delta: Duration) -> bool {
    system_delta > monotonic_delta.saturating_add(WAKE_JUMP_THRESHOLD)
}

/// Compares consecutive wall-clock and monotonic readings to spot a sleep/wake cycle.
#[derive(Clone, Debug)]
pub struct ClockDrift {
    last_system: SystemTime,
    last_instant: Instant,
}

impl ClockDrift {
    pub fn now() -> Self {
        Self::new(SystemTime::now(), Instant::now())
    }

    pub fn new(now_system: SystemTime, now_instant: Instant) -> Self {
        Self {
            last_system: now_system,
            last_instant: now_instant,
        }
    }

    pub fn check(&mut self, now_system: SystemTime, now_instant: Instant) -> bool {
        let system_delta = now_system
            .duration_since(self.last_system)
            .unwrap_or(Duration::ZERO);
        let monotonic_delta = now_instant.saturating_duration_since(self.last_instant);
        self.last_system = now_system;
        self.last_instant = now_instant;
        wake_detected(system_delta, monotonic_delta)
    }
}

impl Default for ClockDrift {
    fn default() -> Self {
        Self::now()
    }
}

/// Outcome of probing the app origin's `/` route before navigating the webview.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProbeOutcome {
    /// The origin answered with a usable status (2xx, 401 or 403).
    Loaded(u16),
    /// The origin or proxy answered 5xx; counts as not loaded.
    ServerError(u16),
    /// The origin answered another non-loaded status (for example 404).
    UnexpectedStatus(u16),
    /// The probe timed out or could not connect.
    Unreachable(String),
}

impl ProbeOutcome {
    pub fn is_loaded(&self) -> bool {
        matches!(self, Self::Loaded(_))
    }
}

/// Status codes that mean the app server is up and ready to serve the window.
pub fn is_loaded_status(status: u16) -> bool {
    matches!(status, 200..=299 | 401 | 403)
}

/// Reduce any destination URL (such as a one-time `/api/install/enter?code=…` URL) to its origin
/// root (`scheme://host[:port]/`), so probing never consumes a one-use code or triggers a route
/// side effect.
pub fn probe_url(url: &str) -> Result<String, String> {
    let parsed = Url::parse(url).map_err(|error| format!("invalid app URL: {error}"))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "app URL has no host".to_string())?;
    let host_formatted = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    let port = parsed
        .port()
        .map(|port| format!(":{port}"))
        .unwrap_or_default();
    Ok(format!("{}://{host_formatted}{port}/", parsed.scheme()))
}

fn classify_status(status: u16) -> ProbeOutcome {
    if is_loaded_status(status) {
        ProbeOutcome::Loaded(status)
    } else if (500..=599).contains(&status) {
        ProbeOutcome::ServerError(status)
    } else {
        ProbeOutcome::UnexpectedStatus(status)
    }
}

/// Probe `url`'s origin root `/` with `HEAD`, falling back to `GET` on 405/501, within `timeout`.
pub fn probe(url: &str, timeout: Duration) -> ProbeOutcome {
    let target = match probe_url(url) {
        Ok(target) => target,
        Err(error) => return ProbeOutcome::Unreachable(error),
    };
    let started = Instant::now();
    let policy = Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            attempt.stop()
        } else if attempt
            .previous()
            .first()
            .is_some_and(|first| first.origin() == attempt.url().origin())
        {
            attempt.follow()
        } else {
            attempt.stop()
        }
    });
    let client = match Client::builder()
        .no_proxy()
        .redirect(policy)
        .timeout(timeout)
        .build()
    {
        Ok(client) => client,
        Err(error) => return ProbeOutcome::Unreachable(error.to_string()),
    };

    let head = match client.head(&target).send() {
        Ok(response) => response.status().as_u16(),
        Err(error) => return ProbeOutcome::Unreachable(error.to_string()),
    };
    if head != 405 && head != 501 {
        return classify_status(head);
    }

    let remaining = timeout.saturating_sub(started.elapsed());
    if remaining.is_zero() {
        return ProbeOutcome::Unreachable("probe timed out before GET fallback".into());
    }
    match client.get(&target).timeout(remaining).send() {
        Ok(response) => classify_status(response.status().as_u16()),
        Err(error) => ProbeOutcome::Unreachable(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread;

    struct FakeHttpServer {
        url: String,
        stop: Arc<AtomicBool>,
        requests: Arc<Mutex<Vec<String>>>,
        thread: Option<thread::JoinHandle<()>>,
    }

    impl FakeHttpServer {
        fn start<F>(handler: F) -> Self
        where
            F: Fn(&str, usize) -> Option<&'static str> + Send + 'static,
        {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            listener.set_nonblocking(true).unwrap();
            let stop = Arc::new(AtomicBool::new(false));
            let worker_stop = stop.clone();
            let requests = Arc::new(Mutex::new(Vec::new()));
            let worker_requests = requests.clone();
            let count = Arc::new(AtomicUsize::new(0));
            let thread = thread::spawn(move || {
                while !worker_stop.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((mut stream, _)) => {
                            let _ = stream.set_nonblocking(false);
                            let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
                            let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
                            let mut buf = [0_u8; 2048];
                            let n = stream.read(&mut buf).unwrap_or(0);
                            if n == 0 {
                                continue;
                            }
                            let req = String::from_utf8_lossy(&buf[..n]);
                            let first_line = req.lines().next().unwrap_or("").to_string();
                            worker_requests.lock().unwrap().push(first_line.clone());
                            let idx = count.fetch_add(1, Ordering::SeqCst);
                            if let Some(reply) = handler(&first_line, idx) {
                                let _ = stream.write_all(reply.as_bytes());
                            } else {
                                // Simulate a hung connection until the test tears down.
                                let deadline = Instant::now() + Duration::from_secs(3);
                                while !worker_stop.load(Ordering::SeqCst)
                                    && Instant::now() < deadline
                                {
                                    thread::sleep(Duration::from_millis(20));
                                }
                            }
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(10));
                        }
                        Err(_) => break,
                    }
                }
            });
            Self {
                url: format!("http://{addr}"),
                stop,
                requests,
                thread: Some(thread),
            }
        }
    }

    impl Drop for FakeHttpServer {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    #[test]
    fn retry_schedule_follows_1_2_3_5_8_13_20_then_30() {
        let mut retry = Retry::new();
        let t0 = Instant::now();
        let expected = [1, 2, 3, 5, 8, 13, 20, 30, 30, 30];
        let mut observed = Vec::new();
        for &secs in &expected {
            let (_, delay) = retry.record_failure(t0);
            observed.push(delay.as_secs());
            assert_eq!(delay.as_secs(), secs);
        }
        assert_eq!(observed, expected);
    }

    #[test]
    fn phase_is_reconnecting_under_30s_and_failed_at_or_after_30s() {
        let mut retry = Retry::new();
        let t0 = Instant::now();
        let (phase0, _) = retry.record_failure(t0);
        assert_eq!(phase0, Phase::Reconnecting);
        assert_eq!(retry.phase_at(t0 + Duration::from_secs(29)), Phase::Reconnecting);
        assert_eq!(retry.phase_at(t0 + Duration::from_secs(30)), Phase::Failed);
        let (phase31, _) = retry.record_failure(t0 + Duration::from_secs(31));
        assert_eq!(phase31, Phase::Failed);

        // Wake/focus resets backoff ramp without hiding an outage that already crossed 30 s.
        retry.reset_backoff();
        assert_eq!(retry.attempts(), 0);
        let (phase_after_wake, delay_after_wake) = retry.record_failure(t0 + Duration::from_secs(32));
        assert_eq!(phase_after_wake, Phase::Failed);
        assert_eq!(delay_after_wake, Duration::from_secs(1));

        // Explicit manual retry resets the phase back to Reconnecting and restarts the ramp.
        retry.restart(t0 + Duration::from_secs(33));
        assert_eq!(retry.phase_at(t0 + Duration::from_secs(33)), Phase::Reconnecting);
        let (phase_manual, delay_manual) = retry.record_failure(t0 + Duration::from_secs(34));
        assert_eq!(phase_manual, Phase::Reconnecting);
        assert_eq!(delay_manual, Duration::from_secs(1));

        // Settling clears the outage completely.
        retry.settle();
        assert!(!retry.is_failing());
        assert_eq!(retry.attempts(), 0);
    }

    #[test]
    fn watchdog_detects_hung_navigation_at_limit() {
        let mut watchdog = Watchdog::new();
        let t0 = Instant::now();
        assert!(!watchdog.is_navigating());
        assert!(!watchdog.timed_out(t0 + NAVIGATION_WATCHDOG, NAVIGATION_WATCHDOG));

        watchdog.start("http://127.0.0.1:3010/", t0);
        assert!(watchdog.is_navigating());
        assert_eq!(watchdog.target(), Some("http://127.0.0.1:3010/"));
        assert!(!watchdog.timed_out(t0 + Duration::from_secs(14), NAVIGATION_WATCHDOG));
        assert!(watchdog.timed_out(t0 + Duration::from_secs(15), NAVIGATION_WATCHDOG));

        watchdog.clear();
        assert!(!watchdog.is_navigating());
        assert!(!watchdog.timed_out(t0 + Duration::from_secs(30), NAVIGATION_WATCHDOG));
    }

    #[test]
    fn clock_drift_spots_sleep_jump_without_false_positives() {
        let s0 = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        let i0 = Instant::now();
        let mut drift = ClockDrift::new(s0, i0);

        // Normal 1 s tick: not a wake.
        assert!(!drift.check(s0 + Duration::from_secs(1), i0 + Duration::from_secs(1)));
        // Small scheduler jitter (5 s): still below threshold (> 5 s).
        assert!(!drift.check(s0 + Duration::from_secs(7), i0 + Duration::from_secs(2)));
        // Real sleep: wall clock jumped 45 s while monotonic advanced 1 s.
        assert!(drift.check(s0 + Duration::from_secs(52), i0 + Duration::from_secs(3)));
        // Backward NTP adjustment: never a wake.
        assert!(!drift.check(s0 + Duration::from_secs(40), i0 + Duration::from_secs(4)));
    }

    #[test]
    fn probe_url_strips_path_and_query_to_protect_one_time_codes() {
        assert_eq!(
            probe_url("http://127.0.0.1:3610/api/install/enter?code=one-use&to=%2F").unwrap(),
            "http://127.0.0.1:3610/"
        );
        assert_eq!(
            probe_url("http://[::1]:3610/chat/123#msg").unwrap(),
            "http://[::1]:3610/"
        );
    }

    #[test]
    fn probe_treats_200_401_and_403_as_loaded_and_5xx_as_not_loaded() {
        for status in [200_u16, 401, 403] {
            let server = FakeHttpServer::start(move |_, _| {
                Some(match status {
                    200 => "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    401 => "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    _ => "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                })
            });
            let outcome = probe(&format!("{}/api/install/enter?code=secret", server.url), Duration::from_secs(2));
            assert_eq!(outcome, ProbeOutcome::Loaded(status));
            assert!(outcome.is_loaded());
            assert_eq!(
                server.requests.lock().unwrap().first().map(String::as_str),
                Some("HEAD / HTTP/1.1"),
                "probe must hit HEAD / instead of the full destination path"
            );
        }

        for status in [500_u16, 502, 503] {
            let server = FakeHttpServer::start(move |_, _| {
                Some(match status {
                    500 => "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    502 => "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    _ => "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                })
            });
            let outcome = probe(&server.url, Duration::from_secs(2));
            assert_eq!(outcome, ProbeOutcome::ServerError(status));
            assert!(!outcome.is_loaded());
        }
    }

    #[test]
    fn probe_falls_back_to_get_when_head_returns_405() {
        let server = FakeHttpServer::start(|req, _| {
            if req.starts_with("HEAD ") {
                Some("HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            } else {
                Some("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
            }
        });
        let outcome = probe(&server.url, Duration::from_secs(2));
        assert_eq!(outcome, ProbeOutcome::Loaded(200));
        let seen = server.requests.lock().unwrap().clone();
        assert_eq!(seen, vec!["HEAD / HTTP/1.1", "GET / HTTP/1.1"]);
    }

    #[test]
    fn probe_times_out_on_hung_connection_and_recovers_when_server_comes_back() {
        // Hung connection: accepts TCP but never writes bytes.
        let hung = FakeHttpServer::start(|_, _| None);
        let started = Instant::now();
        let outcome = probe(&hung.url, Duration::from_millis(250));
        assert!(matches!(outcome, ProbeOutcome::Unreachable(_)));
        assert!(!outcome.is_loaded());
        assert!(started.elapsed() < Duration::from_secs(2));
        drop(hung);

        // Server that fails with 502 twice and then answers 200.
        let recovering = FakeHttpServer::start(|_, attempt| {
            if attempt < 2 {
                Some("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            } else {
                Some("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            }
        });
        assert_eq!(
            probe(&recovering.url, Duration::from_secs(2)),
            ProbeOutcome::ServerError(502)
        );
        assert_eq!(
            probe(&recovering.url, Duration::from_secs(2)),
            ProbeOutcome::ServerError(502)
        );
        assert_eq!(
            probe(&recovering.url, Duration::from_secs(2)),
            ProbeOutcome::Loaded(200)
        );
    }
}
