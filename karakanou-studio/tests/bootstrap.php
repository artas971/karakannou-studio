<?php

declare(strict_types=1);

// Hard isolation even when this script is started with a developer's .env.local.
// In particular, test traffic cannot reach Stripe or the interactive demo DB.
foreach ([
    'KERNEL_CLASS' => 'App\\Kernel',
    'APP_ENV' => 'test',
    'APP_DEBUG' => '0',
    'APP_SECRET' => 'karakanou-isolated-test-secret-never-use-in-production',
    'APP_DEMO' => '1',
    'APP_URL' => 'http://localhost',
    'TRUSTED_HOSTS' => '^(localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3})$',
    'DATABASE_PATH' => 'var/test.sqlite',
    'MEDIA_ACCEL_PREFIX' => '',
    'STRIPE_SECRET_KEY' => '',
    'STRIPE_WEBHOOK_SECRET' => '',
    'STRIPE_PRICE_PLUS' => '',
    'STRIPE_PRICE_PARTY' => '',
    'STRIPE_LIVE_ENABLED' => '0',
] as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__).'/config/bootstrap.php';

(new Symfony\Component\Filesystem\Filesystem())->remove(dirname(__DIR__).'/var/cache/test');
