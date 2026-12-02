# Abonnements KarakAnnou Studio

## Tester immédiatement en local

La livraison utilise `APP_DEMO=1`. Depuis la page **Abonnements**, un compte connecté peut essayer **Plus** ou **Party** sans carte bancaire et sans débit. Les droits de démonstration durent sept jours. La formule gratuite reste disponible.

Cette simulation fonctionne uniquement lorsque `APP_ENV` vaut `dev` ou `test`. Elle est refusée en production même si `APP_DEMO` a été laissé à `1`. Un compte déjà lié à Stripe ne peut pas utiliser la simulation pour modifier ses droits. Quand la démonstration est activée, les opérations de paiement Stripe sont désactivées.

## Intégration Stripe préparée

Le code contient Checkout pour un abonnement récurrent, le portail client pour la gestion de facturation et un webhook signé. **Aucun compte Stripe n’a été créé ou modifié, aucun paiement réel n’a été réalisé. Le parcours Stripe complet reste à valider avec les propres identifiants sandbox du propriétaire.**

L’application utilise un `StripeClient`, les Prices configurés côté serveur et la version d’API déclarée par le SDK installé : `2026-10-28.endive` avec Stripe PHP 22.1.0. Les moyens de paiement ne sont pas imposés dans le code ; ils sont choisis par Stripe selon la configuration du compte.

Les données de carte restent dans l’interface hébergée de Stripe. Le serveur local conserve uniquement les identifiants Customer et Subscription, le statut, la formule et la date d’expiration. Les emails de comptes sont gérés par l’application : aucune synchronisation de profil Stripe vers le compte de connexion n’est effectuée.

## Configurer une sandbox

Une sandbox est un environnement Stripe de test, séparé des paiements réels. Utiliser une sandbox dédiée au développement local, puis une autre pour la CI si nécessaire.

1. Dans cette sandbox, créer un Product **KarakAnnou Plus** et un Product **KarakAnnou Party**, chacun avec son Price récurrent. Les montants et la périodicité doivent correspondre aux offres affichées sur le site. Les deux identifiants de Price doivent être distincts.
2. Activer le portail client Stripe et configurer les possibilités d’annulation et de changement de formule entre ces deux produits. La facturation et les éventuels proratas restent régis par cette configuration.
3. Créer une clé API **restreinte** adaptée aux seules opérations nécessaires. Le code utilise Customers en écriture, Checkout Sessions en lecture/écriture, Customer Portal Sessions en écriture, et Subscriptions, Invoices, Invoice Payments et Charges en lecture. Valider les permissions dans les journaux sandbox et ne pas donner un accès global par facilité.
4. Placer la configuration dans `karakanou-studio/.env.local`, exclu du versionnement, ou dans les variables d’environnement. Ne jamais copier les secrets présents dans les projets d’origine.

| Variable | Valeur attendue |
| --- | --- |
| `APP_DEMO` | `0` pour essayer Stripe |
| `APP_URL` | URL fixe de l’application, par exemple `http://127.0.0.1:8000` en local |
| `STRIPE_SECRET_KEY` | Clé restreinte de la sandbox, saisie uniquement localement |
| `STRIPE_WEBHOOK_SECRET` | Secret de signature du point de terminaison ou du transfert local Stripe CLI |
| `STRIPE_PRICE_PLUS` | Identifiant du Price Plus de la même sandbox |
| `STRIPE_PRICE_PARTY` | Identifiant du Price Party de la même sandbox |
| `STRIPE_LIVE_ENABLED` | Garder `0` pendant les tests |

Le serveur construit les URL de retour à partir de `APP_URL`, jamais à partir de l’en-tête HTTP Host. HTTP n’est accepté que pour une adresse de boucle locale en `dev`/`test`. Une clé de production est refusée sans `STRIPE_LIVE_ENABLED=1` et une URL HTTPS. En production, privilégier le coffre à secrets de l’hébergeur.

## Webhook obligatoire

Le point d’entrée est `POST /webhooks/stripe`. Il doit rester public au niveau du firewall pour recevoir les requêtes de Stripe. Il n’utilise pas de jeton CSRF navigateur : il vérifie la signature Stripe sur le corps brut, avec une tolérance de cinq minutes. Les autres opérations de facturation sont protégées par connexion et CSRF.

