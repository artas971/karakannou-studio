<?php

declare(strict_types=1);

namespace App\Controller;

use App\Repository\SongRepository;
use App\Security\User;
use App\Service\Database;
use App\Service\GeminiKaraokeService;
use App\Service\MediaMetadataExtractor;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\File\UploadedFile;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpFoundation\StreamedResponse;
use Symfony\Component\Routing\Attribute\Route;
use Symfony\Component\String\Slugger\AsciiSlugger;

/**
 * Integrated KarakAnnou Studio Editor (KaraFun-like timeline, Tap-to-Sync,
 * Canvas 60fps export, optional local AI worker, and 1-click publish to catalogue).
 */
final class StudioEditorController extends AbstractController
{
    private const ALLOWED_MEDIA = [
        'audio/mpeg' => 'mp3',
        'audio/wav' => 'wav',
        'audio/x-wav' => 'wav',
        'video/mp4' => 'mp4',
        'audio/mp4' => 'mp4',
    ];

    public function __construct(
        private readonly Database $database,
        private readonly SongRepository $songs,
        private readonly MediaMetadataExtractor $metadataExtractor,
        private readonly GeminiKaraokeService $gemini,
        private readonly string $projectDir,
        private readonly bool $demoMode,
        private readonly string $environment,
    ) {}

    private function userCanPublish(): bool
    {
        $user = $this->getUser();
        if (!$user instanceof User) {
            return false;
        }
        if (in_array('ROLE_ADMIN', $user->getRoles(), true)) {
            return true;
        }
        return $this->demoMode
            && in_array($this->environment, ['dev', 'test'], true)
            && $user->getPlan() === 'party';
    }

    private function verifyStudioCsrf(Request $request): bool
    {
        $token = (string) ($request->headers->get('X-CSRF-Token') ?: $request->request->getString('_token'));
        return $token !== '' && $this->isCsrfTokenValid('studio_api', $token);
    }

    private function workerScriptPath(): string
    {
        return dirname($this->projectDir).DIRECTORY_SEPARATOR.'scripts'.DIRECTORY_SEPARATOR.'ai_karaoke_worker.py';
    }

    private function resolvePythonBinary(): ?string
    {
        $candidates = [
            'C:\\Users\\artas\\AppData\\Local\\Programs\\Python\\Python310\\python.exe',
            'python',
            'python3',
        ];
        foreach ($candidates as $candidate) {
            if (str_contains($candidate, DIRECTORY_SEPARATOR)) {
                if (is_file($candidate)) {
                    return $candidate;
                }
                continue;
            }
            $probe = DIRECTORY_SEPARATOR === '\\' ? 'where '.$candidate.' 2>NUL' : 'command -v '.$candidate.' 2>/dev/null';
            $found = trim((string) @shell_exec($probe));
            if ($found !== '') {
                $firstLine = trim(strtok($found, "\r\n") ?: '');
                if ($firstLine !== '' && is_file($firstLine)) {
                    return $firstLine;
                }
            }
        }
        return null;
    }

    private function artifactDir(): string
    {
        $dir = $this->projectDir.DIRECTORY_SEPARATOR.'var'.DIRECTORY_SEPARATOR.'studio-tmp';
        if (!is_dir($dir)) {
            mkdir($dir, 0700, true);
        }
        // Best-effort cleanup of expired artifacts (> 15 min)
        $cutoff = time() - 900;
        foreach (glob($dir.DIRECTORY_SEPARATOR.'*.mp3') ?: [] as $file) {
            if (@filemtime($file) !== false && @filemtime($file) < $cutoff) {
                @unlink($file);
            }
        }
        return $dir;
    }

    #[Route('/studio', name: 'app_studio_editor', methods: ['GET'])]
    public function editor(): Response
    {
        return $this->render('studio_editor.html.twig', [
            'can_publish' => $this->userCanPublish(),
        ]);
    }

    #[Route('/admin/studio', name: 'app_admin_studio', methods: ['GET'])]
    public function adminStudioRedirect(): Response
    {
        return $this->redirect('/studio');
    }

