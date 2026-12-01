<?php

declare(strict_types=1);

namespace App\Service;

/**
 * Pure-PHP ISO/IEC 18004 QR Code SVG generator (Versions 1..5, Byte mode, ECC Level L).
 */
final class QrCodeSvg
{
    /** @var array<int, array{size: int, data: int, ec: int, align: list<int>}> */
    private const VERSIONS = [
        1 => ['size' => 21, 'data' => 19, 'ec' => 7, 'align' => []],
        2 => ['size' => 25, 'data' => 34, 'ec' => 10, 'align' => [6, 18]],
        3 => ['size' => 29, 'data' => 55, 'ec' => 15, 'align' => [6, 22]],
        4 => ['size' => 33, 'data' => 80, 'ec' => 20, 'align' => [6, 26]],
        5 => ['size' => 37, 'data' => 108, 'ec' => 26, 'align' => [6, 30]],
    ];

    public function render(string $payload, int $quietZone = 2): string
    {
        $bytes = array_values(unpack('C*', $payload) ?: []);
        $len = count($bytes);
        $spec = null;
        foreach (self::VERSIONS as $candidate) {
            if ($len + 2 <= $candidate['data']) {
                $spec = $candidate;
                break;
            }
        }
        if ($spec === null) {
            throw new \InvalidArgumentException('QR payload exceeds Version 5-L capacity (106 bytes).');
        }

        $codewords = $this->encodeData($bytes, $spec['data']);
        $ecWords = $this->reedSolomon($codewords, $spec['ec']);
        $allWords = array_merge($codewords, $ecWords);

        $size = $spec['size'];
        $matrix = array_fill(0, $size, array_fill(0, $size, 0));
        $reserved = array_fill(0, $size, array_fill(0, $size, false));

        $this->placeFinder($matrix, $reserved, 0, 0);
        $this->placeFinder($matrix, $reserved, 0, $size - 7);
        $this->placeFinder($matrix, $reserved, $size - 7, 0);

        $centers = $spec['align'];
        foreach ($centers as $r) {
            foreach ($centers as $c) {
                if (($r === 6 && $c === 6) || ($r === 6 && $c === $size - 7) || ($r === $size - 7 && $c === 6)) {
                    continue;
                }
                $this->placeAlignment($matrix, $reserved, $r, $c);
            }
        }

        for ($i = 8; $i < $size - 8; $i++) {
            if (!$reserved[6][$i]) {
                $matrix[6][$i] = ($i % 2 === 0) ? 1 : 0;
                $reserved[6][$i] = true;
            }
            if (!$reserved[$i][6]) {
                $matrix[$i][6] = ($i % 2 === 0) ? 1 : 0;
                $reserved[$i][6] = true;
            }
        }

        // Dark module & reserve format info positions.
        $matrix[$size - 8][8] = 1;
        $reserved[$size - 8][8] = true;
        for ($i = 0; $i < 9; $i++) {
            $reserved[8][$i] = true;
            $reserved[$i][8] = true;
        }
        for ($i = 0; $i < 8; $i++) {
            $reserved[8][$size - 1 - $i] = true;
            $reserved[$size - 1 - $i][8] = true;
        }

        // Convert codewords to bit stream.
        $bits = [];
        foreach ($allWords as $word) {
            for ($b = 7; $b >= 0; $b--) {
                $bits[] = ($word >> $b) & 1;
            }
        }

        // Zigzag placement + Mask 0 ((r + c) % 2 === 0).
        $bitIdx = 0;
        $up = true;
        for ($col = $size - 1; $col > 0; $col -= 2) {
            if ($col === 6) {
                $col--;
            }
            for ($step = 0; $step < $size; $step++) {
                $row = $up ? ($size - 1 - $step) : $step;
                foreach ([0, 1] as $dx) {
                    $c = $col - $dx;
                    if ($reserved[$row][$c]) {
                        continue;
                    }
                    $bit = $bits[$bitIdx] ?? 0;
                    $bitIdx++;
                    if (($row + $c) % 2 === 0) {
                        $bit ^= 1;
                    }
                    $matrix[$row][$c] = $bit;
                }
            }
            $up = !$up;
        }

        $this->placeFormatBits($matrix, $size, 0);

        $viewSize = $size + $quietZone * 2;
        $path = '';
        for ($r = 0; $r < $size; $r++) {
            for ($c = 0; $c < $size; $c++) {
                if ($matrix[$r][$c] === 1) {
                    $path .= sprintf('M%d %dh1v1h-1z', $c + $quietZone, $r + $quietZone);
                }
            }
        }

        return sprintf(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" shape-rendering="crispEdges" role="img" aria-label="QR Code de la soirée"><rect width="%d" height="%d" fill="#ffffff" rx="2"/><path d="%s" fill="#151718"/></svg>',
            $viewSize,
            $viewSize,
            $viewSize,
            $viewSize,
            $path,
        );
    }

