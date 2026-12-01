<?php

declare(strict_types=1);

namespace App\Tests;

use App\Security\User;
use App\Security\UserProvider;
use App\Service\Database;
use Doctrine\DBAL\Connection;
use PHPUnit\Framework\Attributes\DataProvider;
use Symfony\Bundle\FrameworkBundle\KernelBrowser;
use Symfony\Bundle\FrameworkBundle\Test\WebTestCase;
use Symfony\Component\HttpFoundation\File\UploadedFile;
use Symfony\Component\HttpFoundation\RequestStack;
use Symfony\Component\Security\Csrf\CsrfTokenManagerInterface;

final class StudioSecurityTest extends WebTestCase
{
    private const PASSWORD = 'A-strong-test-password-971';
    private const ROOM_A = 'AAAABBBBCCCCDDDD';
    private const ROOM_B = '1111222233334444';
    private KernelBrowser $browser;
    private Connection $db;

    protected function setUp(): void
    {
        parent::setUp();
        self::assertSame('test', $_SERVER['APP_ENV']);
        self::assertSame('var/test.sqlite', $_SERVER['DATABASE_PATH']);
        $this->browser = self::createClient(['environment' => 'test', 'debug' => false]);
        $database = self::getContainer()->get(Database::class);
        $database->migrate();
        $this->db = $database->connection();
        self::assertSame(dirname(__DIR__).'/var/test.sqlite', $this->db->getParams()['path']);
        foreach (['webhook_events', 'password_resets', 'plays', 'queue_entries', 'event_participants', 'room_members', 'rooms', 'playlist_songs', 'playlists', 'favorites', 'songs', 'users'] as $table) {
            $this->db->executeStatement('DELETE FROM '.$table);
        }
        if (self::getContainer()->has('cache.rate_limiter')) {
            self::getContainer()->get('cache.rate_limiter')->clear();
        }
        foreach ([1 => 'free', 2 => 'party', 3 => 'party', 4 => 'free'] as $id => $plan) {
            $this->db->insert('users', [
                'id' => $id, 'email' => 'user'.$id.'@example.test', 'display_name' => 'Test singer '.$id,
                'password' => password_hash(self::PASSWORD, PASSWORD_BCRYPT, ['cost' => 4]),
                'roles' => json_encode($id === 3 ? ['ROLE_ADMIN'] : ['ROLE_USER'], JSON_THROW_ON_ERROR),
                'plan' => $plan, 'subscription_status' => $plan === 'free' ? 'inactive' : 'active',
                'subscription_until' => $plan === 'free' ? null : time() + 86400,
                'risk_blocked' => 0, 'created_at' => gmdate('c'),
            ]);
        }
        $media = dirname(__DIR__).'/var/media';
        if (!is_dir($media)) { mkdir($media, 0775, true); }
        $pcm = str_repeat("\0", 4410);
        $wav = 'RIFF'.pack('V', 36 + strlen($pcm)).'WAVEfmt '.pack('VvvVVvv', 16, 1, 1, 22050, 44100, 2, 16).'data'.pack('V', strlen($pcm)).$pcm;
        file_put_contents($media.'/security-test.wav', $wav);
        foreach ([1 => false, 2 => true] as $id => $premium) {
            $this->db->insert('songs', [
                'id' => $id, 'slug' => $premium ? 'test-premium' : 'test-free',
                'title' => $premium ? 'Premium fixture' : 'Free fixture', 'artist' => 'Test artist',
                'genre' => 'Pop', 'duration' => 60, 'bpm' => 100, 'difficulty' => 'Facile',
                'premium' => (int) $premium, 'artwork' => '/assets/covers/01.svg', 'color' => '#b7a3ff',
                'description' => 'Isolated test fixture', 'media_file' => 'security-test.wav',
                'lyrics' => '[{"time":0,"text":"Test lyric"}]', 'created_at' => gmdate('c'),
            ]);
        }
        foreach ([1 => 1, 2 => 2] as $id => $owner) {
            $this->db->insert('playlists', ['id' => $id, 'user_id' => $owner, 'name' => 'Private playlist '.$id, 'created_at' => gmdate('c')]);
        }
        foreach ([1 => [2, self::ROOM_A], 2 => [3, self::ROOM_B]] as $id => [$owner, $code]) {
            $this->db->insert('rooms', ['id' => $id, 'owner_id' => $owner, 'code' => $code, 'name' => 'Room '.$id, 'created_at' => gmdate('c')]);
            $this->db->insert('queue_entries', ['id' => $id, 'room_id' => $id, 'song_id' => 1, 'user_id' => 1, 'created_at' => gmdate('c')]);
        }
    }

