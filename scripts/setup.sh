#!/usr/bin/env bash
# Amorçage des secrets (idempotent). À lancer après `supabase start` (ou
# `supabase db reset`) et une fois le cluster OpenFaaS en place.
#   - génère .env (non versionné) s'il n'existe pas
#   - pose les secrets dans Supabase Vault (URL + secret du webhook)
#   - pose les hash des clés API revendeurs dans sales_channels
#   - crée le secret Kubernetes lu par la fonction OpenFaaS
#   - écrit front/.env.local
set -euo pipefail
cd "$(dirname "$0")/.."

DB_CONTAINER="supabase_db_$(grep -m1 -E '^ *"project_id"' supabase/config.jsonc | sed -E 's/.*: *"([^"]+)".*/\1/')"
WEBHOOK_URL="${WEBHOOK_URL:-http://host.docker.internal:8080/async-function/generate-ticket}"

rand() { openssl rand -hex 32; }

# --- 1. .env -----------------------------------------------------------------
status_json="$(npx --yes supabase status -o json 2>/dev/null)"
get() { node -e 'const s=JSON.parse(process.argv[1]);process.stdout.write(s[process.argv[2]]||"")' "$status_json" "$1"; }
ANON_KEY="$(get ANON_KEY)"
SERVICE_KEY="$(get SERVICE_ROLE_KEY)"
[ -n "$ANON_KEY" ] && [ -n "$SERVICE_KEY" ] || { echo "Supabase ne tourne pas (supabase start)"; exit 1; }

if [ -f .env ]; then
  set -a; . ./.env; set +a
fi
RESELLER_A_API_KEY="${RESELLER_A_API_KEY:-rsk_a_$(rand)}"
RESELLER_B_API_KEY="${RESELLER_B_API_KEY:-rsk_b_$(rand)}"
TICKET_WEBHOOK_SECRET="${TICKET_WEBHOOK_SECRET:-$(rand)}"
TICKET_SIGNING_SECRET="${TICKET_SIGNING_SECRET:-$(rand)}"

umask 077
cat > .env <<EOF
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_ANON_KEY=$ANON_KEY
SUPABASE_SERVICE_ROLE_KEY=$SERVICE_KEY
RESELLER_A_API_KEY=$RESELLER_A_API_KEY
RESELLER_B_API_KEY=$RESELLER_B_API_KEY
TICKET_WEBHOOK_SECRET=$TICKET_WEBHOOK_SECRET
TICKET_SIGNING_SECRET=$TICKET_SIGNING_SECRET
EOF
echo "✓ .env écrit (non versionné)"

cat > front/.env.local <<EOF
VITE_SUPABASE_URL=http://127.0.0.1:54321
VITE_SUPABASE_ANON_KEY=$ANON_KEY
EOF
echo "✓ front/.env.local écrit (clé anon uniquement)"

# --- 2 et 3. Vault + hash des clés revendeurs (via stdin, pas en argument) ---
sha() { printf '%s' "$1" | shasum -a 256 | cut -d' ' -f1; }
docker exec -i "$DB_CONTAINER" psql -q -v ON_ERROR_STOP=1 -U postgres -d postgres <<SQL
do \$\$
declare
  v_id uuid;
begin
  select id into v_id from vault.secrets where name = 'ticket_webhook_url';
  if v_id is null then perform vault.create_secret('$WEBHOOK_URL', 'ticket_webhook_url');
  else perform vault.update_secret(v_id, '$WEBHOOK_URL'); end if;

  select id into v_id from vault.secrets where name = 'ticket_webhook_secret';
  if v_id is null then perform vault.create_secret('$TICKET_WEBHOOK_SECRET', 'ticket_webhook_secret');
  else perform vault.update_secret(v_id, '$TICKET_WEBHOOK_SECRET'); end if;
end
\$\$;
update public.sales_channels set api_key_hash = '$(sha "$RESELLER_A_API_KEY")' where id = 'revendeur-a';
update public.sales_channels set api_key_hash = '$(sha "$RESELLER_B_API_KEY")' where id = 'revendeur-b';
SQL
echo "✓ Vault (webhook) et hash des clés revendeurs en base"

# --- 4. Secret Kubernetes pour OpenFaaS ---------------------------------------
if kubectl get ns openfaas-fn >/dev/null 2>&1; then
  kubectl -n openfaas-fn create secret generic ticket-secrets \
    --from-literal=supabase-service-role-key="$SERVICE_KEY" \
    --from-literal=ticket-webhook-secret="$TICKET_WEBHOOK_SECRET" \
    --from-literal=ticket-signing-secret="$TICKET_SIGNING_SECRET" \
    --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  echo "✓ secret Kubernetes openfaas-fn/ticket-secrets"
else
  echo "! namespace openfaas-fn absent : secret OpenFaaS non créé"
fi