    /**
     * @param list<int> $bytes
     * @return list<int>
     */
    private function encodeData(array $bytes, int $capacity): array
    {
        $bits = [0, 1, 0, 0]; // Byte mode indicator (0100)
        $len = count($bytes);
        for ($b = 7; $b >= 0; $b--) {
            $bits[] = ($len >> $b) & 1;
        }
        foreach ($bytes as $byte) {
            for ($b = 7; $b >= 0; $b--) {
                $bits[] = ($byte >> $b) & 1;
            }
        }
        $maxBits = $capacity * 8;
        for ($t = 0; $t < 4 && count($bits) < $maxBits; $t++) {
            $bits[] = 0;
        }
        while (count($bits) % 8 !== 0) {
            $bits[] = 0;
        }
        $words = [];
        for ($i = 0, $n = count($bits); $i < $n; $i += 8) {
            $w = 0;
            for ($b = 0; $b < 8; $b++) {
                $w = ($w << 1) | $bits[$i + $b];
            }
            $words[] = $w;
        }
        $pad = [0xEC, 0x11];
        $p = 0;
        while (count($words) < $capacity) {
            $words[] = $pad[$p % 2];
            $p++;
        }
        return $words;
    }

    /**
     * @param list<int> $data
     * @return list<int>
     */
    private function reedSolomon(array $data, int $ecCount): array
    {
        $exp = array_fill(0, 512, 0);
        $log = array_fill(0, 256, 0);
        $x = 1;
        for ($i = 0; $i < 255; $i++) {
            $exp[$i] = $x;
            $log[$x] = $i;
            $x <<= 1;
            if ($x & 0x100) {
                $x ^= 0x11D;
            }
        }
        for ($i = 255; $i < 512; $i++) {
            $exp[$i] = $exp[$i - 255];
        }
        $mul = static fn (int $a, int $b): int => ($a === 0 || $b === 0) ? 0 : $exp[$log[$a] + $log[$b]];

        $gen = [1];
        for ($i = 0; $i < $ecCount; $i++) {
            $next = array_fill(0, count($gen) + 1, 0);
            foreach ($gen as $j => $coef) {
                $next[$j] ^= $coef;
                $next[$j + 1] ^= $mul($coef, $exp[$i]);
            }
            $gen = $next;
        }

        $rem = array_fill(0, $ecCount, 0);
        foreach ($data as $byte) {
            $factor = $byte ^ array_shift($rem);
            $rem[] = 0;
            if ($factor !== 0) {
                for ($j = 0; $j < $ecCount; $j++) {
                    $rem[$j] ^= $mul($gen[$j + 1], $factor);
                }
            }
        }
        return $rem;
    }

    private function placeFinder(array &$matrix, array &$reserved, int $top, int $left): void
    {
        $size = count($matrix);
        for ($r = -1; $r <= 7; $r++) {
            for ($c = -1; $c <= 7; $c++) {
                $rr = $top + $r;
                $cc = $left + $c;
                if ($rr < 0 || $rr >= $size || $cc < 0 || $cc >= $size) {
                    continue;
                }
                $inOuter = $r >= 0 && $r <= 6 && $c >= 0 && $c <= 6;
                $onBorder = $r === 0 || $r === 6 || $c === 0 || $c === 6;
                $inCenter = $r >= 2 && $r <= 4 && $c >= 2 && $c <= 4;
                $matrix[$rr][$cc] = ($inOuter && ($onBorder || $inCenter)) ? 1 : 0;
                $reserved[$rr][$cc] = true;
            }
        }
    }

    private function placeAlignment(array &$matrix, array &$reserved, int $centerRow, int $centerCol): void
    {
        for ($r = -2; $r <= 2; $r++) {
            for ($c = -2; $c <= 2; $c++) {
                $rr = $centerRow + $r;
                $cc = $centerCol + $c;
                $dark = max(abs($r), abs($c)) !== 1;
                $matrix[$rr][$cc] = $dark ? 1 : 0;
                $reserved[$rr][$cc] = true;
            }
        }
    }

    private function placeFormatBits(array &$matrix, int $size, int $mask): void
    {
        $data = (0b01 << 3) | $mask; // ECC Level L = 01
        $rem = $data << 10;
        for ($i = 14; $i >= 10; $i--) {
            if (($rem >> $i) & 1) {
                $rem ^= (0x537 << ($i - 10));
            }
        }
        $bits = (($data << 10) | $rem) ^ 0x5412;

        $topLeftCoords = [
            [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
            [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
        ];
        foreach ($topLeftCoords as $idx => [$r, $c]) {
            $matrix[$r][$c] = ($bits >> (14 - $idx)) & 1;
        }
        for ($i = 0; $i < 7; $i++) {
            $matrix[$size - 1 - $i][8] = ($bits >> (14 - $i)) & 1;
        }
        for ($i = 0; $i < 8; $i++) {
            $matrix[8][$size - 8 + $i] = ($bits >> (7 - $i)) & 1;
        }
    }
}
