-- Gymbie: Gymbie op het Garmin-horloge (1.29.0)
-- Uitvoeren in Supabase → SQL Editor. Opnieuw uitvoeren kan geen kwaad.
-- Onderaan staat een zelftest die zichzelf terugdraait. Gaat daar iets mis, dan wordt niets van dit bestand bewaard.
-- LET OP: voer daarna altijd watch-live.sql en store.sql opnieuw uit. watch-live.sql vervangt watch_sync (samen trainen, 1.31.0),
-- store.sql vervangt watch_start, watch_confirm, watch_status en watch_revoke (koppelen voor iedereen, 1.34.0).
--
-- Werking:
--  1. Koppelen: het horloge vraagt een code van 6 cijfers (10 minuten geldig) en krijgt meteen een eigen sleutel.
--     Die sleutel doet niets totdat jij de code in Gymbie bevestigt terwijl je bent ingelogd. Van de sleutel wordt
--     alleen de SHA-256 bewaard. Eén horloge per account; opnieuw koppelen maakt de oude sleutel ongeldig.
--  2. Heen: Gymbie zet de workouts klaar (watch_plan_set) in kleine stukken, want een horloge kan geen grote
--     antwoorden aan. Het horloge haalt ze op met watch_sync en slaat over wat het al heeft (zelfde p_rev).
--  3. Terug: het horloge levert een afgeronde workout af met watch_sync. Elke workout heeft een eigen nummer (wid):
--     twee keer afleveren geeft nooit een dubbele. Gymbie leest het postvak, maakt er een gewone workout van en
--     meldt dat met watch_inbox_done. De regel blijft dan leeg staan, zodat opnieuw afleveren niets toevoegt.
--  - De sleutel kan alleen het klaargezette plan lezen en workouts afleveren, verder niets.
--  - Koppelen kan voorlopig alleen met een account in watch_testers.

create extension if not exists pgcrypto with schema extensions;

-- 1. Codes die op bevestiging wachten
create table if not exists public.watch_codes (
  code text primary key,
  key_hash text not null unique,
  expires_at timestamptz not null default now() + interval '10 minutes'
);

-- 2. Eén horloge per gebruiker, met het klaargezette plan
create table if not exists public.watch_links (
  user_id uuid primary key references auth.users (id) on delete cascade,
  key_hash text unique,
  paired_at timestamptz,
  last_seen timestamptz,
  rev text,
  days jsonb,
  pages jsonb,
  plan_at timestamptz,
  tries int not null default 0,
  tries_from timestamptz not null default now()
);

-- 3. Postvak met workouts van het horloge
create table if not exists public.watch_inbox (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  wid text not null,
  payload jsonb,
  created_at timestamptz not null default now(),
  done_at timestamptz,
  unique (user_id, wid)
);

-- 4. Wie mag koppelen
create table if not exists public.watch_testers (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);

-- Niemand kan rechtstreeks bij deze tabellen, alleen via de functies hieronder
alter table public.watch_codes enable row level security;
alter table public.watch_links enable row level security;
alter table public.watch_inbox enable row level security;
alter table public.watch_testers enable row level security;
revoke all on public.watch_codes from public, anon, authenticated;
revoke all on public.watch_links from public, anon, authenticated;
revoke all on public.watch_inbox from public, anon, authenticated;
revoke all on public.watch_testers from public, anon, authenticated;

-- 5. Horloge: nieuwe code en sleutel
-- Het versienummer wordt niet gebruikt; het zorgt dat het verzoek van het horloge nooit leeg is.
create or replace function public.watch_start(p_version int default 1) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  k text := encode(extensions.gen_random_bytes(24), 'hex');
  c text;
begin
  delete from public.watch_codes p where p.expires_at < now();
  if (select count(*) from public.watch_codes) >= 50 then
    return jsonb_build_object('state', 'busy');
  end if;
  for i in 1..10 loop
    c := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
    insert into public.watch_codes (code, key_hash)
      values (c, encode(extensions.digest(k, 'sha256'), 'hex'))
      on conflict do nothing;
    if found then
      return jsonb_build_object('state', 'waiting', 'code', c, 'key', k);
    end if;
  end loop;
  return jsonb_build_object('state', 'busy');
end $$;

