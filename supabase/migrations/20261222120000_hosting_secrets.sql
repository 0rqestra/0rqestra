-- Project secrets for hosting (docs/hosting-dev-worker-och-arbetsrum.md): the environment variables a hosted project needs and must not keep in its
-- files. PROPOSAL, not applied anywhere. For both projects; each has its own Supabase Vault, so Dev's and Commercial's secrets never meet.
-- Philip approves it before it is applied (supabase/README.md).
--
--   public.hosting_secrets  one row per variable of a hosted project: its name, version and who changed it, and the id of the Vault secret that holds
--                           the value. The value is encrypted at rest by Supabase Vault and is never in this table, in a request, in the status the
--                           app reads, or in a log. No role can read the table directly (no grant): people list names through a function.
--   people                  the owner of a hosted project, or an editor of the shared project it belongs to, set, change and remove values.
--                           A value can be replaced but never read back: nothing returns it to a person.
--   the worker              a hosting worker gets the values of a project it has served (hosting_secrets_for_project), to give them to the
--                           project's container as environment, in memory, when it starts. They are never written to disk or to a log.
--
-- Names are plain environment names (A-Z, 0-9, _) and may not be ones that would change how the worker or the box behaves (PATH, NODE_OPTIONS,
-- LD_*, *_PROXY, NPM_CONFIG_*, ORQ_*, DOCKER_*, ...). Secrets are for the running project only; build-time secrets are not supported.

create table if not exists public.hosting_secrets (
  owner_id uuid not null,
  project_id text not null,
  name text not null,
  scope text not null default 'runtime' check (scope = 'runtime'),
  vault_id uuid not null,
  version integer not null default 1,
  created_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, project_id, name),
  foreign key (owner_id, project_id) references public.hosted_projects (owner_id, project_id) on delete cascade
);
create index if not exists hosting_secrets_created_by on public.hosting_secrets (created_by);
create index if not exists hosting_secrets_updated_by on public.hosting_secrets (updated_by);
alter table public.hosting_secrets enable row level security;
revoke all on public.hosting_secrets from public, anon, authenticated;

-- The Vault secret goes when its row goes, however the row went (a person removed it, or the hosted project was deleted).
create or replace function private.hosting_secret_forget() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets where id = old.vault_id;
  return old;
end $$;
revoke all on function private.hosting_secret_forget() from public, anon, authenticated;
drop trigger if exists hosting_secrets_forget on public.hosting_secrets;
create trigger hosting_secrets_forget after delete on public.hosting_secrets for each row execute function private.hosting_secret_forget();

alter table public.hosting_audit drop constraint if exists hosting_audit_event_check;
alter table public.hosting_audit add constraint hosting_audit_event_check
  check (event in ('access_changed', 'link_created', 'link_revoked', 'links_revoked_all', 'shared_request', 'secret_set', 'secret_removed'));

-- A name that is a plain variable name and not one that changes how the worker or the box behaves.
create or replace function private.hosting_secret_name_ok(p_name text) returns boolean
language sql immutable set search_path = '' as $$
  select p_name ~ '^[A-Z][A-Z0-9_]{0,63}$'
    and p_name !~ '^(PATH|HOME|USER|SHELL|PWD|TMPDIR|TEMP|TMP|PORT|HOST|HOSTNAME|IFS|LANG|TZ|NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|REQUESTS_CA_BUNDLE|PYTHONPATH|PYTHONHOME|PYTHONSTARTUP|RUBYOPT|RUBYLIB|PERL5LIB|PERL5OPT|JAVA_TOOL_OPTIONS|BASH_ENV|ENV|GCONV_PATH)$'
    and p_name !~ '^(ORQ_|LD_|DOCKER_|NPM_CONFIG_|YARN_|PNPM_|BASH_FUNC_|DYLD_)';
$$;
revoke all on function private.hosting_secret_name_ok(text) from public, anon, authenticated;

