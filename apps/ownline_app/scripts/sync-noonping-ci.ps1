param(
  [string]$SourceRepo = 'D:\Projects\worktrees\ownline\duplex',
  [string]$RemoteUrl = 'https://github.com/mememingm/noonping-android.git',
  [string]$MirrorDir = (Join-Path $env:LOCALAPPDATA 'noonping-android-ci'),
  [string]$CommitMessage = '',
  [switch]$NoPush
)

$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding $false

Write-Host "=== 1. Inspecting NoonPing Flutter source ($SourceRepo) ==="
$appPrefix = 'apps/ownline_app/'
$listed = git -C $SourceRepo ls-files --cached --others --exclude-standard -- apps/ownline_app
if ($LASTEXITCODE -ne 0 -or -not $listed) { throw 'Failed to list files under apps/ownline_app' }

$pubspecPath = Join-Path $SourceRepo 'apps\ownline_app\pubspec.yaml'
$versionLine = (Get-Content $pubspecPath | Where-Object { $_ -match '^version:\s*(.+)$' } | Select-Object -First 1)
if (-not $versionLine) { throw 'Cannot find version: in pubspec.yaml' }
$appVersion = ($versionLine -replace '^version:\s*', '').Trim()
Write-Host "Current pubspec version: $appVersion"

# Ensure local mirror repo exists on main
if (-not (Test-Path (Join-Path $MirrorDir '.git'))) {
  New-Item -ItemType Directory -Force -Path $MirrorDir | Out-Null
  git -C $MirrorDir init -b main | Out-Null
  git -C $MirrorDir remote add origin $RemoteUrl
} else {
  $curRemote = (git -C $MirrorDir remote get-url origin 2>$null)
  if ($curRemote -ne $RemoteUrl) {
    git -C $MirrorDir remote set-url origin $RemoteUrl
  }
}

# Sync with remote main if it exists
$ErrorActionPreference = 'Continue'
$remoteHeads = git -C $MirrorDir ls-remote --heads origin main 2>$null
$ErrorActionPreference = 'Stop'
if ($remoteHeads) {
  git -C $MirrorDir fetch origin main --depth 1
  if ($LASTEXITCODE -ne 0) { throw 'git fetch origin main failed' }
  $hasHead = $true
  $ErrorActionPreference = 'Continue'
  git -C $MirrorDir rev-parse --verify HEAD *> $null
  if ($LASTEXITCODE -ne 0) { $hasHead = $false }
  $ErrorActionPreference = 'Stop'
  if ($hasHead) {
    git -C $MirrorDir merge --ff-only origin/main
    if ($LASTEXITCODE -ne 0) { throw 'Mirror branch diverged from origin/main' }
  } else {
    git -C $MirrorDir pull --ff-only origin main
    if ($LASTEXITCODE -ne 0) { throw 'git pull origin main failed' }
  }
}

Write-Host "=== 2. Mirroring sanitized NoonPing Flutter client files ==="
# Preserve .git and .github at mirror root; rebuild the rest cleanly from source
Get-ChildItem -Force $MirrorDir | Where-Object {
  $_.Name -notin @('.git', '.github')
} | Remove-Item -Recurse -Force

