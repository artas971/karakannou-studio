<?php

declare(strict_types=1);

namespace App\Controller;

use App\Repository\RoomRepository;
use App\Repository\SongRepository;
use App\Security\User;
use App\Service\Database;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\HttpFoundation\Cookie;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\RedirectResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Exception\AccessDeniedHttpException;
use Symfony\Component\HttpKernel\Exception\TooManyRequestsHttpException;
use Symfony\Component\RateLimiter\RateLimiterFactory;
use Symfony\Component\Routing\Attribute\Route;

/**
 * Public QR-code onboarding & interactive song request experience for local karaoke events.
 */
final class LocalEventController extends AbstractController
{
    private const CODE_PATTERN = '[A-Za-z0-9]{6,16}';

    public function __construct(
        private readonly Database $database,
        private readonly RoomRepository $rooms,
        private readonly SongRepository $songs,
        #[Autowire(service: 'limiter.room_join')] private readonly RateLimiterFactory $joinLimiter,
        #[Autowire(service: 'limiter.write')] private readonly RateLimiterFactory $writeLimiter,
    ) {}

    private static function cookieName(string $code): string
    {
        return 'karakanou_ev_'.strtoupper($code);
    }

    private function findRoomOrFail(string $code): array
    {
        return $this->rooms->findByCode(strtoupper($code)) ?: throw $this->createNotFoundException();
    }

    private function ownerCanHost(int $ownerId): bool
    {
        $ownerData = $this->database->connection()->fetchAssociative('SELECT * FROM users WHERE id = ?', [$ownerId]);
        if (!$ownerData) {
            return false;
        }
        $owner = new User($ownerData);
        return $owner->getPlan() === 'party' || in_array('ROLE_ADMIN', $owner->getRoles(), true);
    }

    private function resolveParticipant(array $room, Request $request): ?array
    {
        $rawToken = (string) $request->cookies->get(self::cookieName($room['code']), '');
        if ($rawToken === '') {
            return null;
        }
        $participant = $this->rooms->findParticipantByToken((int) $room['id'], $rawToken);
        return $participant ?: null;
    }

    #[Route('/evenement', name: 'app_event_landing', methods: ['GET'])]
    public function landing(Request $request): Response
    {
        $code = strtoupper(trim($request->query->getString('code')));
        if ($code !== '') {
            if (preg_match('/^'.self::CODE_PATTERN.'$/', $code)) {
                $room = $this->rooms->findByCode($code);
                if ($room && (bool) ($room['is_local_event'] ?? 1)) {
                    return $this->redirect('/evenement/'.$room['code']);
                }
            }
            $this->addFlash('error', 'Aucune soirée karaoké locale trouvée pour ce code.');
        }

        return $this->render('event_landing.html.twig', ['prefill_code' => $code]);
    }

    #[Route('/evenement/{code}', name: 'app_event_show', requirements: ['code' => self::CODE_PATTERN], methods: ['GET'])]
    public function show(string $code, Request $request): Response
    {
        $room = $this->findRoomOrFail($code);
        if (!(bool) ($room['is_local_event'] ?? 1)) {
            return $this->render('event_show.html.twig', [
                'room' => $room,
                'local_disabled' => true,
                'participant' => null,
                'entries' => [],
                'participants_count' => 0,
                'my_entries' => [],
                'songs' => [],
                'genres' => [],
                'languages' => [],
                'albums' => [],
                'state_signature' => '',
            ]);
        }

        $participant = $this->resolveParticipant($room, $request);
        $entries = $this->rooms->queueEntries((int) $room['id']);
        $participants = $this->rooms->participants((int) $room['id']);
        $myEntries = [];
        if ($participant) {
            foreach ($entries as $entry) {
                if ((int) ($entry['participant_id'] ?? 0) === (int) $participant['id']) {
                    $myEntries[] = $entry;
                }
            }
        }

        $songs = $participant ? $this->songs->search(sort: 'titre') : [];
        $signature = $this->rooms->stateSignature($room, $entries, count($participants))
            .'-p'.($participant ? (int) $participant['id'] : 0);

        $user = $this->getUser();
        return $this->render('event_show.html.twig', [
            'room' => $room,
            'local_disabled' => false,
            'participant' => $participant,
            'prefill_name' => $user instanceof User ? $user->getDisplayName() : '',
            'entries' => $entries,
            'my_entries' => $myEntries,
            'participants_count' => count($participants),
            'songs' => $songs,
            'genres' => $this->songs->genres(),
            'languages' => $this->songs->languages(),
            'albums' => $this->songs->albums(),
            'state_signature' => $signature,
        ]);
    }

