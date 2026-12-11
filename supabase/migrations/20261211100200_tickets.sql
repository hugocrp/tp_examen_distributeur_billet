-- =============================================================================
-- Billets : création à la confirmation, génération asynchrone par OpenFaaS
-- =============================================================================
-- confirmation (reservations.status -> confirmed)
--   └─ trigger : INSERT tickets (status 'generating')   [UNIQUE(reservation_id)]
--        └─ trigger : webhook pg_net -> OpenFaaS /async-function/generate-ticket
--             └─ fonction : QR code -> Storage (bucket privé) -> tickets.status 'ready'
--
-- L'URL du webhook et son secret partagé sont stockés dans Supabase Vault par
-- `scripts/setup.sh` (jamais dans le dépôt).
-- =============================================================================

create extension if not exists pg_net with schema extensions;

-- -----------------------------------------------------------------------------
-- Bucket privé
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tickets', 'tickets', false, 1048576, array['image/png'])
on conflict (id) do nothing;

-- Un fichier n'est lisible que par le titulaire du billet qui le référence.
create policy "billets : QR lisible par son seul titulaire"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'tickets'
    and exists (
      select 1 from public.tickets t
      where t.qr_path = storage.objects.name
        and t.holder_id = (select auth.uid())
        and t.status = 'ready'
    )
  );
-- Aucune policy INSERT/UPDATE/DELETE : seul le service_role (OpenFaaS) écrit.

-- -----------------------------------------------------------------------------
-- Envoi du webhook vers OpenFaaS
-- -----------------------------------------------------------------------------
create function private.dispatch_ticket(p_ticket_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url    text;
  v_secret text;
  v_ticket public.tickets;
begin
  select decrypted_secret into v_url
    from vault.decrypted_secrets where name = 'ticket_webhook_url';
  select decrypted_secret into v_secret
    from vault.decrypted_secrets where name = 'ticket_webhook_secret';

  update public.tickets set attempts = attempts + 1
   where id = p_ticket_id returning * into v_ticket;

  if v_url is null or v_secret is null then
    raise warning 'webhook billets non configuré (lancer scripts/setup.sh)';
    return;
  end if;

  perform net.http_post(
    url     := v_url,
    body    := jsonb_build_object(
                 'type', 'ticket.requested',
                 'ticket_id', v_ticket.id,
                 'reservation_id', v_ticket.reservation_id),
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'X-Webhook-Secret', v_secret),
    timeout_milliseconds := 5000
  );
end;
$$;

-- Réservation confirmée => billet en cours de génération (une seule fois).
create function private.on_reservation_confirmed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.tickets (reservation_id, holder_id)
  values (new.id, new.user_id)
  on conflict (reservation_id) do nothing;
  return new;
end;
$$;

create trigger reservation_confirmed
  after update of status on public.reservations
  for each row
  when (new.status = 'confirmed' and old.status is distinct from 'confirmed')
  execute function private.on_reservation_confirmed();

-- Nouveau billet => webhook.
create function private.on_ticket_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.dispatch_ticket(new.id);
  return new;
end;
$$;

create trigger ticket_created
  after insert on public.tickets
  for each row execute function private.on_ticket_created();

-- -----------------------------------------------------------------------------
-- Relance : un billet resté 'generating' plus d'une minute (fonction tombée,
-- webhook perdu...) est renvoyé, au plus 5 fois. Un billet peut donc recevoir
-- le même déclenchement plusieurs fois : la fonction est idempotente.
-- -----------------------------------------------------------------------------
create function private.retry_stuck_tickets()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_n  integer := 0;
begin
  for v_id in
    select id from public.tickets
     where status = 'generating'
       and created_at < now() - interval '1 minute'
       and attempts < 5
  loop
    perform private.dispatch_ticket(v_id);
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

select cron.schedule('retry-stuck-tickets', '* * * * *',
                     $$select private.retry_stuck_tickets()$$);

revoke all on all functions in schema private from public, anon, authenticated;
