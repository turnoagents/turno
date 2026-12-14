//! #302 — the Mac's connector: the pairing QR, the session supervisor, and the bridge.
//!
//! The transport is a WebRTC DataChannel between the phone and the Mac (decision of 27/11). The
//! central only carries offer, answer and candidates; the TURN server relays sealed DTLS when a
//! direct path fails. This module is the Mac end's **policy**, kept apart from `webrtc-rs` so it can
//! be tested without a network: `Link` is the transport's interface, and the tests drive a fake one.
//!
//! Three rules are enforced here, and each has a red test:
//!
//! 1. **The bridge never trusts the loopback.** Every remote request is delivered to the remote
//!    listener `127.0.0.1:3002`, never to the local `3001`, and the `Host` the phone typed does not
//!    choose the destination. The #425 lock is the listener's, applied by the Mac's backend.
//! 2. **The bridge does not authenticate.** The device credential is issued at pairing and checked
//!    by the backend behind `3002`; the bridge copies it and decides nothing.
//! 3. **The pairing pins the Mac's DTLS certificate.** The phone aborts when the fingerprint in the
//!    SDP is not the one in the QR, even if the signaling server lies.
//!
//! The supervisor keeps the E1 states and timing approved on 25/11: backoff 1, 2, 5, 15, 30 s, five
//! stops in sixty seconds become `error`, sleep closes the connection and keeps the pairing, and
//! wake reconnects at once without waiting out the clock (which may have jumped while the Mac slept).

use serde::Serialize;
use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// Where the bridge delivers remote traffic: the remote listener, never the local one.
pub const REMOTE_LISTENER: &str = "127.0.0.1:3002";

const BACKOFF: [Duration; 5] = [
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(5),
    Duration::from_secs(15),
    Duration::from_secs(30),
];
const CRASH_WINDOW: Duration = Duration::from_secs(60);
const CRASH_LIMIT: usize = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    /// Off: nothing is negotiated.
    Off,
    Connecting,
    /// The channel is open, but the device is unknown: the person has not allowed it yet.
    AwaitingApproval,
    /// The attempt ended; it waits out the backoff and tries again.
    Retrying,
    /// The DataChannel is open on a direct path.
    Direct,
    /// The DataChannel is open through TURN.
    Relay,
    /// Stopped by the person, or because the computer is asleep.
    Paused,
    /// It stopped and the supervisor will not insist.
    Error,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Direct,
    Relay,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRequest {
    pub device_id: String,
    pub name: String,
    pub system: String,
    /// The city the central guessed from the IP, when it has one. Never an address.
    pub city: Option<String>,
}

/// How long a request waits for the person before the channel closes.
pub const APPROVAL_WINDOW: Duration = Duration::from_secs(10 * 60);

struct Pending {
    request: DeviceRequest,
    since: Instant,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub state: State,
    pub detail: Option<String>,
    /// The device asking for access, while `state` is `awaitingapproval`.
    pub pending: Option<DeviceRequest>,
    /// Attempts since the last open connection.
    pub attempts: u32,
}

impl Default for Status {
    fn default() -> Self {
        Self {
            state: State::Off,
            detail: None,
            pending: None,
            attempts: 0,
        }
    }
}

/// The transport the supervisor drives. `webrtc-rs` implements it in the app; the tests fake it.
pub trait Link: Send {
    /// Starts negotiating. Returns once the attempt is under way, not when it is connected.
    fn open(&mut self) -> Result<(), String>;
    /// Closes the peer connection and every DataChannel; leaves nothing listening.
    fn close(&mut self);
    /// `Some` once the channel is open, with the path it took.
    fn mode(&self) -> Option<Mode>;
    /// Takes the reason the attempt ended, if it did.
    fn failure(&mut self) -> Option<String>;
    /// The unknown device asking for access, once the channel is open and before the credential is
    /// issued. The decision is the person's (or an already authorized device's).
    fn pending_device(&self) -> Option<DeviceRequest> {
        None
    }
    /// Issues the device credential and lets the channel go on, after the person allows it.
    fn approve(&mut self) -> Result<(), String> {
        Ok(())
    }
    /// Whether the decision came from the back end's route instead of this screen: the real Link
    /// learns it by polling the device status, and the supervisor must not wait out its own window.
    fn approved(&self) -> bool {
        false
    }
    /// Closes the channel for a device the person refused.
    fn refuse(&mut self) {}
    /// Whether a refused open is permanent for this build (no transport at all).
    fn permanent(&self) -> bool {
        false
    }
}

/// One remote request as the phone sent it, with the credential the backend will check.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HttpRequest {
    pub method: String,
    pub path: String,
    /// The `Host` the phone typed. Recorded, never used to choose a destination.
    pub host: String,
    pub headers: Vec<(String, String)>,
}

/// Where the bridge hands a remote request, and with which headers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Delivery {
    /// Always [`REMOTE_LISTENER`].
    pub authority: &'static str,
    pub method: String,
    pub path: String,
    /// Preserved as metadata; the listener decides what it means.
    pub host: String,
    pub headers: Vec<(String, String)>,
}

/// Who the authenticated session belongs to, learned at `auth-ok` — never from a client header.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionIdentity {
    pub person_id: String,
    pub device_id: String,
}

/// The bridge's registration with the local server, from `POST /api/remote/endpoint`. It lasts for
/// one server run: a restart clears the endpoints, and the bridge registers again before delivering.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Endpoint {
    pub endpoint_id: String,
    pub secret: String,
}

/// The bridge's whole policy: remote traffic goes to the remote listener, the client's identity
/// headers are discarded, and the identity the session proved is the only one delivered. Every
/// request on `3002` is remote by construction; there is no local path to fall into.
pub fn deliver(request: HttpRequest, endpoint: &Endpoint, identity: &SessionIdentity) -> Delivery {
    let mut headers: Vec<(String, String)> = request
        .headers
        .into_iter()
        .filter(|(name, _)| !client_identity_header(name))
        .collect();
    // The listener confere o aparelho a cada pedido; a ponte só diz qual sessão o provou.
    headers.push(("x-turno-endpoint".into(), endpoint.endpoint_id.clone()));
    headers.push(("x-turno-remote".into(), endpoint.secret.clone()));
    headers.push(("x-turno-person".into(), identity.person_id.clone()));
    headers.push(("x-turno-device".into(), identity.device_id.clone()));
    Delivery {
        authority: REMOTE_LISTENER,
        method: request.method,
        path: request.path,
        host: request.host,
        headers,
    }
}

/// Headers a phone must not be able to set: identity, credentials and the forwarding chain. The
/// bridge drops them whatever their case; `Host` stays as metadata and never picks the surface.
fn client_identity_header(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    matches!(
        name.as_str(),
        "authorization"
            | "cookie"
            | "x-turno-person"
            | "x-turno-device"
            | "x-turno-remote"
            | "forwarded"
            | "x-real-ip"
    ) || name.starts_with("x-forwarded-")
        || name.starts_with("proxy-")
}

/// The computer's stable P-256 identity. The private key lives in the system credential store; the
/// public JWK is what the account registers and what the phone pins on first contact.
pub const COMPUTER_KEY_ID: &str = "computer-identity";

pub struct ComputerKey {
    secret: p256::SecretKey,
}

impl ComputerKey {
    pub fn load_or_create(vault: &Vault) -> Result<Self, String> {
        use base64::Engine;
        use p256::pkcs8::{DecodePrivateKey, EncodePrivateKey};
        if let Some(saved) = vault.load(COMPUTER_KEY_ID)? {
            let der = base64::engine::general_purpose::URL_SAFE_NO_PAD
                .decode(saved.as_bytes())
                .map_err(|error| format!("the stored computer key is not readable: {error}"))?;
            let secret = p256::SecretKey::from_pkcs8_der(&der)
                .map_err(|error| format!("the stored computer key is not a P-256 key: {error}"))?;
            return Ok(Self { secret });
        }
        let secret = p256::SecretKey::random(&mut p256::elliptic_curve::rand_core::OsRng);
        let der = secret
            .to_pkcs8_der()
            .map_err(|error| format!("could not encode the computer key: {error}"))?;
        let saved = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(der.as_bytes());
        vault.save(COMPUTER_KEY_ID, &saved)?;
        Ok(Self { secret })
    }

    /// The public JWK the account registers (`{"kty":"EC","crv":"P-256","x":…,"y":…}`).
    pub fn public_key_jwk(&self) -> Result<String, String> {
        let jwk = self.secret.public_key().to_jwk();
        serde_json::to_string(&jwk)
            .map_err(|error| format!("could not write the public key: {error}"))
    }
}

/// The short token the account issues for the signaling role, and where the central listens.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SignalingToken {
    pub token: String,
    pub signaling_url: String,
}

/// Talks to the account server for the role token, then to the central for the computer's key.
pub struct CentralClient {
    account_base: String,
    central_base: String,
    install_token: Option<String>,
}

impl CentralClient {
    pub fn new(account_base: impl Into<String>, central_base: impl Into<String>) -> Self {
        Self {
            account_base: account_base.into(),
            central_base: central_base.into(),
            install_token: None,
        }
    }

    /// On this installation the window's door is the install token (#425), not a cookie: the account
    /// route accepts it as the same local administrator.
    pub fn with_install_token(mut self, install_token: impl Into<String>) -> Self {
        self.install_token = Some(install_token.into());
        self
    }

    /// The central's HTTP origin is only known after the account answers the signaling address.
    pub fn with_central_base(mut self, central_base: impl Into<String>) -> Self {
        self.central_base = central_base.into();
        self
    }

    /// `POST /api/connect/signaling-token` on the account server, authenticated by the account
    /// session (cookie or OAuth bearer), with the computer's own token in its header.
    pub fn signaling_token(
        &self,
        account_bearer: &str,
        computer_token: &str,
    ) -> Result<SignalingToken, String> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Issued {
            token: String,
            signaling_url: String,
        }

        let mut request = crate::install_token::client()
            .map_err(|error| format!("could not build the account client: {error}"))?
            .post(format!(
                "{}/api/connect/signaling-token",
                self.account_base.trim_end_matches('/')
            ))
            .header("X-Turno-Computer-Token", computer_token)
            .json(&serde_json::json!({ "role": "computer" }));
        if !account_bearer.trim().is_empty() {
            request = request.header("Authorization", format!("Bearer {account_bearer}"));
        }
        if let Some(install_token) = &self.install_token {
            request = request.header(crate::install_token::HEADER, install_token);
        }
        let response = request
            .send()
            .map_err(|error| format!("the account server did not answer: {error}"))?;
        let status = response.status();
        if !status.is_success() {
            return Err(format!(
                "the account server refused the signaling token ({status})"
            ));
        }
        let issued: Issued = response
            .json()
            .map_err(|error| format!("the signaling token answer is not readable: {error}"))?;
        if issued.token.is_empty() || issued.signaling_url.is_empty() {
            return Err("the account server issued an empty signaling token".into());
        }
        Ok(SignalingToken {
            token: issued.token,
            signaling_url: issued.signaling_url,
        })
    }

    /// `DELETE /v1/computers/<id>` on the central, with the role token: the switch went off.
    ///
    /// A 404 means the row is already gone, which is the desired state; anything else that is not
    /// 2xx is an error the app can show. The id is the one in the signed token, never a caller's.
    pub fn unregister_computer(
        &self,
        signing: &SignalingToken,
        computer_id: &str,
    ) -> Result<(), String> {
        let response = crate::install_token::client()
            .map_err(|error| format!("could not build the central client: {error}"))?
            .delete(format!(
                "{}/v1/computers/{}",
                self.central_base.trim_end_matches('/'),
                computer_id
            ))
            .header("Authorization", format!("Bearer {}", signing.token))
            .send()
            .map_err(|error| format!("the central did not answer: {error}"))?;
        let status = response.status();
        if status.is_success() || status.as_u16() == 404 {
            return Ok(());
        }
        Err(format!(
            "the central refused to remove the computer ({status})"
        ))
    }

    /// `POST /v1/computers` on the central, with the role token: the public key only.
    pub fn register_computer(
        &self,
        signing: &SignalingToken,
        name: &str,
        public_key_jwk: &str,
    ) -> Result<(), String> {
        let jwk: serde_json::Value = serde_json::from_str(public_key_jwk)
            .map_err(|error| format!("the public key is not JSON: {error}"))?;
        let response = crate::install_token::client()
            .map_err(|error| format!("could not build the central client: {error}"))?
            .post(format!(
                "{}/v1/computers",
                self.central_base.trim_end_matches('/')
            ))
            .header("Authorization", format!("Bearer {}", signing.token))
            .json(&serde_json::json!({ "name": name, "publicKeyJwk": jwk }))
            .send()
            .map_err(|error| format!("the central did not answer: {error}"))?;
        let status = response.status();
        if !status.is_success() {
            return Err(format!("the central refused the computer key ({status})"));
        }
        Ok(())
    }
}

