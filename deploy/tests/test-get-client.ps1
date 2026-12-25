<#
  Checks for site/tools/get-client.ps1.in, the one-line Client install for Windows (its macOS / Linux twin:
  tests/test_get_client.py). Filled in the way deploy/client-downloads.sh does it, then: it parses, is plain ASCII, and
  says what is wrong with a bad key or setting before it installs anything.
    powershell -ExecutionPolicy Bypass -File deploy\tests\test-get-client.ps1
  -Client FILE   a built cyberscout-client-windows-x64.exe: also installs it from a local web server, checks that it runs,
                 and removes it again. It uses this user's real folders and port 7600: only for a throwaway machine (CI).
#>
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingWriteHost', '', Justification = 'test output')]
param([string]$Client)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$Text = [IO.File]::ReadAllText((Join-Path $Root 'site/tools/get-client.ps1.in'))
$Shell = (Get-Process -Id $PID).Path   # ($exe below is another thing, and names ignore case) the same PowerShell (5.1 or 7) that runs this test
$script:Fails = 0
function Write-Pass([string]$m) { Write-Host "ok    $m" }
function Write-Fail([string]$m) { Write-Host "FAIL  $m" -ForegroundColor Red; $script:Fails++ }
function Test-That([string]$name, [bool]$ok, [string]$out) { if ($ok) { Write-Pass $name } else { Write-Fail $name; Write-Host $out } }
function Get-Filled([string]$site, [string]$server, [string]$sha) {
  $Text.Replace('@SITE@', $site).Replace('@SHA@', 'abc1234').Replace('@DAY@', '2026-01-02').Replace('@SERVER@', $server).
    Replace('@SERVER_SHOWN@', $(if ($server) { $server } else { 'none, the Client asks' })).Replace('@SHA_windows_x64@', $sha)
}

$filled = Get-Filled 'http://192.168.1.20:7560' 'http://192.168.1.20:7560' ('0' * 64)
$tokens = $null; $errs = $null
[void][Management.Automation.Language.Parser]::ParseInput($filled, [ref]$tokens, [ref]$errs)
Test-That "parses (PowerShell $($PSVersionTable.PSVersion))" ($errs.Count -eq 0) ($errs -join '; ')
Test-That 'ASCII only' ($Text -notmatch '[^\x00-\x7F]') ''
Test-That 'every placeholder is filled' ($filled -notmatch '@[A-Z][A-Za-z_0-9]*@') ''
if ($env:OS -ne 'Windows_NT') { Write-Host 'skip  running it (not Windows)'; exit $script:Fails }

