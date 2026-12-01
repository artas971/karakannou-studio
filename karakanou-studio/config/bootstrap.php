<?php
require dirname(__DIR__).'/vendor/autoload.php';
(new Symfony\Component\Dotenv\Dotenv())->bootEnv(dirname(__DIR__).'/.env');
if (empty($_SERVER['APP_SECRET'])) {
    throw new RuntimeException('APP_SECRET manquant. Lancez INSTALLER.ps1 avant le serveur.');
}
if (($_SERVER['APP_ENV'] ?? 'dev') === 'prod' && filter_var($_SERVER['APP_DEMO'] ?? false, FILTER_VALIDATE_BOOL)) {
    throw new RuntimeException('Le mode demo doit etre desactive en production.');
}
