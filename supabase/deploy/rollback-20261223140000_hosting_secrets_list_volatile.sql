-- Takes back 20261223140000_hosting_secrets_list_volatile.sql: the function is marked STABLE again, as 20261222120000 made it. The names of a project's secrets
-- can then not be listed before the project was hosted once.
alter function public.hosting_secrets_list(text, uuid) stable;
