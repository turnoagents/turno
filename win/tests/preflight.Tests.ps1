#Requires -Version 7.0
<#
  Pester 6 tests for win/preflight.ps1 using Mock-Preflight.ps1.

  preflight.ps1 ends with `exit`, so each case runs in its own pwsh child process;
  the JSON it prints before exiting is what the tests assert on. The real file is
  never modified.

  Run:
    pwsh -NoProfile -Command "Invoke-Pester -Path <this file> -Output Detailed"
#>
BeforeAll {
    $script:here = $PSScriptRoot
    $script:mockPath = Join-Path $here 'Mock-Preflight.ps1'
    $script:preflightPath = (Resolve-Path (Join-Path $here '../preflight.ps1')).Path
    if (-not (Test-Path $script:preflightPath)) {
        throw "preflight.ps1 not found at $script:preflightPath"
    }

    function Invoke-PreflightCase {
        param(
            [hashtable]$Environment = @{},
            [switch]$Strict
        )
        $lines = foreach ($key in $Environment.Keys) {
            "`$env:$key = '$($Environment[$key])'"
        }
        $allow = if ($Strict) { '' } else { ' -AllowUnavailable' }
        # `exit` inside a script called with & sets $LASTEXITCODE without ending
        # the host, so the exit code is printed as a marker and read back here.
        $body = @(
            ($lines -join "`n")
            ". '$script:mockPath'"
            "`$out = & '$script:preflightPath' -Json -Distro Ubuntu$allow"
            "`$out | ForEach-Object { `"`$_`" }"
            "`"__PREFLIGHT_EXIT__=`$LASTEXITCODE`""
        ) -join "`n"

        $file = Join-Path ([System.IO.Path]::GetTempPath()) ("preflight-case-{0}.ps1" -f [guid]::NewGuid())
        Set-Content -Path $file -Value $body -Encoding utf8
        try {
            $raw = & pwsh -NoProfile -File $file 2>&1
        } finally {
            Remove-Item $file -ErrorAction SilentlyContinue
        }
        $text = ($raw | ForEach-Object { "$_" }) -join "`n"
        $exit = $null
        if ($text -match '__PREFLIGHT_EXIT__=(\d+)') {
            $exit = [int]$Matches[1]
            $text = $text -replace '\s*__PREFLIGHT_EXIT__=\d+\s*$', ''
        }
        $parsed = $null
        $jsonStart = $text.IndexOf('{')
        if ($jsonStart -ge 0) {
            try { $parsed = $text.Substring($jsonStart) | ConvertFrom-Json } catch { $parsed = $null }
        }
        [pscustomobject]@{ ExitCode = $exit; Json = $parsed; Raw = $text }
    }

    function Get-Check {
        param($Result, [string]$Name)
        return $Result.Json.checks | Where-Object { $_.name -eq $Name }
    }
}

