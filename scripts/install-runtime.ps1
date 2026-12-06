param([switch]$Force)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$runtimePath = Join-Path $projectRoot 'tools/php'
$archivePath = Join-Path $projectRoot 'tools/php-8.5.12-1.zip'
$expectedHash = '2a36a2edcb7a5b9252f638fd5e4cf84d7f6e066092654220dc0b63e5cf4e9723'
$downloadUrl = 'https://downloads.php.net/~windows/releases/archives/php-8.5.12-1-nts-Win32-vs17-x64.zip'
New-Item -ItemType Directory -Path $runtimePath -Force | Out-Null
if ($Force -or -not (Test-Path (Join-Path $runtimePath 'php.exe'))) {
    if (-not (Test-Path $archivePath)) {
        Invoke-WebRequest -Uri $downloadUrl -OutFile $archivePath -UseBasicParsing
    }
    if ((Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash -ne $expectedHash) {
        throw 'Le SHA256 du runtime PHP ne correspond pas au fichier officiel.'
    }
    Expand-Archive -LiteralPath $archivePath -DestinationPath $runtimePath -Force
}
$certificatePath = Join-Path $runtimePath 'cacert.pem'
$certificateHashPath = Join-Path $runtimePath 'cacert.pem.sha256'
if ($Force -or -not (Test-Path $certificatePath)) {
    Invoke-WebRequest -Uri 'https://curl.se/ca/cacert.pem' -OutFile $certificatePath -UseBasicParsing
    Invoke-WebRequest -Uri 'https://curl.se/ca/cacert.pem.sha256' -OutFile $certificateHashPath -UseBasicParsing
}
if (Test-Path $certificateHashPath) {
    $expectedCertificateHash = ((Get-Content -LiteralPath $certificateHashPath -Raw).Trim() -split '\s+')[0]
    if ((Get-FileHash -LiteralPath $certificatePath -Algorithm SHA256).Hash -ne $expectedCertificateHash) {
        throw 'Le SHA256 du bundle CA est incorrect.'
    }
}
$extensionDirectory = (Join-Path $runtimePath 'ext').Replace('\', '/')
$certificateFile = $certificatePath.Replace('\', '/')
@"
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
extension_dir="$extensionDirectory"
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
curl.cainfo="$certificateFile"
openssl.cafile="$certificateFile"
session.use_strict_mode=1
session.use_only_cookies=1
session.cookie_httponly=1
session.cookie_samesite=Lax
post_max_size=520M
upload_max_filesize=512M
opcache.enable=0
opcache.enable_cli=0
"@ | Set-Content -LiteralPath (Join-Path $runtimePath 'php.ini') -Encoding utf8
& (Join-Path $runtimePath 'php.exe') -v
if ($LASTEXITCODE -ne 0) { throw 'Le runtime PHP ne démarre pas.' }
$composerFile = Join-Path $projectRoot 'tools/composer.phar'
if ($Force -or -not (Test-Path $composerFile)) {
    $composerInstaller = Join-Path $projectRoot 'tools/composer-setup.php'
    $composerSignature = Join-Path $projectRoot 'tools/composer-setup.sig'
    Invoke-WebRequest -Uri 'https://getcomposer.org/installer' -OutFile $composerInstaller -UseBasicParsing
    Invoke-WebRequest -Uri 'https://composer.github.io/installer.sig' -OutFile $composerSignature -UseBasicParsing
    if ((Get-FileHash -LiteralPath $composerInstaller -Algorithm SHA384).Hash -ne (Get-Content -LiteralPath $composerSignature -Raw).Trim()) {
        throw 'La signature du programme pour installer Composer est incorrecte.'
    }
    $composerTarget = '--install-dir=' + (Join-Path $projectRoot 'tools')
    & (Join-Path $runtimePath 'php.exe') $composerInstaller $composerTarget '--filename=composer.phar'
    if ($LASTEXITCODE -ne 0) { throw 'Installation de Composer impossible.' }
}
Write-Host 'PHP portable pret. Aucun changement de WAMP ou du PATH systeme.'

