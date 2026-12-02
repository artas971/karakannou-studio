<?php

declare(strict_types=1);

namespace App\Tests;

use App\Security\User;
use App\Service\Database;
use App\Service\MediaMetadataExtractor;
use App\Service\QrCodeSvg;
use Doctrine\DBAL\Connection;
use Symfony\Bundle\FrameworkBundle\Console\Application;
use Symfony\Bundle\FrameworkBundle\KernelBrowser;
use Symfony\Bundle\FrameworkBundle\Test\WebTestCase;
use Symfony\Component\Console\Tester\CommandTester;
use Symfony\Component\HttpFoundation\File\UploadedFile;
use Symfony\Component\HttpFoundation\RequestStack;
use Symfony\Component\Security\Csrf\CsrfTokenManagerInterface;

final class StudioImprovementsTest extends WebTestCase
{
    private const PASSWORD = 'A-strong-test-password-971';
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

        foreach ([1 => 'free', 2 => 'party', 3 => 'party', 4 => 'free'] as $id => $plan) {
            $this->db->insert('users', [
                'id' => $id,
                'email' => 'singer'.$id.'@example.test',
                'display_name' => 'Chanteur '.$id,
                'password' => password_hash(self::PASSWORD, PASSWORD_BCRYPT, ['cost' => 4]),
                'roles' => json_encode($id === 3 ? ['ROLE_ADMIN'] : ['ROLE_USER'], JSON_THROW_ON_ERROR),
                'plan' => $plan,
                'subscription_status' => $plan === 'free' ? 'inactive' : 'active',
                'subscription_until' => $plan === 'free' ? null : time() + 86400,
                'risk_blocked' => 0,
                'created_at' => gmdate('c'),
            ]);
        }

        $mediaDir = dirname(__DIR__).'/var/media';
        if (!is_dir($mediaDir)) {
            mkdir($mediaDir, 0775, true);
        }
        file_put_contents($mediaDir.'/improvements-shared.wav', $this->buildWavBytes(2));
        $this->tempFiles[] = $mediaDir.'/improvements-shared.wav';

