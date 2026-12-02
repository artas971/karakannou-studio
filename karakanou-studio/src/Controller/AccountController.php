<?php
namespace App\Controller;

use App\Security\User;
use App\Service\Database;
use App\Service\PasswordResetService;
use Doctrine\DBAL\Exception\UniqueConstraintViolationException;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Exception\AccessDeniedHttpException;
use Symfony\Component\HttpKernel\Exception\TooManyRequestsHttpException;
use Symfony\Component\PasswordHasher\Hasher\UserPasswordHasherInterface;
use Symfony\Component\RateLimiter\RateLimiterFactory;
use Symfony\Component\Routing\Attribute\Route;
use Symfony\Component\Security\Core\Authentication\Token\Storage\TokenStorageInterface;
use Symfony\Component\Security\Http\Authentication\AuthenticationUtils;

final class AccountController extends AbstractController
{
    public function __construct(private readonly Database $database) {}

    private static function isValidPasswordLength(string $password): bool
    {
        // Minimum 12 Unicode characters; maximum 72 UTF-8 bytes for bcrypt safety.
        return mb_strlen($password) >= 12 && strlen($password) <= 72;
    }

    #[Route('/connexion', name: 'app_login', methods: ['GET', 'POST'])]
    public function login(AuthenticationUtils $authentication): Response
    {
        if ($this->getUser()) { return $this->redirect('/catalogue'); }
        return $this->render('login.html.twig', [
            'last_username' => $authentication->getLastUsername(),
            'error' => $authentication->getLastAuthenticationError(),
        ]);
    }

    #[Route('/deconnexion', name: 'app_logout', methods: ['POST'])]
    public function logout(): never { throw new \LogicException('Intercepted by firewall.'); }

    #[Route('/inscription', name: 'app_register', methods: ['GET', 'POST'])]
    public function register(
        Request $request,
        UserPasswordHasherInterface $hasher,
        #[Autowire(service: 'limiter.registration')] RateLimiterFactory $limiter,
    ): Response {
        if ($this->getUser()) { return $this->redirect('/compte'); }
        $errors = [];
        $values = ['display_name' => '', 'email' => ''];
        if ($request->isMethod('POST')) {
            if (!$this->isCsrfTokenValid('register', $request->request->getString('_token'))) {
                throw new AccessDeniedHttpException();
            }
            if (!$limiter->create($request->getClientIp() ?? 'unknown')->consume()->isAccepted()) {
                throw new TooManyRequestsHttpException(900);
            }
            $values = [
                'display_name' => trim($request->request->getString('display_name')),
                'email' => mb_strtolower(trim($request->request->getString('email'))),
            ];
            $password = $request->request->getString('password');
            if (mb_strlen($values['display_name']) < 2 || mb_strlen($values['display_name']) > 60) {
                $errors[] = 'Choisis un pseudo de 2 à 60 caractères.';
            }
            if (!filter_var($values['email'], FILTER_VALIDATE_EMAIL) || strlen($values['email']) > 180) {
                $errors[] = 'Saisis une adresse e-mail valide.';
            }
            if (!self::isValidPasswordLength($password)) {
                $errors[] = 'Le mot de passe doit contenir de 12 à 72 caractères.';
            }
            if ($password !== $request->request->getString('password_confirm')) {
                $errors[] = 'Les mots de passe ne correspondent pas.';
            }
            if (!$request->request->getBoolean('terms')) {
                $errors[] = 'Accepte les conditions pour créer ton compte.';
            }
            if (!$errors) {
                $data = [
                    ...$values,
                    'password' => '',
                    'roles' => '["ROLE_USER"]',
                    'plan' => 'free',
                    'subscription_status' => 'inactive',
                    'subscription_until' => null,
                    'created_at' => gmdate('c'),
                ];
                $data['password'] = $hasher->hashPassword(new User(['id' => 0, ...$data]), $password);
                try {
                    $this->database->connection()->insert('users', $data);
                    $this->addFlash('success', 'Ton compte est prêt. Connecte-toi pour entrer en scène !');
                    return $this->redirect('/connexion', 303);
                } catch (UniqueConstraintViolationException) {
                    $errors[] = 'Impossible de créer ce compte avec ces informations. Si tu as déjà un compte, connecte-toi.';
                }
            }
        }
        return $this->render('register.html.twig', ['errors' => $errors, 'values' => $values], new Response(status: $errors ? 422 : 200));
    }

    #[Route('/mot-de-passe-oublie', name: 'app_forgot_password', methods: ['GET', 'POST'])]
    public function forgotPassword(
        Request $request,
        PasswordResetService $resetService,
        #[Autowire(service: 'limiter.sensitive_account')] RateLimiterFactory $limiter,
    ): Response {
        if ($this->getUser()) { return $this->redirect('/compte'); }
        if ($request->isMethod('POST')) {
            if (!$this->isCsrfTokenValid('forgot_password', $request->request->getString('_token'))) {
                throw new AccessDeniedHttpException();
            }
            if (!$limiter->create('forgot-'.($request->getClientIp() ?? 'unknown'))->consume()->isAccepted()) {
                throw new TooManyRequestsHttpException(900);
            }
            $email = $request->request->getString('email');
            $resetService->requestReset($email, $request->getSchemeAndHttpHost());
            $this->addFlash('success', 'Si un compte correspond à cette adresse, un lien de réinitialisation valable 30 minutes vient d’être préparé.');
            return $this->redirect('/connexion', 303);
        }
        return $this->render('forgot_password.html.twig');
    }

