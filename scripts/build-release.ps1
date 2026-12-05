param(
    [string]$Version = '1.2'
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$projectRoot = Split-Path -Parent $PSScriptRoot
$distDir = Join-Path $projectRoot 'dist'
$stageRoot = Join-Path $env:TEMP ("karakanou-release-stage-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$payloadFolder = Join-Path $stageRoot 'KarakAnnou'
$iexpressDir = Join-Path $stageRoot 'iexpress'

New-Item -ItemType Directory -Path $distDir -Force | Out-Null
New-Item -ItemType Directory -Path $payloadFolder -Force | Out-Null
New-Item -ItemType Directory -Path $iexpressDir -Force | Out-Null

function Copy-CleanTree {
    param([string]$Source, [string]$Dest, [string[]]$ExcludeDirs = @(), [string[]]$ExcludeFiles = @())
    New-Item -ItemType Directory -Path $Dest -Force | Out-Null
    $args = @($Source, $Dest, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP')
    if ($ExcludeDirs.Count -gt 0) { $args += '/XD'; $args += $ExcludeDirs }
    if ($ExcludeFiles.Count -gt 0) { $args += '/XF'; $args += $ExcludeFiles }
    & robocopy @args | Out-Null
    if ($LASTEXITCODE -gt 7) { throw "Erreur robocopy ($LASTEXITCODE) de $Source vers $Dest" }
}

try {
    Write-Host "=== Preparation du package autonome KarakAnnou v$Version ===" -ForegroundColor Cyan

    # 1. Root launcher files
    foreach ($f in @('DEMARRER.cmd', 'DEMARRER-SOIREE-LOCALE.cmd', 'ARRETER.cmd', 'VERIFIER.cmd', 'INSTALLER.ps1', 'README.md')) {
        Copy-Item -LiteralPath (Join-Path $projectRoot $f) -Destination $payloadFolder -Force
    }

    # Friendly quick-start text file inside the portable folder
    $quickGuide = @"
============================================================
  KARAKANNOU STUDIO v$Version — GUIDE RAPIDE (PORTABLE)
============================================================

1. Pour demarrer KarakAnnou :
   Double-cliquez sur  DEMARRER.cmd
   (Votre navigateur internet va s'ouvrir tout seul.)

2. Pour tester une Soiree Karaoké avec QR Code sur Wi-Fi :
   Double-cliquez sur  DEMARRER-SOIREE-LOCALE.cmd

3. Vos identifiants de test :
   Ouvrez le fichier  ACCES-LOCAL.txt  (cree automatiquement
   au premier lancement dans ce meme dossier).

4. Pour arreter KarakAnnou quand vous avez termine :
   Double-cliquez sur  ARRETER.cmd

Note Windows : si un ecran bleu "Windows a protege votre
ordinateur" apparait la premiere fois, cliquez sur
"Informations complementaires" puis "Executer quand meme".
============================================================
"@
    [System.IO.File]::WriteAllText((Join-Path $payloadFolder 'LISEZ-MOI.txt'), $quickGuide, (New-Object System.Text.UTF8Encoding($false)))

    # 2. Scripts folder (only runtime scripts)
    $scriptsDest = Join-Path $payloadFolder 'scripts'
    New-Item -ItemType Directory -Path $scriptsDest -Force | Out-Null
    foreach ($sf in @('bootstrap-local.php', 'generate-demo.py', 'ai_karaoke_worker.py', 'install-runtime.ps1', 'start-local.ps1', 'stop-local.ps1')) {
        Copy-Item -LiteralPath (Join-Path $projectRoot "scripts\$sf") -Destination $scriptsDest -Force
    }

    # 3. Portable PHP 8.5 runtime (excluding downloaded archives & composer setup)
    Write-Host 'Copie du runtime PHP portable...' -ForegroundColor Gray
    Copy-CleanTree -Source (Join-Path $projectRoot 'tools\php') -Dest (Join-Path $payloadFolder 'tools\php') -ExcludeFiles @('php.ini')

    # 4. Symfony studio app + vendor + demo audio WAVs (excluding caches, DBs, secrets, tests)
    Write-Host 'Copie de karakanou-studio et des dependances...' -ForegroundColor Gray
    $appSrc = Join-Path $projectRoot 'karakanou-studio'
    $appDest = Join-Path $payloadFolder 'karakanou-studio'
    Copy-CleanTree -Source $appSrc -Dest $appDest `
        -ExcludeDirs @('var', 'tests', '.phpunit.cache') `
        -ExcludeFiles @('.env.local', '.env.*.local', '*.log')

    # Recreate clean var/ with only demo-01..08.wav and .gitkeep
    $varDest = Join-Path $appDest 'var'
    $mediaDest = Join-Path $varDest 'media'
    New-Item -ItemType Directory -Path $mediaDest -Force | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $varDest 'log') -Force | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $varDest 'cache') -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $appSrc 'var\.gitkeep') -Destination $varDest -Force
    Get-ChildItem -Path (Join-Path $appSrc 'var\media') -Filter 'demo-*.wav' | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination $mediaDest -Force
    }

    # 5. Build Portable ZIP in fast local TEMP using native bsdtar (libarchive + IPP zlib)
    $zipName = "KarakAnnou-v$Version-Portable.zip"
    $tempZipPath = Join-Path $stageRoot $zipName
    $zipPath = Join-Path $distDir $zipName
    Write-Host "Creation de l'archive portable : $zipName..." -ForegroundColor Yellow
    & "$env:WINDIR\System32\tar.exe" -a -c -f $tempZipPath -C $stageRoot KarakAnnou
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $tempZipPath)) {
        throw "Echec creation archive ZIP (code $LASTEXITCODE)."
    }
    Copy-Item -LiteralPath $tempZipPath -Destination $zipPath -Force
    $zipSizeMb = [Math]::Round((Get-Item -LiteralPath $zipPath).Length / 1MB, 2)
    Write-Host " -> $zipName cree ($zipSizeMb Mo)" -ForegroundColor Green

    # 6. Build Self-Extracting Windows .exe Installer via IExpress in local TEMP
    $exeName = "Installer-KarakAnnou-v$Version.exe"
    $tempExePath = Join-Path $stageRoot $exeName
    $exePath = Join-Path $distDir $exeName

    Copy-Item -LiteralPath $tempZipPath -Destination (Join-Path $iexpressDir 'karakanou-payload.zip') -Force
    Copy-Item -LiteralPath (Join-Path $projectRoot 'scripts\installer-entry.cmd') -Destination (Join-Path $iexpressDir 'installer-entry.cmd') -Force
    Copy-Item -LiteralPath (Join-Path $projectRoot 'scripts\installer-setup.ps1') -Destination (Join-Path $iexpressDir 'installer-setup.ps1') -Force

    $sedPath = Join-Path $iexpressDir 'karakanou.sed'
    $sedContent = @"
