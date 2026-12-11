# Livrable d'architecte : billetterie serverless

## 1. Composants et flux

```mermaid
flowchart LR
  subgraph Clients
    F["Front React (Vite)<br/>(clé anon seulement)"]
    RA["Revendeur A<br/>(script)"]
    RB["Revendeur B<br/>(script)"]
  end
  subgraph Supabase
    AUTH["Auth (GoTrue)<br/>JWT"]
    REST["PostgREST<br/>tables + RPC"]
    EF["Edge Function<br/>reseller-api"]
    PG[("Postgres<br/>RLS · fonctions atomiques<br/>pg_cron · pg_net · Vault")]
    RT["Realtime"]
    ST["Storage<br/>bucket privé tickets"]
  end
  subgraph "k3d / OpenFaaS"
    GW["Gateway"] --> Q["NATS + queue-worker"] --> FN["generate-ticket<br/>(Node 22)"]
  end
  F -- "inscription / connexion" --> AUTH
  F -- "JWT : select, rpc reserve_seat / confirm / cancel" --> REST --> PG
  RA & RB -- "x-api-key (HTTPS)" --> EF -- "service_role : rpc reseller_*" --> PG
  PG -- "changements events / tickets" --> RT -- "WebSocket (filtré par la RLS)" --> F
  PG -- "webhook pg_net + X-Webhook-Secret<br/>(billet créé à la confirmation)" --> GW
  FN -- "QR PNG (upsert)" --> ST
  FN -- "tickets.status = ready" --> REST
  F -- "URL signée (policy : titulaire)" --> ST
```

- Le contrôle est fait par Postgres, pas par l'interface. Les tables n'acceptent aucune écriture directe (privilèges de colonnes et RLS). Toutes les mutations passent par des fonctions `SECURITY DEFINER`. Le rôle (organisateur ou participant) est figé dans `profiles` à l'inscription, et aucune policy ne permet de le modifier. Les 43 vérifications de `scripts/test-rls.mjs` le démontrent.
- Secrets : Le front ne connaît que la clé anon. La clé `service_role` et les clés revendeurs sont dans un `.env` non versionné ; en base, seul le hash SHA-256 des clés revendeurs est stocké. L'URL et le secret du webhook sont dans Supabase Vault, et le secret de la fonction est un secret Kubernetes.

## 2. Comment la survente est empêchée, et ce que ça coûte en débit

- **Une seule instruction atomique** : `UPDATE events SET seats_taken = seats_taken + 1 WHERE id = $1 AND seats_taken < capacity`. Postgres verrouille la ligne de l'événement ; une requête concurrente attend, puis réévalue la condition sur la valeur à jour. Si 0 ligne est modifiée, l'événement est complet. Garde-fou ultime : la contrainte `CHECK (seats_taken BETWEEN 0 AND capacity)`.
- Ce n'est pas un verrou applicatif : le front, le site et l'API revendeurs appellent tous la même fonction SQL. Il n'existe qu'un seul stock et un seul point de vérité.
- Coût en débit : les ventes d'un même événement sont sérialisées. Mesuré à ≈ 1,3 ms de travail en base par réservation (`private.reserve`, 2 000 appels), soit, en comptant le commit, **quelques centaines de réservations par seconde au maximum par événement**. Les événements différents ne se gênent pas.
  - Test : 300 demandes simultanées traitées en ≈ 0,6 s, p95 ≈ 600 ms côté client.
  - Pour 5 000 réservations par mois, la marge est énorme. Pour une mise en vente « flash » de très grande ampleur, il faudrait une file d'attente en amont, ou des sous-stocks par canal (des compteurs séparés, donc moins de contention).