    #[Route('/reinitialiser-mot-de-passe/{token}', name: 'app_reset_password', requirements: ['token' => '[a-f0-9]{64}'], methods: ['GET', 'POST'])]
    public function resetPassword(
        string $token,
        Request $request,
        PasswordResetService $resetService,
        UserPasswordHasherInterface $hasher,
    ): Response {
        if ($this->getUser()) { return $this->redirect('/compte'); }
        $targetUser = $resetService->validateToken($token);
        if (!$targetUser) {
            $this->addFlash('error', 'Ce lien de réinitialisation est invalide ou expiré. Demande un nouveau lien.');
            return $this->redirect('/mot-de-passe-oublie', 303);
        }
        $errors = [];
        if ($request->isMethod('POST')) {
            if (!$this->isCsrfTokenValid('reset_password', $request->request->getString('_token'))) {
                throw new AccessDeniedHttpException();
            }
            $password = $request->request->getString('password');
            if (!self::isValidPasswordLength($password)) {
                $errors[] = 'Choisis un mot de passe de 12 à 72 caractères.';
            } elseif ($password !== $request->request->getString('password_confirm')) {
                $errors[] = 'Les mots de passe ne correspondent pas.';
            } elseif ($resetService->consumeAndReset($token, $password, $hasher)) {
                $this->addFlash('success', 'Ton nouveau mot de passe est enregistré. Tu peux maintenant te connecter.');
                return $this->redirect('/connexion', 303);
            } else {
                $this->addFlash('error', 'Ce lien vient d’expirer. Demande un nouveau lien.');
                return $this->redirect('/mot-de-passe-oublie', 303);
            }
        }
        return $this->render('reset_password.html.twig', ['token' => $token, 'errors' => $errors], new Response(status: $errors ? 422 : 200));
    }

    #[Route('/compte', name: 'app_account', methods: ['GET', 'POST'])]
    public function account(Request $request): Response
    {
        /** @var User $user */ $user = $this->getUser();
        if ($request->isMethod('POST')) {
            if (!$this->isCsrfTokenValid('profile', $request->request->getString('_token'))) {
                throw $this->createAccessDeniedException();
            }
            $name = trim($request->request->getString('display_name'));
            if (mb_strlen($name) < 2 || mb_strlen($name) > 60) {
                $this->addFlash('error', 'Le pseudo doit contenir entre 2 et 60 caractères.');
            } else {
                $this->database->connection()->update('users', ['display_name' => $name], ['id' => $user->getId()]);
                $this->addFlash('success', 'Ton profil a été mis à jour.');
            }
            return $this->redirect('/compte', 303);
        }
        $stats = [];
        foreach (['songs' => 'plays', 'favorites' => 'favorites', 'playlists' => 'playlists', 'rooms' => 'rooms'] as $key => $table) {
            $stats[$key] = (int) $this->database->connection()->fetchOne(
                'SELECT COUNT(*) FROM '.$table.' WHERE '.($table === 'rooms' ? 'owner_id' : 'user_id').' = ?',
                [$user->getId()],
            );
        }
        $paymentState = $request->query->getString('paiement');
        return $this->render('account.html.twig', [
            'stats' => $stats,
            'payment_state' => in_array($paymentState, ['en-cours', 'annule'], true) ? $paymentState : '',
        ]);
    }

    #[Route('/compte/mot-de-passe', name: 'app_password', methods: ['POST'])]
    public function password(
        Request $request,
        UserPasswordHasherInterface $hasher,
        #[Autowire(service: 'limiter.sensitive_account')] RateLimiterFactory $limiter,
    ): Response {
        /** @var User $user */ $user = $this->getUser();
        if (!$this->isCsrfTokenValid('password', $request->request->getString('_token'))) {
            throw $this->createAccessDeniedException();
        }
        if (!$limiter->create('pwd-'.$user->getId())->consume()->isAccepted()) {
            throw new TooManyRequestsHttpException(900);
        }
        $password = $request->request->getString('password');
        if (!$hasher->isPasswordValid($user, $request->request->getString('current_password'))) {
            $this->addFlash('error', 'Le mot de passe actuel est incorrect.');
        } elseif (!self::isValidPasswordLength($password) || $password !== $request->request->getString('password_confirm')) {
            $this->addFlash('error', 'Choisis un mot de passe de 12 à 72 caractères et confirme-le.');
        } else {
            $this->database->connection()->update('users', ['password' => $hasher->hashPassword($user, $password)], ['id' => $user->getId()]);
            $request->getSession()->invalidate();
            $this->addFlash('success', 'Mot de passe modifié. Reconnecte-toi avec ton nouveau mot de passe.');
            return $this->redirect('/connexion', 303);
        }
        return $this->redirect('/compte', 303);
    }

