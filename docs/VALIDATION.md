# Validation de la livraison locale

Vérification effectuée le 5 novembre 2026, heure de Paris.

## Vérifications automatisées

- 49 tests PHPUnit, 366 assertions réussies : 33 cas fonctionnels et 16 cas facturation/droits.
- Authentification et CSRF ; inscription avec validation côté serveur ; aucune élévation de rôle par formulaire.
- Rehash du mot de passe à la connexion, persistance de la session, changement de mot de passe et invalidation de deux sessions existantes.
- Protection des pages privées/admin, médias Premium, expiration et blocage des abonnements.
- Isolement des playlists et des files de soirées, y compris avec un jeton CSRF valide appartenant à un autre utilisateur.
- Refus des changements d’état via GET, requêtes SQL malveillantes, contenu HTML échappé, confinement des chemins et protection des fichiers privés.
- Upload rejeté lorsque le contenu PHP est déguisé en fichier audio.
- Webhooks signés, traitement idempotent, événements désordonnés, échec puis nouvelle tentative, impayés, risques et simulation interdite en production.
- Validation du conteneur Symfony, des 16 templates Twig et des fichiers YAML ; syntaxe JavaScript validée avec Node.
- `composer validate --strict` : succès. `composer audit` : aucun avis de vulnérabilité ni paquet abandonné signalé lors de la livraison.

Les bases de test sont séparées de la base de démonstration. Les comptes temporaires utilisés dans le navigateur ont été supprimés, ainsi que leurs soirées et écoutes par les clés étrangères. Seuls les deux comptes livrés restent dans la base locale.

## Vérifications dans le navigateur

- Affichage du site en 1440 pixels et en format mobile ; grille à quatre colonnes sur bureau, navigation mobile et absence de débordement horizontal global.
- Huit pochettes et illustration chargées depuis les fichiers locaux ; aucun script publicitaire ni CDN.
- Bascule clair/sombre et mémorisation au changement de page.
- Connexion réelle, compte gratuit confronté au verrou Premium, activation de Party en simulation et affichage des droits mis à jour.
- Lecture réelle d’un WAV de 70 secondes : média chargé, temps avancé, paroles correspondant au temps courant, pause fonctionnelle. L’écoute a été comptabilisée après dix secondes de lecture.
- Création d’une soirée, ajout d’une chanson, passage au statut « Au micro » et lien vers son lecteur.
- Déconnexion fonctionnelle. Aucune erreur console sur les parcours finaux contrôlés.

Captures : [bureau sombre](screenshots/karakanou-desktop-dark.jpg), [bureau clair](screenshots/karakanou-desktop-light.jpg), [mobile](screenshots/karakanou-mobile.jpg).

## Lancement et médias

`INSTALLER.ps1` réexécuté sans effacer les données existantes. Démarrage et arrêt vérifiés avec Windows PowerShell 5, y compris sur un autre port. Le serveur répond à `/sante` et écoute uniquement sur la boucle locale.

Huit WAV vérifiés : PCM mono 22 050 Hz / 16 bits, 64 à 78 secondes, aucune saturation ; 25,49 Mo. Les sources de génération et le rapport audio sont livrés.

## Vérifications restant à réaliser avant ouverture publique

- Paiements Stripe de bout en bout avec les identifiants sandbox du propriétaire : les tests actuels de Stripe utilisent des doubles du SDK, sans réseau ni débit.
- Permission micro et niveau matériel sur les appareils réels du propriétaire ; aucun accès au microphone n’a été demandé durant nos tests.
- Mise en production, HTTPS, sauvegardes/restauration, courriels, droits du catalogue et documents commerciaux réels.
- Les événements se rafraîchissent manuellement ; aucun test de diffusion audio entre participants n’est applicable car cette fonction n’est pas incluse.
