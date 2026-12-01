<?php
namespace App\Controller;

use App\Repository\PlaylistRepository;
use App\Security\User;
use App\Service\Database;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

final class LibraryController extends AbstractController
{
    public function __construct(
        private readonly Database $database,
        private readonly PlaylistRepository $playlists,
    ) {}

    private function userId(): int { /** @var User $user */ $user = $this->getUser(); return $user->getId(); }

    private function csrf(Request $request, string $id): void
    {
        if (!$this->isCsrfTokenValid($id, $request->request->getString('_token'))) {
            throw $this->createAccessDeniedException();
        }
    }

    private function playlist(int $id): array
    {
        return $this->playlists->findOwned($id, $this->userId()) ?: throw $this->createNotFoundException();
    }

    private function safeLocalRedirect(Request $request, string $fallback): string
    {
        $target = trim($request->request->getString('_redirect'));
        if ($target !== '' && preg_match('~^/[A-Za-z0-9/_?=&%-]*$~', $target) && !str_starts_with($target, '//')) {
            return $target;
        }
        return $fallback;
    }

    #[Route('/favoris', name: 'app_favorites', methods: ['GET'])]
    public function favorites(): Response
    {
        $songs = $this->database->connection()->fetchAllAssociative(
            'SELECT s.* FROM songs s INNER JOIN favorites f ON f.song_id = s.id WHERE f.user_id = ? ORDER BY s.id DESC',
            [$this->userId()],
        );
        return $this->render('favorites.html.twig', ['songs' => $songs, 'favorite_ids' => array_column($songs, 'id')]);
    }

    #[Route('/favoris/{id}', name: 'app_favorite_toggle', requirements: ['id' => '\d+'], methods: ['POST'])]
    public function favorite(Request $request, int $id): Response
    {
        $this->csrf($request, 'favorite'.$id);
        if (!$this->database->song($id)) {
            throw $this->createNotFoundException();
        }
        $db = $this->database->connection();
        $key = ['user_id' => $this->userId(), 'song_id' => $id];
        $wasFavorite = in_array($id, $this->database->favoriteIds($this->userId()), true);
        if ($wasFavorite) {
            $db->delete('favorites', $key);
            $message = 'Titre retiré des favoris.';
        } else {
            $db->executeStatement('INSERT OR IGNORE INTO favorites (user_id, song_id) VALUES (?, ?)', array_values($key));
            $message = 'Titre ajouté à tes favoris.';
        }
        if (str_contains((string) $request->headers->get('Accept', ''), 'application/json')) {
            return $this->json(['favorite' => !$wasFavorite, 'song_id' => $id, 'message' => $message]);
        }
        $this->addFlash($wasFavorite ? 'info' : 'success', $message);
        return $this->redirect($this->safeLocalRedirect($request, '/favoris'), 303);
    }

    #[Route('/playlists', name: 'app_playlists', methods: ['GET', 'POST'])]
    public function playlists(Request $request): Response
    {
        $db = $this->database->connection();
        if ($request->isMethod('POST')) {
            $this->csrf($request, 'playlist_create');
            $name = trim($request->request->getString('name'));
            if (mb_strlen($name) < 2 || mb_strlen($name) > 80) {
                $this->addFlash('error', 'Donne un nom de 2 à 80 caractères à ta playlist.');
            } elseif ((int) $db->fetchOne('SELECT COUNT(*) FROM playlists WHERE user_id = ?', [$this->userId()]) >= 100) {
                $this->addFlash('error', 'La limite est de 100 playlists par compte.');
            } else {
                $db->insert('playlists', ['user_id' => $this->userId(), 'name' => $name, 'created_at' => gmdate('c')]);
                $this->addFlash('success', 'Playlist créée. Ajoute tes titres préférés !');
            }
            return $this->redirect('/playlists', 303);
        }
        return $this->render('playlists.html.twig', [
            'playlists' => $this->playlists->forUserWithSongs($this->userId()),
            'songs' => $this->database->songs(),
        ]);
    }

    #[Route('/playlists/{id}/ajouter', name: 'app_playlist_add', requirements: ['id' => '\d+'], methods: ['POST'])]
    public function add(Request $request, int $id): Response
    {
        $this->csrf($request, 'playlist'.$id);
        $playlist = $this->playlist($id);
        $songId = $request->request->getInt('song_id');
        if (!$this->database->song($songId)) {
            throw $this->createNotFoundException();
        }
        $this->database->connection()->executeStatement(
            'INSERT OR IGNORE INTO playlist_songs (playlist_id, song_id, added_at) VALUES (?, ?, ?)',
            [$id, $songId, gmdate('c')],
        );
        $message = sprintf('Titre ajouté à « %s ».', $playlist['name']);
        if (str_contains((string) $request->headers->get('Accept', ''), 'application/json')) {
            return $this->json(['added' => true, 'playlist_id' => $id, 'song_id' => $songId, 'message' => $message]);
        }
        $this->addFlash('success', 'Titre ajouté à la playlist.');
        return $this->redirect($this->safeLocalRedirect($request, '/playlists'), 303);
    }

    #[Route('/playlists/{id}/retirer/{songId}', name: 'app_playlist_remove', requirements: ['id' => '\d+', 'songId' => '\d+'], methods: ['POST'])]
    public function remove(Request $request, int $id, int $songId): Response
    {
        $this->csrf($request, 'playlist'.$id);
        $this->playlist($id);
        $this->database->connection()->delete('playlist_songs', ['playlist_id' => $id, 'song_id' => $songId]);
        $this->addFlash('info', 'Titre retiré de la playlist.');
        return $this->redirect('/playlists', 303);
    }

    #[Route('/playlists/{id}/supprimer', name: 'app_playlist_delete', requirements: ['id' => '\d+'], methods: ['POST'])]
    public function delete(Request $request, int $id): Response
    {
        $this->csrf($request, 'playlist_delete'.$id);
        $this->playlist($id);
        $this->database->connection()->delete('playlists', ['id' => $id, 'user_id' => $this->userId()]);
        $this->addFlash('info', 'Playlist supprimée.');
        return $this->redirect('/playlists', 303);
    }
}
