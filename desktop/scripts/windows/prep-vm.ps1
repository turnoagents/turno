# Prep da VM Windows para a bateria. Roda como SYSTEM pelo `az vm run-command`; o que precisa da
# sessão da `turnotest` é disparado por `NaSessao` (schtasks /IT). Não usa RDP.
#
# Modos (em $env:PREP_MODE): prepare | install | login | battery | cleanup | collect
$ErrorActionPreference = 'Continue'
$Root = 'C:\turno-build'
$Tools = Join-Path $Root 'tools'
$Logs = Join-Path $Root 'logs'
$Shots = Join-Path $Root 'shots'
New-Item -ItemType Directory -Force -Path $Tools, $Logs, $Shots | Out-Null
$Log = Join-Path $Logs ('prep-' + $env:PREP_MODE + '.txt')

function Say([string]$m) {
  $line = (Get-Date).ToUniversalTime().ToString('HH:mm:ss') + ' ' + $m
  Add-Content -Path $Log -Value $line
  Write-Output $line
}

function PsLit([string]$value) { "'" + ($value -replace "'", "''") + "'" }

function Get-ImdsToken {
  $r = Invoke-WebRequest -Uri 'http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https://storage.azure.com/' -Headers @{ Metadata = 'true' } -UseBasicParsing
  ($r.Content | ConvertFrom-Json).access_token
}

function Get-Blob([string]$url, [string]$dest) {
  $token = Get-ImdsToken
  Invoke-WebRequest -Uri $url -Headers @{ Authorization = "Bearer $token"; 'x-ms-version' = '2020-04-08' } -OutFile $dest -UseBasicParsing
  Say ("baixado $url -> $dest (" + (Get-Item $dest).Length + " bytes)")
}

function Put-Blob([string]$file, [string]$url) {
  $token = Get-ImdsToken
  $bytes = [IO.File]::ReadAllBytes($file)
  $req = [System.Net.HttpWebRequest]::Create($url)
  $req.Method = 'PUT'
  $req.Headers.Add('Authorization', 'Bearer ' + $token)
  $req.Headers.Add('x-ms-version', '2020-04-08')
  $req.Headers.Add('x-ms-blob-type', 'BlockBlob')
  $req.ContentType = 'application/octet-stream'
  $req.ContentLength = $bytes.Length
  $s = $req.GetRequestStream(); $s.Write($bytes, 0, $bytes.Length); $s.Close()
  $resp = $req.GetResponse(); $resp.Close()
  Say ("subido $url (" + $bytes.Length + " bytes)")
}

function Ensure-Support {
  $base = $env:PREP_BLOB_BASE.TrimEnd('/')
  foreach ($name in @('sessao.ps1', 'captura.ps1', 'login-edge.cjs')) {
    $dest = Join-Path $Tools $name
    if (-not (Test-Path $dest)) { Get-Blob "$base/support/$name" $dest }
  }
  . (Join-Path $Tools 'sessao.ps1')
}

function Ensure-Ws {
  $mod = Join-Path $Tools 'cdp\node_modules\ws'
  if (Test-Path $mod) { return }
  New-Item -ItemType Directory -Force -Path (Join-Path $Tools 'cdp') | Out-Null
  Push-Location (Join-Path $Tools 'cdp')
  & cmd.exe /c '"C:\tools\node\npm.cmd" install ws --no-audit --no-fund 2>&1' | Out-Null
  Pop-Location
  if (-not (Test-Path $mod)) { throw 'ws não instalou' }
}

function Mode-Prepare {
  Say '=== prepare'
  $user = 'turnotest'
  $chars = (48..57) + (65..90) + (97..122)
  $pw = -join (1..24 | ForEach-Object { [char]($chars | Get-Random) })
  & net.exe user $user $pw | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "net user falhou: $LASTEXITCODE" }
  New-Item -ItemType Directory -Force -Path (Join-Path $Root 'pwtest') | Out-Null
  Set-Content -Path (Join-Path $Root 'pwtest\turnotest.txt') -Value $pw -Encoding UTF8
  $k = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  Set-ItemProperty -Path $k -Name AutoAdminLogon -Value '1'
  Set-ItemProperty -Path $k -Name DefaultUserName -Value $user
  Set-ItemProperty -Path $k -Name DefaultDomainName -Value $env:COMPUTERNAME
  Set-ItemProperty -Path $k -Name DefaultPassword -Value $pw
  New-ItemProperty -Path $k -Name AutoLogonCount -Value 1 -PropertyType DWord -Force | Out-Null

  $sid = (New-Object System.Security.Principal.NTAccount($user)).Translate([System.Security.Principal.SecurityIdentifier]).Value
  $pol = "Registry::HKEY_USERS\$sid\Software\Policies\Microsoft\Edge"
  New-Item -Path $pol -Force | Out-Null
  Set-ItemProperty -Path $pol -Name RemoteDebuggingAllowed -Value 1 -Type DWord
  $edge = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
  ) | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $edge) { throw 'Edge não encontrado' }
  $profile = "C:\Users\$user\AppData\Local\TurnoRetesteEdge"
  $cmd = '"' + $edge + '" --remote-debugging-port=9222 --user-data-dir="' + $profile + '" --no-first-run --no-default-browser-check "%1"'
  $classes = "Registry::HKEY_USERS\$sid\Software\Classes"
  foreach ($prog in @('MSEdgeHTM', 'http', 'https')) {
    New-Item -Path "$classes\$prog\shell\open\command" -Force | Out-Null
    Set-ItemProperty -Path "$classes\$prog\shell\open\command" -Name '(Default)' -Value $cmd
  }
  Say 'autologon e Edge/CDP armados; reiniciando'
  & shutdown.exe /r /t 5 /f | Out-Null
}

