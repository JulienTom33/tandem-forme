# Base Supabase de Tandem Forme

Projet Supabase utilisé par l'appli : `ktrsvnminsogkbxlxjpb` (eu-central-1, Postgres 17).

Ce dossier est la copie de référence de la base et des fonctions serveur. Il a été exporté
depuis la production le 2026-12-11.

## Migrations (`migrations/`)

Les 10 premières migrations sont celles déjà appliquées en production, copiées telles quelles
depuis `supabase_migrations.schema_migrations` (empreintes MD5 vérifiées identiques).
Le code des fonctions SQL en production est lui aussi identique à ces fichiers.

| Version | Contenu |
|---|---|
| 20261124104621 | Tables de base (tandems, membres, programme, repas, suivi, montres…) |
| 20261124104646 | Schéma `private`, règles RLS, `claim_member`, `transfer_captain` |
| 20261124145349 | Jetons Apple Santé (`create_ingest_token`, `revoke_ingest_token`) |
| 20261124153804 | Retours bêta, détails des recettes |
| 20261124161121 | Disponibilités des membres |
| 20261124165955 | Niveau de forme, ressenti des séances |
| 20261125064537 | Notifications : abonnements push, journal, déclencheur, **tâche planifiée horaire `tandem-push-tick`** (pg_cron + pg_net) |
| 20261125065502 | Import des recettes (lot 3) depuis le dépôt, entrées et desserts |
| 20261126062715 | Point hebdo, demandes de suppression du programme, RPC `plan_*` |
| 20261126200814 | Mode couple ou duo, matériel par membre |
| 20261211143447 | Durcissement des fonctions (appliquée le 2026-12-11 ; mêmes instructions SQL, commentaires plus courts en base) |

Note : la migration 20261125065502 télécharge `data/recettes_lot3.sql` depuis GitHub au moment
de son exécution (extension `http`, retirée ensuite). Pour rejouer la base ailleurs, exécuter
plutôt ce fichier directement.

Le secret `cron` (table `private.app_secrets`) et les clés VAPID sont générés dans la base ;
ils ne sont pas dans le dépôt.

## Fonctions serveur (`functions/`)

| Fonction | Session exigée | Rôle |
|---|---|---|
| register | non | Inscription d'un tandem, envoi des liens de connexion |
| delete-account | oui | Suppression du compte (connexion de moins de 10 min) |
| push | non (secret `x-cron`) | Rappels horaires, alerte au partenaire, test |
| ingest | non (jeton personnel) | Réception Apple Santé |
| garmin | oui | Clé personnelle Garmin (désactivé dans l'appli) |
| polar | non (OAuth) | Connexion Polar (désactivé dans l'appli) |
| admin-invites | oui | Vestige des codes d'invitation, voir plus bas |

`config.toml` reprend ces réglages `verify_jwt` pour un redéploiement avec le CLI.
Secrets attendus (à définir dans Supabase, jamais dans le dépôt) : `POLAR_CLIENT_ID`,
`POLAR_CLIENT_SECRET` ; `SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY` sont fournis d'office.
Attention : les clés Garmin et Polar sont chiffrées avec une clé dérivée de
`SUPABASE_SERVICE_ROLE_KEY`. Changer cette clé rend ces connexions illisibles (il faudra reconnecter).

## Audit de sécurité du 2026-12-11

Les 8 fonctions signalées par l'outil d'alerte (« SECURITY DEFINER exécutable par authenticated ») :
`claim_member`, `transfer_captain`, `create_ingest_token`, `revoke_ingest_token`,
`plan_create`, `plan_update_data`, `plan_request_delete`, `plan_decide`.

Résultat : **aucune fuite entre tandems**. Toutes ont `search_path` vide, aucune n'est accessible
sans connexion, et chacune se limite au membre ou au tandem de l'appelant via `auth.uid()`.
C'est l'appli qui les appelle : l'alerte est attendue et peut rester.

La migration `20261211143447_durcissement_fonctions.sql`, appliquée en production le 2026-12-11, ajoute des protections, sans changer
l'usage normal :

1. `claim_member` ne rattache un profil qu'à un compte à l'adresse confirmée.
2. `plan_update_data` et `plan_create` refusent un programme mal formé (sans `days` :
   l'ancien test laissait passer ce cas).
3. `private.call_push` et `private.on_check_done` n'étaient pas protégées (droit d'exécution PUBLIC
   par défaut). Seuls le déclencheur et la tâche planifiée les utilisent ; le droit est retiré.
4. Les droits des 8 RPC sont redits explicitement, avec un commentaire sur chacune.

Testée le 2026-12-11 sur une base Postgres locale (toutes les migrations rejouées, deux tandems) :
le transfert de capitaine vers un autre tandem, la décision sur la demande d'un autre tandem
et les appels sans connexion sont refusés. Cocher une séance déclenche toujours la notification.

Vérifiée après application : les deux membres se connectent et mettent à jour leur programme normalement.

Autres points relevés, à régler dans le tableau de bord (pas par migration) :

- **Protection contre les mots de passe divulgués** : désactivée (Authentication › Settings).
- **Inscriptions publiques** : l'appli crée les comptes uniquement via la fonction `register`.
  Si « Allow new users to sign up » est activé dans Authentication › Sign In / Providers, n'importe
  qui peut créer un compte directement par l'API. À désactiver si rien d'autre n'en dépend.
- **pg_net dans le schéma public** : sans risque concret ici ; le déplacer imposerait de supprimer
  puis recréer l'extension (et de revérifier les notifications). Laisser tel quel.
- 4 tables avec RLS sans règle (`admins`, `invitations`, `connection_secrets`, `notif_log`) :
  normal, seules les fonctions serveur y accèdent.

## Vestiges des codes d'invitation (supprimés de l'appli le 24/11)

Rien côté appli (`app.js` n'y fait plus référence). Restent dans Supabase :

- table `invitations` : 1 code jamais utilisé, valable jusqu'au 23/01/2027 ;
- table `admins` : vide, donc `admin-invites` répond toujours « Réservé aux administrateurs » ;
- fonction `admin-invites` ;
- une ligne dans `delete-account` qui efface l'entrée `admins` de l'utilisateur.

Rien de tout cela n'est dangereux. Nettoyage proposé, à faire seulement après accord :

```sql
drop table public.invitations;
drop table public.admins;
```

puis supprimer la fonction `admin-invites` (Edge Functions › admin-invites › Delete) et retirer
la ligne `admins` de `delete-account` avant de la redéployer (sinon elle échoue sans gravité :
l'erreur est ignorée).
