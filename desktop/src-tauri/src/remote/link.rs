//! #302 — the computer's end of the remote channel, in production.
//!
//! The phone offers; this side answers, walks the auth handshake (`hello` → `auth` → `pending` →
//! `auth-ok`) with the person's **real** approval, and bridges the mux's HTTP streams to the local
//! server's remote listener (`3002`) with the bridge's four headers.
//!
//! The supervisor owns the switch and the approval UI; this module is the transport. It is async and
//! runs on the caller's Tokio runtime; the desktop wraps it on its own thread.
//!
//! Every DataChannel read uses the same rule: non-message events are skipped, and `None`/closed ends
//! the loop. `let ... else { break }` on the enum was the bug that made the phone miss `hello-ok`.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use bytes::BytesMut;
use futures_util::{SinkExt, StreamExt};
use p256::ecdsa::signature::Verifier;
use p256::ecdsa::{Signature, VerifyingKey};
use p256::PublicKey;
use serde_json::{json, Value};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender};
use tokio_tungstenite::tungstenite::Message;
use webrtc::data_channel::{DataChannel, DataChannelEvent};
use webrtc::peer_connection::{
    MediaEngine, PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler,
    RTCConfigurationBuilder, RTCIceCandidateInit, RTCIceCandidateType, RTCIceGatheringState,
    RTCIceServer, RTCSessionDescription,
};

use crate::connector::{encode, Decoder, DeviceRequest, Kind, Mode, APPROVAL_WINDOW};

/// The sentence every auth signature covers; the same string the app signs (§2.3).
const AUTH_SCOPE: &str = "turno-auth-v1";

/// What the supervisor learns while the transport runs: the device waiting, the person's decision
/// (taken on the local server's route), and the path ICE actually chose.
#[derive(Clone, Debug)]
pub enum LinkEvent {
    /// A device asked for access and is now `pending` on the local server.
    Pending(DeviceRequest),
    /// The server's route approved it and the credential was issued.
    Approved,
    /// The selected pair changed the path; the bridge reports the same value per delivery.
    Route(Mode),
}

/// What the app knows before it starts: the account's role token, the endpoint it registered with
/// the local server, and where the remote listener is.
#[derive(Clone, Debug)]
pub struct ComputerConfig {
    pub signaling_url: String,
    pub token: String,
    pub computer_id: String,
    /// The person who owns the computer, sent as `X-Turno-Person`.
    pub person_id: String,
    pub endpoint_id: String,
    pub endpoint_secret: String,
    /// The remote listener, e.g. `http://127.0.0.1:3002`.
    pub server: String,
    /// The local server's API (`http://127.0.0.1:3001`), where a device is registered and approved.
    pub local_api: String,
    /// The app's install token, for the local server's remote routes.
    pub install_token: String,
    pub app_version: String,
    pub server_version: String,
}

struct Handler {
    gather: UnboundedSender<RTCIceGatheringState>,
    candidates: UnboundedSender<RTCIceCandidateInit>,
    channels: UnboundedSender<Arc<dyn DataChannel>>,
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        let _ = self.gather.send(state);
    }
    async fn on_ice_candidate(&self, event: webrtc::peer_connection::RTCPeerConnectionIceEvent) {
        if let Ok(init) = event.candidate.to_json() {
            let _ = self.candidates.send(init);
        }
    }
    async fn on_data_channel(&self, channel: Arc<dyn DataChannel>) {
        let _ = self.channels.send(channel);
    }
}

fn message_id(prefix: &str) -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 8];
    rand::rng().fill_bytes(&mut bytes);
    format!(
        "{prefix}{}",
        bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()
    )
}

fn envelope(kind: &str, body: Value) -> Message {
    Message::Text(
        json!({"v":1,"type":kind,"id":message_id("v"),"body":body})
            .to_string()
            .into(),
    )
}

fn json_line(value: &Value) -> Vec<u8> {
    format!("{value}\n").into_bytes()
}

fn build_frame(kind: Kind, stream: u32, payload: &[u8]) -> Result<Vec<u8>, String> {
    encode(kind, stream, payload)
}

async fn send_frame(channel: &Arc<dyn DataChannel>, bytes: Vec<u8>) -> Result<(), String> {
    channel
        .send(BytesMut::from(&bytes[..]))
        .await
        .map_err(|error| error.to_string())
}

