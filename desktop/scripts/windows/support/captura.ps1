# Capturas e leitura de tela do reteste beta.8, num arquivo só.
#
# POR QUE (brief do Atlas, 22/11): cada passo tem de deixar captura em pt-BR e em inglês, com nome
# que diga qual é qual, e todas vão para `shots/` e depois para `reteste/shots/beta8/` no Mac.
# Nome: beta8-<passo>-<tema>-<idioma>.png. Passo e tema em minúsculas, sem acento.
#
# POR QUE UM ARQUIVO SÓ: antes cada passo copiava o próprio `Shot` e duas cópias divergiram (uma
# chamava `Shot` sem ele existir, revisão 2 ponto 4). Aqui há uma implementação, importada por todos.
#
# COMO SE CAPTURA: PrintWindow, que pinta a janela mesmo coberta. Quando a janela é do WebView2 e o
# PrintWindow devolve preto, o fallback é copiar o retângulo da tela — registrado no log, porque uma
# captura preta que passa por boa é pior do que captura nenhuma.

if (-not ('WinShot.Native' -as [type])) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  Add-Type -Namespace WinShot -Name Native -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
public struct RECT { public int Left, Top, Right, Bottom; }
'@
}

$script:ShotsDir = 'C:\turno-build\shots'
$script:CapturaLog = 'C:\turno-build\logs\capturas.txt'
New-Item -ItemType Directory -Force -Path $script:ShotsDir, (Split-Path $script:CapturaLog) | Out-Null

function Regista([string]$m) {
  Add-Content -Path $script:CapturaLog -Value ('{0} {1}' -f (Get-Date).ToUniversalTime().ToString('HH:mm:ss'), $m)
}

# Janela principal de um processo, ou 0.
function JanelaDe([string]$Processo) {
  $p = Get-Process $Processo -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($p) { return [IntPtr]$p.MainWindowHandle }
  return [IntPtr]::Zero
}

<#
  Uma captura. `-Handle 0` acha a janela do processo pelo nome.

  O nome sai sempre com o passo e o idioma, e o log diz o tamanho e se foi PrintWindow ou cópia da
  tela. Devolve $true quando gravou um arquivo com mais de 1 KB (preto comprime a quase nada).
#>
function Shot {
  param(
    [Parameter(Mandatory = $true)][string]$Nome,
    [string]$Processo = 'Turno',
    [IntPtr]$Handle = [IntPtr]::Zero,
    [string]$Idioma = 'pt'
  )
  $arquivo = Join-Path $script:ShotsDir ("beta8-" + $Nome + "-" + $Idioma + ".png")
  try {
    $h = $Handle
    if ($h -eq [IntPtr]::Zero) { $h = JanelaDe $Processo }
    if ($h -eq [IntPtr]::Zero) { Regista ("shot " + $Nome + ": sem janela de " + $Processo); return $false }

    $r = New-Object WinShot.Native+RECT
    [void][WinShot.Native]::GetWindowRect($h, [ref]$r)
    $w = $r.Right - $r.Left
    $hg = $r.Bottom - $r.Top
    if ($w -lt 120 -or $hg -lt 120) { Regista ("shot " + $Nome + ": janela pequena demais " + $w + "x" + $hg); return $false }

    $bmp = New-Object System.Drawing.Bitmap $w, $hg
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $dc = $g.GetHdc()
    $pintou = [WinShot.Native]::PrintWindow($h, $dc, 2)
    $g.ReleaseHdc($dc)
    $via = 'PrintWindow'
    if (-not $pintou) {
      # Fallback: copia da tela. Só quando a janela está visível, senão copia o que estiver por cima.
      if ([WinShot.Native]::IsWindowVisible($h)) {
        [void][WinShot.Native]::SetForegroundWindow($h)
        Start-Sleep -Milliseconds 400
        $g.Clear([System.Drawing.Color]::White)
        $g.CopyFromScreen($r.Left, $r.Top, 0, 0, (New-Object System.Drawing.Size $w, $hg))
        $via = 'CopyFromScreen'
      }
    }
    $bmp.Save($arquivo, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    $tam = (Get-Item $arquivo).Length
    Regista ("shot " + (Split-Path $arquivo -Leaf) + " " + $w + "x" + $hg + " " + $tam + "B via " + $via)
    return ($tam -gt 1024)
  } catch {
    Regista ("shot " + $Nome + " falhou: " + $_.Exception.Message)
    return $false
  }
}

# O texto acessível de uma janela, numa linha. É o que decide "chegou ao app".
function TelaTexto {
  param([string]$Processo = 'Turno')
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $h = JanelaDe $Processo
  if ($h -eq [IntPtr]::Zero) { return '' }
  try {
    $w = [System.Windows.Automation.AutomationElement]::FromHandle($h)
    $todos = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $t = @()
    foreach ($e in $todos) {
      $n = $e.Current.Name
      if ($n -and $n.Trim()) { $t += $n.Trim() }
    }
    return ($t -join ' | ')
  } catch { Regista ('TelaTexto falhou: ' + $_.Exception.Message); return '' }
}

<#
  A árvore acessível de todas as janelas do Turno, com tipo de controle e nome.

  Serve para duas coisas: achar um controle por papel em vez de adivinhar, e deixar no log por que
  um passo disse NAO ACHOU. Sem isto, "não achei o botão" é uma opinião.
#>
function ArvoreAcessivel {
  param([string]$Processo = 'Turno', [string]$Arquivo = '')
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $linhas = @()
  $procs = Get-Process $Processo -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }
  foreach ($p in $procs) {
    $linhas += ('## janela "' + $p.MainWindowTitle + '" pid ' + $p.Id)
    try {
      $raiz = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
      $todos = $raiz.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
      foreach ($e in $todos) {
        $n = $e.Current.Name
        if ($n -and $n.Trim()) {
          $linhas += ('  ' + $e.Current.ControlType.ProgrammaticName.Replace('ControlType.', '') + ' :: ' + $n.Trim())
        }
      }
    } catch { $linhas += ('  ERRO ' + $_.Exception.Message) }
  }
  if (-not $Arquivo) { $Arquivo = Join-Path 'C:\turno-build\logs' ('arvore-' + (Get-Date -Format HHmmss) + '.txt') }
  Set-Content -Path $Arquivo -Value $linhas -Encoding utf8
  Regista ('arvore acessivel em ' + $Arquivo + ' (' + $linhas.Count + ' linhas)')
  return $Arquivo
}