$tmp = Join-Path ([IO.Path]::GetTempPath()) ('cs-get-test-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path (Join-Path $tmp 'downloads') -Force | Out-Null
$names = 'CS_KEY', 'CS_SERVER', 'CS_SITE', 'CS_CLIENT_PROCESS', 'CS_CLIENT_AUTOSTART', 'CS_CLIENT_UNINSTALL'
function Invoke-It([string]$code, [hashtable]$set) {
  $f = Join-Path $tmp 'get-client.ps1'; [IO.File]::WriteAllText($f, $code)
  $run = Join-Path $tmp 'run.ps1'                         # prints the message itself: PowerShell wraps its own error text
  [IO.File]::WriteAllText($run, 'try { & "$PSScriptRoot\get-client.ps1" } catch { Write-Host "STOPPED: $($_.Exception.Message)"; exit 1 }')
  foreach ($n in $names) { [Environment]::SetEnvironmentVariable($n, $set[$n]) }
  $ErrorActionPreference = 'Continue'
  $out = & $Shell -NoProfile -ExecutionPolicy Bypass -File $run 2>&1 | ForEach-Object { "$_" }
  $r = @{ Code = $LASTEXITCODE; Out = @($out) -join "`n" }
  foreach ($n in $names) { [Environment]::SetEnvironmentVariable($n, $null) }
  $r
}
$web = $null
try {
  $dir = Join-Path $env:LOCALAPPDATA 'CyberScout'; $had = Test-Path -LiteralPath $dir
  $noServer = Get-Filled 'http://192.168.1.20:7580' '' ('0' * 64)
  foreach ($t in @(
      @('the unfilled file says where to get it', $Text, @{}, 'has no address in it'),
      @('a wrong CS_CLIENT_PROCESS', $filled, @{ CS_CLIENT_PROCESS = 'maybe' }, 'takes auto, track or clip'),
      @('a key that is none', $filled, @{ CS_KEY = 'a b!c' }, 'CS_KEY should look like'),
      @('a machine key without its server', $noServer, @{ CS_KEY = 'M-7KQ2-M9XA-P4HD-W8NE' }, 'which server it is for'),
      @('a bad server', $filled, @{ CS_SERVER = 'scout' }, 'CS_SERVER must look like'),
      @('a server without a Windows build', (Get-Filled 'http://192.168.1.20:7560' '' ''), @{}, 'has no Windows build'))) {
    $r = Invoke-It $t[1] $t[2]
    Test-That "$($t[0]): stops and says so" ($r.Code -ne 0 -and $r.Out -match $t[3]) $r.Out
  }
  Test-That 'nothing was installed so far' ($had -or -not (Test-Path -LiteralPath $dir)) $dir

  if ($Client) {
    $exeName = 'cyberscout-client-windows-x64.exe'
    Copy-Item -LiteralPath $Client -Destination (Join-Path $tmp "downloads/$exeName")
    $sha = (Get-FileHash -LiteralPath $Client -Algorithm SHA256).Hash.ToLowerInvariant()
    $web = Start-Process -FilePath python -ArgumentList '-m', 'http.server', '8765', '--bind', '127.0.0.1', '--directory', "`"$tmp`"" -PassThru -WindowStyle Hidden
    foreach ($i in 1..20) { try { Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8765/' -TimeoutSec 2 | Out-Null; break } catch { Start-Sleep -Milliseconds 500 } }
    $exe = Join-Path $dir 'cyberscout-client.exe'
    $icons = @('Desktop', 'Programs' | ForEach-Object { Join-Path ([Environment]::GetFolderPath($_)) 'Cyber-Scout.lnk' })
    $start = Join-Path ([Environment]::GetFolderPath('Startup')) 'Cyber-Scout Client.lnk'

    $r = Invoke-It (Get-Filled 'http://127.0.0.1:8765' '' ('0' * 64)) @{}
    Test-That 'a changed file is not installed' ($r.Code -ne 0 -and $r.Out -match "isn't the published" -and -not (Test-Path -LiteralPath $exe)) $r.Out
    $good = Get-Filled 'http://127.0.0.1:8765' 'http://127.0.0.1:9' $sha
    $r = Invoke-It $good @{}
    Test-That 'installs, starts and opens' ($r.Code -eq 0 -and $r.Out -match 'Client is running: http://127\.0\.0\.1:7600/') $r.Out
    Test-That 'the icons and the start at sign-in are there' (@(($icons + $start) | Where-Object { -not (Test-Path -LiteralPath $_) }).Count -eq 0) ''
    $cfg = Join-Path $env:APPDATA 'CyberScout/config.json'
    Test-That 'it knows its server' ((Get-Content -Raw -LiteralPath $cfg) -match '127\.0\.0\.1:9') ''
    $r = Invoke-It $good @{ CS_CLIENT_UNINSTALL = '1' }
    Test-That 'uninstall removes the program and its icons, not the data' ($r.Code -eq 0 -and (Test-Path -LiteralPath $cfg) -and
      @((@($exe, $start) + $icons) | Where-Object { Test-Path -LiteralPath $_ }).Count -eq 0) $r.Out
  }
} finally {
  if ($web) { Stop-Process -Id $web.Id -Force -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
if ($script:Fails) { Write-Host "$($script:Fails) failed"; exit 1 }
Write-Host 'all passed'; exit 0
