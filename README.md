# KarakAnnou — Ta voix. Ta scène.

Un studio de karaoké en français, local-first et prêt à l’emploi : une interface corail et charbon, un thème clair, des morceaux jouables, un lecteur karaoké complet et des soirées locales partageables par QR Code. Tout fonctionne dans ce dossier, sans modifier votre installation Windows.

## Téléchargement rapide Windows (v1.4 — aucun outil à installer)

Pour installer ou mettre à jour KarakAnnou en 1 clic sur Windows (PHP 8.5 portable, dépendances, **Studio Éditeur Karaoké multi-lignes avec aperçu vidéo 1080p natif jusqu’à 500 Mo + IA Google Gemini 3.8 Flash & Vertex AI** et 8 pistes de démonstration inclus ; vos morceaux, identifiants et clé API sont conservés lors d’une mise à jour) :

- **Installeur Windows recommandé (.exe)** : [Installer-KarakAnnou-v1.4.exe](https://github.com/artas971/karakannou-studio/releases/download/v1.4.0/Installer-KarakAnnou-v1.4.exe) — installe ou met à jour KarakAnnou dans votre session utilisateur, ajoute les raccourcis sur le Bureau et ouvre automatiquement le navigateur.
- **Archive portable de secours (.zip)** : [KarakAnnou-v1.4-Portable.zip](https://github.com/artas971/karakannou-studio/releases/download/v1.4.0/KarakAnnou-v1.4-Portable.zip) — à décompresser puis lancer via `DEMARRER.cmd`.
- **Page de la version v1.4.0** : https://github.com/artas971/karakannou-studio/releases/tag/v1.4.0

## Essayer depuis le code source

1. Double-clique sur **DEMARRER.cmd**. Le navigateur s’ouvre sur **http://127.0.0.1:8000**.
2. Ouvre **ACCES-LOCAL.txt** pour les mots de passe générés du compte membre `demo@karakannou.local` et du compte administrateur `admin@karakannou.local`.
3. Lance **Nuit électrique** depuis l’accueil. Le bouton lecture lance le vrai accompagnement et les paroles suivent le temps du morceau.
4. Dans **Abonnements**, change de formule en mode démo : aucun paiement. Avec Party, crée une soirée et ajoute des chansons à la file.
5. Pour fermer le serveur, double-clique sur **ARRETER.cmd**.

Les identifiants sont propres à cette installation et exclus de Git. Un nouveau compte commence en Découverte. Les deux comptes fournis ont Party en démonstration pendant 30 jours ; les formules activées depuis le site durent 7 jours et peuvent être réactivées localement.

## Mode Soirée Karaoké Locale (Wi-Fi & QR Code)

1. Lance le studio sur le réseau local en double-cliquant sur `DEMARRER-SOIREE-LOCALE.cmd` (ou `powershell -ExecutionPolicy Bypass -File scripts/start-local.ps1 -Lan`).
   - Le serveur écoute sur `0.0.0.0:8000` tout en ouvrant `http://127.0.0.1:8000` sur le PC animateur (pour préserver l’accès micro Web Audio).
2. Crée une soirée dans **Mes soirées** (`/soirees`) avec lieu, PIN invité facultatif et plafond de titres actifs par invité, puis ouvre **Écran TV · QR Géant** (`/soirees/{code}/ecran`) en plein écran.
3. Les invités scannent le QR Code avec leur téléphone sur le même Wi-Fi, s’inscrivent sans créer de compte sur `/evenement/{code}` (nom de scène + table/équipe + PIN éventuel), puis recherchent et filtrent la base de titres par **titre, artiste, album, année, genre ou langue** pour envoyer leurs passages en direct.

## Ce qui fonctionne

- Catalogue enrichi avec recherche, filtres avancés (genre, difficulté, accès gratuit/premium, tri, pagination), API JSON rapide (`/api/chansons`) et huit compositions originales de démonstration.
- Super-lecteur karaoké : synchro paroles à 60 fps (`requestAnimationFrame`), barre de progression de ligne, décompte vocal `3 · 2 · 1`, paroles complètes cliquables, vidéo MP4 intégrée sur scène, raccourcis clavier, transposition vocale temps réel (`AudioWorklet` ±6 demi-tons), retour casque réverbéré optionnel et **lecture continue** (playlists et soirées).
- Inscription, connexion, déconnexion, profil, changement de mot de passe, **mot de passe oublié / réinitialisation sécurisée** (aperçu local dans `karakanou-studio/var/mail/latest-reset.txt`), limitation des essais et espace **RGPD** (export JSON et suppression de compte).
- Favoris (bascule AJAX sans couper la musique) et playlists conservés dans une base SQLite privée (migrations incrémentales automatiques).
- Soirées privées en **temps réel** (`/soirees/{code}/etat` avec `ETag`), codes courts de 8 caractères sans ambiguïté, **QR Code SVG** généré côté serveur, notes/dédicaces, réordonnancement de la file par l’hôte, annulation par l’invité et clôture de soirée.
- Découverte / Plus / Party avec contrôles d’accès côté serveur, y compris sur les fichiers médias (`Cache-Control: private`, `ETag`, `Accept-Ranges` et délégation optionnelle `X-Accel-Redirect`).
- Administration complète : statistiques fidèles, recherche et déblocage des membres (`risk_blocked`), extraction automatique de durée (WAV/MP3/MP4), ajout, **modification** (métadonnées, LRC, média) et **suppression** propre des morceaux.
- Interface responsive (navigation mobile complète, modales `<dialog>` accessibles), thèmes clair/sombre sans flash initial (cookie + stockage local), typographie lisible (`>= 11px`) et respect du mouvement réduit.
- Intégration Stripe préparée : Checkout, portail client, bannières de retour et webhooks signés/idempotents. Le mode démo est activé par défaut et interdit tout paiement Stripe.

Les tarifs 9,90 € / 19,90 € sont une proposition de positionnement, à confirmer avant commercialisation. Les pistes et paroles sont des créations de démonstration, pas un catalogue d’artistes sous licence. Le niveau du micro n’est ni enregistré ni transmis. La soirée partage une file de chansons ; elle ne diffuse pas le micro entre appareils.

## Organisation

| Dossier / fichier | Rôle |
| --- | --- |
| `karakanou-studio/` | Nouvelle application Symfony |
| `originals/karakanou-main/` | Copie Git intacte du premier projet |
| `originals/karakanou/` | Copie Git intacte du second projet |
| `tools/php/` | PHP portable, indépendant de WAMP |
| `tools/composer.phar` | Composer portable |
| `scripts/` | Installation, démarrage, arrêt, génération des pistes |
| `docs/` | Audit, sécurité, abonnements et catalogue |

Les originaux contiennent des secrets historiques. Ils sont exclus du nouveau suivi Git et ne sont pas utilisés par le serveur. **Les anciens secrets doivent être révoqués et remplacés chez les services concernés avant toute remise en ligne des anciens projets.** Voir [l’audit](docs/AUDIT-ORIGINAUX.md).

## Stack installée

Symfony **8.1.11**, PHP **8.5.12**, Twig **3.30**, Doctrine DBAL **4.5**, SQLite, Stripe PHP **22.1** et JavaScript/CSS natifs. Le fichier `composer.lock` fixe les versions réellement installées. Aucun serveur Node, aucune compilation frontend, aucune dépendance à un CDN pour utiliser le studio.

La branche stable a été vérifiée sur [Symfony Releases](https://symfony.com/releases) ; les correctifs disponibles ont été résolus par Composer. PHP provient du [site officiel](https://www.php.net/downloads.php?os=windows) et son empreinte a été vérifiée.

## Commandes utiles

Depuis ce dossier, dans PowerShell :

```powershell
# Réinstallation, sans supprimer les comptes ni la base existante
.\INSTALLER.ps1

# Démarrage sans ouverture de navigateur
.\scripts\start-local.ps1 -NoBrowser

# Autre port si 8000 est occupé
.\scripts\start-local.ps1 -Port 8001

# Tests isolés : n’affectent pas les données locales
Set-Location karakanou-studio
..\tools\php\php.exe vendor/bin/phpunit
..\tools\php\php.exe bin/console lint:container
..\tools\php\php.exe bin/console lint:twig templates
..\tools\php\php.exe bin/console lint:yaml config --parse-tags
..\tools\php\php.exe bin/console app:maintenance
```

`VERIFIER.cmd` exécute les tests et les vérifications courantes. Python 3 n’est requis que pour régénérer les pistes déjà livrées ; l’utilisation quotidienne nécessite uniquement le PHP portable fourni. Le premier téléchargement de dépendances nécessite Internet, l’essai local fonctionne ensuite hors ligne.

## Limites avant mise en ligne

Le livrable est prêt pour les essais locaux. Il n’a pas été déployé ni publié sur GitHub. Le serveur est volontairement lié à `127.0.0.1` : les soirées peuvent être testées avec plusieurs comptes/navigateurs sur cet ordinateur ; aucun accès depuis Internet n’est ouvert.

Les paiements Stripe de bout en bout nécessitent tes identifiants sandbox, tes tarifs et un webhook configuré : voir [Abonnements](docs/ABONNEMENTS.md). Aucun débit réel n’a été effectué. L’envoi de courriels, la récupération de mot de passe par e-mail, un catalogue commercial sous licence et la diffusion audio/vidéo entre utilisateurs ne sont pas activés. Les anciennes données clients n’ont pas été importées : aucun export de base fiable n’était fourni et les anciennes méthodes de chiffrement ne doivent pas être reprises.

Avant une ouverture publique, suivre [la préparation à la production](docs/SECURITE.md) : droits des contenus, réglages d’exploitation, sauvegardes, secret de production, facturation sandbox testée et mentions commerciales réelles.
