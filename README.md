# Billetterie d'événements - Hugo CREPIN

Application de billetterie multi-canaux : le site de l'association et deux revendeurs partenaires partagent un seul stock. Le BaaS est Supabase (Auth, Postgres, Storage, Realtime, Edge Functions) et le FaaS est OpenFaaS sur k3d, pour la génération asynchrone des billets QR. Tout tourne en local, sans compte cloud.

- Livrable d'architecte (schéma, anti-survente, coût, lock-in) : [ARCHITECTURE.md](ARCHITECTURE.md)
- Résultats du test de charge : [loadtest/RESULTS.md](loadtest/RESULTS.md)

## Contenu du dépôt

| Chemin | Rôle |
|---|---|
| `supabase/migrations/` | De quoi recréer la base : schéma, rôles, RLS, fonctions de réservation, billets, webhook, cron |
| `supabase/seed.sql` | Canaux de vente (`site`, `revendeur-a`, `revendeur-b`) |
| `supabase/functions/reseller-api/` | API des revendeurs (Edge Function, authentification par clé API) |
| `openfaas/` | Fonction `generate-ticket` (Node 22), `stack.yml`, `deploy.sh` |
| `front/` | Front React + Vite (polices auto-hébergées, icônes lucide) |
| `scripts/` | `setup.sh` (secrets), tests de cloisonnement et des billets, simulateur de revendeur, test de charge, données de démo |
| `loadtest/` | Résultats du test de charge (résumé + détail de chaque requête) |

## Prérequis

Docker Desktop, Node ≥ 22, k3d, kubectl, helm, faas-cli. La CLI Supabase est utilisée via `npx supabase`.
Un compte Docker Hub (`docker login`) est nécessaire pour publier l'image de la fonction : OpenFaaS CE n'accepte que des images publiques. L'image ne contient aucun secret.

## Lancer tout (≈ 10 min la première fois)

```bash
# 1. Supabase local : crée la base depuis les migrations + seed
npx supabase start
npx supabase db reset          # (re)crée la base à tout moment

# 2. OpenFaaS sur k3d (gateway exposée sur localhost:8080)
k3d cluster create faas -p "8080:31112@server:0" --k3s-arg "--disable=traefik@server:0" --wait
kubectl apply -f https://raw.githubusercontent.com/openfaas/faas-netes/master/namespaces.yml
helm repo add openfaas https://openfaas.github.io/faas-netes/ && helm repo update
helm upgrade --install openfaas openfaas/openfaas -n openfaas \
  --set functionNamespace=openfaas-fn --set generateBasicAuth=true \
  --set serviceType=NodePort --set functions.imagePullPolicy=IfNotPresent --wait

# 3. Secrets : génère .env (ou réutilise celui du dépôt), Vault, hash des clés revendeurs,
#    secret Kubernetes, front/.env.local. Idempotent.
./scripts/setup.sh

# 4. Fonction OpenFaaS (build, push Docker Hub, déploiement)
REGISTRY_USER=<votre-compte-docker-hub> ./openfaas/deploy.sh

moi c'est : hcrepin par exemple

# 5. Dépendances des scripts + données de démo
npm --prefix scripts install
npm --prefix scripts run seed:demo

# 6. Front sur http://127.0.0.1:5173
npm --prefix front install
npm --prefix front run dev
```

> `seed:demo` crée 4 comptes de test et une programmation de concerts d'artistes réels (Beyoncé, Tiakola, Angèle, Ninho…) avec des ventes simulées via l'API des revendeurs. Les dates, capacités et ventes sont fictives.

> ⚠️ Après un `supabase db reset`, relancez `./scripts/setup.sh` : le reset vide Vault et les hash des clés revendeurs.

**Comptes de démo** (mot de passe `demo-billetterie`, comptes de test locaux) : `orga@demo.local` et `orga2@demo.local` (organisateurs), `alice@demo.local` et `bob@demo.local` (participants).

Studio Supabase : http://127.0.0.1:54323. Interface OpenFaaS : http://127.0.0.1:8080 (utilisateur `admin`, mot de passe donné par `kubectl -n openfaas get secret basic-auth -o jsonpath='{.data.basic-auth-password}' | base64 -d`).

## Parcours à tester dans le front

1. **Participant** (`alice@demo.local`) :
   - Dans **Programme**, cliquez sur « Réserver ». Une fenêtre montre le billet *en attente* avec le compte à rebours des 10 minutes.
   - « Confirmer ma place » : le billet passe à *génération du QR*, puis à *prêt* avec son QR code et le tampon « Confirmé ». Tout se fait dans la même fenêtre, sans recharger la page.
   - L'onglet **Mes billets** affiche un badge tant qu'une place reste à confirmer. On y trouve les places à confirmer, les billets et l'historique. « Annuler » libère la place.
2. **Temps réel** : gardez la page ouverte et faites acheter un revendeur :
   ```bash
   npm --prefix scripts run reseller -- revendeur-a events
   npm --prefix scripts run reseller -- revendeur-a buy <event_id> 2 --confirm
   ```
   Le compteur de places glisse vers sa nouvelle valeur, et la jauge passe au vermillon quand il reste moins de 10 % des places.