    #[Route('/evenement/{code}/inscription', name: 'app_event_register', requirements: ['code' => self::CODE_PATTERN], methods: ['POST'])]
    public function register(string $code, Request $request): Response
    {
        $room = $this->findRoomOrFail($code);
        $canonicalCode = $room['code'];
        if (!$this->isCsrfTokenValid('event_register'.$canonicalCode, $request->request->getString('_token'))) {
            throw new AccessDeniedHttpException();
        }
        if (!$this->joinLimiter->create('ev-reg-'.($request->getClientIp() ?? 'local'))->consume()->isAccepted()) {
            throw new TooManyRequestsHttpException(300);
        }
        if (!(bool) ($room['is_local_event'] ?? 1) || !(bool) ($room['registration_open'] ?? 1)) {
            $this->addFlash('error', 'Les inscriptions à cet événement sont actuellement fermées.');
            return $this->redirect('/evenement/'.$canonicalCode, 303);
        }

        $expectedPin = trim((string) ($room['event_pin'] ?? ''));
        if ($expectedPin !== '') {
            $submittedPin = strtoupper(trim($request->request->getString('event_pin')));
            if (!hash_equals($expectedPin, $submittedPin)) {
                $this->addFlash('error', 'Le code PIN de la soirée est incorrect.');
                return $this->redirect('/evenement/'.$canonicalCode, 303);
            }
        }

        $displayName = trim($request->request->getString('display_name'));
        $tableLabel = mb_substr(trim($request->request->getString('table_label')), 0, 30);
        if (mb_strlen($displayName) < 2 || mb_strlen($displayName) > 40) {
            $this->addFlash('error', 'Choisis un prénom ou nom de scène entre 2 et 40 caractères.');
            return $this->redirect('/evenement/'.$canonicalCode, 303);
        }

        $participantCount = (int) $this->database->connection()->fetchOne(
            'SELECT COUNT(*) FROM event_participants WHERE room_id = ?',
            [$room['id']],
        );
        if ($participantCount >= 300) {
            $this->addFlash('error', 'Cette soirée a atteint le nombre maximal de participants inscrits.');
            return $this->redirect('/evenement/'.$canonicalCode, 303);
        }

        $user = $this->getUser();
        $userId = $user instanceof User ? $user->getId() : null;
        $rawToken = bin2hex(random_bytes(32));
        $this->rooms->registerParticipant((int) $room['id'], $displayName, $tableLabel, $userId, $rawToken);

        $response = new RedirectResponse('/evenement/'.$canonicalCode, 303);
        $response->headers->setCookie(Cookie::create(
            self::cookieName($canonicalCode),
            $rawToken,
            time() + 172800,
            '/',
            null,
            $request->isSecure(),
            true,
            false,
            Cookie::SAMESITE_LAX,
        ));
        $this->addFlash('success', 'Bienvenue sur scène, '.$displayName.' ! Choisis ton titre dans le catalogue ci-dessous.');
        return $response;
    }