Configurer le point de terminaison avec la même version d’API que le SDK et sélectionner les événements suivants :

- `checkout.session.completed`, `checkout.session.async_payment_succeeded` ;
- `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `customer.subscription.pending_update_applied`, `customer.subscription.pending_update_expired` ;
- `invoice.paid`, `invoice.payment_failed` ;
- `charge.dispute.created`, `charge.refunded`, `radar.early_fraud_warning.created`.

Pour les tests locaux, le transfert Stripe CLI permet de livrer les événements sandbox à `http://127.0.0.1:8000/webhooks/stripe`. Utiliser le secret affiché par ce transfert pour `STRIPE_WEBHOOK_SECRET`, différent du secret d’un autre endpoint. Ne pas mettre la clé API ou le secret de signature dans une commande copiée dans le dépôt.

## Attribution des droits

Le retour de Checkout vers `/compte?paiement=en-cours` n’active aucun abonnement. La signature valide et la récupération de l’état actuel Stripe sont nécessaires. Un abonnement doit être `active` ou `trialing`, porter exactement un Price connu avec une quantité de un et disposer d’une échéance future. Une collecte suspendue ou une dernière facture en attente empêche l’octroi des droits. Les périodes sont lues sur les éléments d’abonnement, conformément à l’API actuelle.

Les événements sont enregistrés avec un identifiant unique dans `webhook_events`, dans la même transaction que les changements de droits. Un doublon n’a aucun effet. En cas d’échec de récupération Stripe ou d’écriture en base, la transaction est annulée et le serveur répond avec un statut qui déclenche une nouvelle tentative Stripe.

Les événements tardifs ne réappliquent pas aveuglément leur ancien statut : le serveur relit les abonnements actuels du Customer. La relation avec un utilisateur repose sur l’identifiant Customer conservé en base, pas sur un email ou une metadata reçue.

Un abonnement déjà existant empêche d’ouvrir un second achat : les changements passent par le portail client. Une session Checkout ouverte pour la même formule est réutilisée ; les sessions concurrentes d’une autre formule sont expirées. La version SQLite locale sérialise cette opération avec une transaction d’écriture. Une migration vers un autre moteur doit conserver un verrouillage équivalent par client.

## Remboursements, litiges et fraude

Le code suit la relation PaymentIntent → Invoice Payments → Invoice → Subscription → Customer. Il parcourt les Invoice Payments paginés. Les paiements sans abonnement associé ne donnent aucun droit dans l’application.

La règle proposée est conservatrice : un remboursement, même partiel, un litige ou un signal de fraude suspend les droits et place le compte en `review_required`. Un renouvellement ultérieur ne retire pas ce blocage automatiquement. Une revue manuelle de l’opérateur, puis une réconciliation de l’état Stripe, seront nécessaires avant réactivation. Aucun écran de traitement des litiges n’est fourni dans cette version locale.

## Vérifications avant activation commerciale

Les tests automatisés fournis utilisent exclusivement des doubles locaux du client Stripe. Ils couvrent les signatures invalides, les doublons de webhook, les événements désordonnés, le rollback avant nouvelle tentative, les paiements en attente, les prix inconnus, l’expiration, le blocage lié au risque et l’interdiction de la démonstration en production.

Avant des paiements réels, valider dans la sandbox les achats Plus et Party, l’authentification supplémentaire, les moyens de paiement asynchrones, les renouvellements, échecs de paiement, annulations, changements de formule, remboursements et la livraison répétée des webhooks. Vérifier également les factures, les emails de facturation et les montants affichés.

La TVA et les autres taxes doivent être configurées selon l’activité et les pays de vente. `automatic_tax` n’est pas activé dans le code : le propriétaire doit d’abord vérifier les obligations, les inscriptions fiscales et la configuration Stripe Tax. Activer un paramètre sans inscription fiscale correspondante ne suffit pas à collecter une taxe.

Références officielles : [abonnements et webhooks](https://docs.stripe.com/billing/subscriptions/webhooks), [portail client](https://docs.stripe.com/customer-management/integrate-customer-portal), [sandboxes](https://docs.stripe.com/sandboxes), [clés restreintes](https://docs.stripe.com/keys#manage-your-api-keys), [taxes sur les abonnements](https://docs.stripe.com/billing/taxes/collect-taxes).
