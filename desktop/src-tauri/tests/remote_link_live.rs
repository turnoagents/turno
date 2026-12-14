//! The real Link, end to end, against the local central: a computer and a phone, both `webrtc-rs`,
//! offer/answer/candidates through `/v1/signal`, the `turno.v1` DataChannel, the auth handshake, and
//! one HTTP request delivered to a stand-in `3002`.
//!
//! Run with the central up (`./central/dev.sh start`):
//! `cargo test --test remote_link_live -- --nocapture`.
//!
//! The phone here is a Rust peer with a real `webrtc-rs` connection; it is the same protocol the PWA
//! speaks, so a pass proves the computer's side of it. The WebKit harness exercises the browser's.

use bytes::BytesMut;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender};
use tokio_tungstenite::tungstenite::Message;
use webrtc::data_channel::{DataChannel, DataChannelEvent};
use webrtc::peer_connection::{
    MediaEngine, PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler,
    RTCIceCandidateInit, RTCIceGatheringState, RTCSessionDescription,
};

use openbot_desktop_lib::connector::{encode, Decoder, Kind, HEADER_BYTES};
use openbot_desktop_lib::remote::link::{run_computer, ComputerConfig};

const CENTRAL: &str = "ws://127.0.0.1:3200/v1/signal";

fn token(role: &str, id: &str) -> String {
    // The app's proof mints both sides through the account's route; the ordinary run asks dev.sh.
    let from_route = match role {
        "computer" => std::env::var("LINK_COMPUTER_TOKEN"),
        _ => std::env::var("LINK_PHONE_TOKEN"),
    };
    if let Ok(token) = from_route {
        if !token.trim().is_empty() {
            return token.trim().to_string();
        }
    }
    let output = std::process::Command::new("./central/dev.sh")
        .args(["token", role, id])
        .current_dir(workspace_root())
        .output()
        .expect("central/dev.sh token");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_string()
}

