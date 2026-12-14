//! Desktop-specific Windows preflight. The script is embedded in the app; it never needs a checkout.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// One check the preflight made.
///
/// The status vocabulary is the script's own (`ok`, `warn`, `fail`, `unavailable`), kept as written
/// rather than mapped to an enum: a status this code has not heard of must not become a success, and
/// an unknown string reads as "not ok" below.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Check {
    pub name: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Preflight {
    pub checks: Vec<Check>,
}

impl Preflight {
    /// The checks that actually prevent the stack from working.
    ///
    /// Failures and unknown statuses block. A `warn` is something the guide already tolerates (the `.env` before step 7 is a
    /// warning, and so is a missing model key on a machine that has not been configured yet), and
    /// `unavailable` is a check that could not run — refusing the install for either would block a
    /// machine that is fine.
    pub fn blocking(&self) -> Vec<&Check> {
        self.checks
            .iter()
            .filter(|check| {
                !["ok", "warn", "unavailable"]
                    .iter()
                    .any(|status| check.status.eq_ignore_ascii_case(status))
            })
            .collect()
    }

    /// What the person is told, in one sentence per failing check.
    ///
    /// THE SCRIPT'S OWN WORDS, DROPPED. Its `detail` names commands and paths, which is what the
    /// guide is for and what this screen exists to avoid. A check with no plain sentence of ours says
    /// what it is about and nothing else; that is better than a `dism.exe` line in a setup wizard.
    ///
    /// MATCHED BY PREFIX, because the script names checks with their subject inline: `WSL distro
    /// Ubuntu`, `WSL tool: bun`, `Windows feature: VirtualMachinePlatform`. Matching the bare word
    /// would have missed almost all of them — which a test caught, not a reading.
    pub fn sentences(&self) -> Vec<String> {
        let mut said: Vec<String> = self
            .blocking()
            .into_iter()
            .map(|check| {
                let name = check.name.as_str();
                if name.starts_with("WSL distro") {
                    return "O Ubuntu onde o Turno roda não foi encontrado, ou não abre."
                        .to_string();
                }
                if name.starts_with("WSL tool:") {
                    let tool = name.trim_start_matches("WSL tool:").trim();
                    return format!("Falta instalar {tool} dentro do Ubuntu.");
                }
                if name.starts_with("Windows feature:") {
                    return "Uma opção do Windows que o Turno precisa está desligada.".to_string();
                }
                if name.starts_with("Model key") {
                    return "Falta a chave do modelo no arquivo de configuração.".to_string();
                }
                if name.starts_with("Desktop container engine")
                    || name.starts_with("Desktop Podman machine")
                {
                    return "O programa que roda os contêineres no Windows não está respondendo."
                        .to_string();
                }
                match name {
                    "WSL" | "WSL service" | "WSL version" => {
                        "O Windows precisa do WSL 2 ligado antes de continuar.".to_string()
                    }
                    "Firmware virtualisation" => {
                        "A virtualização está desligada nas configurações da máquina.".to_string()
                    }
                    "Windows restart pending" => {
                        "Reinicie o Windows e abra o Turno novamente.".to_string()
                    }
                    "Windows host" | "Windows build" => {
                        "Este Windows é mais antigo do que o Turno precisa.".to_string()
                    }
                    "Docker inside WSL" => {
                        "O Docker dentro do Ubuntu não está respondendo.".to_string()
                    }
                    "OpenBot checkout in WSL" | "Turno checkout in WSL" => {
                        "A pasta do Turno não está onde o instalador espera.".to_string()
                    }
                    "M5c home" | "M5c login" => {
                        "A pasta de login do Claude não está com as permissões certas.".to_string()
                    }
                    "Ports" | "Demo ports" => {
                        "Uma das portas que o Turno precisa já está em uso.".to_string()
                    }
                    other => format!("Uma verificação falhou: {other}."),
                }
            })
            .collect();
        said.sort();
        said.dedup();
        said
    }
}

/// Whether the JSON is the shape this module understands.
///
/// A preflight that printed something else — a PowerShell parse error, an older script — is not a
/// silent pass. `None` makes the caller say the check could not be read, which is true and actionable.
pub fn parse_preflight(json: &str) -> Option<Preflight> {
    let result = serde_json::from_str::<Preflight>(json).ok()?;
    if result.checks.is_empty() {
        None
    } else {
        Some(result)
    }
}

/// Embed the same preflight shipped for support, selecting its desktop-only checks.
pub const PREFLIGHT: &str = include_str!("../../../win/preflight.ps1");

