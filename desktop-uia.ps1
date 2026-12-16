# MiniNet Browser — sees and works the Claude and Codex DESKTOP apps through Windows UI Automation
# (the accessibility layer screen readers use). It reads which conversation each app is showing, whether the AI in it
# is busy, and fills + sends the message box through accessibility calls only: no keyboard, mouse or clipboard,
# so it never types into whatever window the owner is using.
# Protocol: one JSON request per line on stdin -> one JSON answer per line on stdout.  -Once '<json>' answers one request.
param([string]$Once = '')
$ErrorActionPreference = 'Stop'
try { [Console]::InputEncoding = [Text.Encoding]::UTF8; [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false) } catch {}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$UIA = [System.Windows.Automation.AutomationElement]
$CT = [System.Windows.Automation.ControlType]
$TS = [System.Windows.Automation.TreeScope]
$VP = [System.Windows.Automation.ValuePattern]::Pattern
$IP = [System.Windows.Automation.InvokePattern]::Pattern
$TP = [System.Windows.Automation.TextPattern]::Pattern

# what each app looks like (names come from the apps' own accessibility labels)
$APPS = @{
  claude = @{ proc = @('claude'); path = '\Claude_'; composer = '^(Write your prompt to Claude|Reply to Claude|Message Claude|Write a message)'; send = '^(Send message|Send)$'; stop = '^(Stop response|Stop generating|Stop)$' }
  codex  = @{ proc = @('ChatGPT', 'Codex'); path = 'OpenAI.Codex'; composer = '^(Work with Codex|Ask Codex|Ask for follow-up|Message Codex)'; send = '^(Send|Send message|Submit)$'; stop = '^(Stop|Stop response|Interrupt|Cancel)$' }
  gemini = @{ proc = @('gemini'); path = '\Google\Gemini\'; composer = '^(Ask Gemini|Type @|Enter a prompt|Message Gemini)'; send = '^(Send message|Send|Submit)$'; stop = '^(Stop response|Stop generating|Stop)$' }
}

function Proc($app) {
  $a = $APPS[$app]
  $all = @(Get-Process -Name $a.proc -ErrorAction SilentlyContinue | Where-Object { try { $_.Path -like ('*' + $a.path + '*') } catch { $false } })
  return @{ running = ($all.Count -gt 0); win = ($all | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) }
}
function Cond($type) { New-Object System.Windows.Automation.PropertyCondition($UIA::ControlTypeProperty, $type) }
function All($el, $type) { @($el.FindAll($TS::Descendants, (Cond $type))) }
function Val($el) { try { return [string]$el.GetCurrentPattern($VP).Current.Value } catch { return $null } }
function Root($w) { $UIA::FromHandle($w.MainWindowHandle) }
function Doc($root) {
  # Chromium builds its accessibility tree the first time someone asks, so look a few times
  for ($i = 0; $i -lt 10; $i++) {
    $docs = All $root $CT::Document
    # the app can hold more than one page layer (one may be empty): the page that has a web address is the conversation
    $withUrl = @($docs | Where-Object { ([string](Val $_)) -match '^https?://' })
    $pool = if ($withUrl.Count) { $withUrl } else { $docs }
    $d = $pool | Sort-Object { $_.Current.BoundingRectangle.Width * $_.Current.BoundingRectangle.Height } -Descending | Select-Object -First 1
    if ($d -and ((All $d $CT::Button).Count -gt 3 -or ($withUrl.Count -and $i -ge 2))) { return $d }
    Start-Sleep -Milliseconds 500
  }
  return $d
}
$SIGNIN = '(?i)needs a recent sign-in|sign in again|signed out|session (has )?expired|log in to continue|sign in to continue|please (sign|log) in'
# Claude Desktop: a Code session that belongs to a chat shows "This session belongs to a chat" + an "Open the chat" button
function OpenChatBtn($root) { All $root $CT::Button | Where-Object { $_.Current.Name -match '^\s*Open the chat\s*$' } | Select-Object -First 1 }
function Composer($doc, $a) {
  $eds = All $doc $CT::Edit | Where-Object { $_.Current.Name -match $a.composer }
  return ($eds | Select-Object -Last 1)
}
function IsEmpty($ed) {
  $v = (Val $ed); if ($null -eq $v) { return $true }
  $v = $v.Trim()
  # Codex shows its placeholder as the value; Gemini shows "Ask Gemini" (or its connector hint) in an empty box
  return ($v -eq '' -or $v -eq $ed.Current.Name.Trim() -or $v -match '^(Ask Gemini|Type @ for connectors, skills and more|Enter a prompt for Gemini)$')
}
function Btn($doc, $re) { All $doc $CT::Button | Where-Object { $_.Current.Name -match $re } | Select-Object -Last 1 }
function DocText($doc) {
  try { return [string]$doc.GetCurrentPattern($TP).DocumentRange.GetText(-1) } catch {}
  return ((All $doc $CT::Text | ForEach-Object { $_.Current.Name }) -join "`n")
}
function Look($app, $withText) {
  $a = $APPS[$app]; $p = Proc $app
  $r = @{ app = $app; running = $p.running; window = [bool]$p.win }
  if (-not $p.win) { return $r }
  $root = Root $p.win; $doc = Doc $root
  if (-not $doc) { $r.problem = 'no page'; return $r }
  $r.title = [string]$doc.Current.Name
  $r.url = Val $doc
  $ed = Composer $doc $a
  $r.composer = [bool]$ed
  if ($ed) { $r.composerEmpty = (IsEmpty $ed); $r.composerEnabled = $ed.Current.IsEnabled; if (-not $r.composerEmpty) { $v = Val $ed; $r.draft = $v.Substring(0, [Math]::Min(300, $v.Length)) } }
  $r.belongsToChat = [bool](OpenChatBtn $root)
  $stop = Btn $doc $a.stop; $r.busy = [bool]$stop
  $s = Btn $doc $a.send; $r.sendEnabled = [bool]($s -and $s.Current.IsEnabled)
  $r.minimized = ($root.Current.BoundingRectangle.Width -le 0)
  if ($withText) { $t = DocText $doc; $r.text = $t.Substring([Math]::Max(0, $t.Length - [int]$withText)) }
  return $r
}
function Send($q) {
  $app = $q.app; $a = $APPS[$app]; $text = [string]$q.text
  $p = Proc $app
  if (-not $p.win) { return @{ ok = $false; code = 'not_open'; error = 'the app has no open window' } }
  $root = Root $p.win; $doc = Doc $root
  if (-not $doc) { return @{ ok = $false; code = 'not_open'; error = 'the app page is not ready' } }
  $url = Val $doc; $title = [string]$doc.Current.Name
  # it must be EXACTLY the conversation we were asked for — otherwise nothing is sent
  if ($q.url -and -not ($url -and $url.Contains([string]$q.url))) { return @{ ok = $false; code = 'wrong_conversation'; error = "the app shows $url"; url = $url; title = $title } }
  if ($q.title -and $title.Trim() -ne ([string]$q.title).Trim()) { return @{ ok = $false; code = 'wrong_conversation'; error = "the app shows `"$title`""; url = $url; title = $title } }
  $flat = $null
  if ($q.mustContain -or $q.mustNotContain) { $flat = (DocText $doc) -replace '[^A-Za-z0-9]', '' }
  if ($q.mustNotContain -and $flat.Contains([string]$q.mustNotContain)) { return @{ ok = $true; already = $true; url = $url; title = $title } }   # this wake-up is already there
  if ($q.mustContain) {
    $any = $false; foreach ($bit in ([string]$q.mustContain).Split('|')) { if ($bit -and $flat.Contains($bit)) { $any = $true } }
    if (-not $any) { return @{ ok = $false; code = 'wrong_conversation'; error = 'the open conversation does not show this conversation''s latest message'; title = $title } }
  }
  if (Btn $doc $a.stop) { return @{ ok = $false; code = 'busy'; error = 'the AI in this conversation is still working' } }
  $ed = Composer $doc $a
  if (-not $ed -and $q.followChat) {
    # the session view of a chat has no message box: go to the chat it belongs to (the app's own button) and say where
    $oc = OpenChatBtn $root
    if ($oc) {
      try { $oc.GetCurrentPattern($IP).Invoke() } catch { return @{ ok = $false; code = 'no_box'; error = 'this session belongs to a chat, and its "Open the chat" button did not respond' } }
      for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 500
        $d2 = Doc (Root (Proc $app).win); $u2 = if ($d2) { Val $d2 } else { $null }
        if ($u2 -and $u2 -ne $url -and $u2 -match '/chat/') { return @{ ok = $false; code = 'moved_to_chat'; url = $u2; title = [string]$d2.Current.Name; error = 'this session belongs to a chat - MiniNet opened that chat' } }
      }
      return @{ ok = $false; code = 'no_box'; error = 'this session belongs to a chat, but the chat did not open' }
    }
  }
  if (-not $ed) {
    # the app may be asking the owner to sign in again (e.g. "Claude Code needs a recent sign-in"): no box until they do
    $note = All $root $CT::Text | ForEach-Object { [string]$_.Current.Name } | Where-Object { $_ -match $SIGNIN } | Select-Object -First 1
    if ($note) { return @{ ok = $false; code = 'needs_signin'; error = "the app is asking you to sign in again (`"$($note.Substring(0, [Math]::Min(120, $note.Length)))`") - its message box comes back only after that"; url = $url; title = $title } }
    return @{ ok = $false; code = 'no_box'; error = 'could not find the message box' }
  }
  if (-not $ed.Current.IsEnabled) { return @{ ok = $false; code = 'no_box'; error = 'the message box is switched off' } }
  if (-not (IsEmpty $ed)) { $v = Val $ed; if ($v.Trim() -ne $text.Trim()) { return @{ ok = $false; code = 'owner_draft'; error = 'there is an unsent draft in the message box'; draft = $v.Substring(0, [Math]::Min(200, $v.Length)) } } }
  $want = ($text -replace '\s+', ' ').Trim(); $head = $want.Substring(0, [Math]::Min(40, $want.Length)); $got = ''
  # a conversation that was just opened may still be drawing its message box: give it a few moments, then try once more
  for ($try = 0; $try -lt 2 -and -not $got.StartsWith($head); $try++) {
    if ($try -gt 0) { Start-Sleep -Milliseconds 800; $ed = Composer $doc $a; if (-not $ed) { break } }
    $ed.GetCurrentPattern($VP).SetValue($text)
    for ($i = 0; $i -lt 10; $i++) { Start-Sleep -Milliseconds 300; $got = ([string](Val $ed) -replace '\s+', ' ').Trim(); if ($got.StartsWith($head)) { break } }
  }
  if (-not $got.StartsWith($head)) { try { if ((Val $ed) -ne $null) { $ed.GetCurrentPattern($VP).SetValue('') } } catch {}; return @{ ok = $false; code = 'fill_failed'; error = 'the message box did not take the text' } }
  $s = $null
  for ($i = 0; $i -lt 10; $i++) { $s = Btn $doc $a.send; if ($s -and $s.Current.IsEnabled) { break }; Start-Sleep -Milliseconds 300 }
  if (-not ($s -and $s.Current.IsEnabled)) { try { $ed.GetCurrentPattern($VP).SetValue('') } catch {}; return @{ ok = $false; code = 'no_send'; error = 'the Send button did not become active' } }
  $s.GetCurrentPattern($IP).Invoke()
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 500
    $ed2 = Composer $doc $a
    $gone = (-not $ed2) -or (IsEmpty $ed2) -or (((Val $ed2) -replace '\s+', ' ').Trim() -ne $got)
    if ($gone -or (Btn $doc $a.stop)) { return @{ ok = $true; url = $url; title = $title; busy = [bool](Btn $doc $a.stop) } }
  }
  try { $ed3 = Composer $doc $a; if ($ed3 -and (((Val $ed3) -replace '\s+', ' ').Trim() -eq $got)) { $ed3.GetCurrentPattern($VP).SetValue('') } } catch {}   # take our text back out
  $t = DocText $doc; $tail = $t.Substring([Math]::Max(0, $t.Length - 500))
  $why = if ($tail -match 'usage limit|limit reached|out of (free )?messages|try again (later|at)') { ' (the app says a usage limit is reached)' } else { '' }
  return @{ ok = $false; code = $(if ($why) { 'limit' } else { 'not_sent' }); error = 'the text stayed in the message box after pressing Send' + $why; uncertain = $true }
}
function Handle($q) {
  switch ($q.cmd) {
    'look' { return @{ ok = $true; state = (Look $q.app $q.tail) } }
    'send' { return (Send $q) }
    'open' { Start-Process ([string]$q.link); return @{ ok = $true } }
    'ping' { return @{ ok = $true } }
    default { return @{ ok = $false; error = 'unknown command ' + $q.cmd } }
  }
}
function Answer($line) {
  $q = $null
  try { $q = $line | ConvertFrom-Json; $r = Handle $q } catch { $r = @{ ok = $false; code = 'error'; error = $_.Exception.Message } }
  if ($q -and $q.id) { $r.id = $q.id }
  # only plain ASCII goes over the pipe (non-ASCII letters as \uXXXX), so no console code page can garble a message
  $json = $r | ConvertTo-Json -Compress -Depth 6
  $sb = New-Object Text.StringBuilder
  foreach ($ch in $json.ToCharArray()) { if ([int]$ch -gt 126) { [void]$sb.AppendFormat('\u{0:x4}', [int]$ch) } else { [void]$sb.Append($ch) } }
  [Console]::Out.WriteLine($sb.ToString()); [Console]::Out.Flush()
}
if ($Once) { Answer $Once; exit }
while ($true) { $line = [Console]::In.ReadLine(); if ($null -eq $line) { break }; if ($line.Trim()) { Answer $line } }
