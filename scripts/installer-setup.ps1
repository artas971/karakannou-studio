param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'KarakAnnou'),
    [switch]$SilentTest,
    [int]$TestPort = 8000
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
if (-not $SilentTest) {
    Add-Type -AssemblyName System.Windows.Forms
}

$payloadZip = Join-Path $PSScriptRoot 'karakanou-payload.zip'
if (-not (Test-Path -LiteralPath $payloadZip)) {
    throw "Archive introuvable : $payloadZip"
}

Write-Host '=======================================================' -ForegroundColor Cyan
Write-Host '  Installation de KarakAnnou Studio (Version 1.3)       ' -ForegroundColor Cyan
Write-Host '=======================================================' -ForegroundColor Cyan
Write-Host ''
Write-Host "Dossier d'installation : $InstallDir" -ForegroundColor Gray

# Stop any running KarakAnnou server in the target folder before updating files
$stopScript = Join-Path $InstallDir 'scripts\stop-local.ps1'
if (Test-Path -LiteralPath $stopScript) {
    Write-Host 'Arret d''une instance precedente de KarakAnnou...' -ForegroundColor Yellow
    try { & $stopScript } catch { }
}

New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null

Write-Host '1/4 - Copie des fichiers de KarakAnnou (veuillez patienter)...' -ForegroundColor White
$preserveRelative = @(
    'ACCES-LOCAL.txt',
    'karakanou-studio/.env.local',
    'karakanou-studio/var/karakanou.sqlite',
    'karakanou-studio/var/gemini.key'
)

