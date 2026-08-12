-- RentCast response cache.
--
-- RentCast bills per API call, and a single ARV lookup fans out into a dozen
-- of them (radius step-ups across two endpoints). This table remembers the
-- raw responses so a repeated search costs nothing.
--
-- Entries are read back only while they are younger than CACHE_TTL_DAYS (see
-- app/lib/rentcastCache.mjs, currently 30) — that expiry lives in the app, not
-- in a database constraint, so it can be changed without a migration.
--
-- Run this in the Supabase SQL editor.

create extension if not exists "pgcrypto";

create table if not exists public.rentcast_cache (
  id            uuid primary key default gen_random_uuid(),
  -- Deterministic: endpoint + every query parameter, parameters sorted and
  -- the address lower-cased, e.g.
  --   properties?address=967 ridley rd, palmetto, ga, 30268&limit=50&radius=2
  -- so two identical searches always land on the same row.
  cache_key     text        not null unique,
  -- "properties" or "listings/sale". Redundant with cache_key, kept for
  -- eyeballing and filtering the table while debugging.
  endpoint      text        not null,
  -- The raw RentCast response, stored unmodified. NULL is meaningful: it is
  -- how a RentCast 404 ("no records found" — a normal result for a sparse
  -- market) is remembered, so we don't pay to rediscover an empty radius.
  response_data jsonb,
  created_at    timestamptz not null default now()
);

-- The TTL filter is `where cache_key = $1 and created_at >= $2`, so the
-- unique index on cache_key does the work; this one keeps housekeeping
-- ("delete everything older than X") cheap.
create index if not exists rentcast_cache_created_at_idx
  on public.rentcast_cache (created_at);

create index if not exists rentcast_cache_endpoint_idx
  on public.rentcast_cache (endpoint);

-- Only the server touches this table, and it does so with the service_role
-- key, which bypasses RLS. Enabling RLS without adding a policy therefore
-- leaves the server working and denies everything else — including anyone who
-- gets hold of the anon key.
alter table public.rentcast_cache enable row level security;
