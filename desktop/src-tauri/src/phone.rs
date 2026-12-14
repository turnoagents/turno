//! The address a phone can reach this Turno at, taken from the person's own Tailscale (`MOBILE-APP`
//! #122).
//!
//! The phone connects over the tailnet, never over the internet: the CEO's rule is that nothing is
//! exposed, so `tailscale serve` publishes this computer's Turno **inside the network only**, and
//! `tailscale funnel` — which would put it on the public internet — is never run and never named.
//!
//! Everything here reads. Nothing starts, changes or stops the person's Tailscale: the address is
//! whatever their machine already answers, and a machine with Tailscale off is told so plainly.
//!
//! What is read:
//! - `tailscale status --json` → `Self.DNSName`, the machine's name inside the tailnet, and
//!   `BackendState`, whether the machine is up at all;
//! - `tailscale serve status --json` → the HTTPS listener already serving `localhost:<port>`.
//!
//! The address shown is the one `serve` would answer at, `https://<name>`, because that is the only
//! form a phone can install: an `http://100.x.y.z` address is not a secure context and the app's
//! session cookie wants `https`.
//!
//! A PORT ALREADY SERVING IS NEVER SUGGESTED. `serve` refuses a second listener on a port that is
//! already up ("want to serve https, but port 8443 is already serving http"), and the person's other
//! app would be displaced if it did not. So the command the page offers takes the first free port
//! from [`FIRST_FREE_PORT`] up, skipping every port `serve status` already holds.

use serde::{Deserialize, Serialize};
use std::process::Command;

/// What the Settings page draws. `address` is present only when the whole path is ready.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhoneConnection {
    /// Whether the Tailscale CLI exists on this computer.
    pub installed: bool,
    /// The tailnet name this computer has, `https://this-machine.tailnet-name.ts.net`, when up.
    pub address: Option<String>,
    /// The port Turno listens on, as the desktop app knows it.
    pub port: u16,
    /// Whether `tailscale serve` is already publishing that port over HTTPS.
    pub served: bool,
    /// The port a new `serve` should listen on: the first one nothing else holds, from 8444 up.
    pub listen_port: u16,
    /// One sentence for the page: why there is no address, or what to do next.
    pub state: State,
}

/// The first port offered for a new listener. 8443 is left out on purpose: it is Tailscale's own
/// favourite for an HTTPS listener, so on a machine that already serves something it is taken.
pub const FIRST_FREE_PORT: u16 = 8444;
/// How far up the search goes before giving up. A machine with this many HTTPS listeners is not a
/// machine where a suggestion helps.
const LAST_FREE_PORT: u16 = 8500;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum State {
    /// An address exists and `serve` is on: the QR code works as drawn.
    Ready,
    /// Tailscale is installed and up, but `serve` is not publishing Turno yet.
    NeedsServe,
    /// The CLI is installed and the machine is logged out or stopped.
    Offline,
    /// The `tailscale` binary is not on this computer.
    NotInstalled,
}

/// The parts of `tailscale status --json` this reads. Everything else is ignored on purpose: the
/// shape is Tailscale's, not ours, and a field added upstream must not break the page.
#[derive(Debug, Deserialize)]
struct Status {
    #[serde(rename = "BackendState")]
    backend_state: Option<String>,
    #[serde(rename = "Self")]
    this_machine: Option<Machine>,
}

#[derive(Debug, Deserialize)]
struct Machine {
    #[serde(rename = "DNSName")]
    dns_name: Option<String>,
}

/// `tailscale serve status --json`, the parts of it that matter:
/// `{ "Web": { "host:8443": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:4327" } } } } }`.
///
/// THE LISTENER PORT IS NOT TURNO'S PORT. `serve` picks its own port — 443 when the tailnet allows
/// it, 8443 in the machine this was written on — and proxies to Turno on its loopback port. So the
/// question is not "is 4327 served" but "does a handler point at 4327", and the address a phone opens
/// carries the listener's port.
#[derive(Debug, Deserialize)]
struct ServeStatus {
    #[serde(rename = "Web")]
    web: Option<serde_json::Map<String, serde_json::Value>>,
    #[serde(rename = "TCP")]
    tcp: Option<serde_json::Map<String, serde_json::Value>>,
}