[Version]
Class=IEXPRESS
SEDVersion=3
[Options]
PackagePurpose=InstallApp
ShowInstallProgramWindow=0
HideExtractAnimation=0
UseLongFileName=1
InsideCompressed=0
CAB_FixedSize=0
CAB_ResvCodeSigning=0
RebootMode=N
InstallPrompt=
DisplayLicense=
FinishMessage=
TargetName=$tempExePath
FriendlyName=KarakAnnou Studio v$Version
AppLaunched=cmd /c installer-entry.cmd
PostInstallCmd=<None>
AdminQuietInstCmd=
UserQuietInstCmd=
SourceFiles=SourceFiles
[Strings]
FILE0="karakanou-payload.zip"
FILE1="installer-entry.cmd"
FILE2="installer-setup.ps1"
[SourceFiles]
SourceFiles0=$iexpressDir\
[SourceFiles0]
%FILE0%=
%FILE1%=
%FILE2%=
"@
    [System.IO.File]::WriteAllText($sedPath, $sedContent, [System.Text.Encoding]::Default)

    Write-Host "Creation de l'installeur Windows : $exeName..." -ForegroundColor Yellow
    $proc = Start-Process -FilePath "$env:WINDIR\System32\iexpress.exe" -ArgumentList @('/N', '/Q', $sedPath) -Wait -PassThru -NoNewWindow
    if ($proc.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $tempExePath)) {
        throw "Echec IExpress (code $($proc.ExitCode))."
    }
    Copy-Item -LiteralPath $tempExePath -Destination $exePath -Force
    $exeSizeMb = [Math]::Round((Get-Item -LiteralPath $exePath).Length / 1MB, 2)
    Write-Host " -> $exeName cree ($exeSizeMb Mo)" -ForegroundColor Green
} finally {
    if (Test-Path -LiteralPath $stageRoot) {
        Remove-Item -LiteralPath $stageRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
