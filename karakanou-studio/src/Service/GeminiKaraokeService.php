<?php

declare(strict_types=1);

namespace App\Service;

/**
 * Pure-PHP Google Gemini audio/video transcription & karaoke word-timing alignment service.
 * Supports BOTH:
 *  - Google AI Studio API keys (AIza...) via generativelanguage.googleapis.com
 *  - Google Cloud Vertex AI Express Mode API keys (AQ....) via aiplatform.googleapis.com
 * Works natively on Windows without Python, PyTorch, Demucs, or Whisper.
 * API key is stored strictly in local private var/gemini.key or .env.local (never in Git).
 */
final class GeminiKaraokeService
{
    private const AISTUDIO_ROOT = 'https://generativelanguage.googleapis.com';
    private const VERTEX_ROOT = 'https://aiplatform.googleapis.com';
    /** @var list<string> */
    public const MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];
    private const MAX_INLINE_BYTES = 14 * 1024 * 1024; // 14 MB raw -> ~18.7 MB base64 (< 20 MB Vertex AI cap)

    public function __construct(
        private readonly string $projectDir,
    ) {}

    public function keyFilePath(): string
    {
        return $this->projectDir.DIRECTORY_SEPARATOR.'var'.DIRECTORY_SEPARATOR.'gemini.key';
    }

    /**
     * @return list<string>
     */
    public function resolveModels(): array
    {
        $override = trim((string) ($_SERVER['GEMINI_MODEL'] ?? $_ENV['GEMINI_MODEL'] ?? ''));
        $override = preg_replace('/^models\//i', '', $override) ?? '';
        if ($override !== '' && preg_match('/^[A-Za-z0-9._-]{3,80}$/', $override)) {
            return array_values(array_unique(array_merge([$override], self::MODELS)));
        }
        return self::MODELS;
    }

    public static function sanitizeApiKey(string $raw): string
    {
        $clean = (string) preg_replace('/^\xEF\xBB\xBF/', '', $raw);
        $clean = trim($clean);
        if (preg_match('/(?:^|\R)\s*(?:export\s+)?(?:GEMINI_API_KEY|GOOGLE_API_KEY)\s*=\s*([^\r\n]+)/i', $clean, $m)) {
            $clean = trim($m[1]);
        }
        $clean = trim($clean, " \t\n\r\0\x0B\"'");
        return $clean;
    }

    public function resolveApiKey(): ?string
    {
        $fromEnv = self::sanitizeApiKey((string) ($_SERVER['GEMINI_API_KEY'] ?? $_ENV['GEMINI_API_KEY'] ?? ''));
        if ($fromEnv !== '') {
            return $fromEnv;
        }
        $file = $this->keyFilePath();
        if (is_file($file)) {
            $saved = self::sanitizeApiKey((string) @file_get_contents($file));
            if ($saved !== '') {
                return $saved;
            }
        }
        return null;
    }

    public function isConfigured(): bool
    {
        return $this->resolveApiKey() !== null;
    }

    public static function detectKeyKind(?string $key): string
    {
        if ($key === null || $key === '') {
            return 'none';
        }
        if (str_starts_with($key, 'AQ.')) {
            return 'vertex';
        }
        if (str_starts_with($key, 'AIza')) {
            return 'aistudio';
        }
        return 'unknown';
    }

    public static function normalizeMimeType(string $mime): string
    {
        $base = strtolower(trim(explode(';', $mime, 2)[0]));
        return match ($base) {
            'audio/x-wav', 'audio/vnd.wave', 'audio/wave' => 'audio/wav',
            'audio/x-mpeg', 'audio/mp3' => 'audio/mpeg',
            'audio/x-m4a', 'audio/m4a' => 'audio/mp4',
            'audio/x-aac' => 'audio/aac',
            'audio/x-flac' => 'audio/flac',
            'video/x-m4v', 'video/x-matroska' => 'video/mp4',
            '' => 'audio/mpeg',
            default => $base,
        };
    }

    public function keyKind(): string
    {
        return self::detectKeyKind($this->resolveApiKey());
    }

    public function maskedKey(): ?string
    {
        $key = $this->resolveApiKey();
        if ($key === null) {
            return null;
        }
        $len = strlen($key);
        if ($len <= 8) {
            return str_repeat('*', $len);
        }
        return substr($key, 0, 5).'••••'.substr($key, -4);
    }

    public function saveApiKey(string $key): void
    {
        $clean = self::sanitizeApiKey($key);
        $varDir = dirname($this->keyFilePath());
        if (!is_dir($varDir)) {
            mkdir($varDir, 0700, true);
        }
        file_put_contents($this->keyFilePath(), $clean);
        @chmod($this->keyFilePath(), 0600);
    }

    public function clearApiKey(): void
    {
        $file = $this->keyFilePath();
        if (is_file($file)) {
            @unlink($file);
        }
    }

    /**
     * Transcribes & aligns sung lyrics with word timestamps via Google Gemini
     * (Vertex AI Express Mode for AQ. keys, or Google AI Studio for AIza keys).
     *
     * @param callable(int, string): void $onProgress
     * @return array{language: string, lines: list<array<string, mixed>>}
     */
    public function transcribeAndAlign(
        string $filePath,
        string $mimeType,
        string $language,
        string $referenceLyrics,
        float $durationSec,
        callable $onProgress,
    ): array {
        $apiKey = $this->resolveApiKey();
        if ($apiKey === null) {
            throw new \RuntimeException('Aucune clé API Google Gemini configurée sur ce PC.');
        }
        if (!function_exists('curl_init')) {
            throw new \RuntimeException('L’extension PHP cURL est requise pour contacter Google Gemini.');
        }

        $kind = self::detectKeyKind($apiKey);
        if ($kind === 'unknown' && str_starts_with($apiKey, 'AQ') && !str_starts_with($apiKey, 'AQ.')) {
            throw new \RuntimeException('Clé Vertex AI incomplète : il manque le point après « AQ » (format attendu : AQ.Ab...). Recolle ta clé complète avec le point.');
        }

        $mimeType = self::normalizeMimeType($mimeType);
        $fileSize = (int) @filesize($filePath);
        $prompt = $this->buildPrompt($language, $referenceLyrics, $durationSec);

        $rawJson = null;
        $aiStudioError = null;

        // Try Google AI Studio (generativelanguage.googleapis.com) first — supports BOTH AIza... and 2026 AQ.... keys
        // AND streams large media up to 500 Mo (2 Go Google limit) via Gemini Files API!
        try {
            $rawJson = $this->callAiStudio($filePath, $fileSize, $mimeType, $prompt, $apiKey, $onProgress);
        } catch (\RuntimeException $e) {
            $aiStudioError = $e;
            // Only fall back to Vertex AI Express Mode when the key is AQ. and AI Studio rejected auth (400/401/403).
            $isEndpointAuthError = in_array((int) $e->getCode(), [400, 401, 403], true);
            if ($kind !== 'vertex' || !$isEndpointAuthError) {
                throw $e;
            }
            if ($fileSize > self::MAX_INLINE_BYTES) {
                throw new \RuntimeException(
                    'Ta clé Vertex AI Express (AQ.) n’est pas acceptée par AI Studio et l’audio dépasse 14 Mo pour Vertex AI en mode inline. Utilise une clé Google AI Studio (AIza..., gratuite sur aistudio.google.com/apikey) pour les morceaux très longs.',
                    (int) $e->getCode(),
                    $e,
                );
            }
        }

        if ($rawJson === null) {
            $onProgress(42, 'Essai via Google Vertex AI Express Mode...');
            try {
                $rawJson = $this->generateInlineJson(
                    self::VERTEX_ROOT.'/v1/publishers/google/models',
                    $filePath,
                    $mimeType,
                    $prompt,
                    $apiKey,
                );
            } catch (\RuntimeException $vertexError) {
                throw new \RuntimeException(
                    $aiStudioError !== null
                        ? $aiStudioError->getMessage().' (Vertex AI également refusé : vérifie les restrictions de ta clé sur Google Cloud Credentials ou crée une clé gratuite sur aistudio.google.com/apikey).'
                        : $vertexError->getMessage(),
                    (int) $vertexError->getCode(),
                    $vertexError,
                );
            }
        }

        $onProgress(86, 'Alignement mot à mot des timecodes...');
        $parsed = $this->decodeJsonObject($rawJson);
        $detectedLang = is_string($parsed['language'] ?? null) && $parsed['language'] !== ''
            ? strtolower(substr(trim($parsed['language']), 0, 8))
            : ($language !== 'auto' ? $language : 'fr');

        $rawLines = is_array($parsed['lines'] ?? null) ? $parsed['lines'] : [];
        $normalized = self::normalizeLines($rawLines, $durationSec);
        if ($normalized === []) {
            throw new \RuntimeException('Google Gemini n’a détecté aucune parole chantée dans ce fichier.');
        }

        $onProgress(96, 'Finalisation des pistes karaoké...');
        return [
            'language' => $detectedLang,
            'lines' => $normalized,
        ];
    }

    /**
     * Normalizes raw Gemini JSON lines into strict KaraokeLine[] format expected by StudioEditor.
     *
     * @param array<int, mixed> $rawLines
     * @return list<array<string, mixed>>
     */
    public static function normalizeLines(array $rawLines, float $durationSec): array
    {
        $maxDur = max(5.0, $durationSec);
        $allowedSingers = ['solo', 'singer1', 'singer2', 'both'];
        $allowedIntents = ['normal', 'powerful', 'soft', 'sustained', 'fast'];
        $result = [];

        foreach ($rawLines as $idx => $item) {
            if (!is_array($item)) {
                continue;
            }
            $rawSinger = (string) ($item['singer'] ?? 'solo');
            $singer = in_array($rawSinger, $allowedSingers, true) ? $rawSinger : 'solo';
            $rawIntent = (string) ($item['intent'] ?? 'normal');
            $intent = in_array($rawIntent, $allowedIntents, true) ? $rawIntent : 'normal';
            $lineStart = max(0.0, min($maxDur, (float) ($item['startTime'] ?? $item['start'] ?? 0)));
            $lineEnd = max($lineStart + 0.4, min($maxDur, (float) ($item['endTime'] ?? $item['end'] ?? ($lineStart + 2.5))));

            $wordsOut = [];
            $rawWords = is_array($item['words'] ?? null) ? $item['words'] : [];
            if ($rawWords !== []) {
                foreach ($rawWords as $wIdx => $w) {
                    if (!is_array($w)) {
                        continue;
                    }
                    $wText = trim((string) ($w['text'] ?? $w['word'] ?? ''));
                    if ($wText === '') {
                        continue;
                    }
                    $wStart = isset($w['startTime']) ? (float) $w['startTime'] : (isset($w['start']) ? (float) $w['start'] : $lineStart);
                    $wEnd = isset($w['endTime']) ? (float) $w['endTime'] : (isset($w['end']) ? (float) $w['end'] : ($wStart + 0.35));
                    $wStart = max(0.0, min($maxDur, $wStart));
                    $wEnd = max($wStart + 0.08, min($maxDur, $wEnd));
                    $wordsOut[] = [
                        'id' => sprintf('gw-%d-%d', $idx, $wIdx),
                        'text' => $wText,
                        'startTime' => round($wStart, 3),
                        'endTime' => round($wEnd, 3),
                    ];
                }
            }

            if ($wordsOut === []) {
                $fallbackText = trim((string) ($item['text'] ?? $item['lyric'] ?? ''));
                if ($fallbackText === '') {
                    continue;
                }
                $tokens = preg_split('/\s+/u', $fallbackText) ?: [];
                $tokens = array_values(array_filter($tokens, static fn (string $t): bool => $t !== ''));
                if ($tokens === []) {
                    continue;
                }
                $span = max(0.4, $lineEnd - $lineStart);
                $step = $span / count($tokens);
                foreach ($tokens as $wIdx => $tok) {
                    $ws = $lineStart + $wIdx * $step;
                    $we = max($ws + 0.08, $lineStart + ($wIdx + 1) * $step - 0.02);
                    $wordsOut[] = [
                        'id' => sprintf('gw-%d-%d', $idx, $wIdx),
                        'text' => $tok,
                        'startTime' => round($ws, 3),
                        'endTime' => round($we, 3),
                    ];
                }
            }

            usort($wordsOut, static fn (array $a, array $b): int => $a['startTime'] <=> $b['startTime']);
            $finalStart = (float) $wordsOut[0]['startTime'];
            $finalEnd = (float) $wordsOut[count($wordsOut) - 1]['endTime'];

            $result[] = [
                'id' => sprintf('gl-%d-%s', $idx, bin2hex(random_bytes(3))),
                'singer' => $singer,
                'intent' => $intent,
                'startTime' => round($finalStart, 3),
                'endTime' => round(max($finalStart + 0.15, $finalEnd), 3),
                'words' => $wordsOut,
            ];
        }

        usort($result, static fn (array $a, array $b): int => $a['startTime'] <=> $b['startTime']);
        return $result;
    }

    private function buildPrompt(string $language, string $referenceLyrics, float $durationSec): string
    {
        $langHint = $language === 'auto'
            ? 'Detect the sung language automatically (ISO 2-letter code like "fr", "en", "es").'
            : 'The sung language is "'.$language.'".';

        $refBlock = trim($referenceLyrics) !== ''
            ? "\nREFERENCE LYRICS TO ALIGN (use these exact words and preserve any [C1], [C2], [Duo] singer tags by setting singer to singer1/singer2/both):\n---\n".mb_substr(trim($referenceLyrics), 0, 30000)."\n---\n"
            : "\nTranscribe every sung lyric line accurately in chronological order.\n";

        return <<<PROMPT
You are a professional karaoke timing engineer (like KaraFun Studio).
Analyze this audio track (total duration ~{$durationSec} seconds) and produce precise karaoke timing.
{$langHint}{$refBlock}
Rules:
1. Return ONLY a valid JSON object matching this exact schema:
   {
     "language": "fr",
     "lines": [
       {
         "singer": "solo",
         "intent": "normal",
         "startTime": 12.35,
         "endTime": 15.80,
         "words": [
           {"text": "Premier", "startTime": 12.35, "endTime": 12.90},
           {"text": "mot", "startTime": 12.95, "endTime": 13.45}
         ]
       }
     ]
   }
2. Timestamps MUST be accurate floating-point seconds matching when each word is actually sung (never exceed {$durationSec}s).
3. Keep each line concise (4 to 9 words per karaoke line) so subtitles are easy to sing on screen.
4. singer must be one of: "solo", "singer1", "singer2", "both".
5. intent must be one of: "normal", "powerful", "soft", "sustained", "fast".
6. Do not include instrumental markers as sung words; only include actual sung lyrics.
PROMPT;
    }

    /**
     * Builds model-compatible generationConfig:
     * - Gemini 3+/4+ deprecate temperature and require thinkingLevel (LOW is supported by 3.8 Flash, 3.6 Flash & 3.5 Flash-Lite).
     * - Sets maxOutputTokens to 65536 so long songs & medleys never truncate mid-JSON.
     *
     * @return array<string, mixed>
     */
    public static function buildGenerationConfig(string $model): array
    {
        $config = [
            'responseMimeType' => 'application/json',
            'maxOutputTokens' => 65536,
        ];
        if (preg_match('/^gemini-(3|4)/i', $model)) {
            $config['thinkingConfig'] = ['thinkingLevel' => 'LOW'];
        } else {
            $config['temperature'] = 0.1;
        }
        return $config;
    }

    /**
     * Extracts visible JSON text from a Gemini generateContent response,
     * safely skipping hidden thinking parts (thought: true) returned by Gemini 3+ models.
     *
     * @param array<string, mixed> $decoded
     */
    public static function extractResponseText(array $decoded): string
    {
        $candidate = is_array($decoded['candidates'][0] ?? null) ? $decoded['candidates'][0] : [];
        $parts = is_array($candidate['content']['parts'] ?? null) ? $candidate['content']['parts'] : [];
        $chunks = [];
        foreach ($parts as $part) {
            if (!is_array($part) || !empty($part['thought'])) {
                continue;
            }
            if (isset($part['text']) && is_string($part['text'])) {
                $chunks[] = $part['text'];
            }
        }
        $text = trim(implode('', $chunks));
        $finishReason = strtoupper((string) ($candidate['finishReason'] ?? ''));
        if ($text === '') {
            if ($finishReason === 'MAX_TOKENS') {
                throw new \RuntimeException('La réponse Google Gemini a atteint la limite de taille (MAX_TOKENS) sur ce morceau très long.');
            }
            throw new \RuntimeException('Réponse vide renvoyée par Google Gemini.');
        }
        return $text;
    }

    /**
     * @param callable(int, string): void $onProgress
     */
    private function callAiStudio(
        string $filePath,
        int $fileSize,
        string $mimeType,
        string $prompt,
        string $apiKey,
        callable $onProgress,
    ): string {
        if ($fileSize > 0 && $fileSize <= self::MAX_INLINE_BYTES) {
            $onProgress(35, 'Envoi de la piste audio à Google Gemini...');
            return $this->generateInlineJson(
                self::AISTUDIO_ROOT.'/v1beta/models',
                $filePath,
                $mimeType,
                $prompt,
                $apiKey,
            );
        }

        $onProgress(14, 'Envoi du fichier volumineux vers Google Gemini Files API...');
        $uploaded = $this->uploadToFilesApi($filePath, $mimeType, $apiKey);
        $fileUri = $uploaded['uri'];
        $fileName = $uploaded['name'];
        try {
            $onProgress(34, 'Préparation du média sur Google Gemini...');
            $this->waitUntilFileActive($fileName, $apiKey);
            $onProgress(55, 'Analyse musicale et synchronisation des paroles par Gemini...');
            return $this->generateFileUriJson($fileUri, $mimeType, $prompt, $apiKey);
        } finally {
            $this->deleteRemoteFile($fileName, $apiKey);
        }
    }

    private function generateInlineJson(
        string $modelsBaseUrl,
        string $filePath,
        string $mimeType,
        string $prompt,
        string $apiKey,
    ): string {
        $rawBytes = @file_get_contents($filePath);
        if ($rawBytes === false || $rawBytes === '') {
            throw new \RuntimeException('Impossible de lire la piste audio temporaire.');
        }

        $base64Audio = base64_encode($rawBytes);
        unset($rawBytes);

        $contents = [
            [
                'role' => 'user',
                'parts' => [
                    [
                        'inlineData' => [
                            'mimeType' => $mimeType,
                            'data' => $base64Audio,
                        ],
                    ],
                    ['text' => $prompt],
                ],
            ],
        ];

        $lastError = 'Erreur Google Gemini.';
        $lastCode = 0;
        foreach ($this->resolveModels() as $model) {
            $payload = json_encode([
                'contents' => $contents,
                'generationConfig' => self::buildGenerationConfig($model),
            ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE);

            $url = $modelsBaseUrl.'/'.$model.':generateContent';
            $headers = [
                'Content-Type: application/json',
                'x-goog-api-key: '.$apiKey,
            ];

            $ch = curl_init($url);
            curl_setopt_array($ch, [
                CURLOPT_POST => true,
                CURLOPT_POSTFIELDS => $payload,
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_TIMEOUT => 360,
                CURLOPT_HTTPHEADER => $headers,
            ]);
            $body = (string) curl_exec($ch);
            $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
            $err = curl_error($ch);

            if ($code === 404) {
                $lastError = $this->formatApiError($code, $body, 'Modèle indisponible');
                $lastCode = $code;
                continue;
            }
            if ($err !== '' || $code < 200 || $code >= 300) {
                throw new \RuntimeException($this->formatApiError($code, $body, $err ?: 'Erreur API Google Gemini'), $code);
            }

            $decoded = json_decode($body, true);
            if (!is_array($decoded)) {
                throw new \RuntimeException('Réponse invalide renvoyée par Google Gemini.');
            }
            return self::extractResponseText($decoded);
        }

        throw new \RuntimeException($lastError, $lastCode);
    }

    /**
     * @return array{name: string, uri: string}
     */
    private function uploadToFilesApi(string $filePath, string $mimeType, string $apiKey): array
    {
        $fileSize = (int) filesize($filePath);
        $initUrl = self::AISTUDIO_ROOT.'/upload/v1beta/files';
        $meta = json_encode(['file' => ['display_name' => basename($filePath)]], JSON_THROW_ON_ERROR);

        $uploadUrl = null;
        $ch = curl_init($initUrl);
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $meta,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 30,
            CURLOPT_HTTPHEADER => [
                'x-goog-api-key: '.$apiKey,
                'X-Goog-Upload-Protocol: resumable',
                'X-Goog-Upload-Command: start',
                'X-Goog-Upload-Header-Content-Length: '.$fileSize,
                'X-Goog-Upload-Header-Content-Type: '.$mimeType,
                'Content-Type: application/json',
            ],
            CURLOPT_HEADERFUNCTION => static function ($curl, string $header) use (&$uploadUrl): int {
                if (stripos($header, 'x-goog-upload-url:') === 0) {
                    $uploadUrl = trim(substr($header, strlen('x-goog-upload-url:')));
                }
                return strlen($header);
            },
        ]);
        $initBody = (string) curl_exec($ch);
        $initCode = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $curlErr = curl_error($ch);

        if ($curlErr !== '' || $initCode < 200 || $initCode >= 300 || !$uploadUrl) {
            throw new \RuntimeException($this->formatApiError($initCode, $initBody, $curlErr ?: 'Échec initialisation upload Google Gemini'), $initCode);
        }

        $fp = fopen($filePath, 'rb');
        if (!$fp) {
            throw new \RuntimeException('Impossible de lire le fichier média temporaire.');
        }
        try {
            $ch2 = curl_init($uploadUrl);
            curl_setopt_array($ch2, [
                CURLOPT_UPLOAD => true,
                CURLOPT_CUSTOMREQUEST => 'POST',
                CURLOPT_INFILE => $fp,
                CURLOPT_INFILESIZE => $fileSize,
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_TIMEOUT => 600,
                CURLOPT_HTTPHEADER => [
                    'Content-Length: '.$fileSize,
                    'X-Goog-Upload-Offset: 0',
                    'X-Goog-Upload-Command: upload, finalize',
                    'Expect:',
                ],
            ]);
            $body = (string) curl_exec($ch2);
            $code = (int) curl_getinfo($ch2, CURLINFO_RESPONSE_CODE);
            $err2 = curl_error($ch2);
        } finally {
            fclose($fp);
        }

        if ($err2 !== '' || $code < 200 || $code >= 300) {
            throw new \RuntimeException($this->formatApiError($code, $body, $err2 ?: 'Échec envoi fichier vers Google Gemini'), $code);
        }

        $decoded = json_decode($body, true);
        $fileObj = is_array($decoded['file'] ?? null) ? $decoded['file'] : $decoded;
        $uri = (string) ($fileObj['uri'] ?? '');
        $name = (string) ($fileObj['name'] ?? '');
        if ($uri === '' || $name === '') {
            throw new \RuntimeException('Réponse inattendue de l’API Google Gemini Files.');
        }

        return ['name' => $name, 'uri' => $uri];
    }

    private function waitUntilFileActive(string $fileName, string $apiKey): void
    {
        $url = self::AISTUDIO_ROOT.'/v1beta/'.ltrim($fileName, '/');
        for ($i = 0; $i < 90; $i++) {
            $ch = curl_init($url);
            curl_setopt_array($ch, [
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_TIMEOUT => 15,
                CURLOPT_HTTPHEADER => ['x-goog-api-key: '.$apiKey],
            ]);
            $body = (string) curl_exec($ch);
            $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);

            if ($code >= 200 && $code < 300) {
                $data = json_decode($body, true);
                $state = strtoupper((string) ($data['state'] ?? 'ACTIVE'));
                if ($state === 'ACTIVE') {
                    return;
                }
                if ($state === 'FAILED') {
                    throw new \RuntimeException('Google Gemini n’a pas pu décoder ce fichier média.');
                }
            }
            sleep(2);
        }
    }

    private function generateFileUriJson(string $fileUri, string $mimeType, string $prompt, string $apiKey): string
    {
        $contents = [
            [
                'role' => 'user',
                'parts' => [
                    ['file_data' => ['mime_type' => $mimeType, 'file_uri' => $fileUri]],
                    ['text' => $prompt],
                ],
            ],
        ];

        $lastError = 'Erreur Google Gemini.';
        $lastCode = 0;
        foreach ($this->resolveModels() as $model) {
            $payload = json_encode([
                'contents' => $contents,
                'generationConfig' => self::buildGenerationConfig($model),
            ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE);

            $url = self::AISTUDIO_ROOT.'/v1beta/models/'.$model.':generateContent';
            $ch = curl_init($url);
            curl_setopt_array($ch, [
                CURLOPT_POST => true,
                CURLOPT_POSTFIELDS => $payload,
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_TIMEOUT => 360,
                CURLOPT_HTTPHEADER => [
                    'Content-Type: application/json',
                    'x-goog-api-key: '.$apiKey,
                ],
            ]);
            $body = (string) curl_exec($ch);
            $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
            $err = curl_error($ch);

            if ($code === 404) {
                $lastError = $this->formatApiError($code, $body, 'Modèle indisponible');
                $lastCode = $code;
                continue;
            }
            if ($err !== '' || $code < 200 || $code >= 300) {
                throw new \RuntimeException($this->formatApiError($code, $body, $err ?: 'Erreur API Google Gemini'), $code);
            }

            $decoded = json_decode($body, true);
            if (!is_array($decoded)) {
                throw new \RuntimeException('Réponse invalide renvoyée par Google Gemini.');
            }
            return self::extractResponseText($decoded);
        }

        throw new \RuntimeException($lastError, $lastCode);
    }

    private function deleteRemoteFile(string $fileName, string $apiKey): void
    {
        try {
            $url = self::AISTUDIO_ROOT.'/v1beta/'.ltrim($fileName, '/');
            $ch = curl_init($url);
            curl_setopt_array($ch, [
                CURLOPT_CUSTOMREQUEST => 'DELETE',
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_TIMEOUT => 10,
                CURLOPT_HTTPHEADER => ['x-goog-api-key: '.$apiKey],
            ]);
            @curl_exec($ch);
        } catch (\Throwable) {
            // Best-effort cleanup only
        }
    }

    /**
     * @return array<string, mixed>
     */
    private function decodeJsonObject(string $raw): array
    {
        $trimmed = trim($raw);
        if (str_starts_with($trimmed, '```')) {
            $trimmed = (string) preg_replace('/^```[a-zA-Z]*\s*|\s*```$/', '', $trimmed);
        }
        $decoded = json_decode($trimmed, true);
        if (is_array($decoded)) {
            return $decoded;
        }
        if (preg_match('/\{.*\}/s', $trimmed, $m)) {
            $decoded2 = json_decode($m[0], true);
            if (is_array($decoded2)) {
                return $decoded2;
            }
        }
        throw new \RuntimeException('Impossible de lire les paroles JSON renvoyées par Google Gemini.');
    }

    private function formatApiError(int $code, string $body, string $fallback): string
    {
        $decoded = json_decode($body, true);
        $apiMsg = is_array($decoded) ? (string) ($decoded['error']['message'] ?? '') : '';
        if ($code === 400 || $code === 401 || $code === 403) {
            return 'Clé API Google refusée (HTTP '.$code.'). '.($apiMsg !== '' ? $apiMsg : $fallback);
        }
        if ($code === 429) {
            return 'Quota Google Gemini temporairement atteint (HTTP 429). Réessaie dans 1 minute.';
        }
        return ($apiMsg !== '' ? $apiMsg : $fallback).' (HTTP '.$code.')';
    }
}
