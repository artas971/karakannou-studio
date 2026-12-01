@echo off
cd /d "%~dp0karakanou-studio"
"%~dp0tools\php\php.exe" vendor\bin\phpunit
if errorlevel 1 goto :end
"%~dp0tools\php\php.exe" bin\console lint:container
"%~dp0tools\php\php.exe" bin\console lint:twig templates
:end
pause
