<?php

declare(strict_types=1);

namespace App\Repository;

use App\Service\Database;
use Doctrine\DBAL\Connection;

final class RoomRepository
{
    private const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

    public function __construct(private readonly Database $database) {}

    public function generateCode(int $length = 8): string
    {
        $db = $this->database->connection();
        $max = strlen(self::ALPHABET) - 1;
        do {
            $code = '';
            for ($i = 0; $i < $length; $i++) {
                $code .= self::ALPHABET[random_int(0, $max)];
            }
        } while ($db->fetchOne('SELECT 1 FROM rooms WHERE code = ?', [$code]));
        return $code;
    }

    public function findByCode(string $code): array|false
    {
        return $this->database->connection()->fetchAssociative('SELECT * FROM rooms WHERE code = ?', [strtoupper($code)]);
    }

    public function forUser(int $userId): array
    {
        return $this->database->connection()->fetchAllAssociative(
            "SELECT r.*, u.display_name AS owner_name,
                    (SELECT COUNT(*) FROM queue_entries q WHERE q.room_id = r.id AND q.status != 'done') AS entry_count,
                    (SELECT COUNT(*) FROM event_participants ep WHERE ep.room_id = r.id) AS participant_count
             FROM rooms r
             JOIN users u ON u.id = r.owner_id
             WHERE r.owner_id = ? OR EXISTS (SELECT 1 FROM room_members m WHERE m.room_id = r.id AND m.user_id = ?)
             ORDER BY r.id DESC",
            [$userId, $userId],
        );
    }

    public function queueEntries(int $roomId): array
    {
        return $this->database->connection()->fetchAllAssociative(
            "SELECT q.*, s.title, s.artist, s.album, s.release_year, s.language, s.genre, s.difficulty, s.slug, s.artwork, s.duration, s.premium,
                    COALESCE(NULLIF(q.singer_name, ''), ep.display_name, u.display_name, 'Invité') AS requester_name,
                    COALESCE(ep.table_label, '') AS table_label
             FROM queue_entries q
             JOIN songs s ON s.id = q.song_id
             LEFT JOIN users u ON u.id = q.user_id
             LEFT JOIN event_participants ep ON ep.id = q.participant_id
             WHERE q.room_id = ?
             ORDER BY CASE q.status WHEN 'playing' THEN 0 WHEN 'waiting' THEN 1 ELSE 2 END,
                      CASE WHEN q.position > 0 THEN q.position ELSE q.id END ASC,
                      q.id ASC",
            [$roomId],
        );
    }

    public function participants(int $roomId): array
    {
        return $this->database->connection()->fetchAllAssociative(
            "SELECT ep.id, ep.display_name, ep.table_label, ep.created_at,
                    (SELECT COUNT(*) FROM queue_entries q WHERE q.participant_id = ep.id AND q.status != 'done') AS active_songs,
                    (SELECT COUNT(*) FROM queue_entries q WHERE q.participant_id = ep.id) AS total_songs
             FROM event_participants ep
             WHERE ep.room_id = ?
             ORDER BY ep.id DESC",
            [$roomId],
        );
    }

    public function registerParticipant(int $roomId, string $displayName, string $tableLabel, ?int $userId, string $rawToken): array
    {
        $db = $this->database->connection();
        $db->insert('event_participants', [
            'room_id' => $roomId,
            'user_id' => $userId,
            'display_name' => $displayName,
            'table_label' => $tableLabel,
            'token_hash' => hash('sha256', $rawToken),
            'created_at' => gmdate('c'),
        ]);
        $id = (int) $db->lastInsertId();
        return $db->fetchAssociative('SELECT * FROM event_participants WHERE id = ?', [$id]) ?: [];
    }

    public function findParticipantByToken(int $roomId, string $rawToken): array|false
    {
        if (!preg_match('/^[a-f0-9]{64}$/', $rawToken)) {
            return false;
        }
        return $this->database->connection()->fetchAssociative(
            'SELECT * FROM event_participants WHERE room_id = ? AND token_hash = ?',
            [$roomId, hash('sha256', $rawToken)],
        );
    }

