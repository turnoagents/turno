//! The app's install secret, and the one-use entry code it asks the server for (#425).
//!
//! The token is minted once by `env::MINTED`, kept in the operating system's credential store
//! (`vault`), and handed to the server's container as `OPENBOT_INSTALL_TOKEN`. It never reaches the
//! window: the shell asks the server for a 60-second, one-use code with the token in a header, then
//! either opens the window at `/api/install/enter?code=…&to=…` or hands the code to the page so it
//! can exchange it without a reload. The server spends the code, sets an HttpOnly session cookie
//! and redirects to a path on the same origin.
//!
//! An older server has no `/entry-code`. Only its 404 makes this fall back to the page itself; a
//! 401, 403, a malformed answer or a network failure is a refusal the person has to see, never a
//! silent downgrade to the unauthenticated page.
//!
//! Adapted from CopilotKit/OpenBot v1.1.0's `install_token.rs` (MIT). The one-use code and the
//! server-side file are Turno's; see LICENSE-MIT-COPILOTKIT and THIRD_PARTY_NOTICES.md.

use base64::Engine as _;
use rand::RngCore;
use reqwest::blocking::Client;
use reqwest::Url;
use serde::Deserialize;

use crate::problem::Problem;

/// The setting the server reads, and the name the credential store keeps it under.
pub const NAME: &str = "OPENBOT_INSTALL_TOKEN";
/// The header a native caller sends it in.
pub const HEADER: &str = "X-OpenBot-Install-Token";
/// Where the app asks for a one-use code.
pub const ENTRY_CODE_PATH: &str = "/api/install/entry-code";
/// Where the window exchanges the code for its cookie.
pub const ENTER_PATH: &str = "/api/install/enter";
/// Where the app asks the server to replace the token, once, with the current one.
pub const ROTATE_PATH: &str = "/api/install/rotate";

#[derive(Deserialize)]
struct Issued {
    code: String,
}

#[derive(Deserialize)]
struct Rotated {
    token: String,
}

