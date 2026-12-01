<?php
namespace App\Controller;

use App\Repository\RoomRepository;
use App\Repository\SongRepository;
use App\Security\User;
use App\Service\Database;
use App\Service\LanNetworkHelper;
use App\Service\QrCodeSvg;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Exception\TooManyRequestsHttpException;
use Symfony\Component\RateLimiter\RateLimiterFactory;
use Symfony\Component\Routing\Attribute\Route;

final class RoomController extends AbstractController
{
    private const CODE_PATTERN = '[A-Z0-9]{6,16}';

    public function __construct(
        private readonly Database $database,
        private readonly RoomRepository $rooms,
        private readonly SongRepository $songs,
        private readonly QrCodeSvg $qrCode,
        private readonly LanNetworkHelper $lanHelper,
        #[Autowire(service: 'limiter.write')] private readonly RateLimiterFactory $limiter,
        #[Autowire(service: 'limiter.room_join')] private readonly RateLimiterFactory $joinLimiter,
    ) {}

    private function user(): User { /** @var User $user */ $user = $this->getUser(); return $user; }

    private function room(string $code): array
    {
        return $this->rooms->findByCode($code) ?: throw $this->createNotFoundException();
    }

    private function userCanHost(User $user): bool
    {
        return $user->getPlan() === 'party' || in_array('ROLE_ADMIN', $user->getRoles(), true);
    }

    private function ownerCanHost(int $ownerId): bool
    {
        $ownerData = $this->database->connection()->fetchAssociative('SELECT * FROM users WHERE id = ?', [$ownerId]);
        return $ownerData ? $this->userCanHost(new User($ownerData)) : false;
    }

    private function csrf(Request $request, string $id): void
    {
        if (!$this->isCsrfTokenValid($id, $request->request->getString('_token'))) {
            throw $this->createAccessDeniedException();
        }
        if (!$this->limiter->create('room-'.$this->user()->getId())->consume()->isAccepted()) {
            throw new TooManyRequestsHttpException(60);
        }
    }

    /**
     * @return array{event_url: string, qr_svg: string, lan_info: array<string, mixed>}
     */
    private function buildQrData(array $room, Request $request): array
    {
        $lan = $this->lanHelper->resolveQrBaseUrl($request, $request->query->getString('base') ?: null);
        $path = (bool) ($room['is_local_event'] ?? 1)
            ? '/evenement/'.$room['code']
            : '/rejoindre?code='.$room['code'];
        $eventUrl = $lan['active_base'].$path;
        $qrSvg = strlen($eventUrl) <= 106 ? $this->qrCode->render($eventUrl) : $this->qrCode->render($room['code']);

        return [
            'event_url' => $eventUrl,
            'qr_svg' => $qrSvg,
            'lan_info' => $lan,
        ];
    }

    #[Route('/soirees', name: 'app_rooms', methods: ['GET', 'POST'])]
    public function rooms(Request $request): Response
    {
        $db = $this->database->connection();
        if ($request->isMethod('POST')) {
            $this->csrf($request, 'room_create');
            $name = trim($request->request->getString('name'));
            if (!$this->userCanHost($this->user())) {
                $this->addFlash('info', 'La formule Party permet d’organiser tes soirées. Tu peux aussi rejoindre une soirée avec son code.');
                return $this->redirect('/abonnements', 303);
            }
            $location = mb_substr(trim($request->request->getString('event_location')), 0, 80);
            $pinRaw = strtoupper(trim($request->request->getString('event_pin')));
            if ($pinRaw !== '' && !preg_match('/^[A-Z0-9]{4,12}$/', $pinRaw)) {
                $this->addFlash('error', 'Le code PIN optionnel doit contenir 4 à 12 lettres ou chiffres.');
                return $this->redirect('/soirees', 303);
            }
            $withOptions = $request->request->getBoolean('_with_event_options');
            $isLocalEvent = $withOptions ? $request->request->getBoolean('is_local_event') : true;
            $maxPerGuest = max(0, min(10, $request->request->has('max_active_per_guest') ? $request->request->getInt('max_active_per_guest', 3) : 3));

            if (mb_strlen($name) < 2 || mb_strlen($name) > 80) {
                $this->addFlash('error', 'Le nom de la soirée doit contenir entre 2 et 80 caractères.');
            } elseif ((int) $db->fetchOne('SELECT COUNT(*) FROM rooms WHERE owner_id = ?', [$this->user()->getId()]) >= 50) {
                $this->addFlash('error', 'La limite est de 50 soirées par compte.');
            } else {
                $code = $this->rooms->generateCode(8);
                $db->insert('rooms', [
                    'owner_id' => $this->user()->getId(),
                    'code' => $code,
                    'name' => $name,
                    'is_local_event' => (int) $isLocalEvent,
                    'event_location' => $location,
                    'event_pin' => $pinRaw,
                    'max_active_per_guest' => $maxPerGuest,
                    'registration_open' => 1,
                    'created_at' => gmdate('c'),
                ]);
                $this->addFlash('success', 'La scène est à vous ! Partage le code ou le QR Code avec tes invités.');
                return $this->redirect('/soirees/'.$code, 303);
            }
            return $this->redirect('/soirees', 303);
        }
        return $this->render('rooms.html.twig', ['rooms' => $this->rooms->forUser($this->user()->getId())]);
    }