    protected function tearDown(): void
    {
        if (isset($this->db)) { $this->db->close(); }
        parent::tearDown();
    }

    private function loginAs(int $id): void
    {
        $this->browser->loginUser(new User($this->db->fetchAssociative('SELECT * FROM users WHERE id = ?', [$id])));
    }

    private function formToken(string $page, string $action, string $field = '_token'): string
    {
        $crawler = $this->browser->request('GET', $page);
        self::assertResponseIsSuccessful();
        return $crawler->filter('form[action="'.$action.'"] input[name="'.$field.'"]')->first()->attr('value');
    }

    /** Mint a valid token for the CURRENT session to test ownership separately from CSRF. */
    private function sessionToken(string $id): string
    {
        $this->browser->request('GET', '/catalogue');
        self::assertResponseIsSuccessful();
        $request = $this->browser->getRequest();
        $stack = self::getContainer()->get(RequestStack::class);
        $stack->push($request);
        try {
            $token = self::getContainer()->get(CsrfTokenManagerInterface::class)->getToken($id)->getValue();
            $request->getSession()->save();
            return $token;
        } finally {
            $stack->pop();
        }
    }

    public static function publicPages(): iterable
    {
        foreach (['/', '/catalogue', '/abonnements', '/connexion', '/inscription', '/mentions-legales', '/chanter/test-free'] as $path) {
            yield $path => [$path];
        }
    }

    #[DataProvider('publicPages')]
    public function testPublicPagesAndSecurityHeaders(string $path): void
    {
        $this->browser->request('GET', $path);
        self::assertResponseIsSuccessful();
        self::assertResponseHeaderSame('X-Content-Type-Options', 'nosniff');
        self::assertResponseHeaderSame('X-Frame-Options', 'DENY');
        self::assertStringContainsString("object-src 'none'", $this->browser->getResponse()->headers->get('Content-Security-Policy'));
        self::assertStringContainsString('no-store', $this->browser->getResponse()->headers->get('Cache-Control'));
    }

    public static function protectedPages(): iterable
    {
        foreach (['/compte', '/favoris', '/playlists', '/soirees', '/admin'] as $path) { yield $path => [$path]; }
    }

    #[DataProvider('protectedPages')]
    public function testAnonymousCannotReadPrivatePages(string $path): void
    {
        $this->browser->request('GET', $path);
        self::assertResponseRedirects('http://localhost/connexion');
    }

    public function testRegistrationRequiresCsrfAndDoesNotWriteOnFailure(): void
    {
        $this->browser->request('POST', '/inscription', ['display_name' => 'Blocked', 'email' => 'blocked@example.test', 'password' => self::PASSWORD, 'password_confirm' => self::PASSWORD, 'terms' => '1']);
        self::assertResponseStatusCodeSame(403);
        self::assertSame(4, (int) $this->db->fetchOne('SELECT COUNT(*) FROM users'));
    }

    public function testRegistrationValidatesAllFieldsServerSide(): void
    {
        $token = $this->formToken('/inscription', '/inscription');
        $this->browser->request('POST', '/inscription', ['_token' => $token, 'display_name' => 'x', 'email' => 'not-an-email', 'password' => 'short', 'password_confirm' => 'different']);
        self::assertResponseStatusCodeSame(422);
        self::assertSame(4, (int) $this->db->fetchOne('SELECT COUNT(*) FROM users'));
    }

    public function testRegistrationHashesPasswordAndNeverGrantsRequestedAdminRole(): void
    {
        $token = $this->formToken('/inscription', '/inscription');
        $this->browser->request('POST', '/inscription', ['_token' => $token, 'display_name' => 'New singer', 'email' => 'NEW@example.test', 'password' => self::PASSWORD, 'password_confirm' => self::PASSWORD, 'terms' => '1', 'roles' => 'ROLE_ADMIN', 'plan' => 'party']);
        self::assertResponseRedirects('/connexion', 303);
        $row = $this->db->fetchAssociative('SELECT * FROM users WHERE email = ?', ['new@example.test']);
        self::assertIsArray($row);
        self::assertNotSame(self::PASSWORD, $row['password']);
        self::assertTrue(password_verify(self::PASSWORD, $row['password']));
        self::assertSame(['ROLE_USER'], json_decode($row['roles'], true));
        self::assertSame('free', $row['plan']);
    }

    public function testLoginRejectsMissingCsrfEvenWithCorrectPassword(): void
    {
        $this->browser->request('POST', '/connexion', ['_username' => 'user1@example.test', '_password' => self::PASSWORD]);
        self::assertResponseRedirects('http://localhost/connexion');
        $this->browser->request('GET', '/compte');
        self::assertResponseRedirects('http://localhost/connexion');
    }

