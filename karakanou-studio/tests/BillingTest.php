<?php

declare(strict_types=1);

namespace App\Tests;

use App\Security\User;
use App\Service\BillingService;
use App\Service\Database;
use PHPUnit\Framework\TestCase;
use Stripe\Collection;
use Stripe\Exception\SignatureVerificationException;
use Stripe\StripeClient;
use Stripe\StripeObject;

final class BillingTest extends TestCase
{
    private Database $database;
    private string $databasePath;
    private array $savedEnvironment;
    private FakeBillingStripeClient $stripe;

    protected function setUp(): void
    {
        $this->savedEnvironment = $_SERVER;
        $this->databasePath = sys_get_temp_dir().'/karakanou-billing-'.bin2hex(random_bytes(8)).'.sqlite';
        $_SERVER['DATABASE_PATH'] = $this->databasePath;
        $_SERVER['STRIPE_SECRET_KEY'] = 'rk_'.'test_'.str_repeat('x', 24);
        $_SERVER['STRIPE_WEBHOOK_SECRET'] = 'whsec_'.bin2hex(random_bytes(24));
        $_SERVER['STRIPE_PRICE_PLUS'] = 'price_plus';
        $_SERVER['STRIPE_PRICE_PARTY'] = 'price_party';
        $_SERVER['STRIPE_LIVE_ENABLED'] = '0';
        $_SERVER['APP_URL'] = 'http://127.0.0.1:8000';
        $this->database = new Database(dirname(__DIR__));
        $this->database->migrate();
        $this->database->connection()->insert('users', [
            'email' => 'billing@example.test', 'display_name' => 'Test', 'password' => 'unused',
            'stripe_customer_id' => 'cus_test', 'created_at' => gmdate('c'),
        ]);
        $this->stripe = new FakeBillingStripeClient();
    }

    protected function tearDown(): void
    {
        $this->database->connection()->close();
        foreach ([$this->databasePath, $this->databasePath.'-wal', $this->databasePath.'-shm'] as $path) {
            if (is_file($path)) {
                unlink($path);
            }
        }
        $_SERVER = $this->savedEnvironment;
    }

    public function testDemoIsImpossibleInProduction(): void
    {
        $billing = new BillingService($this->database, true, 'prod');
        self::assertFalse($billing->isDemoAvailable());
        $this->expectException(\DomainException::class);
        $billing->activateDemo($this->user(), 'party');
    }

    public function testDemoHasAnExpiryAndCannotChangeAStripeAccount(): void
    {
        $billing = new BillingService($this->database, true, 'test');
        try {
            $billing->activateDemo($this->user(), 'plus');
            self::fail('Stripe accounts must not enter demo mode.');
        } catch (\DomainException) {
            self::assertSame('free', $this->row()['plan']);
        }
        $this->database->connection()->update('users', ['stripe_customer_id' => null], ['id' => 1]);
        $billing->activateDemo($this->user(), 'party');
        self::assertSame('demo', $this->row()['subscription_status']);
        self::assertSame('party', $this->row()['plan']);
        self::assertEqualsWithDelta(time() + 604800, $this->row()['subscription_until'], 2);
    }

    public function testDemoUserEntitlementRequiresLocalEnvironmentAndDemoFlag(): void
    {
        $data = [...$this->row(), 'plan' => 'party', 'subscription_status' => 'demo', 'subscription_until' => time() + 86400];
        $user = new User($data);
        $_SERVER['APP_ENV'] = 'test';
        $_SERVER['APP_DEMO'] = '1';
        self::assertTrue($user->isPremium());
        $_SERVER['APP_ENV'] = 'prod';
        self::assertFalse($user->isPremium());
        self::assertSame('free', $user->getPlan());
        $_SERVER['APP_ENV'] = 'dev';
        $_SERVER['APP_DEMO'] = '0';
        self::assertFalse($user->isPremium());
        $_SERVER['APP_DEMO'] = '1';
        self::assertTrue($user->isPremium());
    }