/// Compress before UTF-16/base64 encoding: the full script exceeds Windows' command-line limit.
pub fn encoded_preflight(script: &str) -> std::io::Result<String> {
    use base64::Engine;
    use std::io::Write;
    let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    gzip.write_all(script.as_bytes())?;
    let data = base64::engine::general_purpose::STANDARD.encode(gzip.finish()?);
    let wrapper = format!("$b=[Convert]::FromBase64String('{data}'); $m=New-Object IO.MemoryStream(,$b); $g=New-Object IO.Compression.GzipStream($m,[IO.Compression.CompressionMode]::Decompress); $r=New-Object IO.StreamReader($g,[Text.Encoding]::UTF8); & ([ScriptBlock]::Create($r.ReadToEnd())) -Desktop -Json");
    let utf16: Vec<u8> = wrapper.encode_utf16().flat_map(u16::to_le_bytes).collect();
    Ok(base64::engine::general_purpose::STANDARD.encode(utf16))
}

pub fn interpret_preflight(text: &str, success: bool) -> Result<(), crate::problem::Problem> {
    let result = parse_preflight(text).ok_or_else(|| {
        crate::problem::Problem::with(
            "Não foi possível verificar este computador. Tente novamente.",
            "preflight returned invalid JSON",
        )
    })?;
    let failures = result.sentences();
    if !success || !failures.is_empty() {
        return Err(crate::problem::Problem::with(
            if failures.is_empty() {
                "Não foi possível verificar este computador. Tente novamente.".into()
            } else {
                failures.join(" ")
            },
            "preflight failed",
        ));
    }
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn run_preflight() -> Result<(), crate::problem::Problem> {
    let encoded = encoded_preflight(PREFLIGHT).map_err(|error| {
        crate::problem::Problem::with(
            "Não foi possível verificar este computador. Tente novamente.",
            error.to_string(),
        )
    })?;
    let output = crate::quiet::command("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encoded])
        .output()
        .map_err(|error| {
            crate::problem::Problem::with(
                "Não foi possível verificar este computador. Tente novamente.",
                error.to_string(),
            )
        })?;
    interpret_preflight(
        &String::from_utf8_lossy(&output.stdout),
        output.status.success(),
    )
}

/// Where the beta scripts live in a checkout.
pub fn scripts_root(root: &Path) -> PathBuf {
    root.join("win")
}

/// The proposed preflight command: PowerShell, no profile, and the beta's own flags.
///
/// `-AllowUnavailable` because most checks cannot pass before the stack exists, and refusing to run
/// on those would make this step impossible on a fresh machine. `-Json` so the answer is data.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn preflight_args(script: &Path, distro: &str) -> Vec<String> {
    vec![
        "-NoProfile".into(),
        "-NonInteractive".into(),
        "-ExecutionPolicy".into(),
        "Bypass".into(),
        "-File".into(),
        script.display().to_string(),
        "-Json".into(),
        "-AllowUnavailable".into(),
        "-Distro".into(),
        distro.into(),
    ]
}

/// The proposed bootstrap command inside a distro: `wsl.exe -d <distro> -- bash …`.
///
/// The `--` matters: without it `wsl.exe` may read a later argument as its own.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn bootstrap_args(distro: &str, script: &str) -> Vec<String> {
    vec![
        "-d".into(),
        distro.into(),
        "--".into(),
        "bash".into(),
        script.into(),
    ]
}

/// A proposed line for the install screen.
pub fn checking_line() -> &'static str {
    "Conferindo o que já está pronto no Ubuntu."
}