3. **Organisateur** (`orga@demo.local`) :
   - **Mes événements** liste ses propres événements. Pour chacun, il voit les places restantes, les confirmées et celles en attente, puis la répartition par canal (barre empilée et tableau) et les réservations, filtrables par canal.
   - « Nouvel événement » et « Modifier » ouvrent un panneau latéral. La capacité ne peut pas descendre sous le nombre de places déjà prises, et c'est la base qui le vérifie.

## Comment vérifier le cloisonnement des données

Le contrôle est fait par la base, et le front n'est pas une barrière. Pour le vérifier, les tests attaquent directement l'API avec la clé publique et le JWT de chaque utilisateur, exactement comme un front modifié ou un `curl` :

```bash
npm --prefix scripts run test:rls       # 43 vérifications : rôles, événements, réservations, billets, revendeurs, expiration
npm --prefix scripts run test:tickets   # 13 vérifications : génération asynchrone, accès au QR, idempotence
```

Ce qui est vérifié, entre autres :
- **Rôles** : s'inscrire avec un rôle inventé est refusé. Un participant ne peut pas se promouvoir organisateur, ni via `profiles`, ni via ses `user_metadata`.
- **Événements** : seul un organisateur crée, et seulement en son nom. Il ne modifie que ses propres événements, et jamais `seats_taken`. Un visiteur non connecté ne voit rien.
- **Réservations** : pas d'écriture directe. Un participant ne voit, ne confirme et n'annule que les siennes. Un organisateur ne voit que celles de ses événements, et les statistiques par canal suivent la même règle.
- **Billets** : visibles et téléchargeables (QR) par leur seul titulaire ; ni un autre participant ni l'organisateur n'y ont accès. Personne ne peut déposer de fichier dans le bucket.
- **Revendeurs** : sans clé ou avec une clé invalide, on reçoit 401. Le revendeur B ne voit, ne confirme et n'annule aucune vente du revendeur A. Les fonctions revendeur ne sont pas appelables depuis le front, et une clé revendeur n'ouvre aucun accès à la base.

### Vérification manuelle avec `curl`, en contournant le front

```bash
set -a; . ./.env; set +a
TOKEN=$(curl -s "$SUPABASE_URL/auth/v1/token?grant_type=password" -H "apikey: $SUPABASE_ANON_KEY" \
  -H 'Content-Type: application/json' -d '{"email":"alice@demo.local","password":"demo-billetterie"}' | jq -r .access_token)
H=(-H "apikey: $SUPABASE_ANON_KEY" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json')

# Alice tente de devenir organisatrice           -> 42501 permission denied
curl -s -X PATCH "$SUPABASE_URL/rest/v1/profiles?email=eq.alice@demo.local" "${H[@]}" -d '{"role":"organizer"}'
# Alice lit « toutes » les réservations          -> uniquement les siennes
curl -s "$SUPABASE_URL/rest/v1/reservations?select=id,channel_id,status" "${H[@]}"
# Alice s'écrit une réservation confirmée        -> 42501 permission denied
curl -s -X POST "$SUPABASE_URL/rest/v1/reservations" "${H[@]}" -d '{"event_id":"…","channel_id":"site","request_id":"x","status":"confirmed"}'
```

Les policies et les privilèges sont lisibles dans `supabase/migrations/20261211100000_schema.sql`. Pour les voir dans Studio : *Authentication → Policies*.

## Stock partagé : test de charge

```bash
npm --prefix scripts run test:load      # 300 demandes simultanées (240 uniques + 60 rejouées), 3 canaux, 100 places
```

Résultat attendu et obtenu : **exactement 100 places vendues, aucun doublon**, chaque demande rejouée reçoit la même réservation, et le décompte par canal est affiché. Les 100 ventes sont ensuite confirmées et 100 billets sont générés par OpenFaaS. Le rapport est écrit dans `loadtest/RESULTS.md`, et le détail de chaque requête dans `loadtest/runs/*.json`.

## API revendeurs

Base : `http://127.0.0.1:54321/functions/v1/reseller-api`, en-tête `x-api-key: <clé du revendeur>` (clés dans `.env`).

| Méthode et route | Effet | Codes |
|---|---|---|
| `GET /events` | Événements à venir et places restantes | 200 |
| `POST /reservations` `{event_id, request_id, buyer_email}` | Réserve (en attente 10 min) | 201 créée · 200 rejouée (`Idempotent-Replayed: true`) · 409 complet |
| `GET /reservations` | Mes ventes uniquement | 200 |
| `POST /reservations/:id/confirm` | Confirme, puis génération du billet | 200 · 409 expirée · 404 pas à moi |
| `DELETE /reservations/:id` | Annule (place remise en vente) | 200 · 404 |
| `GET /reservations/:id/ticket` | URL signée (60 s) du QR | 200 · 202 en cours |

## Secrets

Aucun secret dans le front ni dans le dépôt.
- `front/.env.local` est généré par `scripts/setup.sh` et ignoré par git. `.env` est aussi généré par ce script ; **exception convenue avec l'enseignant**, il est versionné pour faciliter la correction. Il ne contient que des valeurs de l'environnement local (clés par défaut du Supabase local, clés revendeurs et secrets générés au hasard), à régénérer avant toute mise en production.
- En base, seul le hash des clés revendeurs est stocké. L'URL et le secret du webhook sont dans Supabase Vault. La fonction OpenFaaS lit ses secrets dans le secret Kubernetes `ticket-secrets`.
- Le front n'embarque que l'URL et la clé *anon*, publique par conception : sa sécurité repose sur la RLS.