    #[Route('/studio/api/publier', name: 'app_studio_api_publish', methods: ['POST'])]
    public function publish(Request $request): JsonResponse
    {
        if (!$this->verifyStudioCsrf($request)) {
            return new JsonResponse(['error' => 'Jeton de sécurité expiré. Recharge la page du studio.'], 403);
        }
        if (!$this->userCanPublish()) {
            return new JsonResponse(['error' => 'La publication dans le catalogue nécessite un compte Administrateur ou Party démo.'], 403);
        }

        $title = mb_substr(trim($request->request->getString('title')), 0, 120);
        $artist = mb_substr(trim($request->request->getString('artist')), 0, 100);
        if (mb_strlen($title) < 2 || mb_strlen($artist) < 2) {
            return new JsonResponse(['error' => 'Indique un titre et un artiste (2 caractères minimum).'], 422);
        }

        $file = $request->files->get('media');
        if (!$file instanceof UploadedFile || !$file->isValid() || $file->getSize() > 500 * 1024 * 1024) {
            return new JsonResponse(['error' => 'Fichier média invalide ou supérieur à 500 Mo.'], 422);
        }

        $mime = (string) (new \finfo(FILEINFO_MIME_TYPE))->file($file->getPathname());
        if (!isset(self::ALLOWED_MEDIA[$mime])) {
            return new JsonResponse(['error' => 'Formats acceptés pour le catalogue : MP3, WAV ou MP4.'], 422);
        }

        [$lyrics, $lrcError] = SongRepository::parseLrc($request->request->getString('lyrics'));
        if ($lrcError !== null) {
            return new JsonResponse(['error' => $lrcError], 422);
        }
        if ($lyrics === []) {
            $lyrics = [['time' => 0.0, 'text' => $title.' — '.$artist]];
        }

        $mediaDir = $this->projectDir.'/var/media';
        if (!is_dir($mediaDir)) {
            mkdir($mediaDir, 0700, true);
        }
        $ext = self::ALLOWED_MEDIA[$mime];
        $filename = bin2hex(random_bytes(20)).'.'.$ext;
        $file->move($mediaDir, $filename);
        $destPath = $mediaDir.'/'.$filename;

        $duration = $this->metadataExtractor->extractDurationSeconds($destPath, $mime);
        if ($duration === null || $duration <= 0) {
            $duration = max(1, min(7200, $request->request->getInt('duration', 30)));
        }

        $db = $this->database->connection();
        $baseSlug = strtolower((new AsciiSlugger())->slug($title)->toString()) ?: 'karaoke';
        $slug = $baseSlug;
        $attempt = 1;
        while ($db->fetchOne('SELECT 1 FROM songs WHERE slug = ?', [$slug])) {
            $slug = $baseSlug.'-'.(++$attempt);
        }

        $album = mb_substr(trim($request->request->getString('album')), 0, 120);
        $language = trim($request->request->getString('language')) ?: 'Français';
        if (!in_array($language, SongRepository::LANGUAGES, true)) {
            $language = 'Français';
        }
        $genre = trim($request->request->getString('genre')) ?: 'Pop';
        if (!in_array($genre, SongRepository::GENRES, true)) {
            $genre = 'Pop';
        }
        $difficulty = trim($request->request->getString('difficulty')) ?: 'Moyen';
        if (!in_array($difficulty, SongRepository::DIFFICULTIES, true)) {
            $difficulty = 'Moyen';
        }

        $db->insert('songs', [
            'slug' => $slug,
            'title' => $title,
            'artist' => $artist,
            'album' => $album,
            'release_year' => (int) date('Y'),
            'language' => $language,
            'genre' => $genre,
            'duration' => $duration,
            'bpm' => max(40, min(240, $request->request->getInt('bpm', 110))),
            'difficulty' => $difficulty,
            'premium' => 0,
            'artwork' => '/assets/covers/08.svg',
            'color' => '#ff705b',
            'description' => 'Créé dans le Studio Éditeur KarakAnnou.',
            'media_file' => $filename,
            'media_mime' => $mime === 'audio/x-wav' ? 'audio/wav' : ($mime === 'audio/mp4' ? 'video/mp4' : $mime),
            'lyrics' => json_encode($lyrics, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE),
            'created_at' => gmdate('c'),
        ]);

        $id = (int) $db->lastInsertId();
        return new JsonResponse([
            'id' => $id,
            'slug' => $slug,
            'title' => $title,
            'url' => '/chanter/'.$slug,
        ], 201);
    }

