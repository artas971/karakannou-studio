param()
$ErrorActionPreference = 'Stop'
$projectRoot = $PSScriptRoot
$appDirectory = Join-Path $projectRoot 'karakanou-studio'
& (Join-Path $projectRoot 'scripts/install-runtime.ps1')
$phpBinary = Join-Path $projectRoot 'tools/php/php.exe'
$composerFile = Join-Path $projectRoot 'tools/composer.phar'
$previousComposerCache = $env:COMPOSER_CACHE_DIR
$env:COMPOSER_CACHE_DIR = Join-Path $projectRoot 'tools/composer-cache'
Push-Location $appDirectory
try {
    & $phpBinary $composerFile install --no-interaction --prefer-dist --no-progress
    if ($LASTEXITCODE -ne 0) { throw 'Installation Composer interrompue.' }
    & $phpBinary (Join-Path $projectRoot 'scripts/bootstrap-local.php')
    if ($LASTEXITCODE -ne 0) { throw 'Configuration locale interrompue.' }
    if (-not (Test-Path -LiteralPath (Join-Path $appDirectory 'var/media/demo-08.wav'))) {
        $pythonCommand = Get-Command python -ErrorAction SilentlyContinue
        if (-not $pythonCommand) { throw 'Python 3 est requis uniquement pour regenerer les 8 pistes de demonstration.' }
        & $pythonCommand.Source (Join-Path $projectRoot 'scripts/generate-demo.py')
        if ($LASTEXITCODE -ne 0) { throw 'Generation des pistes interrompue.' }
    }
    & $phpBinary bin/console cache:clear --no-interaction
    if ($LASTEXITCODE -ne 0) { throw 'Nettoyage du cache interrompu.' }
    & $phpBinary bin/console app:setup --demo
    if ($LASTEXITCODE -ne 0) { throw 'Initialisation de la base interrompue.' }
    Write-Host 'KarakAnnou est pret. Double-cliquez sur DEMARRER.cmd.' -ForegroundColor Green
} finally { Pop-Location; $env:COMPOSER_CACHE_DIR = $previousComposerCache }
