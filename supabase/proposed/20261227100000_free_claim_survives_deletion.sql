-- PROPOSAL, not applied anywhere. Commercial only, like the claims themselves (20261213100000_beta_guard.sql).
-- Test before anyone applies it:
--   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run supabase/functions/billing/free-claim-deletion.pg.test.ts
--
-- A deleted account keeps its address's free-credit claim (docs/konto-radering-plan.md). Until now the claim was
-- deleted with the account (on delete cascade), so the same address could sign up again and get Free's credits again,
-- although the comment on private.free_claim says the claim stays.

alter table public.free_credit_claims alter column user_id drop not null;
alter table public.free_credit_claims drop constraint if exists free_credit_claims_user_id_fkey;
alter table public.free_credit_claims add constraint free_credit_claims_user_id_fkey
  foreign key (user_id) references auth.users (id) on delete set null;

-- As before, except that an address claimed by a deleted account (no user any more) is a duplicate too.
create or replace function private.free_claim(p_user uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  u record;
  k text;
  owner uuid;
  per_day integer;
begin
  select id, email, email_confirmed_at into u from auth.users where id = p_user;
  if not found then return 'unconfirmed'; end if;
  if exists (select 1 from public.free_credit_claims where user_id = p_user) then return null; end if;
  if u.email_confirmed_at is null then return 'unconfirmed'; end if;
  if exists (select 1 from private.blocked_email_domains where domain = lower(split_part(u.email, '@', 2))) then return 'blocked_domain'; end if;
  k := private.email_key(u.email);
  if exists (select 1 from public.free_credit_claims where email_key = k) then return 'duplicate'; end if;
  -- One at a time, so the day's count holds when many accounts are made at once.
  perform pg_advisory_xact_lock(hashtext('orqestra.free_claims'));
  select free_claims_per_day into per_day from public.gateway_limits;
  if (select count(*) from public.free_credit_claims where claimed_at > now() - interval '1 day') >= coalesce(per_day, 0) then
    return 'daily_limit';
  end if;
  insert into public.free_credit_claims (email_key, user_id) values (k, p_user) on conflict do nothing;
  select user_id into owner from public.free_credit_claims where email_key = k;
  return case when owner = p_user then null else 'duplicate' end;
end $$;
