param(
    [string]$RepoPath = ".",
    [string]$BaseRef = "",
    [switch]$StagedOnly,
    [string[]]$Paths = @(),
    [switch]$RunChecks,
    [switch]$Fast
)

$ErrorActionPreference = "Continue"

$resolvedRepo = (Resolve-Path $RepoPath).Path
Push-Location $resolvedRepo

function Write-Section([string]$title) {
    Write-Host ""
    Write-Host "=== $title ===" -ForegroundColor Cyan
}

function Invoke-GitLines([string[]]$GitArgs) {
    $allArgs = @("-c", "core.safecrlf=false", "-c", "core.quotepath=false") + $GitArgs
    $out = & git @allArgs 2>$null
    return @($out | Where-Object { $_ -ne $null -and $_ -ne "" })
}

function Normalize-WinPath([string]$p) {
    if (-not $p) { return "" }
    return (($p.Trim() -replace '/', '\').TrimEnd('\')).ToLowerInvariant()
}

function Get-AllWorktreeMigrations {
    $wtLines = Invoke-GitLines @("worktree", "list", "--porcelain")
    $wtPaths = New-Object System.Collections.Generic.List[string]
    foreach ($l in $wtLines) {
        if ($l -match '^worktree\s+(.+)$') {
            $wtPaths.Add($matches[1].Trim())
        }
    }
    if ($wtPaths.Count -eq 0) {
        $wtPaths.Add($resolvedRepo)
    }

    $records = New-Object System.Collections.Generic.List[object]
    foreach ($wt in $wtPaths) {
        $migDir = Join-Path $wt "services\core\db\migrations"
        if (-not (Test-Path $migDir)) { continue }
        $files = Get-ChildItem -Path $migDir -Filter "*.sql" -File -ErrorAction SilentlyContinue
        foreach ($f in $files) {
            if ($f.Name -match '^(\d+)_') {
                $records.Add([PSCustomObject]@{
                    Number   = [int]$matches[1]
                    FileName = $f.Name
                    RepoPath = $wt
                    NormRepo = Normalize-WinPath $wt
                })
            }
        }
    }
    return $records
}

try {
    # 1. Worktree & Git Context (read-only)
    $branch = (Invoke-GitLines @("rev-parse", "--abbrev-ref", "HEAD")) -join ""
    $headSha = (Invoke-GitLines @("rev-parse", "--short", "HEAD")) -join ""
    if (-not $branch) {
        Write-Host "[ERROR] Not a git repository: $resolvedRepo" -ForegroundColor Red
        exit 1
    }

    $isDuplex = $false
    $isOwnLineBaseline = $false
    $isPlatformMain = $false
    $siteHint = "generic"
    if ($resolvedRepo -match '(?i)\\worktrees\\ownline\\platform-main$') {
        $siteHint = "Platform-Main (Unified GetOwnLine + NoonPing convergence branch)"
        $isPlatformMain = $true
    } elseif ($resolvedRepo -match '(?i)\\worktrees\\ownline\\duplex$') {
        $siteHint = "NoonPing (duplex authoritative worktree)"
        $isDuplex = $true
    } elseif ($resolvedRepo -match '(?i)\\worktrees\\ownline\\ownline-stripe$') {
        $siteHint = "OwnLine (ownline-stripe production baseline)"
        $isOwnLineBaseline = $true
    } elseif ($resolvedRepo -match '(?i)^D:\\ownline$') {
        $siteHint = "STALE D:\ownline (behind production baseline!)"
    }

    # Normalize -Paths (supports both PS array and comma-separated string from powershell -File)
    $normalizedPaths = @()
    foreach ($rawP in $Paths) {
        foreach ($seg in ($rawP -split ',')) {
            $t = $seg.Trim()
            if ($t -ne '') { $normalizedPaths += $t }
        }
    }

    $scopeDesc = "working tree + staged + untracked"
    if ($BaseRef -ne "") { $scopeDesc = "diff against $BaseRef" }
    elseif ($StagedOnly) { $scopeDesc = "staged changes only" }
    if ($normalizedPaths.Count -gt 0) { $scopeDesc += " (filtered to $($normalizedPaths.Count) path(s))" }
    if ($Fast) { $scopeDesc += " [FAST]" }

    Write-Section "1. WORKTREE CONTEXT"
    Write-Host "Repo   : $resolvedRepo"
    Write-Host "Branch : $branch (HEAD $headSha)"
    Write-Host "Role   : $siteHint"
    Write-Host "Scope  : $scopeDesc"
    if ($siteHint -like "STALE*") {
        Write-Host "[WARN] Running in stale D:\ownline worktree. Do NOT ship OwnLine production directly from here." -ForegroundColor Yellow
    }

    # Build optional git pathspec
    $pathSpec = @()
    if ($normalizedPaths.Count -gt 0) {
        $pathSpec = @("--") + $normalizedPaths
    }

    # 2. Collect Changed Files (read-only)
    $entries = @()
    $seen = @{}
    $ignoreNoiseRegex = '(?i)(^|/)(dist|web-dist|build|\.dart_tool|node_modules)/|android/build/|android/app/src/(main|noonping)/java/org/pjsip/pjsua2/'

    function Add-NameStatus([string[]]$Lines) {
        foreach ($line in $Lines) {
            if ($line -match '^([A-Z])\d*\s+(.+)$') {
                $st = $matches[1]
                $p = (($matches[2] -split "`t")[-1].Trim()) -replace '\\','/'
                if ($p -match $ignoreNoiseRegex) { continue }
                if (-not $seen.ContainsKey($p)) {
                    $seen[$p] = $true
                    $script:entries += [PSCustomObject]@{ Status = $st; Path = $p }
                }
            }
        }
    }

    if ($BaseRef -ne "") {
        Add-NameStatus (Invoke-GitLines (@("diff", "--name-status", $BaseRef) + $pathSpec))
    } elseif ($StagedOnly) {
        Add-NameStatus (Invoke-GitLines (@("diff", "--cached", "--name-status") + $pathSpec))
    } else {
        Add-NameStatus (Invoke-GitLines (@("diff", "--cached", "--name-status") + $pathSpec))
        Add-NameStatus (Invoke-GitLines (@("diff", "--name-status") + $pathSpec))
        $untracked = Invoke-GitLines (@("ls-files", "--others", "--exclude-standard") + $pathSpec)
        foreach ($u in $untracked) {
            $p = $u.Trim() -replace '\\','/'
            if ($p -eq "" -or ($p -match $ignoreNoiseRegex)) { continue }
            if (-not $seen.ContainsKey($p)) {
                $seen[$p] = $true
                $entries += [PSCustomObject]@{ Status = "?"; Path = $p }
            }
        }
    }

    Write-Section "2. CHANGED FILES ($($entries.Count), generated/build artifacts excluded)"
    if ($entries.Count -eq 0) {
        Write-Host "No matching changes detected."
        if ($BaseRef -eq "" -and -not $StagedOnly) {
            Write-Host "Tip: use -BaseRef HEAD~1 to review last commit, or -Paths <file1>,<file2> to scope review."
        }
        exit 0
    }
    $maxList = 25
    foreach ($e in ($entries | Select-Object -First $maxList)) {
        Write-Host ("  [{0}] {1}" -f $e.Status, $e.Path)
    }
    if ($entries.Count -gt $maxList) {
        Write-Host "  ... and $($entries.Count - $maxList) more files (tip: use -Paths or -StagedOnly to scope a single task)" -ForegroundColor DarkGray
    }

    # Estimate diff size & collect added lines (tracked + untracked text files)
    $diffText = @()
    if ($BaseRef -ne "") {
        $diffText = Invoke-GitLines (@("diff", "-U0", $BaseRef) + $pathSpec)
    } elseif ($StagedOnly) {
        $diffText = Invoke-GitLines (@("diff", "--cached", "-U0") + $pathSpec)
    } else {
        $diffText = (Invoke-GitLines (@("diff", "--cached", "-U0") + $pathSpec)) + (Invoke-GitLines (@("diff", "-U0") + $pathSpec))
    }

    $addedLines = New-Object System.Collections.Generic.List[object]
    $currentDiffFile = ""
    $trackedAddedCount = 0
    foreach ($line in $diffText) {
        if ($line -match '^\+\+\+ b/(.+)$') {
            $currentDiffFile = $matches[1].Trim()
        } elseif ($line -match '^\+([^\+].*)$') {
            if ($currentDiffFile -match $ignoreNoiseRegex) { continue }
            $trackedAddedCount++
            $addedLines.Add([PSCustomObject]@{ File = $currentDiffFile; Text = $matches[1] })
        }
    }

    $textScanExtRegex = '(?i)\.(ts|tsx|js|jsx|mjs|cjs|dart|kt|java|xml|html|css|scss|frag|json|md|sql|sh|ps1|yml|yaml|txt)$'
    $lockFileRegex = '(?i)(^|/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|pubspec\.lock|.*\.lock)$'
    $untrackedAddedCount = 0
    $untrackedContents = @{}

    foreach ($e in ($entries | Where-Object { $_.Status -eq '?' })) {
        $p = $e.Path
        if ($p -match $lockFileRegex) { continue }
        if ($p -notmatch $textScanExtRegex) { continue }
        $full = Join-Path $resolvedRepo $p
        if ((Test-Path $full) -and ((Get-Item $full).Length -lt 524288)) {
            $raw = Get-Content -Raw -Encoding UTF8 $full -ErrorAction SilentlyContinue
            if ($null -ne $raw) {
                $untrackedContents[$p] = $raw
                $lineCount = ($raw -split "`r?`n").Count
                $untrackedAddedCount += $lineCount
            }
        }
    }

    $totalAddedCount = $trackedAddedCount + $untrackedAddedCount
    Write-Host "Approx added lines: $totalAddedCount (tracked diff: $trackedAddedCount, untracked text files: $untrackedAddedCount)"
    if ($totalAddedCount -gt 600) {
        Write-Host "[WARN] Large diff ($totalAddedCount+ lines). Consider scoping with -Paths / -StagedOnly or running Deep review mode." -ForegroundColor Yellow
    }

    # 3. Static Red-Line Checks
    $blockers = New-Object System.Collections.Generic.List[string]
    $warnings = New-Object System.Collections.Generic.List[string]

    # Immutable baselines across ALL apps/* plus isolated directories
    $hardImmutableRegex = '(?i)^(apps/[^/]+/(src/vendor/|public/|catalog/|.*upstream-lock\.json$)|output/|tmp/|webhook-lab/|oneoff-sms/|ccam/)'
    $deployPathRegex = '(?i)^deploy/'

    # Live secrets: Stripe live, private keys, AWS AKIA, Tencent Cloud AKID, DeepSeek/OpenAI sk-, remote Postgres DSN
    $liveSecretRegex = '(sk_live_[0-9a-zA-Z]{16,}|rk_live_[0-9a-zA-Z]{16,}|-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----|AKIA[0-9A-Z]{16}|AKID[0-9a-zA-Z]{24,}|sk-proj-[0-9a-zA-Z_\-]{20,}|\bsk-[a-f0-9]{32,}\b|postgres(?:ql)?://[^:\s/]+:(?!postgres@|password@|test@|example@|\$|%)[A-Za-z0-9_!@#%^&*()\-+=]{8,}@(?!127\.0\.0\.1|localhost))'
    $testSecretRegex = '(sk_test_[0-9a-zA-Z]{16,}|whsec_[0-9a-zA-Z]{16,})'

    # Forbidden compliance claims (CN via ASCII Unicode escapes + EN equivalents, 100% PS 5.1 safe)
    $complianceRegex = "(?i)(\bE2EE\b|\u7aef\u5230\u7aef\u52a0\u5bc6|end[- ]to[- ]end\s+encrypt(?:ed|ion)?|OTP\s*\u96f6\u6cc4[\u9732\u6f0f]|\u96f6\u6cc4[\u9732\u6f0f]|zero[- ]leak(?:\s+OTP)?|AI\s*\u65e0\u9650\u6b21|\u65e0\u9650\u6b21\s*AI|\bunlimited\s+AI\b|\bAI\s+unlimited\b)"
    $skipComplianceRegex = '(?i)(^|/)(AGENTS|REVIEW|CLAUDE)\.md$|^docs/(STATE\.md|review-evals\.md|noonping-code-review|handoff/|daily/|archive/)|^scripts/(check|pre-review-gate)\.ps1$|^\.agents/skills/'
    $complianceExtRegex = '(?i)\.(ts|tsx|js|jsx|dart|kt|java|xml|html|json|md)$'

    $sharedGuardRegex = '(?i)(guard_pc_connection|guard_resource_binding|guard_provider_scope|guard_once_order|orders_product_shape|ALTER\s+TABLE\s+[^\r\n;]*\bshops\b)'
    $destructiveDdlRegex = '(?i)\b(DROP\s+COLUMN|DROP\s+TABLE|RENAME\s+COLUMN|ALTER\s+COLUMN\s+[^\r\n;]*\bSET\s+NOT\s+NULL)\b'

    # Lazy-load cross-worktree migrations only if any migration file is touched
    $hasAnyMigration = (@($entries | Where-Object { $_.Path -match '(?i)^services/core/db/migrations/.*\.sql$' }).Count -gt 0)
    $allWtMigrations = @()
    $normCurrentRepo = Normalize-WinPath $resolvedRepo
    $otherWtMaxMig = 0
    $globalMaxMig = 0
    if ($hasAnyMigration) {
        $allWtMigrations = @(Get-AllWorktreeMigrations)
        foreach ($m in $allWtMigrations) {
            if ($m.Number -gt $globalMaxMig) { $globalMaxMig = $m.Number }
            if ($m.NormRepo -ne $normCurrentRepo -and $m.Number -gt $otherWtMaxMig) {
                $otherWtMaxMig = $m.Number
            }
        }
    }

    foreach ($e in $entries) {
        $p = $e.Path
        if ($p -match $hardImmutableRegex) {
            $blockers.Add("Immutable/isolated path touched: [$($e.Status)] $p")
        }
        if ($p -match $deployPathRegex) {
            $warnings.Add("Protected deploy/release script touched (requires explicit authorization & HIGH-risk audit): [$($e.Status)] $p")
        }
        if ($p -match '(?i)(^|/)\.env($|\.)' -and $p -notmatch '(?i)\.(example|sample|template)$') {
            $blockers.Add("Real .env file touched/untracked: $p")
        }
        if ($p -match '(?i)\.(jks|keystore|p12|pfx)$|(^|/)[^/]*key\.properties$') {
            $blockers.Add("Signing keystore or key.properties touched/untracked: $p")
        }
        if ($p -match '(?i)^services/core/db/migrations/([^/]+\.sql)$') {
            $migName = $matches[1]
            if ($e.Status -in @('M','D','R')) {
                $blockers.Add("Existing DB migration modified/deleted (forbidden): [$($e.Status)] $p")
            } elseif ($migName -match '^(\d+)_') {
                $migNum = [int]$matches[1]
                if ($migNum -eq 27) {
                    $blockers.Add("New DB migration uses forbidden gap number 027: $p")
                } else {
                    $collisions = @($allWtMigrations | Where-Object {
                        $_.Number -eq $migNum -and (($_.NormRepo -ne $normCurrentRepo) -or ($_.FileName -ne $migName))
                    })
                    if ($collisions.Count -gt 0) {
                        $c = $collisions[0]
                        $blockers.Add("DB migration number collision ($migNum): $p conflicts with $($c.RepoPath)\...\migrations\$($c.FileName) (global max=$globalMaxMig, next must be $($globalMaxMig + 1))")
                    } elseif ($otherWtMaxMig -gt 0 -and $migNum -le $otherWtMaxMig) {
                        $blockers.Add("DB migration $p ($migNum) is <= another worktree's max ($otherWtMaxMig); new migration must be max across ALL worktrees + 1 (next=$($globalMaxMig + 1))")
                    } else {
                        $warnings.Add("New DB migration ($p): cross-worktree max verified (global max=$globalMaxMig, other worktrees max=$otherWtMaxMig). Confirm Expand-Contract backward compatibility so live release can roll back.")
                    }
                }
            } else {
                $warnings.Add("New DB migration ($p) does not start with numeric prefix.")
            }
        }
    }

    # Scan tracked added lines
    foreach ($al in $addedLines) {
        if ($al.File -match $lockFileRegex) { continue }
        if ($al.File -match '(?i)^scripts/(check|pre-review-gate)\.ps1$') { continue }
        if ($al.Text -match $liveSecretRegex) {
            $blockers.Add("Potential live secret/private key/DSN in added line of $($al.File)")
        } elseif ($al.Text -match $testSecretRegex) {
            if ($al.File -match '(?i)(/itest/|mock|fixture)') {
                $warnings.Add("Test/webhook key literal in fixture $($al.File): verify it is a fake mock value")
            } else {
                $blockers.Add("Potential Stripe test/webhook secret hardcoded in $($al.File)")
            }
        }
        $skipComplianceFile = ($al.File -match $skipComplianceRegex)
        if (-not $skipComplianceFile -and $al.File -match $complianceExtRegex) {
            if ($al.Text -match $complianceRegex) {
                $blockers.Add("Forbidden compliance phrase detected in $($al.File)")
            }
        }
        if ($al.File -match '(?i)^services/core/db/migrations/.*\.sql$') {
            if ($al.Text -match $sharedGuardRegex) {
                $warnings.Add("Shared guard/shops constraint touched in $($al.File): confirm BOTH 'ownline' and 'duplex' branches are preserved.")
            }
            if ($al.Text -match $destructiveDdlRegex) {
                $warnings.Add("Potentially non-backward-compatible DDL in $($al.File): confirm live online code will not break on rollback (Expand-Contract).")
            }
        }
    }

    # Scan untracked text files (secrets, compliance, AND new migration guards/DDL!)
    foreach ($p in $untrackedContents.Keys) {
        if ($p -match '(?i)^scripts/(check|pre-review-gate)\.ps1$') { continue }
        $content = $untrackedContents[$p]
        if ($content -match $liveSecretRegex) {
            $blockers.Add("Potential live secret/private key/DSN in untracked file $p")
        } elseif ($content -match $testSecretRegex) {
            if ($p -match '(?i)(/itest/|mock|fixture)') {
                $warnings.Add("Test/webhook key literal in untracked fixture $p (verify fake mock value)")
            } else {
                $blockers.Add("Potential Stripe test/webhook secret hardcoded in untracked file $p")
            }
        }
        $skipComplianceFile = ($p -match $skipComplianceRegex)
        if (-not $skipComplianceFile -and $p -match $complianceExtRegex) {
            if ($content -match $complianceRegex) {
                $blockers.Add("Forbidden compliance phrase in untracked file $p")
            }
        }
        if ($p -match '(?i)^services/core/db/migrations/.*\.sql$') {
            if ($content -match $sharedGuardRegex) {
                $warnings.Add("Shared guard/shops constraint touched in untracked migration $($p): confirm BOTH 'ownline' and 'duplex' branches are preserved.")
            }
            if ($content -match $destructiveDdlRegex) {
                $warnings.Add("Potentially non-backward-compatible DDL in untracked migration $($p): confirm live online code will not break on rollback (Expand-Contract).")
            }
        }
    }

    Write-Section "3. STATIC RED-LINE SCAN"
    if ($blockers.Count -eq 0) {
        Write-Host "BLOCKERS : 0 (clean)" -ForegroundColor Green
    } else {
        Write-Host "BLOCKERS : $($blockers.Count)" -ForegroundColor Red
        foreach ($b in ($blockers | Select-Object -Unique)) {
            Write-Host "  [BLOCK] $b" -ForegroundColor Red
        }
    }
    if ($warnings.Count -gt 0) {
        foreach ($w in ($warnings | Select-Object -Unique)) {
            Write-Host "  [WARN]  $w" -ForegroundColor Yellow
        }
    }

    # 4. Automatic Risk Tier Classification (path-anchored; pure docs/styles stay LOW)
    $pureLowRegex = '(?i)(^(docs/|README\.md$|REVIEW\.md$|AGENTS\.md$|CLAUDE\.md$)|\.md$|\.(css|scss|frag|glsl|png|jpg|jpeg|webp|svg|ico)$)'
    $highRegex = '(?i)(^services/core/src/payment/|^services/core/src/pc/|^services/core/src/providers/|^services/core/db/migrations/|^services/core/src/(database|runtime-database|password-recovery|turnstile|tencent-ses|registration-email|business-throttler)\.ts$|^services/core/src/duplex/(outbound|voice|team|official-team)\.ts$|^services/core/src/ownline/(admin|admin-controller|recharge|recharge-controller|funding|shop-payments|term-pricing|ordering|otp-checkout|holds|pc-webhooks|delivery|maintenance)\.ts$|^services/core/src/.*(wallet|settlement|refund|auth|guard|webhook).*\.ts$|^apps/ownline_app/lib/(core/api|core/models|ui/update_sheet|ui/topup_page|duplex/voice_engine|duplex/dx_api|duplex/updater)\.dart$|^apps/ownline_app/lib/.*(auth|login).*\.dart$|^apps/ownline_app/android/(app/src/(main|noonping)/kotlin/|app/build\.gradle|app/src/main/AndroidManifest\.xml|app/proguard-)|^apps/ownline-web/src/ownline/(public/(Legal|NoonPingLegal)|payment/|admin/AdminRecharges)\.tsx$|^apps/ownline-web/src/(linepool|ownline)/auth/AuthPage\.tsx$|^apps/ownline-web/src/ownline/Turnstile\.tsx$|^\.github/|^deploy/)'
    $medRegex = '(?i)(^packages/(contracts|storefront-sdk)/|^services/core/(src|scripts/itest)/|^apps/ownline-web/src/|^apps/duplex-web/src/|^apps/ownline_app/(lib/|pubspec\.yaml$)|^apps/ownline-mobile/src/)'

    $highFiles = @()
    $medFiles = @()
    foreach ($e in $entries) {
        $p = $e.Path
        if ($p -match $pureLowRegex) {
            continue
        }
        if ($p -match $highRegex) {
            $highFiles += $p
        } elseif ($p -match $medRegex) {
            $medFiles += $p
        }
    }

    $tier = "LOW"
    if ($highFiles.Count -gt 0) {
        $tier = "HIGH"
    } elseif ($medFiles.Count -gt 0) {
        $tier = "MEDIUM"
    }

    Write-Section "4. RISK CLASSIFICATION"
    $tierColor = if ($tier -eq "HIGH") { "Red" } elseif ($tier -eq "MEDIUM") { "Yellow" } else { "Green" }
    Write-Host "Risk Tier : $tier" -ForegroundColor $tierColor
    if ($highFiles.Count -gt 0) {
        Write-Host "Triggered HIGH by ($($highFiles.Count) files):"
        foreach ($hf in ($highFiles | Select-Object -First 15)) { Write-Host "  - $hf" }
        if ($highFiles.Count -gt 15) { Write-Host "  ... and $($highFiles.Count - 15) more" -ForegroundColor DarkGray }
        Write-Host "Required Review: Pass A (Deep Functional) + Pass B (Dedicated Security) + Pass C (Verifier if Important>=1) + Human read & rollback plan."
    } elseif ($medFiles.Count -gt 0) {
        Write-Host "Triggered MEDIUM by ($($medFiles.Count) files):"
        foreach ($mf in ($medFiles | Select-Object -First 15)) { Write-Host "  - $mf" }
        if ($medFiles.Count -gt 15) { Write-Host "  ... and $($medFiles.Count - 15) more" -ForegroundColor DarkGray }
        Write-Host "Required Review: Pass A (Standard Functional) + Targeted Security (if API/state/DB) + Human proof check."
    } else {
        Write-Host "Required Review: Quick Pass A + Green deterministic checks."
    }

    # 5. Allowed Deterministic Verification Plan (strictly NO npm test / flutter test)
    $rootPkgPath = Join-Path $resolvedRepo "package.json"
    $rootScripts = @{}
    if (Test-Path $rootPkgPath) {
        try {
            $pkgObj = Get-Content -Raw -Encoding UTF8 $rootPkgPath | ConvertFrom-Json
            foreach ($prop in $pkgObj.scripts.PSObject.Properties) {
                $rootScripts[$prop.Name] = $prop.Value
            }
        } catch {}
    }

    $checks = New-Object System.Collections.Generic.List[object]
    $hasContracts = @($entries | Where-Object { $_.Path -like "packages/contracts/*" }).Count -gt 0
    $hasSdk       = @($entries | Where-Object { $_.Path -like "packages/storefront-sdk/*" }).Count -gt 0
    $hasCore      = @($entries | Where-Object { $_.Path -like "services/core/*" }).Count -gt 0
    $hasWeb       = @($entries | Where-Object { $_.Path -like "apps/ownline-web/*" }).Count -gt 0
    $hasDuplexWeb = @($entries | Where-Object { $_.Path -like "apps/duplex-web/*" }).Count -gt 0
    $hasFlutter   = @($entries | Where-Object { $_.Path -like "apps/ownline_app/*" }).Count -gt 0
    $hasExpo      = @($entries | Where-Object { $_.Path -like "apps/ownline-mobile/*" }).Count -gt 0

    if ($hasContracts) {
        if ($rootScripts.ContainsKey("contracts:build")) {
            $checks.Add([PSCustomObject]@{ Label = "contracts:build"; Cwd = $resolvedRepo; Cmd = "npm run contracts:build"; Env = @{} })
        }
        if ($rootScripts.ContainsKey("contracts:typecheck")) {
            $checks.Add([PSCustomObject]@{ Label = "contracts:typecheck"; Cwd = $resolvedRepo; Cmd = "npm run contracts:typecheck"; Env = @{} })
        }
    }
    if ($hasSdk) {
        if ($rootScripts.ContainsKey("sdk:build")) {
            $checks.Add([PSCustomObject]@{ Label = "sdk:build"; Cwd = $resolvedRepo; Cmd = "npm run sdk:build"; Env = @{} })
        }
        if ($rootScripts.ContainsKey("sdk:typecheck")) {
            $checks.Add([PSCustomObject]@{ Label = "sdk:typecheck"; Cwd = $resolvedRepo; Cmd = "npm run sdk:typecheck"; Env = @{} })
        }
    }
    if ($hasCore) {
        if ($rootScripts.ContainsKey("api:typecheck")) {
            $checks.Add([PSCustomObject]@{ Label = "api:typecheck"; Cwd = $resolvedRepo; Cmd = "npm run api:typecheck"; Env = @{} })
        }
        if (-not $Fast -and $rootScripts.ContainsKey("api:build")) {
            $checks.Add([PSCustomObject]@{ Label = "api:build"; Cwd = $resolvedRepo; Cmd = "npm run api:build"; Env = @{} })
        }
    }
    if ($hasWeb) {
        # Note: ownline:web:typecheck already runs verify:upstream + vite build + tsc --noEmit via pretypecheck
        $checks.Add([PSCustomObject]@{ Label = "ownline-web verify:catalog-upstream"; Cwd = $resolvedRepo; Cmd = "npm run verify:catalog-upstream --workspace @ownline/ui-react"; Env = @{} })
        if ($rootScripts.ContainsKey("ownline:web:typecheck")) {
            $checks.Add([PSCustomObject]@{ Label = "ownline:web:typecheck (includes verify:upstream)"; Cwd = $resolvedRepo; Cmd = "npm run ownline:web:typecheck"; Env = @{} })
        }
        if (-not $Fast -and $rootScripts.ContainsKey("ownline:web:build")) {
            if ($isDuplex) {
                $checks.Add([PSCustomObject]@{ Label = "NoonPing web build (VITE_SITE=duplex)"; Cwd = $resolvedRepo; Cmd = "npm run ownline:web:build"; Env = @{ VITE_SITE = "duplex" } })
            } elseif ($isPlatformMain) {
                $checks.Add([PSCustomObject]@{ Label = "ownline:web:build (GetOwnLine + SEO prerender)"; Cwd = $resolvedRepo; Cmd = "npm run ownline:web:build"; Env = @{} })
                $checks.Add([PSCustomObject]@{ Label = "NoonPing web bundle (VITE_SITE=duplex)"; Cwd = $resolvedRepo; Cmd = "npm run build:web --workspace @ownline/ui-react"; Env = @{ VITE_SITE = "duplex" } })
            } else {
                $checks.Add([PSCustomObject]@{ Label = "ownline:web:build"; Cwd = $resolvedRepo; Cmd = "npm run ownline:web:build"; Env = @{} })
            }
        }
    }
    if ($hasDuplexWeb) {
        if ($rootScripts.ContainsKey("duplex:web:typecheck")) {
            $checks.Add([PSCustomObject]@{ Label = "duplex:web:typecheck"; Cwd = $resolvedRepo; Cmd = "npm run duplex:web:typecheck"; Env = @{} })
        }
        if (-not $Fast -and $rootScripts.ContainsKey("duplex:web:build")) {
            $checks.Add([PSCustomObject]@{ Label = "duplex:web:build"; Cwd = $resolvedRepo; Cmd = "npm run duplex:web:build"; Env = @{} })
        }
    }
    if ($hasFlutter) {
        $flutterDir = Join-Path $resolvedRepo "apps\ownline_app"
        $checks.Add([PSCustomObject]@{ Label = "flutter analyze (no flutter test)"; Cwd = $flutterDir; Cmd = "flutter analyze"; Env = @{} })
    }
    if ($hasExpo) {
        $expoDir = Join-Path $resolvedRepo "apps\ownline-mobile"
        $checks.Add([PSCustomObject]@{ Label = "ownline-mobile typecheck"; Cwd = $expoDir; Cmd = "npm run typecheck"; Env = @{} })
    }

    Write-Section "5. ALLOWED VERIFICATION COMMANDS"
    if ($checks.Count -eq 0) {
        Write-Host "No build/typecheck targets triggered (docs/config-only change)."
    } else {
        foreach ($c in $checks) {
            $envPrefix = ""
            if ($c.Env.Count -gt 0) {
                $pairs = @()
                foreach ($k in $c.Env.Keys) { $pairs += "`$env:$k='$($c.Env[$k])'" }
                $envPrefix = ($pairs -join '; ') + '; '
            }
            Write-Host ("  - [{0}] ({1}) -> {2}{3}" -f $c.Label, $c.Cwd, $envPrefix, $c.Cmd)
        }
    }

    $checkFailed = $false
    if ($RunChecks -and $checks.Count -gt 0) {
        Write-Section "6. RUNNING DETERMINISTIC CHECKS"
        foreach ($c in $checks) {
            if ($c.Cmd -like "flutter *" -and -not (Get-Command flutter -ErrorAction SilentlyContinue)) {
                Write-Host "  [SKIP] $($c.Label): 'flutter' binary not found in PATH." -ForegroundColor Yellow
                continue
            }
            Write-Host "  [RUN] $($c.Label)..." -ForegroundColor Cyan
            Push-Location $c.Cwd
            $savedEnv = @{}
            try {
                foreach ($k in $c.Env.Keys) {
                    $savedEnv[$k] = [System.Environment]::GetEnvironmentVariable($k, "Process")
                    [System.Environment]::SetEnvironmentVariable($k, $c.Env[$k], "Process")
                }
                cmd /c $c.Cmd
                if ($LASTEXITCODE -ne 0) {
                    Write-Host "  [FAIL] $($c.Label) exited with code $LASTEXITCODE" -ForegroundColor Red
                    $checkFailed = $true
                } else {
                    Write-Host "  [PASS] $($c.Label)" -ForegroundColor Green
                }
            } finally {
                foreach ($k in $savedEnv.Keys) {
                    [System.Environment]::SetEnvironmentVariable($k, $savedEnv[$k], "Process")
                }
                Pop-Location
            }
        }
    }

    Write-Section "SUMMARY"
    Write-Host ("Tier={0} | Files={1} | AddedLines={2} | Blockers={3} | Warnings={4} | ChecksRan={5} | Fast={6}" -f $tier, $entries.Count, $totalAddedCount, $blockers.Count, $warnings.Count, [bool]$RunChecks, [bool]$Fast)
    if ($blockers.Count -gt 0 -or $checkFailed) {
        exit 2
    }
    exit 0
} finally {
    Pop-Location
}
