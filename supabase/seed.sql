-- Canaux de vente. Les clés API des revendeurs ne sont PAS ici : leurs hash
-- sont posés par scripts/setup.sh à partir du fichier .env (non versionné).
insert into public.sales_channels (id, name, is_reseller) values
  ('site',        'Site de l''association', false),
  ('revendeur-a', 'Revendeur partenaire A', true),
  ('revendeur-b', 'Revendeur partenaire B', true)
on conflict (id) do nothing;
