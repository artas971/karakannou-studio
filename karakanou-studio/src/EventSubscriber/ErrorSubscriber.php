<?php
namespace App\EventSubscriber;

use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\ExceptionEvent;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;
use Symfony\Component\HttpKernel\KernelEvents;
use Symfony\Component\Security\Core\Exception\AccessDeniedException;
use Symfony\Component\Security\Core\Exception\AuthenticationException;
use Twig\Environment;

final class ErrorSubscriber implements EventSubscriberInterface
{
    public function __construct(private readonly Environment $twig) {}
    public static function getSubscribedEvents(): array { return [KernelEvents::EXCEPTION => ['onException', -100]]; }
    public function onException(ExceptionEvent $event): void
    {
        $error = $event->getThrowable();
        if ($error instanceof AccessDeniedException || $error instanceof AuthenticationException) { return; }
        $status = $error instanceof HttpExceptionInterface ? $error->getStatusCode() : 500;
        $message = match ($status) {
            403 => 'Cette action n’est pas autorisée. Recharge la page et réessaie.',
            404 => 'Cette scène n’existe pas, ou elle est privée.',
            405 => 'Cette action nécessite le formulaire prévu sur le site.',
            413 => 'Ce fichier est trop volumineux.',
            429 => 'Un peu de patience : trop de tentatives. Réessaie dans quelques minutes.',
            default => 'Une fausse note technique. Réessaie dans un instant.',
        };
        $request = $event->getRequest();
        $path = $request->getPathInfo();
        $accept = (string) $request->headers->get('Accept', '');
        if (str_starts_with($path, '/webhooks/') || str_starts_with($path, '/api/') || str_ends_with($path, '/etat') || str_contains($accept, 'application/json')) {
            $event->setResponse(new JsonResponse(['error' => $message, 'status' => $status], $status));
            return;
        }
        $event->setResponse(new Response($this->twig->render('error.html.twig', ['status' => $status, 'message' => $message]), $status));
    }
}
