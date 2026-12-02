-- Migration 020 : import des relevés Trade Republic et suivi des placements.
-- Additive et idempotente : peut être relancée sans risque. À exécuter dans le SQL Editor de Supabase.
--
-- 1. transactions.external_id : identifiant de la ligne dans le relevé de la banque (colonne
--    transaction_id du CSV Trade Republic). Il permet de réimporter le même fichier chaque mois
--    sans créer de doublon. Les opérations saisies à la main gardent external_id à null : en
--    Postgres, plusieurs null ne se gênent pas dans une contrainte d'unicité.
alter table transactions add column if not exists external_id text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'transactions_user_external_unique') then
    alter table transactions add constraint transactions_user_external_unique unique (user_id, external_id);
  end if;
end $$;

-- 2. Achats et ventes de titres (ETF, actions). Ce ne sont pas des dépenses : l'argent reste dans
--    le patrimoine, il change seulement de forme. Le solde du compte (somme des opérations) vaut
--    donc espèces + prix d'achat des titres ; la valeur de marché se calcule à part avec les cours.
create table if not exists investment_trades (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null references accounts(id) on delete cascade,
  external_id text not null,
  date date not null,
  isin text not null,
  name text not null,
  asset_class text,
  side text not null check (side in ('BUY', 'SELL')),
  shares numeric(20, 10) not null check (shares > 0),
  price numeric(20, 10) not null check (price >= 0),
  amount numeric(12, 2) not null check (amount >= 0), -- montant hors frais, toujours positif
  fee numeric(12, 2) not null default 0,
  created_at timestamptz not null default now(),
  unique (user_id, external_id)
);
create index if not exists investment_trades_user_idx on investment_trades (user_id, date);

alter table investment_trades enable row level security;
drop policy if exists "investment_trades_own" on investment_trades;
create policy "investment_trades_own" on investment_trades for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- 3. Cache des cours. Données de marché publiques, communes à tous (aucune donnée personnelle) :
--    le serveur les rafraîchit au plus toutes les 10 minutes. RLS activée sans politique : seul le
--    serveur (clé service_role) y accède.
create table if not exists security_quotes (
  isin text primary key,
  symbol text,
  price numeric(20, 6),
  currency text,
  fetched_at timestamptz not null default now()
);
alter table security_quotes enable row level security;
