# Startet die App mit einem frischen Testordner, führt optional JavaScript aus
# und speichert einen Screenshot.
#   .\test\screenshot.ps1 -Out C:\temp\shot.png [-Script "js-code"] [-DataDir C:\temp\ns-test] [-Keep]
param(
  [Parameter(Mandatory = $true)][string]$Out,
  [string]$Script = '',
  [string]$DataDir = (Join-Path $env:TEMP 'notesnippets-screenshot'),
  [switch]$Keep
)
$root = Split-Path $PSScriptRoot -Parent
if (-not $Keep -and (Test-Path $DataDir)) { Remove-Item -Recurse -Force $DataDir }
$env:NS_DATA_DIR = $DataDir
$env:NS_SCREENSHOT = $Out
$env:NS_SCRIPT = $Script
$electron = Join-Path $root 'node_modules\electron\dist\electron.exe'
& $electron $root 2>&1 | ForEach-Object { "$_" }
Remove-Item Env:NS_DATA_DIR, Env:NS_SCREENSHOT, Env:NS_SCRIPT -ErrorAction SilentlyContinue