/// Runs the computer until the phone's request finishes (or the channel ends). `requests` tells the
/// supervisor which device is waiting; `approvals` is the person's answer, one per request.
pub async fn run_computer(
    config: ComputerConfig,
    requests: UnboundedSender<DeviceRequest>,
) -> Result<(), String> {
    run_computer_with_events(config, requests, None).await
}

/// The same run, with the supervisor's live view: a pending device, the approval, and the path.
/// The live test uses [`run_computer`]; the app's Link uses this.
pub async fn run_computer_with_events(
    config: ComputerConfig,
    requests: UnboundedSender<DeviceRequest>,
    events: Option<UnboundedSender<LinkEvent>>,
) -> Result<(), String> {
    let (mut ws, _) = tokio_tungstenite::connect_async(format!(
        "{}?token={}",
        config.signaling_url,
        urlencoding(&config.token)
    ))
    .await
    .map_err(|error| format!("the signaling socket did not open: {error}"))?;

    ws.send(envelope(
        "hello",
        json!({"role":"computer","computerId":config.computer_id}),
    ))
    .await
    .map_err(|error| error.to_string())?;

    let (channel_tx, mut channels) = tokio::sync::mpsc::unbounded_channel();
    let (to_ws, mut from_ws) = tokio::sync::mpsc::unbounded_channel::<Value>();
    let mut peer: Option<Arc<dyn PeerConnection>> = None;
    // Both are part of the auth sentence the phone signs: the room's session id comes from the
    // central's `hello`, and the fingerprint is this computer's own DTLS answer.
    let mut session_id: Option<String> = None;
    let mut mac_fingerprint: Option<String> = None;
    // The hello carries the central's STUN/TURN list; a later hello replaces it for the next offer.
    let mut ice_servers: Vec<RTCIceServer> = Vec::new();

    loop {
        tokio::select! {
            message = ws.next() => {
                let Some(message) = message else { break };
                let message = message.map_err(|error| error.to_string())?;
                let Message::Text(text) = message else { continue };
                let value: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
                match value["type"].as_str().unwrap_or("") {
                    "hello" => {
                        session_id = value["body"]["sessionId"].as_str().map(str::to_string);
                        ice_servers = ice_servers_from(&value["body"]["iceServers"]);
                    }
                    "offer" => {
                        let sdp = value["body"]["sdp"].as_str().ok_or("offer without sdp")?.to_string();
                        let (pc, mut candidates, mut gather) =
                            build_peer(channel_tx.clone(), ice_servers.clone()).await;
                        pc.set_remote_description(
                            RTCSessionDescription::offer(sdp).map_err(|e| e.to_string())?
                        ).await.map_err(|e| e.to_string())?;
                        let answer = pc.create_answer(None).await.map_err(|e| e.to_string())?;
                        pc.set_local_description(answer).await.map_err(|e| e.to_string())?;
                        while let Some(state) = gather.recv().await {
                            if state == RTCIceGatheringState::Complete { break; }
                        }
                        // Trickle from this side too, in case the answer is set before gathering.
                        let to_ws_candidates = to_ws.clone();
                        tokio::spawn(async move {
                            while let Some(candidate) = candidates.recv().await {
                                let _ = to_ws_candidates.send(json!({"type":"candidate","body":candidate}));
                            }
                        });
                        let answer = pc.local_description().await.ok_or("no local answer")?;
                        mac_fingerprint = fingerprint_of_sdp(&answer.sdp);
                        ws.send(envelope("answer", json!({"sdp":answer.sdp,"sdpType":"answer"})))
                            .await.map_err(|e| e.to_string())?;
                        peer = Some(Arc::new(pc));
                    }
                    "candidate" => {
                        if let Some(pc) = peer.as_ref() {
                            if let Ok(candidate) = serde_json::from_value::<RTCIceCandidateInit>(value["body"].clone()) {
                                let _ = pc.add_ice_candidate(candidate).await;
                            }
                        }
                    }
                    _ => {}
                }
            }
            out = from_ws.recv() => {
                let Some(value) = out else { break };
                let kind = value["type"].as_str().unwrap_or("");
                if matches!(kind, "answer" | "candidate") {
                    let text = json!({"v":1,"type":kind,"id":message_id("w"),"body":value["body"].clone()}).to_string();
                    let _ = ws.send(Message::Text(text.into())).await;
                }
            }
            channel = channels.recv() => {
                let Some(channel) = channel else { break };
                let pc = peer.clone().ok_or("the data channel arrived before the peer")?;
                let session = session_id.clone().ok_or("the channel arrived before the central's hello")?;
                let fingerprint = mac_fingerprint.clone().ok_or("the channel arrived before the local answer")?;
                serve_channel(
                    channel,
                    &config,
                    &requests,
                    events.as_ref(),
                    pc,
                    &session,
                    &fingerprint,
                )
                .await?;
                break;
            }
        }
    }
    Ok(())
}

