-- Rollback of 20261220180824_project_areas.sql: removes everything Areas added. Every area, hand-off note, decision and
-- interface note is deleted with the table; export them first if anyone wrote any. Files, tasks, reservations and the
-- register are not touched. Run it by hand, only in a project the migration was applied to, with Philip's approval.
-- It can be run twice, and the migration can be applied again afterwards.

drop function if exists public.update_project_area_notes(uuid, text, bigint, jsonb);
drop function if exists public.delete_project_area(uuid, text);
drop function if exists public.upsert_project_areas(uuid, jsonb);
drop table if exists public.project_areas;
drop function if exists private.announce_area_change();
drop function if exists private.area_write_ok(uuid, uuid);
drop table if exists private.area_signal_state;
drop table if exists private.area_write_counts;
drop function if exists private.area_text(text, integer, boolean);
do $$ begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    execute $q$delete from supabase_migrations.schema_migrations where version = '20261220180824'$q$;
  end if;
end $$;