        $this->db->insert('songs', [
            'id' => 1,
            'slug' => 'soleil-creole',
            'title' => 'Soleil Créole',
            'artist' => 'Kassav Test',
            'genre' => 'Zouk',
            'duration' => 180,
            'bpm' => 112,
            'difficulty' => 'Facile',
            'premium' => 0,
            'artwork' => '/assets/covers/01.svg',
            'color' => '#ff705b',
            'description' => 'Titre gratuit de test',
            'media_file' => 'improvements-shared.wav',
            'media_mime' => 'audio/wav',
            'lyrics' => json_encode([['time' => 0, 'text' => 'Première ligne'], ['time' => 5.5, 'text' => 'Deuxième ligne']], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE),
            'created_at' => gmdate('c', time() - 3600),
        ]);
        $this->db->insert('songs', [
            'id' => 2,
            'slug' => 'nuit-etoilee',
            'title' => 'Nuit Étoilée',
            'artist' => 'Studio Diva',
            'genre' => 'Pop',
            'duration' => 240,
            'bpm' => 128,
            'difficulty' => 'Difficile',
            'premium' => 1,
            'artwork' => '/assets/covers/02.svg',
            'color' => '#33d6c5',
            'description' => 'Titre premium difficile',
            'media_file' => 'improvements-shared.wav',
            'media_mime' => 'audio/wav',
            'lyrics' => json_encode([['time' => 2, 'text' => 'Voix haute']], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE),
            'created_at' => gmdate('c'),
        ]);
    }

    protected function tearDown(): void
    {
        foreach ($this->tempFiles as $path) {
            if (is_file($path)) {
                @unlink($path);
            }
        }
        unset($_SERVER['MEDIA_ACCEL_PREFIX'], $_ENV['MEDIA_ACCEL_PREFIX']);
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

    private function buildWavBytes(int $seconds, int $sampleRate = 8000): string
    {
        $pcm = str_repeat("\0", $seconds * $sampleRate * 2);
        return 'RIFF'.pack('V', 36 + strlen($pcm)).'WAVEfmt '.pack('VvvVVvv', 16, 1, 1, $sampleRate, $sampleRate * 2, 2, 16).'data'.pack('V', strlen($pcm)).$pcm;
    }

    public function testHomeFavoritesAjaxToggleAndSafeRedirect(): void
    {
        $this->db->insert('favorites', ['user_id' => 1, 'song_id' => 1]);
        $this->loginAs(1);

        $crawler = $this->browser->request('GET', '/');
        self::assertResponseIsSuccessful();
        // Song 1 is already favorited on home page, so button must render active state.
        self::assertGreaterThan(0, $crawler->filter('form[action="/favoris/1"] button.is-favorite[aria-pressed="true"]')->count());

        $token = $crawler->filter('form[action="/favoris/1"] input[name="_token"]')->first()->attr('value');

        // AJAX toggle removes favorite and returns JSON without redirect.
        $this->browser->request('POST', '/favoris/1', ['_token' => $token], [], ['HTTP_ACCEPT' => 'application/json']);
        self::assertResponseIsSuccessful();
        $json = json_decode((string) $this->browser->getResponse()->getContent(), true, 512, JSON_THROW_ON_ERROR);
        self::assertFalse($json['favorite']);
        self::assertSame(1, $json['song_id']);
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM favorites WHERE user_id = 1'));

        // Safe local _redirect works, while protocol-relative //evil.test falls back to /favoris.
        $this->browser->request('POST', '/favoris/1', ['_token' => $token, '_redirect' => '/catalogue?genre=Zouk']);
        self::assertResponseRedirects('/catalogue?genre=Zouk', 303);

        $this->browser->request('POST', '/favoris/1', ['_token' => $token, '_redirect' => '//evil.example/phish']);
        self::assertResponseRedirects('/favoris', 303);
    }

    public function testMediaCachingWorkerCspAccelRedirectAndJsonErrors(): void
    {
        $this->browser->request('GET', '/');
        $csp = (string) $this->browser->getResponse()->headers->get('Content-Security-Policy');
        self::assertStringContainsString("worker-src 'self'", $csp);

        $this->browser->request('GET', '/media/1');
        self::assertResponseIsSuccessful();
        $cacheControl = (string) $this->browser->getResponse()->headers->get('Cache-Control');
        self::assertStringContainsString('private', $cacheControl);
        self::assertStringContainsString('max-age=3600', $cacheControl);
        self::assertStringNotContainsString('no-store', $cacheControl);
        self::assertNotEmpty($this->browser->getResponse()->headers->get('ETag'));
        self::assertResponseHeaderSame('Accept-Ranges', 'bytes');

        // X-Accel-Redirect delegation when configured for reverse-proxy streaming.
        $_SERVER['MEDIA_ACCEL_PREFIX'] = '/_protected_media';
        $this->browser->request('GET', '/media/1');
        self::assertResponseIsSuccessful();
        self::assertResponseHeaderSame('X-Accel-Redirect', '/_protected_media/improvements-shared.wav');
        unset($_SERVER['MEDIA_ACCEL_PREFIX']);

        // JSON error responses on API / Accept: application/json.
        $this->browser->request('GET', '/chanter/introuvable-xyz', [], [], ['HTTP_ACCEPT' => 'application/json']);
        self::assertResponseStatusCodeSame(404);
        $err = json_decode((string) $this->browser->getResponse()->getContent(), true, 512, JSON_THROW_ON_ERROR);
        self::assertSame(404, $err['status']);
        self::assertArrayHasKey('error', $err);
    }

    public function testCatalogueAdvancedFiltersApiSearchAndContinuousPlaylistPlayback(): void
    {
        // Filter by difficulty = Difficile & access = premium
        $crawler = $this->browser->request('GET', '/catalogue', [
            'difficulte' => 'Difficile',
            'acces' => 'premium',
            'tri' => 'populaire',
        ]);
        self::assertResponseIsSuccessful();
        self::assertStringContainsString('Nuit Étoilée', $crawler->text());
        self::assertStringNotContainsString('Soleil Créole', $crawler->text());

        // Fast JSON search endpoint
        $this->browser->request('GET', '/api/chansons', ['q' => 'Soleil']);
        self::assertResponseIsSuccessful();
        $apiData = json_decode((string) $this->browser->getResponse()->getContent(), true, 512, JSON_THROW_ON_ERROR);
        self::assertCount(1, $apiData['songs']);
        self::assertSame('soleil-creole', $apiData['songs'][0]['slug']);

        // Continuous playlist playback context + quick AJAX add to playlist
        $this->loginAs(2);
        $this->db->insert('playlists', ['id' => 10, 'user_id' => 2, 'name' => 'Ma Sélection Soirée', 'created_at' => gmdate('c')]);
        $token = $this->sessionToken('playlist10');

        $this->browser->request('POST', '/playlists/10/ajouter', ['_token' => $token, 'song_id' => 1], [], ['HTTP_ACCEPT' => 'application/json']);
        self::assertResponseIsSuccessful();
        $added = json_decode((string) $this->browser->getResponse()->getContent(), true, 512, JSON_THROW_ON_ERROR);
        self::assertTrue($added['added']);

        $this->browser->request('POST', '/playlists/10/ajouter', ['_token' => $token, 'song_id' => 2], [], ['HTTP_ACCEPT' => 'application/json']);
        self::assertResponseIsSuccessful();

        $playerCrawler = $this->browser->request('GET', '/chanter/soleil-creole?playlist=10');
        self::assertResponseIsSuccessful();
        self::assertStringContainsString('Ma Sélection Soirée', $playerCrawler->text());
        self::assertGreaterThan(0, $playerCrawler->filter('[data-queue-bar][data-next-url="/chanter/nuit-etoilee?playlist=10"]')->count());
    }

    public function testLiveRoomsShortCodeQrStateEtagReorderGuestCancelAndClose(): void
    {
        // Party owner creates a room -> gets 8-char unambiguous code
        $this->loginAs(2);
        $createToken = $this->sessionToken('room_create');
        $this->browser->request('POST', '/soirees', ['_token' => $createToken, 'name' => 'Vendredi Zouk Live']);
        $location = (string) $this->browser->getResponse()->headers->get('Location');
        self::assertMatchesRegularExpression('~^/soirees/([A-HJ-NP-Z2-9]{8})$~', $location, 'Room code must be 8 unambiguous characters.');
        $code = substr($location, strlen('/soirees/'));

        // Room view includes server-rendered QR code SVG
        $roomCrawler = $this->browser->request('GET', '/soirees/'.$code);
        self::assertResponseIsSuccessful();
        self::assertGreaterThan(0, $roomCrawler->filter('.qr-svg-frame svg')->count());

        // Guest 1 joins via /rejoindre?code=... -> recorded in room_members and adds song 1 with a note
        $this->loginAs(1);
        $this->browser->request('GET', '/rejoindre', ['code' => strtolower($code)]);
        self::assertResponseRedirects('/soirees/'.$code);
        self::assertSame(1, (int) $this->db->fetchOne('SELECT COUNT(*) FROM room_members WHERE user_id = 1'));

        $addToken = $this->sessionToken('room_add'.$code);
        $this->browser->request('POST', '/soirees/'.$code.'/ajouter', [
            '_token' => $addToken,
            'song_id' => 1,
            'note' => 'Dédicace pour toute la table !',
        ]);
        self::assertResponseRedirects('/soirees/'.$code, 303);

        // Guest 4 joins and adds song 2
        $this->loginAs(4);
        $addToken4 = $this->sessionToken('room_add'.$code);
        $this->browser->request('POST', '/soirees/'.$code.'/ajouter', [
            '_token' => $addToken4,
            'song_id' => 2,
            'note' => 'En duo',
        ]);
        self::assertResponseRedirects('/soirees/'.$code, 303);

        // Live state endpoint returns JSON + ETag, and 304 Not Modified when If-None-Match matches
        $this->browser->request('GET', '/soirees/'.$code.'/etat');
        self::assertResponseIsSuccessful();
        $etag = (string) $this->browser->getResponse()->headers->get('ETag');
        self::assertNotEmpty($etag);
        $state = json_decode((string) $this->browser->getResponse()->getContent(), true, 512, JSON_THROW_ON_ERROR);
        self::assertSame(2, $state['active_count']);
        self::assertSame('Soleil Créole', $state['entries'][0]['title']);
        self::assertSame('Dédicace pour toute la table !', $state['entries'][0]['note']);
        self::assertNull($state['entries'][0]['cancel_token'], 'Guest 4 must not get cancel token for Guest 1 entry.');
        self::assertNotNull($state['entries'][1]['cancel_token'], 'Guest 4 gets cancel token for their own waiting entry.');

        $this->browser->request('GET', '/soirees/'.$code.'/etat', [], [], ['HTTP_IF_NONE_MATCH' => $etag]);
        self::assertResponseStatusCodeSame(304);

        $firstId = (int) $state['entries'][0]['id'];
        $secondId = (int) $state['entries'][1]['id'];

        // Guest 4 cannot cancel Guest 1's entry even with a minted session CSRF token
        $forgedCancel = $this->sessionToken('queue_cancel'.$firstId);
        $this->browser->request('POST', '/soirees/'.$code.'/file/'.$firstId.'/annuler', ['_token' => $forgedCancel]);
        self::assertResponseStatusCodeSame(403);

        // Owner reorders second waiting entry UP -> Nuit Étoilée moves ahead of Soleil Créole
        $this->loginAs(2);
        $reorderToken = $this->sessionToken('queue'.$secondId);
        $this->browser->request('POST', '/soirees/'.$code.'/file/'.$secondId, ['_token' => $reorderToken, 'action' => 'up']);
        self::assertResponseRedirects('/soirees/'.$code, 303);

        $this->browser->request('GET', '/soirees/'.$code.'/etat');
        $reordered = json_decode((string) $this->browser->getResponse()->getContent(), true, 512, JSON_THROW_ON_ERROR);
        self::assertSame($secondId, $reordered['entries'][0]['id']);
        self::assertSame($firstId, $reordered['entries'][1]['id']);

        // Guest 4 cancels their own waiting entry
        $this->loginAs(4);
        $validCancel = $this->sessionToken('queue_cancel'.$secondId);
        $this->browser->request('POST', '/soirees/'.$code.'/file/'.$secondId.'/annuler', ['_token' => $validCancel]);
        self::assertResponseRedirects('/soirees/'.$code, 303);
        self::assertSame(1, (int) $this->db->fetchOne('SELECT COUNT(*) FROM queue_entries'));

        // Guest 4 cannot delete the room; Owner 2 can close/delete the room
        $guestDeleteToken = $this->sessionToken('room_delete'.$code);
        $this->browser->request('POST', '/soirees/'.$code.'/supprimer', ['_token' => $guestDeleteToken]);
        self::assertResponseStatusCodeSame(403);

        $this->loginAs(2);
        $ownerDeleteToken = $this->sessionToken('room_delete'.$code);
        $this->browser->request('POST', '/soirees/'.$code.'/supprimer', ['_token' => $ownerDeleteToken]);
        self::assertResponseRedirects('/soirees', 303);
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM rooms WHERE code = ?', [$code]));
    }

    public function testMediaMetadataExtractorAndQrCodeSvgServices(): void
    {
        $extractor = new MediaMetadataExtractor();
        $tmpDir = sys_get_temp_dir();

        // 1. WAV (5 seconds @ 8 kHz mono 16-bit)
        $wavPath = $tmpDir.'/karakanou-meta-'.bin2hex(random_bytes(4)).'.wav';
        file_put_contents($wavPath, $this->buildWavBytes(5, 8000));
        $this->tempFiles[] = $wavPath;
        self::assertSame(5, $extractor->extractDurationSeconds($wavPath, 'audio/wav'));

        // 2. MP4 (synthetic ftyp + moov/mvhd v0 with timescale=1000, duration=125000 -> 125s)
        $ftyp = pack('N', 16).'ftypisom'.pack('N', 0);
        $mvhdPayload = "\x00\x00\x00\x00".pack('NNNN', 0, 0, 1000, 125000).str_repeat("\x00", 80);
        $mvhd = pack('N', 8 + strlen($mvhdPayload)).'mvhd'.$mvhdPayload;
        $moov = pack('N', 8 + strlen($mvhd)).'moov'.$mvhd;
        $mp4Path = $tmpDir.'/karakanou-meta-'.bin2hex(random_bytes(4)).'.mp4';
        file_put_contents($mp4Path, $ftyp.$moov);
        $this->tempFiles[] = $mp4Path;
        self::assertSame(125, $extractor->extractDurationSeconds($mp4Path, 'video/mp4'));

        // 3. MP3 (ID3v2 tag + MPEG1 Layer3 128kbps 44100Hz frame with Xing VBR header of 3828 frames -> 100s)
        $id3 = "ID3\x03\x00\x00\x00\x00\x00\x0A".str_repeat("\x00", 10);
        // 0xFF 0xFB (MPEG1 Layer3 no-CRC), 0x90 (128kbps, 44100Hz), 0x00
        $xingFrame = "\xFF\xFB\x90\x00".str_repeat("\x00", 32).'Xing'.pack('NN', 1, 3828).str_repeat("\x00", 360);
        $mp3Path = $tmpDir.'/karakanou-meta-'.bin2hex(random_bytes(4)).'.mp3';
        file_put_contents($mp3Path, $id3.$xingFrame);
        $this->tempFiles[] = $mp3Path;
        self::assertSame(100, $extractor->extractDurationSeconds($mp3Path, 'audio/mpeg'));

        // 4. QR Code SVG generator
        $qr = new QrCodeSvg();
        $svg = $qr->render('http://127.0.0.1:8000/rejoindre?code=KARA2026');
        self::assertStringStartsWith('<svg ', $svg);
        self::assertStringContainsString('<path d="M', $svg);
    }

    public function testAdminUploadAutoDurationEditSongDeleteSongAndUnblockUser(): void
    {
        $this->db->update('users', ['risk_blocked' => 1, 'subscription_status' => 'review_required'], ['id' => 2]);
        $this->loginAs(3);

        // Verify admin dashboard shows risk_blocked badge
        $adminCrawler = $this->browser->request('GET', '/admin');
        self::assertResponseIsSuccessful();
        self::assertStringContainsString('Revue requise', $adminCrawler->text());

        // Unblock user 2
        $unblockToken = $this->sessionToken('admin_unblock2');
        $this->browser->request('POST', '/admin/utilisateurs/2/debloquer', ['_token' => $unblockToken]);
        self::assertResponseRedirects('/admin', 303);
        self::assertSame(0, (int) $this->db->fetchOne('SELECT risk_blocked FROM users WHERE id = 2'));

        // Upload a 4-second WAV with duration=0 -> MediaMetadataExtractor sets duration=4 automatically
        $uploadTmp = sys_get_temp_dir().'/admin-upload-'.bin2hex(random_bytes(4)).'.wav';
        file_put_contents($uploadTmp, $this->buildWavBytes(4, 8000));
        $this->tempFiles[] = $uploadTmp;
        $uploadedFile = new UploadedFile($uploadTmp, 'nouveau-tube.wav', 'audio/wav', null, true);

        $uploadToken = $this->sessionToken('admin_song');
        $this->browser->request('POST', '/admin/chansons', [
            '_token' => $uploadToken,
            'title' => 'Nouveau Tube',
            'artist' => 'Artiste Local',
            'genre' => 'Soul',
            'difficulty' => 'Moyen',
            'bpm' => '118',
            'duration' => '0',
            'premium' => '1',
            'artwork' => '/assets/covers/04.svg',
            'description' => 'Ajouté par test automatisé',
            'lyrics' => "[00:01.50] On prend le micro\n[00:03.25] Et la foule chante",
        ], ['media' => $uploadedFile]);
        self::assertResponseRedirects('/admin', 303);

        $created = $this->db->fetchAssociative('SELECT * FROM songs WHERE title = ?', ['Nouveau Tube']);
        self::assertIsArray($created);
        self::assertSame(4, (int) $created['duration']);
        self::assertSame('Moyen', $created['difficulty']);
        self::assertSame(1, (int) $created['premium']);
        $createdMediaPath = dirname(__DIR__).'/var/media/'.$created['media_file'];
        $this->tempFiles[] = $createdMediaPath;
        self::assertFileExists($createdMediaPath);

        $songId = (int) $created['id'];

        // Open edit page -> LRC lyrics formatted back accurately
        $editCrawler = $this->browser->request('GET', '/admin/chansons/'.$songId.'/modifier');
        self::assertResponseIsSuccessful();
        self::assertStringContainsString('[00:01.50] On prend le micro', $editCrawler->filter('textarea[name="lyrics"]')->text());

        // Submit edit
        $editToken = $this->sessionToken('admin_song_edit'.$songId);
        $this->browser->request('POST', '/admin/chansons/'.$songId.'/modifier', [
            '_token' => $editToken,
            'title' => 'Nouveau Tube Remix',
            'artist' => 'Artiste Local',
            'genre' => 'Soul',
            'difficulty' => 'Difficile',
            'bpm' => '124',
            'duration' => '6',
            'artwork' => '/assets/covers/05.svg',
            'description' => 'Version remixée',
            'lyrics' => "[00:02.00] Refrain final",
        ]);
        self::assertResponseRedirects('/admin', 303);
        $updated = $this->db->fetchAssociative('SELECT * FROM songs WHERE id = ?', [$songId]);
        self::assertSame('Nouveau Tube Remix', $updated['title']);
        self::assertSame('Difficile', $updated['difficulty']);
        self::assertSame(6, (int) $updated['duration']);

        // Delete song -> removes DB record and unlinks unshared media file
        $deleteToken = $this->sessionToken('admin_song_delete'.$songId);
        $this->browser->request('POST', '/admin/chansons/'.$songId.'/supprimer', ['_token' => $deleteToken]);
        self::assertResponseRedirects('/admin', 303);
        self::assertFalse($this->db->fetchOne('SELECT id FROM songs WHERE id = ?', [$songId]));
        self::assertFileDoesNotExist($createdMediaPath);
    }

    public function testMultibytePasswordResetPasswordRgpdExportAccountDeleteAndMaintenance(): void
    {
        // 1. Multi-byte UTF-8 password check: 6 'é' chars = 12 UTF-8 bytes, but only 6 characters -> must be rejected (422)
        $regCrawler = $this->browser->request('GET', '/inscription');
        $regToken = $regCrawler->filter('form[action="/inscription"] input[name="_token"]')->first()->attr('value');
        $shortUtf8 = 'éééééé';
        self::assertSame(12, strlen($shortUtf8));
        self::assertSame(6, mb_strlen($shortUtf8));
        $this->browser->request('POST', '/inscription', [
            '_token' => $regToken,
            'display_name' => 'Test Accent',
            'email' => 'accent@example.test',
            'password' => $shortUtf8,
            'password_confirm' => $shortUtf8,
            'terms' => '1',
        ]);
        self::assertResponseStatusCodeSame(422);

        // 2. Forgot password + Reset password flow
        $mailFile = dirname(__DIR__).'/var/mail/latest-reset.txt';
        if (is_file($mailFile)) {
            @unlink($mailFile);
        }
        $this->tempFiles[] = $mailFile;

        $forgotCrawler = $this->browser->request('GET', '/mot-de-passe-oublie');
        self::assertResponseIsSuccessful();
        $forgotToken = $forgotCrawler->filter('form[action="/mot-de-passe-oublie"] input[name="_token"]')->first()->attr('value');

        // Unknown email -> identical 303 redirect, no DB token, no file
        $this->browser->request('POST', '/mot-de-passe-oublie', ['_token' => $forgotToken, 'email' => 'unknown@example.test']);
        self::assertResponseRedirects('/connexion', 303);
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM password_resets'));

        // Known email -> stores hashed token in DB and writes local dev/test preview
        $forgotCrawler = $this->browser->request('GET', '/mot-de-passe-oublie');
        $forgotToken = $forgotCrawler->filter('form[action="/mot-de-passe-oublie"] input[name="_token"]')->first()->attr('value');
        $this->browser->request('POST', '/mot-de-passe-oublie', ['_token' => $forgotToken, 'email' => 'SINGER1@example.test']);
        self::assertResponseRedirects('/connexion', 303);
        self::assertFileExists($mailFile);
        $mailContent = (string) file_get_contents($mailFile);
        self::assertSame(1, preg_match('~/reinitialiser-mot-de-passe/([a-f0-9]{64})~', $mailContent, $m));
        $rawResetToken = $m[1];

        // Verify raw token is NEVER stored in plain text in password_resets
        $storedHash = (string) $this->db->fetchOne('SELECT token_hash FROM password_resets WHERE user_id = 1');
        self::assertNotSame($rawResetToken, $storedHash);
        self::assertSame(hash('sha256', $rawResetToken), $storedHash);

        $resetCrawler = $this->browser->request('GET', '/reinitialiser-mot-de-passe/'.$rawResetToken);
        self::assertResponseIsSuccessful();
        $resetCsrf = $resetCrawler->filter('input[name="_token"]')->first()->attr('value');
        $newPwd = 'Nouveau-MotDePasse-2026!';
        $this->browser->request('POST', '/reinitialiser-mot-de-passe/'.$rawResetToken, [
            '_token' => $resetCsrf,
            'password' => $newPwd,
            'password_confirm' => $newPwd,
        ]);
        self::assertResponseRedirects('/connexion', 303);
        self::assertTrue(password_verify($newPwd, (string) $this->db->fetchOne('SELECT password FROM users WHERE id = 1')));
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM password_resets WHERE user_id = 1'));

        // Single-use: reusing the same reset link redirects back to forgot-password
        $this->browser->request('GET', '/reinitialiser-mot-de-passe/'.$rawResetToken);
        self::assertResponseRedirects('/mot-de-passe-oublie', 303);

        // 3. RGPD JSON Export (excludes password hash)
        $this->loginAs(1);
        $exportToken = $this->sessionToken('account_export');
        $this->browser->request('POST', '/compte/export', ['_token' => $exportToken]);
        self::assertResponseIsSuccessful();
        self::assertStringContainsString('attachment; filename="karakannou-donnees-1.json"', (string) $this->browser->getResponse()->headers->get('Content-Disposition'));
        $exported = json_decode((string) $this->browser->getResponse()->getContent(), true, 512, JSON_THROW_ON_ERROR);
        self::assertSame('singer1@example.test', $exported['account']['email']);
        self::assertArrayNotHasKey('password', $exported['account']);

        // 4. Account deletion rules: last admin cannot delete themselves; regular user can delete with valid password
        $this->loginAs(3);
        $adminDelToken = $this->sessionToken('account_delete');
        $this->browser->request('POST', '/compte/supprimer', ['_token' => $adminDelToken, 'current_password' => self::PASSWORD]);
        self::assertResponseRedirects('/compte', 303);
        self::assertSame(1, (int) $this->db->fetchOne('SELECT COUNT(*) FROM users WHERE id = 3'));

        $this->loginAs(4);
        $userDelToken = $this->sessionToken('account_delete');
        $this->browser->request('POST', '/compte/supprimer', ['_token' => $userDelToken, 'current_password' => self::PASSWORD]);
        self::assertResponseRedirects('/', 303);
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM users WHERE id = 4'));

        // 5. Console command app:maintenance purges expired password_resets and >90d webhook_events
        $this->db->insert('password_resets', [
            'user_id' => 1,
            'token_hash' => hash('sha256', 'expired-token'),
            'expires_at' => time() - 60,
            'created_at' => gmdate('c', time() - 1860),
        ]);
        $this->db->insert('webhook_events', [
            'id' => 'evt_old_95d',
            'processed_at' => gmdate('c', time() - 95 * 86400),
        ]);
        $application = new Application(self::$kernel);
        $command = $application->find('app:maintenance');
        $tester = new CommandTester($command);
        self::assertSame(0, $tester->execute([]));
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM password_resets'));
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM webhook_events'));
    }
}