    public function addSong(int $roomId, int $songId, int $userId, string $note = '', string $singerName = ''): int
    {
        $db = $this->database->connection();
        return (int) $db->transactional(function (Connection $db) use ($roomId, $songId, $userId, $note, $singerName): int {
            $nextPos = (int) $db->fetchOne('SELECT COALESCE(MAX(CASE WHEN position > 0 THEN position ELSE id END), 0) + 1 FROM queue_entries WHERE room_id = ?', [$roomId]);
            $db->insert('queue_entries', [
                'room_id' => $roomId,
                'song_id' => $songId,
                'user_id' => $userId,
                'singer_name' => $singerName,
                'position' => $nextPos,
                'note' => $note,
                'created_at' => gmdate('c'),
            ]);
            $entryId = (int) $db->lastInsertId();
            $db->executeStatement('INSERT OR IGNORE INTO room_members (room_id, user_id) VALUES (?, ?)', [$roomId, $userId]);
            return $entryId;
        });
    }

    public function addParticipantSong(int $roomId, int $songId, array $participant, string $note = ''): int
    {
        $db = $this->database->connection();
        return (int) $db->transactional(function (Connection $db) use ($roomId, $songId, $participant, $note): int {
            $nextPos = (int) $db->fetchOne('SELECT COALESCE(MAX(CASE WHEN position > 0 THEN position ELSE id END), 0) + 1 FROM queue_entries WHERE room_id = ?', [$roomId]);
            $db->insert('queue_entries', [
                'room_id' => $roomId,
                'song_id' => $songId,
                'user_id' => isset($participant['user_id']) && $participant['user_id'] !== null ? (int) $participant['user_id'] : null,
                'participant_id' => (int) $participant['id'],
                'singer_name' => (string) $participant['display_name'],
                'position' => $nextPos,
                'note' => $note,
                'created_at' => gmdate('c'),
            ]);
            return (int) $db->lastInsertId();
        });
    }

    public function advanceEntry(int $roomId, array $entry): void
    {
        $this->database->connection()->transactional(function (Connection $db) use ($roomId, $entry): void {
            $db->executeStatement("UPDATE queue_entries SET status = 'done' WHERE room_id = ? AND status = 'playing'", [$roomId]);
            $db->update(
                'queue_entries',
                ['status' => $entry['status'] === 'playing' ? 'done' : 'playing'],
                ['id' => $entry['id'], 'room_id' => $roomId],
            );
        });
    }

    public function moveWaitingEntry(int $roomId, int $entryId, string $direction): void
    {
        $this->database->connection()->transactional(function (Connection $db) use ($roomId, $entryId, $direction): void {
            $waiting = $db->fetchAllAssociative(
                "SELECT id, CASE WHEN position > 0 THEN position ELSE id END AS eff_pos
                 FROM queue_entries
                 WHERE room_id = ? AND status = 'waiting'
                 ORDER BY eff_pos ASC, id ASC",
                [$roomId],
            );
            // Normalize sequential positions first so swaps are always clean.
            foreach ($waiting as $idx => $item) {
                $db->update('queue_entries', ['position' => $idx + 1], ['id' => $item['id'], 'room_id' => $roomId]);
                $waiting[$idx]['pos'] = $idx + 1;
            }
            $currentIndex = null;
            foreach ($waiting as $idx => $item) {
                if ((int) $item['id'] === $entryId) {
                    $currentIndex = $idx;
                    break;
                }
            }
            if ($currentIndex === null) {
                return;
            }
            $swapIndex = $direction === 'up' ? $currentIndex - 1 : $currentIndex + 1;
            if (!isset($waiting[$swapIndex])) {
                return;
            }
            $db->update('queue_entries', ['position' => $waiting[$swapIndex]['pos']], ['id' => $waiting[$currentIndex]['id'], 'room_id' => $roomId]);
            $db->update('queue_entries', ['position' => $waiting[$currentIndex]['pos']], ['id' => $waiting[$swapIndex]['id'], 'room_id' => $roomId]);
        });
    }

    public function stateSignature(array $room, array $entries, int $participantCount = 0): string
    {
        $compact = array_map(
            static fn (array $e): array => [
                $e['id'],
                $e['status'],
                $e['position'] ?? 0,
                $e['note'] ?? '',
                $e['requester_name'] ?? '',
                $e['table_label'] ?? '',
            ],
            $entries,
        );
        $payload = ($room['id'] ?? 0).'|'.($room['registration_open'] ?? 1).'|'.$participantCount.'|'.json_encode($compact, JSON_THROW_ON_ERROR);
        return substr(hash('sha256', $payload), 0, 16);
    }
}
