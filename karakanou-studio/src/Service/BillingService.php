<?php

declare(strict_types=1);

namespace App\Service;

use App\Security\User;
use Doctrine\DBAL\Exception\UniqueConstraintViolationException;
use Stripe\StripeClient;
use Stripe\Webhook;

/** Local demo and Stripe are deliberately separate entitlement sources. */
class BillingService
{
    private const EVENTS = [
        'checkout.session.completed', 'checkout.session.async_payment_succeeded',
        'customer.subscription.created', 'customer.subscription.updated',
        'customer.subscription.deleted', 'customer.subscription.paused',
        'customer.subscription.resumed', 'customer.subscription.pending_update_applied',
        'customer.subscription.pending_update_expired', 'invoice.paid', 'invoice.payment_failed',
        'charge.dispute.created', 'charge.refunded', 'radar.early_fraud_warning.created',
    ];

    public function __construct(
        private readonly Database $database,
        private readonly bool $demoMode,
        private readonly string $environment,
    ) {
    }

    public function isDemoAvailable(): bool
    {
        return $this->demoMode && in_array($this->environment, ['dev', 'test'], true);
    }

    public function isConfigured(): bool
    {
        try {
            $this->assertStripeConfiguration();
            return true;
        } catch (\RuntimeException) {
            return false;
        }
    }

    public function activateDemo(User $user, string $plan): void
    {
        if (!$this->isDemoAvailable()) {
            throw new \DomainException('La simulation est disponible uniquement en environnement local.');
        }
        if (!in_array($plan, ['free', 'plus', 'party'], true)) {
            throw new \DomainException('Cette formule n’existe pas.');
        }
        $row = $this->userRow($user);
        if ($row['stripe_customer_id'] || $row['stripe_subscription_id'] || (bool) $row['risk_blocked']) {
            throw new \DomainException('Ce compte est lié à la facturation Stripe. Utilisez le portail de facturation.');
        }
        $this->database->connection()->update('users', [
            'plan' => $plan,
            'subscription_status' => $plan === 'free' ? 'inactive' : 'demo',
            'subscription_until' => $plan === 'free' ? null : time() + 7 * 86400,
        ], ['id' => $user->getId()]);
    }

    public function createCheckout(User $user, string $plan): string
    {
        $this->assertStripeConfiguration();
        if (!in_array($plan, ['plus', 'party'], true)) {
            throw new \DomainException('Cette formule n’existe pas.');
        }
        $db = $this->database->connection();
        // A write lock serializes checkout creation for this SQLite installation.
        // A production database should retain an equivalent per-customer row lock.
        return $db->transactional(function () use ($user, $plan, $db): string {
            $db->executeStatement('UPDATE users SET id = id WHERE id = ?', [$user->getId()]);
            $row = $this->userRow($user);
            if ((bool) $row['risk_blocked']) {
                throw new \DomainException('La facturation de ce compte nécessite une vérification.');
            }
            $stripe = $this->client();
            $customerId = $row['stripe_customer_id'];
            if (!$customerId) {
                $customer = $stripe->customers->create(
                    ['email' => $row['email']],
                    ['idempotency_key' => 'karakanou-customer-'.hash('sha256', $this->appUrl().'|'.$row['id'].'|'.$row['created_at'])],
                );
                $customerId = $customer->id;
                $db->update('users', ['stripe_customer_id' => $customerId], ['id' => $row['id']]);
            }
            foreach ($stripe->subscriptions->all(['customer' => $customerId, 'status' => 'all', 'limit' => 100])->autoPagingIterator() as $subscription) {
                if (!in_array($subscription->status, ['canceled', 'incomplete_expired'], true)) {
                    throw new \DomainException('Un abonnement existe déjà. Gérez-le dans votre portail de facturation.');
                }
            }
            $price = $this->prices()[$plan];
            foreach ($stripe->checkout->sessions->all(['customer' => $customerId, 'status' => 'open', 'limit' => 100])->autoPagingIterator() as $openSession) {
                if ($openSession->mode !== 'subscription') {
                    continue;
                }
                $items = $stripe->checkout->sessions->allLineItems($openSession->id, ['limit' => 2]);
                if (count($items->data) === 1 && !$items->has_more && $items->data[0]->price->id === $price) {
                    return $this->stripeUrl((string) $openSession->url, 'checkout.stripe.com');
                }
                $stripe->checkout->sessions->expire($openSession->id);
            }
            // Stable for retries, different after the previous session's time window.
            $bucket = (int) floor(time() / 1800);
            $recent = $stripe->checkout->sessions->all(['customer' => $customerId, 'limit' => 1]);
            $previousSessionId = $recent->data[0]->id ?? 'first';
            $key = hash('sha256', $customerId.'|'.$plan.'|'.$bucket.'|'.$previousSessionId);
            $suffix = '';
            foreach (str_split(substr($key, 0, 8)) as $letter) {
                $suffix .= chr(97 + hexdec($letter));
            }
            $session = $stripe->checkout->sessions->create([
                'mode' => 'subscription',
                'customer' => $customerId,
                'line_items' => [['price' => $price, 'quantity' => 1]],
                'success_url' => $this->appUrl().'/compte?paiement=en-cours',
                'cancel_url' => $this->appUrl().'/abonnements?paiement=annule',
                'expires_at' => ($bucket + 2) * 1800,
                'locale' => 'fr',
                'integration_identifier' => 'karakanou_'.$suffix,
            ], ['idempotency_key' => 'karakanou-checkout-'.$key]);
            return $this->stripeUrl((string) $session->url, 'checkout.stripe.com');
        });
    }

