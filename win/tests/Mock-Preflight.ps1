#Requires -Version 7.0
<#
  Mocks for win/preflight.ps1 when it runs on a non-Windows host.

  Dot-source this file, then dot-source preflight.ps1 with -Json -AllowUnavailable.
  Every cmdlet and program preflight touches is replaced by a function whose answers
  come from $env:PREFLIGHT_SCENARIO and a few optional overrides:

    WSL_MISSING=1        wsl.exe not found on PATH
    WSL_KERNEL=<string>  uname -r inside the distro (default: microsoft-standard)
    WSL_STATUS_EXIT=<n>  exit code of `wsl --status`
    REPO_MISSING=1       ~/OpenBot has no package.json
    DOTENV=<status:mode> e.g. "missing", "nokey:600", "openai:644"
    VIRT=0               Win32_Processor.VirtualizationFirmwareEnabled = $false
    BUILD=<n>            Windows build number (default 22631)
    ADMIN=1              process is Administrator (features readable)
    FEATURE=Disabled     state of Microsoft-Windows-Subsystem-Linux
    PODMAN=running|stopped|absent
    DOCKER_WSL=missing|ok|permission|daemon
    TOOL_MISSING=bun,hermes   comma separated tools absent inside WSL
    M5C_MISSING=1        ~/.openbot/m5c/bin/status is absent
    M5C_MODE=755         mode of the M5C directories
    CREDS=600|missing    mode of .credentials.json
    LOGGED_IN=0          m5c status --json does not say loggedIn:true
    PORT_HELD=3001       a host port is taken
#>

$scenario = @{
    WSL_MISSING  = $env:WSL_MISSING -eq '1'
    WSL_KERNEL   = if ($env:WSL_KERNEL) { $env:WSL_KERNEL } else { '5.15.153.1-microsoft-standard-WSL2' }
    WSL_STATUS   = if ($env:WSL_STATUS_EXIT) { [int]$env:WSL_STATUS_EXIT } else { 0 }
    REPO_MISSING = $env:REPO_MISSING -eq '1'
    DOTENV       = if ($env:DOTENV) { $env:DOTENV } else { 'openai:600' }
    VIRT         = $env:VIRT -ne '0'
    BUILD        = if ($env:BUILD) { [int]$env:BUILD } else { 22631 }
    ADMIN        = $env:ADMIN -eq '1'
    FEATURE      = if ($env:FEATURE) { $env:FEATURE } else { 'Enabled' }
    PODMAN       = if ($env:PODMAN) { $env:PODMAN } else { 'running' }
    DOCKER_WSL   = if ($env:DOCKER_WSL) { $env:DOCKER_WSL } else { 'ok' }
    TOOL_MISSING = if ($env:TOOL_MISSING) { $env:TOOL_MISSING -split ',' } else { @() }
    M5C_MISSING  = $env:M5C_MISSING -eq '1'
    M5C_MODE     = if ($env:M5C_MODE) { $env:M5C_MODE } else { '700' }
    CREDS        = if ($env:CREDS) { $env:CREDS } else { '600' }
    LOGGED_IN    = $env:LOGGED_IN -ne '0'
    PORT_HELD    = if ($env:PORT_HELD) { [int]$env:PORT_HELD } else { 0 }
}

$env:OS = 'Windows_NT'
$env:PROCESSOR_ARCHITECTURE = if ($env:MOCK_ARCH) { $env:MOCK_ARCH } else { 'AMD64' }

# Registry probes are mocked on non-Windows; other paths still use the real provider.
function global:Test-Path {
    [CmdletBinding()]
    param([Parameter(Position=0)][string]$Path, [Parameter(ValueFromRemainingArguments=$true)]$Rest)
    if ($Path -like '*Component Based Servicing*') { return $env:PENDING_REBOOT -in @('1', 'cbs') }
    if ($Path -like '*WindowsUpdate*') { return $env:PENDING_REBOOT -in @('1', 'update') }
    if ($Path -like 'HKLM:*') { return $false }
    return Microsoft.PowerShell.Management\Test-Path -Path $Path
}
function global:Get-ItemProperty {
    [CmdletBinding()]
    param([Parameter(Position=0)][string]$Path, [Parameter(ValueFromRemainingArguments=$true)]$Rest)
    if ($Path -like 'HKLM:*') { return [pscustomobject]@{ PendingFileRenameOperations = $(if ($env:PENDING_REBOOT -eq 'rename') { @('old', 'new') } else { $null }) } }
    return Microsoft.PowerShell.Management\Get-ItemProperty -Path $Path
}

function global:Get-CimInstance {
    [CmdletBinding()]
    param([Parameter(Position = 0)][string]$ClassName, [Parameter(ValueFromRemainingArguments = $true)]$Rest)
    switch -Wildcard ($ClassName) {
        'Win32_OperatingSystem' { return [pscustomobject]@{ BuildNumber = "$($scenario.BUILD)" } }
        'Win32_Processor' {
            return [pscustomobject]@{
                Name                        = 'MOCK CPU'
                VirtualizationFirmwareEnabled = $scenario.VIRT
            }
        }
        default { return $null }
    }
}

function global:Get-WindowsOptionalFeature {
    [CmdletBinding()]
    param([Parameter(Position = 0)][string]$FeatureName, [Parameter(ValueFromRemainingArguments = $true)]$Rest)
    return [pscustomobject]@{ FeatureName = $FeatureName; State = $scenario.FEATURE }
}

