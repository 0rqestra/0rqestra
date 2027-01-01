-- Takes back 20261231100000_hosting_overview: no overview, no names, no capacity reports. The names and the workers' last
-- words about their room are lost; nothing else refers to them. The app then reads the hosting tables as before.
-- hosting_report is put back as 20261223110000_project_deletion made it.
begin;

drop function if exists public.hosting_overview();
drop function if exists public.hosting_set_name(text, text, uuid);
drop function if exists public.hosting_capacity_report(text, jsonb);
drop table if exists private.hosting_capacity;
alter table public.hosted_projects drop constraint if exists hosted_projects_name_check;
alter table public.hosted_projects drop column if exists name;

create or replace function public.hosting_report(p_owner uuid, p_project text, p_status jsonb, p_url text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_status is null or jsonb_typeof(p_status) <> 'object' or pg_column_size(p_status) > 20000 then raise exception 'hosting_bad_status'; end if;
  perform 1 from public.hosted_projects h where h.owner_id = p_owner and h.project_id = p_project for key share;
  if not found then return; end if;
  insert into public.hosting_status (owner_id, project_id, status, url) values (p_owner, p_project, p_status, p_url)
  on conflict (owner_id, project_id) do update set status = excluded.status, url = excluded.url, updated_at = now();
end $$;

commit;
