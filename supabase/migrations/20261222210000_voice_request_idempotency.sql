-- Voice input: one durable identity per recording, so a retry never sends the audio to the provider twice (docs/diktering-idempotens.md).
-- COMMERCIAL ONLY (it builds on the AI gateway's holds and billing). Philip applies it, with Chrome, only after his own approval;
-- turn pg_cron on in Commercial first, so the recovery job below is scheduled. Merging this file applies nothing.
-- No audio is stored. Cached transcript replies are private and readable only through service-role RPCs.
create table private.voice_requests (
  user_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  owner uuid not null default gen_random_uuid(),
  hold_id uuid not null references public.gateway_holds(id),
  state text not null default 'reserved' check (state in ('reserved','sent','done','failed')),
  deadline timestamptz not null default now() + interval '2 minutes',
  cache_until timestamptz not null default now() + interval '24 hours',
  response jsonb,
  primary key(user_id, request_id)
);
alter table private.voice_requests enable row level security;
revoke all on private.voice_requests from public, anon, authenticated, service_role;

create function public.voice_request_begin(p_user uuid, p_id uuid, p_fingerprint text, p_model text,
  p_project text, p_micros bigint, p_provider_micros bigint, p_run uuid default null, p_run_cap bigint default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r private.voice_requests; h jsonb; s jsonb; answer jsonb; held bigint;
begin
  -- Same-account claims serialize before reserve. The account itself is locked next by gateway_reserve.
  perform pg_advisory_xact_lock(hashtext(p_user::text));
  -- Lock an existing account without the generic 15-minute hold expiry; voice recovery owns this hold.
  perform 1 from public.billing_accounts where user_id=p_user for update;
  select * into r from private.voice_requests where user_id=p_user and request_id=p_id for update;
  if found then
    if r.fingerprint <> p_fingerprint then return jsonb_build_object('state','conflict'); end if;
    if r.state in ('reserved','sent') and r.deadline < now() then
      -- The provider has a 60-second hard deadline. Never send an uncertain request again.
      select held_provider_micros into held from public.gateway_holds where id=r.hold_id;
      s := public.gateway_settle(r.hold_id, case when r.state='sent' then 'unknown' else 'cancelled' end,
        0,0,0,0,case when r.state='sent' then held else 0 end,0,true,null);
      answer := jsonb_build_object('status',502,'body',jsonb_build_object('error',jsonb_build_object(
        'code','transcribe_recovered','type','orqestra_error',
        'message','This recording could not be completed. Record it again.')));
      update private.voice_requests set state='failed',response=answer where user_id=p_user and request_id=p_id;
      return answer;
    end if;
    if r.cache_until < now() then
      -- Keep the small identity tombstone: deleting it would make an old Retry a new provider call.
      update private.voice_requests set response=null where user_id=p_user and request_id=p_id;
      return jsonb_build_object('status',410,'body',jsonb_build_object('error',jsonb_build_object(
        'code','transcribe_expired','type','orqestra_error','message','This recording has expired. Record it again.')));
    end if;
    return coalesce(r.response,jsonb_build_object('state','pending'));
  end if;
  h := public.gateway_reserve(p_user,'openai',p_model,p_project,p_micros,p_provider_micros,null,null,p_run,p_run_cap);
  if not coalesce((h->>'ok')::boolean,false) then return jsonb_build_object('state','refused','reason',h->>'reason'); end if;
  insert into private.voice_requests(user_id,request_id,fingerprint,hold_id)
    values(p_user,p_id,p_fingerprint,(h->>'hold_id')::uuid) returning * into r;
  return jsonb_build_object('state','claimed','owner',r.owner,'hold_id',r.hold_id);
end $$;

create function public.voice_request_sent(p_user uuid,p_id uuid,p_owner uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare changed integer;
begin
  update private.voice_requests set state='sent' where user_id=p_user and request_id=p_id
    and owner=p_owner and state='reserved' and deadline > now();
  get diagnostics changed = row_count;
  return jsonb_build_object('sent',changed=1);
end $$;

create function public.voice_request_finish(p_user uuid,p_id uuid,p_owner uuid,p_data jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r private.voice_requests; s jsonb; answer jsonb; u jsonb; i jsonb;
begin
  -- Lock order matches gateway_settle: account, then request/hold. Never lock a hold before its account.
  perform 1 from public.billing_accounts where user_id=p_user for update;
  select * into r from private.voice_requests where user_id=p_user and request_id=p_id for update;
  if not found or r.owner <> p_owner then raise exception 'request_not_owned' using errcode='42501'; end if;
  if r.response is not null then return r.response; end if;
  if r.state not in ('reserved','sent') or pg_column_size(p_data)>100000 then raise exception 'invalid_request_state'; end if;
  u:=p_data->'usage'; i:=p_data->'info';
  s:=public.gateway_settle(r.hold_id,p_data->>'outcome',(u->>'input')::integer,(u->>'output')::integer,
    (u->>'cacheRead')::integer,(u->>'cacheWrite')::integer,(p_data->>'providerCost')::bigint,
    (p_data->>'charged')::bigint,(i->>'estimated')::boolean,(i->>'status')::integer);
  if coalesce((s->>'settled')::boolean,false) then
    answer:=p_data->'reply';
    answer:=jsonb_set(answer,'{body}',(answer->'body') || jsonb_build_object('balance_micros',s->'balance_micros'));
  else
    answer:=jsonb_build_object('status',502,'body',jsonb_build_object('error',jsonb_build_object(
      'code','transcribe_recovered','type','orqestra_error','message','This recording ended before confirmation. Check your usage before recording again.')));
  end if;
  update private.voice_requests set state=case when (answer->>'status')::integer=200 then 'done' else 'failed' end,
    response=answer where user_id=p_user and request_id=p_id;
  return answer;
end $$;

-- Service maintenance, also usable after a worker/Edge process disappears. No client/audio is needed.
create function public.voice_request_recover() returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; account uuid; recovered integer := 0;
begin
  if not pg_try_advisory_xact_lock(756443,1) then return 0; end if;
  -- One account per transaction avoids retaining account A's project-budget locks while waiting for B.
  select user_id into account from private.voice_requests where state in ('reserved','sent') and deadline < now()
    order by deadline limit 1;
  for r in select user_id,request_id,fingerprint from private.voice_requests
    where user_id=account and state in ('reserved','sent') and deadline < now() order by deadline limit 100 loop
    perform public.voice_request_begin(r.user_id,r.request_id,r.fingerprint,null,null,0,0,null,null);
    recovered:=recovered+1;
  end loop;
  update private.voice_requests set response=null where (user_id,request_id) in
    (select user_id,request_id from private.voice_requests where cache_until < now() and response is not null limit 1000);
  return recovered;
end $$;

revoke all on function public.voice_request_begin(uuid,uuid,text,text,text,bigint,bigint,uuid,bigint),
  public.voice_request_sent(uuid,uuid,uuid),public.voice_request_finish(uuid,uuid,uuid,jsonb),public.voice_request_recover() from public,anon,authenticated;
grant execute on function public.voice_request_begin(uuid,uuid,text,text,text,bigint,bigint,uuid,bigint),
  public.voice_request_sent(uuid,uuid,uuid),public.voice_request_finish(uuid,uuid,uuid,jsonb),public.voice_request_recover() to service_role;

-- Activation prerequisite: verify the scheduled job in Commercial before enabling voice input.
-- Standalone local PostgreSQL has no pg_cron; tests call the exact maintenance RPC as the scheduler would.
do $$ begin
  if exists(select 1 from pg_extension where extname='pg_cron') then
    perform cron.schedule('orqestra-voice-recovery','* * * * *','select public.voice_request_recover();');
  else
    raise notice 'Voice must remain OFF: pg_cron recovery job is not installed';
  end if;
end $$;