/// A proposed line for a successful check.
pub fn checked_ok_line() -> &'static str {
    "O Ubuntu está pronto para o Turno."
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(name: &str, status: &str) -> Check {
        Check {
            name: name.into(),
            status: status.into(),
            detail: None,
        }
    }

    #[test]
    fn desktop_preflight_is_within_the_windows_command_line_limit() {
        let encoded = encoded_preflight(PREFLIGHT).unwrap();
        assert!(
            encoded.len() + 256 < 32767,
            "encoded command is too long: {}",
            encoded.len()
        );
    }

    #[test]
    fn preflight_requires_success_and_a_valid_clean_result() {
        let clean = r#"{"checks":[{"name":"Windows host","status":"ok"}]}"#;
        let failed = r#"{"checks":[{"name":"Windows restart pending","status":"fail"}]}"#;
        assert!(interpret_preflight(clean, true).is_ok());
        assert!(interpret_preflight(clean, false).is_err());
        assert!(interpret_preflight(failed, true).is_err());
        assert!(interpret_preflight("{}", true).is_err());
    }

    #[test]
    fn only_failures_block() {
        /*
         * The distinction this file exists for. A `warn` is what the guide already tolerates, and
         * `unavailable` is a check that could not run; refusing an install for either would stop a
         * machine that works.
         */
        let preflight = Preflight {
            checks: vec![
                check("WSL service", "ok"),
                check("Model key (.env)", "warn"),
                check("WSL tool: claude", "unavailable"),
                check("Docker inside WSL", "fail"),
            ],
        };
        let blocking = preflight.blocking();
        assert_eq!(blocking.len(), 1);
        assert_eq!(blocking[0].name, "Docker inside WSL");
    }

    #[test]
    fn a_status_nobody_expected_is_not_a_success() {
        // `ok` is the only pass. A script that grows a new word must not read as "fine".
        let preflight = Preflight {
            checks: vec![check("Docker inside WSL", "degraded")],
        };
        assert_eq!(preflight.blocking().len(), 1);
        assert_eq!(preflight.sentences().len(), 1);
    }

    #[test]
    fn every_failing_check_gets_a_plain_sentence() {
        let preflight = Preflight {
            checks: vec![
                check("WSL", "fail"),
                check("Docker inside WSL", "fail"),
                check("Model key (.env)", "fail"),
            ],
        };
        let said = preflight.sentences();
        assert_eq!(said.len(), 3);
        // No command, no path, no jargon.
        for sentence in &said {
            assert!(!sentence.contains("dism"), "{sentence}");
            assert!(!sentence.contains("wsl --"), "{sentence}");
        }
    }

    #[test]
    fn the_scripts_real_names_are_recognised() {
        /*
         * FOUND BY READING THE SCRIPT, not the code: its names carry their subject inline
         * (`WSL distro Ubuntu`, `WSL tool: bun`, `Windows feature: VirtualMachinePlatform`). An
         * exact-match table passed every test I had written and would have failed the person, whose
         * screen would have read "Uma verificação falhou: WSL distro Ubuntu."
         */
        let preflight = Preflight {
            checks: vec![
                check("WSL distro Ubuntu", "fail"),
                check("WSL tool: bun", "fail"),
                check("Windows feature: VirtualMachinePlatform", "fail"),
                check("Desktop Podman machine", "fail"),
                check("Turno checkout in WSL", "fail"),
                check("M5c home", "fail"),
            ],
        };
        let said = preflight.sentences();
        for sentence in &said {
            assert!(
                !sentence.contains("Uma verificação falhou"),
                "unmapped name reached the screen: {sentence}"
            );
        }
        // And the tool's own name survives, because it is the one word worth keeping.
        assert!(said.iter().any(|sentence| sentence.contains("bun")));
    }

    #[test]
    fn an_unknown_check_still_says_something() {
        let preflight = Preflight {
            checks: vec![check("Something New", "fail")],
        };
        let said = preflight.sentences();
        assert_eq!(said.len(), 1);
        assert!(said[0].contains("Something New"));
    }

    #[test]
    fn two_failures_of_one_kind_are_said_once() {
        let preflight = Preflight {
            checks: vec![
                check("Docker inside WSL", "fail"),
                check("Docker inside WSL", "fail"),
            ],
        };
        assert_eq!(preflight.sentences().len(), 1);
    }

    #[test]
    fn output_that_is_not_a_preflight_is_not_a_pass() {
        assert!(parse_preflight("<html>Not found</html>").is_none());
        assert!(parse_preflight("").is_none());
        assert!(parse_preflight("{\"checks\": []}").is_none());
    }

    #[test]
    fn a_preflight_without_checks_is_not_a_pass() {
        assert!(parse_preflight("{}").is_none());
    }

    #[test]
    fn the_commands_are_the_scripts_own_flags() {
        let args = preflight_args(Path::new("C:\\x\\win\\preflight.ps1"), "Ubuntu");
        assert!(args.contains(&"-Json".to_string()));
        assert!(args.contains(&"-AllowUnavailable".to_string()));
        assert!(args.contains(&"Ubuntu".to_string()));

        let boot = bootstrap_args("Ubuntu", "~/OpenBot/win/bootstrap-wsl.sh");
        // `--` before the command, or wsl.exe may consume a later argument as its own.
        let position = boot.iter().position(|arg| arg == "--").unwrap();
        assert_eq!(boot[position + 1], "bash");
    }
}