    public function testValidLoginCanOpenAccount(): void
    {
        $token = $this->formToken('/connexion', '/connexion', '_csrf_token');
        $this->browser->request('POST', '/connexion', ['_csrf_token' => $token, '_username' => 'user1@example.test', '_password' => self::PASSWORD]);
        self::assertResponseRedirects('http://localhost/catalogue');
        $this->browser->request('GET', '/compte');
        self::assertResponseIsSuccessful();
    }

    public function testProviderPasswordUpgradeUpdatesTheAuthenticatedObjectAndDatabase(): void
    {
        $provider = self::getContainer()->get(UserProvider::class);
        $user = $provider->loadUserByIdentifier('user1@example.test');
        $newHash = password_hash(self::PASSWORD, PASSWORD_BCRYPT, ['cost' => 5]);
        $provider->upgradePassword($user, $newHash);
        self::assertSame($newHash, $user->getPassword());
        self::assertSame($newHash, $this->db->fetchOne('SELECT password FROM users WHERE id = 1'));
        // The refreshed fingerprint must match the hash that will be stored in the session.
        self::assertSame(hash('sha256', $newHash), $user->__serialize()['data']['password']);
    }

    public function testAutomaticPasswordRehashKeepsLoginAcrossSubsequentRequests(): void
    {
        // Test configuration uses bcrypt cost 4; cost 5 guarantees an actual rehash.
        $initialHash = password_hash(self::PASSWORD, PASSWORD_BCRYPT, ['cost' => 5]);
        $this->db->update('users', ['password' => $initialHash], ['id' => 1]);
        $token = $this->formToken('/connexion', '/connexion', '_csrf_token');
        $this->browser->request('POST', '/connexion', [
            '_csrf_token' => $token, '_username' => 'user1@example.test', '_password' => self::PASSWORD,
        ]);
        self::assertResponseRedirects('http://localhost/catalogue');
        $upgradedHash = $this->db->fetchOne('SELECT password FROM users WHERE id = 1');
        self::assertNotSame($initialHash, $upgradedHash, 'The fixture must exercise the rehash path.');
        self::assertTrue(password_verify(self::PASSWORD, $upgradedHash));
        self::assertSame(4, password_get_info($upgradedHash)['options']['cost']);
        $this->browser->request('GET', '/compte');
        self::assertResponseIsSuccessful();
        $this->browser->request('GET', '/favoris');
        self::assertResponseIsSuccessful();
    }

    public function testPasswordChangeRequiresTheCurrentPassword(): void
    {
        $this->loginAs(1);
        $initialHash = $this->db->fetchOne('SELECT password FROM users WHERE id = 1');
        $token = $this->formToken('/compte', '/compte/mot-de-passe');
        $this->browser->request('POST', '/compte/mot-de-passe', [
            '_token' => $token, 'current_password' => 'incorrect-current-password',
            'password' => 'A-new-test-password-971', 'password_confirm' => 'A-new-test-password-971',
        ]);
        self::assertResponseRedirects('/compte', 303);
        self::assertSame($initialHash, $this->db->fetchOne('SELECT password FROM users WHERE id = 1'));
        $this->browser->request('GET', '/compte');
        self::assertResponseIsSuccessful();
    }

    public function testPasswordChangeInvalidatesAllSessionsAndAcceptsOnlyTheNewPassword(): void
    {
        $this->loginAs(1);
        $otherBrowser = new KernelBrowser($this->browser->getKernel());
        $otherBrowser->loginUser(new User($this->db->fetchAssociative('SELECT * FROM users WHERE id = 1')));
        $otherBrowser->request('GET', '/compte');
        self::assertSame(200, $otherBrowser->getResponse()->getStatusCode());

        $token = $this->formToken('/compte', '/compte/mot-de-passe');
        $newPassword = 'A-new-test-password-971';
        $this->browser->request('POST', '/compte/mot-de-passe', [
            '_token' => $token, 'current_password' => self::PASSWORD,
            'password' => $newPassword, 'password_confirm' => $newPassword,
        ]);
        self::assertResponseRedirects('/connexion', 303);
        $hash = $this->db->fetchOne('SELECT password FROM users WHERE id = 1');
        self::assertTrue(password_verify($newPassword, $hash));
        self::assertFalse(password_verify(self::PASSWORD, $hash));

        $this->browser->request('GET', '/compte');
        self::assertResponseRedirects('http://localhost/connexion');
        $otherBrowser->request('GET', '/compte');
        self::assertSame(302, $otherBrowser->getResponse()->getStatusCode());
        self::assertSame('http://localhost/connexion', $otherBrowser->getResponse()->headers->get('Location'));

        $token = $this->formToken('/connexion', '/connexion', '_csrf_token');
        $this->browser->request('POST', '/connexion', [
            '_csrf_token' => $token, '_username' => 'user1@example.test', '_password' => self::PASSWORD,
        ]);
        self::assertResponseRedirects('http://localhost/connexion');
        $this->browser->request('GET', '/compte');
        self::assertResponseRedirects('http://localhost/connexion');

        $token = $this->formToken('/connexion', '/connexion', '_csrf_token');
        $this->browser->request('POST', '/connexion', [
            '_csrf_token' => $token, '_username' => 'user1@example.test', '_password' => $newPassword,
        ]);
        self::assertResponseStatusCodeSame(302);
        $this->browser->request('GET', '/compte');
        self::assertResponseIsSuccessful();
    }

