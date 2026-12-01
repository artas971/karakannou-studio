<?php
namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\DriverManager;

final class Database
{
    private const LATEST_VERSION = 3;
    private ?Connection $connection = null;

    public function __construct(private readonly string $projectDir) {}

    public function connection(): Connection
    {
        if ($this->connection === null) {
            $path = $_SERVER['DATABASE_PATH'] ?? 'var/karakanou.sqlite';
            if (!preg_match('~^(?:[A-Za-z]:|/)~', $path)) {
                $path = $this->projectDir.'/'.$path;
            }
            $this->connection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'path' => $path]);
            $this->connection->executeStatement('PRAGMA foreign_keys = ON');
            $this->connection->executeStatement('PRAGMA busy_timeout = 5000');
            $this->connection->executeStatement('PRAGMA journal_mode = WAL');
            // Auto-upgrade existing initialized databases seamlessly on connection.
            if ($this->connection->fetchOne("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_versions'")) {
                $current = (int) $this->connection->fetchOne('SELECT COALESCE(MAX(version), 0) FROM schema_versions');
                if ($current > 0 && $current < self::LATEST_VERSION) {
                    $this->migrate();
                }
            }
        }
        return $this->connection;
    }

    public function migrate(): void
    {
        $db = $this->connection();
        $db->executeStatement('CREATE TABLE IF NOT EXISTS schema_versions (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
        if (!$db->fetchOne('SELECT version FROM schema_versions WHERE version = 1')) {
            $db->transactional(function (Connection $db): void {
                foreach ([
                    "CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE COLLATE NOCASE, display_name TEXT NOT NULL, password TEXT NOT NULL, roles TEXT NOT NULL DEFAULT '[\"ROLE_USER\"]', plan TEXT NOT NULL DEFAULT 'free', subscription_status TEXT NOT NULL DEFAULT 'inactive', stripe_customer_id TEXT UNIQUE, stripe_subscription_id TEXT, subscription_until INTEGER, risk_blocked INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)",
                    "CREATE TABLE songs (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, artist TEXT NOT NULL, genre TEXT NOT NULL, duration INTEGER NOT NULL DEFAULT 0, bpm INTEGER NOT NULL DEFAULT 100, difficulty TEXT NOT NULL DEFAULT 'Facile', premium INTEGER NOT NULL DEFAULT 0, artwork TEXT NOT NULL, color TEXT NOT NULL, description TEXT NOT NULL, media_file TEXT NOT NULL, media_mime TEXT NOT NULL DEFAULT 'audio/wav', lyrics TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL)",
                    'CREATE TABLE favorites (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE, PRIMARY KEY (user_id, song_id))',
                    'CREATE TABLE playlists (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, created_at TEXT NOT NULL)',
                    'CREATE TABLE playlist_songs (playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE, song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE, added_at TEXT NOT NULL, PRIMARY KEY (playlist_id, song_id))',
                    'CREATE TABLE rooms (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created_at TEXT NOT NULL)',
                    "CREATE TABLE room_members (room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(room_id, user_id))",
                    "CREATE TABLE queue_entries (id INTEGER PRIMARY KEY AUTOINCREMENT, room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, status TEXT NOT NULL DEFAULT 'waiting', created_at TEXT NOT NULL)",
                    'CREATE INDEX queue_room_idx ON queue_entries (room_id, id)',
                    'CREATE TABLE plays (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE, created_at TEXT NOT NULL)',
                    'CREATE TABLE webhook_events (id TEXT PRIMARY KEY, processed_at TEXT NOT NULL)',
                ] as $sql) {
                    $db->executeStatement($sql);
                }
                $db->insert('schema_versions', ['version' => 1, 'applied_at' => gmdate('c')]);
            });
        }
        if (!$db->fetchOne('SELECT version FROM schema_versions WHERE version = 2')) {
            $db->transactional(function (Connection $db): void {
                $columns = array_column($db->fetchAllAssociative('PRAGMA table_info(queue_entries)'), 'name');
                if (!in_array('position', $columns, true)) {
                    $db->executeStatement('ALTER TABLE queue_entries ADD COLUMN position INTEGER NOT NULL DEFAULT 0');
                    $db->executeStatement('UPDATE queue_entries SET position = id WHERE position = 0');
                }
                if (!in_array('note', $columns, true)) {
                    $db->executeStatement("ALTER TABLE queue_entries ADD COLUMN note TEXT NOT NULL DEFAULT ''");
                }
                foreach ([
                    'CREATE INDEX IF NOT EXISTS queue_room_order_idx ON queue_entries (room_id, status, position, id)',
                    'CREATE INDEX IF NOT EXISTS plays_song_idx ON plays (song_id)',
                    'CREATE INDEX IF NOT EXISTS plays_user_song_time_idx ON plays (user_id, song_id, created_at)',
                    'CREATE INDEX IF NOT EXISTS songs_genre_idx ON songs (genre)',
                    'CREATE TABLE IF NOT EXISTS password_resets (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL)',
                    'CREATE INDEX IF NOT EXISTS password_resets_user_idx ON password_resets (user_id, expires_at)',
                ] as $sql) {
                    $db->executeStatement($sql);
                }
                $db->insert('schema_versions', ['version' => 2, 'applied_at' => gmdate('c')]);
            });
        }
        if (!$db->fetchOne('SELECT version FROM schema_versions WHERE version = 3')) {
            $db->transactional(function (Connection $db): void {
                $songCols = array_column($db->fetchAllAssociative('PRAGMA table_info(songs)'), 'name');
                if (!in_array('album', $songCols, true)) {
                    $db->executeStatement("ALTER TABLE songs ADD COLUMN album TEXT NOT NULL DEFAULT ''");
                }
                if (!in_array('release_year', $songCols, true)) {
                    $db->executeStatement('ALTER TABLE songs ADD COLUMN release_year INTEGER');
                }
                if (!in_array('language', $songCols, true)) {
                    $db->executeStatement("ALTER TABLE songs ADD COLUMN language TEXT NOT NULL DEFAULT 'Français'");
                }
                $db->executeStatement('CREATE INDEX IF NOT EXISTS songs_album_idx ON songs (album)');

                foreach ([
                    'nuit-electrique' => ['Néon & Minuit', 2025, 'Français'],
                    'sous-les-etoiles' => ['Archipel Corail', 2024, 'Français'],
                    'les-jours-dores' => ['Plein Soleil', 2025, 'Français'],
                    'a-contretemps' => ['Velours d’Hiver', 2023, 'Français'],
                    'bleu-lagon' => ['Archipel Corail', 2024, 'Créole & Français'],
                    'on-danse-encore' => ['Plein Soleil', 2026, 'Français'],
                    'minuit-solaire' => ['Néon & Minuit', 2026, 'Français'],
                    'echo-de-nos-voix' => ['Velours d’Hiver', 2023, 'Français'],
                ] as $slug => [$album, $year, $language]) {
                    $db->executeStatement(
                        "UPDATE songs SET album = ?, release_year = COALESCE(release_year, ?), language = ? WHERE slug = ? AND album = ''",
                        [$album, $year, $language, $slug],
                    );
                }

                $roomCols = array_column($db->fetchAllAssociative('PRAGMA table_info(rooms)'), 'name');
                if (!in_array('is_local_event', $roomCols, true)) {
                    $db->executeStatement('ALTER TABLE rooms ADD COLUMN is_local_event INTEGER NOT NULL DEFAULT 1');
                }
                if (!in_array('event_location', $roomCols, true)) {
                    $db->executeStatement("ALTER TABLE rooms ADD COLUMN event_location TEXT NOT NULL DEFAULT ''");
                }
                if (!in_array('event_pin', $roomCols, true)) {
                    $db->executeStatement("ALTER TABLE rooms ADD COLUMN event_pin TEXT NOT NULL DEFAULT ''");
                }
                if (!in_array('max_active_per_guest', $roomCols, true)) {
                    $db->executeStatement('ALTER TABLE rooms ADD COLUMN max_active_per_guest INTEGER NOT NULL DEFAULT 3');
                }
                if (!in_array('registration_open', $roomCols, true)) {
                    $db->executeStatement('ALTER TABLE rooms ADD COLUMN registration_open INTEGER NOT NULL DEFAULT 1');
                }

                $db->executeStatement(
                    "CREATE TABLE IF NOT EXISTS event_participants (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
                        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                        display_name TEXT NOT NULL,
                        table_label TEXT NOT NULL DEFAULT '',
                        token_hash TEXT NOT NULL UNIQUE,
                        created_at TEXT NOT NULL
                    )"
                );
                $db->executeStatement('CREATE INDEX IF NOT EXISTS event_participants_room_idx ON event_participants (room_id, id)');

                $queueCols = array_column($db->fetchAllAssociative('PRAGMA table_info(queue_entries)'), 'name');
                if (!in_array('participant_id', $queueCols, true)) {
                    $db->executeStatement('DROP INDEX IF EXISTS queue_room_idx');
                    $db->executeStatement('DROP INDEX IF EXISTS queue_room_order_idx');
                    $db->executeStatement(
                        "CREATE TABLE queue_entries_v3 (
                            id INTEGER PRIMARY KEY AUTOINCREMENT,
                            room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
                            song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
                            user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                            participant_id INTEGER REFERENCES event_participants(id) ON DELETE CASCADE,
                            singer_name TEXT NOT NULL DEFAULT '',
                            status TEXT NOT NULL DEFAULT 'waiting',
                            position INTEGER NOT NULL DEFAULT 0,
                            note TEXT NOT NULL DEFAULT '',
                            created_at TEXT NOT NULL
                        )"
                    );
                    $db->executeStatement(
                        "INSERT INTO queue_entries_v3 (id, room_id, song_id, user_id, participant_id, singer_name, status, position, note, created_at)
                         SELECT id, room_id, song_id, user_id, NULL, '', status, position, note, created_at FROM queue_entries"
                    );
                    $db->executeStatement('DROP TABLE queue_entries');
                    $db->executeStatement('ALTER TABLE queue_entries_v3 RENAME TO queue_entries');
                    $db->executeStatement('CREATE INDEX IF NOT EXISTS queue_room_idx ON queue_entries (room_id, id)');
                    $db->executeStatement('CREATE INDEX IF NOT EXISTS queue_room_order_idx ON queue_entries (room_id, status, position, id)');
                    $db->executeStatement('CREATE INDEX IF NOT EXISTS queue_participant_idx ON queue_entries (participant_id, status)');
                }

                $db->insert('schema_versions', ['version' => 3, 'applied_at' => gmdate('c')]);
            });
        }
    }

    public function maintenance(int $now = 0): array
    {
        $now = $now ?: time();
        $db = $this->connection();
        $expiredResets = $db->executeStatement('DELETE FROM password_resets WHERE expires_at <= ?', [$now]);
        $oldWebhooks = $db->executeStatement('DELETE FROM webhook_events WHERE processed_at < ?', [gmdate('c', $now - 90 * 86400)]);
        return ['expired_resets' => (int) $expiredResets, 'old_webhooks' => (int) $oldWebhooks];
    }

    public function songs(string $query = '', string $genre = ''): array
    {
        $where = [];
        $params = [];
        if ($query !== '') {
            $where[] = "(title LIKE ? ESCAPE '!' OR artist LIKE ? ESCAPE '!' OR album LIKE ? ESCAPE '!')";
            $term = '%'.str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $query).'%';
            $params = [$term, $term, $term];
        }
        if ($genre !== '') {
            $where[] = 'genre = ?';
            $params[] = $genre;
        }
        return $this->connection()->fetchAllAssociative('SELECT * FROM songs'.($where ? ' WHERE '.implode(' AND ', $where) : '').' ORDER BY id', $params);
    }

    public function song(int|string $id, bool $bySlug = false): array|false
    {
        return $this->connection()->fetchAssociative('SELECT * FROM songs WHERE '.($bySlug ? 'slug' : 'id').' = ?', [$id]);
    }

    public function favoriteIds(int $userId): array
    {
        return array_map('intval', $this->connection()->fetchFirstColumn('SELECT song_id FROM favorites WHERE user_id = ?', [$userId]));
    }
}
