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

# Windows PowerShell turns a native command's stderr into a terminating error
# whenever ErrorActionPreference is Stop - and git writes routine notices
# there: CRLF conversion warnings, push progress, "Everything up-to-date".
# Every one of those would abort a publish that actually worked, so git is
# judged by its exit code instead.
# Deliberately not an advanced function with a param block: PowerShell would
# bind git's own switches (-A, -C, -q) as parameters of this function instead
# of passing them through. $args takes them verbatim.
function Invoke-Git {
    $gitArgs = $args
    $previous = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & git @gitArgs 2>&1 | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "git $($gitArgs -join ' ') failed (exit $LASTEXITCODE)"
        }
    } finally {
        $ErrorActionPreference = $previous
    }
}

# The username is embedded deliberately. Without it, Git Credential Manager
# reuses whatever GitHub account Windows has cached - which may not be the one
# that owns this repo, and the push fails with a 403 naming the wrong user.
$remoteUrl = "https://$User@github.com/$User/$Repo.git"

Write-Host ""
Write-Host "Publishing to $remoteUrl" -ForegroundColor Cyan
Write-Host ""

if ((git remote) -contains "origin") {
    Invoke-Git remote set-url origin $remoteUrl
    Write-Host "  origin updated"
} else {
    Invoke-Git remote add origin $remoteUrl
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

Invoke-Git add -A
if (git status --porcelain) {
    Invoke-Git commit -q -m "Update sources ($(Get-Date -Format 'yyyy-MM-dd HH:mm'))"
    Write-Host "  committed pending changes"
} else {
    Write-Host "  nothing new to commit"
}

Write-Host "  pushing branch $Branch ..."
Invoke-Git push -u origin $Branch

# Publish the built files straight to gh-pages. CI is deliberately not used
# for this: two commits landing on gh-pages seconds apart make GitHub cancel
# the in-flight Pages build, which strands the public URL on an old version
# while every push still reports success.
Write-Host "  publishing to gh-pages ..."
Invoke-Git worktree prune
if (Test-Path .ghp) { Remove-Item .ghp -Recurse -Force }
Invoke-Git worktree add -q .ghp gh-pages
try {
    Remove-Item ".ghp/$Branch" -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force ".ghp/$Branch" | Out-Null
    Copy-Item "bundles/*" ".ghp/$Branch/" -Recurse -Force
    # Pages runs Jekyll unless told not to; there is nothing here to render.
    if (-not (Test-Path ".ghp/.nojekyll")) { New-Item -ItemType File ".ghp/.nojekyll" | Out-Null }

    # git -C rather than Push-Location: leaving the shell's location inside
    # the worktree stops Windows from being able to delete it afterwards.
    Invoke-Git -C .ghp add -A
    if (git -C .ghp status --porcelain) {
        Invoke-Git -C .ghp commit -q -m "Publish ComicK $version"
        Invoke-Git -C .ghp push origin gh-pages
        Write-Host "  gh-pages updated"
    } else {
        Write-Host "  gh-pages already current"
    }
} finally {
    Invoke-Git worktree remove .ghp --force
    Invoke-Git worktree prune
}

# jsDelivr caches a branch ref for 12 hours, so without this the CDN keeps
# serving the previous build long after the push landed.
Write-Host "  purging CDN ..."
foreach ($file in @("versioning.json", "ComicK/source.js")) {
    try {
        Invoke-RestMethod -Uri "https://purge.jsdelivr.net/gh/$User/$Repo@gh-pages/$Branch/$file" -TimeoutSec 30 | Out-Null
    } catch {
        Write-Host "    purge failed for $file (cache will expire on its own)" -ForegroundColor DarkYellow
    }
}

$cdn   = "https://cdn.jsdelivr.net/gh/$User/$Repo@gh-pages/$Branch/"
$pages = "https://$($User.ToLower()).github.io/$Repo/$Branch/"

# Report what each URL actually serves. A push that "succeeded" says nothing
# about whether the public URL moved.
Write-Host ""
Write-Host "Now serving:" -ForegroundColor Cyan
foreach ($url in @($cdn, $pages)) {
    try {
        $live = (Invoke-RestMethod -Uri "$($url)versioning.json?cb=$(Get-Random)" -TimeoutSec 25).sources[0].version
        $colour = if ($live -eq $version) { "Green" } else { "Yellow" }
        Write-Host ("  {0,-12} {1}" -f $live, $url) -ForegroundColor $colour
    } catch {
        Write-Host ("  {0,-12} {1}" -f "unreachable", $url) -ForegroundColor DarkYellow
    }
}
Write-Host ""
Write-Host "Add whichever line reads $version in Paperback -> Settings -> Extensions." -ForegroundColor Cyan
Write-Host ""