$copied = 0
foreach ($rel in $listed) {
  if (-not $rel.StartsWith($appPrefix)) { continue }
  $sub = $rel.Substring($appPrefix.Length)
  if ($sub -eq 'scripts/sync-noonping-ci.ps1' -or $sub -eq 'scripts/release-noonping-apk.yml') { continue }
  if ($sub -match '(^|/)(key\.properties|noonping-key\.properties|\.env(\..+)?)$') { continue }
  if ($sub -match '\.(jks|keystore|p12|pfx|pem|dump)$') { continue }

  $src = Join-Path $SourceRepo ($rel -replace '/', '\')
  if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { continue }
  $dst = Join-Path $MirrorDir ($sub -replace '/', '\')
  $dstDir = Split-Path -Parent $dst
  if (-not (Test-Path $dstDir)) { New-Item -ItemType Directory -Force -Path $dstDir | Out-Null }
  Copy-Item -Force -LiteralPath $src -Destination $dst
  $copied++
}

# Harden root .gitignore inside the public mirror
$mirrorGitignore = Join-Path $MirrorDir '.gitignore'
$extraIgnore = @"

# Signing & local secrets (NEVER commit to public repo)
*.jks
*.keystore
*.p12
*.pfx
*.pem
key.properties
noonping-key.properties
android/key.properties
android/noonping-key.properties
.env
.env.*
"@
$existingIgnore = if (Test-Path $mirrorGitignore) { [System.IO.File]::ReadAllText($mirrorGitignore, $utf8NoBom) } else { '' }
if ($existingIgnore -notmatch 'noonping-key\.properties') {
  [System.IO.File]::WriteAllText($mirrorGitignore, ($existingIgnore.TrimEnd() + "`n" + $extraIgnore.TrimStart()), $utf8NoBom)
}

# Sync workflow template into .github/workflows/release-noonping-apk.yml
$wfSrc = Join-Path $SourceRepo 'apps\ownline_app\scripts\release-noonping-apk.yml'
$wfDstDir = Join-Path $MirrorDir '.github\workflows'
New-Item -ItemType Directory -Force -Path $wfDstDir | Out-Null
$wfContent = ([System.IO.File]::ReadAllText($wfSrc, $utf8NoBom)) -replace "`r`n", "`n"
[System.IO.File]::WriteAllText((Join-Path $wfDstDir 'release-noonping-apk.yml'), $wfContent, $utf8NoBom)

# Write clean README.md for the public CI repo
$readme = @'
# NoonPing Android App

Flutter Android client for [NoonPing](https://noonping.com/) (`com.noonping.app`, ARM64).

## Automated Release & OTA Pipeline

- **Auto-publish OTA**: Bump `version: x.y.z+code` in `pubspec.yaml` (and update `RELEASE_NOTES.md`), then push to `main`. GitHub Actions runs `flutter analyze`, builds & signs the `arm64-v8a` release APK with the encrypted `CN=NoonPing` keystore, verifies signature & ABI, publishes to `https://noonping.com/download/android/`, and attaches the APK to a GitHub Release.
- **Test-only build**: Pushing code changes without bumping `versionCode` (or running `workflow_dispatch` with `publish_ota: false`) builds & verifies the signed APK and uploads it as a downloadable Actions Artifact without overwriting live OTA.
- **Forced update**: Trigger `workflow_dispatch` and set `min_version_code` to require older installs to upgrade.
'@
[System.IO.File]::WriteAllText((Join-Path $MirrorDir 'README.md'), ($readme -replace "`r`n", "`n"), $utf8NoBom)

Write-Host "Copied $copied Flutter files + workflow + README into $MirrorDir"

Write-Host "=== 3. Running public-repo secret & IP red-line scan ==="
$forbiddenFiles = Get-ChildItem -Recurse -Force -File $MirrorDir | Where-Object {
  $_.FullName -notmatch '\\\.git\\' -and (
    $_.Name -match '\.(jks|keystore|p12|pfx|pem|dump)$' -or
    $_.Name -match '^(key|noonping-key)\.properties$' -or
    $_.Name -match '^\.env'
  )
}
if ($forbiddenFiles) {
  $forbiddenFiles | ForEach-Object { Write-Error "BLOCKED sensitive file: $($_.FullName)" }
  throw 'Aborted: sensitive file found in public mirror!'
}

$forbiddenRegex = '8\.218\.73\.2|sk_live_|sk_test_|whsec_|AKIA[0-9A-Z]{16}|BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|runtime\.env|duplex_sandbox|ownline_sandbox'
$textMatches = Get-ChildItem -Recurse -File $MirrorDir | Where-Object {
  $_.FullName -notmatch '\\\.git\\' -and $_.Extension -notin @('.so', '.png', '.jpg', '.webp', '.ttf', '.otf', '.jar', '.ico', '.frag')
} | Select-String -Pattern $forbiddenRegex -ErrorAction SilentlyContinue
if ($textMatches) {
  $textMatches | ForEach-Object { Write-Error "BLOCKED sensitive string in $($_.Path):$($_.LineNumber)" }
  throw 'Aborted: sensitive string found in public mirror!'
}
Write-Host 'Secret & IP scan: 0 blockers (clean)'

Write-Host "=== 4. Committing & pushing to $RemoteUrl ==="
git -C $MirrorDir add -A
$status = git -C $MirrorDir status --short
if (-not $status) {
  Write-Host 'No changes to sync (mirror is already up to date).'
  exit 0
}

if (-not $CommitMessage) {
  $srcHead = (git -C $SourceRepo rev-parse --short HEAD).Trim()
  $CommitMessage = "sync(noonping): version $appVersion (from $srcHead)"
}
git -C $MirrorDir commit -m $CommitMessage
if ($LASTEXITCODE -ne 0) { throw 'git commit failed' }

if ($NoPush) {
  Write-Host 'NoPush specified: committed locally in mirror only.'
  exit 0
}

git -C $MirrorDir push -u origin main
if ($LASTEXITCODE -ne 0) { throw 'git push failed' }
Write-Host "SYNC COMPLETE! Watch GitHub Actions at: https://github.com/mememingm/noonping-android/actions"
