<?php

declare(strict_types=1);

namespace App\Repository;

use App\Service\Database;

final class SongRepository
{
    public const GENRES = ['Pop', 'Zouk', 'Soul', 'Electro', 'Rock', 'Chanson française', 'Variété', 'Autre'];
    public const DIFFICULTIES = ['Facile', 'Intermédiaire', 'Moyen', 'Difficile'];
    public const LANGUAGES = ['Français', 'Créole', 'Créole & Français', 'Anglais', 'Espagnol', 'Autre'];

    public function __construct(private readonly Database $database) {}

    public function search(
        string $query = '',
        string $genre = '',
        string $difficulty = '',
        string $access = '',
        string $sort = 'id',
        ?int $limit = null,
        int $offset = 0,
        string $language = '',
        string $album = '',
    ): array {
        [$whereSql, $params] = $this->buildFilters($query, $genre, $difficulty, $access, $language, $album);
        $orderBy = match ($sort) {
            'populaire' => '(SELECT COUNT(*) FROM plays p WHERE p.song_id = songs.id) DESC, songs.id ASC',
            'recent' => 'songs.id DESC',
            'titre' => 'songs.title COLLATE NOCASE ASC, songs.id ASC',
            'artiste' => 'songs.artist COLLATE NOCASE ASC, songs.title COLLATE NOCASE ASC, songs.id ASC',
            'album' => "CASE WHEN songs.album = '' THEN 1 ELSE 0 END ASC, songs.album COLLATE NOCASE ASC, songs.title COLLATE NOCASE ASC, songs.id ASC",
            'bpm' => 'songs.bpm ASC, songs.id ASC',
            'duree' => 'songs.duration ASC, songs.id ASC',
            default => 'songs.id ASC',
        };
        $sql = 'SELECT songs.*, (SELECT COUNT(*) FROM plays p WHERE p.song_id = songs.id) AS play_count FROM songs'.$whereSql.' ORDER BY '.$orderBy;
        if ($limit !== null) {
            $sql .= ' LIMIT '.max(1, $limit).' OFFSET '.max(0, $offset);
        }
        return $this->database->connection()->fetchAllAssociative($sql, $params);
    }

    public function count(
        string $query = '',
        string $genre = '',
        string $difficulty = '',
        string $access = '',
        string $language = '',
        string $album = '',
    ): int {
        [$whereSql, $params] = $this->buildFilters($query, $genre, $difficulty, $access, $language, $album);
        return (int) $this->database->connection()->fetchOne('SELECT COUNT(*) FROM songs'.$whereSql, $params);
    }

    public function genres(): array
    {
        return $this->database->connection()->fetchFirstColumn('SELECT DISTINCT genre FROM songs ORDER BY genre');
    }

    public function languages(): array
    {
        return $this->database->connection()->fetchFirstColumn("SELECT DISTINCT language FROM songs WHERE language != '' ORDER BY language");
    }

    public function albums(): array
    {
        return $this->database->connection()->fetchFirstColumn("SELECT DISTINCT album FROM songs WHERE album != '' ORDER BY album COLLATE NOCASE");
    }

    public function find(int|string $id, bool $bySlug = false): array|false
    {
        return $this->database->song($id, $bySlug);
    }

    public function insert(array $data): int
    {
        $db = $this->database->connection();
        $db->insert('songs', $data);
        return (int) $db->lastInsertId();
    }

    public function update(int $id, array $data): void
    {
        $this->database->connection()->update('songs', $data, ['id' => $id]);
    }

    /**
     * Deletes the song row and returns the media filename ONLY if no other song still references it.
     */
    public function delete(int $id): ?string
    {
        $db = $this->database->connection();
        $song = $this->find($id);
        if (!$song) {
            return null;
        }
        $mediaFile = (string) $song['media_file'];
        $db->delete('songs', ['id' => $id]);
        $remaining = (int) $db->fetchOne('SELECT COUNT(*) FROM songs WHERE media_file = ?', [$mediaFile]);
        return $remaining === 0 ? $mediaFile : null;
    }