    public function testOnlyAdminCanReadAdministration(): void
    {
        $this->loginAs(1);
        $this->browser->request('GET', '/admin');
        self::assertResponseStatusCodeSame(403);
        $this->loginAs(3);
        $this->browser->request('GET', '/admin');
        self::assertResponseIsSuccessful();
    }

    public function testAdministratorCannotUploadCodeDisguisedAsAudio(): void
    {
        $this->loginAs(3);
        $token = $this->formToken('/admin', '/admin/chansons');
        $path = dirname(__DIR__).'/var/test-upload.txt';
        file_put_contents($path, '<?php echo "This is not an audio file.";');
        $upload = new UploadedFile($path, 'pretend-song.mp3', 'audio/mpeg', null, true);
        $this->browser->request('POST', '/admin/chansons', [
            '_token' => $token, 'title' => 'Forged audio', 'artist' => 'Test singer', 'genre' => 'Pop', 'lyrics' => '',
        ], ['media' => $upload]);
        self::assertResponseRedirects('/admin', 303);
        self::assertSame(2, (int) $this->db->fetchOne('SELECT COUNT(*) FROM songs'));
        self::assertFileExists($path);
    }

    public function testMediaEntitlementsAreEnforcedServerSide(): void
    {
        $this->browser->request('GET', '/media/1');
        self::assertResponseIsSuccessful();
        self::assertResponseHeaderSame('Content-Type', 'audio/wav');
        $this->browser->request('GET', '/media/2');
        self::assertResponseStatusCodeSame(403);
        $this->loginAs(1);
        $this->browser->request('GET', '/media/2');
        self::assertResponseStatusCodeSame(403);
        $this->loginAs(2);
        $this->browser->request('GET', '/media/2');
        self::assertResponseIsSuccessful();
        self::assertResponseHeaderSame('Content-Type', 'audio/wav');
    }

    public function testExpiredOrRiskBlockedSubscriptionCannotReadPremiumMedia(): void
    {
        $this->db->update('users', ['subscription_until' => time() - 30], ['id' => 2]);
        $this->loginAs(2);
        $this->browser->request('GET', '/media/2');
        self::assertResponseStatusCodeSame(403);
        $this->db->update('users', ['subscription_until' => time() + 3600, 'risk_blocked' => 1], ['id' => 2]);
        $this->loginAs(2);
        $this->browser->request('GET', '/media/2');
        self::assertResponseStatusCodeSame(403);
    }

    public function testMediaPathTraversalIsRejectedEvenForPremiumUser(): void
    {
        $this->db->update('songs', ['media_file' => '../../.env'], ['id' => 2]);
        $this->loginAs(2);
        $this->browser->request('GET', '/media/2');
        self::assertResponseStatusCodeSame(404);
        self::assertStringNotContainsString('DATABASE_PATH', $this->browser->getResponse()->getContent());
    }

    public function testFavoritesRequireCsrfAndToggleOnlyCurrentUser(): void
    {
        $this->loginAs(1);
        $this->browser->request('POST', '/favoris/1');
        self::assertResponseStatusCodeSame(403);
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM favorites'));
        $token = $this->formToken('/catalogue', '/favoris/1');
        $this->browser->request('POST', '/favoris/1', ['_token' => $token, 'user_id' => 2]);
        self::assertResponseRedirects('/favoris', 303);
        self::assertSame([['user_id' => 1, 'song_id' => 1]], $this->db->fetchAllAssociative('SELECT * FROM favorites'));
        $token = $this->formToken('/favoris', '/favoris/1');
        $this->browser->request('POST', '/favoris/1', ['_token' => $token]);
        self::assertResponseRedirects('/favoris', 303);
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM favorites'));
    }