function global:Get-Command {
    [CmdletBinding()]
    param([Parameter(Position = 0)][string]$Name, [Parameter(ValueFromRemainingArguments = $true)]$Rest)
    switch ($Name) {
        'wsl.exe' {
            if ($scenario.WSL_MISSING) { return $null }
            return [pscustomobject]@{ Name = 'wsl.exe'; Source = 'C:\Windows\System32\wsl.exe' }
        }
        'podman.exe' {
            if ($scenario.PODMAN -eq 'absent') { return $null }
            return [pscustomobject]@{ Name = 'podman.exe'; Source = 'C:\Program Files\RedHat\Podman\podman.exe' }
        }
        'docker.exe' {
            if ($scenario.PODMAN -ne 'absent') { return $null }
            return [pscustomobject]@{ Name = 'docker.exe'; Source = 'C:\Program Files\Docker\docker.exe' }
        }
        default { return $null }
    }
}

function global:Get-NetTCPConnection {
    [CmdletBinding()]
    param([Parameter(ValueFromRemainingArguments = $true)]$Rest)
    $port = 0
    for ($i = 0; $i -lt $args.Count; $i++) { }
    # LocalPort arrives through the RemainingArguments binder.
    $flat = (@($Rest) | ForEach-Object { "$_" }) -join ' '
    if ($scenario.PORT_HELD -gt 0 -and $flat -match "$($scenario.PORT_HELD)") {
        return [pscustomobject]@{ LocalPort = $scenario.PORT_HELD; OwningProcess = 4242; State = 'Listen' }
    }
    throw "No MSFT_NetTCPConnection objects found with property 'LocalPort' equal to '$flat'."
}

function global:Get-Process {
    [CmdletBinding()]
    param([Parameter(ValueFromRemainingArguments = $true)]$Rest)
    return [pscustomobject]@{ Id = 4242; ProcessName = 'mock-stack' }
}

# [Security.Principal.WindowsIdentity] throws on macOS; preflight catches it and
# treats that as "not administrator", so ADMIN=1 needs the type replaced.
if ($scenario.ADMIN) {
    Add-Type -TypeDefinition @'
namespace MockWindowsPrincipal {
    public class Identity {
        public string Name { get { return "MOCK\\tester"; } }
    }
    public class Principal {
        public Principal(object identity) { }
        public bool IsInRole(int role) { return true; }
    }
}
'@ -ErrorAction SilentlyContinue
    function global:Test-IsAdmin { return $true }
}

function global:podman.exe {
    [CmdletBinding()]
    param([Parameter(ValueFromRemainingArguments = $true)]$Rest)
    $global:LASTEXITCODE = 0
    if ($scenario.PODMAN -eq 'running') {
        return '[{"Name":"podman-machine-default","Running":true}]'
    }
    return '[{"Name":"podman-machine-default","Running":false}]'
}

function global:docker.exe {
    [CmdletBinding()]
    param([Parameter(ValueFromRemainingArguments = $true)]$Rest)
    $global:LASTEXITCODE = 0
    if ($scenario.PODMAN -eq 'absent' -and $env:DOCKER_DESKTOP_STOPPED -ne '1') { return '29.9.3' }
    $global:LASTEXITCODE = 1
    return 'Cannot connect to the Docker daemon.'
}

function global:wsl.exe {
    [CmdletBinding()]
    param([Parameter(ValueFromRemainingArguments = $true)]$Rest)
    $global:LASTEXITCODE = 0
    $flat = (@($Rest) | ForEach-Object { "$_" }) -join ' '

    if ($flat -match '^--status') {
        $global:LASTEXITCODE = $scenario.WSL_STATUS
        if ($scenario.WSL_STATUS -ne 0) { return 'wsl: the service is not running' }
        return "Default Distribution: Ubuntu`nDefault Version: 2"
    }
    if ($flat -match '--list') { return "  NAME      STATE           VERSION`n* Ubuntu    Running         2" }

    # Every remaining call is `-d <distro> -- bash -lc <script>`; answer by the
    # script text, in the same order preflight asks.
    switch -Wildcard ($flat) {
        '*WSL_DISTRO_NAME:*' { return 'Ubuntu' }
        '*uname -r*' {
            if ($scenario.WSL_KERNEL -eq '') { $global:LASTEXITCODE = 1; return '' }
            return $scenario.WSL_KERNEL
        }
        '*docker info*' {
            switch ($scenario.DOCKER_WSL) {
                'ok' { return 'ok' }
                'permission' { return 'permission' }
                'daemon' { return 'daemon' }
                default { return 'missing' }
            }
        }
        '*ss -ltn*' { return '' }
        '*command -v *' {
            foreach ($tool in @('bun', 'claude', 'hermes')) {
                if ($flat -match "command -v $tool") {
                    if ($scenario.TOOL_MISSING -contains $tool) { return 'no' }
                    return 'yes'
                }
            }
            return 'no'
        }
        '*package.json*' {
            if ($scenario.REPO_MISSING) { return 'no' }
            return 'yes'
        }
        '*.env*' { return $scenario.DOTENV }
        '*for p in "$HOME/.openbot/m5c"*' {
            $lines = foreach ($p in @('m5c', 'm5c/claude-code-home', 'm5c/bin', 'm5c/bin/login', 'm5c/bin/status', 'm5c/bin/claude')) {
                "$($scenario.M5C_MODE) `$HOME/.openbot/$p"
            }
            return ($lines -join "`n")
        }
        '*m5c/bin/status*' {
            if ($scenario.M5C_MISSING) { return 'no' }
            if ($flat -match 'status --json') {
                if ($scenario.LOGGED_IN) { return '{"loggedIn":true,"account":"mock@example.invalid"}' }
                return '{"loggedIn":false}'
            }
            return 'yes'
        }
        '*.credentials.json*' { return $scenario.CREDS }
        '*claude-code-auth*' { return '700' }
        default { return '' }
    }
}