/// The local server and the installation secret the app already proves itself with (#425).
///
/// `connector_start` asks this switch before opening anything: the remote access is off until the
/// person enables it with the two-step code, and a link that opened behind a switch nobody turned on
/// would be the policy living in the window instead of in the back end.
pub struct LocalSurface {
    base: String,
    install_token: String,
    root: std::path::PathBuf,
}

impl LocalSurface {
    /// The deployment the app is showing, its server port, and the secret from the credential store.
    /// Nothing new is stored here: these are the same values the window's own door uses.
    pub fn discover(app: &tauri::AppHandle) -> Result<Self, String> {
        use tauri::Manager;
        let config = app
            .path()
            .app_config_dir()
            .map_err(|error| format!("the app's config folder is not known: {error}"))?;
        let root =
            crate::preparation::selected_root(&config).unwrap_or_else(crate::stack::default_root);
        let ports = crate::env::Ports::read(&root)
            .map_err(|error| format!("this installation's ports could not be read: {error}"))?;
        let install_token = crate::vault::recall(&root, crate::install_token::NAME)
            .map_err(|problem| {
                format!(
                    "the installation secret could not be read: {}",
                    problem.said
                )
            })?
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "this installation has no secret to prove itself with".to_string())?;
        Ok(Self {
            base: format!("http://127.0.0.1:{}", ports.server),
            install_token,
            root,
        })
    }

    /// `GET /api/computers/phones/remote`: the back end's answer, never the window's memory.
    pub fn remote_enabled(&self) -> Result<bool, String> {
        #[derive(serde::Deserialize)]
        struct Access {
            enabled: bool,
        }

        let response = crate::install_token::client()
            .map_err(|error| format!("could not build the local client: {error}"))?
            .get(format!(
                "{}/api/computers/phones/remote",
                self.base.trim_end_matches('/')
            ))
            .header(crate::install_token::HEADER, &self.install_token)
            .send()
            .map_err(|error| format!("the local server did not answer: {error}"))?;
        let status = response.status();
        if !status.is_success() {
            return Err(format!(
                "the local server refused the remote switch ({status})"
            ));
        }
        let access: Access = response
            .json()
            .map_err(|error| format!("the remote switch answer is not readable: {error}"))?;
        Ok(access.enabled)
    }

    /// Everything the transport needs, from the same local server: the role token it mints, the
    /// computer key it registers with the central, and the endpoint secret the bridge delivers with.
    pub fn computer_config(&self) -> Result<crate::remote::link::ComputerConfig, String> {
        let computer_token = crate::vault::recall(&self.root, COMPUTER_TOKEN)
            .map_err(|problem| format!("the computer token could not be read: {}", problem.said))?
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "this installation has no computer token".to_string())?;
        let client = CentralClient::new(&self.base, "").with_install_token(&self.install_token);
        let signing = client.signaling_token("", &computer_token)?;
        let (person_id, computer_id) = signaling_claims(&signing.token)?;
        let central = central_http_origin(&signing.signaling_url)?;
        let key = ComputerKey::load_or_create(&Vault::system(&self.root))?;
        client.with_central_base(central).register_computer(
            &signing,
            &computer_name(),
            &key.public_key_jwk()?,
        )?;
        let endpoint = EndpointClient::new(&self.base, &self.install_token).register()?;
        Ok(crate::remote::link::ComputerConfig {
            signaling_url: signing.signaling_url,
            token: signing.token,
            computer_id,
            person_id,
            endpoint_id: endpoint.endpoint_id,
            endpoint_secret: endpoint.secret,
            server: format!("http://{REMOTE_LISTENER}"),
            local_api: self.base.clone(),
            install_token: self.install_token.clone(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            server_version: env!("CARGO_PKG_VERSION").to_string(),
        })
    }

    /// The switch went off: take this computer out of the account's list on the central.
    ///
    /// The local server still mints the computer token after the switch goes off (the token route
    /// does not read the switch), so this works in the order the app uses: pause the link, remove
    /// the row. The row is what the phone reads; without it the computer is not offered at all.
    pub fn unregister(&self) -> Result<(), String> {
        let computer_token = crate::vault::recall(&self.root, COMPUTER_TOKEN)
            .map_err(|problem| format!("the computer token could not be read: {}", problem.said))?
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "this installation has no computer token".to_string())?;
        let client = CentralClient::new(&self.base, "").with_install_token(&self.install_token);
        let signing = client.signaling_token("", &computer_token)?;
        let (_, computer_id) = signaling_claims(&signing.token)?;
        let central = central_http_origin(&signing.signaling_url)?;
        client
            .with_central_base(central)
            .unregister_computer(&signing, &computer_id)
    }

    #[cfg(test)]
    fn for_test(base: &str, install_token: &str) -> Self {
        Self {
            base: base.into(),
            install_token: install_token.into(),
            root: std::path::PathBuf::new(),
        }
    }
}

/// The account and computer the signed role token names. The central verifies the signature; this
/// process only reads the two fields the hello and the bridge headers must echo.
pub fn signaling_claims(token: &str) -> Result<(String, String), String> {
    use base64::Engine;
    let body = token
        .split_once('.')
        .map(|(body, _)| body)
        .ok_or_else(|| "the signaling token is not signed".to_string())?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(body.as_bytes())
        .map_err(|error| format!("the signaling token is not readable: {error}"))?;
    let claims: serde_json::Value = serde_json::from_slice(&bytes)
        .map_err(|error| format!("the signaling claims are not JSON: {error}"))?;
    if claims["v"].as_u64() != Some(1) || claims["role"].as_str() != Some("computer") {
        return Err("the signaling token is not for this computer".into());
    }
    let account = claims["sub"]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "the signaling token names no account".to_string())?;
    let computer = claims["cid"]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "the signaling token names no computer".to_string())?;
    Ok((account.to_string(), computer.to_string()))
}

/// The central's HTTP origin, from the socket address the account issued (`ws` → `http`).
pub fn central_http_origin(signaling_url: &str) -> Result<String, String> {
    let mut url = reqwest::Url::parse(signaling_url)
        .map_err(|error| format!("the signaling address is not a URL: {error}"))?;
    let scheme = match url.scheme() {
        "ws" | "http" => "http",
        "wss" | "https" => "https",
        other => {
            return Err(format!(
                "the signaling address uses an unknown scheme: {other}"
            ))
        }
    };
    url.set_scheme(scheme)
        .map_err(|_| "the signaling address has an invalid scheme".to_string())?;
    url.set_path("");
    url.set_query(None);
    url.set_fragment(None);
    let origin = url.as_str().trim_end_matches('/').to_string();
    if origin.is_empty() {
        return Err("the signaling address has no origin".into());
    }
    Ok(origin)
}

/// The secret the local server was given for the computer role (`COMPUTER_TOKEN`).
const COMPUTER_TOKEN: &str = "COMPUTER_TOKEN";

fn computer_name() -> String {
    std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .map(|name| name.trim().to_string())
        .ok()
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "This computer".into())
}

/// Registers the bridge with the local server. The server keeps only the hash of the secret and
/// clears every endpoint when it starts, so a restart means a new registration.
pub struct EndpointClient {
    base: String,
    install_token: String,
}

impl EndpointClient {
    pub fn new(base: impl Into<String>, install_token: impl Into<String>) -> Self {
        Self {
            base: base.into(),
            install_token: install_token.into(),
        }
    }

    pub fn register(&self) -> Result<Endpoint, String> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Issued {
            endpoint_id: String,
        }

        // The secret is made here and never leaves this process: the server gets only its hash.
        let mut bytes = [0u8; 32];
        rand::RngCore::fill_bytes(&mut rand::rng(), &mut bytes);
        let secret =
            base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, bytes);
        let secret_hash = {
            use sha2::Digest;
            sha2::Sha256::digest(secret.as_bytes())
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
        };

        let url = format!("{}/api/remote/endpoint", self.base.trim_end_matches('/'));
        let response = crate::install_token::client()
            .map_err(|error| format!("could not build the local client: {error}"))?
            .post(&url)
            .header(crate::install_token::HEADER, &self.install_token)
            .json(&serde_json::json!({ "secretHash": secret_hash }))
            .send()
            .map_err(|error| format!("the local server did not answer: {error}"))?;
        let status = response.status();
        if !status.is_success() {
            return Err(format!(
                "the local server refused the bridge endpoint ({status})"
            ));
        }
        let issued: Issued = response
            .json()
            .map_err(|error| format!("the endpoint answer is not readable: {error}"))?;
        if issued.endpoint_id.is_empty() {
            return Err("the local server issued an empty endpoint".into());
        }
        Ok(Endpoint {
            endpoint_id: issued.endpoint_id,
            secret,
        })
    }
}

/// The bridge's live registration: one per server run, refreshed after a 401 (the server restarted,
/// or the endpoint was retired).
pub struct Endpoints {
    client: EndpointClient,
    current: std::sync::Mutex<Option<Endpoint>>,
}

impl Endpoints {
    pub fn new(client: EndpointClient) -> Self {
        Self {
            client,
            current: std::sync::Mutex::new(None),
        }
    }

    pub fn current(&self) -> Result<Endpoint, String> {
        let mut slot = self
            .current
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(endpoint) = slot.as_ref() {
            return Ok(endpoint.clone());
        }
        let endpoint = self.client.register()?;
        *slot = Some(endpoint.clone());
        Ok(endpoint)
    }

    /// After a 401 from `3002`: the old secret no longer works, so register again before retrying.
    pub fn refresh(&self) -> Result<Endpoint, String> {
        let endpoint = self.client.register()?;
        let mut slot = self
            .current
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *slot = Some(endpoint.clone());
        Ok(endpoint)
    }

    pub fn forget(&self) {
        *self
            .current
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }
}

/// The channel's version handshake, the first thing after the DataChannel opens.
pub const CHANNEL_API: u32 = 1;

#[derive(Debug, serde::Deserialize)]
pub struct ChannelHello {
    pub t: String,
    pub app: String,
    pub api: u32,
}

/// Accepts `{ "t": "hello", "app": "1.2.3", "api": 1 }` and refuses anything else with a sentence
/// the two screens can show: a version mismatch must never break in silence.
pub fn accept_hello(text: &str) -> Result<ChannelHello, String> {
    let hello: ChannelHello = serde_json::from_str(text)
        .map_err(|error| format!("the channel hello is not readable: {error}"))?;
    if hello.t != "hello" {
        return Err(format!("expected a hello, got {:?}", hello.t));
    }
    if hello.app.trim().is_empty() {
        return Err("the app version is empty".into());
    }
    if hello.api != CHANNEL_API {
        return Err(format!(
            "this app speaks channel api {}; this computer speaks {CHANNEL_API}",
            hello.api
        ));
    }
    Ok(hello)
}

/// The `turno.v1` frame: 9 bytes of header, then the payload. The browser and this code share the
/// vectors in `frames-v1.json`; the decoder refuses anything that would make the two sides disagree.
pub const HEADER_BYTES: usize = 9;
pub const MAX_PAYLOAD: usize = 1024 * 1024;
/// A DataChannel message is at most 64 KiB in both directions. A mux frame may be 1 MiB, so the
/// sender cuts it into messages of this size and the decoder puts it back together.
pub const MESSAGE_BYTES: usize = 64 * 1024;

/// The messages one frame travels in. Never empty for a frame, and never over `MESSAGE_BYTES`.
pub fn fragment(frame: &[u8]) -> impl Iterator<Item = &[u8]> {
    frame.chunks(MESSAGE_BYTES)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Open = 0x01,
    Data = 0x02,
    End = 0x03,
    Reset = 0x04,
    Window = 0x05,
    Ping = 0x06,
    Pong = 0x07,
}

impl Kind {
    fn from_byte(byte: u8) -> Result<Self, String> {
        Ok(match byte {
            0x01 => Self::Open,
            0x02 => Self::Data,
            0x03 => Self::End,
            0x04 => Self::Reset,
            0x05 => Self::Window,
            0x06 => Self::Ping,
            0x07 => Self::Pong,
            other => return Err(format!("unknown frame kind {other:#04x}")),
        })
    }

    fn as_byte(self) -> u8 {
        self as u8
    }

