# Benchmark a strategy file N times and append one row per run to results.csv.
# Usage: .\bench.ps1 chase2.js 3            (opening book on)
#        .\bench.ps1 chase2.js 3 -NoOpening (play without prior map knowledge)
# The version column is `git describe`, so commit/tag before benchmarking;
# a "-dirty" suffix means the run used uncommitted code.
# seconds = from script start (includes page load); play_seconds = from the
# game's first frame (excludes page load). play_seconds is blank for strategies
# that don't print it (chase.js v1).
param(
    [Parameter(Mandatory)][string]$Strategy,
    [int]$Runs = 3,
    [switch]$NoOpening
)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force logs | Out-Null
$version = (git describe --tags --always --dirty 2>$null)
if (-not $version) { $version = 'unversioned' }
$opening = if ($NoOpening) { 'off' } else { 'on' }
$env:OPENING = $opening
if (-not (Test-Path results.csv)) {
    'date,version,strategy,opening,run,seconds,play_seconds,completed,misses,stucks' | Out-File results.csv -Encoding utf8
}

foreach ($i in 1..$Runs) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $log = "logs\$([IO.Path]::GetFileNameWithoutExtension($Strategy))-$stamp.log"
    node $Strategy *> $log
    $text = Get-Content $log
    $end = $text | Select-String '\[chase ([\d.]+)s\] (COMPLETED|STOPPED)(?: play=([\d.]+)s)?' | Select-Object -Last 1
    $secs = if ($end) { $end.Matches[0].Groups[1].Value } else { '' }
    $play = if ($end) { $end.Matches[0].Groups[3].Value } else { '' }
    $done = [bool]($end -and $end.Matches[0].Groups[2].Value -eq 'COMPLETED')
    $misses = ($text | Select-String '\] MISS ').Count
    $stucks = ($text | Select-String '\] STUCK ').Count
    "$(Get-Date -Format s),$version,$Strategy,$opening,$i,$secs,$play,$done,$misses,$stucks" | Out-File results.csv -Append -Encoding utf8
    "run $i/$Runs  $version  $Strategy  opening=$opening  total=${secs}s  play=${play}s  completed=$done  misses=$misses  stucks=$stucks  ($log)"
}
