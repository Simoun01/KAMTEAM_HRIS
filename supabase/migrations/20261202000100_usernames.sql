-- =====================================================================
-- 0006  Usernames
--
-- Sign-in asks for a username and a password. The email address stays on
-- the profile — it is how HR reaches the person, and it is still what
-- Supabase Auth authenticates against — but it is no longer typed into
-- the sign-in form. The server looks the username up and signs in with
-- the address it finds.
-- =====================================================================

alter table profiles add column if not exists username citext;

-- Existing accounts get the local part of their email, cleaned to the
-- allowed shape, with a number appended if two addresses collide.
do $$
declare
  account   record;
  base      text;
  candidate text;
  suffix    int;
begin
  for account in select id, email from profiles where username is null order by created_at loop
    base := lower(regexp_replace(split_part(account.email::text, '@', 1), '[^A-Za-z0-9._-]', '', 'g'));
    if base !~ '^[a-z0-9]' then base := 'user' || base; end if;
    base := left(base, 40);
    while length(base) < 3 loop base := base || '0'; end loop;

    candidate := base;
    suffix := 1;
    while exists (select 1 from profiles p where p.username = candidate) loop
      suffix := suffix + 1;
      candidate := left(base, 38) || suffix::text;
    end loop;

    update profiles set username = candidate where id = account.id;
  end loop;
end $$;

alter table profiles alter column username set not null;

-- Stored lower case so the regex below is unambiguous; citext makes the
-- uniqueness and every lookup case-insensitive regardless.
alter table profiles drop constraint if exists profiles_username_ck;
alter table profiles add constraint profiles_username_ck
  check (username::text ~ '^[a-z0-9][a-z0-9._-]{2,39}$');

create unique index if not exists profiles_username_key on profiles (username);

comment on column profiles.username is
  'What the person types at sign-in. Unique, case-insensitive, lower case.';
