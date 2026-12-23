-- Takes back 20261222150000_hosting_worker_heartbeat.sql: Dev's check goes back to checking only (what 20261222110000 made).
do $do$ begin
  if to_regclass('private.hosting_workers') is not null and to_regprocedure('private.cloud_worker_check(text)') is not null
     and position('hosting_worker_id' in pg_get_functiondef('private.cloud_worker_check(text)'::regprocedure)) > 0 then
    execute $f$
      create or replace function private.cloud_worker_check(p_worker text) returns void
      language plpgsql stable security definer set search_path = '' as $b$
      declare
        w text := private.hosting_worker_id();
      begin
        if w is not null and w is distinct from p_worker then raise exception 'worker_not_allowed' using errcode = '42501'; end if;
      end $b$
    $f$;
    execute 'revoke all on function private.cloud_worker_check(text) from public, anon, authenticated';
  end if;
end $do$;