-- 6. Horloge: workout afleveren (mag leeg zijn) en het plan ophalen, één stuk per keer
create or replace function public.watch_sync(p_key text, p_rev text default '', p_page int default 0, p_workout jsonb default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  h text := encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex');
  l public.watch_links%rowtype;
  w text;
  r jsonb;
  pg int := greatest(coalesce(p_page, 0), 0);
begin
  select * into l from public.watch_links x where x.key_hash = h;
  if not found then
    if exists (select 1 from public.watch_codes p where p.key_hash = h and p.expires_at > now()) then
      return jsonb_build_object('state', 'waiting');
    end if;
    return jsonb_build_object('state', 'unknown');
  end if;
  update public.watch_links x set last_seen = now() where x.user_id = l.user_id;
  r := jsonb_build_object('state', 'paired', 'rev', coalesce(l.rev, ''));

  if jsonb_typeof(p_workout) = 'object' then
    w := p_workout ->> 'id';
    if coalesce(w, '') !~ '^[A-Za-z0-9-]{4,40}$' or jsonb_typeof(p_workout -> 'x') is distinct from 'array'
       or octet_length(p_workout::text) > 40000 then
      return r || jsonb_build_object('error', 'workout');
    end if;
    if not exists (select 1 from public.watch_inbox b where b.user_id = l.user_id and b.wid = w) then
      if (select count(*) from public.watch_inbox b where b.user_id = l.user_id and b.done_at is null) >= 50 then
        return r || jsonb_build_object('error', 'full');
      end if;
      insert into public.watch_inbox (user_id, wid, payload) values (l.user_id, w, p_workout) on conflict do nothing;
    end if;
    return r || jsonb_build_object('saved', w);
  end if;

  if l.rev is null or l.rev = coalesce(p_rev, '') then
    return r || jsonb_build_object('n', 0);
  end if;
  r := r || jsonb_build_object('n', jsonb_array_length(l.pages), 'page', pg, 'w', coalesce(l.pages -> pg, '[]'::jsonb));
  if pg = 0 then r := r || jsonb_build_object('d', l.days); end if;
  return r;
end $$;

-- 7. Gymbie: code bevestigen (ingelogd). Hoogstens 10 pogingen per uur.
drop function if exists public.watch_confirm(text, boolean); -- uit store.sql
create or replace function public.watch_confirm(p_code text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  n int;
  h text;
begin
  if me is null then raise exception 'not logged in' using errcode = '28000'; end if;
  if not exists (select 1 from public.watch_testers x where x.user_id = me) then
    return jsonb_build_object('state', 'not_allowed');
  end if;
  insert into public.watch_links (user_id) values (me) on conflict do nothing;
  update public.watch_links b
    set tries = case when b.tries_from < now() - interval '1 hour' then 1 else b.tries + 1 end,
        tries_from = case when b.tries_from < now() - interval '1 hour' then now() else b.tries_from end
    where b.user_id = me
    returning b.tries into n;
  if n > 10 then return jsonb_build_object('state', 'too_often'); end if;

  delete from public.watch_codes p
    where p.code = regexp_replace(coalesce(p_code, ''), '\D', '', 'g') and p.expires_at > now()
    returning p.key_hash into h;
  if h is null then return jsonb_build_object('state', 'unknown_code'); end if;

  update public.watch_links b
    set key_hash = h, paired_at = now(), last_seen = null, rev = null, days = null, pages = null, plan_at = null, tries = 0
    where b.user_id = me;
  return jsonb_build_object('state', 'paired');
end $$;

-- 8. Gymbie: workouts klaarzetten (ingelogd)
create or replace function public.watch_plan_set(p_rev text, p_days jsonb, p_pages jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not logged in' using errcode = '28000'; end if;
  if coalesce(p_rev, '') !~ '^[A-Za-z0-9.]{1,40}$' or jsonb_typeof(p_days) is distinct from 'object'
     or jsonb_typeof(p_pages) is distinct from 'array' then
    raise exception 'watch: ongeldig plan' using errcode = '22023';
  end if;
  if jsonb_array_length(p_pages) > 40 or octet_length(p_pages::text) > 200000 or octet_length(p_days::text) > 5000 then
    raise exception 'watch: plan te groot' using errcode = '22023';
  end if;
  update public.watch_links b
    set rev = p_rev, days = p_days, pages = p_pages, plan_at = now()
    where b.user_id = auth.uid() and b.key_hash is not null;
  return jsonb_build_object('state', case when found then 'set' else 'not_paired' end);
end $$;

-- 9. Gymbie: stand van de koppeling (ingelogd)
create or replace function public.watch_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  l public.watch_links%rowtype;
begin
  if me is null then raise exception 'not logged in' using errcode = '28000'; end if;
  select * into l from public.watch_links x where x.user_id = me and x.key_hash is not null;
  return jsonb_build_object(
    'allowed', exists (select 1 from public.watch_testers x where x.user_id = me),
    'paired', l.user_id is not null, 'last_seen', l.last_seen, 'rev', l.rev);
end $$;

-- 10. Gymbie: postvak lezen en afvinken (ingelogd)
create or replace function public.watch_inbox_list() returns table (id bigint, payload jsonb, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not logged in' using errcode = '28000'; end if;
  return query select b.id, b.payload, b.created_at from public.watch_inbox b
    where b.user_id = auth.uid() and b.done_at is null order by b.id limit 20;
end $$;

create or replace function public.watch_inbox_done(p_ids bigint[]) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  n int;
begin
  if auth.uid() is null then raise exception 'not logged in' using errcode = '28000'; end if;
  update public.watch_inbox b set done_at = now(), payload = null
    where b.user_id = auth.uid() and b.id = any (p_ids) and b.done_at is null;
  get diagnostics n = row_count;
  delete from public.watch_inbox b where b.user_id = auth.uid() and b.done_at < now() - interval '180 days';
  return n;
end $$;

-- 11. Gymbie: ontkoppelen (ingelogd). De sleutel op het horloge werkt daarna niet meer.
-- Workouts die nog in het postvak staan blijven staan, zodat er niets verloren gaat.
create or replace function public.watch_revoke() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not logged in' using errcode = '28000'; end if;
  update public.watch_links b
    set key_hash = null, paired_at = null, last_seen = null, rev = null, days = null, pages = null, plan_at = null
    where b.user_id = auth.uid();
  return jsonb_build_object('state', 'revoked');
end $$;

-- 12. Rechten: het horloge (zonder login) mag alleen start en sync
revoke all on function public.watch_start(int) from public, anon, authenticated;
revoke all on function public.watch_sync(text, text, int, jsonb) from public, anon, authenticated;
revoke all on function public.watch_confirm(text) from public, anon, authenticated;
revoke all on function public.watch_plan_set(text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.watch_status() from public, anon, authenticated;
revoke all on function public.watch_inbox_list() from public, anon, authenticated;
revoke all on function public.watch_inbox_done(bigint[]) from public, anon, authenticated;
revoke all on function public.watch_revoke() from public, anon, authenticated;
grant execute on function public.watch_start(int) to anon, authenticated;
grant execute on function public.watch_sync(text, text, int, jsonb) to anon, authenticated;
grant execute on function public.watch_confirm(text) to authenticated;
grant execute on function public.watch_plan_set(text, jsonb, jsonb) to authenticated;
grant execute on function public.watch_status() to authenticated;
grant execute on function public.watch_inbox_list() to authenticated;
grant execute on function public.watch_inbox_done(bigint[]) to authenticated;
grant execute on function public.watch_revoke() to authenticated;

-- 13. Zelftest met twee nepgebruikers. Alles binnen het binnenste blok wordt teruggedraaid.
do $$
declare
  u1 uuid := gen_random_uuid();
  u2 uuid := gen_random_uuid();
  a jsonb; b jsonb; r jsonb; k text;
  wo jsonb := '{"v":1,"id":"17664-abcd","w":"t1","n":"Push","a":1766400000,"b":1766403600,"x":[{"e":"x1","q":[["n",62500,8]]}]}';
  i1 bigint; n int;
  ok int := 0; total int := 0; fails text := '';
begin
  begin
    insert into auth.users (id, instance_id, aud, role, email) values
      (u1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'w1@selftest.invalid'),
      (u2, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'w2@selftest.invalid');
    insert into public.watch_testers (user_id) values (u1);
    delete from public.watch_codes;

    a := public.watch_start(1);
    k := a ->> 'key';
    total := total + 1;
    if a ->> 'state' = 'waiting' and a ->> 'code' ~ '^\d{6}$' and length(k) = 48 then ok := ok + 1; else fails := fails || ' start'; end if;

    total := total + 1;
    if public.watch_sync(k) = '{"state":"waiting"}'::jsonb and public.watch_sync('onzin') ->> 'state' = 'unknown'
       and public.watch_sync(null) ->> 'state' = 'unknown' and public.watch_sync('onzin', '', 0, wo) ->> 'state' = 'unknown'
      then ok := ok + 1; else fails := fails || ' wachten'; end if;

    -- Zonder login niet bevestigen
    perform set_config('request.jwt.claims', '', true);
    total := total + 1;
    begin perform public.watch_confirm(a ->> 'code'); fails := fails || ' zonderlogin';
    exception when invalid_authorization_specification then ok := ok + 1; end;

    -- Wie niet op de lijst staat, kan niet koppelen
    perform set_config('request.jwt.claims', json_build_object('sub', u2, 'role', 'authenticated')::text, true);
    total := total + 1;
    if public.watch_confirm(a ->> 'code') ->> 'state' = 'not_allowed' and public.watch_status() ->> 'allowed' = 'false' then ok := ok + 1; else fails := fails || ' lijst'; end if;

    perform set_config('request.jwt.claims', json_build_object('sub', u1, 'role', 'authenticated')::text, true);
    total := total + 1;
    if public.watch_status() ->> 'allowed' = 'true' and public.watch_status() ->> 'paired' = 'false'
       and public.watch_plan_set('r1', '{}', '[]') ->> 'state' = 'not_paired' then ok := ok + 1; else fails := fails || ' nietgekoppeld'; end if;

    -- Code met een spatie erin mag, en werkt maar één keer
    r := public.watch_confirm(left(a ->> 'code', 3) || ' ' || right(a ->> 'code', 3));
    b := public.watch_confirm(a ->> 'code');
    total := total + 1;
    if r ->> 'state' = 'paired' and b ->> 'state' = 'unknown_code' and public.watch_status() ->> 'paired' = 'true'
      then ok := ok + 1; else fails := fails || ' bevestigen'; end if;

    -- Nog geen plan
    total := total + 1;
    if public.watch_sync(k) = '{"state":"paired","rev":"","n":0}'::jsonb then ok := ok + 1; else fails := fails || ' leeg'; end if;

    -- Plan in twee stukken; wie het al heeft krijgt niets
    perform public.watch_plan_set('abc.1', '{"2026-12-22":[1]}', '[[{"i":"t1"},{"i":"t2"}],[{"i":"t3"}]]');
    total := total + 1;
    if public.watch_sync(k, 'oud', 0) = '{"state":"paired","rev":"abc.1","n":2,"page":0,"w":[{"i":"t1"},{"i":"t2"}],"d":{"2026-12-22":[1]}}'::jsonb
       and public.watch_sync(k, 'oud', 1) = '{"state":"paired","rev":"abc.1","n":2,"page":1,"w":[{"i":"t3"}]}'::jsonb
       and public.watch_sync(k, 'oud', 9) -> 'w' = '[]'::jsonb
       and public.watch_sync(k, 'abc.1', 0) = '{"state":"paired","rev":"abc.1","n":0}'::jsonb
      then ok := ok + 1; else fails := fails || ' plan'; end if;

    -- Ongeldig plan wordt geweigerd
    total := total + 1;
    begin perform public.watch_plan_set('r2', '[]', '[]'); fails := fails || ' planvorm';
    exception when invalid_parameter_value then ok := ok + 1; end;

    -- Workout terug, twee keer: maar één regel
    r := public.watch_sync(k, 'abc.1', 0, wo);
    b := public.watch_sync(k, 'abc.1', 0, wo);
    select count(*), min(x.id) into n, i1 from public.watch_inbox_list() x;
    total := total + 1;
    if r ->> 'saved' = '17664-abcd' and b ->> 'saved' = '17664-abcd' and n = 1
       and (select x.payload from public.watch_inbox_list() x) = wo then ok := ok + 1; else fails := fails || ' terug'; end if;

    -- Onzin wordt niet bewaard
    total := total + 1;
    if public.watch_sync(k, '', 0, '{"id":"x"}') ->> 'error' = 'workout' and public.watch_sync(k, '', 0, '{"id":"abcde","x":1}') ->> 'error' = 'workout'
       and (select count(*) from public.watch_inbox_list()) = 1 then ok := ok + 1; else fails := fails || ' onzin'; end if;

    -- Een ander ziet niets en kan niets afvinken
    perform set_config('request.jwt.claims', json_build_object('sub', u2, 'role', 'authenticated')::text, true);
    total := total + 1;
    if (select count(*) from public.watch_inbox_list()) = 0 and public.watch_inbox_done(array[i1]) = 0 then ok := ok + 1; else fails := fails || ' ander'; end if;

    -- Afvinken; daarna nog een keer afleveren voegt niets toe
    perform set_config('request.jwt.claims', json_build_object('sub', u1, 'role', 'authenticated')::text, true);
    n := public.watch_inbox_done(array[i1]);
    r := public.watch_sync(k, 'abc.1', 0, wo);
    total := total + 1;
    if n = 1 and r ->> 'saved' = '17664-abcd' and (select count(*) from public.watch_inbox_list()) = 0
       and (select x.payload is null from public.watch_inbox x where x.id = i1) then ok := ok + 1; else fails := fails || ' afvinken'; end if;

    -- Verlopen code
    b := public.watch_start(1);
    update public.watch_codes p set expires_at = now() - interval '1 second' where p.code = b ->> 'code';
    total := total + 1;
    if public.watch_confirm(b ->> 'code') ->> 'state' = 'unknown_code' and public.watch_sync(b ->> 'key') ->> 'state' = 'unknown' then ok := ok + 1; else fails := fails || ' verlopen'; end if;

    -- Te vaak gokken
    for i in 1..10 loop r := public.watch_confirm('abc'); end loop;
    total := total + 1;
    if r ->> 'state' = 'too_often' then ok := ok + 1; else fails := fails || ' gokken'; end if;

    -- Ontkoppelen: de sleutel werkt niet meer
    perform public.watch_revoke();
    total := total + 1;
    if public.watch_sync(k) ->> 'state' = 'unknown' and public.watch_sync(k, '', 0, wo) ->> 'state' = 'unknown'
       and public.watch_status() ->> 'paired' = 'false' then ok := ok + 1; else fails := fails || ' ontkoppelen'; end if;

    -- Rechten
    total := total + 1;
    if has_function_privilege('anon', 'public.watch_start(int)', 'execute')
       and has_function_privilege('anon', 'public.watch_sync(text, text, int, jsonb)', 'execute')
       and not has_function_privilege('anon', 'public.watch_confirm(text)', 'execute')
       and not has_function_privilege('anon', 'public.watch_plan_set(text, jsonb, jsonb)', 'execute')
       and not has_function_privilege('anon', 'public.watch_status()', 'execute')
       and not has_function_privilege('anon', 'public.watch_inbox_list()', 'execute')
       and not has_function_privilege('anon', 'public.watch_inbox_done(bigint[])', 'execute')
       and not has_function_privilege('anon', 'public.watch_revoke()', 'execute')
       and not has_table_privilege('anon', 'public.watch_codes', 'select')
       and not has_table_privilege('authenticated', 'public.watch_codes', 'select')
       and not has_table_privilege('authenticated', 'public.watch_links', 'select')
       and not has_table_privilege('authenticated', 'public.watch_inbox', 'select')
       and not has_table_privilege('authenticated', 'public.watch_testers', 'insert')
      then ok := ok + 1; else fails := fails || ' rechten'; end if;

    raise exception using errcode = 'GYM01', message = 'terugdraaien';
  exception when sqlstate 'GYM01' then null;
  end;
  if ok <> total then
    raise exception 'Zelftest mislukt (% van % goed):%. Er is niets bewaard.', ok, total, fails;
  end if;
  perform set_config('gymbie.watch', ok || ' van ' || total, false);
end $$;

-- 14. Koppelproef van 22 december opruimen. Wie toen een code bevestigde, mag nu ook koppelen.
do $$
begin
  if to_regclass('public.horloge_proef_postvak') is not null then
    execute 'insert into public.watch_testers (user_id) select p.user_id from public.horloge_proef_postvak p on conflict do nothing';
  end if;
end $$;
drop function if exists public.horloge_proef_start(int);
drop function if exists public.horloge_proef_sync(text, jsonb);
drop function if exists public.horloge_proef_confirm(text);
drop function if exists public.horloge_proef_send(text);
drop function if exists public.horloge_proef_status();
drop function if exists public.horloge_proef_revoke();
drop table if exists public.horloge_proef_codes;
drop table if exists public.horloge_proef_postvak;

notify pgrst, 'reload schema';

select 'Horloge klaar. Zelftest: ' || current_setting('gymbie.watch') || ' goed. Accounts die mogen koppelen: '
  || (select count(*) from public.watch_testers) as resultaat;