/// The `iceServers` array in the central's hello, as the webrtc crate consumes it.
///
/// The phone and the computer receive the same shape: `urls` is a string or an array, and a TURN
/// entry carries `username`/`credential`. A malformed entry is dropped rather than failing the
/// hello; STUN/TURN are optional to the rest of the handshake.
fn ice_url_holds(url: &str) -> bool {
    url.starts_with("stun:") || url.starts_with("stuns:") || url.starts_with("turn:") || url.starts_with("turns:")
}

fn ice_servers_from(value: &Value) -> Vec<RTCIceServer> {
    let Some(list) = value.as_array() else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|entry| {
            let urls: Vec<String> = match entry.get("urls") {
                Some(Value::String(url)) if ice_url_holds(url) => vec![url.clone()],
                Some(Value::Array(urls)) => urls
                    .iter()
                    .filter_map(|url| {
                        url.as_str()
                            .filter(|url| ice_url_holds(url))
                            .map(str::to_string)
                    })
                    .collect(),
                _ => return None,
            };
            if urls.is_empty() {
                return None;
            }
            Some(RTCIceServer {
                urls,
                username: entry
                    .get("username")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                credential: entry
                    .get("credential")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            })
        })
        .collect()
}

async fn build_peer(
    channels: UnboundedSender<Arc<dyn DataChannel>>,
    ice_servers: Vec<RTCIceServer>,
) -> (
    impl PeerConnection,
    UnboundedReceiver<RTCIceCandidateInit>,
    UnboundedReceiver<RTCIceGatheringState>,
) {
    let (gather_tx, gather) = tokio::sync::mpsc::unbounded_channel();
    let (candidate_tx, candidates) = tokio::sync::mpsc::unbounded_channel();
    let mut media = MediaEngine::default();
    media.register_default_codecs().unwrap();
    let configuration = RTCConfigurationBuilder::default()
        .with_ice_servers(ice_servers)
        .build();
    let peer = PeerConnectionBuilder::new()
        .with_configuration(configuration)
        .with_media_engine(media)
        .with_handler(Arc::new(Handler {
            gather: gather_tx,
            candidates: candidate_tx,
            channels,
        }))
        // The computer must gather host/srflx candidates on its real interfaces for a phone on
        // another network, and reach the central's TURN there. Binding only loopback made the
        // connection work only when both peers were on the same machine.
        .with_udp_addrs(vec!["0.0.0.0:0"])
        .build()
        .await
        .unwrap();
    (peer, candidates, gather)
}

