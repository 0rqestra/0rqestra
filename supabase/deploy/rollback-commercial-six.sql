-- Återställning av de sex Commercial-migreringarna (20261211120000–20261216100000) för pcvfhmoedimxzpvsybkh.
-- Genererad från en lokal databas i Commercials ordning och provad av
-- supabase/tests/local/commercial-six-rollback.local.mjs. Ändra inte utan att köra testet.
--
-- Används bara om något går fel efter att de sex blocken är körda och en återställning från säkerhetskopian inte
-- passar (en återställning från kopian tar också bort allt annat som har hänt sedan kopian togs).
--
-- FÖRE KÖRNINGEN, i Supabase Dashboard → Authentication → Hooks:
--   1. stäng av "Customize Access Token (JWT) Claims" om den pekar på public.cloud_access_token_hook;
--   2. stäng av "Before User Created" om den pekar på public.hook_before_user_created.
--   Annars misslyckas inloggning och registrering när funktionerna är borta.
--
-- Vad den gör: tar bort allt som de sex lade till (tabeller, funktioner, policyer, kolumner, workerns roll och
-- rättigheter, Max- och Business-planerna om inget konto använder dem) och återställer tre ändrade funktioner till
-- sina tidigare versioner. Raderna i de nya tabellerna (synk, betalningar, molnkörningar, adminlogg) försvinner.
-- Trafikskyddet (20261217100000) och allt som fanns före rörs inte. Allt är en transaktion: allt eller inget.
begin;

-- Stoppar om ett konto använder en plan som bara de sex lade till (då behöver kontot flyttas först).
do $$ begin
  if exists (select 1 from public.billing_accounts where plan in ('max', 'business')) then
    raise exception 'Ett konto har planen max eller business. Flytta det till free, pro eller team först.';
  end if;
end $$;

-- Lagring: workerns policyer och rättigheter. Bucketen cloud-projects tas bort bara om den är tom.
drop policy if exists "People read their own cloud project files" on storage.objects;
drop policy if exists "Cloud workers keep project files" on storage.objects;
delete from storage.buckets b where b.id = 'cloud-projects' and not exists (select 1 from storage.objects o where o.bucket_id = b.id);