    #[Route('/evenement/{code}/demander', name: 'app_event_request_song', requirements: ['code' => self::CODE_PATTERN], methods: ['POST'])]
    public function requestSong(string $code, Request $request): Response
    {
        $room = $this->findRoomOrFail($code);
        $canonicalCode = $room['code'];
        $wantsJson = str_contains((string) $request->headers->get('Accept', ''), 'application/json');

        if (!$this->isCsrfTokenValid('event_request'.$canonicalCode, $request->request->getString('_token'))) {
            throw new AccessDeniedHttpException();
        }
        if (!$this->writeLimiter->create('ev-req-'.($request->getClientIp() ?? 'local'))->consume()->isAccepted()) {
            throw new TooManyRequestsHttpException(60);
        }

        $participant = $this->resolveParticipant($room, $request);
        if (!$participant) {
            $msg = 'Inscris-toi d’abord à la soirée pour pouvoir demander un titre.';
            if ($wantsJson) {
                return new JsonResponse(['error' => $msg], 403);
            }
            $this->addFlash('error', $msg);
            return $this->redirect('/evenement/'.$canonicalCode, 303);
        }

        if (!(bool) ($room['is_local_event'] ?? 1) || !(bool) ($room['registration_open'] ?? 1)) {
            $msg = 'L’animateur a mis les ajouts de titres en pause.';
            if ($wantsJson) {
                return new JsonResponse(['error' => $msg], 422);
            }
            $this->addFlash('error', $msg);
            return $this->redirect('/evenement/'.$canonicalCode, 303);
        }

        if (!$this->ownerCanHost((int) $room['owner_id'])) {
            $msg = 'Cette soirée est actuellement en pause côté organisateur.';
            if ($wantsJson) {
                return new JsonResponse(['error' => $msg], 422);
            }
            $this->addFlash('error', $msg);
            return $this->redirect('/evenement/'.$canonicalCode, 303);
        }

        $songId = $request->request->getInt('song_id');
        $song = $this->database->song($songId) ?: throw $this->createNotFoundException();
        $note = mb_substr(trim($request->request->getString('note')), 0, 120);

        $db = $this->database->connection();
        if ((int) $db->fetchOne("SELECT COUNT(*) FROM queue_entries WHERE room_id = ? AND status != 'done'", [$room['id']]) >= 100) {
            $msg = 'La file d’attente est complète (100 titres actifs).';
            if ($wantsJson) {
                return new JsonResponse(['error' => $msg], 422);
            }
            $this->addFlash('error', $msg);
            return $this->redirect('/evenement/'.$canonicalCode, 303);
        }

        $maxPerGuest = (int) ($room['max_active_per_guest'] ?? 3);
        if ($maxPerGuest > 0) {
            $myActive = (int) $db->fetchOne(
                "SELECT COUNT(*) FROM queue_entries WHERE room_id = ? AND participant_id = ? AND status != 'done'",
                [$room['id'], $participant['id']],
            );
            if ($myActive >= $maxPerGuest) {
                $msg = 'Tu as déjà '.$maxPerGuest.' titre(s) actif(s) dans la file. Chante-les avant d’en proposer un autre !';
                if ($wantsJson) {
                    return new JsonResponse(['error' => $msg], 422);
                }
                $this->addFlash('error', $msg);
                return $this->redirect('/evenement/'.$canonicalCode, 303);
            }
        }

        $duplicate = $db->fetchOne(
            "SELECT 1 FROM queue_entries WHERE room_id = ? AND participant_id = ? AND song_id = ? AND status = 'waiting'",
            [$room['id'], $participant['id'], $songId],
        );
        if ($duplicate) {
            $msg = 'Tu as déjà « '.$song['title'].' » en attente dans la file.';
            if ($wantsJson) {
                return new JsonResponse(['error' => $msg], 422);
            }
            $this->addFlash('info', $msg);
            return $this->redirect('/evenement/'.$canonicalCode, 303);
        }

        $entryId = $this->rooms->addParticipantSong((int) $room['id'], $songId, $participant, $note);
        $successMessage = '« '.$song['title'].' » est ajouté à la setlist pour '.$participant['display_name'].' !';
        if ($wantsJson) {
            return new JsonResponse([
                'added' => true,
                'entry_id' => $entryId,
                'song_title' => $song['title'],
                'message' => $successMessage,
            ]);
        }

        $this->addFlash('success', $successMessage);
        return $this->redirect('/evenement/'.$canonicalCode.'#file-soiree', 303);
    }