/// One channel: the handshake on stream 1, then the mux's HTTP streams to the local server.
async fn serve_channel(
    channel: Arc<dyn DataChannel>,
    config: &ComputerConfig,
    requests: &UnboundedSender<DeviceRequest>,
    events: Option<&UnboundedSender<LinkEvent>>,
    peer: Arc<dyn PeerConnection>,
    session_id: &str,
    mac_fingerprint: &str,
) -> Result<(), String> {
    let mut decoder = Decoder::default();
    let mut auth_buffer = Vec::new();
    let mut authed: Option<String> = None;
    let mut open: Option<(u32, Value, Vec<u8>)> = None;
    let mut request: Option<DeviceRequest> = None;
    // A signature is bound to its nonce; the same nonce twice in one channel is a replay.
    let mut seen_nonces: HashSet<String> = HashSet::new();

    loop {
        let event = tokio::time::timeout(Duration::from_secs(30 * 60), channel.poll()).await;
        let message = match event {
            Ok(Some(DataChannelEvent::OnMessage(message))) => message,
            Ok(Some(_)) => continue,
            Ok(None) | Err(_) => break,
        };
        decoder.push(&message.data)?;
        while let Some(frame) = decoder.next()? {
            match frame.kind {
                Kind::Open if frame.stream == 1 => {}
                Kind::Data if frame.stream == 1 => {
                    auth_buffer.extend_from_slice(&frame.payload);
                    while let Some(position) = auth_buffer.iter().position(|byte| *byte == b'\n') {
                        let line: Vec<u8> = auth_buffer.drain(..=position).collect();
                        let value: Value = serde_json::from_slice(&line[..line.len() - 1])
                            .map_err(|error| format!("the auth line is not JSON: {error}"))?;
                        match value["t"].as_str().unwrap_or("") {
                            "hello" => {
                                let reply = json!({
                                    "t":"hello-ok",
                                    "app":config.app_version,
                                    "api":1,
                                    "minApi":1
                                });
                                send_frame(
                                    &channel,
                                    build_frame(Kind::Data, 1, &json_line(&reply))?,
                                )
                                .await?;
                            }
                            "auth" => {
                                let info = value.clone();
                                let request_now = DeviceRequest {
                                    device_id: info["deviceId"].as_str().unwrap_or("").to_string(),
                                    name: info["name"].as_str().unwrap_or("Unknown").to_string(),
                                    system: info["system"]
                                        .as_str()
                                        .unwrap_or("Unknown")
                                        .to_string(),
                                    city: None,
                                };
                                if request_now.device_id.is_empty() {
                                    send_refused(&channel, "declined").await?;
                                    return Ok(());
                                }
                                // The public key is an object in the app's frame; a serialized JSON
                                // string is accepted for older clients. A key that is not a valid
                                // EC P-256 point never reaches the server.
                                let Some((public_key, x, y)) = auth_public_key(&info) else {
                                    send_refused(&channel, "declined").await?;
                                    return Ok(());
                                };
                                let thumbprint = rfc7638_thumbprint(&x, &y);
                                let nonce = info["nonce"].as_str().unwrap_or("");
                                let signature = info["sig"].as_str().unwrap_or("");
                                if !nonce_is_fresh(&mut seen_nonces, nonce) {
                                    send_refused(&channel, "declined").await?;
                                    return Ok(());
                                }
                                if !signature_holds(
                                    &public_key,
                                    session_id,
                                    nonce,
                                    mac_fingerprint,
                                    signature,
                                ) {
                                    send_refused(&channel, "declined").await?;
                                    return Ok(());
                                }
                                if let Err(error) =
                                    register_device(config, &request_now, &thumbprint).await
                                {
                                    let _ = send_refused(&channel, "declined").await;
                                    return Err(error);
                                }
                                requests.send(request_now.clone()).ok();
                                if let Some(events) = events {
                                    let _ = events.send(LinkEvent::Pending(request_now.clone()));
                                }
                                let pending = json!({
                                    "t":"pending",
                                    "expiresAt":"2099-01-01T00:00:00.000Z"
                                });
                                send_frame(
                                    &channel,
                                    build_frame(Kind::Data, 1, &json_line(&pending))?,
                                )
                                .await?;
                                // The decision comes from the local server's device status, not
                                // from this process: the screen approves through its own route.
                                match wait_approval(
                                    config,
                                    &request_now.device_id,
                                    &thumbprint,
                                )
                                .await?
                                {
                                    Approval::Approved => {}
                                    Approval::Revoked => {
                                        send_refused(&channel, "revoked").await?;
                                        return Ok(());
                                    }
                                    Approval::Expired => {
                                        send_refused(&channel, "expired").await?;
                                        return Ok(());
                                    }
                                    Approval::Mismatch => {
                                        send_refused(&channel, "replaced").await?;
                                        return Ok(());
                                    }
                                }
                                authed = Some(request_now.device_id.clone());
                                request = Some(request_now);
                                let credential = credential();
                                let ok = json!({
                                    "t":"auth-ok",
                                    "credential":credential,
                                    "expiresAt":4070908800000u64,
                                    "protocol":1,
                                    "minProtocol":1,
                                    "serverVersion":config.server_version,
                                    "appVersion":config.app_version
                                });
                                send_frame(&channel, build_frame(Kind::Data, 1, &json_line(&ok))?)
                                    .await?;
                                if let Some(events) = events {
                                    let _ = events.send(LinkEvent::Approved);
                                    let _ = events.send(LinkEvent::Route(mode_of(
                                        current_route(peer.as_ref()).await,
                                    )));
                                }
                            }
                            "bye" => return Ok(()),
                            _ => {}
                        }
                    }
                }
                Kind::Open if frame.stream >= 2 && authed.is_some() => {
                    let value: Value = serde_json::from_slice(&frame.payload)
                        .map_err(|error| format!("the request open is not JSON: {error}"))?;
                    open = Some((frame.stream, value, Vec::new()));
                }
                Kind::Data if frame.stream >= 2 => {
                    if let Some((_, _, body)) = open.as_mut() {
                        body.extend_from_slice(&frame.payload);
                    }
                }
                Kind::End if frame.stream >= 2 => {
                    if let Some((stream, head, body)) = open.take() {
                        let route = current_route(peer.as_ref()).await;
                        let (status, headers, answer) =
                            forward(config, &request, &head, &body, route).await?;
                        send_frame(
                            &channel,
                            build_frame(
                                Kind::Open,
                                stream,
                                &serde_json::to_vec(&json!({"status":status,"headers":headers}))
                                    .map_err(|e| e.to_string())?,
                            )?,
                        )
                        .await?;
                        send_frame(&channel, build_frame(Kind::Data, stream, &answer)?).await?;
                        send_frame(&channel, build_frame(Kind::End, stream, &[])?).await?;
                        if let Some(events) = events {
                            let _ = events.send(LinkEvent::Route(mode_of(route)));
                        }
                        // The channel carries many requests in one session; the next OPEN follows.
                    }
                }
                _ => {}
            }
        }
    }
    Ok(())
}

