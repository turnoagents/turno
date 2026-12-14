#Requires -Version 5.1
<#
.SYNOPSIS
  Preflight for the WIN-1 Windows path: WSL2, the desktop's container engine, the
  OpenBot stack inside Ubuntu, the M5c Claude login and the ports each one needs.

.DESCRIPTION
  Run from PowerShell on the Windows host, as the person who will use OpenBot. It
  does not install anything, start a container or read a credential: it only asks
  Windows, WSL and Ubuntu whether they are ready, and prints one table (or JSON).

  The desktop installer already enables WSL2 and prepares Podman. This script is
  the second gate: it catches the cases where the app looks installed but the
  Ubuntu side has no Docker, Bun, Hermes or Claude login, or where a port is held.

  Exit code 0 means no check failed. Warnings (for example "Claude login not done
  yet") do not fail; they tell the beta tester which step is still missing.

.PARAMETER Distro
  The WSL distribution to inspect. Default: Ubuntu.

.PARAMETER RepoPath
  The OpenBot checkout inside that distribution. Default: ~/OpenBot.

.PARAMETER Ports
  Host ports the stack and the M5c proof need. Default: 3001, 3010, 4100,
  3911, 8660 and 47822.

.PARAMETER Json
  Emit a JSON object instead of the table.

.PARAMETER AllowUnavailable
  Return 0 even when a check fails. Used by the windows-latest job, where WSL2
  and Podman are deliberately absent; the human run uses the strict default.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File win/preflight.ps1

.EXAMPLE
  .\win\preflight.ps1 -Json | Out-File preflight.json
#>
[CmdletBinding()]
param(
    [string]$Distro = "Ubuntu",
    [string]$RepoPath = '$HOME/OpenBot',
    [int[]]$Ports = @(3001, 3010, 4100, 3911, 8660, 47822),
    [switch]$Json,
    [switch]$AllowUnavailable,
    [switch]$Desktop
)

$ErrorActionPreference = "Stop"
$script:checks = @()

function Add-Check {
    param(
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][ValidateSet("ok", "warn", "fail")][string]$Status,
        [string]$Detail = ""
    )
    $script:checks += [pscustomobject]@{
        name   = $Name
        status = $Status
        detail = $Detail
    }
}

function Invoke-Native {
    param(
        [Parameter(Mandatory)][string]$Program,
        [Parameter(Mandatory)][string[]]$Arguments
    )
    try {
        $output = & $Program @Arguments 2>&1
        return [pscustomobject]@{
            exitCode = $LASTEXITCODE
            output   = (($output | ForEach-Object { "$_" }) -join "`n").Trim()
        }
    } catch {
        return [pscustomobject]@{ exitCode = 127; output = $_.Exception.Message }
    }
}

function Invoke-WslBash {
    param([Parameter(Mandatory)][string]$Script)
    # `bash -lc` reads .profile, not .bashrc; prepend the two user bins so a fresh
    # bootstrap is found even when a tester's shell has not been reopened.
    $withPath = 'export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"; ' + $Script
    return Invoke-Native -Program "wsl.exe" -Arguments @("-d", $Distro, "--", "bash", "-lc", $withPath)
}

function Test-Port {
    param([Parameter(Mandatory)][int]$Port)
    try {
        $listener = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction Stop |
            Select-Object -First 1
        if ($null -eq $listener) { return $null }
        $processName = ""
        try { $processName = (Get-Process -Id $listener.OwningProcess -ErrorAction Stop).ProcessName } catch { }
        return [pscustomobject]@{ port = $Port; pid = $listener.OwningProcess; process = $processName }
    } catch {
        return $null
    }
}

if ($env:OS -ne "Windows_NT") {
    Add-Check -Name "Windows host" -Status "fail" -Detail "This preflight must run on Windows (it checks WSL2 and Win32 ports)."
} else {
    Add-Check -Name "Windows host" -Status "ok" -Detail ([Environment]::OSVersion.VersionString)
}