    public function testUserEntitlementRejectsExpiredOrRiskBlockedSubscriptions(): void
    {
        $data = [...$this->row(), 'plan' => 'plus', 'subscription_status' => 'active', 'subscription_until' => time() + 86400];
        self::assertTrue((new User($data))->isPremium());
        self::assertFalse((new User([...$data, 'subscription_until' => time() - 1]))->isPremium());
        self::assertFalse((new User([...$data, 'risk_blocked' => 1]))->isPremium());
        self::assertFalse((new User([...$data, 'subscription_status' => 'past_due']))->isPremium());
    }

    public function testOnlyKnownCurrentPaidPlansGrantRights(): void
    {
        $subscription = $this->subscription();
        $prices = ['plus' => 'price_plus', 'party' => 'price_party'];
        self::assertSame('plus', BillingService::entitlement($subscription, $prices, time())['plan']);
        foreach (['past_due', 'unpaid', 'incomplete', 'paused', 'canceled', 'incomplete_expired'] as $status) {
            $bad = $subscription;
            $bad['status'] = $status;
            self::assertSame('free', BillingService::entitlement($bad, $prices, time())['plan'], $status);
        }
        $bad = $subscription;
        $bad['items']['data'][0]['price']['id'] = 'price_unknown';
        self::assertSame('free', BillingService::entitlement($bad, $prices, time())['plan']);
        $bad = $subscription;
        $bad['items']['data'][0]['current_period_end'] = time() - 1;
        self::assertSame('free', BillingService::entitlement($bad, $prices, time())['plan']);
        $bad = $subscription;
        $bad['latest_invoice']['status'] = 'open';
        self::assertSame('free', BillingService::entitlement($bad, $prices, time())['plan']);
        $bad = $subscription;
        $bad['pause_collection'] = ['behavior' => 'void'];
        self::assertSame('free', BillingService::entitlement($bad, $prices, time())['plan']);
    }

    public function testTrialEndsAtTheEarlierDeadline(): void
    {
        $subscription = $this->subscription();
        $subscription['status'] = 'trialing';
        $subscription['trial_end'] = time() + 600;
        $result = BillingService::entitlement($subscription, ['plus' => 'price_plus'], time());
        self::assertSame('plus', $result['plan']);
        self::assertSame($subscription['trial_end'], $result['subscription_until']);
    }

    public function testBadSignatureCannotWriteOrCallStripe(): void
    {
        $payload = $this->event('evt_bad');
        try {
            $this->billing()->handleWebhook($payload, 't='.time().',v1=invalid');
            self::fail('Invalid signature must be rejected.');
        } catch (SignatureVerificationException) {
            self::assertSame(0, (int) $this->database->connection()->fetchOne('SELECT COUNT(*) FROM webhook_events'));
            self::assertSame([], $this->stripe->calls);
        }
    }

    public function testWebhookUsesCurrentStateAndIsIdempotent(): void
    {
        $this->stripe->collections['/v1/subscriptions'] = [$this->subscription()];
        $payload = $this->event('evt_once');
        $this->billing()->handleWebhook($payload, $this->signature($payload));
        self::assertSame('plus', $this->row()['plan']);
        $calls = count($this->stripe->calls);
        $this->billing()->handleWebhook($payload, $this->signature($payload));
        self::assertCount($calls, $this->stripe->calls);
        self::assertSame(1, (int) $this->database->connection()->fetchOne('SELECT COUNT(*) FROM webhook_events'));
        // Event snapshot claims active, but current Stripe subscription is cancelled.
        $cancelled = $this->subscription();
        $cancelled['status'] = 'canceled';
        $this->stripe->collections['/v1/subscriptions'] = [$cancelled];
        $oldPayload = $this->event('evt_delayed_old');
        $this->billing()->handleWebhook($oldPayload, $this->signature($oldPayload));
        self::assertSame('free', $this->row()['plan']);
    }