-- Who is allowed to change this project's secrets, and which hosted project it is: the owner of a private one, or an editor of the shared
-- project it belongs to. The first call for a project makes the (private, or shared) hosted project, the same way a first request does.
create or replace function private.hosting_secret_target(p_project text, p_shared uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  h record;
begin
  if me is null then raise exception 'not_signed_in'; end if;
  if p_project is null or p_project !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'hosting_bad_project'; end if;
  if p_shared is null then
    insert into public.hosted_projects (owner_id, project_id) values (me, p_project) on conflict (owner_id, project_id) do nothing;
    if not exists (select 1 from public.hosted_projects where owner_id = me and project_id = p_project) then raise exception 'hosting_not_allowed'; end if;
    return me;
  end if;
  perform private.require_editor(p_shared);
  if p_project !~ ('^' || p_shared::text || '-[0-9a-f]{16}$') then raise exception 'hosting_bad_project'; end if;
  select owner_id into h from public.hosted_projects where project_id = p_project and shared_project_id = p_shared and access = 'shared';
  if not found then
    insert into public.hosted_projects (owner_id, project_id, access, shared_project_id) values (me, p_project, 'shared', p_shared) on conflict do nothing;
    select owner_id into h from public.hosted_projects where project_id = p_project and shared_project_id = p_shared and access = 'shared';
    if not found then raise exception 'hosting_not_allowed'; end if;
  end if;
  return h.owner_id;
end $$;
revoke all on function private.hosting_secret_target(text, uuid) from public, anon, authenticated;

-- Sets or replaces one variable. The value is stored in Vault and never answered back.
create or replace function public.hosting_secret_set(p_project text, p_name text, p_value text, p_shared uuid default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  owner uuid := private.hosting_secret_target(p_project, p_shared);
  r public.hosting_secrets%rowtype;
  vid uuid;
begin
  if not private.hosting_secret_name_ok(p_name) then raise exception 'hosting_secret_bad_name'; end if;
  if p_value is null or p_value = '' or octet_length(p_value) > 8192 then raise exception 'hosting_secret_bad_value'; end if;
  select * into r from public.hosting_secrets where owner_id = owner and project_id = p_project and name = p_name for update;
  if found then
    perform vault.update_secret(r.vault_id, p_value);
    update public.hosting_secrets set version = version + 1, updated_by = me, updated_at = now() where owner_id = owner and project_id = p_project and name = p_name returning * into r;
  else
    if (select count(*) from public.hosting_secrets where owner_id = owner and project_id = p_project) >= 50 then raise exception 'hosting_secret_too_many'; end if;
    vid := vault.create_secret(p_value, 'hosting/' || owner::text || '/' || p_project || '/' || p_name, 'Hosting secret ' || p_name);
    insert into public.hosting_secrets (owner_id, project_id, name, vault_id, created_by, updated_by) values (owner, p_project, p_name, vid, me, me) returning * into r;
  end if;
  insert into public.hosting_audit (owner_id, project_id, actor, event, detail) values (owner, p_project, me, 'secret_set', jsonb_build_object('name', p_name, 'version', r.version));
  return jsonb_build_object('name', r.name, 'version', r.version, 'scope', r.scope);
end $$;

create or replace function public.hosting_secret_delete(p_project text, p_name text, p_shared uuid default null)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  owner uuid := private.hosting_secret_target(p_project, p_shared);
begin
  delete from public.hosting_secrets where owner_id = owner and project_id = p_project and name = p_name;
  if not found then return false; end if;
  insert into public.hosting_audit (owner_id, project_id, actor, event, detail) values (owner, p_project, me, 'secret_removed', jsonb_build_object('name', p_name));
  return true;
end $$;

-- The names, never the values: who may change them may see which exist.
create or replace function public.hosting_secrets_list(p_project text, p_shared uuid default null)
returns table (name text, scope text, version integer, updated_by uuid, updated_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  owner uuid := private.hosting_secret_target(p_project, p_shared);
begin
  return query select s.name, s.scope, s.version, s.updated_by, s.updated_at from public.hosting_secrets s where s.owner_id = owner and s.project_id = p_project order by s.name;
end $$;

-- For the hosting worker: the values of a project it has served (a request of its own for it, running or done), to give to the project's
-- container. Nothing else reads a value. A worker that has never served the project gets nothing.
create or replace function public.hosting_secrets_for_project(p_worker text, p_owner uuid, p_project text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  out jsonb := '{}'::jsonb;
begin
  if p_worker is null or p_worker !~ '^[A-Za-z0-9_.-]{1,64}$' or p_project is null or p_project !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'hosting_bad_claim'; end if;
  if to_regprocedure('private.cloud_worker_check(text)') is not null then execute 'select private.cloud_worker_check($1)' using p_worker; end if;
  if not exists (select 1 from public.hosting_requests r where r.owner_id = p_owner and r.project_id = p_project and r.worker = p_worker and r.status in ('running', 'done')) then
    raise exception 'hosting_no_such_project';
  end if;
  select coalesce(jsonb_object_agg(s.name, d.decrypted_secret), '{}'::jsonb) into out
  from public.hosting_secrets s join vault.decrypted_secrets d on d.id = s.vault_id
  where s.owner_id = p_owner and s.project_id = p_project;
  return jsonb_build_object('runtime', out);
end $$;

revoke all on function public.hosting_secret_set(text, text, text, uuid), public.hosting_secret_delete(text, text, uuid), public.hosting_secrets_list(text, uuid),
  public.hosting_secrets_for_project(text, uuid, text) from public, anon, authenticated;
grant execute on function public.hosting_secret_set(text, text, text, uuid), public.hosting_secret_delete(text, text, uuid), public.hosting_secrets_list(text, uuid) to authenticated;
grant execute on function public.hosting_secrets_for_project(text, uuid, text) to service_role;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'hosting_worker') then grant execute on function public.hosting_secrets_for_project(text, uuid, text) to hosting_worker; end if;
  if exists (select 1 from pg_roles where rolname = 'cloud_worker') then grant execute on function public.hosting_secrets_for_project(text, uuid, text) to cloud_worker; end if;
end $$;
