# Rodar um bloco de PowerShell NA SESSÃO do turnotest, e ler o resultado.
#
# POR QUE EXISTE: o Run Command roda como SYSTEM, e SYSTEM não vê a máquina Podman do usuário, nem a
# área de trabalho dele, nem as janelas. Todo teste que precisa dessas coisas escreve um script e o
# dispara como tarefa com token interativo do turnotest, gravando o resultado num JSON que este lado
# lê. Era o mesmo bloco copiado em vários passos (e faltando em um deles, que é como o 06 chamou
# `NaSessao` sem existir).
#
# Uso:
#   . (Join-Path $root 'reteste\sessao.ps1')
#   $r = NaSessao -Nome 'estado' -Base $root -Linhas @('...', '...')
#   $r.rc      código de saída do bloco (0 quando nada setou $rc)
#   $r.saida   tudo o que o bloco escreveu em $saida
#
# O bloco recebe `$saida` já iniciado e `$rc = 0`; quem quer falhar, faz `$rc = N`.

function NaSessao {
  param(
    [Parameter(Mandatory = $true)][string]$Nome,
    [Parameter(Mandatory = $true)][string]$Base,
    [Parameter(Mandatory = $true)][string[]]$Linhas,
    [string]$Usuario = 'turnotest',
    [int]$EsperaSegundos = 180
  )
  $rt = Join-Path $Base 'reteste'
  $logs = Join-Path $Base 'logs'
  New-Item -ItemType Directory -Force -Path $rt, $logs | Out-Null

  $ps = Join-Path $rt "sess-$Nome.ps1"
  $json = Join-Path $logs "sess-$Nome.json"
  Remove-Item $json -ErrorAction SilentlyContinue

  $corpo = @('$ErrorActionPreference = ''Continue''', '$saida = @()', '$rc = 0')
  foreach ($l in $Linhas) { $corpo += $l }
  $corpo += 'ConvertTo-Json -Compress -InputObject ([pscustomobject]@{ rc = $rc; saida = ($saida -join "`n") }) | Set-Content -Path ''' + ($json -replace '\\','\\') + ''' -Encoding utf8'
  $corpo | Set-Content -Path $ps -Encoding utf8

  $cmd = Join-Path $rt "sess-$Nome.cmd"
  @"
@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$ps"
"@ | Set-Content -Path $cmd -Encoding ascii

  & cmd.exe /c 'schtasks /Delete /TN RETESTE-SESS /F >nul 2>&1'
  & cmd.exe /c "schtasks /Create /TN RETESTE-SESS /SC ONCE /ST 00:00 /RL HIGHEST /RU $Usuario /IT /TR `"$cmd`" /F" | Out-Null
  & cmd.exe /c 'schtasks /Run /TN RETESTE-SESS' | Out-Null

  $fim = (Get-Date).AddSeconds($EsperaSegundos)
  while ((Get-Date) -lt $fim -and -not (Test-Path $json)) { Start-Sleep -Seconds 3 }
  if (-not (Test-Path $json)) { return [pscustomobject]@{ rc = -1; saida = 'SEM RESPOSTA DA SESSAO' } }
  try { return (Get-Content $json -Raw | ConvertFrom-Json) }
  catch { return [pscustomobject]@{ rc = -2; saida = 'JSON ILEGIVEL' } }
}