/// A new install secret: 32 random bytes in the base64url shape the server's floor measures.
pub fn mint() -> String {
    let mut bytes = [0_u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// A client with a short timeout: this happens while a person waits for the window to show.
pub fn client() -> Result<Client, reqwest::Error> {
    Client::builder()
        // The server is on this machine. A proxy an operator configured for the internet must not
        // be asked to carry the app's own secret, and must not be able to answer in its place.
        .no_proxy()
        .timeout(std::time::Duration::from_secs(8))
        .build()
}

/// The address the window opens when it has a code, on the same origin and only a local path.
pub fn enter_url(base: &Url, code: &str, destination: &Url) -> Url {
    let mut entered = base.clone();
    entered.set_path(ENTER_PATH);
    entered.set_query(None);
    entered.set_fragment(None);
    let to = if destination.origin() == base.origin() {
        safe_to(destination)
    } else {
        "/".into()
    };
    entered
        .query_pairs_mut()
        .append_pair("code", code)
        .append_pair("to", &to);
    entered
}

/// The path, query and fragment of a destination, or `/` when it is not a path on this origin.
///
/// A URL's `path` always starts with `/`; a destination built by hand could still carry a
/// protocol-relative path, a backslash (which browsers may read as one) or a control character —
/// including the tab that `//evil.example` hides behind. The server checks again; this is the same
/// rule on the near side. Percent-encoded controls are refused too: the server decodes the query
/// before its own check, and the two sides must agree.
fn safe_to(destination: &Url) -> String {
    let path = destination.path();
    if path.starts_with("//")
        || !path.starts_with('/')
        || path.contains('\\')
        || path.chars().any(|character| {
            let code = character as u32;
            code < 0x20 || code == 0x7f
        })
        || encoded_control(path)
        || encoded_path_separator(path)
    {
        return "/".into();
    }
    let mut to = path.to_owned();
    if let Some(query) = destination.query() {
        to.push('?');
        to.push_str(query);
    }
    if let Some(fragment) = destination.fragment() {
        to.push('#');
        to.push_str(fragment);
    }
    to
}

/// `%09`, `%0a`, `%1f`, `%7f` and `%5c`: a browser or a server may decode these to a control or
/// to the backslash that browsers read as a path separator.
fn encoded_control(value: &str) -> bool {
    let bytes = value.as_bytes();
    let mut index = 0;
    while index + 2 < bytes.len() {
        if bytes[index] == b'%' {
            let pair = &value[index + 1..index + 3];
            if let Ok(byte) = u8::from_str_radix(pair, 16) {
                if byte < 0x20 || byte == 0x7f || byte == b'\\' {
                    return true;
                }
            }
            index += 3;
            continue;
        }
        index += 1;
    }
    false
}

/// `%2e`, `%2f` and `%2e%2e`: a browser may decode these before it resolves the path, turning a
/// single leading slash into the `//` that names another site (`/.//evil.example` is the plain
/// spelling; `/%2e//evil.example` is the same path percent-encoded).
fn encoded_path_separator(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    lower.contains("%2e") || lower.contains("%2f")
}

/// Ask for a one-use code. `Ok(None)` is an older server with no door, and only that; every other
/// non-success is a refusal the caller has to show.
pub fn entry_code(client: &Client, base: &Url, token: &str) -> Result<Option<String>, Problem> {
    let mut code_url = base.clone();
    code_url.set_path(ENTRY_CODE_PATH);
    code_url.set_query(None);
    code_url.set_fragment(None);

    let response = client
        .post(code_url)
        .header(HEADER, token)
        .header("accept", "application/json")
        .send()
        .map_err(|error| {
            Problem::with(
                "Turno could not ask its app to open.",
                format!("The local app did not answer: {error}"),
            )
        })?;

    if response.status() == reqwest::StatusCode::NOT_FOUND {
        // A server from a release before this feature. It has no door to ask; the page is what its
        // owner sees, and the app has no better option.
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(Problem::with(
            "Turno could not open its app.",
            format!(
                "The local server refused the app's install secret (HTTP {}). Open or update the Turno app.",
                response.status()
            ),
        ));
    }

    let issued = response.json::<Issued>().map_err(|error| {
        Problem::with(
            "Turno could not open its app.",
            format!("The local server's entry answer was invalid: {error}"),
        )
    })?;
    if issued.code.trim().is_empty() {
        return Err(Problem::with(
            "Turno could not open its app.",
            "The local server's entry answer had no code.",
        ));
    }
    Ok(Some(issued.code))
}

/// Where to send the window: `destination` itself when this is an older server or there is no
/// token, otherwise the one-use entry address.
pub fn entry(
    client: &Client,
    base: &Url,
    token: Option<&str>,
    destination: &Url,
) -> Result<Url, Problem> {
    let Some(token) = token.filter(|value| !value.trim().is_empty()) else {
        return Ok(destination.clone());
    };
    match entry_code(client, base, token)? {
        Some(code) => Ok(enter_url(base, &code, destination)),
        None => Ok(destination.clone()),
    }
}

/// What `/rotate/confirm` said about the token it was given.
pub enum ConfirmOutcome {
    Confirmed,
    /// The server has no staged secret: another window confirmed it, or it was cancelled.
    NotStaged,
    /// This token is not the staged one; the app is still on the current secret.
    Refused,
}

#[derive(Deserialize)]
struct State {
    pending: bool,
}

/// Whether the server is holding a staged secret beside the current one.
pub fn state(client: &Client, base: &Url, token: &str) -> Result<bool, Problem> {
    let mut url = base.clone();
    url.set_path("/api/install/state");
    url.set_query(None);
    url.set_fragment(None);
    let response = client
        .get(url)
        .header(HEADER, token)
        .header("accept", "application/json")
        .send()
        .map_err(|error| problem("read the install secret state", error))?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        // A server from before the rotation exists; nothing is staged.
        return Ok(false);
    }
    if !response.status().is_success() {
        return Err(refusal("read the install secret state", response.status()));
    }
    let state = response
        .json::<State>()
        .map_err(|error| invalid("read the install secret state", error))?;
    Ok(state.pending)
}

/// Stage the new secret beside the current one. Both are accepted until the app confirms.
pub fn stage(
    client: &Client,
    base: &Url,
    token: &str,
    next: &str,
) -> Result<(), Problem> {
    let mut url = base.clone();
    url.set_path(ROTATE_PATH);
    url.set_query(None);
    url.set_fragment(None);
    let response = client
        .post(url)
        .header(HEADER, token)
        .header("accept", "application/json")
        .json(&serde_json::json!({ "token": next }))
        .send()
        .map_err(|error| problem("stage the new install secret", error))?;
    if !response.status().is_success() {
        return Err(refusal("stage the new install secret", response.status()));
    }
    Ok(())
}

/// Make the staged secret the only one. `Refused` means the app is still on the current secret.
pub fn confirm(
    client: &Client,
    base: &Url,
    next: &str,
) -> Result<ConfirmOutcome, Problem> {
    let mut url = base.clone();
    url.set_path("/api/install/rotate/confirm");
    url.set_query(None);
    url.set_fragment(None);
    let response = client
        .post(url)
        .header(HEADER, next)
        .header("accept", "application/json")
        .send()
        .map_err(|error| problem("confirm the new install secret", error))?;
    match response.status() {
        status if status.is_success() => Ok(ConfirmOutcome::Confirmed),
        reqwest::StatusCode::CONFLICT | reqwest::StatusCode::NOT_FOUND => {
            Ok(ConfirmOutcome::NotStaged)
        }
        reqwest::StatusCode::FORBIDDEN => Ok(ConfirmOutcome::Refused),
        status => Err(refusal("confirm the new install secret", status)),
    }
}

/// Drop a staged secret, keeping the current one.
pub fn cancel(client: &Client, base: &Url, token: &str) -> Result<(), Problem> {
    let mut url = base.clone();
    url.set_path("/api/install/rotate/cancel");
    url.set_query(None);
    url.set_fragment(None);
    let response = client
        .post(url)
        .header(HEADER, token)
        .header("accept", "application/json")
        .send()
        .map_err(|error| problem("cancel the staged install secret", error))?;
    if !response.status().is_success() {
        return Err(refusal("cancel the staged install secret", response.status()));
    }
    Ok(())
}

/// Resolve a rotation this process may have left staged: confirm the token the app holds, or drop
/// the staged one when the app still holds the current secret. Runs before every entry, so a crash
/// between staging and confirming cannot leave the app locked out.
pub fn reconcile(client: &Client, base: &Url, token: &str) -> Result<(), Problem> {
    if !state(client, base, token)? {
        return Ok(());
    }
    match confirm(client, base, token)? {
        ConfirmOutcome::Confirmed | ConfirmOutcome::NotStaged => Ok(()),
        ConfirmOutcome::Refused => cancel(client, base, token),
    }
}

fn problem(what: &str, error: reqwest::Error) -> Problem {
    Problem::with(
        format!("Turno could not {what}."),
        format!("The local app did not answer: {error}"),
    )
}

fn refusal(what: &str, status: reqwest::StatusCode) -> Problem {
    Problem::with(
        format!("Turno could not {what}."),
        format!("The local server refused it (HTTP {status})."),
    )
}

fn invalid(what: &str, error: reqwest::Error) -> Problem {
    Problem::with(
        format!("Turno could not {what}."),
        format!("The local server's answer was invalid: {error}"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        text.parse().unwrap()
    }

    /// A server that answers one request with `status` and `body`, on a port the OS picks. Returns
    /// the base address and the request it read, so a test can see which header and body arrived.
    fn answering_once(status: &str, body: &str) -> (Url, std::thread::JoinHandle<String>) {
        use std::io::{BufRead, BufReader, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let status = status.to_owned();
        let body = body.to_owned();
        let handle = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(socket.try_clone().unwrap());
            let mut request = String::new();
            let mut content_length = 0;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    content_length = value.trim().parse().unwrap_or(0);
                }
                request.push_str(&line);
            }
            let mut sent = vec![0_u8; content_length];
            reader.read_exact(&mut sent).unwrap();
            request.push_str(&String::from_utf8_lossy(&sent));
            let response = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(response.as_bytes()).unwrap();
            request
        });
        (format!("http://{address}/").parse().unwrap(), handle)
    }

    #[test]
    fn a_code_becomes_an_entry_address_on_the_same_origin() {
        let base = url("http://127.0.0.1:3010/");
        let destination = url("http://127.0.0.1:3010/settings/this-computer?x=1#end");
        let entered = enter_url(&base, "code-abc", &destination);
        assert_eq!(entered.origin(), base.origin());
        assert_eq!(entered.path(), ENTER_PATH);
        assert_eq!(
            entered.query_pairs().collect::<Vec<_>>(),
            vec![
                ("code".into(), "code-abc".into()),
                ("to".into(), "/settings/this-computer?x=1#end".into()),
            ]
        );
    }

    #[test]
    fn a_destination_that_is_not_a_local_path_goes_home() {
        let base = url("http://127.0.0.1:3010/");
        for destination in [
            url("https://evil.example/x"),
            url("http://127.0.0.1:3010//evil.example/x"),
            url("http://127.0.0.1:3010/.//evil.example"),
            url("http://127.0.0.1:3010/x/..//evil.example"),
            url("http://127.0.0.1:3010/%2e//evil.example"),
            url("http://127.0.0.1:3010/%2E%2E//evil.example"),
            url("http://127.0.0.1:3010/%09/evil.example"),
            url("http://127.0.0.1:3010/%0a/evil.example"),
            url("http://127.0.0.1:3010/%5cevil.example"),
        ] {
            let entered = enter_url(&base, "c", &destination);
            let to = entered
                .query_pairs()
                .find(|(name, _)| name == "to")
                .map(|(_, value)| value.into_owned());
            assert_eq!(to.as_deref(), Some("/"), "{destination}");
        }
    }

    #[test]
    fn a_normal_path_and_its_query_survive() {
        assert_eq!(
            safe_to(&url("http://127.0.0.1:3010/channel/x?y=1#z")),
            "/channel/x?y=1#z"
        );
        assert_eq!(safe_to(&url("http://127.0.0.1:3010/./")), "/");
        assert_eq!(
            safe_to(&url("http://127.0.0.1:3010/@evil.example")),
            "/@evil.example"
        );
    }

    #[test]
    fn an_old_server_without_the_route_opens_the_page_itself() {
        let (base, request) = answering_once("404 Not Found", "");
        let destination = url("http://127.0.0.1:3010/settings");
        let opened = entry(&client().unwrap(), &base, Some("t"), &destination).unwrap();
        assert_eq!(opened, destination);
        assert!(request
            .join()
            .unwrap()
            .to_lowercase()
            .contains("x-openbot-install-token: t"));
    }

    #[test]
    fn a_refusal_is_not_downgraded_to_the_page() {
        for status in [
            "401 Unauthorized",
            "403 Forbidden",
            "500 Internal Server Error",
        ] {
            let (base, _request) = answering_once(status, "{\"error\":\"no\"}");
            let destination = url("http://127.0.0.1:3010/");
            let problem = entry(&client().unwrap(), &base, Some("t"), &destination).unwrap_err();
            let detail = problem.detail.as_deref().unwrap_or_default();
            assert!(
                detail.contains(status.split(' ').next().unwrap()),
                "{status}: {detail:?}"
            );
        }
    }

    #[test]
    fn a_code_opens_the_entry_address_with_the_destination() {
        let (base, _request) = answering_once("200 OK", "{\"code\":\"one-shot\"}");
        let destination = base.join("/c/abc?x=1").unwrap();
        let entered = entry(&client().unwrap(), &base, Some("t"), &destination).unwrap();
        let pairs: Vec<_> = entered.query_pairs().collect();
        assert_eq!(pairs[0], ("code".into(), "one-shot".into()));
        assert_eq!(pairs[1], ("to".into(), "/c/abc?x=1".into()));
    }

    /// A server that answers a sequence of requests, one connection each, and records what arrived.
    fn answering_script(
        responses: Vec<(&'static str, &'static str)>,
    ) -> (Url, std::thread::JoinHandle<Vec<String>>) {
        use std::io::{BufRead, BufReader, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            let mut seen = Vec::new();
            for (status, body) in responses {
                let (mut socket, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(socket.try_clone().unwrap());
                let mut request = String::new();
                let mut content_length = 0;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        content_length = value.trim().parse().unwrap_or(0);
                    }
                    request.push_str(&line);
                }
                let mut sent = vec![0_u8; content_length];
                reader.read_exact(&mut sent).unwrap();
                request.push_str(&String::from_utf8_lossy(&sent));
                seen.push(request);
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                socket.write_all(response.as_bytes()).unwrap();
            }
            seen
        });
        (format!("http://{address}/").parse().unwrap(), handle)
    }

    #[test]
    fn staging_sends_the_stored_secret_and_the_new_one() {
        let next = "n".repeat(32);
        let (base, requests) = answering_script(vec![("200 OK", "{\"token\":\"n\",\"pending\":true}")]);
        stage(&client().unwrap(), &base, "old-secret", &next).unwrap();
        let request = requests.join().unwrap().remove(0);
        assert!(request
            .to_lowercase()
            .contains("x-openbot-install-token: old-secret"));
        assert!(request.contains(&format!("\"token\":\"{next}\"")));
        assert!(request.starts_with("POST /api/install/rotate "));
    }

    #[test]
    fn confirm_tells_the_three_answers_apart() {
        for (status, expected) in [
            ("200 OK", ConfirmOutcome::Confirmed),
            ("409 Conflict", ConfirmOutcome::NotStaged),
            ("403 Forbidden", ConfirmOutcome::Refused),
        ] {
            let (base, _requests) = answering_script(vec![(status, "{}")]);
            let outcome = confirm(&client().unwrap(), &base, &"n".repeat(32)).unwrap();
            assert!(matches!(
                (outcome, expected),
                (ConfirmOutcome::Confirmed, ConfirmOutcome::Confirmed)
                    | (ConfirmOutcome::NotStaged, ConfirmOutcome::NotStaged)
                    | (ConfirmOutcome::Refused, ConfirmOutcome::Refused)
            ));
        }
    }

    #[test]
    fn state_reads_pending_and_treats_an_old_server_as_none() {
        let (base, _requests) = answering_script(vec![("200 OK", "{\"pending\":true}")]);
        assert!(state(&client().unwrap(), &base, "t").unwrap());
        let (base, _requests) = answering_script(vec![("404 Not Found", "")]);
        assert!(!state(&client().unwrap(), &base, "t").unwrap());
    }

    #[test]
    fn reconcile_confirms_the_new_secret_or_cancels_the_staged_one() {
        // The app holds the staged secret: state says pending, confirm accepts it, no cancel.
        let (base, requests) = answering_script(vec![
            ("200 OK", "{\"pending\":true}"),
            ("200 OK", "{\"token\":\"n\"}"),
        ]);
        reconcile(&client().unwrap(), &base, &"n".repeat(32)).unwrap();
        let seen = requests.join().unwrap();
        assert_eq!(seen.len(), 2);
        assert!(seen[1].starts_with("POST /api/install/rotate/confirm "));

        // The app still holds the current secret: confirm refuses, so the staged one is dropped.
        let (base, requests) = answering_script(vec![
            ("200 OK", "{\"pending\":true}"),
            ("403 Forbidden", "{}"),
            ("200 OK", "{\"cancelled\":true}"),
        ]);
        reconcile(&client().unwrap(), &base, &"old".repeat(11)).unwrap();
        let seen = requests.join().unwrap();
        assert_eq!(seen.len(), 3);
        assert!(seen[2].starts_with("POST /api/install/rotate/cancel "));
    }

    #[test]
    fn a_minted_secret_has_the_floor_and_is_not_repeated() {
        let one = mint();
        let two = mint();
        assert!(one.len() >= 32);
        assert_ne!(one, two);
    }

    #[test]
    fn no_token_opens_the_page_itself() {
        let base = url("http://127.0.0.1:3010/");
        let destination = url("http://127.0.0.1:3010/settings");
        let client = client().unwrap();
        assert_eq!(
            entry(&client, &base, None, &destination).unwrap(),
            destination
        );
        assert_eq!(
            entry(&client, &base, Some("   "), &destination).unwrap(),
            destination
        );
    }
}