impl ServeStatus {
    /// Every port this machine already serves, from the TCP table and from the listener keys: a
    /// listener can appear in either, and a port in either is a port that cannot be suggested.
    fn taken_ports(&self) -> std::collections::BTreeSet<u16> {
        let mut taken = std::collections::BTreeSet::new();
        for key in self
            .web
            .as_ref()
            .map(|web| web.keys())
            .into_iter()
            .flatten()
        {
            if let Some(port) = key.rsplit_once(':').and_then(|(_, p)| p.parse().ok()) {
                taken.insert(port);
            }
        }
        for key in self
            .tcp
            .as_ref()
            .map(|tcp| tcp.keys())
            .into_iter()
            .flatten()
        {
            if let Ok(port) = key.parse() {
                taken.insert(port);
            }
        }
        taken
    }
}

impl ServeStatus {
    /// The listener serving `port`, `host:port` as Tailscale prints it, when one does.
    fn listener_for(&self, port: u16) -> Option<String> {
        let web = self.web.as_ref()?;
        for (listener, entry) in web {
            let handlers = entry.get("Handlers").and_then(|h| h.as_object());
            let Some(handlers) = handlers else { continue };
            for handler in handlers.values() {
                let proxy = handler.get("Proxy").and_then(|p| p.as_str());
                if proxy.is_some_and(|target| points_at(target, port)) {
                    return Some(listener.clone());
                }
            }
        }
        None
    }
}

/// Whether a proxy target is Turno on this machine's loopback port.
fn points_at(target: &str, port: u16) -> bool {
    let Ok(url) = url_ish(target) else {
        return false;
    };
    url.1 == port && matches!(url.0.as_str(), "127.0.0.1" | "localhost" | "[::1]" | "::1")
}

/// A tiny reader for `http://host:port`, enough to compare a proxy target without a URL crate.
fn url_ish(target: &str) -> Result<(String, u16), ()> {
    let rest = target
        .strip_prefix("http://")
        .or_else(|| target.strip_prefix("https://"))
        .ok_or(())?;
    let host_port = rest.split('/').next().ok_or(())?;
    let (host, port) = host_port.rsplit_once(':').ok_or(())?;
    let port = port.parse::<u16>().map_err(|_| ())?;
    Ok((host.to_string(), port))
}

/// The tailnet address for a machine whose DNS name is `dns_name`, or None when Tailscale reports no
/// name. A trailing dot is what Tailscale prints; the URL keeps none.
fn address_for(dns_name: &str) -> Option<String> {
    let name = dns_name.trim().trim_end_matches('.');
    if name.is_empty() {
        return None;
    }
    Some(format!("https://{name}"))
}

/// The address a phone opens: this machine's tailnet name, with the port `serve` listens on. The
/// listener's own key also carries a host, but the machine's DNS name is the one thing Tailscale
/// guarantees resolves, so it is used for the host and only the port is taken from the listener.
/// Port 443 is not spelled out, because an HTTPS address already means it.
fn served_address(machine: &str, listener: &str) -> Option<String> {
    let host = machine.trim();
    if host.is_empty() {
        return None;
    }
    let port: u16 = listener.rsplit_once(':')?.1.parse().ok()?;
    Some(if port == 443 {
        format!("https://{host}")
    } else {
        format!("https://{host}:{port}")
    })
}

/// The first port from [`FIRST_FREE_PORT`] that nothing serves yet, or the first one when every port
/// in range is taken (the page then says so instead of suggesting a command that would fail).
fn free_port(taken: &std::collections::BTreeSet<u16>) -> Option<u16> {
    (FIRST_FREE_PORT..=LAST_FREE_PORT).find(|port| !taken.contains(port))
}

