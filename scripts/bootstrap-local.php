<?php
declare(strict_types=1);
$root = dirname(__DIR__);
$app = $root.'/karakanou-studio';
foreach (['var', 'var/media', 'var/log'] as $directory) {
    if (!is_dir($app.'/'.$directory)) { mkdir($app.'/'.$directory, 0700, true); }
}
$environmentFile = $app.'/.env.local';
if (!is_file($environmentFile)) {
    file_put_contents($environmentFile, 'APP_SECRET='.bin2hex(random_bytes(32))."\n");
    chmod($environmentFile, 0600);
    echo "Configuration locale créée avec un secret aléatoire.\n";
} else {
    echo "Configuration locale existante conservée.\n";
}
