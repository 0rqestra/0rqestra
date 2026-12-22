-- Dev hosting worker: a heartbeat (docs/hosting-dev-worker-registrering.md). APPLIED TO DEV (wlwspolislzdkdqukdfd) on 2026-12-22 at Edwin's instruction, who stated that Philip had approved it. Dev only.
--
-- 20261222110000 made the worker's registration table with a last_seen_at column, but nothing ever sets it, so there is no way to see that a Dev worker is
-- alive, or that it came back after a restart. Commercial's own check (private.cloud_worker_check, 20261216100000) does it on every call; Dev's did not.
-- This makes Dev's own check (the one 20261222110000 made, the one every hosting function calls first) mark the worker as seen, and only that one: where the
-- check is Commercial's (it does not call private.hosting_worker_id) or Dev's registration table is not there, nothing changes.
-- The worker polls every few seconds, so this is one small update of one row at about that rate.

do $do$ begin
  if to_regclass('private.hosting_workers') is not null and to_regprocedure('private.cloud_worker_check(text)') is not null
     and position('hosting_worker_id' in pg_get_functiondef('private.cloud_worker_check(text)'::regprocedure)) > 0 then
    execute $f$
      create or replace function private.cloud_worker_check(p_worker text) returns void
      language plpgsql volatile security definer set search_path = '' as $b$
      declare
        w text := private.hosting_worker_id();
      begin
        if w is not null and w is distinct from p_worker then raise exception 'worker_not_allowed' using errcode = '42501'; end if;
        -- Only a call made with the worker's own token counts as the worker being alive (never direct SQL), and only its own row.
        if w is not null then update private.hosting_workers set last_seen_at = now() where id = w; end if;
      end $b$
    $f$;
    execute 'revoke all on function private.cloud_worker_check(text) from public, anon, authenticated';
  end if;
end $do$;