    public function createPortal(User $user): string
    {
        $this->assertStripeConfiguration();
        $row = $this->userRow($user);
        if (!$row['stripe_customer_id']) {
            throw new \DomainException('Ce compte n’a pas encore d’abonnement Stripe.');
        }
        $session = $this->client()->billingPortal->sessions->create([
            'customer' => $row['stripe_customer_id'],
            'return_url' => $this->appUrl().'/compte',
        ]);
        return $this->stripeUrl((string) $session->url, 'billing.stripe.com');
    }

    /** Signature verification always precedes parsing and all database mutations. */
    public function handleWebhook(string $payload, string $signature): void
    {
        $this->assertStripeConfiguration();
        $event = Webhook::constructEvent($payload, $signature, $this->env('STRIPE_WEBHOOK_SECRET'), 300);
        $expectedLive = str_contains($this->env('STRIPE_SECRET_KEY'), '_live_');
        if ((bool) $event->livemode !== $expectedLive) {
            throw new \UnexpectedValueException('Mode Stripe incompatible.');
        }
        if (!in_array($event->type, self::EVENTS, true)) {
            return;
        }
        $db = $this->database->connection();
        try {
            $db->transactional(function () use ($db, $event): void {
                // Insert and entitlement writes commit together; failures permit Stripe retries.
                $db->insert('webhook_events', ['id' => $event->id, 'processed_at' => gmdate('c')]);
                $object = $event->data->object->toArray();
                if (str_starts_with($event->type, 'checkout.session.')) {
                    $session = $this->client()->checkout->sessions->retrieve($object['id'])->toArray();
                    if (($session['mode'] ?? '') === 'subscription' && in_array($session['payment_status'] ?? '', ['paid', 'no_payment_required'], true)) {
                        $this->reconcileCustomer(self::id($session['customer'] ?? null));
                    }
                } elseif (str_starts_with($event->type, 'customer.subscription.')) {
                    $this->reconcileCustomer(self::id($object['customer'] ?? null));
                } elseif (str_starts_with($event->type, 'invoice.')) {
                    $invoice = $this->client()->invoices->retrieve($object['id'])->toArray();
                    if (($invoice['parent']['type'] ?? '') === 'subscription_details') {
                        $this->reconcileCustomer(self::id($invoice['customer'] ?? null));
                    }
                } else {
                    $this->handleRiskEvent($event->type, $object);
                }
            });
        } catch (UniqueConstraintViolationException $exception) {
            if (!$db->fetchOne('SELECT id FROM webhook_events WHERE id = ?', [$event->id])) {
                throw $exception;
            }
            // An already-committed event is an acknowledged, harmless retry.
        }
    }

