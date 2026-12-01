# Audit des deux projets d’origine

Analyse statique effectuée le 5 novembre 2026. Les copies dans `originals/` sont conservées comme références ; aucun ancien serveur ni ancienne base de données n’a été utilisé. Aucune valeur secrète n’est reproduite ici.

## Sources examinées

| Dépôt | Commit récupéré | Dernier commit | État déclaré |
| --- | --- | --- | --- |
| `artas971/karakanou` | `d2b5123` | 3 juillet 2024 | Symfony `6.1.*`, PHP ≥ 8.1, Doctrine ORM 2.14 |
| `artas971/karakanou-main` | `0f98532` | 28 juin 2024 | Symfony `^6.4.8`, PHP ≥ 8.1, Doctrine ORM 2.14 |

Les deux dépôts décrivent le même produit. Malgré son commit légèrement plus ancien, `karakanou-main` contient une mise à niveau du framework, des services supplémentaires et davantage de fixtures. Aucun fichier `AGENTS.md` n’a été trouvé dans les sources examinées.

Le fichier `composer.json` de `karakanou` commence par une commande de console avant l’objet JSON : il est invalide tel quel. Dans `karakanou-main`, les scripts d’analyse appellent PHPStan et Psalm alors que ces outils ne figurent pas dans les dépendances de développement déclarées.

## Intention produit retrouvée

- Catalogue de vidéos avec titre, artiste, album et collaboration éventuelle.
- Inscription, connexion, profil, pseudonyme et avatar.
- Formules d’abonnement avec prix et durée ; dates de début et de fin attachées à l’utilisateur.
- Événements publics ou privés, organisateur, date, adresse et ville.
- Participation aux événements et demande de chanson avec message.
- Validation des demandes et ordre de passage gérés par l’organisateur.
- Administration des utilisateurs, villes, événements, abonnements et chansons.

Les objets principaux sont `User`, `Karaoke`, `Evenement`, `Souhait`, `Abonnement`, `Avatar` et `Ville`. `Souhait` relie une personne, une chanson et un événement, avec un statut et une position : c’est le cœur de la file d’attente.

`karakanou-main` ajoute notamment un service d’abonnement, un service de chiffrement, un service JWT, l’envoi d’emails, la vérification d’adresse et une réinitialisation de mot de passe. Les fixtures de chansons associent onze vidéos `clip1.mp4` à `clip11.mp4` à des titres et artistes générés par Faker ; elles ne constituent donc pas un catalogue musical éditorial fiable.

## Identité et médias

La marque est essentiellement textuelle : **Karak’Annou**, avec une interface Bootstrap, un fond crème et des accents bleus. Aucun logo original autonome n’a été identifié. Les images mélangent avatars, couvertures et médias de test ; les droits de redistribution des fichiers ne sont pas établis par le code. Les anciens fichiers restent dans les copies de référence et ne doivent pas être présentés comme un catalogue sous licence.

## Risques vérifiés dans les sources

| Priorité | Constat | Preuve et conséquence |
| --- | --- | --- |
| Critique | Secrets versionnés | Les `.env` des deux projets contiennent un `APP_SECRET` et un DSN SMTP avec identifiants ; celui de `karakanou-main` contient aussi un mot de passe de base. Des secrets JWT et de chiffrement apparaissent dans la configuration. Ils doivent être remplacés avant toute réutilisation de ces services. Supprimer les valeurs d’un nouveau commit ne révoque pas les anciennes. |
| Critique | Autorisations incomplètes pour l’organisateur | `karakanou-main/src/Controller/HostController.php:128` modifie un événement sans vérifier que l’utilisateur en est le propriétaire. `souhaitEdit()` à la ligne 181 modifie une demande sans contrôle de propriétaire ni CSRF. Le préfixe `/organisateur` n’est pas protégé dans `security.yaml`. |
| Élevée | Modification de files appartenant à d’autres événements | `HostController::show()` vérifie l’organisateur de l’événement courant, puis transmet les identifiants reçus à `SouhaitRepository::updateSouhaitsPosition()`, qui recherche uniquement par ID. Les demandes de la charge JSON ne sont pas limitées à l’événement autorisé. |
| Élevée | Souscription activée sans paiement | `ProfilController.php:68` expose une route de souscription qui attribue directement l’abonnement et sa date de fin. Aucun paiement validé ni webhook n’est requis ; une requête GET peut déclencher la mutation. |
| Élevée | Médias directement accessibles | `config/packages/vich_uploader.yaml` place les vidéos sous `public/videos/products`. Connaître l’URL suffit à récupérer le fichier, indépendamment des droits applicatifs ou de l’abonnement. |
| Élevée | Contrôle insuffisant des événements privés | Les actions d’affichage et de sélection de `UtilisateurController` chargent un événement par ID sans imposer l’appartenance à cet événement. La présence d’un écran de mot de passe ne protège donc pas toutes les routes. |
| Élevée | Nonce GCM réutilisé entre champs | `UserPersistEventListener.php:23-34` génère un seul IV puis le réutilise pour plusieurs champs avec la même clé AES-GCM. `EncryptionService` encode aussi l’IV avant usage et les listeners l’encodent encore. Cette construction ne doit pas être reprise ; chaque message chiffré doit disposer de son propre nonce. |
| Élevée | Jetons de récupération sans échéance | `SecurityController::resetPassword()` retrouve le jeton enregistré sans vérifier d’expiration ; le jeton est conservé en clair dans l’entité. La demande de récupération révèle aussi si l’adresse possède un compte. |
| Moyenne | Mutations via GET et CSRF incomplet | L’adhésion à un événement sans mot de passe, la souscription et certaines opérations d’organisateur peuvent modifier la base avec GET. Les formulaires Symfony présents protègent certains parcours, pas tous les points d’entrée. |
| Moyenne | Protection de connexion limitée | Le firewall configure un authenticator et le CSRF de connexion, mais aucun `login_throttling`. La validation de l’email n’est pas exigée dans l’authenticator consulté. |

Les valeurs secrètes ne sont pas testées : leur validité actuelle est inconnue. Leur présence dans les sources suffit à justifier de ne pas les réutiliser. L’analyse ne constitue pas un test d’intrusion des services éventuellement en ligne.

## Principes de reconstruction et migration

1. Repartir sur des composants Symfony stables actuels, en conservant les concepts de catalogue, compte, abonnement et soirée.
2. Générer de nouveaux secrets locaux ; isoler les fichiers de configuration privée, la base et les médias protégés hors du répertoire web.
3. Vérifier l’authentification, l’abonnement et la propriété côté serveur sur chaque opération concernée. Limiter chaque requête portant sur une file à sa soirée.
4. Employer POST et un jeton CSRF pour les mutations issues du navigateur, des paramètres SQL liés, un hachage de mot de passe et une limitation des tentatives.
5. Donner un statut explicite aux abonnements. Le mode local de démonstration doit être visible et séparé de l’activation par un paiement confirmé.
6. Confirmer un paiement à partir d’événements signés et rejouables sans doublon ; une page de succès ne doit pas attribuer de droits.
7. Importer d’abord les médias et métadonnées validés. Ne pas importer automatiquement de comptes, mots de passe, données personnelles ou données chiffrées historiques.
8. Pour une véritable reprise de données, réaliser une sauvegarde, inventorier le schéma réel, établir une correspondance des identifiants et tester un import sur une copie. Les fichiers source seuls ne donnent pas accès à la base historique.

La nouvelle application peut ainsi être testée avec des données de démonstration indépendantes des anciens secrets et services.
