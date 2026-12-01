<?php

declare(strict_types=1);

namespace App\Repository;

use App\Service\Database;

final class PlaylistRepository
{
    public function __construct(private readonly Database $database) {}

    public function findOwned(int $id, int $userId): array|false
    {
        return $this->database->connection()->fetchAssociative(
            'SELECT * FROM playlists WHERE id = ? AND user_id = ?',
            [$id, $userId],
        );
    }

    /**
     * Fetches all playlists and their songs in 2 constant queries (eliminating N+1).
     */
    public function forUserWithSongs(int $userId): array
    {
        $db = $this->database->connection();
        $playlists = $db->fetchAllAssociative('SELECT * FROM playlists WHERE user_id = ? ORDER BY id DESC', [$userId]);
        if (!$playlists) {
            return [];
        }
        $rows = $db->fetchAllAssociative(
            'SELECT ps.playlist_id, s.* FROM playlist_songs ps
             INNER JOIN songs s ON s.id = ps.song_id
             INNER JOIN playlists p ON p.id = ps.playlist_id
             WHERE p.user_id = ?
             ORDER BY ps.added_at ASC, s.id ASC',
            [$userId],
        );
        $grouped = [];
        foreach ($rows as $row) {
            $pid = (int) $row['playlist_id'];
            unset($row['playlist_id']);
            $grouped[$pid][] = $row;
        }
        foreach ($playlists as &$playlist) {
            $playlist['songs'] = $grouped[(int) $playlist['id']] ?? [];
        }
        unset($playlist);
        return $playlists;
    }

    public function songsInPlaylist(int $playlistId, int $userId): array
    {
        if (!$this->findOwned($playlistId, $userId)) {
            return [];
        }
        return $this->database->connection()->fetchAllAssociative(
            'SELECT s.* FROM songs s
             INNER JOIN playlist_songs ps ON ps.song_id = s.id
             WHERE ps.playlist_id = ?
             ORDER BY ps.added_at ASC, s.id ASC',
            [$playlistId],
        );
    }

    public function forUserSummary(int $userId, ?int $songId = null): array
    {
        $db = $this->database->connection();
        if ($songId !== null) {
            return $db->fetchAllAssociative(
                'SELECT p.id, p.name,
                        EXISTS(SELECT 1 FROM playlist_songs ps WHERE ps.playlist_id = p.id AND ps.song_id = ?) AS has_song
                 FROM playlists p
                 WHERE p.user_id = ?
                 ORDER BY p.id DESC',
                [$songId, $userId],
            );
        }
        return $db->fetchAllAssociative('SELECT id, name, 0 AS has_song FROM playlists WHERE user_id = ? ORDER BY id DESC', [$userId]);
    }
}