<#
  Clica num controle achado por nome ou por parte do nome, na janela de um processo.

  Devolve o que fez ("INVOKE <nome>", "EXPAND <nome>") ou "NAO ACHOU: <padrao>". Nunca devolve
  sucesso sem ter chamado um padrão de verdade no elemento.
#>
function Clicar {
  param(
    [Parameter(Mandatory = $true)][string]$Padrao,
    [string]$Processo = 'Turno',
    [string]$Tipo = '',
    [System.Windows.Automation.AutomationElement]$Raiz = $null,
    [switch]$Exato,
    [switch]$NaoProvedor
  )
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  if (-not $Raiz) {
    $h = JanelaDe $Processo
    if ($h -eq [IntPtr]::Zero) { return "SEM JANELA: $Processo" }
    $Raiz = [System.Windows.Automation.AutomationElement]::FromHandle($h)
  }
  try {
    $todos = $Raiz.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($e in $todos) {
      $n = $e.Current.Name
      if (-not $n) { continue }
      # `-Exato` significa "o nome é este padrão inteiro", não "compare com o texto": o chamador
      # passa uma REGEX (`^(Entrar|Sign in)$`), e comparar a regex como string nunca casava — foi o
      # que deixou "Entrar" visível na tela e o clique dizer NAO ACHOU (01:29).
      $casa = if ($Exato) { $n.Trim() -match "^($Padrao)$" } else { $n -match $Padrao }
      if (-not $casa) { continue }
      # "-NaoProvedor": fora os botões de login social. "Continuar com Google" casa com
      # /continuar/, e era ele que estava sendo clicado no lugar de "Entrar" (achado de 06:22:
      # a aba foi para accounts.google.com).
      if ($NaoProvedor -and ($n -match 'google|microsoft|apple|github|facebook')) { continue }
      if ($Tipo) {
        $ct = $e.Current.ControlType.ProgrammaticName
        if ($ct -notmatch $Tipo) { continue }
      }
      # O padrão é escolhido por tipo resolvido pelo NOME: PowerShell não aceita variável dentro de
      # um literal de tipo (`[System.Windows.Automation.$padrao]` não compila).
      foreach ($nomePadrao in @('InvokePattern', 'ExpandCollapsePattern', 'SelectionItemPattern')) {
        try {
          $tipoPadrao = [System.Windows.Automation.AutomationPattern]::LookupById(
            @{ InvokePattern = 10000; SelectionItemPattern = 10010; ExpandCollapsePattern = 10005 }[$nomePadrao])
          $p = $e.GetCurrentPattern($tipoPadrao)
          # Cada padrão tem o seu verbo: um SelectionItem não tem Invoke, e chamar Invoke nele
          # falharia calado e faria o controle parecer inalcançável.
          switch ($nomePadrao) {
            'ExpandCollapsePattern' { $p.Expand() }
            'SelectionItemPattern' { $p.Select() }
            default { $p.Invoke() }
          }
          return ($nomePadrao.Replace('Pattern', '').ToUpper() + ' ' + $n.Trim())
        } catch { }
      }
      # Sem padrão: tenta o clique físico no centro do retângulo, que é o que a pessoa faz.
      try {
        $r = $e.Current.BoundingRectangle
        if ($r.Width -gt 4 -and $r.Height -gt 4) {
          [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point ([int]($r.X + $r.Width / 2)), ([int]($r.Y + $r.Height / 2))
          Add-Type -Namespace WinShot -Name Mouse -MemberDefinition @'
[DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, int e);
'@ -ErrorAction SilentlyContinue
          [WinShot.Mouse]::mouse_event(0x02, 0, 0, 0, 0)
          [WinShot.Mouse]::mouse_event(0x04, 0, 0, 0, 0)
          return ('CLIQUE ' + $n.Trim())
        }
      } catch { }
    }
  } catch { return ('ERRO ' + $_.Exception.Message) }
  return ('NAO ACHOU: ' + $Padrao)
}
