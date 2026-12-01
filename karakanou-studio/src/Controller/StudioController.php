<?php
namespace App\Controller;

use App\Repository\PlaylistRepository;
use App\Repository\RoomRepository;
use App\Repository\SongRepository;
use App\Security\User;
use App\Service\Database;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Exception\AccessDeniedHttpException;
use Symfony\Component\Routing\Attribute\Route;

final class StudioController extends AbstractController
{
    private const CATALOGUE_PER_PAGE = 24;

    public function __construct(
        private readonly Database $database,
        private readonly SongRepository $songs,
        private readonly PlaylistRepository $playlists,
        private readonly RoomRepository $rooms,
        private readonly string $projectDir,
    ) {}

    #[Route('/sante', name: 'app_health', methods: ['GET'])]
    public function health(): Response
    {
        $this->database->connection()->fetchOne('SELECT 1 FROM schema_versions LIMIT 1');
        return $this->json(['app' => 'karakanou-studio', 'status' => 'ok']);
    }

    #[Route('/', name: 'app_home', methods: ['GET'])]
    public function home(): Response
    {
        $songs = $this->songs->search();
        $user = $this->getUser();
        return $this->render('home.html.twig', [
            'songs' => array_slice($songs, 0, 8),
            'featured' => $songs[0] ?? null,
            'favorite_ids' => $user instanceof User ? $this->database->favoriteIds($user->getId()) : [],
            'stats' => [
                'songs' => count($songs),
                'genres' => count(array_unique(array_column($songs, 'genre'))),
            ],
        ]);
    }

    #[Route('/catalogue', name: 'app_catalogue', methods: ['GET'])]
    public function catalogue(Request $request): Response
    {
        $query = mb_substr(trim($request->query->getString('q')), 0, 100);
        $genre = mb_substr(trim($request->query->getString('genre')), 0, 40);
        $language = mb_substr(trim($request->query->getString('langue')), 0, 40);
        $album = mb_substr(trim($request->query->getString('album')), 0, 120);
        $difficulty = mb_substr(trim($request->query->getString('difficulte')), 0, 20);
        if (!in_array($difficulty, SongRepository::DIFFICULTIES, true)) {
            $difficulty = '';
        }
        $access = $request->query->getString('acces');
        if (!in_array($access, ['free', 'premium'], true)) {
            $access = '';
        }
        $sort = $request->query->getString('tri', 'id');
        if (!in_array($sort, ['id', 'populaire', 'recent', 'titre', 'artiste', 'album', 'bpm', 'duree'], true)) {
            $sort = 'id';
        }
        $total = $this->songs->count($query, $genre, $difficulty, $access, $language, $album);
        $pages = max(1, (int) ceil($total / self::CATALOGUE_PER_PAGE));
        $page = min($pages, max(1, $request->query->getInt('page', 1)));
        $songs = $this->songs->search($query, $genre, $difficulty, $access, $sort, self::CATALOGUE_PER_PAGE, ($page - 1) * self::CATALOGUE_PER_PAGE, $language, $album);

        $user = $this->getUser();
        return $this->render('catalogue.html.twig', [
            'songs' => $songs,
            'query' => $query,
            'genre' => $genre,
            'language' => $language,
            'album' => $album,
            'difficulty' => $difficulty,
            'access' => $access,
            'sort' => $sort,
            'count' => $total,
            'page' => $page,
            'pages' => $pages,
            'genres' => $this->songs->genres(),
            'languages' => $this->songs->languages(),
            'albums' => $this->songs->albums(),
            'difficulties' => SongRepository::DIFFICULTIES,
            'favorite_ids' => $user instanceof User ? $this->database->favoriteIds($user->getId()) : [],
        ]);
    }

    #[Route('/api/chansons', name: 'app_api_songs', methods: ['GET'])]
    public function apiSongs(Request $request): JsonResponse
    {
        $query = mb_substr(trim($request->query->getString('q')), 0, 100);
        $genre = mb_substr(trim($request->query->getString('genre')), 0, 40);
        $language = mb_substr(trim($request->query->getString('langue')), 0, 40);
        $album = mb_substr(trim($request->query->getString('album')), 0, 120);
        $sort = $request->query->getString('tri', 'titre');
        if (!in_array($sort, ['id', 'populaire', 'recent', 'titre', 'artiste', 'album', 'bpm', 'duree'], true)) {
            $sort = 'titre';
        }
        $limit = min(200, max(1, $request->query->getInt('limit', 50)));
        $rows = $this->songs->search($query, $genre, '', '', $sort, $limit, 0, $language, $album);
        $items = array_map(static fn (array $s): array => [
            'id' => (int) $s['id'],
            'slug' => $s['slug'],
            'title' => $s['title'],
            'artist' => $s['artist'],
            'album' => (string) ($s['album'] ?? ''),
            'release_year' => isset($s['release_year']) && $s['release_year'] !== null ? (int) $s['release_year'] : null,
            'language' => (string) ($s['language'] ?? 'Français'),
            'genre' => $s['genre'],
            'bpm' => (int) $s['bpm'],
            'duration' => (int) $s['duration'],
            'difficulty' => $s['difficulty'],
            'premium' => (bool) $s['premium'],
            'artwork' => $s['artwork'],
        ], $rows);
        return $this->json(['songs' => $items]);
    }