- Choix assumé : verrou pessimiste plutôt que verrou optimiste avec réessais. Sous forte contention sur un même événement, le verrou optimiste provoque des tempêtes de réessais.
- Équité entre canaux : le site passe par un saut réseau de moins que les revendeurs (pas d'Edge Function). Il obtient donc en moyenne plus de places dans une rafale (≈ 60 à 77 sur 100 dans nos essais). C'est correct pour le stock, mais un quota par canal serait une décision métier à prendre.

## 3. Si un revendeur ne reçoit pas la réponse

- Chaque demande porte un `request_id` (ou l'en-tête `Idempotency-Key`), et l'index unique `(canal, request_id)` le garantit. Le revendeur renvoie la même demande et reçoit la même réservation (HTTP 200, `Idempotent-Replayed: true`), sans consommer de deuxième place. Ça vaut aussi si le rejeu arrive *pendant* le traitement de l'original : l'index unique tranche, et la sous-transaction annule l'incrément.
- La confirmation est idempotente aussi (`already_confirmed`).
- Si le revendeur abandonne, sa réservation reste `pending` et revient en stock au bout de 10 minutes. La remise en stock se fait immédiatement au moment d'une nouvelle demande, et la tâche `pg_cron` passe chaque minute (`SKIP LOCKED`, pour éviter les interblocages).
- Preuve : le test de charge mélange 60 rejeux concurrents aux 240 demandes uniques. Résultat : **100/100 places vendues, 0 doublon**, chaque rejeu ayant reçu la même réservation (`loadtest/RESULTS.md`, 6 exécutions dans `loadtest/runs/`).
  - Lors d'un premier essai, 17 requêtes ont subi une erreur réseau locale transitoire (Docker Desktop) avant d'atteindre l'API. Le client de test rejoue désormais, comme le front, la *même* demande quand il n'a pas de réponse. Les renvois sont comptés dans le rapport.

## 4. Billets : asynchrones et idempotents

- Choix : le billet est généré à la confirmation de la réservation, pas à la prise de place. Le cahier des charges impose qu'une place non confirmée revienne en vente au bout de 10 minutes. Émettre un QR pour une réservation encore `pending` produirait des billets valides pour des places revendues entre-temps. Chaque réservation *aboutie* donne donc exactement un billet.
- La confirmation insère un billet `generating`, unique par réservation. Un trigger envoie alors un webhook `pg_net` vers `/async-function/generate-ticket` d'OpenFaaS (réponse 202, file NATS). La fonction vérifie le secret, ignore un billet déjà `ready`, écrit le QR (signé HMAC) à un chemin déterministe en upsert, puis passe le billet à `ready` sous condition `status = 'generating'`.
- Le queue-worker CE ne relance pas les échecs ; une tâche `pg_cron` relance donc les billets bloqués (au plus 5 fois). Un même billet peut ainsi être déclenché plusieurs fois, et c'est sans effet (vérifié par `scripts/test-tickets.mjs`).
- Le QR n'est lisible que par son titulaire : une policy Storage relie le fichier à `tickets.holder_id`, et le front utilise une URL signée.

## 5. Estimation de coût en production hébergée

Hypothèses :
- 50 événements et 5 000 réservations par mois, soit environ 3 000 participants actifs par mois.
- Environ 2/3 des ventes passent par les revendeurs, à environ 3 appels d'API par vente : ≈ 10 000 invocations d'Edge Function.
- Les QR PNG font environ 5 Ko : ≈ 25 Mo par mois.
- Realtime : environ 200 spectateurs simultanés au pic, et 2 changements par vente, soit ≈ 2 millions de messages par mois.
- Tarifs publics de décembre 2026, à revérifier.

| Poste | Option A : architecture telle quelle | Option B : recommandée |
|---|---|---|
| Supabase Pro (sauvegardes, pas de mise en pause). Inclus : 100 000 MAU, 2 M invocations, 250 Go de sortie réseau, 100 Go de stockage, 5 M messages Realtime. Tout notre usage tient dans les quotas inclus. | 25 $ | 25 $ |
| Cluster Kubernetes managé (1 petit nœud) pour OpenFaaS | ≈ 15 à 25 $ | 0 |
| Licence OpenFaaS : la CE est limitée à 60 jours en usage commercial. Il faut OpenFaaS Edge (≈ 300 $/mois) ou Standard (≈ 1 200 $/mois). | ≥ 300 $ | 0 |
| Génération des billets en Edge Function Supabase (ou AWS Lambda, dans l'offre gratuite) | 0 | 0 (inclus) |
| **Total mensuel** | **≈ 340 $ et plus** | **≈ 25 $** |

Conclusion : à ce volume, le coût de la plateforme est négligeable. **C'est la licence OpenFaaS qui domine**, environ 13 fois le reste. Pour une association, je recommande de porter `generate-ticket` en Edge Function, ou de garder OpenFaaS uniquement s'il est déjà opéré par ailleurs. Le coût variable par vente est quasi nul, à quelques centimes près.

## 6. Risques de dépendance (lock-in)

| Brique | Propre à… | À réécrire pour partir |
|---|---|---|
| Schéma, contraintes, fonctions PL/pgSQL de stock, RLS | Postgres standard | Rien : portable sur tout Postgres ≥ 15 |
| `auth.uid()`, `auth.users`, trigger d'inscription | Supabase Auth (GoTrue) | Brancher un autre fournisseur d'identité OIDC (Keycloak, Auth0) et lire `sub` dans les claims JWT, via `current_setting('request.jwt.claims')` |
| API auto-générée et `supabase-js` (`.from`, `.rpc`) dans le front | PostgREST et SDK Supabase | PostgREST est open source et s'auto-héberge ; sinon, écrire une petite API REST |
| Realtime `postgres_changes` | Supabase Realtime | Service WebSocket maison basé sur `LISTEN/NOTIFY` ou la réplication logique |
| Storage, policies `storage.objects`, URLs signées | Supabase Storage | S3 ou MinIO avec URLs présignées, et un contrôle de titulaire dans l'API |
| Edge Function `reseller-api` (Deno, variables injectées) | Supabase | Le code HTTP est presque générique : ≈ 150 lignes à rehéberger (Node, Lambda, OpenFaaS) |
| Vault, `pg_net`, `pg_cron` | Extensions packagées par Supabase | `pg_cron` existe ailleurs ; `pg_net` peut être remplacé par l'outbox pattern et un worker ; Vault par un gestionnaire de secrets |
| `handler.js` (signature `event/context`), `stack.yml`, chemin `/var/openfaas/secrets`, file NATS | OpenFaaS | Fonction de ≈ 80 lignes : changer la signature et la lecture des secrets (Lambda, Cloud Run, Edge Function) |

- Pour quitter Supabase, l'essentiel du métier (stock, idempotence, expiration, cloisonnement) ne bouge pas, parce qu'il est en SQL standard. Il faut remplacer l'authentification et les 4 services autour (API, Realtime, Storage, fonctions). Supabase étant open source, l'étape intermédiaire la moins risquée est de l'auto-héberger.
- **Mesure qui réduit le risque, déjà appliquée** : toute la logique métier critique vit dans des fonctions SQL standard, et non dans le SDK, le front ou une Edge Function. Les clients (site, revendeurs, tests) ne sont que des adaptateurs fins. À ajouter : isoler les appels `supabase-js` du front dans un seul module d'accès aux données, et passer le webhook billets à un *outbox pattern*, c'est-à-dire une table `ticket_jobs` consommée par n'importe quel worker, au lieu de `pg_net`.
