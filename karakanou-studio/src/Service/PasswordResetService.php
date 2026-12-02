<?php

declare(strict_types=1);

namespace App\Service;

use App\Security\User;
use Doctrine\DBAL\Connection;
use Symfony\Component\PasswordHasher\Hasher\UserPasswordHasherInterface;

final class PasswordResetService
{
    public const TTL_SECONDS = 1800; // 30 minutes

    public function __construct(
        private readonly Database $database,
        private readonly string $projectDir,
        private readonly string $environment,
    ) {}

    /**
     * Generates a single-use reset token if the email matches an existing user.
     * Never reveals whether the account exists to callers.
     */
    public function requestReset(string $email, string $appUrl): void
    {
        $normalized = mb_strtolower(trim($email));
        if ($normalized === '' || !filter_var($normalized, FILTER_VALIDATE_EMAIL)) {
            return;
        }
        $db = $this->database->connection();
        $db->executeStatement('DELETE FROM password_resets WHERE expires_at <= ?', [time()]);
        $user = $db->fetchAssociative('SELECT id, email, display_name FROM users WHERE email = ?', [$normalized]);
        if (!$user) {
            return;
        }

        $rawToken = bin2hex(random_bytes(32));
        $tokenHash = hash('sha256', $rawToken);
        $expiresAt = time() + self::TTL_SECONDS;

        $db->transactional(function (Connection $db) use ($user, $tokenHash, $expiresAt): void {
            // Keep only the latest active reset request per user.
            $db->delete('password_resets', ['user_id' => $user['id']]);
            $db->insert('password_resets', [
                'user_id' => $user['id'],
                'token_hash' => $tokenHash,
                'expires_at' => $expiresAt,
                'created_at' => gmdate('c'),
            ]);
        });

        $resetUrl = rtrim($appUrl, '/').'/reinitialiser-mot-de-passe/'.$rawToken;
        $this->deliverResetNotification((string) $user['email'], (string) $user['display_name'], $resetUrl);
    }

    public function validateToken(string $rawToken): ?array
    {
        if (!preg_match('/^[a-f0-9]{64}$/', $rawToken)) {
            return null;
        }
        $hash = hash('sha256', $rawToken);
        $row = $this->database->connection()->fetchAssociative(
            'SELECT u.* FROM password_resets pr
             INNER JOIN users u ON u.id = pr.user_id
             WHERE pr.token_hash = ? AND pr.expires_at > ?',
            [$hash, time()],
        );
        return $row ?: null;
    }

    public function consumeAndReset(string $rawToken, string $newPassword, UserPasswordHasherInterface $hasher): bool
    {
        if (!preg_match('/^[a-f0-9]{64}$/', $rawToken)) {
            return false;
        }
        $hash = hash('sha256', $rawToken);
        $db = $this->database->connection();

        return $db->transactional(function (Connection $db) use ($hash, $newPassword, $hasher): bool {
            $row = $db->fetchAssociative(
                'SELECT pr.id AS reset_id, u.* FROM password_resets pr
                 INNER JOIN users u ON u.id = pr.user_id
                 WHERE pr.token_hash = ? AND pr.expires_at > ?',
                [$hash, time()],
            );
            if (!$row) {
                return false;
            }
            $userData = $row;
            unset($userData['reset_id']);
            $newHash = $hasher->hashPassword(new User($userData), $newPassword);
            $db->update('users', ['password' => $newHash], ['id' => $row['id']]);
            $db->delete('password_resets', ['user_id' => $row['id']]);
            return true;
        });
    }

    private function deliverResetNotification(string $email, string $displayName, string $resetUrl): void
    {
        if (in_array($this->environment, ['dev', 'test'], true)) {
            $mailDir = $this->projectDir.'/var/mail';
            if (!is_dir($mailDir)) {
                mkdir($mailDir, 0775, true);
            }
            $message = sprintf(
                "To: %s <%s>\nSubject: Réinitialisation de ton mot de passe KarakAnnou\nDate: %s\n\nSalut %s,\n\nUtilise ce lien valable 30 minutes pour choisir un nouveau mot de passe :\n%s\n",
                $displayName,
                $email,
                gmdate('r'),
                $displayName,
                $resetUrl,
            );
            file_put_contents($mailDir.'/latest-reset.txt', $message);
        }
    }
}
