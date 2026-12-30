-- Rollback of 20261230120000_team_limit.sql: the limit is 20 teams again. Teams already made are kept; an account that
-- owns 20 or more cannot make another until it has fewer. Run it by hand, only in a project the migration was applied
-- to, with Philip's approval. It can be run twice, and the migration can be applied again afterwards.

create or replace function public.create_team(p_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_email text := private.current_email();
  v_name text := btrim(coalesce(p_name, ''));
  v_team uuid;
begin
  if char_length(v_name) < 1 or char_length(v_name) > 80 then
    raise exception 'invalid_team_name' using errcode = '22023';
  end if;
  if (select count(*) from public.teams t where t.owner_id = v_uid) >= 20 then
    raise exception 'too_many_teams' using errcode = '54000';
  end if;
  insert into public.teams (name, owner_id) values (v_name, v_uid) returning id into v_team;
  insert into public.team_members (team_id, user_id, role, email) values (v_team, v_uid, 'owner', v_email);
  return v_team;
end;
$$;
