# Copies the values in .env.migration.local into GitHub secrets of the
# "db-migrate" environment, which only .github/workflows/db-migrate.yml uses.
# Run it yourself from the repo root: powershell -File ops/migrate/push-secrets.ps1
# Values go to gh through stdin and are never printed.
$ErrorActionPreference = "Stop"
$repo = "Th3Kasa/BigFatFamilyTree"
$envName = "db-migrate"
$file = Join-Path (Get-Location) ".env.migration.local"
if (-not (Test-Path $file)) { throw ".env.migration.local not found; run from the repo root." }

$names = @(
  "SUPABASE_DB_URL", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY",
  "NEON_PROD_URL", "NEON_REHEARSAL_URL",
  "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"
)

$values = @{}
foreach ($line in Get-Content $file) {
  if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$') { $values[$Matches[1]] = $Matches[2] }
}

$missing = $names | Where-Object { -not $values[$_] }
if ($missing) { throw ("Fill these in .env.migration.local first: " + ($missing -join ", ")) }

# Windows PowerShell turns a native command's stderr into a terminating error
# under "Stop", so check sign-in with errors relaxed and read the exit code.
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
foreach ($n in $names) {
  $values[$n] | gh secret set $n --repo $repo --env $envName
  if ($LASTEXITCODE -ne 0) { throw "Could not set $n (exit $LASTEXITCODE); nothing after it was set." }
  Write-Host "set $n"
}
Write-Host "Done. Secrets are in the '$envName' environment of $repo."