-- Funktioner som de sex lade till.
drop function if exists private.billing_allowed(p_user uuid);
drop function if exists private.billing_credit(p_user uuid, p_kind text, p_micros bigint, p_source text, p_source_id text);
drop function if exists private.billing_ledger(p_user uuid, p_kind text, p_micros bigint, p_source text, p_source_id text);
drop function if exists private.billing_paid(p_user uuid);
drop function if exists private.billing_renew_yearly(p_user uuid);
drop function if exists private.cloud_measure(p_usage jsonb, p_key text);
drop function if exists private.cloud_operator();
drop function if exists private.cloud_run_ai_used(p_run uuid);
drop function if exists private.cloud_run_answer(p_run uuid, p_worker text, p_approval uuid, p_give_up boolean);
drop function if exists private.cloud_run_ask(p_run uuid, p_worker text, p_kind text, p_agent text, p_title text, p_detail text);
drop function if exists private.cloud_run_claim(p_worker text, p_lease_seconds integer);
drop function if exists private.cloud_run_event(p_run uuid, p_worker text, p_kind text, p_data jsonb);
drop function if exists private.cloud_run_finish(p_run uuid, p_worker text, p_status text, p_summary text, p_result jsonb);
drop function if exists private.cloud_run_heartbeat(p_run uuid, p_worker text, p_lease_seconds integer);
drop function if exists private.cloud_run_save(p_run uuid, p_worker text, p_journal jsonb);
drop function if exists private.cloud_run_token(p_run uuid, p_worker text, p_seconds integer);
drop function if exists private.cloud_worker_check(p_worker text);
drop function if exists private.cloud_worker_id();
drop function if exists private.cloud_worker_may(p_name text);
drop function if exists private.email_key(p_email text);
drop function if exists private.free_claim(p_user uuid);
drop function if exists private.gateway_reserve(p_user uuid, p_provider text, p_model text, p_project text, p_micros bigint, p_provider_micros bigint, p_agent text, p_task text, p_run uuid, p_run_cap bigint);
drop function if exists private.require_admin();
drop function if exists private.sync_limit(p_name text);
drop function if exists private.token_hash(p_token text);
drop function if exists public.admin_block_domain(p_domain text);
drop function if exists public.admin_cloud_costs(p_days integer);
drop function if exists public.admin_cloud_kill(p_reason text);
drop function if exists public.admin_cloud_resume();
drop function if exists public.admin_cloud_status();
drop function if exists public.admin_cloud_worker_register(p_worker text, p_email text, p_days integer);
drop function if exists public.admin_cloud_worker_revoke(p_worker text, p_reason text);
drop function if exists public.admin_hold_free(p_user uuid, p_hold boolean);
drop function if exists public.admin_overview(p_days integer);
drop function if exists public.admin_set_tester(p_user uuid, p_on boolean);
drop function if exists public.admin_user(p_user uuid);
drop function if exists public.admin_users(p_search text, p_limit integer, p_offset integer);
drop function if exists public.billing_customer(p_user uuid, p_customer text, p_mode text);
drop function if exists public.billing_event_begin(p_id text, p_type text);
drop function if exists public.billing_event_end(p_id text, p_error text);
drop function if exists public.billing_invoice_paid(p_user uuid, p_invoice text, p_plan text, p_period_start bigint);
drop function if exists public.billing_is_tester(p_user uuid);
drop function if exists public.billing_record_payment(p_user uuid, p_payment jsonb);
drop function if exists public.billing_refund(p_user uuid, p_refund text, p_plan text, p_share numeric);
drop function if exists public.billing_set_plan_config(p_plan text, p_config jsonb);
drop function if exists public.billing_sync_subscription(p_user uuid, p_sub jsonb);
drop function if exists public.billing_user_for_customer(p_customer text);
drop function if exists public.cloud_access_token_hook(event jsonb);
drop function if exists public.cloud_approval_answer(p_approval uuid, p_allow boolean);
drop function if exists public.cloud_run_answer(p_run uuid, p_worker text, p_approval uuid, p_give_up boolean);
drop function if exists public.cloud_run_ask(p_run uuid, p_worker text, p_kind text, p_agent text, p_title text, p_detail text);
drop function if exists public.cloud_run_claim(p_worker text, p_lease_seconds integer);
drop function if exists public.cloud_run_event(p_run uuid, p_worker text, p_kind text, p_data jsonb);
drop function if exists public.cloud_run_finish(p_run uuid, p_worker text, p_status text, p_summary text, p_result jsonb);
drop function if exists public.cloud_run_heartbeat(p_run uuid, p_worker text, p_lease_seconds integer);
drop function if exists public.cloud_run_save(p_run uuid, p_worker text, p_journal jsonb);
drop function if exists public.cloud_run_start(p_project text, p_goal text, p_budget_micros bigint, p_preapproved text[], p_repo text, p_limits jsonb);
drop function if exists public.cloud_run_stop(p_run uuid);
drop function if exists public.cloud_run_token(p_run uuid, p_worker text, p_seconds integer);
drop function if exists public.gateway_run_token(p_token text);
drop function if exists public.hook_before_user_created(event jsonb);
drop function if exists public.public_plans();
drop function if exists public.sync_pull(p_since bigint, p_after text, p_limit integer);
drop function if exists public.sync_push(p_changes jsonb, p_seen bigint);

-- Tabeller som de sex lade till (med sina policyer, index och sekvenser).
drop table if exists private.admin_log,
  private.admins,
  private.blocked_email_domains,
  private.cloud_run_tokens,
  private.cloud_settings,
  private.cloud_workers,
  public.billing_customers,
  public.billing_payments,
  public.billing_subscriptions,
  public.billing_testers,
  public.cloud_approvals,
  public.cloud_run_costs,
  public.cloud_run_events,
  public.cloud_runs,
  public.credit_ledger,
  public.free_credit_claims,
  public.stripe_events,
  public.sync_items,
  public.sync_state;