    public function testFailedSynchronizationRollsBackEventForRetry(): void
    {
        $payload = $this->event('evt_retry');
        try {
            $this->billing()->handleWebhook($payload, $this->signature($payload));
            self::fail('An unconfigured mock endpoint must fail.');
        } catch (\RuntimeException) {
            self::assertSame(0, (int) $this->database->connection()->fetchOne('SELECT COUNT(*) FROM webhook_events'));
            self::assertSame('free', $this->row()['plan']);
        }
    }

    public function testRiskSignalsFollowInvoiceGraphAndStayBlocked(): void
    {
        $this->stripe->collections['/v1/invoice_payments'] = [['id' => 'inpay_test', 'object' => 'invoice_payment', 'invoice' => 'in_test']];
        $this->stripe->objects['/v1/invoices/in_test'] = ['id' => 'in_test', 'parent' => ['type' => 'subscription_details', 'subscription_details' => ['subscription' => 'sub_test']]];
        $this->stripe->objects['/v1/subscriptions/sub_test'] = $this->subscription();
        $payload = $this->event('evt_risk', 'charge.refunded', ['id' => 'ch_test', 'payment_intent' => 'pi_test']);
        $this->billing()->handleWebhook($payload, $this->signature($payload));
        self::assertSame(1, (int) $this->row()['risk_blocked']);
        self::assertSame('review_required', $this->row()['subscription_status']);
        $this->stripe->collections['/v1/subscriptions'] = [$this->subscription()];
        $renewal = $this->event('evt_after_risk');
        $this->billing()->handleWebhook($renewal, $this->signature($renewal));
        self::assertSame('free', $this->row()['plan']);
        self::assertSame(1, (int) $this->row()['risk_blocked']);
    }

    public function testUnpaidCheckoutNeverGrantsRights(): void
    {
        $this->stripe->objects['/v1/checkout/sessions/cs_test'] = ['id' => 'cs_test', 'mode' => 'subscription', 'payment_status' => 'unpaid', 'customer' => 'cus_test'];
        $payload = $this->event('evt_checkout', 'checkout.session.completed', ['id' => 'cs_test']);
        $this->billing()->handleWebhook($payload, $this->signature($payload));
        self::assertSame('free', $this->row()['plan']);
        self::assertCount(1, $this->stripe->calls);
    }

    public function testExistingSubscriptionPreventsAnotherCheckout(): void
    {
        $this->stripe->collections['/v1/subscriptions'] = [$this->subscription()];
        $this->expectException(\DomainException::class);
        $this->billing()->createCheckout($this->user(), 'party');
    }

    public function testCheckoutUsesServerPriceAndTrustedReturnUrlWithoutGrantingRights(): void
    {
        $_SERVER['HTTP_HOST'] = 'attacker.invalid';
        $this->stripe->collections['/v1/subscriptions'] = [];
        $this->stripe->collections['/v1/checkout/sessions'] = [];
        $this->stripe->objects['/v1/checkout/sessions'] = ['id' => 'cs_created', 'url' => 'https://checkout.stripe.com/c/pay/cs_created'];
        self::assertSame('https://checkout.stripe.com/c/pay/cs_created', $this->billing()->createCheckout($this->user(), 'party'));
        $request = $this->stripe->calls[array_key_last($this->stripe->calls)];
        self::assertSame('post', $request['method']);
        self::assertSame('subscription', $request['params']['mode']);
        self::assertSame('price_party', $request['params']['line_items'][0]['price']);
        self::assertSame('cus_test', $request['params']['customer']);
        self::assertSame('http://127.0.0.1:8000/compte?paiement=en-cours', $request['params']['success_url']);
        self::assertArrayNotHasKey('payment_method_types', $request['params']);
        self::assertNotEmpty($request['opts']['idempotency_key']);
        self::assertSame('free', $this->row()['plan']);
    }