# Windows features can be enabled but remain unusable until a pending reboot.
if ($env:OS -eq "Windows_NT") {
    try {
        $cbsPending = Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending' -ErrorAction Stop
        $updatePending = Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired' -ErrorAction Stop
        $sessionManager = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -ErrorAction Stop
        $renamePending = $null -ne $sessionManager.PendingFileRenameOperations
        if ($cbsPending -or $updatePending -or $renamePending) {
            Add-Check -Name "Windows restart pending" -Status "fail" -Detail "Restart Windows before continuing."
        } else {
            Add-Check -Name "Windows restart pending" -Status "ok" -Detail "No pending restart found."
        }
    } catch {
        Add-Check -Name "Windows restart pending" -Status "fail" -Detail "Could not check the Windows restart state."
    }
}

# The desktop owns the WSL machine and checks its readiness in windows.rs. It does not use
# a separate Ubuntu checkout or the developer's Docker/Bun installation.
if ($Desktop) {
    $result = [pscustomobject]@{ checks = @($script:checks) }
    if ($Json) { $result | ConvertTo-Json -Depth 6 } else {
        $script:checks | Format-Table -Property Name, Status, Detail -AutoSize | Out-String | Write-Host
    }
    if (@($script:checks | Where-Object { $_.status -eq "fail" }).Count -gt 0) { exit 1 }
    exit 0
}

# --- Windows version and firmware virtualisation --------------------------------

if ($env:OS -eq "Windows_NT") {
    $os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
    $build = 0
    if ($null -ne $os) { $build = [int]$os.BuildNumber }
    if ($build -ge 19044) {
        Add-Check -Name "Windows build" -Status "ok" -Detail "build $build (Windows 10 21H2+ / Windows 11)"
    } else {
        Add-Check -Name "Windows build" -Status "fail" -Detail "build $build; WSL2 needs Windows 10 21H2+ or Windows 11"
    }

    $arch = $env:PROCESSOR_ARCHITECTURE
    if ($arch -eq "ARM64") {
        Add-Check -Name "CPU architecture" -Status "warn" -Detail "ARM64: WSL2 is not available inside an ARM VM on Apple silicon; use an x64 Windows machine for WIN-1."
    } else {
        Add-Check -Name "CPU architecture" -Status "ok" -Detail "$arch"
    }

    $cpu = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $cpu) {
        if ($cpu.VirtualizationFirmwareEnabled -eq $true) {
            Add-Check -Name "Firmware virtualisation" -Status "ok" -Detail "enabled"
        } else {
            Add-Check -Name "Firmware virtualisation" -Status "fail" -Detail "disabled in firmware; enable Intel VT-x/AMD-V, then restart Windows"
        }
    } else {
        Add-Check -Name "Firmware virtualisation" -Status "warn" -Detail "could not read Win32_Processor"
    }

    $isAdmin = $false
    try {
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        $principal = New-Object Security.Principal.WindowsPrincipal($identity)
        $isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    } catch { }
    if ($isAdmin) {
        foreach ($feature in @("Microsoft-Windows-Subsystem-Linux", "VirtualMachinePlatform")) {
            try {
                $state = Get-WindowsOptionalFeature -Online -FeatureName $feature -ErrorAction Stop
                $status = if ($state.State -eq "Enabled") { "ok" } else { "fail" }
                Add-Check -Name "Windows feature: $feature" -Status $status -Detail $state.State
            } catch {
                Add-Check -Name "Windows feature: $feature" -Status "warn" -Detail "could not read feature state"
            }
        }
    } else {
        Add-Check -Name "Windows features" -Status "warn" -Detail "run this preflight in an Administrator PowerShell to verify WSL and Virtual Machine Platform"
    }
}

# --- WSL2 and the Ubuntu side ---------------------------------------------------

