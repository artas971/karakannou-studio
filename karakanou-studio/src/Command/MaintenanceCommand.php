<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\Database;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(name: 'app:maintenance', description: 'Nettoie les jetons de réinitialisation expirés et les anciens événements webhook.')]
final class MaintenanceCommand extends Command
{
    public function __construct(private readonly Database $database)
    {
        parent::__construct();
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        $this->database->migrate();
        $result = $this->database->maintenance();
        $io->success(sprintf(
            'Maintenance terminée : %d jeton(s) expiré(s) et %d événement(s) webhook ancien(s) purgés.',
            $result['expired_resets'],
            $result['old_webhooks'],
        ));
        return Command::SUCCESS;
    }
}