/// The whole answer, from one `tailscale status` and one `tailscale serve status`.
fn connect(port: u16, status: Option<&str>, serve: Option<&str>) -> PhoneConnection {
    let Some(status) = status else {
        return PhoneConnection {
            installed: false,
            address: None,
            port,
            served: false,
            listen_port: FIRST_FREE_PORT,
            state: State::NotInstalled,
        };
    };
    let parsed: Option<Status> = serde_json::from_str(status).ok();
    let up = parsed
        .as_ref()
        .and_then(|status| status.backend_state.as_deref())
        .is_some_and(|state| state == "Running");
    let address = parsed
        .as_ref()
        .and_then(|status| status.this_machine.as_ref())
        .and_then(|machine| machine.dns_name.as_deref())
        .and_then(address_for);
    if !up || address.is_none() {
        return PhoneConnection {
            installed: true,
            address: None,
            port,
            served: false,
            listen_port: FIRST_FREE_PORT,
            state: State::Offline,
        };
    }
    let serve_status = serve.and_then(|text| serde_json::from_str::<ServeStatus>(text).ok());
    let listener = serve_status
        .as_ref()
        .and_then(|status| status.listener_for(port));
    let taken = serve_status
        .as_ref()
        .map(ServeStatus::taken_ports)
        .unwrap_or_default();
    let name = address
        .as_deref()
        .and_then(|url| url.strip_prefix("https://"));
    PhoneConnection {
        installed: true,
        address: listener
            .as_deref()
            .and_then(|listener| name.and_then(|name| served_address(name, listener)))
            .or(address),
        port,
        served: listener.is_some(),
        listen_port: free_port(&taken).unwrap_or(FIRST_FREE_PORT),
        state: if listener.is_some() {
            State::Ready
        } else {
            State::NeedsServe
        },
    }
}

fn run(arguments: &[&str]) -> Option<String> {
    let output = Command::new("tailscale").args(arguments).output().ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout).ok()
}

/// The command the Settings page calls (`plugin:openbot-desktop|phone_connection`).
///
/// The port comes from this installation's own `.env`, never from the page: the desktop app may have
/// moved the app off its default port when another program held it, and the page cannot know that.
/// A deployment with no recorded port yet answers with the default, which is what it will start on.
pub fn phone_connection_for_this_machine() -> PhoneConnection {
    let port = crate::env::Ports::read(&crate::stack::default_root())
        .map(|ports| ports.app)
        .unwrap_or(3010);
    phone_connection(port)
}