    #[Route('/compte/export', name: 'app_account_export', methods: ['POST'])]
    public function exportData(Request $request): JsonResponse
    {
        /** @var User $user */ $user = $this->getUser();
        if (!$this->isCsrfTokenValid('account_export', $request->request->getString('_token'))) {
            throw $this->createAccessDeniedException();
        }
        $db = $this->database->connection();
        $uid = $user->getId();
        $row = $db->fetchAssociative(
            'SELECT id, email, display_name, roles, plan, subscription_status, subscription_until, created_at FROM users WHERE id = ?',
            [$uid],
        ) ?: [];
        if (isset($row['roles'])) {
            $row['roles'] = json_decode((string) $row['roles'], true);
        }
        $payload = [
            'exported_at' => gmdate('c'),
            'account' => $row,
            'favorites' => $db->fetchAllAssociative(
                'SELECT s.slug, s.title, s.artist FROM favorites f JOIN songs s ON s.id = f.song_id WHERE f.user_id = ? ORDER BY s.id',
                [$uid],
            ),
            'playlists' => $db->fetchAllAssociative('SELECT id, name, created_at FROM playlists WHERE user_id = ? ORDER BY id', [$uid]),
            'rooms_owned' => $db->fetchAllAssociative('SELECT code, name, created_at FROM rooms WHERE owner_id = ? ORDER BY id', [$uid]),
            'plays' => $db->fetchAllAssociative(
                'SELECT s.slug, s.title, p.created_at FROM plays p JOIN songs s ON s.id = p.song_id WHERE p.user_id = ? ORDER BY p.id DESC LIMIT 500',
                [$uid],
            ),
        ];
        $response = new JsonResponse($payload);
        $response->setEncodingOptions(JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);
        $response->headers->set('Content-Disposition', sprintf('attachment; filename="karakannou-donnees-%d.json"', $uid));
        return $response;
    }

    #[Route('/compte/supprimer', name: 'app_account_delete', methods: ['POST'])]
    public function deleteAccount(
        Request $request,
        UserPasswordHasherInterface $hasher,
        TokenStorageInterface $tokenStorage,
        #[Autowire(service: 'limiter.sensitive_account')] RateLimiterFactory $limiter,
    ): Response {
        /** @var User $user */ $user = $this->getUser();
        if (!$this->isCsrfTokenValid('account_delete', $request->request->getString('_token'))) {
            throw $this->createAccessDeniedException();
        }
        if (!$limiter->create('del-'.$user->getId())->consume()->isAccepted()) {
            throw new TooManyRequestsHttpException(900);
        }
        if (!$hasher->isPasswordValid($user, $request->request->getString('current_password'))) {
            $this->addFlash('error', 'Mot de passe incorrect : ton compte n’a pas été supprimé.');
            return $this->redirect('/compte', 303);
        }
        $db = $this->database->connection();
        if (in_array('ROLE_ADMIN', $user->getRoles(), true)) {
            $adminCount = (int) $db->fetchOne("SELECT COUNT(*) FROM users WHERE roles LIKE '%ROLE_ADMIN%'");
            if ($adminCount <= 1) {
                $this->addFlash('error', 'Impossible de supprimer le dernier compte administrateur du studio.');
                return $this->redirect('/compte', 303);
            }
        }
        if ($user->hasStripeCustomer() && in_array($user->getSubscriptionStatus(), ['active', 'trialing'], true)) {
            $this->addFlash('error', 'Résilie d’abord ton abonnement actif dans le portail de facturation avant de supprimer ton compte.');
            return $this->redirect('/compte', 303);
        }
        $db->delete('users', ['id' => $user->getId()]);
        $tokenStorage->setToken(null);
        $request->getSession()->invalidate();
        $this->addFlash('info', 'Ton compte et tes données associées ont été supprimés.');
        return $this->redirect('/', 303);
    }

    #[Route('/compte/ecoutes/{id}', name: 'app_track_play', requirements: ['id' => '\d+'], methods: ['POST'])]
    public function trackPlay(Request $request, int $id): Response
    {
        /** @var User $user */ $user = $this->getUser();
        if (!$this->isCsrfTokenValid('play'.$id, $request->request->getString('_token'))) {
            throw $this->createAccessDeniedException();
        }
        $song = $this->database->song($id) ?: throw $this->createNotFoundException();
        if ($song['premium'] && !$user->isPremium()) {
            throw $this->createAccessDeniedException();
        }
        // Count at most one start per song and five minutes, regardless of repeated browser events.
        $db = $this->database->connection();
        if (!$db->fetchOne('SELECT id FROM plays WHERE user_id = ? AND song_id = ? AND created_at > ?', [$user->getId(), $id, gmdate('c', time() - 300)])) {
            $db->insert('plays', ['user_id' => $user->getId(), 'song_id' => $id, 'created_at' => gmdate('c')]);
        }
        return $this->json(['recorded' => true]);
    }
}
