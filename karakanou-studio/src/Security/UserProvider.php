<?php
namespace App\Security;

use App\Service\Database;
use Symfony\Component\Security\Core\Exception\UnsupportedUserException;
use Symfony\Component\Security\Core\Exception\UserNotFoundException;
use Symfony\Component\Security\Core\User\PasswordAuthenticatedUserInterface;
use Symfony\Component\Security\Core\User\PasswordUpgraderInterface;
use Symfony\Component\Security\Core\User\UserInterface;
use Symfony\Component\Security\Core\User\UserProviderInterface;

final class UserProvider implements UserProviderInterface, PasswordUpgraderInterface
{
    public function __construct(private readonly Database $database) {}

    public function loadUserByIdentifier(string $identifier): UserInterface
    {
        $data = $this->database->connection()->fetchAssociative('SELECT * FROM users WHERE email = ?', [mb_strtolower(trim($identifier))]);
        if (!$data) {
            $exception = new UserNotFoundException();
            $exception->setUserIdentifier($identifier);
            throw $exception;
        }
        return new User($data);
    }
    public function refreshUser(UserInterface $user): UserInterface
    {
        if (!$user instanceof User) { throw new UnsupportedUserException(); }
        return $this->loadUserByIdentifier($user->getUserIdentifier());
    }
    public function supportsClass(string $class): bool { return $class === User::class; }
    public function upgradePassword(PasswordAuthenticatedUserInterface $user, string $newHashedPassword): void
    {
        if (!$user instanceof User) { throw new UnsupportedUserException(); }
        $this->database->connection()->update('users', ['password' => $newHashedPassword], ['id' => $user->getId()]);
        $user->setPassword($newHashedPassword);
    }
}
