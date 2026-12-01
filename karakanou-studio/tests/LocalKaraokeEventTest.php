<?php

declare(strict_types=1);

namespace App\Tests;

use App\Security\User;
use App\Service\Database;
use App\Service\LanNetworkHelper;
use Doctrine\DBAL\Connection;
use Symfony\Bundle\FrameworkBundle\KernelBrowser;
use Symfony\Bundle\FrameworkBundle\Test\WebTestCase;
use Symfony\Component\HttpFoundation\Request;

final class LocalKaraokeEventTest extends WebTestCase
{
    private const PASSWORD = 'Local-karaoke-event-test-971';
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

        foreach ([1 => 'party', 2 => 'free', 3 => 'party'] as $id => $plan) {
            $this->db->insert('users', [
                'id' => $id,
                'email' => 'event-user'.$id.'@example.test',
                'display_name' => $id === 1 ? 'Animateur Alex' : 'Membre '.$id,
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
        file_put_contents($mediaDir.'/local-event-test.wav', $this->buildWavBytes(2));
        $this->tempFiles[] = $mediaDir.'/local-event-test.wav';

        $songs = [
            [
                'id' => 1,
                'slug' => 'get-lucky-test',
                'title' => 'Get Lucky',
                'artist' => 'Daft Punk & Pharrell',
                'album' => 'Random Access Memories',
                'release_year' => 2013,
                'language' => 'Anglais',
                'genre' => 'Électro',
                'duration' => 248,
                'bpm' => 116,
                'difficulty' => 'Facile',
                'premium' => 0,
            ],
            [
                'id' => 2,
                'slug' => 'la-boheme-test',
                'title' => 'La Bohème',
                'artist' => 'Charles Aznavour',
                'album' => 'La Bohème (Intégrale)',
                'release_year' => 1965,
                'language' => 'Français',
                'genre' => 'Chanson française',
                'duration' => 245,
                'bpm' => 92,
                'difficulty' => 'Intermédiaire',
                'premium' => 0,
            ],
            [
                'id' => 3,
                'slug' => 'danca-kuduro-test',
                'title' => 'Dança Kuduro',
                'artist' => 'Lucenzo',
                'album' => 'Emigrante del Mundo',
                'release_year' => 2011,
                'language' => 'Portugais',
                'genre' => 'Ambiance',
                'duration' => 212,
                'bpm' => 130,
                'difficulty' => 'Festif',
                'premium' => 0,
            ],
        ];

        foreach ($songs as $song) {
            $this->db->insert('songs', [
                'id' => $song['id'],
                'slug' => $song['slug'],
                'title' => $song['title'],
                'artist' => $song['artist'],
                'album' => $song['album'],
                'release_year' => $song['release_year'],
                'language' => $song['language'],
                'genre' => $song['genre'],
                'duration' => $song['duration'],
                'bpm' => $song['bpm'],
                'difficulty' => $song['difficulty'],
                'premium' => $song['premium'],
                'artwork' => '/assets/covers/0'.$song['id'].'.svg',
                'color' => '#ff705b',
                'description' => 'Titre de test événement local',
                'media_file' => 'local-event-test.wav',
                'media_mime' => 'audio/wav',
                'lyrics' => json_encode([['time' => 0, 'text' => 'Ligne 1']], JSON_THROW_ON_ERROR),
                'created_at' => gmdate('c'),
            ]);
        }
    }

    protected function tearDown(): void
    {
        unset($_SERVER['KARAKANOU_LAN_IP'], $_ENV['KARAKANOU_LAN_IP']);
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

    private function buildWavBytes(int $seconds, int $sampleRate = 8000): string
    {
        $pcm = str_repeat("\0", $seconds * $sampleRate * 2);
        return 'RIFF'.pack('V', 36 + strlen($pcm)).'WAVEfmt '.pack('VvvVVvv', 16, 1, 1, $sampleRate, $sampleRate * 2, 2, 16).'data'.pack('V', strlen($pcm)).$pcm;
    }

    private function createLocalRoomAsHost(string $name = 'Karaoké Vendredi', string $pin = '2026', int $maxPerGuest = 2): string
    {
        $this->loginAs(1);
        $crawler = $this->browser->request('GET', '/soirees');
        self::assertResponseIsSuccessful();

        $form = $crawler->selectButton('Créer ma soirée')->form([
            'name' => $name,
            'event_location' => 'Salon principal',
            'is_local_event' => '1',
            'event_pin' => $pin,
            'max_active_per_guest' => (string) $maxPerGuest,
        ]);
        $this->browser->submit($form);
        self::assertResponseRedirects();
        $location = (string) $this->browser->getResponse()->headers->get('Location');
        self::assertMatchesRegularExpression('#^/soirees/([A-Z0-9]{6,16})$#', $location);
        return substr($location, strlen('/soirees/'));
    }

    public function testSchemaV3HasLocalEventAndSongAlbumColumns(): void
    {
        $songCols = array_column($this->db->fetchAllAssociative('PRAGMA table_info(songs)'), 'name');
        self::assertContains('album', $songCols);
        self::assertContains('release_year', $songCols);
        self::assertContains('language', $songCols);

        $roomCols = array_column($this->db->fetchAllAssociative('PRAGMA table_info(rooms)'), 'name');
        self::assertContains('is_local_event', $roomCols);
        self::assertContains('event_location', $roomCols);
        self::assertContains('event_pin', $roomCols);
        self::assertContains('max_active_per_guest', $roomCols);
        self::assertContains('registration_open', $roomCols);

        $queueCols = array_column($this->db->fetchAllAssociative('PRAGMA table_info(queue_entries)'), 'name');
        self::assertContains('participant_id', $queueCols);
        self::assertContains('singer_name', $queueCols);

        $tables = array_column($this->db->fetchAllAssociative("SELECT name FROM sqlite_master WHERE type = 'table'"), 'name');
        self::assertContains('event_participants', $tables);
    }

    public function testMultiCriteriaCatalogSearchAndAdminAlbumEditing(): void
    {
        // Search by album, year, and language
        $crawler = $this->browser->request('GET', '/catalogue?q=Random+Access+2013');
        self::assertResponseIsSuccessful();
        self::assertStringContainsString('Get Lucky', $crawler->text());
        self::assertStringNotContainsString('La Bohème', $crawler->text());

        $this->browser->request('GET', '/catalogue?langue=Portugais&tri=album');
        self::assertResponseIsSuccessful();
        self::assertStringContainsString('Dança Kuduro', (string) $this->browser->getResponse()->getContent());

        // Public API returns album metadata & filters accurately
        $this->browser->request('GET', '/api/chansons?q=Aznavour&album=La+Boh%C3%A8me+(Int%C3%A9grale)');
        self::assertResponseIsSuccessful();
        $json = json_decode((string) $this->browser->getResponse()->getContent(), true, 512, JSON_THROW_ON_ERROR);
        self::assertCount(1, $json['songs']);
        self::assertSame('La Bohème (Intégrale)', $json['songs'][0]['album']);
        self::assertSame(1965, $json['songs'][0]['release_year']);
        self::assertSame('Français', $json['songs'][0]['language']);

        // Admin updates song album/year/language
        $this->loginAs(3);
        $editCrawler = $this->browser->request('GET', '/admin/chansons/1/modifier');
        self::assertResponseIsSuccessful();
        $editForm = $editCrawler->selectButton('Enregistrer les modifications')->form([
            'title' => 'Get Lucky (Club)',
            'artist' => 'Daft Punk & Pharrell',
            'album' => 'RAM Deluxe',
            'release_year' => '2023',
            'language' => 'Anglais',
        ]);
        $this->browser->submit($editForm);
        self::assertResponseRedirects('/admin');

        $updated = $this->db->fetchAssociative('SELECT title, album, release_year, language FROM songs WHERE id = 1');
        self::assertIsArray($updated);
        self::assertSame('Get Lucky (Club)', $updated['title']);
        self::assertSame('RAM Deluxe', $updated['album']);
        self::assertSame(2023, (int) $updated['release_year']);
    }

    public function testLanNetworkHelperSelectsPrivateIpAndRejectsUntrustedBase(): void
    {
        $_SERVER['KARAKANOU_LAN_IP'] = '192.168.1.44';
        $helper = self::getContainer()->get(LanNetworkHelper::class);

        $ips = $helper->detectLanIps();
        self::assertContains('192.168.1.44', $ips);

        $request = Request::create('http://127.0.0.1:8000/soirees/ABC12345');
        $resolved = $helper->resolveQrBaseUrl($request);
        self::assertTrue($resolved['lan_server_active']);
        self::assertFalse($resolved['uses_loopback']);
        self::assertSame('http://192.168.1.44:8000', $resolved['active_base']);

        $hijacked = $helper->resolveQrBaseUrl($request, 'https://phishing.example.com');
        self::assertSame('http://192.168.1.44:8000', $hijacked['active_base']);
    }

    public function testHostTvScreenAndManualSingerRequest(): void
    {
        $_SERVER['KARAKANOU_LAN_IP'] = '192.168.1.55';
        $code = $this->createLocalRoomAsHost('Soirée Anniv', '4321', 3);

        // Host room console has QR code SVG targeting /evenement/{CODE}
        $roomCrawler = $this->browser->request('GET', '/soirees/'.$code);
        self::assertResponseIsSuccessful();
        self::assertGreaterThan(0, $roomCrawler->filter('.qr-svg-frame svg')->count());
        self::assertStringContainsString('http://192.168.1.55/evenement/'.$code, $roomCrawler->text());

        // Host adds a song specifying singer name directly
        $addForm = $roomCrawler->selectButton('Ajouter à la file')->form([
            'song_id' => '2',
            'singer_name' => 'Tonton Marc',
            'note' => 'Pour chauffer la salle',
        ]);
        $this->browser->submit($addForm);
        self::assertResponseRedirects('/soirees/'.$code);

        // Big-screen TV QR display
        $tvCrawler = $this->browser->request('GET', '/soirees/'.$code.'/ecran');
        self::assertResponseIsSuccessful();
        self::assertGreaterThan(0, $tvCrawler->filter('#tv-stage .qr-svg-large svg')->count());
        self::assertGreaterThan(0, $tvCrawler->filter('[data-fullscreen-target="#tv-stage"]')->count());
        self::assertStringContainsString('Tonton Marc', $tvCrawler->text());
        self::assertStringContainsString('PIN : 4321', $tvCrawler->text());
    }

    public function testAnonymousGuestQrOnboardingSearchRequestCapCancelAndLiveState(): void
    {
        $code = $this->createLocalRoomAsHost('Vendredi Sans Compte', '2026', 2);

        // Anonymous phone session arrives at /evenement landing
        $this->browser->restart();
        $landing = $this->browser->request('GET', '/evenement');
        self::assertResponseIsSuccessful();
        $this->browser->request('GET', '/evenement?code='.$code);
        self::assertResponseRedirects('/evenement/'.$code);

        // Guest sees onboarding form before registering, not song browser yet
        $crawler = $this->browser->request('GET', '/evenement/'.$code);
        self::assertResponseIsSuccessful();
        self::assertSame(0, $crawler->filter('[data-song-browser]')->count());
        self::assertGreaterThan(0, $crawler->filter('form[action="/evenement/'.$code.'/inscription"]')->count());

        // Wrong PIN is rejected
        $wrongForm = $crawler->selectButton('Entrer dans la soirée')->form([
            'display_name' => 'Camille',
            'table_label' => 'Table 4',
            'event_pin' => '0000',
        ]);
        $this->browser->submit($wrongForm);
        self::assertResponseRedirects('/evenement/'.$code);
        self::assertSame(0, (int) $this->db->fetchOne('SELECT COUNT(*) FROM event_participants'));

        // Valid PIN registers guest and sets HttpOnly cookie (stored hashed in DB)
        $crawler = $this->browser->request('GET', '/evenement/'.$code);
        $validForm = $crawler->selectButton('Entrer dans la soirée')->form([
            'display_name' => 'Camille',
            'table_label' => 'Table 4',
            'event_pin' => '2026',
        ]);
        $this->browser->submit($validForm);
        self::assertResponseRedirects('/evenement/'.$code);

        $cookie = $this->browser->getCookieJar()->get('karakanou_ev_'.$code);
        self::assertNotNull($cookie);
        $storedHash = $this->db->fetchOne('SELECT token_hash FROM event_participants WHERE display_name = ?', ['Camille']);
        self::assertIsString($storedHash);
        self::assertNotSame($cookie->getValue(), $storedHash);
        self::assertSame(hash('sha256', $cookie->getValue()), $storedHash);

        // After registration, guest accesses the searchable song browser with album/artist/year metadata
        $guestCrawler = $this->browser->request('GET', '/evenement/'.$code);
        self::assertResponseIsSuccessful();
        self::assertSame(1, $guestCrawler->filter('[data-song-browser]')->count());
        self::assertSame(3, $guestCrawler->filter('.song-browser-item')->count());
        self::assertStringContainsString('Random Access Memories', $guestCrawler->filter('.song-browser-list')->text());

        $reqForms = $guestCrawler->filter('form[data-event-request-form]');
        self::assertCount(3, $reqForms);
        $csrfToken = (string) $reqForms->first()->filter('input[name="_token"]')->attr('value');

        // Request song 1 via AJAX JSON
        $this->browser->request('POST', '/evenement/'.$code.'/demander', [
            '_token' => $csrfToken,
            'song_id' => '1',
            'note' => 'En duo !',
        ], [], ['HTTP_ACCEPT' => 'application/json']);
        self::assertResponseIsSuccessful();
        $res1 = json_decode((string) $this->browser->getResponse()->getContent(), true, 512, JSON_THROW_ON_ERROR);
        self::assertTrue($res1['added']);
        $firstEntryId = (int) $res1['entry_id'];

        // Duplicate waiting song rejected (422)
        $this->browser->request('POST', '/evenement/'.$code.'/demander', [
            '_token' => $csrfToken,
            'song_id' => '1',
            'note' => '',
        ], [], ['HTTP_ACCEPT' => 'application/json']);
        self::assertResponseStatusCodeSame(422);

        // Request song 2 succeeds (2/2 cap)
        $this->browser->request('POST', '/evenement/'.$code.'/demander', [
            '_token' => $csrfToken,
            'song_id' => '2',
            'note' => '',
        ], [], ['HTTP_ACCEPT' => 'application/json']);
        self::assertResponseIsSuccessful();

        // Request song 3 rejected because max_active_per_guest = 2
        $this->browser->request('POST', '/evenement/'.$code.'/demander', [
            '_token' => $csrfToken,
            'song_id' => '3',
            'note' => '',
        ], [], ['HTTP_ACCEPT' => 'application/json']);
        self::assertResponseStatusCodeSame(422);

        // Guest live polling endpoint returns album, table_label, is_mine, cancel_token, ETag/304
        $this->browser->request('GET', '/evenement/'.$code.'/etat');
        self::assertResponseIsSuccessful();
        $etag = $this->browser->getResponse()->headers->get('ETag');
        self::assertNotNull($etag);
        $state = json_decode((string) $this->browser->getResponse()->getContent(), true, 512, JSON_THROW_ON_ERROR);
        self::assertSame(1, $state['participant_count']);
        self::assertSame(2, $state['active_count']);
        self::assertCount(2, $state['entries']);
        self::assertTrue($state['entries'][0]['is_mine']);
        self::assertSame('Table 4', $state['entries'][0]['table_label']);
        self::assertSame('Random Access Memories', $state['entries'][0]['album']);
        $cancelToken = (string) $state['entries'][0]['cancel_token'];
        self::assertNotEmpty($cancelToken);

        $this->browser->request('GET', '/evenement/'.$code.'/etat', [], [], ['HTTP_If-None-Match' => $etag]);
        self::assertResponseStatusCodeSame(304);

        // Guest cancels her own waiting request and can now add song 3
        $this->browser->request('POST', '/evenement/'.$code.'/file/'.$firstEntryId.'/annuler', [
            '_token' => $cancelToken,
        ], [], ['HTTP_ACCEPT' => 'application/json']);
        self::assertResponseIsSuccessful();

        $this->browser->request('POST', '/evenement/'.$code.'/demander', [
            '_token' => $csrfToken,
            'song_id' => '3',
            'note' => 'Changement de programme',
        ], [], ['HTTP_ACCEPT' => 'application/json']);
        self::assertResponseIsSuccessful();

        // A second guest on another phone cannot cancel Camille's request
        $camilleEntryId = (int) $this->db->fetchOne("SELECT id FROM queue_entries WHERE song_id = 2 AND status = 'waiting'");
        $this->browser->restart();
        $otherCrawler = $this->browser->request('GET', '/evenement/'.$code);
        $this->browser->submit($otherCrawler->selectButton('Entrer dans la soirée')->form([
            'display_name' => 'Lucas',
            'table_label' => 'Bar',
            'event_pin' => '2026',
        ]));
        self::assertResponseRedirects('/evenement/'.$code);

        // Force-check Lucas cancellation against Camille's entry -> 403
        $lucasCrawler = $this->browser->request('GET', '/evenement/'.$code);
        // Lucas has his own participant id; calling cancel URL returns 403 (even with valid session if CSRF missing or ownership mismatch)
        $this->browser->request('POST', '/evenement/'.$code.'/file/'.$camilleEntryId.'/annuler', [
            '_token' => 'invalid-or-other-token',
        ]);
        self::assertResponseStatusCodeSame(403);
    }

    public function testHostCanPauseRequestsAndDisableOpenQrRegistration(): void
    {
        $code = $this->createLocalRoomAsHost('Soirée Contrôlée', '', 3);

        // Register a guest while open
        $this->browser->restart();
        $guestCrawler = $this->browser->request('GET', '/evenement/'.$code);
        $this->browser->submit($guestCrawler->selectButton('Entrer dans la soirée')->form([
            'display_name' => 'Nora',
        ]));
        $guestPage = $this->browser->request('GET', '/evenement/'.$code);
        $reqToken = (string) $guestPage->filter('form[data-event-request-form] input[name="_token"]')->first()->attr('value');
        $guestCookie = $this->browser->getCookieJar()->get('karakanou_ev_'.$code);
        self::assertNotNull($guestCookie);

        // Host pauses registration & requests
        $this->browser->restart();
        $this->loginAs(1);
        $roomPage = $this->browser->request('GET', '/soirees/'.$code);
        $optToken = (string) $roomPage->filter('form[action="/soirees/'.$code.'/options"] input[name="_token"]')->attr('value');
        $this->browser->request('POST', '/soirees/'.$code.'/options', [
            '_token' => $optToken,
            'is_local_event' => '1',
            'event_location' => 'Terrasse',
            'event_pin' => '',
            'max_active_per_guest' => '3',
        ]);
        self::assertResponseRedirects('/soirees/'.$code);

        // Guest with cookie sees paused state & request returns 422
        $this->browser->restart();
        $this->browser->getCookieJar()->set($guestCookie);
        $pausedGuestPage = $this->browser->request('GET', '/evenement/'.$code);
        self::assertStringContainsString('en pause', $pausedGuestPage->text());
        $pausedToken = (string) $pausedGuestPage->filter('form[data-event-request-form] input[name="_token"]')->first()->attr('value');
        $this->browser->request('POST', '/evenement/'.$code.'/demander', [
            '_token' => $pausedToken ?: $reqToken,
            'song_id' => '1',
        ], [], ['HTTP_ACCEPT' => 'application/json']);
        self::assertResponseStatusCodeSame(422);

        // Host disables open QR mode entirely
        $this->browser->restart();
        $this->loginAs(1);
        $roomPage = $this->browser->request('GET', '/soirees/'.$code);
        $optToken = (string) $roomPage->filter('form[action="/soirees/'.$code.'/options"] input[name="_token"]')->attr('value');
        $this->browser->request('POST', '/soirees/'.$code.'/options', [
            '_token' => $optToken,
            'event_location' => 'Terrasse',
            'max_active_per_guest' => '3',
        ]);
        self::assertResponseRedirects('/soirees/'.$code);

        $this->browser->restart();
        $disabledPage = $this->browser->request('GET', '/evenement/'.$code);
        self::assertResponseIsSuccessful();
        self::assertStringContainsString('invitation privée', $disabledPage->text());
        self::assertSame(0, $disabledPage->filter('form[action="/evenement/'.$code.'/inscription"]')->count());
    }
}
