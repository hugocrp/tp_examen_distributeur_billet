-- =============================================================================
-- Réservation multi-canaux : zéro survente, idempotence, remise en vente
-- =============================================================================
-- Toute la logique de stock est dans Postgres, dans des fonctions du schéma
-- `private` (non exposé). Le site les appelle via des wrappers `public.*`
-- accordés à `authenticated` ; les revendeurs via l'Edge Function, qui appelle
-- des wrappers accordés à `service_role` uniquement.
--
-- Ordre de verrouillage (pour éviter les interblocages) :
--   * réserver   : ligne `events` (UPDATE conditionnel) puis INSERT réservation
--   * libérer    : lignes `reservations` (SKIP LOCKED) puis ligne `events`
--   * annuler    : ligne `reservations` puis ligne `events`
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Remise en vente des réservations non confirmées depuis 10 minutes
-- -----------------------------------------------------------------------------
create function private.release_expired(p_event_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_released integer := 0;
begin
  with expired as (
    select id, event_id
    from public.reservations
    where status = 'pending'
      and expires_at <= now()
      and (p_event_id is null or event_id = p_event_id)
    for update skip locked
  ), done as (
    update public.reservations r
       set status = 'expired'
      from expired x
     where r.id = x.id
    returning r.event_id
  ), counts as (
    select event_id, count(*)::int as n from done group by event_id
  ), upd as (
    update public.events e
       set seats_taken = e.seats_taken - c.n
      from counts c
     where e.id = c.event_id
    returning c.n
  )
  select coalesce(sum(n), 0) into v_released from upd;
  return v_released;
end;
$$;

-- -----------------------------------------------------------------------------
-- Cœur : réserver une place (atomique et idempotent)
-- -----------------------------------------------------------------------------
-- Renvoie un jsonb { outcome, reservation_id, status, expires_at } avec
-- outcome ∈ created | replayed | sold_out | already_booked | event_not_found | event_past
create function private.reserve(
  p_event_id    uuid,
  p_channel_id  text,
  p_request_id  text,
  p_user_id     uuid,
  p_buyer_email text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_res     public.reservations;
  v_starts  timestamptz;
begin
  if p_request_id is null or length(p_request_id) = 0 then
    raise exception 'request_id obligatoire' using errcode = '22023';
  end if;

  -- 1. Idempotence : demande déjà traitée pour ce canal => même réponse.
  select * into v_res from public.reservations
   where channel_id = p_channel_id and request_id = p_request_id;
  if found then
    return private.reservation_json('replayed', v_res);
  end if;

  select starts_at into v_starts from public.events where id = p_event_id;
  if not found then
    return jsonb_build_object('outcome', 'event_not_found');
  end if;
  if v_starts <= now() then
    return jsonb_build_object('outcome', 'event_past');
  end if;

  -- 2. Remet d'abord en stock les places expirées de cet événement
  --    (la tâche pg_cron le fait aussi chaque minute ; ici c'est immédiat).
  perform private.release_expired(p_event_id);

  begin  -- sous-transaction : tout est annulé si l'INSERT échoue
    -- 3. Prise de place atomique. La ligne de l'événement est verrouillée :
    --    les réservations concurrentes sur le même événement sont sérialisées,
    --    et la condition est réévaluée après l'attente du verrou.
    update public.events
       set seats_taken = seats_taken + 1
     where id = p_event_id and seats_taken < capacity;

    if not found then
      -- Complet. Mais une demande identique concurrente a peut-être été
      -- validée pendant qu'on attendait le verrou : on revérifie.
      select * into v_res from public.reservations
       where channel_id = p_channel_id and request_id = p_request_id;
      if found then
        return private.reservation_json('replayed', v_res);
      end if;
      return jsonb_build_object('outcome', 'sold_out');
    end if;

    -- 4. Enregistrement. Les index uniques arbitrent les cas concurrents.
    insert into public.reservations (event_id, channel_id, request_id, user_id, buyer_email)
    values (p_event_id, p_channel_id, p_request_id, p_user_id, p_buyer_email)
    returning * into v_res;

    return private.reservation_json('created', v_res);

  exception when unique_violation then
    -- L'incrément de seats_taken est annulé avec la sous-transaction.
    select * into v_res from public.reservations
     where channel_id = p_channel_id and request_id = p_request_id;
    if found then
      return private.reservation_json('replayed', v_res);
    end if;
    return jsonb_build_object('outcome', 'already_booked');
  end;
end;
$$;

create function private.reservation_json(p_outcome text, r public.reservations)
returns jsonb
language sql
stable   -- dépend de now()
set search_path = ''
as $$
  select jsonb_build_object(
    'outcome',        p_outcome,
    'reservation_id', r.id,
    'event_id',       r.event_id,
    'channel_id',     r.channel_id,
    'request_id',     r.request_id,
    -- une réservation pending dont le délai est dépassé est présentée expirée
    'status',         case when r.status = 'pending' and r.expires_at <= now()
                           then 'expired' else r.status end,
    'expires_at',     r.expires_at
  )
$$;

-- -----------------------------------------------------------------------------
-- Cœur : confirmer (dans les 10 minutes)
-- -----------------------------------------------------------------------------
create function private.confirm(p_reservation_id uuid, p_channel_id text, p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_res public.reservations;
begin
  update public.reservations
     set status = 'confirmed', confirmed_at = now()
   where id = p_reservation_id
     and channel_id = p_channel_id
     and (p_user_id is null or user_id = p_user_id)
     and status = 'pending'
     and expires_at > now()
  returning * into v_res;

  if found then
    return private.reservation_json('confirmed', v_res);
  end if;

  -- Pourquoi l'échec ? (confirmation rejouée = succès idempotent)
  select * into v_res from public.reservations
   where id = p_reservation_id
     and channel_id = p_channel_id
     and (p_user_id is null or user_id = p_user_id);
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  elsif v_res.status = 'confirmed' then
    return private.reservation_json('already_confirmed', v_res);
  else
    return private.reservation_json('not_confirmable', v_res);
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Cœur : annuler (libère la place)
-- -----------------------------------------------------------------------------
create function private.cancel(p_reservation_id uuid, p_channel_id text, p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_res public.reservations;
begin
  update public.reservations
     set status = 'cancelled'
   where id = p_reservation_id
     and channel_id = p_channel_id
     and (p_user_id is null or user_id = p_user_id)
     and status in ('pending', 'confirmed')
  returning * into v_res;

  if not found then
    select * into v_res from public.reservations
     where id = p_reservation_id
       and channel_id = p_channel_id
       and (p_user_id is null or user_id = p_user_id);
    if not found then
      return jsonb_build_object('outcome', 'not_found');
    end if;
    return private.reservation_json('not_cancellable', v_res);
  end if;

  update public.events set seats_taken = seats_taken - 1 where id = v_res.event_id;
  update public.tickets set status = 'cancelled' where reservation_id = v_res.id;
  return private.reservation_json('cancelled', v_res);
end;
$$;

-- =============================================================================
-- API du SITE (participant connecté, via supabase-js .rpc())
-- =============================================================================
create function public.reserve_seat(p_event_id uuid, p_request_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_email text;
begin
  if v_uid is null or public.my_role() <> 'participant' then
    raise exception 'réservé aux participants connectés' using errcode = '42501';
  end if;
  select email into v_email from public.profiles where id = v_uid;
  return private.reserve(p_event_id, 'site', p_request_id, v_uid, v_email);
end;
$$;

create function public.confirm_reservation(p_reservation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'non connecté' using errcode = '42501';
  end if;
  return private.confirm(p_reservation_id, 'site', auth.uid());
end;
$$;

create function public.cancel_reservation(p_reservation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'non connecté' using errcode = '42501';
  end if;
  return private.cancel(p_reservation_id, 'site', auth.uid());
end;
$$;

-- =============================================================================
-- API des REVENDEURS (appelée par l'Edge Function avec la service_role, après
-- authentification du revendeur par sa clé API). Le canal est imposé par
-- l'Edge Function à partir de la clé : un revendeur ne peut agir que sur ses
-- propres ventes.
-- =============================================================================
create function public.reseller_channel_for_key(p_api_key_hash text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select id from public.sales_channels
   where is_reseller and api_key_hash = p_api_key_hash
$$;

create function public.reseller_reserve(
  p_channel_id text, p_request_id text, p_event_id uuid, p_buyer_email text)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.reserve(p_event_id, p_channel_id, p_request_id, null, p_buyer_email)
$$;

create function public.reseller_confirm(p_channel_id text, p_reservation_id uuid)
returns jsonb
language sql
security definer
set search_path = ''
as $$ select private.confirm(p_reservation_id, p_channel_id, null) $$;

create function public.reseller_cancel(p_channel_id text, p_reservation_id uuid)
returns jsonb
language sql
security definer
set search_path = ''
as $$ select private.cancel(p_reservation_id, p_channel_id, null) $$;

create function public.reseller_sales(p_channel_id text)
returns table (
  reservation_id uuid, event_id uuid, event_title text, request_id text,
  buyer_email text, status text, expires_at timestamptz, created_at timestamptz,
  ticket_status text)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, r.event_id, e.title, r.request_id, r.buyer_email,
         case when r.status = 'pending' and r.expires_at <= now() then 'expired' else r.status end,
         r.expires_at, r.created_at, t.status
    from public.reservations r
    join public.events e on e.id = r.event_id
    left join public.tickets t on t.reservation_id = r.id
   where r.channel_id = p_channel_id
   order by r.created_at desc
$$;

create function public.reseller_events()
returns table (id uuid, title text, starts_at timestamptz, venue text,
               capacity integer, seats_left integer)
language sql
stable
security definer
set search_path = ''
as $$
  select id, title, starts_at, venue, capacity, capacity - seats_taken
    from public.events where starts_at > now() order by starts_at
$$;

-- Privilèges : on ferme tout, puis on ouvre au cas par cas.
revoke all on all functions in schema private from public, anon, authenticated;
revoke all on function
  public.reserve_seat(uuid, text), public.confirm_reservation(uuid),
  public.cancel_reservation(uuid), public.reseller_channel_for_key(text),
  public.reseller_reserve(text, text, uuid, text), public.reseller_confirm(text, uuid),
  public.reseller_cancel(text, uuid), public.reseller_sales(text), public.reseller_events()
  from public, anon, authenticated;

grant execute on function public.reserve_seat(uuid, text),
                          public.confirm_reservation(uuid),
                          public.cancel_reservation(uuid)
  to authenticated;

grant execute on function public.reseller_channel_for_key(text),
                          public.reseller_reserve(text, text, uuid, text),
                          public.reseller_confirm(text, uuid),
                          public.reseller_cancel(text, uuid),
                          public.reseller_sales(text),
                          public.reseller_events()
  to service_role;

-- =============================================================================
-- Tâche planifiée : remise en vente toutes les minutes (pg_cron)
-- =============================================================================
create extension if not exists pg_cron;
select cron.schedule('release-expired-reservations', '* * * * *',
                     $$select private.release_expired(null)$$);

-- =============================================================================
-- Temps réel : les changements de `events` (seats_taken) et `tickets` (statut)
-- sont diffusés. Realtime applique la RLS : chacun ne reçoit que ce qu'il peut lire.
-- =============================================================================
alter publication supabase_realtime add table public.events, public.tickets, public.reservations;