async fn send_refused(channel: &Arc<dyn DataChannel>, reason: &str) -> Result<(), String> {
    let refused = json!({"t":"refused","reason":reason});
    send_frame(channel, build_frame(Kind::Data, 1, &json_line(&refused))?).await
}

fn credential() -> String {
    use base64::Engine;
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

enum Approval {
    Approved,
    Revoked,
    Expired,
    /// The row is approved for another key, not the one that just signed.
    Mismatch,
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::Digest;
    sha2::Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The public key in an `auth` frame. The app sends a JWK object; a serialized JSON object is
/// accepted for an older client. Anything else is no key at all.
fn auth_public_key(info: &Value) -> Option<(PublicKey, String, String)> {
    let value = info
        .get("pubKey")
        .filter(|value| !value.is_null())
        .or_else(|| info.get("publicKeyJwk"))?;
    let object = if value.is_object() {
        value.clone()
    } else {
        let text = value.as_str()?;
        let parsed: Value = serde_json::from_str(text).ok()?;
        if !parsed.is_object() {
            return None;
        }
        parsed
    };
    let kty = object.get("kty")?.as_str()?;
    let crv = object.get("crv")?.as_str()?;
    let x = object.get("x")?.as_str()?;
    let y = object.get("y")?.as_str()?;
    if kty != "EC" || crv != "P-256" || x.is_empty() || y.is_empty() {
        return None;
    }
    // Parse the canonical public JWK, ignoring extra members such as `key_ops`. This also checks
    // that (x, y) is a point on P-256, not just two strings.
    let canonical = json!({"kty":"EC","crv":"P-256","x":x,"y":y}).to_string();
    let public = PublicKey::from_jwk_str(&canonical).ok()?;
    Some((public, x.to_string(), y.to_string()))
}

/// RFC 7638 thumbprint: SHA-256 of the canonical public JWK, in lexicographic member order.
/// The full 32-byte digest is stored and compared; a screen may still show a short prefix.
fn rfc7638_thumbprint(x: &str, y: &str) -> String {
    let canonical = format!(r#"{{"crv":"P-256","kty":"EC","x":"{x}","y":"{y}"}}"#);
    sha256_hex(canonical.as_bytes())
}

fn nonce_is_fresh(seen: &mut HashSet<String>, nonce: &str) -> bool {
    if nonce.is_empty() {
        return false;
    }
    seen.insert(nonce.to_string())
}

fn decode_signature(text: &str) -> Option<Signature> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(text)
        .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(text))
        .ok()?;
    Signature::from_slice(&bytes).ok()
}

/// The bytes the app signs: `AUTH_SCOPE|sessionId|nonce|macFingerprint`, all UTF-8.
fn signature_holds(
    public: &PublicKey,
    session_id: &str,
    nonce: &str,
    mac_fingerprint: &str,
    signature: &str,
) -> bool {
    let Some(signature) = decode_signature(signature) else {
        return false;
    };
    // WebCrypto may return a high-S signature; both are valid ECDSA, and the verifier takes the
    // canonical form.
    let signature = signature.normalize_s().unwrap_or(signature);
    let signed = format!("{AUTH_SCOPE}|{session_id}|{nonce}|{mac_fingerprint}");
    VerifyingKey::from(public)
        .verify(signed.as_bytes(), &signature)
        .is_ok()
}

/// The `a=fingerprint:sha-256 …` value of an SDP, in the app's normal form: hex, lowercase, no
/// separators. The app hashes this value in the auth sentence.
fn fingerprint_of_sdp(sdp: &str) -> Option<String> {
    for line in sdp.lines() {
        let lower = line.trim().to_ascii_lowercase();
        let Some(rest) = lower.strip_prefix("a=fingerprint:sha-256") else {
            continue;
        };
        let fingerprint: String = rest
            .chars()
            .filter(char::is_ascii_hexdigit)
            .collect();
        if !fingerprint.is_empty() {
            return Some(fingerprint);
        }
    }
    None
}

/// Registers the unknown device with the local server, status `pending`, so the screen can show it.
async fn register_device(
    config: &ComputerConfig,
    request: &DeviceRequest,
    public_key_thumbprint: &str,
) -> Result<(), String> {
    let response = reqwest::Client::new()
        .post(format!(
            "{}/api/remote/devices",
            config.local_api.trim_end_matches('/')
        ))
        .header("x-openbot-install-token", &config.install_token)
        .json(&serde_json::json!({
            "id": request.device_id,
            "name": request.name,
            "system": request.system,
            "publicKeyThumbprint": public_key_thumbprint,
        }))
        .send()
        .await
        .map_err(|error| format!("the device was not registered: {error}"))?;
    if !response.status().is_success() && response.status() != reqwest::StatusCode::CONFLICT {
        return Err(format!(
            "the local server refused the device ({})",
            response.status()
        ));
    }
    Ok(())
}

/// The person's decision comes from the local server's device status, never from this process.
async fn wait_approval(
    config: &ComputerConfig,
    device_id: &str,
    expected_thumbprint: &str,
) -> Result<Approval, String> {
    let deadline = tokio::time::Instant::now() + APPROVAL_WINDOW;
    loop {
        if tokio::time::Instant::now() >= deadline {
            return Ok(Approval::Expired);
        }
        let response = reqwest::Client::new()
            .get(format!(
                "{}/api/remote/devices/{device_id}",
                config.local_api.trim_end_matches('/')
            ))
            .header("x-openbot-install-token", &config.install_token)
            .send()
            .await
            .map_err(|error| format!("the device status could not be read: {error}"))?;
        if response.status().is_success() {
            let body: Value = response.json().await.map_err(|error| error.to_string())?;
            match body["device"]["status"].as_str().unwrap_or("pending") {
                "approved" => {
                    // Approval is for a key, not for an id. A row approved for another key must
                    // not authenticate this channel, even if the status is still `approved`.
                    let stored = body["device"]["publicKeyThumbprint"]
                        .as_str()
                        .unwrap_or("");
                    return Ok(if stored.eq_ignore_ascii_case(expected_thumbprint) {
                        Approval::Approved
                    } else {
                        Approval::Mismatch
                    });
                }
                "revoked" | "refused" => return Ok(Approval::Revoked),
                _ => {}
            }
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

fn mode_of(route: &str) -> Mode {
    if route == "relay" {
        Mode::Relay
    } else {
        Mode::Direct
    }
}

/// `relay` when either side of the selected pair is a relay candidate; `direct` otherwise.
fn route_of(local: RTCIceCandidateType, remote: RTCIceCandidateType) -> &'static str {
    if matches!(local, RTCIceCandidateType::Relay) || matches!(remote, RTCIceCandidateType::Relay) {
        "relay"
    } else {
        "direct"
    }
}

/// The live path, read from the pair ICE selected at this moment.
async fn current_route(peer: &dyn PeerConnection) -> &'static str {
    let Some(sctp) = peer.sctp().await else {
        return "direct";
    };
    let ice = sctp.transport().ice_transport();
    match ice.get_selected_candidate_pair().await {
        Ok(Some(pair)) => route_of(pair.local().typ, pair.remote().typ),
        _ => "direct",
    }
}

async fn forward(
    config: &ComputerConfig,
    request: &Option<DeviceRequest>,
    head: &Value,
    body: &[u8],
    route: &str,
) -> Result<(u16, Value, Vec<u8>), String> {
    let method = head["method"].as_str().unwrap_or("GET");
    let path = head["path"].as_str().unwrap_or("/");
    let mut builder = reqwest::Client::new()
        .request(
            reqwest::Method::from_bytes(method.as_bytes())
                .map_err(|error| format!("bad method: {error}"))?,
            format!("{}{}", config.server.trim_end_matches('/'), path),
        )
        .header("x-turno-endpoint", &config.endpoint_id)
        .header("x-turno-remote", &config.endpoint_secret)
        .header("x-turno-person", &config.person_id)
        .header(
            "x-turno-device",
            request
                .as_ref()
                .map(|request| request.device_id.as_str())
                .unwrap_or(""),
        )
        .header("x-turno-route", route);
    // The remote listener answers only at its logical host; the phone's frame carries the host it
    // was served from, because the page never forwards its own `Host` transport header.
    if let Some(host) = head["host"].as_str().filter(|host| !host.is_empty()) {
        builder = builder.header("host", host);
    }
    if !body.is_empty() {
        builder = builder.body(body.to_vec());
    }
    let response = builder.send().await.map_err(|error| error.to_string())?;
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .filter_map(|(name, value)| {
            value
                .to_str()
                .ok()
                .map(|value| (name.as_str().to_string(), Value::String(value.to_string())))
        })
        .collect::<serde_json::Map<String, Value>>();
    let answer = response.bytes().await.map_err(|error| error.to_string())?;
    Ok((status, Value::Object(headers), answer.to_vec()))
}

fn urlencoding(value: &str) -> String {
    value
        .bytes()
        .flat_map(|byte| {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
                vec![byte as char]
            } else {
                format!("%{byte:02X}").chars().collect()
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{
        auth_public_key, fingerprint_of_sdp, ice_servers_from, nonce_is_fresh,
        rfc7638_thumbprint, route_of, signature_holds, AUTH_SCOPE,
    };
    use base64::Engine;
    use p256::ecdsa::signature::Signer;
    use p256::ecdsa::SigningKey;
    use serde_json::{json, Value};
    use std::collections::HashSet;
    use webrtc::peer_connection::RTCIceCandidateType;

    fn key() -> (SigningKey, p256::PublicKey, Value) {
        let signing = SigningKey::from_slice(&[7u8; 32]).expect("test key");
        let public = p256::PublicKey::from(signing.verifying_key());
        let jwk: Value =
            serde_json::from_str(&public.to_jwk_string()).expect("public JWK");
        (signing, public, jwk)
    }

    #[test]
    fn a_jwk_object_and_a_serialized_jwk_are_the_same_p256_key() {
        let (_, _, jwk) = key();
        let from_object = auth_public_key(&json!({ "pubKey": jwk.clone() }))
            .expect("object accepted");
        let from_string = auth_public_key(&json!({
            "publicKeyJwk": jwk.to_string()
        }))
        .expect("serialized string accepted");
        assert_eq!(
            from_object.1, from_string.1,
            "the x coordinate survives both shapes"
        );
        assert_eq!(from_object.2, from_string.2);

        let wrong_curve = json!({
            "kty": "EC", "crv": "P-384", "x": "AA", "y": "BB"
        });
        assert!(auth_public_key(&json!({ "pubKey": wrong_curve })).is_none());
        let not_a_point = json!({
            "kty": "EC", "crv": "P-256", "x": "AA", "y": "BB"
        });
        assert!(auth_public_key(&json!({ "pubKey": not_a_point })).is_none());
    }

    #[test]
    fn the_rfc_7638_thumbprint_matches_the_rfc_8037_vector() {
        // RFC 8037 A.1's P-256 public key, canonicalized as RFC 7638 requires.
        assert_eq!(
            rfc7638_thumbprint(
                "MKBCTNIcKUSDii11ySs3526iDZ8AiTo7Tu6KPAqv7D4",
                "4Etl6SRW2YiLUrN5vfvVHuhp7x8PxltmWWlbbM4IFyM"
            ),
            "727f88fd634c0a57a1895a79d62ff4569384356d6ea447ab03cb046a6e619feb"
        );
    }

    #[test]
    fn a_valid_signature_holds_and_a_changed_sentence_does_not() {
        let (signing, public, _) = key();
        let nonce = "bm9uY2U";
        let fingerprint = "aabbcc";
        let signed = format!("{AUTH_SCOPE}|session-1|{nonce}|{fingerprint}");
        let signature: p256::ecdsa::Signature = signing.sign(signed.as_bytes());
        let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(signature.to_bytes());

        assert!(signature_holds(
            &public,
            "session-1",
            nonce,
            fingerprint,
            &encoded
        ));
        assert!(!signature_holds(
            &public,
            "session-2",
            nonce,
            fingerprint,
            &encoded
        ));
        assert!(!signature_holds(
            &public,
            "session-1",
            nonce,
            "ddeeff",
            &encoded
        ));
        assert!(!signature_holds(
            &public,
            "session-1",
            nonce,
            fingerprint,
            "not-a-signature"
        ));
    }

    #[test]
    fn the_same_nonce_is_refused_in_the_same_channel() {
        let mut seen = HashSet::new();
        assert!(nonce_is_fresh(&mut seen, "nonce-1"));
        assert!(!nonce_is_fresh(&mut seen, "nonce-1"));
        assert!(nonce_is_fresh(&mut seen, "nonce-2"));
        assert!(!nonce_is_fresh(&mut seen, ""));
    }

    #[test]
    fn hello_ice_servers_become_the_configuration_the_peer_uses() {
        let value = json!([
            { "urls": ["stun:turn.turnoagents.com:3478"] },
            {
                "urls": [
                    "turn:turn.turnoagents.com:3478?transport=udp",
                    "turns:turn.turnoagents.com:5349?transport=tcp"
                ],
                "username": "1795777830:phone-1",
                "credential": "signed-credential"
            },
            { "urls": [""] },
            { "urls": "not-an-array-or-string" }
        ]);
        let servers = ice_servers_from(&value);
        assert_eq!(servers.len(), 2);
        assert_eq!(
            servers[0].urls,
            vec!["stun:turn.turnoagents.com:3478".to_string()]
        );
        assert_eq!(servers[1].username, "1795777830:phone-1");
        assert_eq!(servers[1].credential, "signed-credential");

        let configuration = webrtc::peer_connection::RTCConfigurationBuilder::default()
            .with_ice_servers(servers.clone())
            .build();
        assert_eq!(configuration.ice_servers().len(), 2);
        assert_eq!(configuration.ice_servers()[1].urls, servers[1].urls);
        assert_eq!(
            configuration.ice_servers()[1].credential,
            "signed-credential"
        );
    }

    #[test]
    fn the_sdp_fingerprint_is_normalised_like_the_app() {
        assert_eq!(
            fingerprint_of_sdp(
                "v=0\r\na=fingerprint:sha-256 AB:CD:EF:01\r\n"
            )
            .as_deref(),
            Some("abcdef01")
        );
        assert!(fingerprint_of_sdp("v=0\r\n").is_none());
    }

    #[test]
    fn the_route_is_relay_when_either_side_is_a_relay_candidate() {
        assert_eq!(
            route_of(RTCIceCandidateType::Host, RTCIceCandidateType::Host),
            "direct"
        );
        assert_eq!(
            route_of(RTCIceCandidateType::Srflx, RTCIceCandidateType::Host),
            "direct"
        );
        assert_eq!(
            route_of(RTCIceCandidateType::Host, RTCIceCandidateType::Relay),
            "relay"
        );
        assert_eq!(
            route_of(RTCIceCandidateType::Relay, RTCIceCandidateType::Host),
            "relay"
        );
        assert_eq!(
            route_of(RTCIceCandidateType::Relay, RTCIceCandidateType::Relay),
            "relay"
        );
    }
}
