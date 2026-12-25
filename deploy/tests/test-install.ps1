<#
  Checks for deploy/install.ps1 that change nothing on the machine: PSScriptAnalyzer (when the module is
  available; -InstallAnalyzer installs it for the current user, for CI) and -DryRun scenarios.
  Windows PowerShell 5.1 and PowerShell 7 (also runs under pwsh on Linux/macOS: the installer then warns that it
  is the Windows installer and carries on in -DryRun).
    powershell -ExecutionPolicy Bypass -File deploy\tests\test-install.ps1
    pwsh -File deploy/tests/test-install.ps1 -InstallAnalyzer
#>
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingWriteHost', '', Justification = 'test output')]
param([switch]$InstallAnalyzer)

$ErrorActionPreference = 'Stop'
$Install = Join-Path (Split-Path -Parent $PSScriptRoot) 'install.ps1'
$Exe = (Get-Process -Id $PID).Path   # the same PowerShell (5.1 or 7) that runs this test
$script:Fails = 0
function Write-Pass([string]$m) { Write-Host "ok    $m" }
function Write-Fail([string]$m) { Write-Host "FAIL  $m" -ForegroundColor Red; $script:Fails++ }
function Invoke-Installer([string[]]$a) {
  $ErrorActionPreference = 'Continue'
  $out = & $Exe -NoProfile -ExecutionPolicy Bypass -File $Install @a 2>&1 | ForEach-Object { "$_" }
  return @{ Code = $LASTEXITCODE; Out = (@($out) -join "`n") }
}
function Test-Output([string]$name, $r, [string[]]$patterns) {
  $flat = $r.Out -replace '\s+', ' '         # (the plan is wrapped to the window: a sentence may go on in the next line)
  foreach ($p in $patterns) {
    if ($r.Out -notmatch $p -and $flat -notmatch $p) { Write-Fail "${name}: output lacks /$p/"; Write-Host $r.Out; return }
  }
  Write-Pass $name
}

# syntax: the parser must accept the file
$tokens = $null; $errs = $null
[void][Management.Automation.Language.Parser]::ParseFile($Install, [ref]$tokens, [ref]$errs)
if ($errs.Count -eq 0) { Write-Pass "parses (PowerShell $($PSVersionTable.PSVersion))" } else { Write-Fail "parse errors: $($errs -join '; ')" }
if (([IO.File]::ReadAllBytes($Install) | Where-Object { $_ -gt 127 }).Count -eq 0) { Write-Pass 'ASCII only (PS 5.1 reads BOM-less files as ANSI)' }
else { Write-Fail 'non-ASCII characters in install.ps1' }

if ($InstallAnalyzer -and -not (Get-Module -ListAvailable PSScriptAnalyzer)) {
  Install-Module PSScriptAnalyzer -Scope CurrentUser -Force -SkipPublisherCheck
}
if (Get-Module -ListAvailable PSScriptAnalyzer) {
  Import-Module PSScriptAnalyzer
  $settings = @{ IncludeDefaultRules = $true; Rules = @{ PSUseCompatibleSyntax = @{ Enable = $true; TargetVersions = @('5.1', '7.0') } } }
  $found = @(Invoke-ScriptAnalyzer -Path $Install -Settings $settings | Where-Object { $_.Severity -in 'Warning', 'Error' -or $_.RuleName -eq 'PSUseCompatibleSyntax' })
  if ($found.Count -eq 0) { Write-Pass 'PSScriptAnalyzer (warnings, errors, 5.1/7 syntax)' }
  else { Write-Fail "PSScriptAnalyzer: $($found.Count) finding(s)"; $found | Format-Table -AutoSize RuleName, Line, Message | Out-String -Width 200 | Write-Host }
} else { Write-Host 'skip  PSScriptAnalyzer (not installed; -InstallAnalyzer installs it for this user)' }

