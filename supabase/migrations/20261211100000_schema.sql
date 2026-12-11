-- =============================================================================
-- Billetterie : schéma, rôles et cloisonnement (RLS)
-- =============================================================================
-- Principe : le front n'a que la clé publique (anon). Tout contrôle d'accès est
-- fait par Postgres (RLS + privilèges de colonnes + fonctions SECURITY DEFINER).
-- Aucune table n'est modifiable directement par un utilisateur, sauf `events`
-- (colonnes descriptives uniquement) pour les organisateurs.
-- =============================================================================

create schema if not exists private;          -- non exposé par l'API REST
revoke all on schema private from public, anon, authenticated;

-- Supabase accorde par défaut tous les droits sur les nouvelles tables/fonctions
-- de `public` à anon/authenticated : on part de zéro et on accorde explicitement.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on functions from public, anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;

-- -----------------------------------------------------------------------------
-- Profils et rôles
-- -----------------------------------------------------------------------------
create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  email       text not null,
  role        text not null check (role in ('organizer', 'participant')),
  created_at  timestamptz not null default now()
);

-- Le rôle est fixé UNE fois, à l'inscription, depuis les métadonnées envoyées
-- par signUp(). Ensuite il ne vit que dans `profiles`, que personne ne peut
-- modifier (pas de policy UPDATE, pas de GRANT UPDATE). Les user_metadata
-- restent modifiables par l'utilisateur mais ne servent JAMAIS à autoriser.
create function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := coalesce(new.raw_user_meta_data ->> 'role', 'participant');
begin
  if v_role not in ('organizer', 'participant') then
    raise exception 'rôle invalide : %', v_role;
  end if;
  insert into public.profiles (id, email, role) values (new.id, new.email, v_role);
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- Rôle de l'utilisateur courant (utilisé par les policies).
create function public.my_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select role from public.profiles where id = auth.uid()
$$;

-- -----------------------------------------------------------------------------
-- Événements
-- -----------------------------------------------------------------------------
create table public.events (
  id            uuid primary key default gen_random_uuid(),
  organizer_id  uuid not null default auth.uid() references public.profiles (id),
  title         text not null check (length(title) between 1 and 200),
  starts_at     timestamptz not null,
  venue         text not null check (length(venue) between 1 and 200),
  capacity      integer not null check (capacity > 0),
  -- Places occupées (réservations pending non expirées + confirmed).
  -- Maintenu UNIQUEMENT par les fonctions de réservation, jamais par l'API.
  seats_taken   integer not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  -- Garde-fou ultime : même un bug applicatif ne peut pas survendre.
  constraint seats_within_capacity check (seats_taken between 0 and capacity)
);
create index events_starts_at_idx on public.events (starts_at);
create index events_organizer_idx on public.events (organizer_id);