$wsl = Get-Command wsl.exe -ErrorAction SilentlyContinue
if ($null -eq $wsl) {
    Add-Check -Name "WSL" -Status "fail" -Detail "wsl.exe not found; install it from an Administrator PowerShell with: wsl --install"
} else {
    $status = Invoke-Native -Program "wsl.exe" -Arguments @("--status")
    if ($status.exitCode -eq 0) {
        Add-Check -Name "WSL service" -Status "ok" -Detail "wsl --status answered"
    } else {
        Add-Check -Name "WSL service" -Status "warn" -Detail "wsl --status did not answer; run 'wsl --update' as Administrator"
    }

    $distroCheck = Invoke-WslBash -Script 'printf "%s" "${WSL_DISTRO_NAME:-}"'
    if ($distroCheck.exitCode -ne 0 -or $distroCheck.output -ne $Distro) {
        Add-Check -Name "WSL distro $Distro" -Status "fail" -Detail "could not enter '$Distro'; run 'wsl --list --verbose' and install Ubuntu with 'wsl --install -d Ubuntu'"
    } else {
        Add-Check -Name "WSL distro $Distro" -Status "ok" -Detail "entered $Distro"
        $kernel = Invoke-WslBash -Script 'uname -r'
        if ($kernel.exitCode -eq 0 -and ($kernel.output -match "microsoft-standard" -or $kernel.output -match "WSL2")) {
            Add-Check -Name "WSL version" -Status "ok" -Detail $kernel.output
        } else {
            Add-Check -Name "WSL version" -Status "fail" -Detail "kernel '$($kernel.output)' is not WSL2; run 'wsl --set-version $Distro 2'"
        }
    }
}

# --- Container engine: the desktop's Windows engine and Docker inside Ubuntu -----

$podman = Get-Command podman.exe -ErrorAction SilentlyContinue
if ($null -ne $podman) {
    $machines = Invoke-Native -Program "podman.exe" -Arguments @("machine", "list", "--format", "json")
    $running = $false
    if ($machines.exitCode -eq 0 -and $machines.output) {
        try {
            $parsed = $machines.output | ConvertFrom-Json
            foreach ($machine in @($parsed)) {
                if ($machine.Running -eq $true) { $running = $true }
            }
        } catch { }
    }
    if ($running) {
        Add-Check -Name "Desktop Podman machine" -Status "ok" -Detail "a Podman machine is running"
    } else {
        Add-Check -Name "Desktop Podman machine" -Status "fail" -Detail "no running Podman machine; start OpenBot Desktop once so it runs 'podman machine start'"
    }
} else {
    $docker = Get-Command docker.exe -ErrorAction SilentlyContinue
    if ($null -ne $docker) {
        $info = Invoke-Native -Program "docker.exe" -Arguments @("version", "--format", "{{.Server.Version}}")
        if ($info.exitCode -eq 0) {
            Add-Check -Name "Desktop container engine" -Status "ok" -Detail "Docker $($info.output)"
        } else {
            Add-Check -Name "Desktop container engine" -Status "fail" -Detail "Docker is installed but its server does not answer; start Docker Desktop"
        }
    } else {
        Add-Check -Name "Desktop container engine" -Status "fail" -Detail "neither podman.exe nor docker.exe found; run the OpenBot Desktop installer first"
    }
}