    #[Route('/evenement/{code}/file/{id}/annuler', name: 'app_event_cancel_song', requirements: ['code' => self::CODE_PATTERN, 'id' => '\d+'], methods: ['POST'])]
    public function cancelSong(string $code, int $id, Request $request): Response
    {
        $room = $this->findRoomOrFail($code);
        $canonicalCode = $room['code'];
        if (!$this->isCsrfTokenValid('event_cancel'.$id, $request->request->getString('_token'))) {
            throw new AccessDeniedHttpException();
        }
        $participant = $this->resolveParticipant($room, $request);
        if (!$participant) {
            throw new AccessDeniedHttpException();
        }
        $db = $this->database->connection();
        $entry = $db->fetchAssociative('SELECT * FROM queue_entries WHERE id = ? AND room_id = ?', [$id, $room['id']]);
        if (!$entry) {
            throw $this->createNotFoundException();
        }
        if ((int) ($entry['participant_id'] ?? 0) !== (int) $participant['id'] || $entry['status'] !== 'waiting') {
            throw new AccessDeniedHttpException();
        }
        $db->delete('queue_entries', ['id' => $id, 'room_id' => $room['id']]);

        $msg = 'Ta demande a bien été retirée de la file.';
        if (str_contains((string) $request->headers->get('Accept', ''), 'application/json')) {
            return new JsonResponse(['cancelled' => true, 'entry_id' => $id, 'message' => $msg]);
        }
        $this->addFlash('info', $msg);
        return $this->redirect('/evenement/'.$canonicalCode, 303);
    }

    #[Route('/evenement/{code}/quitter', name: 'app_event_leave', requirements: ['code' => self::CODE_PATTERN], methods: ['POST'])]
    public function leave(string $code, Request $request): Response
    {
        $room = $this->findRoomOrFail($code);
        $canonicalCode = $room['code'];
        if (!$this->isCsrfTokenValid('event_leave'.$canonicalCode, $request->request->getString('_token'))) {
            throw new AccessDeniedHttpException();
        }
        $response = new RedirectResponse('/evenement/'.$canonicalCode, 303);
        $response->headers->clearCookie(self::cookieName($canonicalCode), '/', null, $request->isSecure(), true, Cookie::SAMESITE_LAX);
        $this->addFlash('info', 'Tu as changé de profil participant pour cette soirée.');
        return $response;
    }

    #[Route('/evenement/{code}/etat', name: 'app_event_state', requirements: ['code' => self::CODE_PATTERN], methods: ['GET'])]
    public function state(string $code, Request $request): Response
    {
        $room = $this->findRoomOrFail($code);
        $entries = $this->rooms->queueEntries((int) $room['id']);
        $participants = $this->rooms->participants((int) $room['id']);
        $participant = $this->resolveParticipant($room, $request);
        $participantId = $participant ? (int) $participant['id'] : null;

        $signature = $this->rooms->stateSignature($room, $entries, count($participants))
            .'-p'.($participantId ?? 0);
        $etag = '"'.$signature.'"';
        if ($request->headers->get('If-None-Match') === $etag) {
            return new Response('', Response::HTTP_NOT_MODIFIED, ['ETag' => $etag]);
        }

        $activeCount = 0;
        $items = [];
        $csrfManager = $this->container->get('security.csrf.token_manager');
        foreach ($entries as $entry) {
            if ($entry['status'] !== 'done') {
                $activeCount++;
            }
            $entryId = (int) $entry['id'];
            $isMine = $participantId !== null && (int) ($entry['participant_id'] ?? 0) === $participantId;
            $canCancel = $isMine && $entry['status'] === 'waiting';
            $cancelToken = $canCancel ? $csrfManager->getToken('event_cancel'.$entryId)->getValue() : null;
            $items[] = [
                'id' => $entryId,
                'title' => $entry['title'],
                'artist' => $entry['artist'],
                'album' => (string) ($entry['album'] ?? ''),
                'slug' => $entry['slug'],
                'requester_name' => $entry['requester_name'],
                'table_label' => (string) ($entry['table_label'] ?? ''),
                'note' => (string) ($entry['note'] ?? ''),
                'status' => $entry['status'],
                'is_mine' => $isMine,
                'owner_token' => null,
                'cancel_token' => $cancelToken,
                'cancel_url' => $canCancel ? '/evenement/'.$room['code'].'/file/'.$entryId.'/annuler' : null,
            ];
        }

        $response = new JsonResponse([
            'signature' => $signature,
            'room_code' => $room['code'],
            'is_owner' => false,
            'registration_open' => (bool) ($room['registration_open'] ?? 1),
            'active_count' => $activeCount,
            'participant_count' => count($participants),
            'participant_id' => $participantId,
            'entries' => $items,
        ]);
        $response->headers->set('ETag', $etag);
        return $response;
    }
}
