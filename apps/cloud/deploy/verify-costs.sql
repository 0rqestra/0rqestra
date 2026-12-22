-- After real cloud runs: read-only checks that every run was charged to the right person, once, within its budget.
-- Paste into the Commercial project's SQL editor. It changes nothing (one read-only transaction).
-- Each row is one finding; no rows from a check means it passed. Set the period in `since` below.
begin transaction read only;

with since as (select now() - interval '7 days' as t),
runs as (select r.* from public.cloud_runs r, since where r.created_at > since.t),
holds as (
  select h.run_id, h.user_id, h.settled_at, h.outcome, u.charged_micros, u.outcome as usage_outcome
  from public.gateway_holds h left join public.ai_usage u on u.hold_id = h.id
  where h.run_id in (select id from runs)
)
-- 1. Every AI call of a run was charged to the person who started the run, never someone else.
select 'charged to another account' as finding, h.run_id::text as run, h.user_id::text as detail
  from holds h join runs r on r.id = h.run_id where h.user_id <> r.user_id
union all
-- 2. A finished run's AI cost in its cost record is exactly what the gateway charged for it.
select 'cost record differs from the gateway', r.id::text,
       format('record %s, gateway %s', c.ai_micros, coalesce(sum(h.charged_micros), 0))
  from runs r join public.cloud_run_costs c on c.run_id = r.id left join holds h on h.run_id = r.id
  group by r.id, c.ai_micros having c.ai_micros <> coalesce(sum(h.charged_micros), 0)
union all
-- 3. No run was charged more than its budget.
select 'over its budget', r.id::text, format('charged %s, budget %s', sum(h.charged_micros), r.budget_micros)
  from runs r join holds h on h.run_id = r.id group by r.id, r.budget_micros having sum(h.charged_micros) > r.budget_micros
union all
-- 4. Nothing is still held for a run that has ended (a stopped, failed or resumed run leaves no open reservation).
select 'open reservation after the run ended', r.id::text, format('%s open', count(*))
  from runs r join holds h on h.run_id = r.id
  where r.status not in ('queued', 'running', 'waiting') and h.settled_at is null and r.finished_at < now() - interval '15 minutes'
  group by r.id
union all
-- 5. Calls that never answered were not charged (failed: nothing; unknown and expired: not charged to the person).
select 'charged for a call that did not answer', h.run_id::text, h.usage_outcome
  from holds h where h.usage_outcome in ('failed', 'unknown', 'expired') and coalesce(h.charged_micros, 0) > 0
union all
-- 6. Every ended run has exactly one cost record.
select 'ended without a cost record', r.id::text, r.status
  from runs r left join public.cloud_run_costs c on c.run_id = r.id
  where r.status in ('done', 'failed', 'stopped', 'limit', 'cancelled') and c.run_id is null and r.started_at is not null
union all
-- 7. The person's account went down by what was charged: spent this month covers every charge.
select 'account spent less than its charges', a.user_id::text, format('spent %s, charged %s', a.spent_micros, sum(u.charged_micros))
  from public.billing_accounts a join public.ai_usage u on u.user_id = a.user_id and u.created_at >= a.period_start
  group by a.user_id, a.spent_micros having a.spent_micros < sum(u.charged_micros);

-- What each run cost, for the report (no names or e-mail addresses).
select r.id, r.status, r.attempt, r.budget_micros, c.ai_micros, c.total_micros,
       (select count(*) from public.gateway_holds h where h.run_id = r.id) as ai_calls,
       left(r.goal, 60) as goal
  from public.cloud_runs r left join public.cloud_run_costs c on c.run_id = r.id
  where r.created_at > now() - interval '7 days' order by r.created_at;

rollback;
