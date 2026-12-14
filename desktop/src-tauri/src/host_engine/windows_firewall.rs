//! Windows Firewall loopback block for the Windows sandbox account (#642).
//!
//! A per-user outbound rule, scoped by `LocalUserAuthorizedList` to the TurnoSandbox SDDL, with
//! remote addresses 127.0.0.0/8 and ::1. This is the Codex `setup_provisioning/firewall.rs`
//! approach (Apache-2.0), reduced to the Turno/WAHA/Postgres ports. It is installed by the same
//! elevated setup as the account and removed by the uninstaller.

use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;

use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

const RULE_PREFIX: &str = "TurnoSandboxLoopbackBlock-";

pub fn install(sid: &str, ports: &[u16]) -> Result<(), String> {
    let ports = ports
        .iter()
        .map(u16::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let script = format!(
        r#"$ErrorActionPreference='Stop'
$sid='{sid}'
$ports=@({ports})
$policy=New-Object -ComObject HNetCfg.FwPolicy2
foreach ($port in $ports) {{
  foreach ($family in @(@('v4','127.0.0.0/8'), @('v6','::/127'))) {{
    $name="{RULE_PREFIX}$port-$($family[0])"
    try {{ $policy.Rules.Remove($name) | Out-Null }} catch {{}}
    $rule=New-Object -ComObject HNetCfg.FwRule
    $rule.Name=$name
    $rule.Description='Turno sandbox: block the Turno, WAHA and database loopback ports'
    $rule.Direction=1
    $rule.Action=0
    $rule.Enabled=$true
    $rule.Profiles=0x7FFFFFFF
    $rule.Protocol=6
    $rule.RemoteAddresses=$family[1]
    $rule.RemotePorts="$port"
    $rule.LocalUserAuthorizedList="O:LSD:(A;;CC;;;$sid)"
    $policy.Rules.Add($rule)
  }}
}}
"#
    );
    run(&script)
}

pub fn remove(ports: &[u16]) -> Result<(), String> {
    let ports = ports
        .iter()
        .map(u16::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let script = format!(
        r#"$ErrorActionPreference='Continue'
$ports=@({ports})
$policy=New-Object -ComObject HNetCfg.FwPolicy2
foreach ($port in $ports) {{
  try {{ $policy.Rules.Remove("{RULE_PREFIX}$port-v4") | Out-Null }} catch {{}}
  try {{ $policy.Rules.Remove("{RULE_PREFIX}$port-v6") | Out-Null }} catch {{}}
}}
"#
    );
    run(&script)
}

fn run(script: &str) -> Result<(), String> {
    let powershell = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
        .join("System32")
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe");
    let output = Command::new(powershell)
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            script,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|error| format!("run Windows Firewall: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "Windows Firewall rule failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    Ok(())
}
