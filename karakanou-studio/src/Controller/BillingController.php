<?php

declare(strict_types=1);

namespace App\Controller;

use App\Security\User;
use App\Service\BillingService;
use Stripe\Exception\SignatureVerificationException;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;
use Symfony\Component\Security\Http\Attribute\IsGranted;

final class BillingController extends AbstractController
{
    #[Route('/abonnement/demo', name: 'app_billing_demo', methods: ['POST'])]
    #[IsGranted('ROLE_USER')]
    public function demo(Request $request, BillingService $billing): Response
    {
        $this->requireCsrf($request, 'subscription_demo');
        if (!$billing->isDemoAvailable()) {
            throw $this->createAccessDeniedException('Simulation désactivée dans cet environnement.');
        }
        try {
            $billing->activateDemo($this->billingUser(), $request->request->getString('plan'));
            $this->addFlash('success', 'Formule de démonstration mise à jour. Aucun paiement, aucune carte bancaire.');
        } catch (\DomainException $exception) {
            $this->addFlash('error', $exception->getMessage());
        }
        return $this->redirect('/compte', Response::HTTP_SEE_OTHER);
    }

    #[Route('/abonnement/checkout', name: 'app_billing_checkout', methods: ['POST'])]
    #[IsGranted('ROLE_USER')]
    public function checkout(Request $request, BillingService $billing): Response
    {
        $this->requireCsrf($request, 'checkout');
        try {
            return $this->redirect($billing->createCheckout($this->billingUser(), $request->request->getString('plan')), Response::HTTP_SEE_OTHER);
        } catch (\DomainException $exception) {
            $this->addFlash('error', $exception->getMessage());
        } catch (\Throwable) {
            $this->addFlash('error', 'Le paiement est indisponible. Votre formule n’a pas été modifiée. Réessayez plus tard.');
        }
        return $this->redirect('/abonnements', Response::HTTP_SEE_OTHER);
    }

    #[Route('/abonnement/portail', name: 'app_billing_portal', methods: ['POST'])]
    #[IsGranted('ROLE_USER')]
    public function portal(Request $request, BillingService $billing): Response
    {
        $this->requireCsrf($request, 'billing_portal');
        try {
            return $this->redirect($billing->createPortal($this->billingUser()), Response::HTTP_SEE_OTHER);
        } catch (\DomainException $exception) {
            $this->addFlash('error', $exception->getMessage());
        } catch (\Throwable) {
            $this->addFlash('error', 'Le portail de facturation est momentanément indisponible.');
        }
        return $this->redirect('/compte', Response::HTTP_SEE_OTHER);
    }

    #[Route('/webhooks/stripe', name: 'app_stripe_webhook', methods: ['POST'])]
    public function webhook(Request $request, BillingService $billing): JsonResponse
    {
        // The signature authenticates this server-to-server endpoint; browser CSRF is inapplicable.
        if (strlen($request->getContent()) > 1048576) {
            return new JsonResponse(['error' => 'payload_too_large'], Response::HTTP_REQUEST_ENTITY_TOO_LARGE);
        }
        try {
            $billing->handleWebhook($request->getContent(), $request->headers->get('Stripe-Signature', ''));
        } catch (SignatureVerificationException|\UnexpectedValueException) {
            return new JsonResponse(['error' => 'invalid_signature_or_payload'], Response::HTTP_BAD_REQUEST);
        } catch (\Throwable) {
            // Non-2xx makes Stripe retry; never return SDK errors, keys or payloads.
            return new JsonResponse(['error' => 'temporarily_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        return new JsonResponse(['received' => true]);
    }

    private function requireCsrf(Request $request, string $tokenId): void
    {
        if (!$this->isCsrfTokenValid($tokenId, $request->request->getString('_token'))) {
            throw $this->createAccessDeniedException('Le formulaire a expiré. Rechargez la page.');
        }
    }

    private function billingUser(): User
    {
        $user = $this->getUser();
        if (!$user instanceof User) {
            throw $this->createAccessDeniedException();
        }
        return $user;
    }
}