    fn is_control(self) -> bool {
        matches!(self, Self::Ping | Self::Pong)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
    pub kind: Kind,
    pub stream: u32,
    pub payload: Vec<u8>,
}

/// Builds one frame, refusing what the other side must also refuse.
pub fn encode(kind: Kind, stream: u32, payload: &[u8]) -> Result<Vec<u8>, String> {
    check(kind, stream, payload.len())?;
    let mut out = Vec::with_capacity(HEADER_BYTES + payload.len());
    out.push(kind.as_byte());
    out.extend_from_slice(&stream.to_be_bytes());
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(payload);
    Ok(out)
}

fn check(kind: Kind, stream: u32, length: usize) -> Result<(), String> {
    if length > MAX_PAYLOAD {
        return Err(format!(
            "frame of {length} bytes is over the {MAX_PAYLOAD} limit"
        ));
    }
    if kind.is_control() {
        if stream != 0 {
            return Err("a ping or pong must use stream 0".into());
        }
        if length != 8 {
            return Err("a ping or pong must carry 8 bytes".into());
        }
    } else if stream == 0 {
        return Err("a stream frame cannot use stream 0".into());
    }
    match kind {
        Kind::End if length != 0 => Err("an end frame carries no payload".into()),
        Kind::Window if length != 4 => Err("a window frame carries exactly 4 bytes".into()),
        Kind::Open if length == 0 => Err("an open frame needs its JSON".into()),
        _ => Ok(()),
    }
}

/// Decodes exactly one frame; trailing bytes are an error.
pub fn decode_one(bytes: &[u8]) -> Result<Frame, String> {
    if bytes.len() < HEADER_BYTES {
        return Err("a frame is at least 9 bytes".into());
    }
    let kind = Kind::from_byte(bytes[0])?;
    let stream = u32::from_be_bytes([bytes[1], bytes[2], bytes[3], bytes[4]]);
    let length = u32::from_be_bytes([bytes[5], bytes[6], bytes[7], bytes[8]]) as usize;
    check(kind, stream, length)?;
    if bytes.len() != HEADER_BYTES + length {
        return Err(format!(
            "the frame says {length} payload bytes but the slice has {}",
            bytes.len().saturating_sub(HEADER_BYTES)
        ));
    }
    Ok(Frame {
        kind,
        stream,
        payload: bytes[HEADER_BYTES..].to_vec(),
    })
}

/// Buffers what arrives and hands back whole frames, so a DataChannel message split or joined by
/// the browser is read the same way.
#[derive(Default)]
pub struct Decoder {
    buffer: Vec<u8>,
}

impl Decoder {
    pub fn push(&mut self, bytes: &[u8]) -> Result<(), String> {
        if self.buffer.len() + bytes.len() > HEADER_BYTES + MAX_PAYLOAD {
            return Err("the frame buffer grew over one maximum frame".into());
        }
        self.buffer.extend_from_slice(bytes);
        Ok(())
    }

    #[allow(clippy::should_implement_trait)]
    pub fn next(&mut self) -> Result<Option<Frame>, String> {
        if self.buffer.len() < HEADER_BYTES {
            return Ok(None);
        }
        let length = u32::from_be_bytes([
            self.buffer[5],
            self.buffer[6],
            self.buffer[7],
            self.buffer[8],
        ]) as usize;
        if length > MAX_PAYLOAD {
            return Err(format!(
                "frame of {length} bytes is over the {MAX_PAYLOAD} limit"
            ));
        }
        if self.buffer.len() < HEADER_BYTES + length {
            return Ok(None);
        }
        let rest = self.buffer.split_off(HEADER_BYTES + length);
        let frame = decode_one(&self.buffer)?;
        self.buffer = rest;
        Ok(Some(frame))
    }
}

/// The supervisor. One session at a time; no process, no port, no file.
pub struct Supervisor {
    link: Box<dyn Link>,
    state: State,
    detail: Option<String>,
    /// The person wants the connector on.
    wanted: bool,
    /// The computer is asleep; cleared by wake, which keeps `wanted`.
    sleeping: bool,
    attempts: u32,
    crashes: VecDeque<Instant>,
    next_attempt: Option<Instant>,
    pending: Option<Pending>,
}

impl Supervisor {
    pub fn new(link: Box<dyn Link>) -> Self {
        Self {
            link,
            state: State::Off,
            detail: None,
            wanted: false,
            sleeping: false,
            attempts: 0,
            crashes: VecDeque::new(),
            next_attempt: None,
            pending: None,
        }
    }

    pub fn status(&self) -> Status {
        Status {
            state: self.state,
            detail: self.detail.clone(),
            pending: self.pending.as_ref().map(|pending| pending.request.clone()),
            attempts: self.attempts,
        }
    }

    /// The person turned the connector on.
    pub fn start(&mut self, now: Instant) -> Status {
        if matches!(
            self.state,
            State::Direct | State::Relay | State::Connecting | State::AwaitingApproval
        ) {
            return self.status();
        }
        self.wanted = true;
        self.sleeping = false;
        self.attempts = 0;
        self.crashes.clear();
        self.next_attempt = None;
        self.attempt(now);
        self.status()
    }

    /// The person turned the connector on, after the back end said whether remote access is enabled.
    /// A false answer — or a switch that could not be read — opens nothing and is what the screen
    /// shows; the policy belongs to the server, not to the button.
    pub fn start_with_switch(&mut self, now: Instant, switch: Result<bool, String>) -> Status {
        match switch {
            Ok(true) => self.start(now),
            Ok(false) => self.switch_refused("remote access is off"),
            Err(error) => self.switch_refused(error),
        }
    }

    /// The person pressed pause: nothing stays open, and nothing starts it again.
    pub fn pause(&mut self) -> Status {
        self.wanted = false;
        self.sleeping = false;
        self.next_attempt = None;
        self.pending = None;
        self.stop_link();
        self.state = State::Paused;
        self.detail = Some("paused".into());
        self.status()
    }

    /// The person pressed restart: close what is open and negotiate again now.
    pub fn restart(&mut self, now: Instant) -> Status {
        self.pending = None;
        self.stop_link();
        self.wanted = true;
        self.sleeping = false;
        self.attempts = 0;
        self.crashes.clear();
        self.next_attempt = None;
        self.attempt(now);
        self.status()
    }

    /// The computer (or an already authorized device) allowed this one: issue the credential and
    /// let the channel go on.
    pub fn approve(&mut self, now: Instant) -> Status {
        let Some(pending) = self.pending.as_ref() else {
            return self.refused("nothing is waiting for approval");
        };
        if now.duration_since(pending.since) >= APPROVAL_WINDOW {
            let name = pending.request.name.clone();
            return self.refuse_pending(format!("the request from {name} expired"));
        }
        match self.link.approve() {
            Ok(()) => {
                self.pending = None;
                self.state = State::Connecting;
                self.detail = Some("this device was allowed".into());
                self.status()
            }
            Err(error) => self.refuse_pending(error),
        }
    }

    /// The person refused: close the channel, and do not retry this device.
    pub fn refuse(&mut self) -> Status {
        match self.pending.take() {
            Some(pending) => self.refuse_pending(format!("{} was refused", pending.request.name)),
            None => self.refused("nothing is waiting for approval"),
        }
    }

    /// The backend revoked this device: close the PeerConnection and the DataChannel at once, and
    /// never retry with the old credential.
    pub fn revoked(&mut self) -> Status {
        self.stop_link();
        self.wanted = false;
        self.sleeping = false;
        self.pending = None;
        self.next_attempt = None;
        self.state = State::Error;
        self.detail = Some("this device was revoked".into());
        self.status()
    }

    /// The computer is going to sleep. A person's pause is not changed by this.
    pub fn sleep(&mut self) -> Status {
        if self.wanted {
            self.sleeping = true;
            self.next_attempt = None;
            self.pending = None;
            self.stop_link();
            self.state = State::Paused;
            self.detail = Some("the computer is asleep".into());
        }
        self.status()
    }

    /// The computer woke. Reconnect at once, without waiting out the backoff clock, which may have
    /// jumped while it slept.
    pub fn wake(&mut self, now: Instant) -> Status {
        if self.sleeping {
            self.sleeping = false;
            if self.wanted {
                self.attempts = 0;
                self.crashes.clear();
                self.next_attempt = None;
                self.attempt(now);
            }
        }
        self.status()
    }

    /// The phone came back — the PWA is visible again and re-offers on the signaling session it
    /// already had. Reconnect at once, reusing the account session, without the backoff. A person's
    /// pause is not undone by this.
    pub fn resume_from_peer(&mut self, now: Instant) -> Status {
        if !self.wanted || self.sleeping || self.state == State::Paused {
            return self.status();
        }
        if self.state == State::Connecting {
            return self.status();
        }
        self.attempts = 0;
        self.crashes.clear();
        self.next_attempt = None;
        self.stop_link();
        self.attempt(now);
        self.status()
    }

