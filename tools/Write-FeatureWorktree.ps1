# Создаёт git-worktree для субагента: ветка feature/<name> из main.
# Использование: .\tools\Write-FeatureWorktree.ps1 -Name <slug>
param(
    [Parameter(Mandatory = $true)]
    [string]$Name
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Path $PSScriptRoot -Parent   # tools\ -> корень репозитория
Set-Location $repo

$branch = "feature/$Name"
$existing = git branch --list $branch
if ($existing) {
    git branch -D $branch | Out-Null
}

git worktree add ".worktrees\$Name" -b $branch main | Out-Null
Write-Output ".worktrees\$Name"