if ($null -ne $wsl) {
    $dockerInWsl = Invoke-WslBash -Script 'if ! command -v docker >/dev/null 2>&1; then echo missing; elif docker info >/dev/null 2>&1; then echo ok; elif docker info 2>&1 | grep -qi "permission denied"; then echo permission; else echo daemon; fi'
    switch ($dockerInWsl.output) {
        "ok" { Add-Check -Name "Docker inside WSL" -Status "ok" -Detail "docker info answered" }
        "permission" {
            Add-Check -Name "Docker inside WSL" -Status "fail" -Detail "docker is installed but the user cannot use it; close and reopen Ubuntu after win/bootstrap-wsl.sh"
        }
        "daemon" {
            Add-Check -Name "Docker inside WSL" -Status "fail" -Detail "Docker daemon is not running; run: sudo service docker start (or sudo systemctl enable --now docker)"
        }
        default {
            Add-Check -Name "Docker inside WSL" -Status "fail" -Detail "docker not found inside $Distro; run win/bootstrap-wsl.sh"
        }
    }

    foreach ($tool in @("bun", "claude", "hermes")) {
        $found = Invoke-WslBash -Script "command -v $tool >/dev/null 2>&1 && echo yes || echo no"
        if ($found.output -eq "yes") {
            Add-Check -Name "WSL tool: $tool" -Status "ok" -Detail "on PATH"
        } else {
            Add-Check -Name "WSL tool: $tool" -Status "fail" -Detail "missing; run win/bootstrap-wsl.sh (or install it inside $Distro)"
        }
    }

    $repo = Invoke-WslBash -Script "test -f `"$RepoPath/package.json`" && echo yes || echo no"
    if ($repo.output -eq "yes") {
        Add-Check -Name "Turno checkout in WSL" -Status "ok" -Detail $RepoPath
    } else {
        Add-Check -Name "Turno checkout in WSL" -Status "fail" -Detail "$RepoPath has no package.json; clone inside the Linux filesystem, not /mnt/c"
    }

    # The stack refuses to start without .env. It is created in step 7, after this
    # preflight, so a missing file is only a warning here. Once it exists, a missing
    # model key or a world-readable mode is a failure: step 8 would fail or leak.
    $envCheck = Invoke-WslBash -Script "cd `"$RepoPath`" 2>/dev/null || cd /; if [ ! -f .env ]; then echo missing; else mode=`$(stat -c '%a' .env); if grep -Eqi '^(OPENAI_API_KEY|ANTHROPIC_API_KEY)=(<|your|changeme|replace|example)' .env; then echo `"placeholder:`$mode`"; elif grep -Eq '^ANTHROPIC_API_KEY=[^[:space:]]' .env; then if grep -Eq '^BOT_PROVIDER=anthropic' .env; then echo `"anthropic:`$mode`"; else echo `"anthropic-noprovider:`$mode`"; fi; elif grep -Eq '^OPENAI_API_KEY=[^[:space:]]' .env; then echo `"openai:`$mode`"; else echo `"nokey:`$mode`"; fi; fi"
    $envStatus, $envMode = $envCheck.output -split ":", 2
    switch ($envStatus) {
        "missing" {
            Add-Check -Name "Model key (.env)" -Status "warn" -Detail "no .env yet; step 7 creates it. Re-run this preflight before step 8."
        }
        "nokey" {
            Add-Check -Name "Model key (.env)" -Status "fail" -Detail "neither OPENAI_API_KEY nor ANTHROPIC_API_KEY is set; finish step 7"
        }
        "placeholder" {
            Add-Check -Name "Model key (.env)" -Status "fail" -Detail "the key still looks like example text (<...>, your-key, changeme); paste the real beta model key"
        }
        "anthropic-noprovider" {
            Add-Check -Name "Model key (.env)" -Status "fail" -Detail "ANTHROPIC_API_KEY is set but BOT_PROVIDER is not anthropic; add BOT_PROVIDER=anthropic"
        }
        { $_ -in @("openai", "anthropic") } {
            if ($envMode -eq "600") {
                Add-Check -Name "Model key (.env)" -Status "ok" -Detail "$envStatus key present, .env is 0600"
            } else {
                Add-Check -Name "Model key (.env)" -Status "fail" -Detail ".env is '$envMode', not 600; run chmod 600 .env"
            }
        }
        default {
            Add-Check -Name "Model key (.env)" -Status "warn" -Detail "could not read .env; check it by hand"
        }
    }

    $m5c = Invoke-WslBash -Script 'test -x "$HOME/.openbot/m5c/bin/status" && echo yes || echo no'
    if ($m5c.output -eq "yes") {
        Add-Check -Name "M5c home" -Status "ok" -Detail "~/.openbot/m5c"
        $modes = Invoke-WslBash -Script 'for p in "$HOME/.openbot/m5c" "$HOME/.openbot/m5c/claude-code-home" "$HOME/.openbot/m5c/bin" "$HOME/.openbot/m5c/bin/login" "$HOME/.openbot/m5c/bin/status" "$HOME/.openbot/m5c/bin/claude"; do printf "%s %s\n" "$(stat -c "%a" "$p" 2>/dev/null || echo missing)" "$p"; done'
        foreach ($line in ($modes.output -split "`n")) {
            if (-not $line.Trim()) { continue }
            $parts = $line.Trim() -split "\s+", 2
            $mode = $parts[0]
            $path = $parts[1]
            if ($mode -eq "700") {
                Add-Check -Name "M5c mode" -Status "ok" -Detail "0700 $path"
            } else {
                Add-Check -Name "M5c mode" -Status "fail" -Detail "expected 700, got '$mode' for $path"
            }
        }
        $mode = Invoke-WslBash -Script 'stat -c "%a" "$HOME/.openbot/m5c/claude-code-auth" 2>/dev/null || echo missing'
        if ($mode.output -eq "700") {
            Add-Check -Name "CLAUDE_CONFIG_DIR mode" -Status "ok" -Detail "0700"
        } else {
            Add-Check -Name "CLAUDE_CONFIG_DIR mode" -Status "fail" -Detail "expected 700, got '$($mode.output)'"
        }
        $creds = Invoke-WslBash -Script 'test -f "$HOME/.openbot/m5c/claude-code-auth/.credentials.json" && stat -c "%a" "$HOME/.openbot/m5c/claude-code-auth/.credentials.json" || echo missing'
        if ($creds.output -eq "600") {
            Add-Check -Name "Claude credentials file" -Status "ok" -Detail ".credentials.json is 0600"
        } elseif ($creds.output -eq "missing") {
            Add-Check -Name "Claude credentials file" -Status "warn" -Detail "not logged in yet; run ~/.openbot/m5c/bin/login inside $Distro"
        } else {
            Add-Check -Name "Claude credentials file" -Status "fail" -Detail "expected 600, got '$($creds.output)'"
        }
        $login = Invoke-WslBash -Script '$HOME/.openbot/m5c/bin/status --json 2>/dev/null || echo "{}"'
        if ($login.output -match '"loggedIn"\s*:\s*true') {
            Add-Check -Name "Claude login" -Status "ok" -Detail "loggedIn: true"
        } else {
            Add-Check -Name "Claude login" -Status "warn" -Detail "loggedIn is not true; run the login step"
        }
    } else {
        Add-Check -Name "M5c home" -Status "warn" -Detail "run win/bootstrap-wsl.sh to create ~/.openbot/m5c"
    }
}

