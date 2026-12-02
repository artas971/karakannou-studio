@echo off
title Installation de KarakAnnou Studio v1.0
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0installer-setup.ps1"
if errorlevel 1 (
    echo.
    echo Une erreur s'est produite pendant l'installation.
    pause
)
