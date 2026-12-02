# Copies the backup secrets into the "db-backup" GitHub environment, which only
# .github/workflows/db-backup.yml uses. Values go to gh through stdin and are
# never printed.
#
#   powershell -ExecutionPolicy Bypass -File ops/backup/push-secrets.ps1 -Target rehearsal
#   powershell -ExecutionPolicy Bypass -File ops/backup/push-secrets.ps1 -Target prod
#
# NEON_BACKUP_URL comes from .env.neon.<Target>.local (app_backup role, direct
# connection, written by ops/migrate/set-role-passwords.mjs). The R2 values and
# NEON_RESTORE_URL (a throwaway Neon branch used only by the restore test) come
# from .env.migration.local; the backup bucket is bfft-backups.
param([Parameter(Mandatory = $true)][ValidateSet("rehearsal", "prod")][string]$Target)
$ErrorActionPreference = "Stop"
$repo = "Th3Kasa/BigFatFamilyTree"
$envName = "db-backup"

function Read-EnvFile([string]$path) {
  if (-not (Test-Path $path)) { throw "$path not found; run from the repo root." }
  $h = @{}
  foreach ($line in Get-Content $path) {
    if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$') { $h[$Matches[1]] = $Matches[2] }
  }
  return $h
}

$mig = Read-EnvFile (Join-Path (Get-Location) ".env.migration.local")
$neon = Read-EnvFile (Join-Path (Get-Location) ".env.neon.$Target.local")

$values = [ordered]@{
  NEON_BACKUP_URL      = $neon["NEON_BACKUP_URL"]
  R2_ACCOUNT_ID        = $mig["R2_ACCOUNT_ID"]
  R2_ACCESS_KEY_ID     = $mig["R2_ACCESS_KEY_ID"]
  R2_SECRET_ACCESS_KEY = $mig["R2_SECRET_ACCESS_KEY"]
  R2_BACKUP_BUCKET     = "bfft-backups"
  NEON_RESTORE_URL     = $mig["NEON_RESTORE_URL"]
}
$missing = $values.Keys | Where-Object { -not $values[$_] }
if ($missing) { throw ("Missing values: " + ($missing -join ", ")) }

$ErrorActionPreference = "Continue"
gh auth status 2>&1 | Out-Null
$signedIn = ($LASTEXITCODE -eq 0)
$ErrorActionPreference = "Stop"
if (-not $signedIn) {
  Write-Host "GitHub CLI is not signed in. Run:  gh auth login   then run this script again." -ForegroundColor Yellow
  exit 1
}

gh api --method PUT "repos/$repo/environments/$envName" --silent
if ($LASTEXITCODE -ne 0) { throw "Could not create the '$envName' environment (exit $LASTEXITCODE)." }
foreach ($n in $values.Keys) {
  $values[$n] | gh secret set $n --repo $repo --env $envName
  if ($LASTEXITCODE -ne 0) { throw "Could not set $n (exit $LASTEXITCODE); nothing after it was set." }
  Write-Host "set $n"
}
Write-Host "Done. Backup secrets ($Target database) are in the '$envName' environment of $repo."
