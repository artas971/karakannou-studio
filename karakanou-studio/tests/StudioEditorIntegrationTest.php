<?php

declare(strict_types=1);

namespace App\Tests;

use App\Security\User;
use App\Service\Database;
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
}
