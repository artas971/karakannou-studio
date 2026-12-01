<?php

declare(strict_types=1);

namespace App\Service;

/**
 * Extracts audio/video duration in pure PHP (WAV, MP4/M4A, MP3) with zero external binaries.
 */
final class MediaMetadataExtractor
{
    public function extractDurationSeconds(string $filePath, string $mimeType = ''): int
    {
        if (!is_file($filePath) || !is_readable($filePath)) {
            return 0;
        }
        $seconds = match (true) {
            str_contains($mimeType, 'wav') => $this->parseWav($filePath),
            str_contains($mimeType, 'mp4') => $this->parseMp4($filePath),
            str_contains($mimeType, 'mpeg') => $this->parseMp3($filePath),
            default => $this->parseWav($filePath) ?: $this->parseMp4($filePath) ?: $this->parseMp3($filePath),
        };
        if (!is_finite($seconds) || $seconds <= 0) {
            return 0;
        }
        return max(1, min(7200, (int) round($seconds)));
    }

    private function parseWav(string $path): float
    {
        $fp = @fopen($path, 'rb');
        if (!$fp) {
            return 0.0;
        }
        try {
            $header = fread($fp, 12);
            if ($header === false || strlen($header) < 12 || substr($header, 0, 4) !== 'RIFF' || substr($header, 8, 4) !== 'WAVE') {
                return 0.0;
            }
            $byteRate = 0;
            $dataSize = 0;
            while (!feof($fp)) {
                $chunkHeader = fread($fp, 8);
                if ($chunkHeader === false || strlen($chunkHeader) < 8) {
                    break;
                }
                $id = substr($chunkHeader, 0, 4);
                $size = unpack('V', substr($chunkHeader, 4, 4))[1];
                if ($id === 'fmt ' && $size >= 16) {
                    $fmt = fread($fp, $size);
                    if ($fmt !== false && strlen($fmt) >= 12) {
                        $byteRate = (int) unpack('V', substr($fmt, 8, 4))[1];
                    }
                    if ($size % 2 === 1) {
                        fseek($fp, 1, SEEK_CUR);
                    }
                } elseif ($id === 'data') {
                    $dataSize = (int) $size;
                    break;
                } else {
                    fseek($fp, $size + ($size % 2), SEEK_CUR);
                }
            }
            return ($byteRate > 0 && $dataSize > 0) ? ($dataSize / $byteRate) : 0.0;
        } finally {
            fclose($fp);
        }
    }

    private function parseMp4(string $path): float
    {
        $size = @filesize($path);
        if (!$size || $size < 16) {
            return 0.0;
        }
        $fp = @fopen($path, 'rb');
        if (!$fp) {
            return 0.0;
        }
        try {
            return $this->scanMp4Boxes($fp, 0, $size);
        } finally {
            fclose($fp);
        }
    }

    /**
     * @param resource $fp
     */
    private function scanMp4Boxes($fp, int $start, int $end): float
    {
        $offset = $start;
        while ($offset + 8 <= $end) {
            if (fseek($fp, $offset, SEEK_SET) !== 0) {
                return 0.0;
            }
            $head = fread($fp, 8);
            if ($head === false || strlen($head) < 8) {
                return 0.0;
            }
            $boxSize = (int) unpack('N', substr($head, 0, 4))[1];
            $type = substr($head, 4, 4);
            $headerLen = 8;
            if ($boxSize === 1) {
                $ext = fread($fp, 8);
                if ($ext === false || strlen($ext) < 8) {
                    return 0.0;
                }
                $boxSize = (int) unpack('J', $ext)[1];
                $headerLen = 16;
            } elseif ($boxSize === 0) {
                $boxSize = $end - $offset;
            }
            if ($boxSize < $headerLen || $offset + $boxSize > $end) {
                return 0.0;
            }
            if ($type === 'moov') {
                $found = $this->scanMp4Boxes($fp, $offset + $headerLen, $offset + $boxSize);
                if ($found > 0) {
                    return $found;
                }
            } elseif ($type === 'mvhd') {
                $payloadLen = min(32, $boxSize - $headerLen);
                $payload = fread($fp, $payloadLen);
                if ($payload === false || strlen($payload) < 20) {
                    return 0.0;
                }
                $version = ord($payload[0]);
                if ($version === 0 && strlen($payload) >= 20) {
                    $timescale = (int) unpack('N', substr($payload, 12, 4))[1];
                    $duration = (int) unpack('N', substr($payload, 16, 4))[1];
                    return $timescale > 0 ? ($duration / $timescale) : 0.0;
                }
                if ($version === 1 && strlen($payload) >= 32) {
                    $timescale = (int) unpack('N', substr($payload, 20, 4))[1];
                    $duration = (int) unpack('J', substr($payload, 24, 8))[1];
                    return $timescale > 0 ? ($duration / $timescale) : 0.0;
                }
            }
            $offset += $boxSize;
        }
        return 0.0;
    }