    #[Route('/chanter/{slug}', name: 'app_player', methods: ['GET'])]
    public function player(string $slug, Request $request): Response
    {
        $song = $this->songs->find($slug, true) ?: throw $this->createNotFoundException();
        $user = $this->getUser();
        $canPlay = !$song['premium'] || ($user instanceof User && $user->isPremium());
        $queueContext = $user instanceof User ? $this->resolveQueueContext($song, $user, $request) : null;

        return $this->render('player.html.twig', [
            'song' => $song,
            'lyrics' => $canPlay ? json_decode($song['lyrics'], true, 512, JSON_THROW_ON_ERROR) : [],
            'can_play' => $canPlay,
            'media_url' => '/media/'.$song['id'],
            'favorite' => $user instanceof User && in_array((int) $song['id'], $this->database->favoriteIds($user->getId()), true),
            'user_playlists' => $user instanceof User ? $this->playlists->forUserSummary($user->getId(), (int) $song['id']) : [],
            'queue_context' => $queueContext,
        ]);
    }

    #[Route('/media/{id}', name: 'app_media', requirements: ['id' => '\d+'], methods: ['GET', 'HEAD'])]
    public function media(int $id): Response
    {
        $song = $this->songs->find($id) ?: throw $this->createNotFoundException();
        $user = $this->getUser();
        if ($song['premium'] && !($user instanceof User && $user->isPremium())) {
            throw new AccessDeniedHttpException();
        }
        $base = realpath($this->projectDir.'/var/media');
        $file = realpath($this->projectDir.'/var/media/'.$song['media_file']);
        if (!$base || !$file || !str_starts_with($file, $base.DIRECTORY_SEPARATOR) || !is_file($file)) {
            throw $this->createNotFoundException();
        }
        $accelPrefix = trim((string) ($_SERVER['MEDIA_ACCEL_PREFIX'] ?? $_ENV['MEDIA_ACCEL_PREFIX'] ?? ''));
        if ($accelPrefix !== '') {
            $accelResponse = new Response('', Response::HTTP_OK, [
                'Content-Type' => $song['media_mime'],
                'Content-Disposition' => 'inline; filename="'.basename($file).'"',
                'X-Accel-Redirect' => rtrim($accelPrefix, '/').'/'.basename($file),
            ]);
            return $accelResponse;
        }
        $response = new BinaryFileResponse($file);
        $response->setPrivate();
        $response->setAutoEtag();
        $response->headers->set('Content-Type', $song['media_mime']);
        $response->headers->set('Accept-Ranges', 'bytes');
        $response->setContentDisposition('inline', basename($file));
        return $response;
    }

    #[Route('/abonnements', name: 'app_pricing', methods: ['GET'])]
    public function pricing(Request $request): Response
    {
        $paymentState = $request->query->getString('paiement');
        return $this->render('pricing.html.twig', [
            'payment_state' => in_array($paymentState, ['annule', 'en-cours'], true) ? $paymentState : '',
        ]);
    }

    #[Route('/mentions-legales', name: 'app_legal', methods: ['GET'])]
    #[Route('/informations', name: 'app_information', methods: ['GET'])]
    public function legal(): Response { return $this->render('legal.html.twig'); }

    private function resolveQueueContext(array $currentSong, User $user, Request $request): ?array
    {
        $playlistId = $request->query->getInt('playlist');
        if ($playlistId > 0) {
            $playlist = $this->playlists->findOwned($playlistId, $user->getId());
            if (!$playlist) {
                return null;
            }
            $tracks = $this->playlists->songsInPlaylist($playlistId, $user->getId());
            $next = null;
            foreach ($tracks as $idx => $track) {
                if ((int) $track['id'] === (int) $currentSong['id'] && isset($tracks[$idx + 1])) {
                    $next = $tracks[$idx + 1];
                    break;
                }
            }
            return [
                'type' => 'playlist',
                'label' => $playlist['name'],
                'back_url' => '/playlists',
                'next_url' => $next ? '/chanter/'.$next['slug'].'?playlist='.$playlistId : null,
                'next_title' => $next['title'] ?? null,
                'next_subtitle' => $next['artist'] ?? null,
            ];
        }

        $roomCode = strtoupper(trim($request->query->getString('soiree')));
        if ($roomCode !== '' && preg_match('/^[A-Z0-9]{6,16}$/', $roomCode)) {
            $room = $this->rooms->findByCode($roomCode);
            if (!$room) {
                return null;
            }
            $isOwner = (int) $room['owner_id'] === $user->getId();
            $isMember = $isOwner || (bool) $this->database->connection()->fetchOne(
                'SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?',
                [$room['id'], $user->getId()],
            );
            if (!$isMember) {
                return null;
            }
            $entries = array_values(array_filter(
                $this->rooms->queueEntries((int) $room['id']),
                static fn (array $e): bool => $e['status'] !== 'done',
            ));
            $nextEntry = null;
            foreach ($entries as $idx => $entry) {
                if ($entry['slug'] === $currentSong['slug'] && isset($entries[$idx + 1])) {
                    $nextEntry = $entries[$idx + 1];
                    break;
                }
            }
            if (!$nextEntry && isset($entries[0]) && $entries[0]['slug'] !== $currentSong['slug']) {
                $nextEntry = $entries[0];
            }
            return [
                'type' => 'room',
                'label' => $room['name'],
                'room_code' => $room['code'],
                'is_owner' => $isOwner,
                'back_url' => '/soirees/'.$room['code'],
                'next_url' => $nextEntry ? '/chanter/'.$nextEntry['slug'].'?soiree='.$room['code'] : null,
                'next_entry_id' => $nextEntry ? (int) $nextEntry['id'] : null,
                'next_title' => $nextEntry['title'] ?? null,
                'next_subtitle' => $nextEntry ? 'Au micro : '.$nextEntry['requester_name'] : null,
            ];
        }

        return null;
    }
}