-- Kolumner och planer som de sex lade till i befintliga tabeller.
delete from public.billing_plans where id in ('max', 'business');
update public.billing_plans set sort = 3 where id = 'team';
alter table public.billing_plans drop constraint if exists billing_plans_id_check;
alter table public.billing_plans add constraint billing_plans_id_check CHECK ((id = ANY (ARRAY['free'::text, 'pro'::text, 'team'::text])));
alter table public.billing_plans drop column if exists price_month_cents, drop column if exists price_year_cents, drop column if exists currency, drop column if exists stripe_price_month, drop column if exists stripe_price_year, drop column if exists available;
alter table public.billing_accounts drop column if exists free_hold;
alter table public.gateway_limits drop column if exists free_claims_per_day, drop column if exists prices_final;

-- Tre funktioner som de sex ändrade: tillbaka till versionerna från före.
drop function if exists public.gateway_account(uuid);
CREATE OR REPLACE FUNCTION public.gateway_account(p_user uuid)
 RETURNS billing_accounts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a public.billing_accounts;
  stale uuid;
begin
  insert into public.billing_accounts (user_id, balance_micros)
    select p_user, p.monthly_micros from public.billing_plans p where p.id = 'free'
    on conflict (user_id) do nothing;
  select * into a from public.billing_accounts where user_id = p_user for update;
  for stale in select id from public.gateway_holds
      where user_id = p_user and settled_at is null and created_at < now() - interval '15 minutes' order by created_at loop
    perform public.gateway_close_hold(stale, 'expired', 0, 0, 0, 0, 0, 0, true, null);
  end loop;
  if a.period_start < date_trunc('month', now()) then
    update public.billing_accounts b
      set balance_micros = p.monthly_micros, spent_micros = 0, period_start = date_trunc('month', now()), updated_at = now()
      from public.billing_plans p
      where b.user_id = p_user and p.id = b.plan;
  end if;
  select * into a from public.billing_accounts where user_id = p_user;
  return a;
end $function$;
revoke all on function public.gateway_account(uuid) from public, anon, authenticated, service_role;
drop function if exists public.gateway_reserve(uuid,text,text,text,bigint,bigint,text,text,uuid,bigint);
CREATE OR REPLACE FUNCTION public.gateway_reserve(p_user uuid, p_provider text, p_model text, p_project text, p_micros bigint, p_provider_micros bigint, p_agent text DEFAULT NULL::text, p_task text DEFAULT NULL::text, p_run uuid DEFAULT NULL::uuid, p_run_cap bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a public.billing_accounts;
  p public.billing_plans;
  l public.gateway_limits;
  s public.gateway_spend;
  pb uuid;
  b public.project_ai_budgets;
  hold uuid;
  refuse text;
  run_used bigint;
begin
  if p_micros is null or p_micros < 0 or p_micros > 1000000000 or p_provider_micros is null or p_provider_micros < 0 or p_provider_micros > p_micros then
    raise exception 'invalid_amount' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user and u.email_confirmed_at is not null) then
    return jsonb_build_object('ok', false, 'reason', 'unconfirmed');
  end if;
  a := public.gateway_account(p_user);                                   -- lock step 1
  select * into p from public.billing_plans where id = a.plan;
  if (select count(*) from public.gateway_holds where user_id = p_user and created_at > now() - interval '1 minute') >= p.requests_per_minute then
    refuse := 'rate_limited';
  elsif (select count(*) from public.gateway_holds where user_id = p_user and settled_at is null) >= p.max_open_requests then
    refuse := 'too_many_open';
  elsif a.balance_micros < p_micros then
    refuse := 'no_credits';
  elsif a.budget_micros is not null and a.spent_micros + p_micros > a.budget_micros then
    refuse := 'budget';
  end if;
  if refuse is null and p_run is not null and p_run_cap is not null then
    select coalesce(sum(case when h.settled_at is null then h.held_micros else coalesce(u.charged_micros, 0) end), 0) into run_used
      from public.gateway_holds h left join public.ai_usage u on u.hold_id = h.id
      where h.user_id = p_user and h.run_id = p_run;
    if run_used + p_micros > p_run_cap then refuse := 'run_budget'; end if;
  end if;
  if refuse is null then
    pb := public.gateway_project_budget(p_user, p_project);
    if pb is not null then
      b := public.gateway_lock_project_budget(pb);                       -- lock step 1b
      if b.spent_micros + p_micros > b.budget_micros then refuse := 'project_budget'; end if;
    end if;
  end if;
  if refuse is null then
    s := public.gateway_spend_row(a.period_start);                       -- lock step 2
    select * into l from public.gateway_limits;
    if p_provider_micros > 0 and l.monthly_cap_micros is not null and s.provider_micros + p_provider_micros > l.monthly_cap_micros then
      refuse := 'service_cap';
    elsif p_provider_micros > 0 and a.plan = 'free' and s.free_micros + p_provider_micros > l.free_cap_micros then
      refuse := 'free_cap';
    end if;
  end if;
  if refuse is not null then
    return jsonb_build_object('ok', false, 'reason', refuse, 'balance_micros', a.balance_micros, 'plan', a.plan);
  end if;
  update public.gateway_spend
    set provider_micros = provider_micros + p_provider_micros,
        free_micros = free_micros + case when a.plan = 'free' then p_provider_micros else 0 end
    where period = a.period_start::date;
  if pb is not null then
    update public.project_ai_budgets set spent_micros = spent_micros + p_micros, updated_at = now() where project_id = pb;
  end if;
  insert into public.gateway_holds (user_id, plan, provider, model, project_id, held_micros, held_provider_micros, period_start, agent, task, project_budget, run_id)
    values (p_user, a.plan, p_provider, p_model, p_project, p_micros, p_provider_micros, a.period_start,
      case when p_agent ~ '^[A-Za-z0-9 ._-]{1,60}$' then p_agent end, case when p_task ~ '^[A-Za-z0-9._:-]{1,80}$' then p_task end,
      -- Only a budget of the same month: a project budget's month starts with the account's.
      case when pb is not null and b.period_start = a.period_start then pb end,
      case when p_run_cap is not null then p_run end)
    returning id into hold;                                              -- lock step 3 (a new row)
  update public.billing_accounts
    set balance_micros = balance_micros - p_micros, spent_micros = spent_micros + p_micros, updated_at = now()
    where user_id = p_user;
  return jsonb_build_object('ok', true, 'hold_id', hold, 'balance_micros', a.balance_micros - p_micros, 'plan', a.plan);