    #[Route('/studio/api/ai-status', name: 'app_studio_api_ai_status', methods: ['GET'])]
    public function aiStatus(): JsonResponse
    {
        $localAvailable = is_file($this->workerScriptPath()) && $this->resolvePythonBinary() !== null;
        $geminiConfigured = $this->gemini->isConfigured();
        $provider = $geminiConfigured ? 'gemini' : ($localAvailable ? 'local' : 'none');

        $engines = ['browser-dsp'];
        if ($geminiConfigured) {
            array_unshift($engines, 'gemini');
        }
        if ($localAvailable) {
            $engines[] = 'demucs';
            $engines[] = 'dsp-fast';
        }

        return new JsonResponse([
            'available' => $geminiConfigured || $localAvailable,
            'provider' => $provider,
            'geminiConfigured' => $geminiConfigured,
            'geminiKeyKind' => $this->gemini->keyKind(),
            'geminiMasked' => $this->gemini->maskedKey(),
            'localPythonAvailable' => $localAvailable,
            'engines' => array_values(array_unique($engines)),
            'models' => $geminiConfigured
                ? $this->gemini->resolveModels()
                : ($localAvailable ? ['tiny', 'base', 'small', 'medium', 'large-v3'] : []),
        ]);
    }

    #[Route('/studio/api/gemini-key', name: 'app_studio_api_gemini_key', methods: ['POST'])]
    public function saveGeminiKey(Request $request): JsonResponse
    {
        if (!$this->verifyStudioCsrf($request)) {
            return new JsonResponse(['error' => 'Jeton de sécurité expiré. Recharge la page.'], 403);
        }

        $body = json_decode((string) $request->getContent(), true);
        if (!is_array($body)) {
            $body = [
                'apiKey' => $request->request->getString('apiKey'),
                'clear' => $request->request->getBoolean('clear'),
            ];
        }

        if (!empty($body['clear'])) {
            $this->gemini->clearApiKey();
            return new JsonResponse([
                'configured' => $this->gemini->isConfigured(),
                'kind' => $this->gemini->keyKind(),
                'masked' => $this->gemini->maskedKey(),
            ]);
        }

        $rawKey = GeminiKaraokeService::sanitizeApiKey((string) ($body['apiKey'] ?? ''));
        if (!preg_match('/^[A-Za-z0-9._-]{20,180}$/', $rawKey)) {
            return new JsonResponse([
                'error' => 'Format de clé API Google invalide (formats acceptés : AIza... ou AQ.Ab... sans espaces).',
            ], 422);
        }
        if (str_starts_with($rawKey, 'AQ') && !str_starts_with($rawKey, 'AQ.')) {
            return new JsonResponse([
                'error' => 'Ta clé Vertex AI doit conserver le point après « AQ » (ex : AQ.Ab8RN...). Recolle-la en entier.',
            ], 422);
        }

        $this->gemini->saveApiKey($rawKey);
        return new JsonResponse([
            'configured' => true,
            'kind' => $this->gemini->keyKind(),
            'masked' => $this->gemini->maskedKey(),
        ]);
    }

    #[Route('/studio/api/ai-artifact', name: 'app_studio_api_ai_artifact', methods: ['GET'])]
    public function aiArtifact(Request $request): Response
    {
        $token = $request->query->getString('token');
        if (!preg_match('/^[a-f0-9]{32}$/', $token)) {
            return new JsonResponse(['error' => 'Jeton invalide.'], 400);
        }
        $path = $this->artifactDir().DIRECTORY_SEPARATOR.$token.'.mp3';
        if (!is_file($path)) {
            return new JsonResponse(['error' => 'Fichier IA introuvable ou expiré.'], 404);
        }
        $response = new BinaryFileResponse($path);
        $response->headers->set('Content-Type', 'audio/mpeg');
        $response->deleteFileAfterSend(true);
        return $response;
    }

