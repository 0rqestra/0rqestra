-- Rollback of 20261222090000_area_shares.sql: removes the list of shares and what announces it. Every row (who shared what, and the notes) is deleted with the
-- table; export it first if anyone needs it. Files, areas, tasks and reservations are not touched. Run it by hand, only in a project the migration was applied to,
-- with Philip's approval. It can be run twice, and the migration can be applied again afterwards.

drop function if exists public.record_area_share(uuid, text, text, text[], integer, integer, integer, text, text, text, boolean, text[]);
drop table if exists public.area_shares;
drop function if exists private.share_paths_ok(text[]);
drop function if exists private.announce_area_share();
drop table if exists private.area_share_signal_state;
do $$ begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    execute $q$delete from supabase_migrations.schema_migrations where version = '20261222090000'$q$;
  end if;
end $$;
