<?php

declare(strict_types=1);

namespace App\Tests;

use App\Security\User;
use App\Service\Database;
use App\Service\GeminiKaraokeService;
use Doctrine\DBAL\Connection;
use Symfony\Bundle\FrameworkBundle\KernelBrowser;
use Symfony\Bundle\FrameworkBundle\Test\WebTestCase;
use Symfony\Component\HttpFoundation\File\UploadedFile;

final class StudioEditorIntegrationTest extends WebTestCase
{
    private const PASSWORD = 'Studio-Editor-Test-Password-971';
    private KernelBrowser $browser;
    private Connection $db;
    /** @var list<string> */
    private array $tempFiles = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->browser = self::createClient(['environment' => 'test', 'debug' => false]);
        $database = self::getContainer()->get(Database::class);
        $database->migrate();
        $this->db = $database->connection();

        foreach (['webhook_events', 'password_resets', 'plays', 'queue_entries', 'event_participants', 'room_members', 'rooms', 'playlist_songs', 'playlists', 'favorites', 'songs', 'users'] as $table) {
            $this->db->executeStatement('DELETE FROM '.$table);
        }
        if (self::getContainer()->has('cache.rate_limiter')) {
            self::getContainer()->get('cache.rate_limiter')->clear();
        }

        foreach ([1 => ['free', ['ROLE_USER']], 2 => ['party', ['ROLE_USER']], 3 => ['party', ['ROLE_ADMIN']]] as $id => [$plan, $roles]) {
            $this->db->insert('users', [
                'id' => $id,
                'email' => 'studio-user'.$id.'@example.test',
                'display_name' => 'Studio Test '.$id,
                'password' => password_hash(self::PASSWORD, PASSWORD_BCRYPT, ['cost' => 4]),
                'roles' => json_encode($roles, JSON_THROW_ON_ERROR),
                'plan' => $plan,
                'subscription_status' => $plan === 'free' ? 'inactive' : 'demo',
                'subscription_until' => $plan === 'free' ? null : time() + 86400,
                'risk_blocked' => 0,
                'created_at' => gmdate('c'),
            ]);
        }
    }

    protected function tearDown(): void
    {
        $geminiKeyFile = dirname(__DIR__).'/var/gemini.key';
        if (is_file($geminiKeyFile)) {
            @unlink($geminiKeyFile);
        }
        unset($_SERVER['GEMINI_API_KEY'], $_ENV['GEMINI_API_KEY']);
        foreach ($this->tempFiles as $path) {
            if (is_file($path)) {
                @unlink($path);
            }
        }
        if (isset($this->db)) {
            $this->db->close();
        }
        parent::tearDown();
    }

    private function loginAs(int $id): void
    {
        $row = $this->db->fetchAssociative('SELECT * FROM users WHERE id = ?', [$id]);
        self::assertIsArray($row);
        $this->browser->loginUser(new User($row));
    }

    private function createTempWav(): string
    {
        $sampleRate = 8000;
        $pcm = str_repeat("\0", 2 * $sampleRate * 2);
        $wav = 'RIFF'.pack('V', 36 + strlen($pcm)).'WAVEfmt '.pack('VvvVVvv', 16, 1, 1, $sampleRate, $sampleRate * 2, 2, 16).'data'.pack('V', strlen($pcm)).$pcm;
        $tmp = tempnam(sys_get_temp_dir(), 'ka-studio-').'.wav';
        file_put_contents($tmp, $wav);
        $this->tempFiles[] = $tmp;
        return $tmp;
    }

    public function testStudioRequiresLoginAndServesIntegratedReactBundle(): void
    {
        $this->browser->request('GET', '/studio');
        self::assertResponseRedirects('/connexion');

        $this->loginAs(2);
        $crawler = $this->browser->request('GET', '/studio');
        self::assertResponseIsSuccessful();
        $root = $crawler->filter('#studio-root');
        self::assertSame(1, $root->count());
        self::assertSame('/studio/api', $root->attr('data-api-base'));
        self::assertSame('1', $root->attr('data-can-publish'));
        self::assertNotEmpty($root->attr('data-csrf'));
        self::assertStringContainsString('/assets/studio/studio-app.js', (string) $this->browser->getResponse()->getContent());
        self::assertStringContainsString('/assets/studio/studio-app.css', (string) $this->browser->getResponse()->getContent());

        $csp = (string) $this->browser->getResponse()->headers->get('Content-Security-Policy');
        self::assertStringContainsString("script-src 'self'", $csp);
        self::assertStringContainsString("object-src 'none'", $csp);

        // AI status endpoint works cleanly
        $this->browser->request('GET', '/studio/api/ai-status');
        self::assertResponseIsSuccessful();
        $ai = json_decode((string) $this->browser->getResponse()->getContent(), true, 512, JSON_THROW_ON_ERROR);
        self::assertArrayHasKey('available', $ai);
        self::assertIsBool($ai['available']);

        // Admin alias redirects cleanly
        $this->loginAs(3);
        $this->browser->request('GET', '/admin/studio');
        self::assertResponseRedirects('/studio');
    }

    public function testStudioDirectPublishEnforcesCsrfPermissionsAndCreatesPlayableSong(): void
    {
        // Free user cannot publish even with valid CSRF
        $this->loginAs(1);
        $freeCrawler = $this->browser->request('GET', '/studio');
        $freeCsrf = (string) $freeCrawler->filter('#studio-root')->attr('data-csrf');
        self::assertSame('0', $freeCrawler->filter('#studio-root')->attr('data-can-publish'));

        $this->browser->request('POST', '/studio/api/publier', [
            '_token' => $freeCsrf,
            'title' => 'Interdit',
            'artist' => 'Test',
        ]);
        self::assertResponseStatusCodeSame(403);

        // Party demo user rejected without CSRF
        $this->loginAs(2);
        $partyCrawler = $this->browser->request('GET', '/studio');
        $partyCsrf = (string) $partyCrawler->filter('#studio-root')->attr('data-csrf');

        $this->browser->request('POST', '/studio/api/publier', [
            'title' => 'Sans Token',
            'artist' => 'Test',
        ]);
        self::assertResponseStatusCodeSame(403);

        // Party demo user publishes valid WAV + LRC cleanly
        $wavPath = $this->createTempWav();
        $uploaded = new UploadedFile($wavPath, 'studio-track.wav', 'audio/wav', null, true);

        $this->browser->request('POST', '/studio/api/publier', [
            '_token' => $partyCsrf,
            'title' => 'Ma Création Studio',
            'artist' => 'Papa & Famille',
            'duration' => '2',
            'lyrics' => "[00:00.00] Première ligne studio\n[00:01.20] Deuxième ligne karaoké",
        ], [
            'media' => $uploaded,
        ], [
            'HTTP_ACCEPT' => 'application/json',
            'HTTP_X_CSRF_TOKEN' => $partyCsrf,
        ]);

        self::assertResponseStatusCodeSame(201);
        $json = json_decode((string) $this->browser->getResponse()->getContent(), true, 512, JSON_THROW_ON_ERROR);
        self::assertSame('Ma Création Studio', $json['title']);
        self::assertSame('ma-creation-studio', $json['slug']);
        self::assertSame('/chanter/ma-creation-studio', $json['url']);

        // Remember generated media file for cleanup
        $mediaFile = (string) $this->db->fetchOne('SELECT media_file FROM songs WHERE id = ?', [$json['id']]);
        self::assertNotEmpty($mediaFile);
        $this->tempFiles[] = dirname(__DIR__).'/var/media/'.$mediaFile;

        // Published song is immediately visible in catalogue and playable in KarakAnnou player
        $catCrawler = $this->browser->request('GET', '/catalogue?q=Papa');
        self::assertResponseIsSuccessful();
        self::assertStringContainsString('Ma Création Studio', $catCrawler->text());

        $playCrawler = $this->browser->request('GET', $json['url']);
        self::assertResponseIsSuccessful();
        self::assertStringContainsString('Première ligne studio', $playCrawler->text());
    }

    public function testGeminiKeyStorageMaskingAndLineNormalization(): void
    {
        $this->loginAs(2);
        $crawler = $this->browser->request('GET', '/studio');
        $csrf = (string) $crawler->filter('#studio-root')->attr('data-csrf');

        // Rejects missing CSRF
        $this->browser->request('POST', '/studio/api/gemini-key', [], [], [
            'CONTENT_TYPE' => 'application/json',
        ], json_encode(['apiKey' => 'AIzaSyDemoTestKey1234567890ABCD'], JSON_THROW_ON_ERROR));
        self::assertResponseStatusCodeSame(403);

        // Rejects malformed key
        $this->browser->request('POST', '/studio/api/gemini-key', [], [], [
            'CONTENT_TYPE' => 'application/json',
            'HTTP_X_CSRF_TOKEN' => $csrf,
        ], json_encode(['apiKey' => 'short'], JSON_THROW_ON_ERROR));
        self::assertResponseStatusCodeSame(422);

        // Rejects Vertex AI key missing the dot after AQ
        $this->browser->request('POST', '/studio/api/gemini-key', [], [], [
            'CONTENT_TYPE' => 'application/json',
            'HTTP_X_CSRF_TOKEN' => $csrf,
        ], json_encode(['apiKey' => 'AQAb8RNDemoTestKey1234567890ABCD'], JSON_THROW_ON_ERROR));
        self::assertResponseStatusCodeSame(422);

        // Saves valid AI Studio key privately and never leaks full key on ai-status
        $fakeKey = 'AIzaSyDemoTestKey1234567890ABCD';
        $this->browser->request('POST', '/studio/api/gemini-key', [], [], [
            'CONTENT_TYPE' => 'application/json',
            'HTTP_X_CSRF_TOKEN' => $csrf,
        ], json_encode(['apiKey' => $fakeKey], JSON_THROW_ON_ERROR));
        self::assertResponseIsSuccessful();

        $this->browser->request('GET', '/studio/api/ai-status');
        self::assertResponseIsSuccessful();
        $rawStatus = (string) $this->browser->getResponse()->getContent();
        self::assertStringNotContainsString($fakeKey, $rawStatus);
        $status = json_decode($rawStatus, true, 512, JSON_THROW_ON_ERROR);
        self::assertTrue($status['available']);
        self::assertTrue($status['geminiConfigured']);
        self::assertSame('gemini', $status['provider']);
        self::assertSame('aistudio', $status['geminiKeyKind']);
        self::assertSame('AIzaS••••ABCD', $status['geminiMasked']);
        self::assertSame('gemini-3.8-flash', $status['models'][0] ?? null);
        self::assertNotContains('gemini-2.0-flash', $status['models']);

        // Saves valid Vertex AI Express Mode key (AQ.Ab...) and detects kind=vertex
        $vertexKey = 'AQ.Ab8RNDemoTestKey1234567890ABCD';
        $this->browser->request('POST', '/studio/api/gemini-key', [], [], [
            'CONTENT_TYPE' => 'application/json',
            'HTTP_X_CSRF_TOKEN' => $csrf,
        ], json_encode(['apiKey' => $vertexKey], JSON_THROW_ON_ERROR));
        self::assertResponseIsSuccessful();

        $this->browser->request('GET', '/studio/api/ai-status');
        self::assertResponseIsSuccessful();
        $rawVertexStatus = (string) $this->browser->getResponse()->getContent();
        self::assertStringNotContainsString($vertexKey, $rawVertexStatus);
        $vertexStatus = json_decode($rawVertexStatus, true, 512, JSON_THROW_ON_ERROR);
        self::assertTrue($vertexStatus['available']);
        self::assertSame('vertex', $vertexStatus['geminiKeyKind']);
        self::assertSame('AQ.Ab••••ABCD', $vertexStatus['geminiMasked']);

        // Clear key cleanly
        $this->browser->request('POST', '/studio/api/gemini-key', [], [], [
            'CONTENT_TYPE' => 'application/json',
            'HTTP_X_CSRF_TOKEN' => $csrf,
        ], json_encode(['clear' => true], JSON_THROW_ON_ERROR));
        self::assertResponseIsSuccessful();

        // API key sanitization strips UTF-8 BOM, quotes, and .env assignment prefixes
        self::assertSame(
            'AIzaSyDemoTestKey1234567890ABCD',
            GeminiKaraokeService::sanitizeApiKey("\xEF\xBB\xBFGEMINI_API_KEY=\"AIzaSyDemoTestKey1234567890ABCD\"\r\n"),
        );

        // Gemini 3.x generationConfig omits deprecated temperature and sets maxOutputTokens + thinkingLevel LOW
        $genCfg = GeminiKaraokeService::buildGenerationConfig('gemini-3.8-flash');
        self::assertSame('application/json', $genCfg['responseMimeType']);
        self::assertSame(65536, $genCfg['maxOutputTokens']);
        self::assertSame('LOW', $genCfg['thinkingConfig']['thinkingLevel'] ?? null);
        self::assertArrayNotHasKey('temperature', $genCfg);

        // Response extractor skips hidden thought parts and extracts the JSON payload
        $extracted = GeminiKaraokeService::extractResponseText([
            'candidates' => [[
                'finishReason' => 'STOP',
                'content' => [
                    'parts' => [
                        ['thought' => true, 'text' => 'Internal reasoning...'],
                        ['text' => '{"language":"fr","lines":[]}'],
                    ],
                ],
            ]],
        ]);
        self::assertSame('{"language":"fr","lines":[]}', $extracted);

        // MIME normalization maps Windows finfo aliases (audio/x-wav, audio/x-m4a) to Gemini-canonical types
        self::assertSame('audio/wav', GeminiKaraokeService::normalizeMimeType('audio/x-wav'));
        self::assertSame('audio/wav', GeminiKaraokeService::normalizeMimeType('audio/vnd.wave'));
        self::assertSame('audio/mp4', GeminiKaraokeService::normalizeMimeType('audio/x-m4a'));
        self::assertSame('video/mp4', GeminiKaraokeService::normalizeMimeType('video/mp4; codecs=avc1'));

        // Line normalization handles fallback text interpolation + chronological ordering
        $normalized = GeminiKaraokeService::normalizeLines([
            ['singer' => 'singer2', 'startTime' => 10.0, 'endTime' => 12.0, 'text' => 'Deuxième ligne'],
            ['singer' => 'invalid', 'startTime' => 2.0, 'endTime' => 4.0, 'words' => [
                ['text' => 'Première', 'startTime' => 2.0, 'endTime' => 3.0],
                ['text' => 'phrase', 'startTime' => 3.1, 'endTime' => 4.0],
            ]],
        ], 60.0);
        self::assertCount(2, $normalized);
        self::assertSame('solo', $normalized[0]['singer']);
        self::assertSame('Première', $normalized[0]['words'][0]['text']);
        self::assertSame('singer2', $normalized[1]['singer']);
        self::assertCount(2, $normalized[1]['words']);
    }
}
