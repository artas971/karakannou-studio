<?php
namespace App\Controller;

use App\Repository\SongRepository;
use App\Security\User;
use App\Service\Database;
use App\Service\MediaMetadataExtractor;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\File\UploadedFile;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;
use Symfony\Component\String\Slugger\AsciiSlugger;

final class AdminController extends AbstractController
{
    private const ALLOWED_MEDIA = [
        'audio/mpeg' => 'mp3',
        'audio/wav' => 'wav',
        'audio/x-wav' => 'wav',
        'video/mp4' => 'mp4',
        'audio/mp4' => 'mp4',
    ];
    private const COVERS = [
        '/assets/covers/01.svg', '/assets/covers/02.svg', '/assets/covers/03.svg', '/assets/covers/04.svg',
        '/assets/covers/05.svg', '/assets/covers/06.svg', '/assets/covers/07.svg', '/assets/covers/08.svg',
    ];

    public function __construct(
        private readonly Database $database,
        private readonly SongRepository $songs,
        private readonly MediaMetadataExtractor $metadataExtractor,
        private readonly string $projectDir,
        private readonly bool $demoMode,
        private readonly string $environment,
    ) {}

    #[Route('/admin', name: 'app_admin', methods: ['GET'])]
    public function index(Request $request): Response
    {
        $db = $this->database->connection();
        $stats = [];
        foreach (['users', 'songs', 'rooms', 'plays'] as $table) {
            $stats[$table] = (int) $db->fetchOne('SELECT COUNT(*) FROM '.$table);
        }
        $allowedStatuses = ($this->demoMode && in_array($this->environment, ['dev', 'test'], true))
            ? "('active', 'trialing', 'demo')"
            : "('active', 'trialing')";
        $stats['subscriptions'] = (int) $db->fetchOne(
            "SELECT COUNT(*) FROM users WHERE plan IN ('plus', 'party') AND subscription_status IN $allowedStatuses AND subscription_until > ? AND risk_blocked = 0",
            [time()],
        );
        $stats['risk_blocked'] = (int) $db->fetchOne('SELECT COUNT(*) FROM users WHERE risk_blocked = 1');

        $memberQuery = mb_substr(trim($request->query->getString('membre')), 0, 80);
        $params = [];
        $where = '';
        if ($memberQuery !== '') {
            $where = " WHERE (email LIKE ? ESCAPE '!' OR display_name LIKE ? ESCAPE '!')";
            $term = '%'.str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $memberQuery).'%';
            $params = [$term, $term];
        }
        $rawUsers = $db->fetchAllAssociative('SELECT * FROM users'.$where.' ORDER BY risk_blocked DESC, id DESC LIMIT 100', $params);
        $users = array_map(static function (array $row): array {
            $entity = new User($row);
            $effectivePlan = $entity->getPlan();
            $status = (string) ($row['subscription_status'] ?? 'inactive');
            $risk = (bool) ($row['risk_blocked'] ?? false);
            $statusLabel = match (true) {
                $risk => 'Revue requise',
                $effectivePlan !== 'free' && $status === 'demo' => 'Démo active',
                $effectivePlan !== 'free' => 'Actif',
                $row['plan'] !== 'free' && (int) ($row['subscription_until'] ?? 0) <= time() => 'Expiré',
                default => 'Découverte',
            };
            return [
                'id' => (int) $row['id'],
                'email' => $row['email'],
                'display_name' => $row['display_name'],
                'effective_plan' => $effectivePlan,
                'status_label' => $statusLabel,
                'risk_blocked' => $risk,
                'created_at' => $row['created_at'],
            ];
        }, $rawUsers);