Describe 'preflight.ps1 com mocks' {

    Context 'WSL ausente' {
        BeforeAll {
            $script:r = Invoke-PreflightCase -Environment @{ WSL_MISSING = '1' }
        }

        It 'reports WSL as a failure and says how to install it' {
            $check = Get-Check $script:r 'WSL'
            $check.status | Should -Be 'fail'
            $check.detail | Should -Match 'wsl --install'
        }

        It 'exits 1 in strict mode because a check failed' {
            $strict = Invoke-PreflightCase -Environment @{ WSL_MISSING = '1' } -Strict
            $strict.ExitCode | Should -Be 1
        }
    }

    Context 'WSL1' {
        BeforeAll {
            $script:r = Invoke-PreflightCase -Environment @{ WSL_KERNEL = '4.4.0-19041-Microsoft' }
        }

        It 'fails the WSL version check' {
            $check = Get-Check $script:r 'WSL version'
            $check.status | Should -Be 'fail'
            $check.detail | Should -Match 'wsl --set-version'
        }

        It 'still enters the distro' {
            (Get-Check $script:r 'WSL distro Ubuntu').status | Should -Be 'ok'
        }
    }

    Context 'virtualizacao desligada no firmware' {
        BeforeAll {
            $script:r = Invoke-PreflightCase -Environment @{ VIRT = '0' }
        }

        It 'fails the firmware virtualisation check' {
            $check = Get-Check $script:r 'Firmware virtualisation'
            $check.status | Should -Be 'fail'
            $check.detail | Should -Match 'VT-x'
        }

        It 'marks the run as not ok' {
            $script:r.Json.ok | Should -BeFalse
            $script:r.Json.failures | Should -BeGreaterThan 0
        }
    }

    Context 'caminho feliz' {
        BeforeAll {
            $script:r = Invoke-PreflightCase -Environment @{
                VIRT = '1'; DOCKER_WSL = 'ok'; PODMAN = 'running'; CREDS = '600'
            }
        }

        It 'has no failures and ok=true' {
            $script:r.Json.failures | Should -Be 0
            $script:r.Json.ok | Should -BeTrue
        }

        It 'passes every Windows-side check' {
            $expectOk = 'Windows host', 'Windows build', 'CPU architecture',
                        'Firmware virtualisation', 'WSL service', 'WSL distro Ubuntu', 'WSL version'
            foreach ($name in $expectOk) {
                (Get-Check $script:r $name).status | Should -Be 'ok'
            }
        }

        It 'passes the WSL toolchain, docker and M5c checks' {
            $expectOk = 'WSL tool: bun', 'WSL tool: claude', 'WSL tool: hermes',
                        'Docker inside WSL', 'Turno checkout in WSL', 'Model key (.env)',
                        'M5c home', 'CLAUDE_CONFIG_DIR mode', 'Claude credentials file', 'Claude login'
            foreach ($name in $expectOk) {
                (Get-Check $script:r $name).status | Should -Be 'ok'
            }
        }

        It 'exits 0 in strict mode' {
            $strict = Invoke-PreflightCase -Environment @{ VIRT = '1' } -Strict
            $strict.ExitCode | Should -Be 0
        }
    }

    Context 'reinicio pendente' {
        It 'fails when Windows has a pending reboot' {
            foreach ($source in @('cbs', 'update', 'rename')) {
                $r = Invoke-PreflightCase -Environment @{ PENDING_REBOOT = $source }
                $check = Get-Check $r 'Windows restart pending'
                $check | Should -Not -BeNullOrEmpty
                $check.status | Should -Be 'fail'
            }
        }
    }

    Context 'sem Docker dentro do WSL' {
        It 'tells the user to run bootstrap-wsl.sh' {
            $r = Invoke-PreflightCase -Environment @{ DOCKER_WSL = 'missing' }
            $check = Get-Check $r 'Docker inside WSL'
            $check.status | Should -Be 'fail'
            $check.detail | Should -Match 'bootstrap-wsl.sh'
        }
    }

    Context 'docker instalado sem permissao' {
        It 'tells the user to reopen Ubuntu' {
            $r = Invoke-PreflightCase -Environment @{ DOCKER_WSL = 'permission' }
            $check = Get-Check $r 'Docker inside WSL'
            $check.status | Should -Be 'fail'
            $check.detail | Should -Match 'reopen'
        }
    }

    Context 'chave de modelo ausente' {
        It 'fails when .env has no key' {
            $r = Invoke-PreflightCase -Environment @{ DOTENV = 'nokey:600' }
            $check = Get-Check $r 'Model key (.env)'
            $check.status | Should -Be 'fail'
            $check.detail | Should -Match 'step 7'
        }

        It 'fails when .env is not 0600' {
            $r = Invoke-PreflightCase -Environment @{ DOTENV = 'openai:644' }
            $check = Get-Check $r 'Model key (.env)'
            $check.status | Should -Be 'fail'
            $check.detail | Should -Match 'chmod 600'
        }

        It 'warns, not fails, when .env does not exist yet' {
            $r = Invoke-PreflightCase -Environment @{ DOTENV = 'missing' }
            (Get-Check $r 'Model key (.env)').status | Should -Be 'warn'
        }
    }

    Context 'login do Claude pendente' {
        It 'warns instead of failing' {
            $r = Invoke-PreflightCase -Environment @{ CREDS = 'missing'; LOGGED_IN = '0' }
            (Get-Check $r 'Claude credentials file').status | Should -Be 'warn'
            (Get-Check $r 'Claude login').status | Should -Be 'warn'
        }
    }

    Context 'porta ocupada' {
        It 'warns with the holding PID' {
            $r = Invoke-PreflightCase -Environment @{ PORT_HELD = '3001' }
            $check = Get-Check $r 'Port 3001'
            $check.status | Should -Be 'warn'
            $check.detail | Should -Match '4242'
        }
    }

    Context 'CPU ARM64' {
        It 'warns that WSL2 is not available in an ARM VM' {
            $r = Invoke-PreflightCase -Environment @{ MOCK_ARCH = 'ARM64' }
            $check = Get-Check $r 'CPU architecture'
            $check.status | Should -Be 'warn'
            $check.detail | Should -Match 'ARM64'
        }
    }
}
