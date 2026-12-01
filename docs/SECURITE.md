# Sécurité et préparation à la production

## Mesures implémentées

- Mots de passe hachés par Symfony PasswordHasher ; la session conserve un dérivé de contrôle, pas le hash de mot de passe. Changer un mot de passe invalide les sessions au prochain rafraîchissement.
- Connexion protégée contre CSRF et limitée à cinq tentatives ; inscription limitée par adresse IP. Pas d’élévation de rôle ni de choix de formule venant du formulaire d’inscription.
- Contrôle d’accès global pour les comptes et l’administration ; contrôle du propriétaire pour chaque playlist et action sur une file de soirée.
- Les opérations qui modifient des données utilisent POST avec jeton CSRF ; aucune souscription activée par simple lien GET.
- Accès aux soirées par code aléatoire de 64 bits et connexion. Les informations d’une soirée ne sont pas listées publiquement.
- Requêtes SQL paramétrées via Doctrine DBAL, clés étrangères, transactions pour les opérations liées.
- Base et fichiers audio/vidéo sous `var/`, jamais sous la racine publique. L’endpoint média vérifie le droit Premium à chaque requête, y compris avec un chemin direct.
- Uploads réservés à l’admin : taille limitée, MIME inspecté côté serveur, extension déterminée par le serveur, nom aléatoire. Seuls audio MP3/WAV et MP4 sont acceptés.
- Échappement Twig automatique et insertion JS des textes avec `textContent`. CSP restrictive, protection contre l’encapsulation, MIME sniffing interdit, cookies HttpOnly et SameSite.
- Aucun secret de production repris des dépôts d’origine ; secret local aléatoire hors Git. Aucune connexion à leurs anciennes bases ou SMTP.
- Abonnements démo refusés en production, et droits de type démo ignorés si le mode démo est désactivé. Paiements réels désactivés explicitement par défaut.
- Webhooks Stripe authentifiés, rejouables sans double effet, mise à jour atomique avec l’identifiant de l’événement. Les droits viennent de l’état Stripe récupéré côté serveur, jamais du retour navigateur.

## Points d’exploitation

Le serveur PHP intégré est un outil local. Pour publier, utiliser un hébergement PHP 8.4+ avec HTTPS et la racine web fixée à `karakanou-studio/public`. Ne jamais servir le dossier parent, `var`, `tools` ou `originals`. Définir les hôtes autorisés dans `config/packages/framework.yaml` et configurer les proxies de confiance seulement pour ceux réellement contrôlés.

Créer une base de production distincte, lancer `app:setup` **sans** `--demo`, définir `APP_ENV=prod`, `APP_DEBUG=0`, `APP_DEMO=0`, un nouveau `APP_SECRET` et un `APP_URL` HTTPS. Installer sans dépendances de développement. Provisionner le compte administrateur par un processus d’exploitation contrôlé : ne pas copier les comptes démo.

SQLite simplifie l’essai local. La version livrée utilise des migrations SQLite et des constructions SQLite explicites ; une migration PostgreSQL/MySQL nécessite d’adapter ces migrations et instructions. Prévoir sauvegardes chiffrées, tests de restauration, rotation des journaux, supervision des échecs de paiement et tâches de maintenance avant ouverture commerciale. La clé de cache de limitation de débit doit utiliser un stockage partagé si plusieurs serveurs sont utilisés.

Pour les fichiers uploadés en production, ajouter une analyse antivirus et, selon l’échelle, un stockage objet privé avec URLs temporaires signées. Les médias sont diffusés après autorisation ; ce contrôle ne constitue pas un DRM et n’empêche pas un utilisateur autorisé de capturer l’audio.

Ne pas réactiver les secrets trouvés dans les originaux. Les remplacer auprès des fournisseurs concernés et examiner les usages historiques. Le rapport d’audit ne reproduit pas leurs valeurs.

## Données et droits

Le site local conserve l’e-mail, le pseudo, le hash de mot de passe, les favoris, playlists et soirées dans SQLite. Le mode réel ajoute les identifiants Stripe et l’état d’abonnement, jamais les données de carte. L’envoi de mail et la réinitialisation automatique de mot de passe ne sont pas configurés dans cette version.

Avant ouverture publique : préparer les informations de l’éditeur, les conditions de service et de vente, les modalités d’assistance, suppression/export des données, conservation, et les licences nécessaires pour les œuvres et enregistrements. Les pages locales affichent clairement leur statut de démonstration ; elles ne remplacent pas les documents commerciaux à finaliser.

L’intégration de paiement est documentée séparément dans [ABONNEMENTS.md](ABONNEMENTS.md), notamment le test sandbox, le portail et les paramètres de fiscalité à confirmer avant activation.