function Mode-Install {
  Say '=== install'
  Ensure-Support
  . (Join-Path $Tools 'sessao.ps1')
  $url = $env:PREP_INSTALLER_URL
  if (-not $url) { throw 'PREP_INSTALLER_URL vazio' }
  $setup = Join-Path $Root 'out\Turno-setup.exe'
  New-Item -ItemType Directory -Force -Path (Split-Path $setup) | Out-Null
  Get-Blob $url $setup
  $sha = (Get-FileHash $setup -Algorithm SHA256).Hash.ToLower()
  Say "setup sha256=$sha bytes=$((Get-Item $setup).Length)"
  $prep = @"
`$ErrorActionPreference='Continue'
`$log='C:\turno-build\logs\install-app.txt'
function Say([string]`$m){ Add-Content `$log `$m; Write-Output `$m }
Get-Process Turno,msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 3
`$p=Start-Process -FilePath '$setup' -ArgumentList '/S' -Wait -PassThru
Say ('installer rc=' + `$p.ExitCode)
`$app=Join-Path `$env:LOCALAPPDATA 'Turno\Turno.exe'
Say ('app=' + (Test-Path `$app) + ' version=' + (Get-Item `$app).VersionInfo.FileVersion)
`$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9223'
`$env:TURNO_RELEASE_SOURCE=$(PsLit $env:PREP_RELEASE_SOURCE)
Start-Process -FilePath `$app | Out-Null
Start-Sleep -Seconds 12
Say ('TELA: ' + (TelaTexto))
"@
  $tmp = Join-Path $Tools 'install-app.ps1'
  Set-Content -Path $tmp -Value $prep -Encoding UTF8
  $r = NaSessao -Nome 'installapp' -Base $Root -Linhas @("& '$tmp'") -EsperaSegundos 240
  Say ('sessao rc=' + $r.rc)
  $app = Join-Path 'C:\Users\turnotest\AppData\Local' 'Turno\Turno.exe'
  if (-not (Test-Path $app)) { throw 'o app não ficou instalado' }
  $version = (Get-Item $app).VersionInfo.FileVersion
  Say "versão instalada=$version esperada=$($env:PREP_VERSION)"
  if ($env:PREP_VERSION -and $version -ne $env:PREP_VERSION) { throw "versão diferente: $version != $($env:PREP_VERSION)" }
}

function Mode-Login {
  Say '=== login'
  Ensure-Support
  . (Join-Path $Tools 'sessao.ps1')
  Ensure-Ws
  $prep = @"
`$ErrorActionPreference='Continue'
`$log='C:\turno-build\logs\login-app.txt'
. 'C:\turno-build\tools\captura.ps1'
function Say([string]`$m){ Add-Content `$log `$m; Write-Output `$m }
`$conta=Get-ChildItem 'C:\Users\turnotest\AppData' -Recurse -Filter account.json -ErrorAction SilentlyContinue | Select-Object -First 1
if(`$conta){ Say ('account ja existe: ' + `$conta.FullName); exit 0 }
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2
`$p=Get-Process Turno | Where-Object {`$_.MainWindowHandle -ne 0} | Select-Object -First 1
`$null=TelaTexto
`$w=[System.Windows.Automation.AutomationElement]::FromHandle(`$p.MainWindowHandle)
`$all=`$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
`$entrar=`$null; foreach(`$e in `$all){ if(`$e.Current.Name -eq 'Entrar'){ `$entrar=`$e } }
Say ('entrar=' + (`$null -ne `$entrar))
if(`$entrar){ `$entrar.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
Start-Sleep -Seconds 10
`$env:RETESTE_CONTA_EMAIL=$(PsLit $env:PREP_EMAIL)
`$env:RETESTE_CONTA_SENHA=$(PsLit $env:PREP_PASSWORD)
`$env:CDP_PORT='9222'
`$env:LOG_CDP='C:\turno-build\logs\login-edge.log'
`$env:NODE_PATH='C:\turno-build\tools\cdp\node_modules'
`$o=& 'C:\tools\node\node.exe' 'C:\turno-build\tools\login-edge.cjs' 2>&1 | Out-String
Say ('node: ' + `$o.Trim())
`$conta=Get-ChildItem 'C:\Users\turnotest\AppData' -Recurse -Filter account.json -ErrorAction SilentlyContinue | Select-Object -First 1
Say ('account=' + (`$(if(`$conta){`$conta.FullName}else{'NAO'})))
"@
  $tmp = Join-Path $Tools 'login-app.ps1'
  Set-Content -Path $tmp -Value $prep -Encoding UTF8
  $r = NaSessao -Nome 'loginapp' -Base $Root -Linhas @("& '$tmp'") -EsperaSegundos 240
  Say ('sessao rc=' + $r.rc)
  $conta = Get-ChildItem 'C:\Users\turnotest\AppData' -Recurse -Filter account.json -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $conta) { throw 'login não criou account.json' }
}

function Mode-Battery {
  Say '=== battery'
  Ensure-Support
  . (Join-Path $Tools 'sessao.ps1')
  Ensure-Ws
  $base = $env:PREP_BLOB_BASE.TrimEnd('/')
  $script = Join-Path $Tools 'bateria.mjs'
  Get-Blob "$base/bateria.mjs" $script
  $out = Join-Path $Root 'bateria'
  New-Item -ItemType Directory -Force -Path $out | Out-Null
  $prep = @"
`$ErrorActionPreference='Continue'
`$env:NODE_PATH='C:\turno-build\tools\cdp\node_modules'
`$o = & 'C:\tools\node\node.exe' 'C:\turno-build\tools\bateria.mjs' --version '$($env:PREP_VERSION)' --out 'C:\turno-build\bateria' 2>&1 | Out-String
Set-Content -Path 'C:\turno-build\logs\bateria-node.txt' -Value `$o -Encoding UTF8
"@
  $tmp = Join-Path $Tools 'run-bateria.ps1'
  Set-Content -Path $tmp -Value $prep -Encoding UTF8
  $r = NaSessao -Nome 'bateria' -Base $Root -Linhas @("& '$tmp'") -EsperaSegundos 900
  Say ('bateria rc=' + $r.rc)
  $o = Get-Content (Join-Path $Logs 'bateria-node.txt') -Raw -ErrorAction SilentlyContinue
  Say ($o.Trim())
  $zip = Join-Path $Root ('out\bateria-' + $env:PREP_VERSION + '.zip')
  $items = @($out)
  $applog = 'C:\Users\turnotest\AppData\Local\app.turno.desktop\logs\openbot-desktop.log'
  if (Test-Path $applog) { Copy-Item $applog (Join-Path $out 'openbot-desktop.log') -Force -ErrorAction SilentlyContinue }
  if (Test-Path $zip) { Remove-Item $zip -Force }
  Compress-Archive -Path (Join-Path $out '*') -DestinationPath $zip -Force
  Put-Blob $zip "$base/bateria-$($env:PREP_VERSION).zip"
}

function Mode-Collect {
  Say '=== collect'
  $base = $env:PREP_BLOB_BASE.TrimEnd('/')
  $zip = Join-Path $Root ('out\coleta-' + $env:PREP_VERSION + '.zip')
  $items = @()
  foreach ($p in @((Join-Path $Root 'logs'), (Join-Path $Root 'shots'), (Join-Path $Root 'bateria'))) {
    if (Test-Path $p) { $items += $p }
  }
  if ($items.Count -eq 0) { throw 'nada para coletar' }
  if (Test-Path $zip) { Remove-Item $zip -Force }
  Compress-Archive -Path $items -DestinationPath $zip -Force
  Put-Blob $zip "$base/coleta-$($env:PREP_VERSION).zip"
}

function Mode-Cleanup {
  Say '=== cleanup'
  Get-Process Turno, msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  $cfg = 'C:\Users\turnotest\AppData\Roaming\app.turno.desktop'
  Remove-Item (Join-Path $cfg 'account.json') -Force -ErrorAction SilentlyContinue
  $k = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  Set-ItemProperty -Path $k -Name AutoAdminLogon -Value '0'
  New-ItemProperty -Path $k -Name AutoLogonCount -Value 0 -PropertyType DWord -Force | Out-Null
  Remove-ItemProperty -Path $k -Name DefaultPassword -ErrorAction SilentlyContinue
  $sid = (New-Object System.Security.Principal.NTAccount('turnotest')).Translate([System.Security.Principal.SecurityIdentifier]).Value
  foreach ($prog in @('MSEdgeHTM', 'http', 'https')) {
    Remove-Item "Registry::HKEY_USERS\$sid\Software\Classes\$prog\shell\open\command" -Force -ErrorAction SilentlyContinue
  }
  Remove-Item 'C:\Users\turnotest\AppData\Local\TurnoRetesteEdge' -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item (Join-Path $Root 'reteste') -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item (Join-Path $Root 'pwtest') -Recurse -Force -ErrorAction SilentlyContinue
  & cmd.exe /c 'schtasks /Delete /TN RETESTE-SESS /F >nul 2>&1' | Out-Null
  Say 'autologon desligado, conta local e perfil do Edge apagados'
}

switch ($env:PREP_MODE) {
  'prepare' { Mode-Prepare }
  'install' { Mode-Install }
  'login' { Mode-Login }
  'battery' { Mode-Battery }
  'collect' { Mode-Collect }
  'cleanup' { Mode-Cleanup }
  default { throw "PREP_MODE inválido: '$($env:PREP_MODE)'" }
}