    #[Route('/rejoindre', name: 'app_room_join', methods: ['GET'])]
    public function join(Request $request): Response
    {
        $limitKey = 'join-'.$this->user()->getId().'-'.($request->getClientIp() ?? 'local');
        if (!$this->joinLimiter->create($limitKey)->consume()->isAccepted()) {
            throw new TooManyRequestsHttpException(300);
        }
        $code = strtoupper(trim($request->query->getString('code')));
        if (!preg_match('/^'.self::CODE_PATTERN.'$/', $code)) {
            $this->addFlash('error', 'Saisis le code de salle partagé par ton hôte.');
            return $this->redirect('/soirees');
        }
        $room = $this->room($code);
        if ((int) $room['owner_id'] !== $this->user()->getId()) {
            $this->database->connection()->executeStatement(
                'INSERT OR IGNORE INTO room_members (room_id, user_id) VALUES (?, ?)',
                [$room['id'], $this->user()->getId()],
            );
        }
        return $this->redirect('/soirees/'.$code);
    }

    #[Route('/soirees/{code}', name: 'app_room', requirements: ['code' => self::CODE_PATTERN], methods: ['GET'])]
    public function show(string $code, Request $request): Response
    {
        $room = $this->room($code);
        $entries = $this->rooms->queueEntries((int) $room['id']);
        $participants = $this->rooms->participants((int) $room['id']);
        $qrData = $this->buildQrData($room, $request);

        return $this->render('room.html.twig', [
            'room' => $room,
            'entries' => $entries,
            'participants' => $participants,
            'songs' => $this->songs->search(sort: 'titre'),
            'genres' => $this->songs->genres(),
            'languages' => $this->songs->languages(),
            'is_owner' => (int) $room['owner_id'] === $this->user()->getId(),
            'join_url' => $qrData['event_url'],
            'event_url' => $qrData['event_url'],
            'qr_svg' => $qrData['qr_svg'],
            'lan_info' => $qrData['lan_info'],
            'state_signature' => $this->rooms->stateSignature($room, $entries, count($participants)),
        ]);
    }

    #[Route('/soirees/{code}/ecran', name: 'app_room_screen', requirements: ['code' => self::CODE_PATTERN], methods: ['GET'])]
    public function screen(string $code, Request $request): Response
    {
        $room = $this->room($code);
        $entries = $this->rooms->queueEntries((int) $room['id']);
        $participants = $this->rooms->participants((int) $room['id']);
        $qrData = $this->buildQrData($room, $request);

        return $this->render('room_screen.html.twig', [
            'room' => $room,
            'entries' => $entries,
            'participants' => $participants,
            'is_owner' => (int) $room['owner_id'] === $this->user()->getId(),
            'event_url' => $qrData['event_url'],
            'qr_svg' => $qrData['qr_svg'],
            'lan_info' => $qrData['lan_info'],
            'state_signature' => $this->rooms->stateSignature($room, $entries, count($participants)),
        ]);
    }