    /**
     * @return array{0: array<int, array{time: float|int, text: string}>, 1: ?string}
     */
    public static function parseLrc(string $lyricsText): array
    {
        if (strlen($lyricsText) > 100000) {
            return [[], 'Le fichier de paroles est trop volumineux.'];
        }
        $lyrics = [];
        if (trim($lyricsText) === '') {
            return [[], null];
        }
        foreach (preg_split('/\R/u', $lyricsText) ?: [] as $line) {
            $trimmed = trim($line);
            if ($trimmed === '') {
                continue;
            }
            if (!preg_match('/^\[(\d{1,3}):([0-5]\d)(?:\.(\d{1,3}))?\](.{1,300})$/u', $trimmed, $match)) {
                return [[], 'Chaque ligne de paroles doit respecter [mm:ss.xx]Texte (300 caractères max).'];
            }
            $fraction = isset($match[3]) && $match[3] !== '' ? (float) ('0.'.$match[3]) : 0.0;
            $lyrics[] = [
                'time' => round((int) $match[1] * 60 + (int) $match[2] + $fraction, 2),
                'text' => trim($match[4]),
            ];
        }
        usort($lyrics, static fn (array $a, array $b): int => $a['time'] <=> $b['time']);
        return [$lyrics, null];
    }

    public static function formatLyricsToLrc(string $lyricsJson): string
    {
        try {
            $decoded = json_decode($lyricsJson, true, 512, JSON_THROW_ON_ERROR);
        } catch (\Throwable) {
            return '';
        }
        if (!is_array($decoded)) {
            return '';
        }
        $lines = [];
        foreach ($decoded as $item) {
            if (!is_array($item) || !isset($item['time'], $item['text'])) {
                continue;
            }
            $total = max(0.0, (float) $item['time']);
            $minutes = (int) floor($total / 60);
            $seconds = $total - ($minutes * 60);
            $wholeSeconds = (int) floor($seconds);
            $centis = (int) round(($seconds - $wholeSeconds) * 100);
            if ($centis === 100) {
                $wholeSeconds++;
                $centis = 0;
            }
            $lines[] = sprintf('[%02d:%02d.%02d] %s', $minutes, $wholeSeconds, $centis, trim((string) $item['text']));
        }
        return implode("\n", $lines);
    }

    /**
     * @return array{0: string, 1: list<mixed>}
     */
    private function buildFilters(
        string $query,
        string $genre,
        string $difficulty,
        string $access,
        string $language = '',
        string $album = '',
    ): array {
        $where = [];
        $params = [];
        if ($query !== '') {
            $tokens = preg_split('/\s+/u', trim($query), 5, PREG_SPLIT_NO_EMPTY) ?: [];
            foreach ($tokens as $token) {
                $term = '%'.str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $token).'%';
                $where[] = "(songs.title LIKE ? ESCAPE '!' OR songs.artist LIKE ? ESCAPE '!' OR songs.album LIKE ? ESCAPE '!' OR songs.genre LIKE ? ESCAPE '!' OR songs.language LIKE ? ESCAPE '!' OR CAST(COALESCE(songs.release_year, '') AS TEXT) LIKE ? ESCAPE '!')";
                array_push($params, $term, $term, $term, $term, $term, $term);
            }
        }
        if ($genre !== '') {
            $where[] = 'songs.genre = ?';
            $params[] = $genre;
        }
        if ($difficulty !== '' && in_array($difficulty, self::DIFFICULTIES, true)) {
            $where[] = 'songs.difficulty = ?';
            $params[] = $difficulty;
        }
        if ($access === 'free') {
            $where[] = 'songs.premium = 0';
        } elseif ($access === 'premium') {
            $where[] = 'songs.premium = 1';
        }
        if ($language !== '') {
            $where[] = 'songs.language = ?';
            $params[] = $language;
        }
        if ($album !== '') {
            $where[] = 'songs.album = ?';
            $params[] = $album;
        }
        return [$where ? ' WHERE '.implode(' AND ', $where) : '', $params];
    }
}