/// The reading itself, with the port spelled out so it can be tested without a deployment.
pub fn phone_connection(port: u16) -> PhoneConnection {
    let status = run(&["status", "--json"]);
    if status.is_none() {
        return connect(port, None, None);
    }
    let serve = run(&["serve", "status", "--json"]);
    connect(port, status.as_deref(), serve.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    const RUNNING: &str = r#"{
        "BackendState": "Running",
        "Self": { "DNSName": "mac-do-ana.tail1a2b3.ts.net." }
    }"#;
    const STOPPED: &str =
        r#"{ "BackendState": "Stopped", "Self": { "DNSName": "mac.tail.ts.net." } }"#;
    /// The shape this Mac really answers, ports and all: `serve` on 8443 proxying to Turno's loopback.
    const SERVING: &str = r#"{
        "TCP": { "8443": { "HTTP": true } },
        "Web": { "mac.tail.ts.net:8443": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:4327" } } } }
    }"#;
    /// WHAT THE CEO'S MAC REALLY ANSWERS, verbatim: another app holds 8443 over HTTP. The page must
    /// never suggest that port — `serve` refuses it and the other app would be displaced.
    const REAL_WITH_8443_TAKEN: &str = r#"{
        "TCP": { "8443": { "HTTP": true } },
        "Web": { "macbook-air-de-ana.tail0f0f0f.ts.net:8443": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:4390" } } } }
    }"#;
    /// A listener for another app on this machine, which must not count as Turno being served.
    const SERVING_ELSEWHERE: &str = r#"{
        "Web": { "mac.tail.ts.net:443": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:9999" } } } }
    }"#;
    const NOT_SERVING: &str = r#"{ "Web": null }"#;

    #[test]
    fn a_running_machine_with_serve_is_ready() {
        let answer = connect(4327, Some(RUNNING), Some(SERVING));
        assert_eq!(answer.state, State::Ready);
        // The address carries the listener's port, not Turno's: 8443 is where the phone arrives.
        assert_eq!(
            answer.address.as_deref(),
            Some("https://mac-do-ana.tail1a2b3.ts.net:8443")
        );
        assert!(answer.served);
    }

    #[test]
    fn the_trailing_dot_tailscale_prints_is_not_in_the_url() {
        assert_eq!(
            address_for("host.tail.ts.net.").as_deref(),
            Some("https://host.tail.ts.net")
        );
    }

    #[test]
    fn a_machine_with_tailscale_off_has_no_address_to_show() {
        let answer = connect(4327, Some(STOPPED), Some(SERVING));
        assert_eq!(answer.state, State::Offline);
        assert_eq!(answer.address, None);
    }

    #[test]
    fn a_listener_proxying_to_another_app_is_not_turno() {
        let answer = connect(4327, Some(RUNNING), Some(SERVING_ELSEWHERE));
        assert_eq!(answer.state, State::NeedsServe);
        assert!(!answer.served);
        // The tailnet name is still the address to show, without a port until serve names one.
        assert_eq!(
            answer.address.as_deref(),
            Some("https://mac-do-ana.tail1a2b3.ts.net")
        );
    }

    #[test]
    fn tailscale_up_without_serve_needs_the_one_command() {
        let answer = connect(4327, Some(RUNNING), Some(NOT_SERVING));
        assert_eq!(answer.state, State::NeedsServe);
        assert!(answer.address.is_some());
    }

    #[test]
    fn a_computer_without_tailscale_says_so_rather_than_nothing() {
        let answer = connect(4327, None, None);
        assert_eq!(answer.state, State::NotInstalled);
        assert!(!answer.installed);
    }

    #[test]
    fn an_unreadable_status_is_treated_as_offline_not_ready() {
        let answer = connect(4327, Some("not json"), Some(SERVING));
        assert_eq!(answer.state, State::Offline);
    }

    #[test]
    fn port_443_is_spelled_without_a_port_because_https_means_it() {
        assert_eq!(
            served_address("mac.tail.ts.net", "mac.tail.ts.net:443").as_deref(),
            Some("https://mac.tail.ts.net")
        );
        assert_eq!(
            served_address("mac.tail.ts.net", "mac.tail.ts.net:8443").as_deref(),
            Some("https://mac.tail.ts.net:8443")
        );
    }

    #[test]
    fn a_port_already_serving_is_never_suggested() {
        let answer = connect(3010, Some(RUNNING), Some(REAL_WITH_8443_TAKEN));
        assert_eq!(answer.state, State::NeedsServe);
        // 8443 is another app's; the suggestion starts at 8444 and does not touch it.
        assert_eq!(answer.listen_port, 8444);
        assert_ne!(answer.listen_port, 8443);
    }

    #[test]
    fn the_suggestion_skips_every_port_the_status_holds() {
        let busy = r#"{
            "TCP": { "8443": { "HTTP": true }, "8444": { "HTTP": true } },
            "Web": {
                "mac.tail.ts.net:8443": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:4390" } } },
                "mac.tail.ts.net:8445": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:5000" } } }
            }
        }"#;
        let answer = connect(3010, Some(RUNNING), Some(busy));
        assert_eq!(answer.listen_port, 8446);
    }

    #[test]
    fn a_machine_serving_nothing_is_offered_the_first_free_port() {
        let answer = connect(3010, Some(RUNNING), Some(NOT_SERVING));
        assert_eq!(answer.listen_port, FIRST_FREE_PORT);
    }

    #[test]
    fn an_unreadable_serve_status_still_offers_a_port_rather_than_8443() {
        let answer = connect(3010, Some(RUNNING), Some("not json"));
        assert_eq!(answer.listen_port, FIRST_FREE_PORT);
    }

    #[test]
    fn turno_already_served_reports_the_listener_it_has() {
        let mine = r#"{
            "Web": { "mac.tail.ts.net:8446": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:3010" } } } }
        }"#;
        let answer = connect(3010, Some(RUNNING), Some(mine));
        assert_eq!(answer.state, State::Ready);
        assert_eq!(
            answer.address.as_deref(),
            Some("https://mac-do-ana.tail1a2b3.ts.net:8446")
        );
        // Nothing new to suggest: Turno is already published.
        assert_eq!(answer.listen_port, 8444);
    }

    #[test]
    fn only_a_loopback_target_counts_as_this_computer() {
        assert!(points_at("http://127.0.0.1:4327", 4327));
        assert!(points_at("http://localhost:4327/", 4327));
        assert!(!points_at("http://192.168.0.10:4327", 4327));
        assert!(!points_at("http://127.0.0.1:4328", 4327));
    }
}