    #[Route('/soirees/{code}/options', name: 'app_room_options', requirements: ['code' => self::CODE_PATTERN], methods: ['POST'])]
    public function options(Request $request, string $code): Response
    {
        $this->csrf($request, 'room_options'.$code);
        $room = $this->room($code);
        if ((int) $room['owner_id'] !== $this->user()->getId()) {
            throw $this->createAccessDeniedException();
        }
        $location = mb_substr(trim($request->request->getString('event_location')), 0, 80);
        $pinRaw = strtoupper(trim($request->request->getString('event_pin')));
        if ($pinRaw !== '' && !preg_match('/^[A-Z0-9]{4,12}$/', $pinRaw)) {
            $this->addFlash('error', 'Le code PIN doit contenir entre 4 et 12 lettres ou chiffres (ou rester vide).');
            return $this->redirect('/soirees/'.$code, 303);
        }
        $isLocalEvent = $request->request->getBoolean('is_local_event');
        $registrationOpen = $request->request->getBoolean('registration_open');
        $maxPerGuest = max(0, min(10, $request->request->getInt('max_active_per_guest', 3)));

        $this->database->connection()->update('rooms', [
            'is_local_event' => (int) $isLocalEvent,
            'registration_open' => (int) $registrationOpen,
            'event_location' => $location,
            'event_pin' => $pinRaw,
            'max_active_per_guest' => $maxPerGuest,
        ], ['id' => $room['id']]);

        $this->addFlash('success', 'Paramètres de la soirée locale mis à jour.');
        return $this->redirect('/soirees/'.$code, 303);
    }

