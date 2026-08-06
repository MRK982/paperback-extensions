# One-step publish.
#
#   npm run publish-repo -- <your-github-username> [repo-name]
#
# Bundles the sources, pushes the working branch, publishes the built files
# to gh-pages directly, purges the CDN, then reports which URLs are actually
# serving the new version rather than assuming the push was enough.

param(
    [Parameter(Mandatory = $true)][string]$User,
    [string]$Repo = "paperback-extensions",
    [string]$Branch = "0.8"
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

# The username is embedded deliberately. Without it, Git Credential Manager
# reuses whatever GitHub account Windows has cached - which may not be the one
# that owns this repo, and the push fails with a 403 that names the wrong user.
$remoteUrl = "https://$User@github.com/$User/$Repo.git"

Write-Host ""
Write-Host "Publishing to $remoteUrl" -ForegroundColor Cyan
Write-Host ""

$existing = git remote 2>$null
if ($existing -contains "origin") {
    git remote set-url origin $remoteUrl
    Write-Host "  origin updated"
} else {
    git remote add origin $remoteUrl
    Write-Host "  origin added"
}

# Build first, so what gets published is what the current source produces.
# The output directory is removed rather than overwritten: a partial build
# writes a shorter versioning.json over a longer one without truncating it,
# leaving two JSON documents concatenated in the same file.
Write-Host "  bundling ..."
if (Test-Path bundles) { Remove-Item bundles -Recurse -Force }
npx paperback bundle | Out-Null

# Validate rather than trust. A failed bundle still exits zero and still
# writes a versioning.json - one with "sources":[null] in it.
try {
    $manifest = Get-Content bundles/versioning.json -Raw -Encoding UTF8 | ConvertFrom-Json
} catch {
    throw "bundles/versioning.json is not valid JSON - the bundle did not complete."
}
$source = $manifest.sources | Where-Object { $_ -ne $null } | Select-Object -First 1
if (-not $source -or -not $source.version) {
    throw "The bundle produced no usable source. Nothing was published."
}
$version = $source.version
Write-Host "  built $($source.id) $version"

git add -A
if (git status --porcelain) {
    $stamp = Get-Date -Format "yyyy-MM-dd HH:mm"
    git commit -q -m "Update sources ($stamp)"
    Write-Host "  committed pending changes"
} else {
    Write-Host "  nothing new to commit"
}

Write-Host "  pushing branch $Branch ..."
# No 2>&1 here. git writes progress to stderr, and redirecting a native
# command's stderr in Windows PowerShell turns each line into an ErrorRecord,
# which fails the script on a push that actually succeeded.
git push -u origin $Branch --quiet

# Publish the built files straight to gh-pages. CI is deliberately not used
# for this: two commits landing on gh-pages seconds apart make GitHub cancel
# the in-flight Pages build, which silently strands the public URL on an old
# version while every push still reports success.
Write-Host "  publishing to gh-pages ..."
git worktree prune
if (Test-Path .ghp) { Remove-Item .ghp -Recurse -Force }
git worktree add -q .ghp gh-pages
try {
    Remove-Item ".ghp/$Branch" -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force ".ghp/$Branch" | Out-Null
    Copy-Item "bundles/*" ".ghp/$Branch/" -Recurse -Force
    # Pages runs Jekyll unless told not to; there is nothing here to render.
    if (-not (Test-Path ".ghp/.nojekyll")) { New-Item -ItemType File ".ghp/.nojekyll" | Out-Null }

    # git -C rather than Push-Location: leaving the shell's location inside
    # the worktree stops Windows from deleting it afterwards.
    git -C .ghp add -A
    if (git -C .ghp status --porcelain) {
        git -C .ghp commit -q -m "Publish ComicK $version"
        git -C .ghp push origin gh-pages --quiet
        Write-Host "  gh-pages updated"
    } else {
        Write-Host "  gh-pages already current"
    }
} finally {
    git worktree remove .ghp --force
    git worktree prune
}

# jsDelivr caches a branch ref for 12 hours, so without this the CDN keeps
# serving the previous build long after the push landed.
Write-Host "  purging CDN ..."
foreach ($f in @("versioning.json", "ComicK/source.js")) {
    try {
        Invoke-RestMethod -Uri "https://purge.jsdelivr.net/gh/$User/$Repo@gh-pages/$Branch/$f" -TimeoutSec 30 | Out-Null
    } catch {
        Write-Host "    purge failed for $f (cache will expire on its own)" -ForegroundColor DarkYellow
    }
}

$cdn   = "https://cdn.jsdelivr.net/gh/$User/$Repo@gh-pages/$Branch/"
$pages = "https://$($User.ToLower()).github.io/$Repo/$Branch/"

# Report what each URL actually serves. A push that "succeeded" tells you
# nothing about whether the public URL moved.
Write-Host ""
Write-Host "Now serving:" -ForegroundColor Cyan
foreach ($u in @($cdn, $pages)) {
    try {
        $got = (Invoke-RestMethod -Uri "$($u)versioning.json?cb=$(Get-Random)" -TimeoutSec 25).sources[0].version
        $colour = if ($got -eq $version) { "Green" } else { "Yellow" }
        Write-Host ("  {0,-9} {1}" -f $got, $u) -ForegroundColor $colour
    } catch {
        Write-Host ("  {0,-9} {1}" -f "unreachable", $u) -ForegroundColor DarkYellow
    }
}
Write-Host ""
Write-Host "Add whichever line reads $version in Paperback -> Settings -> Extensions." -ForegroundColor Cyan
Write-Host ""