        return $this->render('admin.html.twig', [
            'stats' => $stats,
            'songs' => $this->songs->search(),
            'users' => $users,
            'member_query' => $memberQuery,
            'covers' => self::COVERS,
            'genres' => SongRepository::GENRES,
            'difficulties' => SongRepository::DIFFICULTIES,
            'languages' => SongRepository::LANGUAGES,
        ]);
    }

    #[Route('/admin/chansons', name: 'app_admin_song', methods: ['POST'])]
    public function upload(Request $request): Response
    {
        if (!$this->isCsrfTokenValid('admin_song', $request->request->getString('_token'))) {
            throw $this->createAccessDeniedException();
        }
        [$fields, $lyrics, $error] = $this->validateSongFields($request);
        $file = $request->files->get('media');
        if (!$error) {
            if (!$file instanceof UploadedFile || !$file->isValid() || $file->getSize() > 500 * 1024 * 1024) {
                $error = 'Choisis un fichier valide de 500 Mo maximum.';
            } elseif (!isset(self::ALLOWED_MEDIA[(new \finfo(FILEINFO_MIME_TYPE))->file($file->getPathname())])) {
                $error = 'Formats acceptés : MP3, WAV et MP4, vérifiés par leur contenu.';
            }
        }
        if ($error) {
            $this->addFlash('error', $error);
            return $this->redirect('/admin', 303);
        }
        /** @var UploadedFile $file */
        $mime = (string) (new \finfo(FILEINFO_MIME_TYPE))->file($file->getPathname());
        $filename = bin2hex(random_bytes(20)).'.'.self::ALLOWED_MEDIA[$mime];
        $targetDir = $this->projectDir.'/var/media';
        if (!is_dir($targetDir)) {
            mkdir($targetDir, 0775, true);
        }
        $file->move($targetDir, $filename);
        $targetPath = $targetDir.'/'.$filename;
        $duration = $fields['duration'] > 0
            ? $fields['duration']
            : $this->metadataExtractor->extractDurationSeconds($targetPath, $mime);

        try {
            $slug = (string) (new AsciiSlugger('fr'))->slug($fields['title'])->lower().'-'.bin2hex(random_bytes(4));
            $this->songs->insert([
                'slug' => $slug,
                'title' => $fields['title'],
                'artist' => $fields['artist'],
                'album' => $fields['album'],
                'release_year' => $fields['release_year'],
                'language' => $fields['language'],
                'genre' => $fields['genre'],
                'duration' => $duration,
                'bpm' => $fields['bpm'],
                'difficulty' => $fields['difficulty'],
                'premium' => $fields['premium'],
                'artwork' => $fields['artwork'],
                'color' => '#ff705b',
                'description' => $fields['description'],
                'media_file' => $filename,
                'media_mime' => $mime,
                'lyrics' => json_encode($lyrics, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE),
                'created_at' => gmdate('c'),
            ]);
        } catch (\Throwable $e) {
            @unlink($targetPath);
            throw $e;
        }
        $this->addFlash('success', 'Titre ajouté au catalogue. Son média reste protégé côté serveur.');
        return $this->redirect('/admin', 303);
    }

    #[Route('/admin/chansons/{id}/modifier', name: 'app_admin_song_edit', requirements: ['id' => '\d+'], methods: ['GET', 'POST'])]
    public function editSong(int $id, Request $request): Response
    {
        $song = $this->songs->find($id) ?: throw $this->createNotFoundException();
        if ($request->isMethod('POST')) {
            if (!$this->isCsrfTokenValid('admin_song_edit'.$id, $request->request->getString('_token'))) {
                throw $this->createAccessDeniedException();
            }
            [$fields, $lyrics, $error] = $this->validateSongFields($request);
            $newMedia = $request->files->get('media');
            $newMime = null;
            if (!$error && $newMedia instanceof UploadedFile && $newMedia->getError() !== UPLOAD_ERR_NO_FILE) {
                if (!$newMedia->isValid() || $newMedia->getSize() > 500 * 1024 * 1024) {
                    $error = 'Choisis un fichier valide de 500 Mo maximum.';
                } else {
                    $detected = (string) (new \finfo(FILEINFO_MIME_TYPE))->file($newMedia->getPathname());
                    if (!isset(self::ALLOWED_MEDIA[$detected])) {
                        $error = 'Formats acceptés : MP3, WAV et MP4, vérifiés par leur contenu.';
                    } else {
                        $newMime = $detected;
                    }
                }
            }
            if ($error) {
                $this->addFlash('error', $error);
                return $this->redirect('/admin/chansons/'.$id.'/modifier', 303);
            }

            $updateData = [
                'title' => $fields['title'],
                'artist' => $fields['artist'],
                'album' => $fields['album'],
                'release_year' => $fields['release_year'],
                'language' => $fields['language'],
                'genre' => $fields['genre'],
                'bpm' => $fields['bpm'],
                'difficulty' => $fields['difficulty'],
                'premium' => $fields['premium'],
                'artwork' => $fields['artwork'],
                'description' => $fields['description'],
                'duration' => $fields['duration'] > 0 ? $fields['duration'] : (int) $song['duration'],
                'lyrics' => json_encode($lyrics, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE),
            ];

            if ($newMedia instanceof UploadedFile && $newMime !== null) {
                $targetDir = $this->projectDir.'/var/media';
                $filename = bin2hex(random_bytes(20)).'.'.self::ALLOWED_MEDIA[$newMime];
                $newMedia->move($targetDir, $filename);
                $extracted = $this->metadataExtractor->extractDurationSeconds($targetDir.'/'.$filename, $newMime);
                if ($fields['duration'] <= 0 && $extracted > 0) {
                    $updateData['duration'] = $extracted;
                }
                $oldMedia = (string) $song['media_file'];
                $updateData['media_file'] = $filename;
                $updateData['media_mime'] = $newMime;
                $this->songs->update($id, $updateData);
                $stillUsed = (int) $this->database->connection()->fetchOne('SELECT COUNT(*) FROM songs WHERE media_file = ?', [$oldMedia]);
                if ($stillUsed === 0 && is_file($targetDir.'/'.$oldMedia)) {
                    @unlink($targetDir.'/'.$oldMedia);
                }
            } else {
                $this->songs->update($id, $updateData);
            }

            $this->addFlash('success', 'Le morceau « '.$fields['title'].' » a été mis à jour.');
            return $this->redirect('/admin', 303);
        }

        return $this->render('admin_song_edit.html.twig', [
            'song' => $song,
            'lyrics_lrc' => SongRepository::formatLyricsToLrc((string) $song['lyrics']),
            'covers' => self::COVERS,
            'genres' => SongRepository::GENRES,
            'difficulties' => SongRepository::DIFFICULTIES,
            'languages' => SongRepository::LANGUAGES,
        ]);
    }

    #[Route('/admin/chansons/{id}/supprimer', name: 'app_admin_song_delete', requirements: ['id' => '\d+'], methods: ['POST'])]
    public function deleteSong(int $id, Request $request): Response
    {
        if (!$this->isCsrfTokenValid('admin_song_delete'.$id, $request->request->getString('_token'))) {
            throw $this->createAccessDeniedException();
        }
        $song = $this->songs->find($id) ?: throw $this->createNotFoundException();
        $orphanMedia = $this->songs->delete($id);
        if ($orphanMedia !== null) {
            $path = $this->projectDir.'/var/media/'.basename($orphanMedia);
            if (is_file($path)) {
                @unlink($path);
            }
        }
        $this->addFlash('info', 'Le titre « '.$song['title'].' » a été retiré du catalogue.');
        return $this->redirect('/admin', 303);
    }

    #[Route('/admin/utilisateurs/{id}/debloquer', name: 'app_admin_user_unblock', requirements: ['id' => '\d+'], methods: ['POST'])]
    public function unblockUser(int $id, Request $request): Response
    {
        if (!$this->isCsrfTokenValid('admin_unblock'.$id, $request->request->getString('_token'))) {
            throw $this->createAccessDeniedException();
        }
        $db = $this->database->connection();
        $target = $db->fetchAssociative('SELECT id, display_name, risk_blocked FROM users WHERE id = ?', [$id]);
        if (!$target) {
            throw $this->createNotFoundException();
        }
        $db->update('users', [
            'risk_blocked' => 0,
            'subscription_status' => 'inactive',
        ], ['id' => $id]);
        $this->addFlash('success', 'Le blocage de facturation de « '.$target['display_name'].' » a été levé.');
        return $this->redirect('/admin', 303);
    }

    /**
     * @return array{0: array<string, mixed>, 1: list<array{time: float|int, text: string}>, 2: ?string}
     */
    private function validateSongFields(Request $request): array
    {
        $title = trim($request->request->getString('title'));
        $artist = trim($request->request->getString('artist'));
        $album = mb_substr(trim($request->request->getString('album')), 0, 120);
        $yearRaw = trim($request->request->getString('release_year'));
        $releaseYear = ($yearRaw !== '' && is_numeric($yearRaw)) ? max(1900, min(2100, (int) $yearRaw)) : null;
        $language = trim($request->request->getString('language', 'Français'));
        if (!in_array($language, SongRepository::LANGUAGES, true)) {
            $language = 'Français';
        }
        $genre = trim($request->request->getString('genre'));
        $difficulty = trim($request->request->getString('difficulty', 'Facile'));
        if (!in_array($difficulty, SongRepository::DIFFICULTIES, true)) {
            $difficulty = 'Facile';
        }
        $bpm = max(40, min(240, $request->request->getInt('bpm', 100) ?: 100));
        $duration = max(0, min(7200, $request->request->getInt('duration', 0)));
        $artwork = trim($request->request->getString('artwork', '/assets/covers/08.svg'));
        if (!in_array($artwork, self::COVERS, true)) {
            $artwork = '/assets/covers/08.svg';
        }
        $description = mb_substr(trim($request->request->getString('description')), 0, 400);
        if ($description === '') {
            $description = 'Titre ajouté par l’équipe KarakAnnou.';
        }

        if (mb_strlen($title) < 2 || mb_strlen($title) > 120 || mb_strlen($artist) < 2 || mb_strlen($artist) > 100 || !in_array($genre, SongRepository::GENRES, true)) {
            return [[], [], 'Vérifie le titre (2–120), l’artiste (2–100) et le genre.'];
        }

        [$lyrics, $lrcError] = SongRepository::parseLrc($request->request->getString('lyrics'));
        if ($lrcError !== null) {
            return [[], [], $lrcError];
        }

        return [[
            'title' => $title,
            'artist' => $artist,
            'album' => $album,
            'release_year' => $releaseYear,
            'language' => $language,
            'genre' => $genre,
            'difficulty' => $difficulty,
            'bpm' => $bpm,
            'duration' => $duration,
            'premium' => (int) $request->request->getBoolean('premium'),
            'artwork' => $artwork,
            'description' => $description,
        ], $lyrics, null];
    }
}
