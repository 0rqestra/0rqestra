-- Guest chat on orqestra.se: counters that cap what a visitor without an account may use (docs/gastlage-forslag.md).
-- COMMERCIAL ONLY. Philip applies it, with Chrome, only after his own approval. Merging this file applies nothing, and the
-- guest-chat Edge Function stays off until GUEST_CHAT_ENABLED=true is set.
-- Only counters are stored: no message text, no answer, no IP address. A guest is a random id, not a Supabase user.
-- The limits Philip approved on 22 December 2026 are the defaults below; they can be changed in private.guest_limits.

create table private.guest_limits (
  id boolean primary key default true check (id),
  messages_per_guest integer not null default 3 check (messages_per_guest between 0 and 50),
  tokens_per_guest integer not null default 6000 check (tokens_per_guest between 0 and 100000),
  messages_per_day integer not null default 500 check (messages_per_day between 0 and 100000)
);
insert into private.guest_limits default values;

create table private.guest_sessions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  messages integer not null default 0 check (messages >= 0),
  tokens integer not null default 0 check (tokens >= 0)
);
create index guest_sessions_created_at on private.guest_sessions(created_at);

-- All guests together, per UTC day.
create table private.guest_days (
  day date primary key,
  guests integer not null default 0 check (guests >= 0),
  messages integer not null default 0 check (messages >= 0)
);

alter table private.guest_limits enable row level security;
alter table private.guest_sessions enable row level security;
alter table private.guest_days enable row level security;
revoke all on private.guest_limits, private.guest_sessions, private.guest_days from public, anon, authenticated, service_role;

-- A new guest, after the Edge Function has checked Turnstile. Refused when the day's guest messages are used up.
create function public.guest_chat_start() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare lim private.guest_limits; d private.guest_days; g uuid;
begin
  select * into lim from private.guest_limits;
  -- Guests last a day; their counters are kept one more day, then removed.
  delete from private.guest_sessions where created_at < now() - interval '2 days';
  delete from private.guest_days where day < (now() at time zone 'utc')::date - 7;
  insert into private.guest_days(day) values ((now() at time zone 'utc')::date) on conflict (day) do nothing;
  select * into d from private.guest_days where day = (now() at time zone 'utc')::date for update;
  if d.messages >= lim.messages_per_day then return jsonb_build_object('ok', false, 'reason', 'guest_closed'); end if;
  insert into private.guest_sessions default values returning id into g;
  update private.guest_days set guests = guests + 1 where day = d.day;
  return jsonb_build_object('ok', true, 'guest', g, 'messages_left', lim.messages_per_guest);
end $$;

-- Before a message goes to the model: counts the message and reserves p_tokens (the prompt's estimate plus the answer's
-- maximum), so a guest can never pass the limits even if the answer is not settled.
create function public.guest_chat_reserve(p_guest uuid, p_tokens integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare lim private.guest_limits; s private.guest_sessions; d private.guest_days;
begin
  if p_guest is null or p_tokens is null or p_tokens < 1 or p_tokens > 100000 then
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;
  select * into lim from private.guest_limits;
  select * into s from private.guest_sessions where id = p_guest for update;
  if not found or s.created_at < now() - interval '1 day' then return jsonb_build_object('ok', false, 'reason', 'guest_expired'); end if;
  if s.messages >= lim.messages_per_guest or s.tokens + p_tokens > lim.tokens_per_guest then
    return jsonb_build_object('ok', false, 'reason', 'guest_limit');
  end if;
  insert into private.guest_days(day) values ((now() at time zone 'utc')::date) on conflict (day) do nothing;
  select * into d from private.guest_days where day = (now() at time zone 'utc')::date for update;
  if d.messages >= lim.messages_per_day then return jsonb_build_object('ok', false, 'reason', 'guest_closed'); end if;
  update private.guest_sessions set messages = messages + 1, tokens = tokens + p_tokens where id = p_guest;
  update private.guest_days set messages = messages + 1 where day = d.day;
  return jsonb_build_object('ok', true, 'messages_left', lim.messages_per_guest - s.messages - 1);
end $$;

-- After the answer: replaces the reservation with what was used. Never raises the count above what was reserved plus the
-- overrun the model reported, and never below zero. A failed call settles with p_used = 0 and gives the message back.
create function public.guest_chat_settle(p_guest uuid, p_reserved integer, p_used integer, p_failed boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_guest is null or p_reserved is null or p_used is null or p_reserved < 0 or p_used < 0 then return; end if;
  update private.guest_sessions
    set tokens = greatest(0, tokens - p_reserved + p_used),
        messages = case when p_failed then greatest(0, messages - 1) else messages end
    where id = p_guest;
  if p_failed then
    update private.guest_days set messages = greatest(0, messages - 1) where day = (now() at time zone 'utc')::date;
  end if;
end $$;

-- Only the Edge Function (service role) may call these. No one reads the tables directly.
revoke all on function public.guest_chat_start(), public.guest_chat_reserve(uuid, integer),
  public.guest_chat_settle(uuid, integer, integer, boolean) from public, anon, authenticated;
grant execute on function public.guest_chat_start(), public.guest_chat_reserve(uuid, integer),
  public.guest_chat_settle(uuid, integer, integer, boolean) to service_role;