    /** Re-read current Stripe state instead of applying stale webhook snapshots. */
    private function reconcileCustomer(?string $customerId): void
    {
        if (!$customerId) {
            return;
        }
        $db = $this->database->connection();
        $row = $db->fetchAssociative('SELECT * FROM users WHERE stripe_customer_id = ?', [$customerId]);
        if (!$row) {
            return;
        }
        if ((bool) $row['risk_blocked']) {
            $db->update('users', ['plan' => 'free', 'subscription_status' => 'review_required', 'subscription_until' => null], ['id' => $row['id']]);
            return;
        }
        $best = ['plan' => 'free', 'subscription_status' => 'inactive', 'subscription_until' => null, 'stripe_subscription_id' => null];
        foreach ($this->client()->subscriptions->all(['customer' => $customerId, 'status' => 'all', 'limit' => 100, 'expand' => ['data.latest_invoice']])->autoPagingIterator() as $subscription) {
            $current = self::entitlement($subscription->toArray(), $this->prices(), time());
            if ($current['plan'] !== 'free' && ($best['plan'] !== 'party' || $current['plan'] === 'party')) {
                $best = $current;
            } elseif ($best['plan'] === 'free' && $subscription->id === $row['stripe_subscription_id']) {
                $best = $current;
            }
        }
        $db->update('users', $best, ['id' => $row['id']]);
    }

    /** Policy separated from I/O so failed payments, unknown prices and expiry can be tested. */
    public static function entitlement(array $subscription, array $prices, int $now): array
    {
        $status = (string) ($subscription['status'] ?? 'inactive');
        $result = ['plan' => 'free', 'subscription_status' => $status, 'subscription_until' => null, 'stripe_subscription_id' => self::id($subscription['id'] ?? null)];
        if (!in_array($status, ['active', 'trialing'], true) || !empty($subscription['pause_collection'])) {
            return $result;
        }
        if ($status === 'active' && isset($subscription['latest_invoice']['status']) && !in_array($subscription['latest_invoice']['status'], ['paid', 'void'], true)) {
            $result['subscription_status'] = 'payment_pending';
            return $result;
        }
        $items = $subscription['items']['data'] ?? [];
        // This product sells exactly one fixed-price plan per subscription.
        if (count($items) !== 1 || !empty($subscription['items']['has_more'])) {
            return $result;
        }
        $item = $items[0];
        $priceId = self::id($item['price'] ?? null);
        $plan = $priceId ? array_search($priceId, $prices, true) : false;
        $end = (int) ($item['current_period_end'] ?? 0);
        if ($status === 'trialing') {
            $end = min($end, (int) ($subscription['trial_end'] ?? 0));
        }
        if ($plan === false || !in_array($plan, ['plus', 'party'], true) || $end <= $now || (int) ($item['quantity'] ?? 1) !== 1) {
            return $result;
        }
        $result['plan'] = $plan;
        $result['subscription_until'] = $end;
        return $result;
    }

    private function handleRiskEvent(string $type, array $object): void
    {
        $stripe = $this->client();
        $charge = $type === 'charge.refunded' ? $object : null;
        $paymentIntent = self::id($object['payment_intent'] ?? null);
        if (!$paymentIntent && self::id($object['charge'] ?? null)) {
            $charge = $stripe->charges->retrieve(self::id($object['charge']))->toArray();
            $paymentIntent = self::id($charge['payment_intent'] ?? null);
        }
        if (!$paymentIntent) {
            return; // A non-subscription legacy charge grants no rights here.
        }
        foreach ($stripe->invoicePayments->all([
            'payment' => ['type' => 'payment_intent', 'payment_intent' => $paymentIntent],
            'status' => 'paid', 'limit' => 100,
        ])->autoPagingIterator() as $payment) {
            $invoiceId = self::id($payment->invoice);
            if (!$invoiceId) {
                continue;
            }
            $invoice = $stripe->invoices->retrieve($invoiceId)->toArray();
            if (($invoice['parent']['type'] ?? '') !== 'subscription_details') {
                continue;
            }
            $subscriptionId = self::id($invoice['parent']['subscription_details']['subscription'] ?? null);
            if (!$subscriptionId) {
                continue;
            }
            $subscription = $stripe->subscriptions->retrieve($subscriptionId)->toArray();
            $customerId = self::id($subscription['customer'] ?? null);
            if ($customerId) {
                // Conservative policy: any refund, dispute or fraud signal requires review.
                // A later lifecycle webhook cannot silently clear this flag.
                $this->database->connection()->update('users', [
                    'risk_blocked' => 1, 'plan' => 'free',
                    'subscription_status' => 'review_required', 'subscription_until' => null,
                ], ['stripe_customer_id' => $customerId]);
            }
        }
    }

