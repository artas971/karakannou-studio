<?php
namespace App\Command;

use App\Security\User;
use App\Service\Database;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;
use Symfony\Component\PasswordHasher\Hasher\UserPasswordHasherInterface;

#[AsCommand(name: 'app:setup', description: 'Crée le schéma et, en mode démo local, les contenus et comptes de test.')]
final class SetupCommand extends Command
{
    public function __construct(private readonly Database $database, private readonly UserPasswordHasherInterface $hasher, private readonly string $projectDir, private readonly bool $demoMode, private readonly string $environment) { parent::__construct(); }
    protected function configure(): void { $this->addOption('demo', null, InputOption::VALUE_NONE, 'Installer aussi les exemples et comptes de test.'); }
    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        $this->database->migrate();
        if (!$input->getOption('demo')) { $io->success('Schéma de données à jour.'); return Command::SUCCESS; }
        if (!$this->demoMode || !in_array($this->environment, ['dev', 'test'], true)) { $io->error('Les données de démonstration sont interdites hors environnement local de démonstration.'); return Command::FAILURE; }
        $db = $this->database->connection();
        $songs = json_decode(file_get_contents($this->projectDir.'/data/demo-songs.json'), true, 512, JSON_THROW_ON_ERROR);
        foreach ($songs as $song) {
            $existingId = $db->fetchOne('SELECT id FROM songs WHERE slug = ?', [$song['slug']]);
            if ($existingId) {
                $db->executeStatement(
                    "UPDATE songs SET album = ?, release_year = COALESCE(release_year, ?), language = ? WHERE id = ? AND album = ''",
                    [(string) ($song['album'] ?? ''), $song['release_year'] ?? null, (string) ($song['language'] ?? 'Français'), $existingId],
                );
                continue;
            }
            unset($song['id']);
            $song['premium'] = (int) $song['premium'];
            $song['lyrics'] = json_encode($song['lyrics'], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE);
            $song['created_at'] = gmdate('c');
            $db->insert('songs', $song);
        }
        $credentials = [];
        foreach ([['demo@karakannou.local', 'Alex', ['ROLE_USER'], 'party'], ['admin@karakannou.local', 'Équipe KarakAnnou', ['ROLE_ADMIN'], 'party']] as [$email, $name, $roles, $plan]) {
            if ($db->fetchOne('SELECT id FROM users WHERE email = ?', [$email])) { continue; }
            $password = 'Kk!'.bin2hex(random_bytes(9));
            $data = ['email' => $email, 'display_name' => $name, 'roles' => json_encode($roles), 'password' => '', 'plan' => $plan, 'subscription_status' => 'demo', 'subscription_until' => time() + 30 * 86400, 'created_at' => gmdate('c')];
            $data['password'] = $this->hasher->hashPassword(new User(['id' => 0, ...$data]), $password);
            $db->insert('users', $data);
            $credentials[] = $email.'  |  '.$password;
        }
        $demoId = (int) $db->fetchOne('SELECT id FROM users WHERE email = ?', ['demo@karakannou.local']);
        if (!$db->fetchOne('SELECT id FROM playlists WHERE user_id = ?', [$demoId])) {
            $db->insert('playlists', ['user_id' => $demoId, 'name' => 'La bande-son de ce soir', 'created_at' => gmdate('c')]);
            $playlistId = $db->lastInsertId();
            foreach (array_slice($db->fetchFirstColumn('SELECT id FROM songs ORDER BY id'), 0, 3) as $songId) {
                $db->insert('playlist_songs', ['playlist_id' => $playlistId, 'song_id' => $songId, 'added_at' => gmdate('c')]);
                $db->executeStatement('INSERT OR IGNORE INTO favorites (user_id, song_id) VALUES (?, ?)', [$demoId, $songId]);
            }
        }
        if ($credentials) {
            $file = dirname($this->projectDir).'/ACCES-LOCAL.txt';
            file_put_contents($file, "KARAKANNOU — Accès de démonstration locaux\nhttp://127.0.0.1:8000\n\n".implode("\n", $credentials)."\n\nMots de passe générés pour cette installation, exclus de Git.\nAucun paiement réel. Ne pas réutiliser ces comptes en production.\n");
            $io->note('Identifiants générés dans ACCES-LOCAL.txt, à la racine du dossier.');
        }
        $io->success('Catalogue démo, comptes et playlist prêts.');
        return Command::SUCCESS;
    }
}
