<?php
// Serve only explicitly public assets. Never expose source, configuration or media storage.
$path = rawurldecode(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: '/');
$file = realpath(__DIR__.'/public'.$path);
$public = realpath(__DIR__.'/public').DIRECTORY_SEPARATOR;
if ($file !== false && str_starts_with($file, $public) && is_file($file)
    && preg_match('/\.(css|js|svg|png|jpg|jpeg|webp|ico|woff2)$/i', $file)) {
    return false;
}
require __DIR__.'/public/index.php';
