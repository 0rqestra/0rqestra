-- Takes back 20261222130000_hosting_logs.sql: the logs are only copies of what a worker saw, so nothing of anyone's work is lost. Run it BEFORE the
-- rollbacks of the migrations before it (reverse order); the Dev worker role rollback needs this one gone first, as it holds a grant on the function.
drop function if exists public.hosting_log_put(text, uuid, text, text, integer, boolean, jsonb);
drop table if exists public.hosting_logs;