    public function testPlaylistIdorRejectedWithValidSessionCsrf(): void
    {
        $this->loginAs(1);
        $token = $this->sessionToken('playlist2');
        $this->browser->request('POST', '/playlists/2/ajouter', ['_token' => $token, 'song_id' => 1]);
        self::assertResponseStatusCodeSame(404);
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM playlist_songs'));
        $token = $this->sessionToken('playlist_delete2');
        $this->browser->request('POST', '/playlists/2/supprimer', ['_token' => $token]);
        self::assertResponseStatusCodeSame(404);
        self::assertSame(2, (int) $this->db->fetchOne('SELECT COUNT(*) FROM playlists'));
        $token = $this->formToken('/playlists', '/playlists/1/ajouter');
        $this->browser->request('POST', '/playlists/1/ajouter', ['_token' => $token, 'song_id' => 1]);
        self::assertResponseRedirects('/playlists', 303);
        self::assertSame(1, (int) $this->db->fetchOne('SELECT COUNT(*) FROM playlist_songs WHERE playlist_id = 1'));
    }

    public function testGuestCannotControlRoomQueueWithValidCsrf(): void
    {
        $this->loginAs(1);
        $token = $this->sessionToken('queue1');
        $this->browser->request('POST', '/soirees/'.self::ROOM_A.'/file/1', ['_token' => $token, 'action' => 'remove']);
        self::assertResponseStatusCodeSame(403);
        self::assertSame('waiting', $this->db->fetchOne('SELECT status FROM queue_entries WHERE id = 1'));
    }

    public function testRoomOwnerCannotMutateAnotherRoomsQueueEntry(): void
    {
        $this->loginAs(2);
        $token = $this->sessionToken('queue2');
        $this->browser->request('POST', '/soirees/'.self::ROOM_A.'/file/2', ['_token' => $token, 'action' => 'remove']);
        self::assertResponseStatusCodeSame(404);
        self::assertSame(2, (int) $this->db->fetchOne('SELECT COUNT(*) FROM queue_entries'));
        $token = $this->formToken('/soirees/'.self::ROOM_A, '/soirees/'.self::ROOM_A.'/file/1');
        $this->browser->request('POST', '/soirees/'.self::ROOM_A.'/file/1', ['_token' => $token, 'action' => 'next']);
        self::assertResponseRedirects('/soirees/'.self::ROOM_A, 303);
        self::assertSame('playing', $this->db->fetchOne('SELECT status FROM queue_entries WHERE id = 1'));
        self::assertSame('waiting', $this->db->fetchOne('SELECT status FROM queue_entries WHERE id = 2'));
    }

    public function testMutationEndpointsRejectGet(): void
    {
        $this->loginAs(2);
        foreach (['/favoris/1', '/playlists/2/ajouter', '/playlists/2/supprimer', '/soirees/'.self::ROOM_A.'/file/1', '/soirees/'.self::ROOM_A.'/ajouter', '/abonnement/demo', '/abonnement/checkout', '/compte/mot-de-passe', '/deconnexion'] as $path) {
            $this->browser->request('GET', $path);
            self::assertResponseStatusCodeSame(405, $path);
        }
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM favorites'));
        self::assertSame(2, (int) $this->db->fetchOne('SELECT COUNT(*) FROM playlists'));
        self::assertSame('waiting', $this->db->fetchOne('SELECT status FROM queue_entries WHERE id = 1'));
    }

    public function testSecretsDatabaseAndSourceCannotBeReadFromRoutes(): void
    {
        foreach (['/.env', '/.env.local', '/composer.json', '/config/services.yaml', '/var/test.sqlite', '/var/karakanou.sqlite', '/var/media/security-test.wav', '/src/Service/Database.php', '/.git/config'] as $path) {
            $this->browser->request('GET', $path);
            self::assertResponseStatusCodeSame(404, $path);
            $content = $this->browser->getResponse()->getContent();
            self::assertStringNotContainsString('karakanou-isolated-test-secret', $content);
            self::assertStringNotContainsString('SQLite format 3', $content);
            self::assertStringNotContainsString('<?php', $content);
        }
    }

    public function testSearchInputCannotInjectSqlOrHtml(): void
    {
        $this->browser->request('GET', '/catalogue', ['q' => "' OR 1=1 -- <script>alert(1)</script>"]);
        self::assertResponseIsSuccessful();
        self::assertSame(2, (int) $this->db->fetchOne('SELECT COUNT(*) FROM songs'));
        self::assertStringNotContainsString('<script>alert(1)</script>', $this->browser->getResponse()->getContent());
    }
}
