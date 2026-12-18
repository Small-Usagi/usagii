<#
.SYNOPSIS
  Pillar 5 Windows 11 Honest Process-Tree RAM & Browser CDP Verification Helper.
.DESCRIPTION
  Samples total `Working Set - Private` across `usagii.exe` (or `uraura.exe`), `bun.exe` /
  `usagii-engine.exe`, and all child `msedgewebview2.exe` processes in 3 states:
    (a) Idle
    (b) Active (preview pane + streaming chat)
    (c) Minimized for 10 seconds
  Also optionally verifies `agent-browser --cdp <port>` attachment against the isolated preview port.
#>
param(
  [string]$StateLabel = "Idle",
  [int]$CdpPort = 0
)

$ErrorActionPreference = "SilentlyContinue"
$targetNames = @("usagii", "uraura", "usagii-engine", "bun", "msedgewebview2")

$samples = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process |
  Where-Object {
    $name = $_.Name -replace "#\d+$", ""
    $targetNames -contains $name.ToLowerInvariant()
  }

$byGroup = @{}
$totalBytes = [int64]0

foreach ($s in $samples) {
  $group = ($s.Name -replace "#\d+$", "").ToLowerInvariant()
  $wsPrivate = [int64]$s.WorkingSetPrivate
  if (-not $byGroup.ContainsKey($group)) {
    $byGroup[$group] = @{ Count = 0; Bytes = [int64]0 }
  }
  $byGroup[$group].Count += 1
  $byGroup[$group].Bytes += $wsPrivate
  $totalBytes += $wsPrivate
}

Write-Host "=== Process-Tree Working Set - Private [$StateLabel] ===" -ForegroundColor Cyan
foreach ($k in ($byGroup.Keys | Sort-Object)) {
  $mib = [math]::Round($byGroup[$k].Bytes / 1MB, 2)
  Write-Host ("  {0,-18} count={1,-3} private_ws={2,8:N2} MiB" -f $k, $byGroup[$k].Count, $mib)
}
Write-Host ("  TOTAL PRIVATE WS: {0:N2} MiB" -f ([math]::Round($totalBytes / 1MB, 2))) -ForegroundColor Green

if ($CdpPort -gt 0) {
  Write-Host "`n--- Checking isolated preview CDP port $CdpPort ---" -ForegroundColor Cyan
  try {
    $targets = Invoke-RestMethod -Uri "http://127.0.0.1:$CdpPort/json/list" -TimeoutSec 3
    Write-Host "  CDP targets discovered: $($targets.Count)"
    if (Get-Command agent-browser -ErrorAction SilentlyContinue) {
      Write-Host "  Running: agent-browser --cdp $CdpPort --pin-tab snapshot"
      & agent-browser --cdp $CdpPort --pin-tab snapshot | Select-Object -First 10
    } else {
      Write-Host "  agent-browser not found on PATH (install via npm/bunx vercel-labs/agent-browser)."
    }
  } catch {
    Write-Host "  CDP port $CdpPort unreachable: $_" -ForegroundColor Yellow
  }
}