fn env_value(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// The claims of a signed signaling token; the central verifies the signature, and this only reads
/// the account and the computer the token names.
fn token_claims(token: &str) -> Value {
    use base64::Engine;
    let body = token.split('.').next().unwrap_or_default();
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(body.as_bytes())
        .expect("a signaled token body");
    serde_json::from_slice(&bytes).expect("signaling claims")
}

/// Mints a token through the app's own route, so a run queued behind other heavy work still uses a
/// fresh 120-second token.
async fn mint_from_route(base: &str, install: &str, body: Value) -> Value {
    reqwest::Client::new()
        .post(format!(
            "{}/api/connect/signaling-token",
            base.trim_end_matches('/')
        ))
        .header("x-openbot-install-token", install)
        .json(&body)
        .send()
        .await
        .expect("the proof route answers")
        .error_for_status()
        .expect("the proof route accepts the installation secret")
        .json()
        .await
        .expect("the proof route's body")
}

fn id_or(name: &str, fallback: impl FnOnce() -> String) -> String {
    env_value(name).unwrap_or_else(fallback)
}

fn workspace_root() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn envelope(kind: &str, body: Value) -> Message {
    Message::Text(
        json!({"v":1,"type":kind,"id":format!("t{}", rand_id()),"body":body})
            .to_string()
            .into(),
    )
}

fn rand_id() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64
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

async fn build_peer(
    channels: UnboundedSender<Arc<dyn DataChannel>>,
) -> (
    impl PeerConnection,
    UnboundedReceiver<RTCIceCandidateInit>,
    UnboundedReceiver<RTCIceGatheringState>,
) {
    let (gather_tx, gather) = tokio::sync::mpsc::unbounded_channel();
    let (candidate_tx, candidates) = tokio::sync::mpsc::unbounded_channel();
    let mut media = MediaEngine::default();
    media.register_default_codecs().unwrap();
    let peer = PeerConnectionBuilder::new()
        .with_media_engine(media)
        .with_handler(Arc::new(Handler {
            gather: gather_tx,
            candidates: candidate_tx,
            channels,
        }))
        .with_udp_addrs(vec!["127.0.0.1:0"])
        .build()
        .await
        .unwrap();
    (peer, candidates, gather)
}

/// One line of JSON, as the auth stream carries it.
fn json_line(value: Value) -> Vec<u8> {
    format!("{value}\n").into_bytes()
}

#[ignore = "needs the local central on 127.0.0.1:3200 (./central/dev.sh start)"]
#[tokio::test(flavor = "multi_thread")]
async fn a_phone_reaches_the_computer_through_the_local_central() {
    // The app proof sets the real local API and the real 3002; the ordinary run uses stand-ins.
    let real = match (env_value("LINK_SERVER"), env_value("LINK_LOCAL_API")) {
        (Some(server), Some(local)) => Some((server, local)),
        (None, None) => None,
        _ => panic!("LINK_SERVER and LINK_LOCAL_API must be set together"),
    };
    let (server_url, local_api, server_task, local_server_task) = match real {
        Some((server, local)) => (server, local, None, None),
        None => {
            let (server, server_url) = mock_3002().await;
            let (local, local_api) = mock_3001().await;
            (server_url, local_api, Some(server), Some(local))
        }
    };
    let route_base = env_value("LINK_ROUTE_BASE");
    let route_install = env_value("LINK_ROUTE_INSTALL");
    let route = match (&route_base, &route_install) {
        (Some(base), Some(install)) => Some((base.as_str(), install.as_str())),
        (None, None) => None,
        _ => panic!("LINK_ROUTE_BASE and LINK_ROUTE_INSTALL must be set together"),
    };
    let mut route_signaling = None;
    let (computer, computer_id, person_id) = if let Some((base, install)) = route {
        let answer = mint_from_route(base, install, json!({"role":"computer"})).await;
        route_signaling = answer["signalingUrl"].as_str().map(str::to_string);
        let token = answer["token"]
            .as_str()
            .expect("the route issued a computer token")
            .to_string();
        let claims = token_claims(&token);
        (
            token,
            claims["cid"]
                .as_str()
                .expect("the computer token names the computer")
                .to_string(),
            claims["sub"]
                .as_str()
                .expect("the computer token names the account")
                .to_string(),
        )
    } else {
        let suffix = rand_id();
        let id = id_or("LINK_COMPUTER_ID", || format!("dev-mac-{suffix}"));
        (
            token("computer", &id),
            id,
            env_value("LINK_PERSON_ID").unwrap_or_else(|| "person-1".to_string()),
        )
    };
    let phone_id = id_or("LINK_PHONE_ID", || format!("dev-phone-{}", rand_id()));
    let phone = if let Some((base, install)) = route {
        mint_from_route(base, install, json!({"role":"phone","deviceId":phone_id})).await["token"]
            .as_str()
            .expect("the route issued a phone token")
            .to_string()
    } else {
        token("phone", &phone_id)
    };
    let signaling_url = env_value("LINK_SIGNALING_URL")
        .or(route_signaling)
        .unwrap_or_else(|| CENTRAL.to_string());
    let install_token =
        env_value("LINK_INSTALL_TOKEN").unwrap_or_else(|| "test-install-token".to_string());

    let (requests, mut pending) = tokio::sync::mpsc::unbounded_channel();
    let computer_task = tokio::spawn(run_computer(
        ComputerConfig {
            signaling_url: signaling_url.clone(),
            token: computer,
            computer_id: computer_id.clone(),
            person_id,
            endpoint_id: env_value("LINK_ENDPOINT_ID").unwrap_or_else(|| "endpoint-1".to_string()),
            endpoint_secret: env_value("LINK_ENDPOINT_SECRET")
                .unwrap_or_else(|| "secret-1".to_string()),
            server: server_url,
            local_api: local_api.clone(),
            install_token: install_token.clone(),
            app_version: "0.0.0".to_string(),
            server_version: "test".to_string(),
        },
        requests,
    ));
    // The person's Permitir comes from the local server's route, as the screen presses it.
    let approve_api = local_api.clone();
    let _approval_task = tokio::spawn(async move {
        while let Some(request) = pending.recv().await {
            eprintln!("[test] pending {} ({})", request.name, request.system);
            let _ = reqwest::Client::new()
                .post(format!(
                    "{approve_api}/api/remote/devices/{}/approve",
                    request.device_id
                ))
                .header("x-openbot-install-token", &install_token)
                .send()
                .await;
        }
    });
    let (to_computer, _from_computer) = tokio::sync::mpsc::unbounded_channel::<Value>();
    let (_to_phone, from_phone) = tokio::sync::mpsc::unbounded_channel::<Value>();
    let phone_task = tokio::spawn(run_phone(
        signaling_url,
        phone,
        computer_id.clone(),
        phone_id.clone(),
        to_computer,
        from_phone,
    ));

    let phone_done = tokio::time::timeout(Duration::from_secs(25), phone_task)
        .await
        .expect("the phone did not finish");
    match &phone_done {
        Ok(Ok(())) => eprintln!("[test] phone ok"),
        Ok(Err(error)) => eprintln!("[test] phone error: {error}"),
        Err(error) => eprintln!("[test] phone join error: {error}"),
    }
    let computer_done = tokio::time::timeout(Duration::from_secs(10), computer_task)
        .await
        .expect("the computer did not finish");
    match &computer_done {
        Ok(Ok(())) => eprintln!("[test] computer ok"),
        Ok(Err(error)) => eprintln!("[test] computer error: {error}"),
        Err(error) => eprintln!("[test] computer join error: {error}"),
    }
    phone_done.expect("phone task").expect("phone");
    computer_done.expect("computer task").expect("computer");
    if let Some(server) = server_task {
        server.abort();
    }
    if let Some(local_server) = local_server_task {
        local_server.abort();
    }
}

async fn run_phone(
    url: String,
    token: String,
    computer_id: String,
    phone_id: String,
    to_computer: UnboundedSender<Value>,
    mut from_computer: UnboundedReceiver<Value>,
) -> Result<(), String> {
    let (mut ws, _) =
        tokio_tungstenite::connect_async(format!("{url}?token={}", urlencoding(&token)))
            .await
            .map_err(|e| e.to_string())?;
    eprintln!("[phone] hello");
    ws.send(envelope(
        "hello",
        json!({"role":"phone","deviceId":phone_id,"computerId":computer_id}),
    ))
    .await
    .map_err(|e| e.to_string())?;

    // The computer may join after us; the offer would be lost before `peer-joined`.
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            match ws.next().await {
                Some(Ok(Message::Text(text))) => {
                    let value: Value = serde_json::from_str(&text).ok()?;
                    eprintln!("[phone] wait saw {:?}", value["type"]);
                    if value["type"] == "peer-joined"
                        || (value["type"] == "hello" && value["body"]["peer"] == true)
                    {
                        return Some(());
                    }
                }
                // Ping/pong and binaries are not the room's answer; keep reading.
                Some(Ok(_)) => continue,
                Some(Err(error)) => {
                    eprintln!("[phone] wait error: {error}");
                    return None;
                }
                None => return None,
            }
        }
    })
    .await
    .map_err(|_| "the computer never joined".to_string())?
    .ok_or("the signaling socket ended")?;
    eprintln!("[phone] peer joined, offering");

    let (channel_tx, _channels) = tokio::sync::mpsc::unbounded_channel();
    let (pc, _candidates, mut gather) = build_peer(channel_tx).await;
    let channel = pc
        .create_data_channel("turno.v1", None)
        .await
        .map_err(|e| e.to_string())?;
    let offer = pc.create_offer(None).await.map_err(|e| e.to_string())?;
    pc.set_local_description(offer)
        .await
        .map_err(|e| e.to_string())?;
    while let Some(state) = gather.recv().await {
        if state == RTCIceGatheringState::Complete {
            break;
        }
    }
    let offer = pc.local_description().await.ok_or("no local offer")?;
    eprintln!("[phone] offer sent");
    ws.send(envelope(
        "offer",
        json!({"sdp":offer.sdp,"sdpType":"offer"}),
    ))
    .await
    .map_err(|e| e.to_string())?;

    let mut remote_set = false;
    loop {
        tokio::select! {
            message = ws.next() => {
                let Some(message) = message else { break };
                let message = message.map_err(|e| e.to_string())?;
                if let Message::Text(text) = message {
                    let value: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
                    match value["type"].as_str().unwrap_or("") {
                        "answer" => {
                            eprintln!("[phone] answer");
                            let sdp = value["body"]["sdp"].as_str().ok_or("answer without sdp")?.to_string();
                            pc.set_remote_description(RTCSessionDescription::answer(sdp).map_err(|e| e.to_string())?)
                                .await.map_err(|e| e.to_string())?;
                            remote_set = true;
                        }
                        "candidate" => {
                            if let Ok(c) = serde_json::from_value::<RTCIceCandidateInit>(value["body"].clone()) {
                                let _ = pc.add_ice_candidate(c).await;
                            }
                        }
                        _ => {}
                    }
                }
            }
            incoming = from_computer.recv() => {
                let Some(value) = incoming else { break };
                let kind = value["type"].as_str().unwrap_or("");
                if matches!(kind, "answer" | "candidate") {
                    let text = json!({"v":1,"type":kind,"id":format!("p{}", rand_id()),"body":value["body"].clone()}).to_string();
                    let _ = ws.send(Message::Text(text.into())).await;
                }
            }
        }
        if remote_set {
            break;
        }
    }
    // The phone created the channel; open it and run the handshake.
    while let Some(event) = channel.poll().await {
        if matches!(event, DataChannelEvent::OnOpen) {
            eprintln!("[phone] channel open");
            break;
        }
    }
    // Wait for the computer's DataChannel (the answerer sees it) via the handler would be here; the
    // phone already owns it.
    // OPEN stream 1, then the auth frames as newline JSON on DATA.
    send_frame(&channel, build_frame(Kind::Open, 1, b"{}")).await?;
    send_frame(
        &channel,
        build_frame(
            Kind::Data,
            1,
            &json_line(json!({"t":"hello","app":"0.0.0","api":1})),
        ),
    )
    .await?;
    let mut decoder = Decoder::default();
    let mut lines = Vec::new();
    let mut pending_seen = false;
    let mut auth_ok = false;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    while tokio::time::Instant::now() < deadline && !auth_ok {
        let event = tokio::time::timeout(Duration::from_secs(5), channel.poll()).await;
        let message = match event {
            Ok(Some(DataChannelEvent::OnMessage(message))) => message,
            // `OnOpen`, buffered-amount events and the like are not the handshake's answer.
            Ok(Some(_)) => continue,
            _ => break,
        };
        eprintln!("[phone] auth got {} bytes", message.data.len());
        decoder.push(&message.data).unwrap();
        while let Some(frame) = decoder.next().unwrap() {
            eprintln!(
                "[phone] auth frame {:?} stream {}",
                frame.kind, frame.stream
            );
            if frame.kind == Kind::Data && frame.stream == 1 {
                lines.extend_from_slice(&frame.payload);
                while let Some(position) = lines.iter().position(|b| *b == b'\n') {
                    let line: Vec<u8> = lines.drain(..=position).collect();
                    let value: Value = serde_json::from_slice(&line[..line.len() - 1]).unwrap();
                    match value["t"].as_str().unwrap_or("") {
                        "hello-ok" => {
                            let auth = json_line(json!({
                                "t":"auth","deviceId":phone_id,"publicKeyJwk":{"kty":"EC"},
                                "nonce":"n1","sig":"s1","protocol":1,"appVersion":"0.0.0","shellVersion":"0.0.0","name":"iPhone de teste","system":"iOS 19"
                            }));
                            send_frame(&channel, build_frame(Kind::Data, 1, &auth)).await?;
                        }
                        "pending" => {
                            pending_seen = true;
                            eprintln!("[phone] pending");
                        }
                        "auth-ok" => {
                            auth_ok = true;
                            eprintln!("[phone] auth-ok");
                        }
                        "refused" => return Err("refused".into()),
                        _ => {}
                    }
                }
            }
        }
    }
    if !pending_seen || !auth_ok {
        return Err(format!(
            "auth did not finish: pending={pending_seen} ok={auth_ok}"
        ));
    }
    // The HTTP request: OPEN 2, DATA path? The OPEN carries the JSON.
    let mut head = json!({"method":"GET","path":"/health","headers":{}});
    if let Ok(host) = std::env::var("LINK_REMOTE_HOST") {
        if !host.trim().is_empty() {
            head["host"] = json!(host.trim());
        }
    }
    let request = serde_json::to_vec(&head).unwrap();
    send_frame(&channel, build_frame(Kind::Open, 2, &request)).await?;
    send_frame(&channel, build_frame(Kind::End, 2, &[])).await?;
    let mut status = None;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while tokio::time::Instant::now() < deadline && status.is_none() {
        let event = tokio::time::timeout(Duration::from_secs(5), channel.poll()).await;
        let message = match event {
            Ok(Some(DataChannelEvent::OnMessage(message))) => message,
            // `OnOpen`, buffered-amount events and the like are not the handshake's answer.
            Ok(Some(_)) => continue,
            _ => break,
        };
        decoder.push(&message.data).unwrap();
        while let Some(frame) = decoder.next().unwrap() {
            if frame.kind == Kind::Open && frame.stream == 2 {
                let value: Value = serde_json::from_slice(&frame.payload).unwrap();
                status = value["status"].as_u64();
            }
        }
    }
    let status = status.ok_or("no response status")?;
    eprintln!("[phone] http status {status}");
    assert_eq!(status, 200, "the computer's bridge answered {status}");
    // The channel now carries many requests; the phone says goodbye so the computer's run ends.
    send_frame(
        &channel,
        build_frame(Kind::Data, 1, &json_line(json!({"t":"bye"}))),
    )
    .await?;
    let _ = to_computer;
    let _ = HEADER_BYTES;
    Ok(())
}