    protected function client(): StripeClient
    {
        return new StripeClient(['api_key' => $this->env('STRIPE_SECRET_KEY'), 'stripe_version' => \Stripe\Util\ApiVersion::CURRENT, 'max_network_retries' => 2]);
    }

    private function userRow(User $user): array
    {
        $row = $this->database->connection()->fetchAssociative('SELECT * FROM users WHERE id = ?', [$user->getId()]);
        if (!$row) {
            throw new \DomainException('Ce compte n’est plus disponible.');
        }
        return $row;
    }

    private function assertStripeConfiguration(): void
    {
        if ($this->demoMode) {
            throw new \RuntimeException('Les paiements Stripe sont désactivés pendant la démonstration.');
        }
        $key = $this->env('STRIPE_SECRET_KEY');
        if (!preg_match('/^(rk|sk)_(test|live)_[A-Za-z0-9]+$/', $key) || !str_starts_with($this->env('STRIPE_WEBHOOK_SECRET'), 'whsec_')) {
            throw new \RuntimeException('La facturation Stripe n’est pas encore configurée.');
        }
        $prices = $this->prices();
        if (count(array_unique($prices)) !== 2) {
            throw new \RuntimeException('Deux tarifs Stripe distincts sont nécessaires.');
        }
        foreach ($prices as $price) {
            if (!preg_match('/^price_[A-Za-z0-9]+$/', $price)) {
                throw new \RuntimeException('Les tarifs Stripe ne sont pas encore configurés.');
            }
        }
        $url = $this->appUrl();
        if (str_contains($key, '_live_') && ($this->env('STRIPE_LIVE_ENABLED') !== '1' || !str_starts_with($url, 'https://'))) {
            throw new \RuntimeException('Les paiements réels sont désactivés.');
        }
    }

    private function appUrl(): string
    {
        $url = rtrim($this->env('APP_URL'), '/');
        $parts = parse_url($url);
        if (!is_array($parts) || empty($parts['host']) || isset($parts['user']) || isset($parts['pass']) || isset($parts['query']) || isset($parts['fragment']) || !empty($parts['path'])) {
            throw new \RuntimeException('L’URL publique de l’application est invalide.');
        }
        $localHttp = ($parts['scheme'] ?? '') === 'http' && in_array($parts['host'], ['localhost', '127.0.0.1', '[::1]'], true) && in_array($this->environment, ['dev', 'test'], true);
        if (($parts['scheme'] ?? '') !== 'https' && !$localHttp) {
            throw new \RuntimeException('La facturation nécessite une URL HTTPS.');
        }
        return $url;
    }

    private function prices(): array
    {
        return ['plus' => $this->env('STRIPE_PRICE_PLUS'), 'party' => $this->env('STRIPE_PRICE_PARTY')];
    }

    private function env(string $name): string
    {
        return trim((string) ($_SERVER[$name] ?? $_ENV[$name] ?? getenv($name) ?: ''));
    }

    private static function id(mixed $value): ?string
    {
        if (is_string($value) && $value !== '') {
            return $value;
        }
        if (is_array($value)) {
            return isset($value['id']) ? (string) $value['id'] : null;
        }
        return is_object($value) && isset($value->id) ? (string) $value->id : null;
    }

    private function stripeUrl(string $url, string $host): string
    {
        if (parse_url($url, PHP_URL_SCHEME) !== 'https' || parse_url($url, PHP_URL_HOST) !== $host) {
            throw new \RuntimeException('Le lien de paiement reçu est invalide.');
        }
        return $url;
    }
}