$zip = [System.IO.Compression.ZipFile]::OpenRead($payloadZip)
try {
    foreach ($entry in $zip.Entries) {
        $relPath = $entry.FullName.Replace('\', '/')
        # Strip optional leading "Karakanou/" folder inside zip
        if ($relPath.StartsWith('KarakAnnou/')) {
            $relPath = $relPath.Substring('KarakAnnou/'.Length)
        }
        if ([string]::IsNullOrWhiteSpace($relPath)) { continue }

        $destPath = Join-Path $InstallDir ($relPath.Replace('/', '\'))
        if ($relPath.EndsWith('/')) {
            New-Item -ItemType Directory -Path $destPath -Force | Out-Null
            continue
        }

        $destParent = Split-Path -Parent $destPath
        if ($destParent -and -not (Test-Path -LiteralPath $destParent)) {
            New-Item -ItemType Directory -Path $destParent -Force | Out-Null
        }

        if (($preserveRelative -contains $relPath) -and (Test-Path -LiteralPath $destPath)) {
            continue
        }

        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destPath, $true)
    }
} finally {
    $zip.Dispose()
}

Write-Host '2/4 - Configuration du moteur local et du catalogue demo...' -ForegroundColor White
$phpDir = Join-Path $InstallDir 'tools\php'
$phpBinary = Join-Path $phpDir 'php.exe'
$appDir = Join-Path $InstallDir 'karakanou-studio'

$extDir = (Join-Path $phpDir 'ext').Replace('\', '/')
$certFile = (Join-Path $phpDir 'cacert.pem').Replace('\', '/')
$iniContent = @"
[PHP]
engine=On
short_open_tag=Off
expose_php=Off
max_execution_time=300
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
[System.IO.File]::WriteAllText((Join-Path $phpDir 'php.ini'), $iniContent, (New-Object System.Text.UTF8Encoding($false)))

Push-Location $appDir
try {
    & $phpBinary (Join-Path $InstallDir 'scripts\bootstrap-local.php')
    if ($LASTEXITCODE -ne 0) { throw 'Configuration locale interrompue.' }
    & $phpBinary bin/console cache:clear --no-interaction
    if ($LASTEXITCODE -ne 0) { throw 'Nettoyage du cache interrompu.' }
    & $phpBinary bin/console app:setup --demo --no-interaction
    if ($LASTEXITCODE -ne 0) { throw 'Initialisation de la base de donnees interrompue.' }
} finally {
    Pop-Location
}

if (-not $SilentTest) {
    Write-Host '3/4 - Creation des raccourcis sur le Bureau...' -ForegroundColor White
    $shell = New-Object -ComObject WScript.Shell
    $desktop = [Environment]::GetFolderPath('Desktop')
    $startMenuDir = Join-Path ([Environment]::GetFolderPath('Programs')) 'KarakAnnou'
    New-Item -ItemType Directory -Path $startMenuDir -Force | Out-Null

    $shortcuts = @(
        @{ Name = 'KarakAnnou.lnk'; Target = (Join-Path $InstallDir 'DEMARRER.cmd'); Desc = 'Ouvrir KarakAnnou Studio dans le navigateur'; Icon = 'shell32.dll,137' },
        @{ Name = 'KarakAnnou - Soiree QR Code.lnk'; Target = (Join-Path $InstallDir 'DEMARRER-SOIREE-LOCALE.cmd'); Desc = 'Demarrer KarakAnnou en mode Soiree Locale Wi-Fi avec QR Code'; Icon = 'shell32.dll,13' },
        @{ Name = 'KarakAnnou - Mes Identifiants.lnk'; Target = (Join-Path $InstallDir 'ACCES-LOCAL.txt'); Desc = 'Afficher mes identifiants de test KarakAnnou'; Icon = 'shell32.dll,70' },
        @{ Name = 'KarakAnnou - Arreter.lnk'; Target = (Join-Path $InstallDir 'ARRETER.cmd'); Desc = 'Arreter le serveur local KarakAnnou'; Icon = 'shell32.dll,27' }
    )

    foreach ($dir in @($desktop, $startMenuDir)) {
        foreach ($sc in $shortcuts) {
            $lnk = $shell.CreateShortcut((Join-Path $dir $sc.Name))
            $lnk.TargetPath = $sc.Target
            $lnk.WorkingDirectory = $InstallDir
            $lnk.Description = $sc.Desc
            $lnk.IconLocation = $sc.Icon
            $lnk.Save()
        }
    }

    $demoLine = ''
    $accessFile = Join-Path $InstallDir 'ACCES-LOCAL.txt'
    if (Test-Path -LiteralPath $accessFile) {
        $demoMatch = Get-Content -LiteralPath $accessFile | Where-Object { $_ -like 'demo@karakannou.local*' } | Select-Object -First 1
        if ($demoMatch) {
            $demoLine = "`r`n`r`nVotre compte de test pret a l'emploi :`r`n$demoMatch`r`n(Retrouvable a tout moment via le raccourci 'KarakAnnou - Mes Identifiants')"
        }
    }

    Write-Host '4/4 - Installation terminee ! Ouverture de KarakAnnou...' -ForegroundColor Green
    $msg = "KarakAnnou Studio v1.3 est installe sur votre ordinateur !`r`n`r`n" +
           "4 raccourcis ont ete places sur votre Bureau :`r`n" +
           " - KarakAnnou (pour lancer l'application)`r`n" +
           " - KarakAnnou - Soiree QR Code (pour inviter des telephones en Wi-Fi)`r`n" +
           " - KarakAnnou - Mes Identifiants (pour revoir vos acces)`r`n" +
           " - KarakAnnou - Arreter (pour fermer l'application)`r`n" +
           $demoLine + "`r`n`r`nCliquez sur OK pour ouvrir KarakAnnou dans votre navigateur."

    [System.Windows.Forms.MessageBox]::Show(
        $msg,
        'KarakAnnou Studio — Installation terminee',
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::Information
    ) | Out-Null

    & (Join-Path $InstallDir 'scripts\start-local.ps1')
} else {
    Write-Host '3/4 - Mode test silencieux : verification du serveur...' -ForegroundColor White
    & (Join-Path $InstallDir 'scripts\start-local.ps1') -Port $TestPort -NoBrowser
    Write-Host "4/4 - Test silencieux reussi sur http://127.0.0.1:$TestPort" -ForegroundColor Green
}
