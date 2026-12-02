param()
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$stateFile = Join-Path $projectRoot 'karakanou-studio/var/server.json'
if (-not (Test-Path -LiteralPath $stateFile)) { Write-Host 'Aucun serveur lance par DEMARRER.cmd.'; exit 0 }
$state = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
$ownedProcess = Get-Process -Id $state.pid -ErrorAction SilentlyContinue
if ($ownedProcess) {
    $expectedExecutable = [System.IO.Path]::GetFullPath((Join-Path $projectRoot 'tools/php/php.exe'))
    $sameStart = [Math]::Abs(($ownedProcess.StartTime.ToUniversalTime() - [DateTime]::Parse($state.started).ToUniversalTime()).TotalSeconds) -lt 2
    if ($ownedProcess.Path -ne $expectedExecutable -or -not $sameStart) { throw 'Le processus ne correspond plus au serveur KarakAnnou. Aucun processus arrete.' }
    Stop-Process -Id $ownedProcess.Id
}
Remove-Item -LiteralPath $stateFile
Write-Host 'Serveur KarakAnnou arrete.'
