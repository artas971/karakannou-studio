<?php
namespace App\Security;

use Symfony\Component\Security\Core\User\EquatableInterface;
use Symfony\Component\Security\Core\User\UserInterface;
use Symfony\Component\Security\Core\User\PasswordAuthenticatedUserInterface;

final class User implements UserInterface, PasswordAuthenticatedUserInterface, EquatableInterface
{
    public function __construct(private array $data) {}
    public function getId(): int { return (int) $this->data['id']; }
    public function getEmail(): string { return $this->data['email']; }
    public function getUserIdentifier(): string { return $this->getEmail(); }
    public function getDisplayName(): string { return $this->data['display_name']; }
    public function hasStripeCustomer(): bool { return !empty($this->data['stripe_customer_id']); }
    public function getPassword(): string { return $this->data['password']; }
    public function setPassword(string $hash): void { $this->data['password'] = $hash; }
    public function getRoles(): array { return array_unique([...json_decode($this->data['roles'], true, 512, JSON_THROW_ON_ERROR), 'ROLE_USER']); }
    public function eraseCredentials(): void {}
    public function getRawPlan(): string { return (string) ($this->data['plan'] ?? 'free'); }
    public function getSubscriptionStatus(): string { return (string) ($this->data['subscription_status'] ?? 'inactive'); }
    public function getSubscriptionUntil(): ?int { return isset($this->data['subscription_until']) && $this->data['subscription_until'] !== null ? (int) $this->data['subscription_until'] : null; }
    public function isRiskBlocked(): bool { return (bool) ($this->data['risk_blocked'] ?? false); }
    public function getPlan(): string { return $this->isPremium() ? $this->data['plan'] : 'free'; }
    public function isPremium(): bool
    {
        $status = $this->data['subscription_status'];
        if ($status === 'demo' && (!in_array($_SERVER['APP_ENV'] ?? 'prod', ['dev', 'test'], true)
            || !filter_var($_SERVER['APP_DEMO'] ?? false, FILTER_VALIDATE_BOOL))) {
            return false;
        }
        return in_array($this->data['plan'], ['plus', 'party'], true)
            && in_array($status, ['active', 'trialing', 'demo'], true)
            && (int) $this->data['subscription_until'] > time()
            && !(bool) $this->data['risk_blocked'];
    }
    public function isEqualTo(UserInterface $user): bool
    {
        if (!$user instanceof self) {
            return false;
        }
        $stored = $this->data['password'];
        $candidate = (strlen($stored) === 64 && ctype_xdigit($stored))
            ? hash('sha256', $user->getPassword())
            : $user->getPassword();
        $myRoles = $this->getRoles();
        $otherRoles = $user->getRoles();

        return $this->getId() === $user->getId()
            && $this->getUserIdentifier() === $user->getUserIdentifier()
            && hash_equals($stored, $candidate)
            && count($myRoles) === count($otherRoles)
            && count($myRoles) === count(array_intersect($myRoles, $otherRoles));
    }

    public function __serialize(): array
    {
        $data = $this->data;
        // Session must never persist the actual password hash; SHA-256 avoids collision risk.
        if (strlen($data['password']) !== 64 || !ctype_xdigit($data['password'])) {
            $data['password'] = hash('sha256', $data['password']);
        }
        return ['data' => $data];
    }
}