    public function testPortalUsesPersistedCustomerAndRejectsForeignRedirect(): void
    {
        $this->stripe->objects['/v1/billing_portal/sessions'] = ['url' => 'https://billing.stripe.com/p/session/test'];
        self::assertSame('https://billing.stripe.com/p/session/test', $this->billing()->createPortal($this->user()));
        self::assertSame('cus_test', $this->stripe->calls[0]['params']['customer']);
        $this->stripe->objects['/v1/billing_portal/sessions'] = ['url' => 'https://attacker.invalid/'];
        $this->expectException(\RuntimeException::class);
        $this->billing()->createPortal($this->user());
    }

    public function testWebhookRejectsDifferentPaymentMode(): void
    {
        $event = json_decode($this->event('evt_wrong_mode'), true, 512, JSON_THROW_ON_ERROR);
        $event['livemode'] = true;
        $payload = json_encode($event, JSON_THROW_ON_ERROR);
        $this->expectException(\UnexpectedValueException::class);
        $this->billing()->handleWebhook($payload, $this->signature($payload));
    }

    public function testConfigurationRejectsLiveWithoutOptInAndNonLocalHttp(): void
    {
        self::assertTrue($this->billing()->isConfigured());
        $_SERVER['APP_URL'] = 'http://example.test';
        self::assertFalse($this->billing()->isConfigured());
        $_SERVER['APP_URL'] = 'https://example.test';
        $_SERVER['STRIPE_SECRET_KEY'] = 'rk_'.'live_'.str_repeat('x', 24);
        self::assertFalse($this->billing()->isConfigured());
        self::assertFalse((new BillingService($this->database, true, 'test'))->isConfigured());
    }

    private function billing(): BillingService
    {
        return new class($this->database, false, 'test', $this->stripe) extends BillingService {
            public function __construct(Database $database, bool $demoMode, string $environment, private readonly StripeClient $fake)
            {
                parent::__construct($database, $demoMode, $environment);
            }
            protected function client(): StripeClient { return $this->fake; }
        };
    }

    private function row(): array
    {
        return $this->database->connection()->fetchAssociative('SELECT * FROM users WHERE id = 1');
    }

    private function user(): User { return new User($this->row()); }

    private function subscription(): array
    {
        return ['id' => 'sub_test', 'object' => 'subscription', 'customer' => 'cus_test', 'status' => 'active', 'latest_invoice' => ['status' => 'paid'], 'items' => ['data' => [['id' => 'si_test', 'price' => ['id' => 'price_plus'], 'quantity' => 1, 'current_period_end' => time() + 86400]], 'has_more' => false]];
    }

    private function event(string $id, string $type = 'customer.subscription.updated', ?array $object = null): string
    {
        return json_encode(['id' => $id, 'object' => 'event', 'type' => $type, 'livemode' => false, 'data' => ['object' => $object ?? $this->subscription()]], JSON_THROW_ON_ERROR);
    }

    private function signature(string $payload): string
    {
        $time = time();
        return 't='.$time.',v1='.hash_hmac('sha256', $time.'.'.$payload, $_SERVER['STRIPE_WEBHOOK_SECRET']);
    }
}

/** No HTTP client or real credentials: every unexpected API operation fails. */
final class FakeBillingStripeClient extends StripeClient
{
    public array $objects = [];
    public array $collections = [];
    public array $calls = [];

    public function __construct() { parent::__construct(['api_key' => 'local-test-double']); }

    public function request($method, $path, $params, $opts)
    {
        $this->calls[] = compact('method', 'path', 'params', 'opts');
        if (!array_key_exists($path, $this->objects)) {
            throw new \RuntimeException('Unexpected Stripe request in isolated test.');
        }
        return StripeObject::constructFrom($this->objects[$path]);
    }

    public function requestCollection($method, $path, $params, $opts)
    {
        $this->calls[] = compact('method', 'path', 'params', 'opts');
        if (!array_key_exists($path, $this->collections)) {
            throw new \RuntimeException('Unexpected Stripe collection in isolated test.');
        }
        return Collection::constructFrom(['object' => 'list', 'data' => $this->collections[$path], 'has_more' => false, 'url' => $path]);
    }
}