$tmp = Join-Path ([IO.Path]::GetTempPath()) ('cs-ps-test-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$dir = Join-Path $tmp 'stack'
try {
  $r = Invoke-Installer @('-DryRun', '-Yes', '-Dir', $dir, '-Port', '7599')
  if ($r.Code -eq 0) { Write-Pass 'dry-run exit code 0' } else { Write-Fail "dry-run exit code $($r.Code)"; Write-Host $r.Out }
  Test-Output 'dry-run fresh install' $r @('dry run', '\.env: WEB_PORT=7599', '\.env: CS_PREFIX=cyber-scout', '\.env: TZ=\S+',
    '(GPU_IDS=|COMPOSE_FILE=docker-compose\.yml;docker-compose\.cpu\.yml)', 'docker compose build', 'docker compose up -d --no-build')
  # the worker image is built once (recorder uses it); the summary comes last
  Test-Output 'dry-run build list + summary' $r @('(?m)compose build worker api web\r?$', 'install\.log', 'Handy commands',
    'Uninstall\s+powershell .*-Uninstall', '\(dry run\) Cyber-Scout would now be running', 'Open this\s+http://\S+:7599', 'Setup code')
  # everything asked first, then one plan; where it came from is written down
  Test-Output 'dry-run plan' $r @('(?s)The plan.*Folder.*Match video.*Address\s+port 7599.*Tracking.*Detector.*Code\s+the newest from https://github\.com/.*Installing into',
    '\.env: MEDIA_DIR=\./data/media', 'install\.conf \(SOURCE=git\)')
  if ($r.Out -match 'compose build[^\n]*recorder') { Write-Fail 'dry-run builds the recorder separately' } else { Write-Pass 'dry-run builds the worker image once' }
  if (Test-Path -LiteralPath $dir) { Write-Fail "dry-run created $dir" } else { Write-Pass 'dry-run changed nothing' }

  $r = Invoke-Installer @('-DryRun', '-Yes', '-Dir', $dir, '-Cpu', '-NoWorker', '-Prefix', 'cs-test', '-Bind', '127.0.0.1', '-Port', '7598',
    '-Tarball', 'https://example.invalid/src.tar.gz', '-Model', 'https://example.invalid/robot.onnx')
  Test-Output 'dry-run -Cpu -NoWorker -Tarball -Model' $r @('COMPOSE_FILE=docker-compose\.yml;docker-compose\.cpu\.yml', 'CS_PREFIX=cs-test',
    'WEB_BIND=127\.0\.0\.1', 'compose build api web', 'up -d --no-build api web', 'example\.invalid/src\.tar\.gz', 'example\.invalid/robot\.onnx', 'starting only')
  if (Test-Path -LiteralPath $dir) { Write-Fail "dry-run 2 created $dir" } else { Write-Pass 'dry-run 2 changed nothing' }

  # a new install into a folder that holds something else: stops without -DryRun (here: notes it and carries on)
  $other = Join-Path $tmp 'other'
  New-Item -ItemType Directory -Path $other -Force | Out-Null
  [IO.File]::WriteAllText((Join-Path $other 'notes.txt'), "not ours`n")
  $r = Invoke-Installer @('-DryRun', '-Yes', '-Dir', $other, '-Port', '7597')
  Test-Output 'dry-run into a non-empty folder' $r @("isn't empty and isn't a Cyber-Scout install", 'notes\.txt',
    'would stop here: pick an empty or new folder')
  if (@(Get-ChildItem -LiteralPath $other -Force).Count -eq 1) { Write-Pass 'dry-run left that folder alone' } else { Write-Fail "dry-run changed $other" }

  # an earlier install from a downloads site, tracking paused, its app folder a plain copy
  $old = Join-Path $tmp 'old'; $vid = Join-Path $tmp 'videos'
  New-Item -ItemType Directory -Path (Join-Path $old 'app'), (Join-Path $old 'data') -Force | Out-Null
  [IO.File]::WriteAllText((Join-Path (Join-Path $old 'data') 'app.db'), 'x')
  [IO.File]::WriteAllText((Join-Path $old '.env'), "CS_PREFIX=cs-old`nWEB_PORT=7596`nPAUSE_PROCESSING=1`nMEDIA_DIR=./data/media`n")
  [IO.File]::WriteAllText((Join-Path $old 'install.conf'), "SOURCE=site`nSITE=http://site.example:7580`n")
  $r = Invoke-Installer @('-DryRun', '-Yes', '-Dir', $old, '-Media', $vid)
  Test-Output 'dry-run of an update' $r @('the server that is there', 'from http://site\.example:7580', 'site\.example:7580/downloads/cyberscout-src\.tar\.gz',
    'Tracking is paused', '\.env: MEDIA_DIR=\S*/videos', 'keeping \.env')
  Remove-Item -LiteralPath (Join-Path $old 'install.conf')
  $r = Invoke-Installer @('-DryRun', '-Yes', '-Dir', $old)
  Test-Output 'dry-run with a hand-copied app folder' $r @('would stop here: .*-ReplaceApp', 'kept as app\.bak-')
  $r = Invoke-Installer @('-DryRun', '-Yes', '-Dir', $old, '-Media', (Join-Path $tmp 'a#b'))
  if ($r.Code -ne 0 -and $r.Out -match 'without #') { Write-Pass 'a video folder .env could not hold is refused' } else { Write-Fail '-Media a#b accepted'; Write-Host $r.Out }

  New-Item -ItemType Directory -Path $dir -Force | Out-Null
  [IO.File]::WriteAllText((Join-Path $dir 'docker-compose.yml'), "services: {}   # cyber-scout`n")
  [IO.File]::WriteAllText((Join-Path $dir '.env'), "CS_PREFIX=`"cs-test`"   # the test one`n")
  [IO.File]::WriteAllText((Join-Path $dir 'my-notes.txt'), "not Cyber-Scout's`n")
  New-Item -ItemType Directory -Path (Join-Path $dir 'backups') -Force | Out-Null
  $r = Invoke-Installer @('-DryRun', '-Uninstall', '-Purge', '-Yes', '-Dir', $dir)
  Test-Output 'dry-run -Uninstall -Purge' $r @('Removing Cyber-Scout \(cs-test\)', 'Remove-Item -Recurse -Force \S*\.env')
  if ($r.Out -match 'Remove-Item[^\n]*(my-notes|backups)') { Write-Fail '-Purge would delete a file that is not ours'; Write-Host $r.Out } else { Write-Pass '-Purge leaves backups and other files' }
  $r = Invoke-Installer @('-DryRun', '-Uninstall', '-Purge', '-Yes', '-Dir', $other)
  Test-Output '-Uninstall of a folder that is not Cyber-Scout' $r @("would stop here: .*doesn't look like a Cyber-Scout install")
  if ($r.Out -match 'Remove-Item[^\n]*notes') { Write-Fail 'it would delete notes.txt' } else { Write-Pass 'and it would delete nothing of it' }
  if (Test-Path -LiteralPath (Join-Path $dir '.env')) { Write-Pass 'dry-run uninstall kept the files' } else { Write-Fail 'dry-run uninstall deleted files' }

  $r = Invoke-Installer @('-Purge')
  if ($r.Code -ne 0 -and $r.Out -match 'only goes with') { Write-Pass '-Purge needs -Uninstall' } else { Write-Fail '-Purge alone accepted'; Write-Host $r.Out }
} finally {
  if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
}

Write-Host ''
# explicit exit codes: the last native call (a deliberate failure test) would otherwise leak $LASTEXITCODE = 1
if ($script:Fails -eq 0) { Write-Host 'all installer checks passed'; exit 0 } else { Write-Host "$($script:Fails) check(s) failed"; exit 1 }