fn build_frame(kind: Kind, stream: u32, payload: &[u8]) -> Vec<u8> {
    encode(kind, stream, payload).unwrap()
}

async fn send_frame(channel: &Arc<dyn DataChannel>, bytes: Vec<u8>) -> Result<(), String> {
    channel
        .send(BytesMut::from(&bytes[..]))
        .await
        .map_err(|e| e.to_string())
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

/// A stand-in for the local server's device routes: register, read status, approve.
async fn mock_3001() -> (tokio::task::JoinHandle<()>, String) {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};
    let statuses: Arc<Mutex<HashMap<String, String>>> = Arc::new(Mutex::new(HashMap::new()));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let states = statuses.clone();
            tokio::spawn(async move {
                let mut request = vec![0u8; 8192];
                let read = stream.read(&mut request).await.unwrap_or(0);
                let text = String::from_utf8_lossy(&request[..read]).to_string();
                let first = text.lines().next().unwrap_or("");
                let mut parts = first.split_whitespace();
                let method = parts.next().unwrap_or("GET");
                let path = parts.next().unwrap_or("/");
                let id = |path: &str| path.split('/').nth(4).unwrap_or("").to_string();
                let (status, body) = if method == "POST" && path == "/api/remote/devices" {
                    let id = text
                        .split("\"id\":\"")
                        .nth(1)
                        .and_then(|rest| rest.split('"').next())
                        .unwrap_or("")
                        .to_string();
                    states.lock().unwrap().insert(id, "pending".to_string());
                    (
                        "201 Created",
                        r#"{"device":{"status":"pending"}}"#.to_string(),
                    )
                } else if method == "POST" && path.ends_with("/approve") {
                    states
                        .lock()
                        .unwrap()
                        .insert(id(path), "approved".to_string());
                    ("200 OK", r#"{"device":{"status":"approved"}}"#.to_string())
                } else if method == "GET" && path.starts_with("/api/remote/devices/") {
                    let status = states
                        .lock()
                        .unwrap()
                        .get(&id(path))
                        .cloned()
                        .unwrap_or_else(|| "pending".to_string());
                    ("200 OK", format!(r#"{{"device":{{"status":"{status}"}}}}"#))
                } else {
                    ("404 Not Found", r#"{"error":"not found"}"#.to_string())
                };
                let response = format!(
                    "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes()).await;
            });
        }
    });
    (server, url)
}

/// A stand-in for `3002`: checks the four bridge headers and answers `/health`.
async fn mock_3002() -> (tokio::task::JoinHandle<()>, String) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let mut request = vec![0u8; 8192];
            let read = stream.read(&mut request).await.unwrap_or(0);
            let text = String::from_utf8_lossy(&request[..read]).to_lowercase();
            let authorized = text.contains("x-turno-endpoint: endpoint-1")
                && text.contains("x-turno-remote: secret-1")
                && text.contains("x-turno-person: person-1")
                && text.contains("x-turno-device: ")
                && text.contains("x-turno-route: direct");
            let body = if authorized {
                r#"{"ok":true}"#
            } else {
                r#"{"ok":false}"#
            };
            let status = if authorized {
                "200 OK"
            } else {
                "401 Unauthorized"
            };
            let response = format!(
                "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(response.as_bytes()).await;
        }
    });
    (server, url)
}