    /// One tick: notice a request, a connection, a drop, and start a retry that is due.
    pub fn tick(&mut self, now: Instant) -> Status {
        if let Some(pending) = self.pending.as_ref() {
            if now.duration_since(pending.since) >= APPROVAL_WINDOW {
                let name = pending.request.name.clone();
                return self.refuse_pending(format!("the request from {name} expired"));
            }
        }

        if self.wanted && !self.sleeping {
            if matches!(self.state, State::Connecting | State::AwaitingApproval) {
                if let Some(request) = self.link.pending_device() {
                    if self.pending.is_none() {
                        self.pending = Some(Pending {
                            request,
                            since: now,
                        });
                        self.state = State::AwaitingApproval;
                        self.detail = Some("waiting for the person to allow this device".into());
                    }
                }
            }

            // A real Link learns the person's Permitir from the local server's device route; the
            // supervisor must not keep its own ten-minute window on a decision already taken.
            if self.state == State::AwaitingApproval && self.link.approved() {
                self.pending = None;
                self.state = State::Connecting;
                self.detail = None;
            }

            if self.state == State::AwaitingApproval {
                if let Some(reason) = self.link.failure() {
                    return self.refuse_pending(reason);
                }
            } else {
                match self.state {
                    State::Connecting | State::Direct | State::Relay => {
                        if let Some(mode) = self.link.mode() {
                            self.state = match mode {
                                Mode::Direct => State::Direct,
                                Mode::Relay => State::Relay,
                            };
                            self.detail = None;
                            self.attempts = 0;
                            self.crashes.clear();
                        } else if let Some(reason) = self.link.failure() {
                            self.failed(now, reason);
                        }
                    }
                    State::Retrying => {
                        if let Some(at) = self.next_attempt {
                            if now >= at {
                                self.next_attempt = None;
                                self.attempt(now);
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        self.status()
    }

    /// App exit: close and stay off.
    pub fn shutdown(&mut self) {
        self.wanted = false;
        self.next_attempt = None;
        self.pending = None;
        self.stop_link();
        self.state = State::Off;
    }

    fn attempt(&mut self, now: Instant) {
        self.attempts = self.attempts.saturating_add(1);
        match self.link.open() {
            Ok(()) => {
                self.state = State::Connecting;
                self.detail = None;
                let _ = now;
            }
            Err(error) if self.link.permanent() => {
                self.state = State::Error;
                self.detail = Some(error);
                self.wanted = false;
                self.next_attempt = None;
                self.stop_link();
            }
            Err(error) => self.failed(now, error),
        }
    }

    fn failed(&mut self, now: Instant, reason: String) {
        self.detail = Some(reason);
        self.pending = None;
        if !self.wanted || self.sleeping {
            self.state = if self.sleeping {
                State::Paused
            } else {
                State::Off
            };
            self.next_attempt = None;
            return;
        }
        self.crashes.push_back(now);
        while let Some(first) = self.crashes.front() {
            if now.duration_since(*first) > CRASH_WINDOW {
                self.crashes.pop_front();
            } else {
                break;
            }
        }
        if self.crashes.len() >= CRASH_LIMIT {
            self.state = State::Error;
            self.detail = Some(format!(
                "the connection stopped {CRASH_LIMIT} times in {} seconds; not retrying",
                CRASH_WINDOW.as_secs()
            ));
            self.next_attempt = None;
            self.wanted = false;
            self.stop_link();
            return;
        }
        let wait = backoff(self.attempts.saturating_sub(1));
        self.state = State::Retrying;
        self.next_attempt = Some(now + wait);
        self.stop_link();
    }

    fn refuse_pending(&mut self, reason: String) -> Status {
        self.pending = None;
        self.wanted = false;
        self.next_attempt = None;
        self.link.refuse();
        self.stop_link();
        self.state = State::Off;
        self.detail = Some(reason);
        self.status()
    }

    fn refused(&mut self, reason: &str) -> Status {
        self.state = State::Error;
        self.detail = Some(reason.into());
        self.status()
    }

    /// The back end did not allow the open: close anything that was open and stay off.
    fn switch_refused(&mut self, reason: impl Into<String>) -> Status {
        self.wanted = false;
        self.sleeping = false;
        self.next_attempt = None;
        self.pending = None;
        self.stop_link();
        self.state = State::Error;
        self.detail = Some(reason.into());
        self.status()
    }

    fn stop_link(&mut self) {
        self.link.close();
    }
}

fn backoff(attempts: u32) -> Duration {
    BACKOFF[(attempts as usize).min(BACKOFF.len() - 1)]
}

/// The transport that a build without the WebRTC end still exposes: it refuses to open, with a
/// sentence the status can show. The app ships off; nothing here pretends to connect.
pub struct NotBuilt;

impl Link for NotBuilt {
    fn open(&mut self) -> Result<(), String> {
        Err("the WebRTC transport is not built in this build".into())
    }
    fn close(&mut self) {}
    fn mode(&self) -> Option<Mode> {
        None
    }
    fn failure(&mut self) -> Option<String> {
        None
    }
    fn permanent(&self) -> bool {
        true
    }
}

/// The device credential lives in the operating system's credential store — Keychain on macOS,
/// Credential Manager on Windows — through the same `connected::credentials::Store` the app already
/// uses for its sign-ins. One entry per device id; the connector never writes it to its config or
/// its log.
pub struct Vault(crate::connected::credentials::Store);

impl Vault {
    pub fn system(data_dir: &std::path::Path) -> Self {
        Self(crate::connected::credentials::Store::system(data_dir).namespaced("connector-device"))
    }

    #[cfg(test)]
    fn in_memory() -> Self {
        Self(crate::connected::credentials::Store::of(
            keyring_core::mock::Store::new().expect("keyring's in-memory store"),
        ))
    }

    /// One entry per device, apart from the app's server sign-ins.
    fn key(device_id: &str) -> String {
        format!("connector-device:{device_id}")
    }

    pub fn save(&self, device_id: &str, credential: &str) -> Result<(), String> {
        self.0
            .set(&Self::key(device_id), credential)
            .map_err(problem_text)
    }

    pub fn load(&self, device_id: &str) -> Result<Option<String>, String> {
        self.0.get(&Self::key(device_id)).map_err(problem_text)
    }

    pub fn forget(&self, device_id: &str) -> Result<(), String> {
        self.0.forget(&Self::key(device_id)).map_err(problem_text)
    }
}

fn problem_text(problem: crate::problem::Problem) -> String {
    match problem.detail {
        Some(detail) => format!("{}\n{detail}", problem.said),
        None => problem.said,
    }
}

/// What the Windows Firewall dialog cannot say itself: what to allow, and why. The dialog's words
/// are Windows'; these are the app's, shown before the system asks.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FirewallNotice {
    pub pt: &'static str,
    pub en: &'static str,
}

pub fn firewall_notice() -> FirewallNotice {
    FirewallNotice {
        pt: "O Windows vai perguntar se o Turno pode se comunicar na rede. Marque \"Redes privadas\" e permita: sem isso o celular não encontra este computador na mesma Wi-Fi. Em rede pública, o Turno usa o repasse (TURN) e não precisa de entrada.",
        en: "Windows will ask whether Turno may communicate on the network. Allow it on \"Private networks\": without that the phone cannot find this computer on the same Wi-Fi. On a public network Turno uses the relay (TURN) and needs no inbound access.",
    }
}

#[tauri::command]
pub fn connector_firewall_notice() -> FirewallNotice {
    firewall_notice()
}

/// Today's remote mode has no voice from the phone; the two screens say so before anything else.
/// Later the Mac can issue an ephemeral xAI token over the channel, so the key never leaves it; if
/// xAI has no ephemeral token, this stays off.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct VoiceNotice {
    pub pt: &'static str,
    pub en: &'static str,
}

pub fn remote_voice_notice() -> VoiceNotice {
    VoiceNotice {
        pt: "No modo remoto, a voz do celular fica desligada nesta versão. O computador continua falando; o celular não envia áudio até existir um token efêmero da xAI.",
        en: "In remote mode the phone's voice is off in this version. The computer still speaks; the phone sends no audio until an ephemeral xAI token exists.",
    }
}

#[tauri::command]
pub fn connector_remote_voice_notice() -> VoiceNotice {
    remote_voice_notice()
}

// -- The real transport the app runs. ------------------------------------------------------------

/// The production `Link`: `run_computer` on its own Tokio runtime, fed to the supervisor as it
/// happens. The app has one of these from the plugin's setup; `connector_start` gives it the config
/// the local server issued (`configure`) and then asks the supervisor to open.
#[derive(Clone, Default)]
pub struct AppLink(std::sync::Arc<Mutex<AppLinkState>>);

#[derive(Default)]
struct AppLinkState {
    config: Option<crate::remote::link::ComputerConfig>,
    run: Option<AppRun>,
    pending: Option<DeviceRequest>,
    approved: bool,
    mode: Option<Mode>,
    failure: Option<String>,
}

struct AppRun {
    runtime: tokio::runtime::Runtime,
    events: tokio::sync::mpsc::UnboundedReceiver<crate::remote::link::LinkEvent>,
}

impl AppLink {
    /// What `connector_start` hands the transport before it opens: the role token, the endpoint and
    /// where the local server listens. Nothing here is persisted; the next start asks again.
    pub fn configure(&self, config: crate::remote::link::ComputerConfig) {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .config = Some(config);
    }

    /// Applies everything the transport said since the last call; the supervisor asks one view at a
    /// time, so every accessor funnels through here.
    fn drain(&self) {
        let mut state = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let events: Vec<_> = {
            let Some(run) = state.run.as_mut() else {
                return;
            };
            let mut events = Vec::new();
            while let Ok(event) = run.events.try_recv() {
                events.push(event);
            }
            events
        };
        for event in events {
            match event {
                crate::remote::link::LinkEvent::Pending(request) => {
                    state.pending = Some(request);
                    state.approved = false;
                }
                crate::remote::link::LinkEvent::Approved => {
                    state.pending = None;
                    state.approved = true;
                }
                crate::remote::link::LinkEvent::Route(mode) => {
                    state.mode = Some(mode);
                }
            }
        }
    }

    #[cfg(test)]
    fn set_pending_for_test(&self, request: DeviceRequest) {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .pending = Some(request);
    }
}

impl Link for AppLink {
    fn open(&mut self) -> Result<(), String> {
        let config = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .config
            .clone()
            .ok_or_else(|| "the remote channel has no computer configuration yet".to_string())?;

        let mut state = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(previous) = state.run.take() {
            previous
                .runtime
                .shutdown_timeout(Duration::from_millis(200));
        }
        let (requests, _requests_receiver) = tokio::sync::mpsc::unbounded_channel();
        let (events, events_receiver) = tokio::sync::mpsc::unbounded_channel();
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .map_err(|error| format!("the remote runtime did not start: {error}"))?;
        let shared = self.0.clone();
        runtime.spawn(async move {
            let failure =
                match crate::remote::link::run_computer_with_events(config, requests, Some(events))
                    .await
                {
                    Ok(()) => "the remote channel ended".to_string(),
                    Err(error) => error,
                };
            let mut state = shared
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            // The task is the run: nothing it said before ending is still true.
            state.mode = None;
            state.pending = None;
            state.failure = Some(failure);
        });

        state.pending = None;
        state.approved = false;
        state.mode = None;
        state.failure = None;
        state.run = Some(AppRun {
            runtime,
            events: events_receiver,
        });
        Ok(())
    }

    fn close(&mut self) {
        let mut state = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(run) = state.run.take() {
            run.runtime.shutdown_timeout(Duration::from_millis(200));
        }
        state.pending = None;
        state.approved = false;
        state.mode = None;
    }

    fn mode(&self) -> Option<Mode> {
        self.drain();
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .mode
    }

    fn failure(&mut self) -> Option<String> {
        self.drain();
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .failure
            .take()
    }

    fn pending_device(&self) -> Option<DeviceRequest> {
        self.drain();
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .pending
            .clone()
    }

    fn approved(&self) -> bool {
        self.drain();
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .approved
    }

    fn approve(&mut self) -> Result<(), String> {
        let (device_id, local_api, install_token) = {
            let state = self
                .0
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let device_id = state
                .pending
                .as_ref()
                .ok_or_else(|| "nothing is waiting for approval".to_string())?
                .device_id
                .clone();
            let config = state
                .config
                .as_ref()
                .ok_or_else(|| "the remote channel has no configuration".to_string())?;
            (
                device_id,
                config.local_api.clone(),
                config.install_token.clone(),
            )
        };
        // The person pressed Permitir on the computer's own window: the decision still goes through
        // the server's device route, so the phone's poll sees it and the screen stays the authority.
        let response = crate::install_token::client()
            .map_err(|error| format!("could not build the local client: {error}"))?
            .post(format!(
                "{}/api/remote/devices/{device_id}/approve",
                local_api.trim_end_matches('/')
            ))
            .header(crate::install_token::HEADER, install_token)
            .send()
            .map_err(|error| format!("the local server did not answer: {error}"))?;
        if !response.status().is_success() {
            return Err(format!(
                "the local server refused the approval ({})",
                response.status()
            ));
        }
        Ok(())
    }
}

// -- The app side: commands and the ticker. -----------------------------------------------------

use std::sync::{Mutex, MutexGuard};

pub struct ConnectorState {
    supervisor: Mutex<Supervisor>,
    link: AppLink,
}

impl ConnectorState {
    fn new(supervisor: Supervisor, link: AppLink) -> Self {
        Self {
            supervisor: Mutex::new(supervisor),
            link,
        }
    }

    fn lock(&self) -> MutexGuard<'_, Supervisor> {
        self.supervisor
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Hands the config to the same transport the supervisor drives; `start` then opens it.
    fn configure(&self, config: crate::remote::link::ComputerConfig) {
        self.link.configure(config);
    }
}

#[tauri::command]
pub fn connector_status(state: tauri::State<'_, ConnectorState>) -> Status {
    state.lock().status()
}

/// The switch on, callable from the app page as well as from the connector's own command.
pub fn start(app: &tauri::AppHandle) -> Status {
    use tauri::Manager;
    let state = app.state::<ConnectorState>();
    let ready = LocalSurface::discover(app).and_then(|surface| {
        if !surface.remote_enabled()? {
            return Ok(None);
        }
        surface.computer_config().map(Some)
    });
    match ready {
        Ok(Some(config)) => {
            state.configure(config);
            state.lock().start(Instant::now())
        }
        Ok(None) => state.lock().switch_refused("remote access is off"),
        Err(error) => state.lock().switch_refused(error),
    }
}

/// The switch off: stop the link. The row is removed by `unpublish` separately.
pub fn pause(app: &tauri::AppHandle) -> Status {
    use tauri::Manager;
    app.state::<ConnectorState>().lock().pause()
}

/// The switch off, second half: remove the computer from the account's list on the central.
pub fn unpublish(app: &tauri::AppHandle) -> Result<(), String> {
    LocalSurface::discover(app)?.unregister()
}

#[tauri::command]
pub fn connector_start(app: tauri::AppHandle, _state: tauri::State<'_, ConnectorState>) -> Status {
    start(&app)
}

#[tauri::command]
pub fn connector_pause(app: tauri::AppHandle) -> Status {
    pause(&app)
}

/// The switch went off in the app: remove the computer from the account's list on the central.
///
/// A separate command from `connector_pause`, because pausing only stops the link and is also what
/// the app does when it is merely going to sleep. The switch owns the row; an offline computer
/// that is still published is one the phone sees and cannot reach.
#[tauri::command]
pub fn connector_unpublish(app: tauri::AppHandle) -> Result<(), String> {
    unpublish(&app)
}

/// The computer's own window allowed the device that was waiting.
#[tauri::command]
pub fn connector_approve(state: tauri::State<'_, ConnectorState>) -> Status {
    state.lock().approve(Instant::now())
}

/// The computer's own window refused it; the channel closes and is not retried.
#[tauri::command]
pub fn connector_refuse(state: tauri::State<'_, ConnectorState>) -> Status {
    state.lock().refuse()
}

#[tauri::command]
pub fn connector_restart(state: tauri::State<'_, ConnectorState>) -> Status {
    state.lock().restart(Instant::now())
}

/// Registers the connector's commands and ticker. Off by default.
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("connector")
        .setup(|app, _api| {
            use tauri::Manager;
            let link = AppLink::default();
            app.manage(ConnectorState::new(
                Supervisor::new(Box::new(link.clone())),
                link,
            ));
            start_ticker(app.clone());
            #[cfg(target_os = "macos")]
            observe_power(app.clone());
            #[cfg(windows)]
            observe_power(app.clone());
            Ok(())
        })
        .on_event(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                use tauri::Manager;
                if let Some(state) = app.try_state::<ConnectorState>() {
                    state.lock().shutdown();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            connector_status,
            connector_start,
            connector_pause,
            connector_unpublish,
            connector_approve,
            connector_refuse,
            connector_restart,
            connector_firewall_notice,
            connector_remote_voice_notice
        ])
        .build()
}

fn start_ticker(app: tauri::AppHandle<tauri::Wry>) {
    use tauri::{Emitter, Manager};
    std::thread::spawn(move || {
        let mut last: Option<State> = None;
        loop {
            std::thread::sleep(Duration::from_millis(500));
            let Some(state) = app.try_state::<ConnectorState>() else {
                return;
            };
            let status = state.lock().tick(Instant::now());
            if last != Some(status.state) {
                last = Some(status.state);
                if status.state == State::AwaitingApproval {
                    if let Some(pending) = &status.pending {
                        // The system notification is the request the person sees without the window.
                        use tauri_plugin_notification::NotificationExt;
                        let _ = app
                            .notification()
                            .builder()
                            .title("Pedido de acesso ao seu Turno")
                            .body(format!(
                                "{} ({}) quer acessar. Abra o Turno para permitir ou recusar.",
                                pending.name, pending.system
                            ))
                            .show();
                    }
                }
                let _ = app.emit("connector-status", &status);
            }
        }
    });
}

/// macOS puts the machine to sleep with `NSWorkspaceWillSleepNotification` and wakes it with
/// `NSWorkspaceDidWakeNotification`. The blocks act on the supervisor and emit from any thread.
#[cfg(target_os = "macos")]
fn observe_power(app: tauri::AppHandle<tauri::Wry>) {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use tauri::{Emitter, Manager};

    let sleep_app = app.clone();
    let sleep = block2::RcBlock::new(move |_: *mut AnyObject| {
        if let Some(state) = sleep_app.try_state::<ConnectorState>() {
            let status = state.lock().sleep();
            let _ = sleep_app.emit("connector-status", &status);
        }
    });
    let wake_app = app.clone();
    let wake = block2::RcBlock::new(move |_: *mut AnyObject| {
        if let Some(state) = wake_app.try_state::<ConnectorState>() {
            let status = state.lock().wake(Instant::now());
            let _ = wake_app.emit("connector-status", &status);
        }
    });

    // SAFETY: on the main thread (the plugin's setup), with AppKit's own workspace notification
    // center. The center copies the blocks and keeps them for the app's lifetime; the observers are
    // leaked on purpose because they live exactly as long as the app.
    unsafe {
        let workspace: *mut AnyObject =
            objc2::msg_send![objc2::class!(NSWorkspace), sharedWorkspace];
        if workspace.is_null() {
            return;
        }
        let center: *mut AnyObject = objc2::msg_send![workspace, notificationCenter];
        if center.is_null() {
            return;
        }
        let _sleep_observer: Retained<AnyObject> = objc2::msg_send![
            center,
            addObserverForName: objc2_foundation::ns_string!("NSWorkspaceWillSleepNotification"),
            object: std::ptr::null_mut::<AnyObject>(),
            queue: std::ptr::null_mut::<AnyObject>(),
            usingBlock: &*sleep
        ];
        let _wake_observer: Retained<AnyObject> = objc2::msg_send![
            center,
            addObserverForName: objc2_foundation::ns_string!("NSWorkspaceDidWakeNotification"),
            object: std::ptr::null_mut::<AnyObject>(),
            queue: std::ptr::null_mut::<AnyObject>(),
            usingBlock: &*wake
        ];
        std::mem::forget(_sleep_observer);
        std::mem::forget(_wake_observer);
    }
}

/// Windows puts the machine to sleep with `WM_POWERBROADCAST` and `PBT_APMSUSPEND`, and wakes it
/// with `PBT_APMRESUMEAUTOMATIC` (and `PBT_APMRESUMESUSPEND`). The window's own procedure sees them
/// first, as on macOS; the state is behind the same mutex. Not compiled on this Mac — the Windows
/// build is `cargo-xwin` + NSIS, and the pre-review has to run it there.
#[cfg(windows)]
static POWER_APP: std::sync::OnceLock<tauri::AppHandle<tauri::Wry>> = std::sync::OnceLock::new();

#[cfg(windows)]
fn observe_power(app: tauri::AppHandle<tauri::Wry>) {
    use tauri::Manager;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::SetWindowSubclass;

    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let _ = POWER_APP.set(app);
    // SAFETY: this runs on the window's own thread; the procedure keeps no per-window state.
    unsafe {
        let _ = SetWindowSubclass(HWND(hwnd.0 as *mut _), Some(power_subclass), 0x0A18, 0);
    }
}

#[cfg(windows)]
unsafe extern "system" fn power_subclass(
    hwnd: windows::Win32::Foundation::HWND,
    message: u32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
    _id: usize,
    _data: usize,
) -> windows::Win32::Foundation::LRESULT {
    use tauri::{Emitter, Manager};
    use windows::Win32::Foundation::LRESULT;
    use windows::Win32::UI::Shell::DefSubclassProc;

    const WM_POWERBROADCAST: u32 = 0x0218;
    const PBT_APMSUSPEND: usize = 0x0004;
    const PBT_APMRESUMESUSPEND: usize = 0x0007;
    const PBT_APMRESUMEAUTOMATIC: usize = 0x0012;

    if message == WM_POWERBROADCAST {
        if let Some(app) = POWER_APP.get() {
            if let Some(state) = app.try_state::<ConnectorState>() {
                let status = match wparam.0 {
                    PBT_APMSUSPEND => state.lock().sleep(),
                    PBT_APMRESUMESUSPEND | PBT_APMRESUMEAUTOMATIC => {
                        state.lock().wake(Instant::now())
                    }
                    _ => return DefSubclassProc(hwnd, message, wparam, lparam),
                };
                let _ = app.emit("connector-status", &status);
                return LRESULT(1);
            }
        }
    }
    // SAFETY: called by Windows on the window's own thread with its own message.
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    enum Outcome {
        Connect(Mode),
        Fail(&'static str),
    }

    /// The transport double: opens and closes are counted, and each open pops a scripted outcome.
    #[derive(Default)]
    struct FakeLink {
        outcomes: VecDeque<Outcome>,
        opens: usize,
        closes: usize,
        mode: Option<Mode>,
        failure: Option<String>,
        pending: Option<DeviceRequest>,
        approved: usize,
        refused: usize,
    }

    impl FakeLink {
        fn script(outcomes: Vec<Outcome>) -> Self {
            Self {
                outcomes: outcomes.into(),
                ..Self::default()
            }
        }

        fn drop_connection(&mut self) {
            self.mode = None;
            self.failure = Some("the peer went away".into());
        }
    }

    impl Link for FakeLink {
        fn open(&mut self) -> Result<(), String> {
            self.opens += 1;
            match self.outcomes.pop_front() {
                Some(Outcome::Connect(mode)) => {
                    self.mode = Some(mode);
                    Ok(())
                }
                Some(Outcome::Fail(reason)) => Err(reason.to_string()),
                None => Ok(()),
            }
        }
        fn close(&mut self) {
            self.closes += 1;
            self.mode = None;
        }
        fn mode(&self) -> Option<Mode> {
            self.mode
        }
        fn failure(&mut self) -> Option<String> {
            self.failure.take()
        }
        fn pending_device(&self) -> Option<DeviceRequest> {
            self.pending.clone()
        }
        fn approve(&mut self) -> Result<(), String> {
            self.approved += 1;
            // The credential is issued: the device is no longer "pending".
            self.pending = None;
            Ok(())
        }
        fn approved(&self) -> bool {
            self.approved > 0
        }
        fn refuse(&mut self) {
            self.refused += 1;
        }
    }

    type Shared = std::sync::Arc<std::sync::Mutex<FakeLink>>;

    #[derive(Clone, Default)]
    struct Handle(Shared);

    impl Link for Handle {
        fn open(&mut self) -> Result<(), String> {
            self.0.lock().unwrap().open()
        }
        fn close(&mut self) {
            self.0.lock().unwrap().close()
        }
        fn mode(&self) -> Option<Mode> {
            self.0.lock().unwrap().mode()
        }
        fn failure(&mut self) -> Option<String> {
            self.0.lock().unwrap().failure()
        }
        fn pending_device(&self) -> Option<DeviceRequest> {
            self.0.lock().unwrap().pending_device()
        }
        fn approve(&mut self) -> Result<(), String> {
            self.0.lock().unwrap().approve()
        }
        fn approved(&self) -> bool {
            self.0.lock().unwrap().approved()
        }
        fn refuse(&mut self) {
            self.0.lock().unwrap().refuse()
        }
    }

    fn with_link(outcomes: Vec<Outcome>) -> (Supervisor, Shared) {
        let link: Shared = std::sync::Arc::new(std::sync::Mutex::new(FakeLink::script(outcomes)));
        (Supervisor::new(Box::new(Handle(link.clone()))), link)
    }

    #[test]
    fn the_switch_asks_the_local_server_with_the_installation_secret() {
        let (base, server) = one_shot_server("200 OK", r#"{"enabled":true}"#);
        assert!(LocalSurface::for_test(&base, "install-secret-123")
            .remote_enabled()
            .unwrap());
        let seen = server.join().unwrap().to_lowercase();
        assert!(
            seen.starts_with("get /api/computers/phones/remote "),
            "{seen}"
        );
        assert!(
            seen.contains("x-openbot-install-token: install-secret-123"),
            "{seen}"
        );

        let (base, server) = one_shot_server("200 OK", r#"{"enabled":false}"#);
        assert!(!LocalSurface::for_test(&base, "t").remote_enabled().unwrap());
        server.join().unwrap();
    }

    #[test]
    fn a_switch_the_server_refuses_is_an_error_not_a_guess() {
        let (base, server) = one_shot_server("503 Service Unavailable", r#"{"error":"no"}"#);
        let error = LocalSurface::for_test(&base, "t")
            .remote_enabled()
            .unwrap_err();
        assert!(error.contains("503"), "{error}");
        server.join().unwrap();
    }

    #[test]
    fn the_switch_holds_the_link_closed_when_remote_is_off() {
        let (mut supervisor, link) = with_link(vec![Outcome::Connect(Mode::Direct)]);
        let status = supervisor.start_with_switch(Instant::now(), Ok(false));
        assert_eq!(status.state, State::Error);
        assert_eq!(status.detail.as_deref(), Some("remote access is off"));
        assert_eq!(link.lock().unwrap().opens, 0);
        // It does not retry on its own either.
        supervisor.tick(Instant::now() + Duration::from_secs(120));
        assert_eq!(link.lock().unwrap().opens, 0);
    }

    #[test]
    fn the_switch_lets_the_link_open_when_remote_is_on() {
        let (mut supervisor, link) = with_link(vec![Outcome::Connect(Mode::Direct)]);
        let status = supervisor.start_with_switch(Instant::now(), Ok(true));
        assert_eq!(status.state, State::Connecting);
        assert_eq!(link.lock().unwrap().opens, 1);
        assert_eq!(supervisor.tick(Instant::now()).state, State::Direct);
    }

    fn app_link_config(
        signaling_url: &str,
        local_api: &str,
    ) -> crate::remote::link::ComputerConfig {
        crate::remote::link::ComputerConfig {
            signaling_url: signaling_url.into(),
            token: "token".into(),
            computer_id: "mac-1".into(),
            person_id: "person-1".into(),
            endpoint_id: "endpoint-1".into(),
            endpoint_secret: "secret-1".into(),
            server: "http://127.0.0.1:3002".into(),
            local_api: local_api.into(),
            install_token: "install-1".into(),
            app_version: "0.0.0".into(),
            server_version: "0.0.0".into(),
        }
    }

    #[test]
    fn the_app_link_approves_through_the_local_device_route() {
        let (base, server) = one_shot_server("200 OK", "{}");
        let link = AppLink::default();
        link.configure(app_link_config("ws://127.0.0.1:1/v1/signal", &base));
        link.set_pending_for_test(request());
        let mut handle = link.clone();
        handle.approve().expect("the approval route answers");
        let seen = server.join().unwrap().to_lowercase();
        assert!(
            seen.starts_with("post /api/remote/devices/phone-2/approve "),
            "{seen}"
        );
        assert!(
            seen.contains("x-openbot-install-token: install-1"),
            "{seen}"
        );
    }

    #[test]
    fn the_app_link_reports_a_socket_that_did_not_open_and_can_be_closed() {
        let link = AppLink::default();
        link.configure(app_link_config(
            "ws://127.0.0.1:1/v1/signal",
            "http://127.0.0.1:3001",
        ));
        let mut handle = link.clone();
        handle.open().expect("the runtime starts");
        let deadline = Instant::now() + Duration::from_secs(5);
        let failure = loop {
            if let Some(failure) = handle.failure() {
                break failure;
            }
            assert!(
                Instant::now() < deadline,
                "the app link never reported the dead socket"
            );
            std::thread::sleep(Duration::from_millis(20));
        };
        assert!(
            failure.contains("the signaling socket did not open"),
            "{failure}"
        );
        handle.close();
        assert_eq!(handle.mode(), None);
    }

    #[test]
    fn a_switch_that_cannot_be_read_keeps_the_link_closed() {
        let (mut supervisor, link) = with_link(vec![Outcome::Connect(Mode::Direct)]);
        let status = supervisor.start_with_switch(
            Instant::now(),
            Err("the local server did not answer".into()),
        );
        assert_eq!(status.state, State::Error);
        assert_eq!(
            status.detail.as_deref(),
            Some("the local server did not answer")
        );
        assert_eq!(link.lock().unwrap().opens, 0);
    }

    #[test]
    fn a_direct_channel_is_direct_and_a_relayed_one_is_relay() {
        let (mut supervisor, link) = with_link(vec![Outcome::Connect(Mode::Direct)]);
        assert_eq!(supervisor.start(Instant::now()).state, State::Connecting);
        assert_eq!(supervisor.tick(Instant::now()).state, State::Direct);
        assert_eq!(link.lock().unwrap().opens, 1);

        let (mut supervisor, _) = with_link(vec![Outcome::Connect(Mode::Relay)]);
        supervisor.start(Instant::now());
        assert_eq!(supervisor.tick(Instant::now()).state, State::Relay);
    }

    #[test]
    fn a_drop_waits_out_the_ladder_and_reconnects() {
        let (mut supervisor, link) = with_link(vec![
            Outcome::Fail("no path"),
            Outcome::Connect(Mode::Direct),
        ]);
        let start = Instant::now();
        supervisor.start(start);
        let status = supervisor.tick(start);
        assert_eq!(status.state, State::Retrying);
        assert_eq!(status.attempts, 1);

        // Before the second, nothing happens.
        assert_eq!(
            supervisor.tick(start + Duration::from_millis(300)).state,
            State::Retrying
        );
        assert_eq!(link.lock().unwrap().opens, 1);

        // At one second the second attempt starts and connects.
        let status = supervisor.tick(start + Duration::from_secs(1));
        assert_eq!(status.state, State::Connecting);
        assert_eq!(
            supervisor.tick(start + Duration::from_secs(1)).state,
            State::Direct
        );
        assert_eq!(link.lock().unwrap().opens, 2);
    }

    #[test]
    fn five_stops_in_a_minute_are_an_error_and_it_stops_insisting() {
        let (mut supervisor, link) = with_link(vec![
            Outcome::Fail("a"),
            Outcome::Fail("b"),
            Outcome::Fail("c"),
            Outcome::Fail("d"),
            Outcome::Fail("e"),
            Outcome::Fail("sixth"),
        ]);
        let start = Instant::now();
        supervisor.start(start);
        for step in [0u64, 1, 2, 5, 15, 30] {
            let now = start + Duration::from_secs(step);
            for _ in 0..4 {
                let status = supervisor.tick(now);
                if status.state == State::Error {
                    break;
                }
            }
        }
        let status = supervisor.tick(start + Duration::from_secs(60));
        assert_eq!(status.state, State::Error, "{status:?}");
        assert_eq!(link.lock().unwrap().opens, CRASH_LIMIT);
        // No sixth attempt after the brake, even much later.
        assert_eq!(
            supervisor.tick(start + Duration::from_secs(600)).state,
            State::Error
        );
        assert_eq!(link.lock().unwrap().opens, CRASH_LIMIT);
    }

    #[test]
    fn pause_closes_and_no_tick_reopens_it() {
        let (mut supervisor, link) = with_link(vec![Outcome::Connect(Mode::Direct)]);
        supervisor.start(Instant::now());
        supervisor.tick(Instant::now());
        let before = link.lock().unwrap().closes;
        let paused = supervisor.pause();
        assert_eq!(paused.state, State::Paused);
        assert_eq!(link.lock().unwrap().closes, before + 1);
        for _ in 0..3 {
            assert_eq!(supervisor.tick(Instant::now()).state, State::Paused);
        }
        assert_eq!(link.lock().unwrap().opens, 1);
    }

    #[test]
    fn sleep_closes_and_wake_reconnects_at_once() {
        let (mut supervisor, link) = with_link(vec![
            Outcome::Connect(Mode::Direct),
            Outcome::Connect(Mode::Relay),
        ]);
        supervisor.start(Instant::now());
        supervisor.tick(Instant::now());
        assert_eq!(supervisor.sleep().state, State::Paused);
        assert_eq!(link.lock().unwrap().mode, None);

        // Wake after a long sleep: an immediate attempt, not the backoff clock.
        assert_eq!(supervisor.wake(Instant::now()).state, State::Connecting);
        assert_eq!(link.lock().unwrap().opens, 2);
        assert_eq!(supervisor.tick(Instant::now()).state, State::Relay);
    }

    #[test]
    fn a_wake_after_an_explicit_pause_starts_nothing() {
        let (mut supervisor, link) = with_link(vec![Outcome::Connect(Mode::Direct)]);
        supervisor.start(Instant::now());
        supervisor.tick(Instant::now());
        supervisor.pause();
        supervisor.wake(Instant::now());
        assert_eq!(supervisor.status().state, State::Paused);
        assert_eq!(link.lock().unwrap().opens, 1);
    }

    #[test]
    fn a_connection_that_drops_after_being_up_retries() {
        let (mut supervisor, link) = with_link(vec![
            Outcome::Connect(Mode::Direct),
            Outcome::Connect(Mode::Direct),
        ]);
        supervisor.start(Instant::now());
        supervisor.tick(Instant::now());
        link.lock().unwrap().drop_connection();
        let now = Instant::now();
        assert_eq!(supervisor.tick(now).state, State::Retrying);
        assert_eq!(
            supervisor.tick(now + Duration::from_secs(1)).state,
            State::Connecting
        );
    }

    #[test]
    fn the_backoff_is_the_approved_ladder() {
        let seconds: Vec<u64> = (0..7).map(|n| backoff(n).as_secs()).collect();
        assert_eq!(seconds, vec![1, 2, 5, 15, 30, 30, 30]);
    }

    fn request() -> DeviceRequest {
        DeviceRequest {
            device_id: "phone-2".into(),
            name: "iPhone de Ana".into(),
            system: "iOS 18".into(),
            city: Some("São Paulo".into()),
        }
    }

    #[test]
    fn an_unknown_device_waits_for_the_person() {
        let (mut supervisor, link) = with_link(vec![Outcome::Connect(Mode::Direct)]);
        let now = Instant::now();
        supervisor.start(now);
        link.lock().unwrap().pending = Some(request());
        let status = supervisor.tick(now);
        assert_eq!(status.state, State::AwaitingApproval);
        assert_eq!(status.pending, Some(request()));
        assert_eq!(link.lock().unwrap().approved, 0, "it approved by itself");

        let approved = supervisor.approve(now);
        assert_eq!(approved.state, State::Connecting);
        assert_eq!(link.lock().unwrap().approved, 1);
        assert_eq!(supervisor.tick(now).state, State::Direct);
    }

    #[test]
    fn a_route_approval_ends_the_wait_without_this_screen() {
        let (mut supervisor, link) = with_link(vec![Outcome::Connect(Mode::Direct)]);
        let now = Instant::now();
        supervisor.start(now);
        link.lock().unwrap().pending = Some(request());
        assert_eq!(supervisor.tick(now).state, State::AwaitingApproval);
        assert_eq!(link.lock().unwrap().approved, 0);
        // The person pressed Permitir on the Prisma screen: the local server's route approved it,
        // and the Link learned it from the device status (its own `approve` was never called).
        link.lock().unwrap().approved = 1;
        let status = supervisor.tick(now);
        assert_eq!(status.state, State::Direct, "{status:?}");
        assert_eq!(status.pending, None);
    }

    #[test]
    fn a_refused_device_is_closed_and_not_retried() {
        let (mut supervisor, link) = with_link(vec![Outcome::Connect(Mode::Direct)]);
        let now = Instant::now();
        supervisor.start(now);
        link.lock().unwrap().pending = Some(request());
        supervisor.tick(now);

        let refused = supervisor.refuse();
        assert_eq!(refused.state, State::Off);
        assert_eq!(link.lock().unwrap().refused, 1);
        assert_eq!(link.lock().unwrap().mode, None);
        let opens = link.lock().unwrap().opens;
        assert_eq!(
            supervisor.tick(now + Duration::from_secs(60)).state,
            State::Off
        );
        assert_eq!(link.lock().unwrap().opens, opens);
    }

    #[test]
    fn a_request_expires_after_ten_minutes() {
        let (mut supervisor, link) = with_link(vec![Outcome::Connect(Mode::Direct)]);
        let now = Instant::now();
        supervisor.start(now);
        link.lock().unwrap().pending = Some(request());
        assert_eq!(supervisor.tick(now).state, State::AwaitingApproval);

        let status = supervisor.tick(now + APPROVAL_WINDOW);
        assert_eq!(status.state, State::Off, "{status:?}");
        assert!(status.detail.unwrap_or_default().contains("expired"));
        assert_eq!(link.lock().unwrap().refused, 1);
        assert_eq!(
            supervisor
                .tick(now + APPROVAL_WINDOW + Duration::from_secs(1))
                .state,
            State::Off
        );
    }

    #[test]
    fn approving_nothing_is_an_error_not_a_silent_success() {
        let (mut supervisor, _) = with_link(vec![]);
        let status = supervisor.approve(Instant::now());
        assert_eq!(status.state, State::Error);
        assert!(status.detail.unwrap_or_default().contains("nothing"));
    }

    #[test]
    fn the_bridge_always_delivers_to_the_remote_listener() {
        // Even a request that claims to be local goes to 3002: the loopback is not a credential.
        for host in [
            "127.0.0.1:3001",
            "localhost:3001",
            "alice.pessoa.turnoagents.com",
        ] {
            let delivery = deliver(
                HttpRequest {
                    method: "GET".into(),
                    path: "/health".into(),
                    host: host.into(),
                    headers: vec![],
                },
                &Endpoint {
                    endpoint_id: "endpoint-1".into(),
                    secret: "run-secret".into(),
                },
                &SessionIdentity {
                    person_id: "person-a".into(),
                    device_id: "phone-1".into(),
                },
            );
            assert_eq!(delivery.authority, REMOTE_LISTENER);
            assert_eq!(delivery.host, host);
        }
    }

    #[test]
    fn the_bridge_discards_the_client_identity_and_sets_the_proved_one() {
        // The phone tries to name itself and to chain a proxy; everything of that kind is dropped,
        // and only the identity the auth-ok proved reaches the backend.
        let endpoint = Endpoint {
            endpoint_id: "endpoint-1".into(),
            secret: "run-secret".into(),
        };
        let identity = SessionIdentity {
            person_id: "person-a".into(),
            device_id: "phone-1".into(),
        };
        let delivery = deliver(
            HttpRequest {
                method: "GET".into(),
                path: "/api/agents".into(),
                host: "alice.pessoa.turnoagents.com".into(),
                headers: vec![
                    ("X-Turno-Device".into(), "bogus".into()),
                    ("Authorization".into(), "Bearer stolen".into()),
                    ("X-Forwarded-For".into(), "10.0.0.1".into()),
                    ("Accept".into(), "application/json".into()),
                ],
            },
            &endpoint,
            &identity,
        );
        let names: Vec<&str> = delivery.headers.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "Accept",
                "x-turno-endpoint",
                "x-turno-remote",
                "x-turno-person",
                "x-turno-device"
            ]
        );
        assert_eq!(delivery.headers[1].1, "endpoint-1");
        assert_eq!(delivery.headers[2].1, "run-secret");
        assert_eq!(delivery.headers[3].1, "person-a");
        assert_eq!(delivery.headers[4].1, "phone-1");
    }

    #[test]
    fn a_channel_hello_that_does_not_match_is_a_clear_sentence() {
        assert!(accept_hello(r#"{"t":"hello","app":"1.2.3","api":1}"#).is_ok());
        let old = accept_hello(r#"{"t":"hello","app":"1.2.3","api":2}"#).unwrap_err();
        assert!(old.contains("api 2") && old.contains("this computer speaks 1"));
        assert!(accept_hello(r#"{"t":"hello","app":"","api":1}"#).is_err());
        assert!(accept_hello(r#"{"t":"bye","app":"1.2.3","api":1}"#).is_err());
        assert!(accept_hello("not json").is_err());
    }

    #[test]
    fn the_phone_coming_back_reconnects_without_the_backoff() {
        let (mut supervisor, link) = with_link(vec![
            Outcome::Connect(Mode::Direct),
            Outcome::Connect(Mode::Direct),
        ]);
        let now = Instant::now();
        supervisor.start(now);
        supervisor.tick(now);
        link.lock().unwrap().drop_connection();
        assert_eq!(supervisor.tick(now).state, State::Retrying);
        // The phone becomes visible and re-offers: an immediate attempt, not a 1 s wait.
        assert_eq!(supervisor.resume_from_peer(now).state, State::Connecting);
        assert_eq!(link.lock().unwrap().opens, 2);
        assert_eq!(supervisor.tick(now).state, State::Direct);
    }

    #[test]
    fn a_paused_connector_ignores_the_phone_coming_back() {
        let (mut supervisor, link) = with_link(vec![Outcome::Connect(Mode::Direct)]);
        supervisor.start(Instant::now());
        supervisor.tick(Instant::now());
        supervisor.pause();
        let before = link.lock().unwrap().opens;
        assert_eq!(
            supervisor.resume_from_peer(Instant::now()).state,
            State::Paused
        );
        assert_eq!(link.lock().unwrap().opens, before);
    }

    #[test]
    fn a_build_without_the_transport_says_so() {
        let mut supervisor = Supervisor::new(Box::new(NotBuilt));
        let status = supervisor.start(Instant::now());
        assert_eq!(status.state, State::Error);
        assert!(status.detail.unwrap_or_default().contains("not built"));
    }
    #[test]
    fn the_device_credential_lives_in_the_system_store_and_nowhere_else() {
        let vault = Vault::in_memory();
        assert_eq!(vault.load("mac-01").unwrap(), None);
        vault.save("mac-01", "cred-abc").unwrap();
        assert_eq!(vault.load("mac-01").unwrap().as_deref(), Some("cred-abc"));
        // Another device id never sees it.
        assert_eq!(vault.load("mac-02").unwrap(), None);
        vault.forget("mac-01").unwrap();
        assert_eq!(vault.load("mac-01").unwrap(), None);
    }

    #[test]
    fn the_remote_voice_notice_is_in_both_languages() {
        let notice = remote_voice_notice();
        assert!(notice.pt.contains("voz"));
        assert!(notice.en.contains("voice"));
    }

    #[test]
    fn the_firewall_notice_is_in_both_languages_and_names_the_private_network() {
        let notice = firewall_notice();
        assert!(notice.pt.contains("Redes privadas"));
        assert!(notice.en.contains("Private networks"));
        assert!(notice.pt.contains("Windows") && notice.en.contains("Windows"));
    }
    fn hex(text: &str) -> Vec<u8> {
        assert_eq!(text.len() % 2, 0);
        (0..text.len())
            .step_by(2)
            .map(|index| u8::from_str_radix(&text[index..index + 2], 16).unwrap())
            .collect()
    }

    fn kind(name: &str) -> Kind {
        match name {
            "open" => Kind::Open,
            "data" => Kind::Data,
            "end" => Kind::End,
            "reset" => Kind::Reset,
            "window" => Kind::Window,
            "ping" => Kind::Ping,
            "pong" => Kind::Pong,
            other => panic!("unknown kind {other}"),
        }
    }

    #[test]
    fn the_shared_vectors_decode_and_encode_byte_for_byte() {
        // The same file the browser tests read: if either side drifts, this fails.
        let document: serde_json::Value =
            serde_json::from_str(include_str!("../frames-v1.json")).unwrap();
        assert_eq!(document["header_bytes"], HEADER_BYTES);
        assert_eq!(document["max_payload_bytes"], MAX_PAYLOAD);
        for entry in document["frames"].as_array().unwrap() {
            let kind = kind(entry["kind"].as_str().unwrap());
            let stream = entry["stream"].as_u64().unwrap() as u32;
            let payload = hex(entry["payload_hex"].as_str().unwrap());
            let bytes = hex(entry["frame_hex"].as_str().unwrap());
            assert_eq!(
                decode_one(&bytes).unwrap(),
                Frame {
                    kind,
                    stream,
                    payload: payload.clone()
                },
                "{}",
                entry["name"]
            );
            assert_eq!(encode(kind, stream, &payload).unwrap(), bytes);
        }
    }

    #[test]
    fn a_frame_split_across_pushes_is_one_frame() {
        let bytes = encode(Kind::Data, 7, b"split me").unwrap();
        let mut decoder = Decoder::default();
        for byte in &bytes[..4] {
            decoder.push(&[*byte]).unwrap();
            assert_eq!(decoder.next().unwrap(), None);
        }
        decoder.push(&bytes[4..]).unwrap();
        assert_eq!(
            decoder.next().unwrap(),
            Some(Frame {
                kind: Kind::Data,
                stream: 7,
                payload: b"split me".to_vec()
            })
        );
        assert_eq!(decoder.next().unwrap(), None);
    }

    #[test]
    fn two_frames_in_one_push_come_out_in_order() {
        let mut bytes = encode(Kind::Open, 1, b"{}").unwrap();
        bytes.extend(encode(Kind::End, 1, b"").unwrap());
        let mut decoder = Decoder::default();
        decoder.push(&bytes).unwrap();
        assert_eq!(decoder.next().unwrap().unwrap().kind, Kind::Open);
        assert_eq!(decoder.next().unwrap().unwrap().kind, Kind::End);
        assert_eq!(decoder.next().unwrap(), None);
    }

    #[test]
    fn the_refusals_are_the_same_on_both_sides() {
        assert!(encode(Kind::Data, 0, b"x").is_err());
        assert!(encode(Kind::Data, 1, &vec![0; MAX_PAYLOAD + 1]).is_err());
        assert!(encode(Kind::Ping, 1, &[0; 8]).is_err());
        assert!(encode(Kind::Ping, 0, &[0; 7]).is_err());
        assert!(encode(Kind::End, 1, b"x").is_err());
        assert!(encode(Kind::Window, 1, &[0; 3]).is_err());
        assert!(encode(Kind::Open, 1, b"").is_err());
        assert!(decode_one(&[0x09, 0, 0, 0, 1, 0, 0, 0, 0]).is_err());
        assert!(decode_one(&[0x01, 0, 0, 0, 1, 0, 0, 0, 2, 0]).is_err());
    }

    #[test]
    fn random_bytes_never_panic_the_decoder() {
        let mut seed = 0x1234_5678_9abc_def0u64;
        for _ in 0..5_000 {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            let length = (seed as usize) % 2_000;
            let mut bytes = Vec::with_capacity(length);
            for _ in 0..length {
                seed ^= seed << 13;
                seed ^= seed >> 7;
                seed ^= seed << 17;
                bytes.push(seed as u8);
            }
            let mut decoder = Decoder::default();
            if decoder.push(&bytes).is_err() {
                continue;
            }
            while let Ok(Some(_)) = decoder.next() {}
        }
    }

    #[test]
    fn random_valid_frames_round_trip() {
        let mut seed = 0x0bad_c0de_0bad_c0deu64;
        for _ in 0..2_000 {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            let stream = (seed as u32) | 1;
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            let length = (seed as usize) % 1_000;
            let payload: Vec<u8> = (0..length).map(|index| (index as u8) ^ 0x5a).collect();
            let bytes = encode(Kind::Data, stream, &payload).unwrap();
            let frame = decode_one(&bytes).unwrap();
            assert_eq!(frame.stream, stream);
            assert_eq!(frame.payload, payload);
        }
    }
    /// A local server for `answers` registrations; returns what it saw, in order.
    fn endpoint_server(answers: usize) -> (String, std::thread::JoinHandle<Vec<String>>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let mut seen = Vec::new();
            for _ in 0..answers {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = Vec::new();
                let mut buffer = [0u8; 1024];
                while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                    let read = stream.read(&mut buffer).unwrap();
                    if read == 0 {
                        break;
                    }
                    request.extend_from_slice(&buffer[..read]);
                }
                let headers_end = request
                    .windows(4)
                    .position(|window| window == b"\r\n\r\n")
                    .map(|index| index + 4)
                    .unwrap_or(request.len());
                let content_length = String::from_utf8_lossy(&request[..headers_end])
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse::<usize>().ok())
                            .flatten()
                    })
                    .unwrap_or(0);
                while request.len() < headers_end + content_length {
                    let read = stream.read(&mut buffer).unwrap();
                    if read == 0 {
                        break;
                    }
                    request.extend_from_slice(&buffer[..read]);
                }
                seen.push(String::from_utf8_lossy(&request).to_string());
                let body = r#"{"endpointId":"endpoint-1","createdAt":"2026-11-27T00:00:00Z"}"#;
                let response = format!(
                    "HTTP/1.1 201 Created\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(response.as_bytes()).unwrap();
                let _ = stream.flush();
            }
            seen
        });
        (base, server)
    }

    #[test]
    fn the_bridge_keeps_the_secret_and_registers_only_its_hash() {
        let (base, server) = endpoint_server(1);
        let client = EndpointClient::new(base, "install-token-123");
        let endpoint = client.register().unwrap();
        assert_eq!(endpoint.endpoint_id, "endpoint-1");
        assert!(!endpoint.secret.is_empty());
        assert!(!endpoint.secret.contains("endpoint-1"));

        let seen = server.join().unwrap();
        let request = seen[0].to_lowercase();
        assert!(
            request.starts_with("post /api/remote/endpoint "),
            "{request}"
        );
        assert!(request.contains("x-openbot-install-token: install-token-123"));
        // The body carries the hash; the secret itself never leaves the process.
        assert!(request.contains("\"secrethash\""), "{request}");
        assert!(
            request.contains(&sha256_hex(endpoint.secret.as_bytes())),
            "{request}"
        );
        assert!(!request.contains(&format!("\"secret\":\"{}\",", endpoint.secret)));
    }

    #[test]
    fn a_restarted_server_means_a_new_secret_and_endpoint() {
        let (base, server) = endpoint_server(2);
        let endpoints = Endpoints::new(EndpointClient::new(base, "token"));
        let first = endpoints.current().unwrap();
        // A second delivery in the same server run reuses it; nothing is asked again.
        assert_eq!(endpoints.current().unwrap(), first);
        // A 401 from 3002 means the server restarted: refresh registers again with a new secret.
        let second = endpoints.refresh().unwrap();
        assert_ne!(first.secret, second.secret);
        assert_eq!(endpoints.current().unwrap(), second);
        assert_eq!(server.join().unwrap().len(), 2);
    }
    fn sha256_hex(bytes: &[u8]) -> String {
        use sha2::Digest;
        sha2::Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    #[test]
    fn a_one_mib_frame_travels_in_64_kib_messages_and_comes_back_whole() {
        let payload: Vec<u8> = (0..MAX_PAYLOAD)
            .map(|index| ((index * 37 + 11) & 0xff) as u8)
            .collect();
        let frame = encode(Kind::Data, 1, &payload).unwrap();
        let messages: Vec<&[u8]> = fragment(&frame).collect();
        assert_eq!(messages.len(), 17);
        assert!(messages
            .iter()
            .all(|message| message.len() <= MESSAGE_BYTES));
        assert_eq!(
            messages.iter().map(|message| message.len()).sum::<usize>(),
            frame.len()
        );

        let mut decoder = Decoder::default();
        let mut whole = None;
        for message in messages {
            decoder.push(message).unwrap();
            while let Some(frame) = decoder.next().unwrap() {
                whole = Some(frame);
            }
        }
        let frame = whole.expect("the frame was not reassembled");
        assert_eq!(frame.kind, Kind::Data);
        assert_eq!(frame.stream, 1);
        assert_eq!(frame.payload, payload);
    }

    #[test]
    fn the_fragmented_vector_matches_the_shared_file() {
        let document: serde_json::Value =
            serde_json::from_str(include_str!("../frames-v1.json")).unwrap();
        let vector = &document["fragmented"];
        assert_eq!(vector["chunk_bytes"], MESSAGE_BYTES);
        let size = vector["payload_bytes"].as_u64().unwrap() as usize;
        let payload: Vec<u8> = (0..size)
            .map(|index| ((index * 37 + 11) & 0xff) as u8)
            .collect();
        let frame = encode(
            kind(vector["frame_kind"].as_str().unwrap()),
            vector["stream"].as_u64().unwrap() as u32,
            &payload,
        )
        .unwrap();
        assert_eq!(sha256_hex(&frame), vector["frame_sha256"].as_str().unwrap());
        assert_eq!(
            fragment(&frame).count(),
            vector["messages"].as_u64().unwrap() as usize
        );

        let mut decoder = Decoder::default();
        let mut total = 0;
        for message in fragment(&frame) {
            decoder.push(message).unwrap();
            if let Some(decoded) = decoder.next().unwrap() {
                total += decoded.payload.len();
            }
        }
        assert_eq!(total, size);
    }
    #[test]
    fn a_revoked_device_closes_the_peer_connection_and_does_not_retry() {
        let (mut supervisor, link) = with_link(vec![Outcome::Connect(Mode::Direct)]);
        let now = Instant::now();
        supervisor.start(now);
        supervisor.tick(now);
        assert_eq!(link.lock().unwrap().mode, Some(Mode::Direct));

        let status = supervisor.revoked();
        assert_eq!(status.state, State::Error);
        assert!(status.detail.unwrap_or_default().contains("revoked"));
        assert_eq!(link.lock().unwrap().mode, None);
        let opens = link.lock().unwrap().opens;
        assert_eq!(
            supervisor.tick(now + Duration::from_secs(30)).state,
            State::Error
        );
        assert_eq!(link.lock().unwrap().opens, opens);
    }
    /// One HTTP answer, and what the server saw.
    fn one_shot_server(
        status: &'static str,
        body: &'static str,
    ) -> (String, std::thread::JoinHandle<String>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut buffer = [0u8; 1024];
            while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                let read = stream.read(&mut buffer).unwrap();
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&buffer[..read]);
            }
            let headers_end = request
                .windows(4)
                .position(|window| window == b"\r\n\r\n")
                .map(|index| index + 4)
                .unwrap_or(request.len());
            let content_length = String::from_utf8_lossy(&request[..headers_end])
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse::<usize>().ok())
                        .flatten()
                })
                .unwrap_or(0);
            while request.len() < headers_end + content_length {
                let read = stream.read(&mut buffer).unwrap();
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&buffer[..read]);
            }
            let response = format!(
                "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).unwrap();
            let _ = stream.flush();
            String::from_utf8_lossy(&request).to_string()
        });
        (base, server)
    }

    #[test]
    fn the_computer_key_stays_private_and_survives_a_restart() {
        let vault = Vault::in_memory();
        let first = ComputerKey::load_or_create(&vault).unwrap();
        let jwk = first.public_key_jwk().unwrap();
        assert!(jwk.contains("\"kty\":\"EC\"") && jwk.contains("\"crv\":\"P-256\""));
        assert!(
            !jwk.contains("\"d\""),
            "the private key was exported: {jwk}"
        );
        let second = ComputerKey::load_or_create(&vault).unwrap();
        assert_eq!(second.public_key_jwk().unwrap(), jwk);
        let stored = vault.load(COMPUTER_KEY_ID).unwrap().unwrap();
        assert!(
            !stored.contains(&jwk),
            "the vault kept the public JWK, not the key"
        );
    }

    #[test]
    fn the_computer_asks_for_a_role_token_with_its_own_header() {
        let (base, server) = one_shot_server(
            "200 OK",
            r#"{"token":"tok","expiresAt":"2026-11-27T00:00:00Z","signalingUrl":"wss://central/v1/signal"}"#,
        );
        let client = CentralClient::new(base, "http://central.test");
        let signing = client
            .signaling_token("account-bearer", "computer-token-7")
            .unwrap();
        assert_eq!(signing.token, "tok");
        assert_eq!(signing.signaling_url, "wss://central/v1/signal");

        let seen = server.join().unwrap().to_lowercase();
        assert!(
            seen.starts_with("post /api/connect/signaling-token "),
            "{seen}"
        );
        assert!(seen.contains("authorization: bearer account-bearer"));
        assert!(seen.contains("x-turno-computer-token: computer-token-7"));
        assert!(seen.contains("\"role\":\"computer\""));
    }

    fn signed_claims(claims: serde_json::Value) -> String {
        use base64::Engine;
        let body =
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(claims.to_string().as_bytes());
        format!("{body}.signature")
    }

    #[test]
    fn the_signed_role_token_names_the_account_and_the_computer() {
        let token = signed_claims(serde_json::json!({
            "v":1,"role":"computer","sub":"account-1","cid":"mac-1"
        }));
        assert_eq!(
            signaling_claims(&token).unwrap(),
            ("account-1".into(), "mac-1".into())
        );
        assert!(signaling_claims(&signed_claims(serde_json::json!({
            "v":1,"role":"phone","sub":"account-1","did":"phone-1"
        })))
        .is_err());
        assert!(signaling_claims("not-signed").is_err());
    }

    #[test]
    fn the_central_http_origin_comes_from_the_socket_address() {
        assert_eq!(
            central_http_origin("ws://127.0.0.1:3200/v1/signal").unwrap(),
            "http://127.0.0.1:3200"
        );
        assert_eq!(
            central_http_origin("wss://central.example/v1/signal").unwrap(),
            "https://central.example"
        );
        assert!(central_http_origin("ftp://central/v1/signal").is_err());
    }

    #[test]
    fn the_local_surface_uses_the_install_secret_and_no_empty_bearer() {
        let (base, server) = one_shot_server(
            "200 OK",
            r#"{"token":"tok","expiresAt":"2026-11-27T00:00:00Z","signalingUrl":"ws://127.0.0.1:3200/v1/signal"}"#,
        );
        let client =
            CentralClient::new(base, "http://central.test").with_install_token("install-secret-7");
        client.signaling_token("", "computer-token-7").unwrap();
        let seen = server.join().unwrap().to_lowercase();
        assert!(
            seen.contains("x-openbot-install-token: install-secret-7"),
            "{seen}"
        );
        assert!(!seen.contains("authorization:"), "{seen}");
        assert!(seen.contains("x-turno-computer-token: computer-token-7"));
    }

    #[test]
    fn the_public_key_is_registered_with_the_central_and_nothing_else() {
        let (base, server) = one_shot_server("201 Created", "");
        let client = CentralClient::new("http://account.test", base);
        let signing = SignalingToken {
            token: "role-token".into(),
            signaling_url: "wss://central/v1/signal".into(),
        };
        client
            .register_computer(
                &signing,
                "Mac do CEO",
                r#"{"kty":"EC","crv":"P-256","x":"a","y":"b"}"#,
            )
            .unwrap();

        let seen = server.join().unwrap().to_lowercase();
        assert!(seen.starts_with("post /v1/computers "), "{seen}");
        assert!(seen.contains("authorization: bearer role-token"));
        assert!(seen.contains("\"name\":\"mac do ceo\""));
        assert!(seen.contains("\"publickeyjwk\""));
        assert!(!seen.contains("\"d\""), "a private key was sent: {seen}");
    }
    #[test]
    fn the_switch_off_removes_the_computer_from_the_central() {
        let (base, server) = one_shot_server("204 No Content", "");
        let client = CentralClient::new("http://account.test", base);
        let signing = SignalingToken {
            token: "role-token".into(),
            signaling_url: "wss://central/v1/signal".into(),
        };
        client.unregister_computer(&signing, "mac-1").unwrap();
        let seen = server.join().unwrap().to_lowercase();
        assert!(seen.starts_with("delete /v1/computers/mac-1 "), "{seen}");
        assert!(seen.contains("authorization: bearer role-token"), "{seen}");
    }

    /// The first real proof of the transport: two `webrtc-rs` peers, a DataChannel named `turno.v1`,
    /// and a 600 KiB frame cut into 64 KiB messages and put back together. No network: host
    /// candidates on loopback, SDP exchanged in the test.
    #[test]
    fn two_webrtc_peers_carry_a_600_kib_frame_in_64_kib_messages() {
        use bytes::BytesMut;
        use std::sync::Arc;
        use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender};
        use webrtc::data_channel::{DataChannel, DataChannelEvent};
        use webrtc::peer_connection::{
            MediaEngine, PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler,
            RTCIceGatheringState,
        };

        struct Handler {
            gather: UnboundedSender<RTCIceGatheringState>,
            channels: Option<UnboundedSender<Arc<dyn DataChannel>>>,
        }

        #[async_trait::async_trait]
        impl PeerConnectionEventHandler for Handler {
            async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
                let _ = self.gather.send(state);
            }
            async fn on_data_channel(&self, channel: Arc<dyn DataChannel>) {
                if let Some(sender) = &self.channels {
                    let _ = sender.send(channel);
                }
            }
        }

