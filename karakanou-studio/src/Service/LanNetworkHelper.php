<?php

declare(strict_types=1);

namespace App\Service;

use Symfony\Component\HttpFoundation\Request;

/**
 * Resolves private LAN URLs so QR codes work on local Wi-Fi when hosting locally.
 */
final class LanNetworkHelper
{
    public function detectLanIps(): array
    {
        $candidates = [];
        $envIp = trim((string) ($_SERVER['KARAKANOU_LAN_IP'] ?? $_ENV['KARAKANOU_LAN_IP'] ?? ''));
        if ($envIp !== '' && $this->isPrivateIpv4($envIp)) {
            $candidates[] = $envIp;
        }

        $hostname = @gethostname();
        if (is_string($hostname) && $hostname !== '') {
            $resolved = @gethostbynamel($hostname);
            if (is_array($resolved)) {
                foreach ($resolved as $ip) {
                    if (is_string($ip) && $this->isPrivateIpv4($ip)) {
                        $candidates[] = $ip;
                    }
                }
            }
        }

        $unique = array_values(array_unique($candidates));
        usort($unique, function (string $a, string $b): int {
            return $this->subnetPriority($a) <=> $this->subnetPriority($b);
        });

        return $unique;
    }

    /**
     * @return array{
     *   active_base: string,
     *   available_bases: list<string>,
     *   lan_server_active: bool,
     *   uses_loopback: bool
     * }
     */
    public function resolveQrBaseUrl(Request $request, ?string $requestedBase = null): array
    {
        $scheme = $request->getScheme();
        $port = $request->getPort();
        $defaultPort = ($scheme === 'https' && $port === 443) || ($scheme === 'http' && $port === 80);
        $portSuffix = $defaultPort ? '' : ':'.$port;
        $requestBase = rtrim($request->getSchemeAndHttpHost(), '/');
        $currentHost = $request->getHost();

        $availableBases = [];
        foreach ($this->detectLanIps() as $ip) {
            $availableBases[] = $scheme.'://'.$ip.$portSuffix;
        }
        if ($this->isPrivateIpv4($currentHost) && !in_array($requestBase, $availableBases, true)) {
            array_unshift($availableBases, $requestBase);
        }

        $envLan = trim((string) ($_SERVER['KARAKANOU_LAN_IP'] ?? $_ENV['KARAKANOU_LAN_IP'] ?? ''));
        $lanServerActive = $envLan !== '' || $this->isPrivateIpv4($currentHost);

        $activeBase = $requestBase;
        $cleanedRequested = $requestedBase !== null ? rtrim(trim($requestedBase), '/') : '';
        if ($cleanedRequested !== '' && in_array($cleanedRequested, $availableBases, true)) {
            $activeBase = $cleanedRequested;
        } elseif ($this->isLoopbackHost($currentHost) && isset($availableBases[0])) {
            $activeBase = $availableBases[0];
        }

        return [
            'active_base' => $activeBase,
            'available_bases' => $availableBases,
            'lan_server_active' => $lanServerActive,
            'uses_loopback' => $this->isLoopbackHost(parse_url($activeBase, PHP_URL_HOST) ?: $currentHost),
        ];
    }

    public function isLoopbackHost(string $host): bool
    {
        return in_array(strtolower($host), ['localhost', '127.0.0.1', '::1'], true);
    }

    public function isPrivateIpv4(string $ip): bool
    {
        if (!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
            return false;
        }
        return str_starts_with($ip, '192.168.')
            || str_starts_with($ip, '10.')
            || (bool) preg_match('/^172\.(1[6-9]|2\d|3[0-1])\./', $ip);
    }

    private function subnetPriority(string $ip): int
    {
        if (str_starts_with($ip, '192.168.')) {
            return 0;
        }
        if (str_starts_with($ip, '10.')) {
            return 1;
        }
        return 2;
    }
}