# --- Host ports ----------------------------------------------------------------

if ($env:OS -eq "Windows_NT") {
    foreach ($port in $Ports) {
        $holder = Test-Port -Port $port
        if ($null -eq $holder) {
            Add-Check -Name "Port $port" -Status "ok" -Detail "free"
        } else {
            Add-Check -Name "Port $port" -Status "warn" -Detail "held by PID $($holder.pid) ($($holder.process)); stop the old stack before starting a new one"
        }
    }
    foreach ($port in @(3905, 3906, 3909, 4310, 8652)) {
        $holder = Test-Port -Port $port
        if ($null -ne $holder) {
            Add-Check -Name "Demo port $port" -Status "warn" -Detail "the demo is listening here; this preflight must never be used against it"
        }
    }
    if ($null -ne $wsl) {
        $wslListening = Invoke-WslBash -Script 'for p in 3001 3010 4100 3911 8660 47822; do if command -v ss >/dev/null 2>&1 && ss -ltn 2>/dev/null | awk "{print \$4}" | grep -q ":$p$"; then echo "$p"; fi; done'
        foreach ($port in ($wslListening.output -split "`n")) {
            if ($port.Trim()) {
                Add-Check -Name "WSL port $($port.Trim())" -Status "warn" -Detail "a process inside $Distro is already listening"
            }
        }
    }
}

# --- Result --------------------------------------------------------------------

$failed = @($script:checks | Where-Object { $_.status -eq "fail" })
$warned = @($script:checks | Where-Object { $_.status -eq "warn" })
$result = [pscustomobject]@{
    ok        = ($failed.Count -eq 0)
    distro    = $Distro
    repoPath  = $RepoPath
    checkedAt = (Get-Date).ToUniversalTime().ToString("o")
    failures  = $failed.Count
    warnings  = $warned.Count
    checks    = $script:checks
}

if ($Json) {
    $result | ConvertTo-Json -Depth 6
} else {
    $script:checks | Format-Table -Property Name, Status, Detail -AutoSize | Out-String -Width 220 | Write-Host
    Write-Host ""
    Write-Host ("{0} checks: {1} ok, {2} warning(s), {3} failure(s)" -f $script:checks.Count, ($script:checks.Count - $failed.Count - $warned.Count), $warned.Count, $failed.Count)
    if ($failed.Count -gt 0) {
        Write-Host "Fix the failures above, then run the preflight again." -ForegroundColor Red
    } elseif ($warned.Count -gt 0) {
        Write-Host "Warnings are steps still to do (usually the Claude login); failures must be zero before the M5c fake proof." -ForegroundColor Yellow
    } else {
        Write-Host "Ready for the WIN-1 fake proof." -ForegroundColor Green
    }
}

if (-not $AllowUnavailable -and $failed.Count -gt 0) { exit 1 }
exit 0