        async fn wait_complete(receiver: &mut UnboundedReceiver<RTCIceGatheringState>) {
            loop {
                match tokio::time::timeout(Duration::from_secs(15), receiver.recv())
                    .await
                    .expect("ICE gathering did not finish")
                {
                    Some(RTCIceGatheringState::Complete) => return,
                    Some(_) => {}
                    None => panic!("the ICE gatherer ended without completing"),
                }
            }
        }

        async fn wait_open(channel: &Arc<dyn DataChannel>) {
            loop {
                match tokio::time::timeout(Duration::from_secs(15), channel.poll())
                    .await
                    .expect("the channel did not open")
                {
                    Some(DataChannelEvent::OnOpen) => return,
                    Some(_) => {}
                    None => panic!("the channel ended before opening"),
                }
            }
        }

        let runtime = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let (offer_gather, mut offer_states) = tokio::sync::mpsc::unbounded_channel();
            let (answer_gather, mut answer_states) = tokio::sync::mpsc::unbounded_channel();
            let (channel_tx, mut channel_rx) = tokio::sync::mpsc::unbounded_channel();

            let mut offer_media = MediaEngine::default();
            offer_media.register_default_codecs().unwrap();
            let offerer = PeerConnectionBuilder::new()
                .with_media_engine(offer_media)
                .with_handler(Arc::new(Handler {
                    gather: offer_gather,
                    channels: None,
                }))
                .with_udp_addrs(vec!["127.0.0.1:0"])
                .build()
                .await
                .unwrap();