end $function$;
revoke all on function public.gateway_reserve(uuid,text,text,text,bigint,bigint,text,text,uuid,bigint) from public, anon, authenticated, service_role;
grant execute on function public.gateway_reserve(uuid,text,text,text,bigint,bigint,text,text,uuid,bigint) to service_role;
drop function if exists public.my_ai_billing();
CREATE OR REPLACE FUNCTION public.my_ai_billing()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me uuid := auth.uid();
  a public.billing_accounts;
  plan_micros bigint;
  per_model jsonb;
begin
  if me is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  a := public.gateway_account(me);
  select monthly_micros into plan_micros from public.billing_plans where id = a.plan;
  select coalesce(jsonb_agg(jsonb_build_object('provider', provider, 'model', model, 'requests', n, 'input_tokens', i, 'output_tokens', o, 'charged_micros', c) order by c desc), '[]'::jsonb)
    into per_model
    from (
      select provider, model, count(*) as n, sum(input_tokens + cache_read_tokens + cache_write_tokens) as i, sum(output_tokens) as o, sum(charged_micros) as c
      from public.ai_usage where user_id = me and created_at >= a.period_start and outcome in ('ok', 'cancelled')
      group by provider, model
    ) u;
  return jsonb_build_object('plan', a.plan, 'plan_micros', plan_micros, 'balance_micros', a.balance_micros, 'spent_micros', a.spent_micros,
    'budget_micros', a.budget_micros, 'period_start', a.period_start, 'payments_mode', a.payments_mode, 'models', per_model);
end $function$;
revoke all on function public.my_ai_billing() from public, anon, authenticated, service_role;
grant execute on function public.my_ai_billing() to authenticated;

-- Workerns roll och rättigheter.
revoke usage on schema public, private, storage from cloud_worker;
revoke all on storage.objects, storage.buckets from cloud_worker;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticator') and pg_has_role('authenticator', 'cloud_worker', 'member') then
    execute 'revoke cloud_worker from authenticator';
  end if;
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    execute 'revoke usage on schema private from supabase_auth_admin';
  end if;
end $$;
drop role if exists cloud_worker;

delete from supabase_migrations.schema_migrations
  where version in ('20261211120000', '20261212100000', '20261213100000', '20261214100000', '20261215100000', '20261216100000');

commit;