-- -----------------------------------------------------------------------------
-- Canaux de vente (site de l'association + revendeurs partenaires)
-- -----------------------------------------------------------------------------
create table public.sales_channels (
  id            text primary key,              -- 'site', 'revendeur-a', ...
  name          text not null,
  is_reseller   boolean not null default false,
  api_key_hash  text unique                    -- sha256 hex de la clé API (jamais la clé)
);

-- -----------------------------------------------------------------------------
-- Réservations
-- -----------------------------------------------------------------------------
create table public.reservations (
  id            uuid primary key default gen_random_uuid(),
  event_id      uuid not null references public.events (id) on delete cascade,
  channel_id    text not null references public.sales_channels (id),
  -- Clé d'idempotence fournie par le client (site ou revendeur).
  request_id    text not null check (length(request_id) between 1 and 200),
  user_id       uuid references public.profiles (id),   -- null pour une vente revendeur
  buyer_email   text,
  status        text not null default 'pending'
                check (status in ('pending', 'confirmed', 'cancelled', 'expired')),
  expires_at    timestamptz not null default now() + interval '10 minutes',
  created_at    timestamptz not null default now(),
  confirmed_at  timestamptz,
  updated_at    timestamptz not null default now(),
  constraint site_needs_user check (channel_id <> 'site' or user_id is not null)
);

-- Pas de double vente : une même demande rejouée par un canal = une seule ligne.
create unique index reservations_idempotency_uq
  on public.reservations (channel_id, request_id);
-- Une seule place active par participant et par événement.
create unique index reservations_one_active_per_user_uq
  on public.reservations (event_id, user_id)
  where user_id is not null and status in ('pending', 'confirmed');
create index reservations_pending_expiry_idx
  on public.reservations (expires_at) where status = 'pending';
create index reservations_event_idx on public.reservations (event_id);
create index reservations_user_idx on public.reservations (user_id);

-- -----------------------------------------------------------------------------
-- Billets
-- -----------------------------------------------------------------------------
create table public.tickets (
  id              uuid primary key default gen_random_uuid(),
  -- UNIQUE : un même déclenchement reçu deux fois ne crée jamais deux billets.
  reservation_id  uuid not null unique references public.reservations (id) on delete cascade,
  holder_id       uuid references public.profiles (id),   -- null pour une vente revendeur
  status          text not null default 'generating'
                  check (status in ('generating', 'ready', 'cancelled')),
  qr_path         text,                                   -- chemin dans le bucket privé `tickets`
  attempts        integer not null default 0,             -- nb d'envois du webhook
  created_at      timestamptz not null default now(),
  ready_at        timestamptz
);
create index tickets_holder_idx on public.tickets (holder_id);

-- =============================================================================
-- Privilèges : on n'accorde que le strict nécessaire
-- =============================================================================
revoke all on public.profiles, public.events, public.sales_channels,
              public.reservations, public.tickets from anon, authenticated;

grant select on public.profiles to authenticated;
grant select on public.events to authenticated;
-- Les organisateurs ne peuvent écrire QUE les colonnes descriptives :
-- ni seats_taken, ni organizer_id (qui prend auth.uid() par défaut).
grant insert (title, starts_at, venue, capacity) on public.events to authenticated;
grant update (title, starts_at, venue, capacity) on public.events to authenticated;
grant select on public.sales_channels to authenticated;
grant select on public.reservations to authenticated;   -- écriture via fonctions uniquement
grant select on public.tickets to authenticated;        -- écriture via service_role uniquement

grant execute on function public.my_role() to authenticated;

-- =============================================================================
-- Row Level Security
-- =============================================================================
alter table public.profiles       enable row level security;
alter table public.events         enable row level security;
alter table public.sales_channels enable row level security;
alter table public.reservations   enable row level security;
alter table public.tickets        enable row level security;

-- profiles : chacun ne voit que son propre profil. Aucune policy UPDATE/INSERT.
create policy "profil : lecture du sien"
  on public.profiles for select to authenticated
  using (id = (select auth.uid()));

-- events : tout utilisateur connecté voit les événements (catalogue public).
create policy "events : lecture par tout utilisateur connecté"
  on public.events for select to authenticated
  using (true);

create policy "events : création par un organisateur, pour lui-même"
  on public.events for insert to authenticated
  with check (organizer_id = (select auth.uid()) and (select public.my_role()) = 'organizer');

create policy "events : modification de ses propres événements"
  on public.events for update to authenticated
  using (organizer_id = (select auth.uid()) and (select public.my_role()) = 'organizer')
  with check (organizer_id = (select auth.uid()));

-- sales_channels : seuls les organisateurs voient la liste (sans intérêt pour
-- les participants). Le hash de clé n'est pas un secret exploitable, mais on
-- ne l'expose pas : colonne non accordée.
revoke select on public.sales_channels from authenticated;
grant select (id, name, is_reseller) on public.sales_channels to authenticated;
create policy "canaux : lecture par les organisateurs"
  on public.sales_channels for select to authenticated
  using ((select public.my_role()) = 'organizer');

-- reservations : le participant voit les siennes ; l'organisateur voit toutes
-- celles de SES événements (tous canaux confondus), et seulement celles-là.
create policy "réservations : le participant voit les siennes"
  on public.reservations for select to authenticated
  using (user_id = (select auth.uid()));

create policy "réservations : l'organisateur voit celles de ses événements"
  on public.reservations for select to authenticated
  using (exists (
    select 1 from public.events e
    where e.id = reservations.event_id and e.organizer_id = (select auth.uid())
  ));

-- tickets : uniquement le titulaire.
create policy "billets : seul le titulaire les voit"
  on public.tickets for select to authenticated
  using (holder_id = (select auth.uid()));

-- =============================================================================
-- Vue : ventes par canal (pour l'organisateur). security_invoker => la RLS de
-- l'appelant s'applique : un organisateur ne voit que ses événements.
-- =============================================================================
create view public.event_sales_by_channel
with (security_invoker = true) as
select r.event_id,
       r.channel_id,
       count(*) filter (where r.status = 'confirmed')                         as confirmed,
       count(*) filter (where r.status = 'pending' and r.expires_at > now())  as pending,
       count(*) filter (where r.status = 'cancelled')                         as cancelled,
       count(*) filter (where r.status = 'expired'
                          or (r.status = 'pending' and r.expires_at <= now())) as expired
from public.reservations r
group by r.event_id, r.channel_id;

revoke all on public.event_sales_by_channel from anon, authenticated;
grant select on public.event_sales_by_channel to authenticated;

-- updated_at automatique
create function private.touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end; $$;

create trigger events_touch before update on public.events
  for each row execute function private.touch_updated_at();
create trigger reservations_touch before update on public.reservations
  for each row execute function private.touch_updated_at();