            let mut answer_media = MediaEngine::default();
            answer_media.register_default_codecs().unwrap();
            let answerer = PeerConnectionBuilder::new()
                .with_media_engine(answer_media)
                .with_handler(Arc::new(Handler {
                    gather: answer_gather,
                    channels: Some(channel_tx),
                }))
                .with_udp_addrs(vec!["127.0.0.1:0"])
                .build()
                .await
                .unwrap();

            let channel = offerer.create_data_channel("turno.v1", None).await.unwrap();
            let offer = offerer.create_offer(None).await.unwrap();
            offerer.set_local_description(offer).await.unwrap();
            wait_complete(&mut offer_states).await;
            let offer = offerer.local_description().await.unwrap();

            answerer.set_remote_description(offer).await.unwrap();
            let answer = answerer.create_answer(None).await.unwrap();
            answerer.set_local_description(answer).await.unwrap();
            wait_complete(&mut answer_states).await;
            let answer = answerer.local_description().await.unwrap();
            offerer.set_remote_description(answer).await.unwrap();

            let remote = tokio::time::timeout(Duration::from_secs(15), channel_rx.recv())
                .await
                .expect("the answerer never saw a data channel")
                .expect("the channel sender was dropped");
            wait_open(&channel).await;
            wait_open(&remote).await;