    private function parseMp3(string $path): float
    {
        $fileSize = @filesize($path);
        if (!$fileSize || $fileSize < 16) {
            return 0.0;
        }
        $fp = @fopen($path, 'rb');
        if (!$fp) {
            return 0.0;
        }
        try {
            $audioOffset = 0;
            $head = fread($fp, 10);
            if ($head !== false && strlen($head) === 10 && substr($head, 0, 3) === 'ID3') {
                $tagSize = ((ord($head[6]) & 0x7F) << 21)
                    | ((ord($head[7]) & 0x7F) << 14)
                    | ((ord($head[8]) & 0x7F) << 7)
                    | (ord($head[9]) & 0x7F);
                $audioOffset = 10 + $tagSize + ((ord($head[5]) & 0x10) ? 10 : 0);
            }
            if ($audioOffset >= $fileSize || fseek($fp, $audioOffset, SEEK_SET) !== 0) {
                return 0.0;
            }
            $buf = fread($fp, 65536);
            if ($buf === false || strlen($buf) < 4) {
                return 0.0;
            }
            $len = strlen($buf);
            $bitratesV1L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
            $bitratesV2L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
            $sampleRates = [
                3 => [44100, 48000, 32000], // MPEG 1
                2 => [22050, 24000, 16000], // MPEG 2
                0 => [11025, 12000, 8000],  // MPEG 2.5
            ];
            for ($i = 0; $i < $len - 4; $i++) {
                if (ord($buf[$i]) !== 0xFF || (ord($buf[$i + 1]) & 0xE0) !== 0xE0) {
                    continue;
                }
                $b1 = ord($buf[$i + 1]);
                $b2 = ord($buf[$i + 2]);
                $versionBits = ($b1 >> 3) & 0x03;
                $layerBits = ($b1 >> 1) & 0x03;
                $bitrateIdx = ($b2 >> 4) & 0x0F;
                $srIdx = ($b2 >> 2) & 0x03;
                if ($versionBits === 1 || $layerBits !== 1 || $bitrateIdx === 0 || $bitrateIdx === 15 || $srIdx === 3) {
                    continue;
                }
                $sampleRate = $sampleRates[$versionBits][$srIdx];
                $kbps = $versionBits === 3 ? $bitratesV1L3[$bitrateIdx] : $bitratesV2L3[$bitrateIdx];
                $samplesPerFrame = $versionBits === 3 ? 1152 : 576;
                // Check optional Xing / Info VBR frame count header inside first frame.
                $frameWindow = substr($buf, $i, min(200, $len - $i));
                foreach (['Xing', 'Info'] as $vbrTag) {
                    $pos = strpos($frameWindow, $vbrTag);
                    if ($pos !== false && strlen($frameWindow) >= $pos + 12) {
                        $flags = (int) unpack('N', substr($frameWindow, $pos + 4, 4))[1];
                        if (($flags & 0x01) !== 0) {
                            $frames = (int) unpack('N', substr($frameWindow, $pos + 8, 4))[1];
                            if ($frames > 0) {
                                return ($frames * $samplesPerFrame) / $sampleRate;
                            }
                        }
                    }
                }
                $audioBytes = max(0, $fileSize - ($audioOffset + $i));
                return $kbps > 0 ? (($audioBytes * 8) / ($kbps * 1000)) : 0.0;
            }
            return 0.0;
        } finally {
            fclose($fp);
        }
    }
}
