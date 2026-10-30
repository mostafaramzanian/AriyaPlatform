<#
  Ariya ERP dev-stack launcher.

  Ensures Docker Desktop + dev containers are up, kills any leftover raw
  next/nest processes, then starts the API and web dev servers under PM2.
  After the first run you can also use plain `pm2 start pm2.dev.config.js`.
#>
param (
  [switch]$NoDocker,
  [switch]$NoPm2Save
)

$ErrorActionPreference = 'Stop'

function Wait-ForDocker {
  for ($i = 0; $i -lt 30; $i++) {
    try {
      docker info *>$null
      return
    } catch {
      Start-Sleep -Seconds 2
    }
  }
  throw 'Docker daemon did not become ready in time.'
}

Write-Host "==> Ariya ERP dev launcher" -ForegroundColor Cyan

if (-not $NoDocker) {
  try {
    docker info *>$null
    Write-Host "Docker daemon is up." -ForegroundColor Green
  } catch {
    Write-Host "Docker daemon not reachable; launching Docker Desktop..." -ForegroundColor Yellow
    & 'C:\Program Files\Docker\Docker\Docker Desktop.exe'
    Wait-ForDocker
  }

  $containers = @('ariya-dev-postgres', 'ariya-dev-redis', 'ariya-dev-minio', 'ariya-dev-mailpit', 'ariya-dev-rabbitmq')
  Write-Host "==> Ensuring dev containers are running..." -ForegroundColor Cyan
  docker start @containers *>$null
} else {
  Write-Host "Skipped Docker checks." -ForegroundColor Yellow
}

Write-Host "==> Stopping leftover raw dev processes..." -ForegroundColor Cyan
Get-CimInstance Win32_Process | Where-Object {
  $_.CommandLine -like '*next dev*' -or
  $_.CommandLine -like '*nest start*' -or
  $_.CommandLine -like '*node dist/main*'
} | ForEach-Object {
  Write-Host "  killing PID $($_.ProcessId): $($_.CommandLine.Substring(0, [Math]::Min(80, $_.CommandLine.Length)))..."
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}

Write-Host "==> Starting API + Web under PM2..." -ForegroundColor Cyan
Set-Location E:\Ariya-Dev
pm2 delete ariya-api ariya-web ariya-docker-watch 2>$null
pm2 start pm2.dev.config.js

if (-not $NoPm2Save) {
  Write-Host "==> Saving PM2 process list..." -ForegroundColor Cyan
  pm2 save
  Write-Host "    Use 'pm2 resurrect' after reboot, or run 'pm2 startup' once to auto-start." -ForegroundColor DarkGray
}

Write-Host "==> Done. Logs: pm2 logs" -ForegroundColor Green
pm2 list