            // A 600 KiB frame, carried as messages of at most 64 KiB.
            let payload: Vec<u8> = (0..600 * 1024)
                .map(|index| ((index * 31 + 7) & 0xff) as u8)
                .collect();
            let frame = encode(Kind::Data, 1, &payload).unwrap();
            let sizes: Vec<usize> = fragment(&frame).map(<[u8]>::len).collect();
            assert!(sizes.iter().all(|size| *size <= MESSAGE_BYTES));
            for message in fragment(&frame) {
                channel.send(BytesMut::from(message)).await.unwrap();
            }

            let mut decoder = Decoder::default();
            let mut whole = None;
            while whole.is_none() {
                let event = tokio::time::timeout(Duration::from_secs(20), remote.poll())
                    .await
                    .expect("the 600 KiB frame did not arrive");
                match event {
                    Some(DataChannelEvent::OnMessage(message)) => {
                        decoder.push(&message.data).unwrap();
                        while let Some(frame) = decoder.next().unwrap() {
                            whole = Some(frame);
                        }
                    }
                    Some(_) => {}
                    None => panic!("the remote channel ended before the frame arrived"),
                }
            }
            let frame = whole.unwrap();
            assert_eq!(frame.kind, Kind::Data);
            assert_eq!(frame.stream, 1);
            assert_eq!(frame.payload.len(), payload.len());
            assert_eq!(frame.payload, payload);
            assert!(sizes.len() >= 10, "the frame was not split: {sizes:?}");

            let _ = channel.close().await;
            let _ = offerer.close().await;
            let _ = answerer.close().await;
        });
    }
}
