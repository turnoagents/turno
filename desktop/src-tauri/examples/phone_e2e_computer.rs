//! The computer's real Link, for the phone e2e harness.
//!
//! Test-only: reads the config the proof server issued from the environment and runs
//! `run_computer` until the phone closes the channel. It is not a product entry point.
use openbot_desktop_lib::remote::link::{run_computer, ComputerConfig};
use std::time::Duration;
use tokio::sync::mpsc::unbounded_channel;

fn value(name: &str) -> Result<String, String> {
    std::env::var(name)
        .map(|value| value.trim().to_string())
        .map_err(|_| format!("{name} is required"))
        .and_then(|value| {
            if value.is_empty() {
                Err(format!("{name} is empty"))
            } else {
                Ok(value)
            }
        })
}

#[tokio::main]
async fn main() -> Result<(), String> {
    let config = ComputerConfig {
        signaling_url: value("LINK_SIGNALING_URL")?,
        token: value("LINK_COMPUTER_TOKEN")?,
        computer_id: value("LINK_COMPUTER_ID")?,
        person_id: value("LINK_PERSON_ID")?,
        endpoint_id: value("LINK_ENDPOINT_ID")?,
        endpoint_secret: value("LINK_ENDPOINT_SECRET")?,
        server: value("LINK_SERVER")?,
        local_api: value("LINK_LOCAL_API")?,
        install_token: value("LINK_INSTALL_TOKEN")?,
        app_version: "e2e".into(),
        server_version: "e2e".into(),
    };
    let (requests, _receiver) = unbounded_channel();
    eprintln!("COMPUTER-READY");
    /*
     * `run_computer` serves one phone channel and returns; the app's supervisor would start it
     * again. The frame-attack harness needs many sequential channels against the same proof
     * server, so the test-only example does what the supervisor does and reconnects in a loop.
     */
    loop {
        if let Err(error) = run_computer(config.clone(), requests.clone()).await {
            eprintln!("COMPUTER-RESTART {error}");
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}