    #[Route('/studio/api/ai-process', name: 'app_studio_api_ai_process', methods: ['POST'])]
    public function aiProcess(Request $request): Response
    {
        if (!$this->verifyStudioCsrf($request)) {
            return new JsonResponse(['type' => 'error', 'message' => 'Jeton CSRF invalide.'], 403);
        }

        $cfg = [
            'mode' => 'full',
            'provider' => 'auto',
            'sepEngine' => 'demucs',
            'whisperModel' => 'small',
            'language' => 'auto',
            'referenceLyrics' => '',
            'ext' => 'mp3',
            'durationSec' => 0,
        ];
        $rawCfg = (string) $request->headers->get('x-ai-config', '');
        if ($rawCfg !== '') {
            $decoded = json_decode((string) base64_decode($rawCfg, true), true);
            if (is_array($decoded)) {
                $cfg = array_merge($cfg, $decoded);
            }
        }

        $mode = in_array($cfg['mode'], ['full', 'separate-only', 'sync-only'], true) ? $cfg['mode'] : 'full';
        $providerReq = in_array($cfg['provider'] ?? 'auto', ['auto', 'gemini', 'local'], true) ? (string) $cfg['provider'] : 'auto';
        $sepEngine = in_array($cfg['sepEngine'], ['demucs', 'dsp-fast', 'browser-dsp'], true) ? $cfg['sepEngine'] : 'demucs';
        $whisperModel = in_array($cfg['whisperModel'], ['tiny', 'base', 'small', 'medium', 'large-v3'], true) ? $cfg['whisperModel'] : 'small';
        $language = in_array($cfg['language'], ['auto', 'fr', 'en', 'es', 'ja', 'ko'], true) ? $cfg['language'] : 'auto';
        $ext = preg_replace('/[^a-z0-9]/i', '', (string) $cfg['ext']) ?: 'mp3';
        if (!in_array(strtolower($ext), ['mp3', 'wav', 'mp4', 'm4a', 'ogg', 'webm'], true)) {
            $ext = 'mp3';
        }

        $maxBytes = 500 * 1024 * 1024;
        $contentLength = (int) $request->headers->get('Content-Length', '0');
        if ($contentLength > $maxBytes) {
            return new JsonResponse(['type' => 'error', 'message' => 'Fichier média trop volumineux (500 Mo max).'], 413);
        }

        $tempDir = sys_get_temp_dir().DIRECTORY_SEPARATOR.'karakannou-ai-'.bin2hex(random_bytes(8));
        $outDir = $tempDir.DIRECTORY_SEPARATOR.'out';
        mkdir($outDir, 0700, true);
        $inputPath = $tempDir.DIRECTORY_SEPARATOR.'input.'.$ext;

        $writtenBytes = 0;
        $inStream = $request->getContent(true);
        $outFp = fopen($inputPath, 'wb');
        if (is_resource($inStream) && is_resource($outFp)) {
            $copied = stream_copy_to_stream($inStream, $outFp, $maxBytes + 1);
            fclose($outFp);
            $writtenBytes = is_int($copied) ? $copied : 0;
        } else {
            if (is_resource($outFp)) {
                fclose($outFp);
            }
            $raw = (string) $request->getContent();
            $writtenBytes = strlen($raw);
            if ($writtenBytes > 0 && $writtenBytes <= $maxBytes) {
                file_put_contents($inputPath, $raw);
            }
        }

        if ($writtenBytes <= 0 || $writtenBytes > $maxBytes) {
            $this->cleanupDir($tempDir);
            return new JsonResponse(['type' => 'error', 'message' => 'Fichier média vide ou supérieur à 500 Mo.'], 400);
        }

        $useGemini = ($providerReq === 'gemini')
            || ($providerReq === 'auto' && $this->gemini->isConfigured());

        if ($useGemini) {
            if (!$this->gemini->isConfigured()) {
                $this->cleanupDir($tempDir);
                return new JsonResponse(['type' => 'error', 'message' => 'Configure ta clé API Google Gemini dans l’onglet IA pour lancer la synchronisation automatique.'], 400);
            }

            $detectedMime = (string) ((new \finfo(FILEINFO_MIME_TYPE))->file($inputPath) ?: 'audio/mpeg');
            if ($detectedMime === 'application/octet-stream') {
                $detectedMime = match (strtolower($ext)) {
                    'wav' => 'audio/wav',
                    'mp4' => 'video/mp4',
                    'm4a' => 'audio/mp4',
                    'ogg' => 'audio/ogg',
                    'webm' => 'video/webm',
                    default => 'audio/mpeg',
                };
            }
            $detectedMime = GeminiKaraokeService::normalizeMimeType($detectedMime);

            $probedDur = $this->metadataExtractor->extractDurationSeconds($inputPath, $detectedMime);
            $durationSec = $probedDur && $probedDur > 0
                ? (float) $probedDur
                : max(10.0, (float) ($cfg['durationSec'] ?? 60));

            $refLyrics = trim((string) ($cfg['referenceLyrics'] ?? ''));
            $geminiService = $this->gemini;

            $response = new StreamedResponse(function () use ($geminiService, $inputPath, $detectedMime, $language, $refLyrics, $durationSec, $tempDir): void {
                @set_time_limit(0);
                $emit = static function (array $event): void {
                    echo json_encode($event, JSON_UNESCAPED_UNICODE)."\n";
                    @ob_flush();
                    @flush();
                };
                try {
                    $result = $geminiService->transcribeAndAlign(
                        $inputPath,
                        $detectedMime,
                        $language,
                        $refLyrics,
                        $durationSec,
                        static function (int $pct, string $stage) use ($emit): void {
                            $emit(['type' => 'progress', 'pct' => $pct, 'stage' => $stage]);
                        },
                    );
                    $emit([
                        'type' => 'result',
                        'durationSec' => $durationSec,
                        'detectedLanguage' => $result['language'],
                        'hasStems' => false,
                        'lines' => $result['lines'],
                    ]);
                } catch (\Throwable $e) {
                    $emit(['type' => 'error', 'message' => $e->getMessage()]);
                } finally {
                    $this->cleanupDir($tempDir);
                }
            });
            $response->headers->set('Content-Type', 'application/x-ndjson; charset=utf-8');
            $response->headers->set('Cache-Control', 'no-cache');
            return $response;
        }

        $python = $this->resolvePythonBinary();
        $worker = $this->workerScriptPath();
        if ($python === null || !is_file($worker)) {
            $this->cleanupDir($tempDir);
            return new JsonResponse(['type' => 'error', 'message' => 'Active ta clé API Google Gemini dans l’onglet IA (aucun Python local requis).'], 503);
        }

        $localSep = $sepEngine === 'demucs' ? 'demucs' : 'dsp-fast';
        $cmd = [$python, $worker, '--input', $inputPath, '--out-dir', $outDir, '--mode', $mode, '--sep-engine', $localSep, '--whisper-model', $whisperModel, '--language', $language];
        $refLyrics = trim((string) ($cfg['referenceLyrics'] ?? ''));
        if ($refLyrics !== '') {
            $lyricsFile = $tempDir.DIRECTORY_SEPARATOR.'lyrics.txt';
            file_put_contents($lyricsFile, $refLyrics);
            $cmd[] = '--lyrics-file';
            $cmd[] = $lyricsFile;
        }

        $artifactDir = $this->artifactDir();
        $response = new StreamedResponse(function () use ($cmd, $tempDir, $outDir, $artifactDir): void {
            @set_time_limit(0);
            $env = array_merge($_ENV, [
                'KMP_DUPLICATE_LIB_OK' => 'TRUE',
                'PYTHONIOENCODING' => 'utf-8',
                'PYTHONUTF8' => '1',
            ]);
            $proc = @proc_open($cmd, [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, null, $env);
            if (!is_resource($proc)) {
                echo json_encode(['type' => 'error', 'message' => 'Impossible de démarrer le moteur IA Python.'])."\n";
                @flush();
                $this->cleanupDir($tempDir);
                return;
            }

            $sentTerminal = false;
            while (($line = fgets($pipes[1])) !== false) {
                $trimmed = trim($line);
                if ($trimmed === '') {
                    continue;
                }
                $parsed = json_decode($trimmed, true);
                if (!is_array($parsed)) {
                    continue;
                }
                if (($parsed['type'] ?? '') === 'result') {
                    $sentTerminal = true;
                    foreach (['instrumental' => 'instrumentalToken', 'vocals' => 'vocalsToken'] as $stem => $key) {
                        $stemPath = $outDir.DIRECTORY_SEPARATOR.$stem.'.mp3';
                        if (is_file($stemPath)) {
                            $tok = bin2hex(random_bytes(16));
                            if (@rename($stemPath, $artifactDir.DIRECTORY_SEPARATOR.$tok.'.mp3') || @copy($stemPath, $artifactDir.DIRECTORY_SEPARATOR.$tok.'.mp3')) {
                                $parsed[$key] = $tok;
                            }
                        }
                    }
                    echo json_encode($parsed, JSON_UNESCAPED_UNICODE)."\n";
                } else {
                    if (($parsed['type'] ?? '') === 'error') {
                        $sentTerminal = true;
                    }
                    echo $trimmed."\n";
                }
                @ob_flush();
                @flush();
            }

            $stderr = stream_get_contents($pipes[2]) ?: '';
            fclose($pipes[1]);
            fclose($pipes[2]);
            $exitCode = proc_close($proc);

            if (!$sentTerminal) {
                echo json_encode([
                    'type' => 'error',
                    'message' => mb_substr(trim($stderr), -400) ?: 'Le moteur IA s’est terminé avec le code '.$exitCode,
                ], JSON_UNESCAPED_UNICODE)."\n";
                @ob_flush();
                @flush();
            }
            $this->cleanupDir($tempDir);
        });

        $response->headers->set('Content-Type', 'application/x-ndjson; charset=utf-8');
        $response->headers->set('Cache-Control', 'no-cache');
        return $response;
    }

    #[Route('/studio/api/export-mp4', name: 'app_studio_api_export_mp4', methods: ['POST'])]
    public function exportMp4(Request $request): Response
    {
        if (!$this->verifyStudioCsrf($request)) {
            return new JsonResponse(['error' => 'Jeton CSRF invalide.'], 403);
        }
        $probe = DIRECTORY_SEPARATOR === '\\' ? 'where ffmpeg 2>NUL' : 'command -v ffmpeg 2>/dev/null';
        $ffmpeg = trim(strtok(trim((string) @shell_exec($probe)), "\r\n") ?: '');
        if ($ffmpeg === '' || !is_file($ffmpeg)) {
            return new JsonResponse(['error' => 'FFmpeg non installé : téléchargement WebM navigateur utilisé.'], 503);
        }

        $body = $request->getContent();
        if ($body === '') {
            return new JsonResponse(['error' => 'Flux vidéo vide.'], 400);
        }

        $tempDir = sys_get_temp_dir().DIRECTORY_SEPARATOR.'karakannou-mp4-'.bin2hex(random_bytes(8));
        mkdir($tempDir, 0700, true);
        $inFile = $tempDir.DIRECTORY_SEPARATOR.'input.webm';
        $outFile = $tempDir.DIRECTORY_SEPARATOR.'output.mp4';
        file_put_contents($inFile, $body);

        $cmd = [$ffmpeg, '-y', '-i', $inFile, '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-r', '60', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', $outFile];
        $proc = @proc_open($cmd, [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        if (!is_resource($proc)) {
            $this->cleanupDir($tempDir);
            return new JsonResponse(['error' => 'Impossible de lancer FFmpeg.'], 500);
        }
        stream_get_contents($pipes[1]);
        stream_get_contents($pipes[2]);
        fclose($pipes[1]);
        fclose($pipes[2]);
        $code = proc_close($proc);

        if ($code !== 0 || !is_file($outFile)) {
            $this->cleanupDir($tempDir);
            return new JsonResponse(['error' => 'Échec transcodage FFmpeg.'], 500);
        }

        $mp4 = (string) file_get_contents($outFile);
        $this->cleanupDir($tempDir);
        return new Response($mp4, 200, [
            'Content-Type' => 'video/mp4',
            'Content-Length' => (string) strlen($mp4),
        ]);
    }

    private function cleanupDir(string $dir): void
    {
        if (!is_dir($dir)) {
            return;
        }
        $items = new \RecursiveIteratorIterator(
            new \RecursiveDirectoryIterator($dir, \FilesystemIterator::SKIP_DOTS),
            \RecursiveIteratorIterator::CHILD_FIRST,
        );
        foreach ($items as $item) {
            $item->isDir() ? @rmdir($item->getPathname()) : @unlink($item->getPathname());
        }
        @rmdir($dir);
    }
}