    #[Route('/soirees/{code}/etat', name: 'app_room_state', requirements: ['code' => self::CODE_PATTERN], methods: ['GET'])]
    public function state(string $code, Request $request): Response
    {
        $room = $this->room($code);
        $entries = $this->rooms->queueEntries((int) $room['id']);
        $participants = $this->rooms->participants((int) $room['id']);
        $signature = $this->rooms->stateSignature($room, $entries, count($participants));
        $etag = '"'.$signature.'"';
        if ($request->headers->get('If-None-Match') === $etag) {
            return new Response('', Response::HTTP_NOT_MODIFIED, ['ETag' => $etag]);
        }
        $isOwner = (int) $room['owner_id'] === $this->user()->getId();
        $currentUserId = $this->user()->getId();
        $activeCount = 0;
        $items = [];
        foreach ($entries as $entry) {
            if ($entry['status'] !== 'done') {
                $activeCount++;
            }
            $entryId = (int) $entry['id'];
            $isMine = (int) ($entry['user_id'] ?? 0) === $currentUserId;
            $canCancel = !$isOwner && $isMine && $entry['status'] === 'waiting';
            $cancelToken = $canCancel ? $this->container->get('security.csrf.token_manager')->getToken('queue_cancel'.$entryId)->getValue() : null;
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
                'owner_token' => $isOwner ? $this->container->get('security.csrf.token_manager')->getToken('queue'.$entryId)->getValue() : null,
                'cancel_token' => $cancelToken,
                'cancel_url' => $canCancel ? '/soirees/'.$room['code'].'/file/'.$entryId.'/annuler' : null,
            ];
        }
        $response = new JsonResponse([
            'signature' => $signature,
            'room_code' => $room['code'],
            'is_owner' => $isOwner,
            'registration_open' => (bool) ($room['registration_open'] ?? 1),
            'active_count' => $activeCount,
            'participant_count' => count($participants),
            'entries' => $items,
        ]);
        $response->headers->set('ETag', $etag);
        return $response;
    }

    #[Route('/soirees/{code}/ajouter', name: 'app_room_add', requirements: ['code' => self::CODE_PATTERN], methods: ['POST'])]
    public function add(Request $request, string $code): Response
    {
        $this->csrf($request, 'room_add'.$code);
        $room = $this->room($code);
        $db = $this->database->connection();
        if (!$this->ownerCanHost((int) $room['owner_id'])) {
            $this->addFlash('error', 'Cette soirée est en pause : l’hôte doit activer sa formule Party.');
            return $this->redirect('/soirees/'.$code, 303);
        }
        $songId = $request->request->getInt('song_id');
        if (!$this->database->song($songId)) {
            throw $this->createNotFoundException();
        }
        $note = mb_substr(trim($request->request->getString('note')), 0, 120);
        $singerName = '';
        if ((int) $room['owner_id'] === $this->user()->getId()) {
            $singerName = mb_substr(trim($request->request->getString('singer_name')), 0, 40);
        }
        if ((int) $db->fetchOne("SELECT COUNT(*) FROM queue_entries WHERE room_id = ? AND status != 'done'", [$room['id']]) >= 100) {
            $this->addFlash('error', 'La file contient déjà 100 titres. L’hôte peut en retirer.');
        } else {
            $this->rooms->addSong((int) $room['id'], $songId, $this->user()->getId(), $note, $singerName);
            $this->addFlash('success', 'Ton titre est dans la file !');
        }
        return $this->redirect('/soirees/'.$code, 303);
    }

    #[Route('/soirees/{code}/file/{id}', name: 'app_room_queue', requirements: ['code' => self::CODE_PATTERN, 'id' => '\d+'], methods: ['POST'])]
    public function queue(Request $request, string $code, int $id): Response
    {
        $this->csrf($request, 'queue'.$id);
        $room = $this->room($code);
        if ((int) $room['owner_id'] !== $this->user()->getId()) {
            throw $this->createAccessDeniedException();
        }
        $db = $this->database->connection();
        $entry = $db->fetchAssociative('SELECT * FROM queue_entries WHERE id = ? AND room_id = ?', [$id, $room['id']]);
        if (!$entry) {
            throw $this->createNotFoundException();
        }
        $action = $request->request->getString('action');
        if ($action === 'remove') {
            $db->delete('queue_entries', ['id' => $id, 'room_id' => $room['id']]);
        } elseif ($action === 'next') {
            $this->rooms->advanceEntry((int) $room['id'], $entry);
        } elseif (in_array($action, ['up', 'down'], true)) {
            $this->rooms->moveWaitingEntry((int) $room['id'], $id, $action);
        } else {
            throw $this->createNotFoundException();
        }
        if ($request->request->getBoolean('_play_redirect') && $action === 'next' && $entry['status'] !== 'playing') {
            $song = $this->database->song((int) $entry['song_id']);
            if ($song) {
                return $this->redirect('/chanter/'.$song['slug'].'?soiree='.$code, 303);
            }
        }
        return $this->redirect('/soirees/'.$code, 303);
    }

    #[Route('/soirees/{code}/file/{id}/annuler', name: 'app_room_queue_cancel', requirements: ['code' => self::CODE_PATTERN, 'id' => '\d+'], methods: ['POST'])]
    public function cancelOwnEntry(Request $request, string $code, int $id): Response
    {
        $this->csrf($request, 'queue_cancel'.$id);
        $room = $this->room($code);
        $db = $this->database->connection();
        $entry = $db->fetchAssociative('SELECT * FROM queue_entries WHERE id = ? AND room_id = ?', [$id, $room['id']]);
        if (!$entry) {
            throw $this->createNotFoundException();
        }
        if ((int) ($entry['user_id'] ?? 0) !== $this->user()->getId() || $entry['status'] !== 'waiting') {
            throw $this->createAccessDeniedException();
        }
        $db->delete('queue_entries', ['id' => $id, 'room_id' => $room['id']]);
        $this->addFlash('info', 'Ta demande a été retirée de la file.');
        return $this->redirect('/soirees/'.$code, 303);
    }

    #[Route('/soirees/{code}/supprimer', name: 'app_room_delete', requirements: ['code' => self::CODE_PATTERN], methods: ['POST'])]
    public function deleteRoom(Request $request, string $code): Response
    {
        $this->csrf($request, 'room_delete'.$code);
        $room = $this->room($code);
        if ((int) $room['owner_id'] !== $this->user()->getId()) {
            throw $this->createAccessDeniedException();
        }
        $this->database->connection()->delete('rooms', ['id' => $room['id'], 'owner_id' => $this->user()->getId()]);
        $this->addFlash('info', 'La soirée « '.$room['name'].' » a été clôturée.');
        return $this->redirect('/soirees', 303);
    }
}
