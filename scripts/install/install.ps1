<#
.SYNOPSIS
  Installs the latest Turno on Windows.

.DESCRIPTION
  Run it with one line, in PowerShell:

    irm https://github.com/turnoagents/releases/releases/latest/download/install.ps1 | iex

  What it does, in order, and nothing else:
    1. reads the latest release's `latest.json`;
    2. downloads the installer named there for this machine;
    3. checks its SHA-256 against the one in that file, and stops before running anything if they
       differ;
    4. runs the installer, which installs Turno for this user.

  Nothing is written outside this script's own temporary folder until the hash has matched. Messages
  are in Portuguese, the language the product speaks to the person installing it.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$repository = if ($env:TURNO_RELEASE_REPOSITORY) { $env:TURNO_RELEASE_REPOSITORY } else { 'turnoagents/releases' }
$latestUrl = if ($env:TURNO_LATEST_URL) { $env:TURNO_LATEST_URL } else { "https://github.com/$repository/releases/latest/download/latest.json" }

function Say([string]$text) { Write-Host $text }
function Fail([string]$text) { Write-Host ''; Write-Host $text -ForegroundColor Red; throw $text }

# The architecture Windows reports. The release publishes x86_64 installers, which is every Windows
# build of the beta; an ARM machine would need its own build and is told so rather than given a file
# that will not run.
$arch = $env:PROCESSOR_ARCHITECTURE
if ($arch -match 'ARM') {
  Fail 'Esta versão não tem instalador para Windows em ARM. Abra a página de download para ver as opções.'
}
$platform = 'windows-x86_64'

Say 'Baixando a última versão do Turno…'

$work = Join-Path ([System.IO.Path]::GetTempPath()) ("turno-install-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work -Force | Out-Null

try {
  $feedPath = Join-Path $work 'latest.json'
  try {
    Invoke-WebRequest -Uri $latestUrl -OutFile $feedPath -UseBasicParsing -TimeoutSec 120
  } catch {
    Fail "Não consegui ler a lista de versões em $latestUrl. Confira a conexão com a internet e tente de novo."
  }

  $feed = Get-Content -Raw -Path $feedPath | ConvertFrom-Json
  $entry = $feed.platforms.$platform
  if (-not $entry -or -not $entry.url) {
    Fail "A última versão não tem instalador para '$platform'. Abra a página de download para ver as opções."
  }
  if (-not $entry.sha256) {
    Fail 'A lista de versões não traz o SHA-256 do instalador, e sem ele não dá para conferir o download. Baixe pela página de download e confira o arquivo à mão.'
  }

  Say ("Versão " + $feed.version + ". Baixando o instalador…")
  $installer = Join-Path $work 'Turno-setup.exe'
  try {
    Invoke-WebRequest -Uri $entry.url -OutFile $installer -UseBasicParsing -TimeoutSec 1800
  } catch {
    Fail "Não consegui baixar o instalador de $($entry.url). Confira a conexão e tente de novo."
  }

  $got = (Get-FileHash -Algorithm SHA256 -Path $installer).Hash.ToLower()
  $want = "$($entry.sha256)".ToLower()
  if ($got -ne $want) {
    Fail ("O instalador baixado não é o que a versão publica (SHA-256 diferente). Nada foi instalado.`n" +
          "  esperado: $want`n  recebido: $got`n" +
          'Tente de novo; se repetir, avise a equipe do Turno antes de abrir qualquer coisa.')
  }
  Say 'O instalador confere com a versão publicada.'

  # The installer came from the internet, so Windows marks it. Removing the mark here is the same
  # thing "Desbloquear" does in the file's properties, and it is what lets the install run without
  # the SmartScreen page in the middle.
  Unblock-File -Path $installer -ErrorAction SilentlyContinue

  Say 'Instalando…'
  $process = Start-Process -FilePath $installer -ArgumentList '/S' -PassThru -Wait
  if ($process.ExitCode -ne 0) {
    Fail ("O instalador terminou com o código $($process.ExitCode). Nada foi publicado; abra o Turno pelo Menu Iniciar e, se ele não abrir, avise a equipe.")
  }
  Say 'Pronto. Abra o Turno pelo Menu Iniciar.'
  Say 'Se o Windows mostrar "O Windows protegeu o computador", escolha "Mais informações" e depois "Executar assim mesmo".'
} finally {
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
