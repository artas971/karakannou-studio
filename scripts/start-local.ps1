param([int]$Port = 8000, [switch]$NoBrowser, [switch]$Lan)
$ErrorActionPreference = 'Stop'
if ($Port -lt 1024 -or $Port -gt 65535) { throw 'Choisissez un port entre 1024 et 65535.' }
$projectRoot = Split-Path -Parent $PSScriptRoot
$appDirectory = Join-Path $projectRoot 'karakanou-studio'
$runtimePath = Join-Path $projectRoot 'tools/php'
$phpBinary = Join-Path $runtimePath 'php.exe'
$stateFile = Join-Path $appDirectory 'var/server.json'
$localUrl = "http://127.0.0.1:$Port"

function Sync-PortablePhpIni {
    param([string]$PhpDir)
    $iniPath = Join-Path $PhpDir 'php.ini'
    $extDir = (Join-Path $PhpDir 'ext').Replace('\', '/')
    $certFile = (Join-Path $PhpDir 'cacert.pem').Replace('\', '/')
    $needsWrite = -not (Test-Path -LiteralPath $iniPath)
    if (-not $needsWrite) {
        $existing = Get-Content -LiteralPath $iniPath -Raw -ErrorAction SilentlyContinue
        if ($existing -notlike "*extension_dir=`"$extDir`"*" -or $existing -notlike "*opcache.enable=0*" -or $existing -notlike "*upload_max_filesize=512M*" -or $existing -notlike "*max_execution_time=600*") { $needsWrite = $true }
    }
    if ($needsWrite) {
        $iniContent = @"
[PHP]
engine=On
short_open_tag=Off
expose_php=Off
max_execution_time=600
memory_limit=1024M
error_reporting=E_ALL
display_errors=Off
display_startup_errors=Off
log_errors=On
default_charset="UTF-8"
date.timezone="Europe/Paris"
extension_dir="$extDir"
extension=curl
extension=fileinfo
extension=intl
extension=mbstring
extension=openssl
extension=pdo_sqlite
extension=sqlite3
extension=pdo_mysql
extension=sodium
extension=zip
curl.cainfo="$certFile"
openssl.cafile="$certFile"
session.use_strict_mode=1
session.use_only_cookies=1
session.cookie_httponly=1
session.cookie_samesite=Lax
post_max_size=520M
upload_max_filesize=512M
opcache.enable=0
opcache.enable_cli=0
"@
        [System.IO.File]::WriteAllText($iniPath, $iniContent, (New-Object System.Text.UTF8Encoding($false)))
    }
}

if (-not (Test-Path -LiteralPath $phpBinary) -or -not (Test-Path -LiteralPath (Join-Path $appDirectory 'vendor/autoload.php'))) {
    & (Join-Path $projectRoot 'INSTALLER.ps1')
} else {
    Sync-PortablePhpIni -PhpDir $runtimePath
    $envLocal = Join-Path $appDirectory '.env.local'
    $dbFile = Join-Path $appDirectory 'var/karakanou.sqlite'
    if (-not (Test-Path -LiteralPath $envLocal) -or -not (Test-Path -LiteralPath $dbFile)) {
        Write-Host 'Initialisation locale de KarakAnnou (premiere execution)...' -ForegroundColor Cyan
        Push-Location $appDirectory
        try {
            & $phpBinary (Join-Path $projectRoot 'scripts/bootstrap-local.php')
            if ($LASTEXITCODE -ne 0) { throw 'Configuration locale interrompue.' }
            & $phpBinary bin/console cache:clear --no-interaction
            if ($LASTEXITCODE -ne 0) { throw 'Nettoyage du cache interrompu.' }
            & $phpBinary bin/console app:setup --demo --no-interaction
            if ($LASTEXITCODE -ne 0) { throw 'Initialisation de la base interrompue.' }
        } finally { Pop-Location }
    }
}
function Get-LocalLanIp {
    try {
        $ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
            Where-Object {
                $_.IPAddress -match '^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)' -and
                $_.InterfaceAlias -notmatch 'vEthernet|Loopback|VirtualBox|VMware|WSL|Docker' -and
                $_.AddressState -eq 'Preferred'
            } |
            Sort-Object InterfaceMetric |
            Select-Object -ExpandProperty IPAddress
        if ($ips) { return ($ips | Select-Object -First 1) }
    } catch { }
    try {
        $fallback = [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
            Where-Object { $_.AddressFamily -eq 'InterNetwork' -and $_.ToString() -match '^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)' } |
            Select-Object -First 1
        if ($fallback) { return $fallback.ToString() }
    } catch { }
    return ''
}
function Test-Studio {
    try {
        $reply = Invoke-RestMethod -Uri "$localUrl/sante" -TimeoutSec 2
        return $reply.app -eq 'karakanou-studio'
    } catch { return $false }
}
$lanIp = if ($Lan) { Get-LocalLanIp } else { '' }
if ($Lan -and (Test-Path -LiteralPath $stateFile)) {
    $savedState = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
    if (-not $savedState.lan) {
        Write-Host 'Redemarrage du studio en mode Soiree Locale Wi-Fi...' -ForegroundColor Yellow
        & (Join-Path $PSScriptRoot 'stop-local.ps1')
    }
}
if (-not (Test-Studio)) {
    if (Test-Path -LiteralPath $stateFile) {
        $savedState = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
        $savedProcess = Get-Process -Id $savedState.pid -ErrorAction SilentlyContinue
        if ($savedProcess -and $savedProcess.Path -eq $phpBinary -and [Math]::Abs(($savedProcess.StartTime.ToUniversalTime() - [DateTime]::Parse($savedState.started).ToUniversalTime()).TotalSeconds) -lt 2) {
            throw "Un serveur KarakAnnou est deja gere sur le port $($savedState.port). Lancez ARRETER.cmd avant de changer de port."
        }
    }
    $bindHost = if ($Lan) { '0.0.0.0' } else { '127.0.0.1' }
    $bindAddress = if ($Lan) { [System.Net.IPAddress]::Any } else { [System.Net.IPAddress]::Loopback }
    $listener = New-Object System.Net.Sockets.TcpListener($bindAddress, $Port)
    try { $listener.Start() } catch { throw "Le port $Port est occupe par une autre application. Essayez -Port 8001." } finally { $listener.Stop() }
    if ($Lan -and $lanIp) { $env:KARAKANOU_LAN_IP = $lanIp } else { Remove-Item Env:KARAKANOU_LAN_IP -ErrorAction SilentlyContinue }
    $process = Start-Process -FilePath $phpBinary -ArgumentList @('-S', "${bindHost}:${Port}", '-t', 'public', 'router.php') -WorkingDirectory $appDirectory -WindowStyle Hidden -RedirectStandardOutput (Join-Path $appDirectory 'var/server.out.log') -RedirectStandardError (Join-Path $appDirectory 'var/server.err.log') -PassThru
    @{ pid = $process.Id; port = $Port; lan = [bool]$Lan; lanIp = $lanIp; executable = $phpBinary; started = $process.StartTime.ToUniversalTime().ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath $stateFile -Encoding UTF8
    $ready = $false
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        Start-Sleep -Milliseconds 300
        if (Test-Studio) { $ready = $true; break }
        if ($process.HasExited) { break }
    }
    if (-not $ready) { throw 'Le studio ne demarre pas. Consultez karakanou-studio/var/server.err.log.' }
}
Write-Host "KarakAnnou est disponible pour l'hote sur $localUrl" -ForegroundColor Green
if ($Lan) {
    if ($lanIp) {
        Write-Host "Mode Soiree Locale (Wi-Fi) actif ! URL invites : http://${lanIp}:$Port/evenement" -ForegroundColor Cyan
    } else {
        Write-Host "Mode Soiree Locale (0.0.0.0:$Port) actif. Partagez l'adresse IP locale de cet ordinateur avec vos invites." -ForegroundColor Yellow
    }
    Write-Host 'Si les telephones ne chargent pas la page, autorisez PHP dans le pare-feu Windows pour le reseau prive.' -ForegroundColor DarkGray
}
Write-Host 'Identifiants : ACCES-LOCAL.txt. Pour arreter : ARRETER.cmd.'
if (-not $NoBrowser) { Start-Process $localUrl }
