# Удаляет git-worktree субагента и его ветку после успешного мерджа.
# Использование: .\tools\Remove-FeatureWorktree.ps1 -Name <slug>
param(
    [Parameter(Mandatory = $true)]
    [string]$Name
)

$ErrorActionPreference = "Stop"
$repo = $PSScriptRoot | Split-Path | Split-Path
Set-Location $repo

git worktree remove --force ".worktrees\$Name"
git branch -D "feature/$Name" | Out-Null
Write-Output "removed .worktrees\$Name"
