# One-step publish to GitHub Pages.
#
#   npm run publish-repo -- <your-github-username> [repo-name]
#
# First run: creates the remote, pushes branch 0.8, and CI publishes to
# gh-pages. Later runs: commits any changes and pushes again.

param(
    [Parameter(Mandatory = $true)][string]$User,
    [string]$Repo = "paperback-extensions"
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

# Point origin at the requested repo, creating or updating as needed.
$existing = git remote 2>$null
if ($existing -contains "origin") {
    git remote set-url origin $remoteUrl
    Write-Host "  origin updated"
} else {
    git remote add origin $remoteUrl
    Write-Host "  origin added"
}

# Commit anything outstanding so the push is never a no-op surprise.
git add -A
$dirty = git status --porcelain
if ($dirty) {
    $stamp = Get-Date -Format "yyyy-MM-dd HH:mm"
    git commit -q -m "Update sources ($stamp)"
    Write-Host "  committed pending changes"
} else {
    Write-Host "  nothing new to commit"
}

Write-Host "  pushing branch 0.8 ..."
git push -u origin 0.8

Write-Host ""
Write-Host "Pushed." -ForegroundColor Green
Write-Host ""
Write-Host "One-time setup, if you have not done it yet:" -ForegroundColor Yellow
Write-Host "  1. https://github.com/$User/$Repo/settings/pages"
Write-Host "     Source = 'Deploy from a branch', Branch = gh-pages, Folder = / (root)"
Write-Host "  2. Wait for the green tick at https://github.com/$User/$Repo/actions"
Write-Host ""
Write-Host "Then add this in Paperback (Settings -> Extensions -> add repository):" -ForegroundColor Cyan
Write-Host "  https://$User.github.io/$Repo/0.8/"
Write-Host ""
