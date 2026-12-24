-- Gymbie: stats van duurtrainingen verbergen voor vrienden (1.32.0)
-- Uitvoeren in Supabase → SQL Editor, na friends.sql en social.sql. Opnieuw uitvoeren kan geen kwaad.
-- Onderaan staat een zelftest die zichzelf terugdraait. Gaat daar iets mis, dan wordt niets van dit bestand bewaard.
--
-- Werking:
--  - Standaard: profiles.share -> 'hide' = {"pace": true, "dist": true, "hr": true, "kcal": true} (wat ontbreekt = zichtbaar).
--  - Per training: data -> 'hide' met dezelfde sleutels, true of false. Die keuze gaat voor op de standaard.
--  - "pace" is tempo én tijd: met de afstand erbij is het een altijd uit het ander te rekenen.
--  - Een verborgen getal wordt niet meegestuurd. Een vriend krijgt ook niet te zien dat er iets verborgen is.
--  - Alleen voor duurtrainingen (kind = cardio). Krachttrainingen veranderen niet.

-- 1. Is dit getal verborgen bij deze training?
create or replace function public.stat_hidden(d jsonb, share jsonb, k text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(d ->> 'kind' = 'cardio', false) and coalesce(
    case when jsonb_typeof(d -> 'hide' -> k) = 'boolean' then (d -> 'hide' ->> k)::boolean end,
    case when jsonb_typeof(share -> 'hide' -> k) = 'boolean' then (share -> 'hide' ->> k)::boolean end,
    false);
$$;

-- 2. De training zoals een vriend hem mag zien. Is er iets verborgen, dan gaan alleen bekende velden mee
--    (zo lekt een nieuw veld nooit vanzelf mee). Tijd verborgen: de eindtijd is dan gelijk aan de begintijd.
--    De route (1.33.0) gaat alleen mee als de eigenaar dat aanzette. Zelfde functie als in routes.sql: houd ze gelijk.
create or replace function public.strip_hidden(d jsonb, share jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  p boolean := public.stat_hidden(d, share, 'pace');
  ds boolean := public.stat_hidden(d, share, 'dist');
  h boolean := public.stat_hidden(d, share, 'hr');
  c boolean := public.stat_hidden(d, share, 'kcal');
  keep text[] := array['id', 'kind', 'sport', 'name', 'start', 'gymId', 'templateId', 'items', 'feel', 'note', 'imported', 'src'];
  rs text := case when share ->> 'route' in ('trim', 'full') then share ->> 'route' end;
  rh jsonb := d -> 'hide' -> 'route';
  line jsonb;
  r jsonb;
begin
  if d ->> 'kind' is distinct from 'cardio' then return d; end if;
  rs := case when ds or rh = 'true'::jsonb then null when rh = 'false'::jsonb then coalesce(rs, 'trim') else rs end;
  line := case rs when 'full' then d -> 'route' when 'trim' then d -> 'routeCut' end;
  if not (p or ds or h or c) then
    r := d - array['hide', 'route', 'routeCut'];
  else
    if not p then keep := keep || array['end', 'testPace']; end if;
    if not ds then keep := keep || array['dist']; end if;
    if not p and not ds then keep := keep || array['goal', 'ep']; end if;
    if not h then keep := keep || array['hr', 'hrMax']; end if;
    if not c then keep := keep || array['kcal']; end if;
    select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into r from jsonb_each(d) e where e.key = any (keep);
    if p then r := r || jsonb_build_object('end', d -> 'start'); end if;
  end if;
  if jsonb_typeof(line) = 'string' then r := r || jsonb_build_object('route', line); end if;
  return r;
end $$;

-- Mag een ander de eindtijd van deze training niet weten? Onbekende training: voor de zekerheid ook niet.
create or replace function public.time_hidden(p_user uuid, p_session text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select public.stat_hidden(r.data, p.share, 'pace')
    from public.records r left join public.profiles p on p.user_id = r.user_id
    where r.user_id = p_user and r.kind = 'session' and r.id = p_session and not r.deleted and r.data is not null
  ), true);
$$;

-- 3. Gegevens van één vriend (uit friends.sql, nu zonder verborgen getallen)
create or replace function public.friend_data(friend uuid, kinds text[]) returns table (kind text, id text, data jsonb)
language sql stable security definer set search_path = '' as $$
  select r.kind, r.id,
    case when r.kind <> 'session' then r.data
      else public.strip_hidden(case when coalesce((p.share ->> 'meta')::boolean, false) then r.data else public.strip_meta(r.data) end, p.share) end
  from public.records r
  join public.profiles p on p.user_id = r.user_id
  where r.user_id = friend
    and r.kind = any (kinds)
    and not r.deleted and r.data is not null
    and public.can_view(friend, r.kind);
$$;

-- 4. Recente workouts van al je vrienden (uit friends.sql, nu zonder verborgen getallen)
create or replace function public.friend_feed(lim int default 30) returns table (user_id uuid, id text, data jsonb)
language sql stable security definer set search_path = '' as $$
  with f as (
    select case when fr.requester = auth.uid() then fr.addressee else fr.requester end as fid
    from public.friendships fr
    where fr.status = 'accepted' and (fr.requester = auth.uid() or fr.addressee = auth.uid())
  ), s as (
    select r.user_id, r.id, r.data, p.share
    from f
    join public.profiles p on p.user_id = f.fid and coalesce((p.share ->> 'sessions')::boolean, false)
    join public.records r on r.user_id = f.fid and r.kind = 'session'
    where not r.deleted and r.data is not null
      and coalesce((r.data ->> 'imported')::boolean, false) = false
    order by (r.data ->> 'start')::bigint desc
    limit least(greatest(lim, 1), 100)
  )
  select s.user_id, s.id,
    public.strip_hidden(case when coalesce((s.share ->> 'meta')::boolean, false) then s.data else public.strip_meta(s.data) end, s.share)
  from s
  order by (s.data ->> 'start')::bigint desc;
$$;

-- 5. Statistiek per vriend (uit friends.sql). Nu 156 weken in plaats van 52, zodat de streak met
--    bevroren weken van een vriend net zo ver terugkijkt als nodig is.
create or replace function public.friend_stats() returns table (user_id uuid, total int, last_start bigint, weeks int[])
language sql stable security definer set search_path = '' as $$
  with f as (
    select case when fr.requester = auth.uid() then fr.addressee else fr.requester end as fid
    from public.friendships fr
    where fr.status = 'accepted' and (fr.requester = auth.uid() or fr.addressee = auth.uid())
  ),
  s as (
    select r.user_id, (r.data ->> 'start')::bigint as st
    from f
    join public.profiles p on p.user_id = f.fid and coalesce((p.share ->> 'sessions')::boolean, false)
    join public.records r on r.user_id = f.fid and r.kind = 'session'
    where not r.deleted and r.data is not null and coalesce((r.data ->> 'imported')::boolean, false) = false
  ),
  w as (
    select s.user_id, date_trunc('week', to_timestamp(s.st / 1000.0) at time zone 'Europe/Amsterdam') as wk, count(*)::int as c
    from s group by 1, 2
  )
  select f.fid,
    (select count(*)::int from s where s.user_id = f.fid),
    (select max(s.st) from s where s.user_id = f.fid),
    array(
      select coalesce(w.c, 0)
      from generate_series(
        date_trunc('week', now() at time zone 'Europe/Amsterdam') - interval '155 weeks',
        date_trunc('week', now() at time zone 'Europe/Amsterdam'),
        interval '1 week') as g
      left join w on w.user_id = f.fid and w.wk = g
      order by g)
  from f;
$$;

-- 6. Samen trainen (uit social.sql): de eindtijd van een ander alleen als die zichtbaar is.
--    Anders telt voor het koppelen een vast uur vanaf de begintijd.
create or replace function public.together_mine()
returns table (id bigint, a_user uuid, a_session text, a_start bigint, a_end bigint, a_name text,
               b_user uuid, b_session text, b_start bigint, b_end bigint, b_name text,
               status text, created_at timestamptz, other_name text)
language sql stable security definer set search_path = '' as $$
  select g.id, g.a_user, g.a_session, g.a_start,
    case when g.a_user <> auth.uid() and public.time_hidden(g.a_user, g.a_session) then g.a_start + 3600000 else g.a_end end,
    g.a_name,
    g.b_user, g.b_session, g.b_start,
    case when g.b_session is not null and g.b_user <> auth.uid() and public.time_hidden(g.b_user, g.b_session) then g.b_start + 3600000 else g.b_end end,
    g.b_name,
    g.status, g.created_at, coalesce(p.display_name, p.username)
  from public.together g
  left join public.profiles p on p.user_id = case when g.a_user = auth.uid() then g.b_user else g.a_user end
  where g.a_user = auth.uid() or g.b_user = auth.uid()
  order by g.created_at desc
  limit 300;
$$;

create or replace function public.together_suggest(p_start bigint, p_end bigint)
returns table (user_id uuid, session_id text, name text, s_start bigint, s_end bigint)
language sql stable security definer set search_path = '' as $$
  with f as (
    select case when fr.requester = auth.uid() then fr.addressee else fr.requester end as fid
    from public.friendships fr
    where fr.status = 'accepted' and (fr.requester = auth.uid() or fr.addressee = auth.uid())
  ), q as (
    select r.user_id, r.id, r.data ->> 'name' as name,
      (r.data ->> 'start')::bigint as st, (r.data ->> 'end')::bigint as en, public.stat_hidden(r.data, p.share, 'pace') as hid
    from f
    join public.profiles p on p.user_id = f.fid and coalesce((p.share ->> 'sessions')::boolean, false)
    join public.records r on r.user_id = f.fid and r.kind = 'session'
    where not r.deleted and r.data is not null
      and coalesce((r.data ->> 'imported')::boolean, false) = false
      and jsonb_typeof(r.data -> 'start') = 'number' and jsonb_typeof(r.data -> 'end') = 'number'
  ), s as (
    select q.user_id, q.id, q.name, q.st, q.hid, case when q.hid then q.st + 3600000 else q.en end as en from q
    where q.st between p_start - 86400000 and p_end
  )
  select s.user_id, s.id, s.name, s.st, case when s.hid then s.st else s.en end
  from s
  where p_end > p_start and s.en > s.st
    and least(s.en, p_end) - greatest(s.st, p_start) >= least(15 * 60000, least(s.en - s.st, p_end - p_start) / 2)
  order by least(s.en, p_end) - greatest(s.st, p_start) desc
  limit 20;
$$;

-- 7. Rechten
revoke all on function public.stat_hidden(jsonb, jsonb, text) from public, anon, authenticated;
revoke all on function public.strip_hidden(jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.time_hidden(uuid, text) from public, anon, authenticated;
revoke all on function public.friend_data(uuid, text[]) from public, anon;
revoke all on function public.friend_feed(int) from public, anon;
revoke all on function public.friend_stats() from public, anon;
revoke all on function public.together_mine() from public, anon;
revoke all on function public.together_suggest(bigint, bigint) from public, anon;
grant execute on function public.friend_data(uuid, text[]) to authenticated;
grant execute on function public.friend_feed(int) to authenticated;
grant execute on function public.friend_stats() to authenticated;
grant execute on function public.together_mine() to authenticated;
grant execute on function public.together_suggest(bigint, bigint) to authenticated;

-- 8. Zelftest met drie nepgebruikers: u1 traint, u2 is een vriend, u3 niet.
--    Alles binnen het binnenste blok wordt teruggedraaid.
do $$
declare
  u1 uuid := gen_random_uuid();
  u2 uuid := gen_random_uuid();
  u3 uuid := gen_random_uuid();
  t0 bigint := (floor(extract(epoch from now())) * 1000)::bigint - 7200000;  -- 2 uur geleden
  t1 bigint := (floor(extract(epoch from now())) * 1000)::bigint - 7200000 + 2345678;  -- 39 minuten later
  run jsonb; d jsonb; e jsonb; txt text; n int; g bigint;
  ok int := 0; total int := 0; fails text := '';
begin
  begin
    insert into auth.users (id, instance_id, aud, role, email) values
      (u1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'h1@selftest.invalid'),
      (u2, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'h2@selftest.invalid'),
      (u3, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'h3@selftest.invalid');
    insert into public.profiles (user_id, username) values
      (u1, 'zt_' || left(replace(u1::text, '-', ''), 12)), (u2, 'zt_' || left(replace(u2::text, '-', ''), 12)), (u3, 'zt_' || left(replace(u3::text, '-', ''), 12));
    insert into public.friendships (requester, addressee, status, accepted_at) values (u1, u2, 'accepted', now());
    run := jsonb_build_object('id', 'r1', 'kind', 'cardio', 'sport', 'run', 'name', 'Duurloop', 'start', t0, 'end', t1, 'items', '[]'::jsonb,
      'dist', 81234, 'hr', 147, 'hrMax', 171, 'kcal', 654, 'feel', 3, 'note', 'mooi weer', 'goal', 'Week 2 · 39 min', 'ep', 'p1:s1', 'testPace', 288,
      'garminId', '987654321', 'src', 'garmin');
    insert into public.records (user_id, kind, id, data) values
      (u1, 'session', 'r1', run),
      (u1, 'session', 'g1', jsonb_build_object('id', 'g1', 'name', 'Push', 'start', t0 - 86400000, 'end', t0 - 86400000 + 3333333, 'hr', 111, 'kcal', 222,
        'hide', '{"hr": true}'::jsonb, 'items', '[{"exerciseId": "x", "meta": {"note": "stand 4"}, "sets": []}]'::jsonb));
    perform set_config('request.jwt.claims', json_build_object('sub', u2, 'role', 'authenticated')::text, true);

    -- Niets verborgen: alles gaat mee, zoals altijd
    select x.data into d from public.friend_data(u1, array['session']) x where x.id = 'r1';
    total := total + 1;
    if d = run then ok := ok + 1; else fails := fails || ' niets'; end if;

    -- Tempo standaard verborgen: geen tijd, wel afstand en hartslag. Nergens staat de eindtijd nog in.
    update public.profiles p set share = p.share || '{"hide": {"pace": true}}'::jsonb where p.user_id = u1;
    select x.data into d from public.friend_data(u1, array['session']) x where x.id = 'r1';
    total := total + 1;
    if d = (run - array['testPace', 'goal', 'ep', 'garminId']) || jsonb_build_object('end', t0) then ok := ok + 1; else fails := fails || ' tempo'; end if;
    select x.data into e from public.friend_feed(30) x where x.id = 'r1';
    total := total + 1;
    if e = d then ok := ok + 1; else fails := fails || ' overzicht'; end if;

    -- Per training gaat voor op de standaard: hier toch zichtbaar, en hartslag juist niet
    update public.records r set data = run || '{"hide": {"pace": false, "hr": true}}'::jsonb where r.user_id = u1 and r.kind = 'session' and r.id = 'r1';
    select x.data into d from public.friend_data(u1, array['session']) x where x.id = 'r1';
    total := total + 1;
    if d = run - array['hr', 'hrMax', 'garminId'] then ok := ok + 1; else fails := fails || ' pertraining'; end if;

    -- Afstand verborgen: tijd blijft, plan en doel gaan weg (daar kan de afstand in staan)
    update public.records r set data = run || '{"hide": {"pace": false, "dist": true}}'::jsonb where r.user_id = u1 and r.kind = 'session' and r.id = 'r1';
    select x.data into d from public.friend_data(u1, array['session']) x where x.id = 'r1';
    total := total + 1;
    if d = run - array['dist', 'goal', 'ep', 'garminId'] then ok := ok + 1; else fails := fails || ' afstand'; end if;

    -- Alles verborgen: geen enkel getal komt nog ergens terug
    update public.records r set data = run || '{"nieuwveld": 81234, "hide": {"pace": true, "dist": true, "hr": true, "kcal": true}}'::jsonb where r.user_id = u1 and r.kind = 'session' and r.id = 'r1';
    insert into public.together (a_user, a_session, a_start, a_end, a_name, b_user) values (u1, 'r1', t0, t1, 'Duurloop', u2) returning together.id into g;
    select coalesce((select string_agg(x.data::text, ' ') from public.friend_data(u1, array['session']) x where x.id = 'r1'), '')
      || coalesce((select string_agg(x.data::text, ' ') from public.friend_feed(30) x where x.id = 'r1'), '')
      || coalesce((select string_agg(concat_ws(' ', x.a_start, x.a_end, x.a_name), ' ') from public.together_mine() x), '')
      || coalesce((select string_agg(to_jsonb(x)::text, ' ') from public.together_suggest(t0, t1) x), '') into txt;
    total := total + 1;
    if txt like '%Duurloop%' and txt like '%mooi weer%' and txt not like '%' || t1 || '%' and txt !~ '\m(81234|147|171|654|288|987654321)\M'
       and txt not like '%hide%' and txt not like '%Week 2%' then ok := ok + 1; else fails := fails || ' alles'; end if;

    -- Koppelen blijft werken: het voorstel komt er nog, zonder eindtijd, en het verzoek met een vast uur
    total := total + 1;
    if exists (select 1 from public.together_suggest(t0, t1) x where x.session_id = 'r1' and x.s_start = t0 and x.s_end = t0)
       and (select x.a_end from public.together_mine() x where x.id = g) = t0 + 3600000 then ok := ok + 1; else fails := fails || ' samen'; end if;

    -- Krachttraining verandert niet (alleen de apparaatstanden gaan eraf, zoals altijd)
    select x.data into d from public.friend_data(u1, array['session']) x where x.id = 'g1';
    total := total + 1;
    if (d ->> 'hr') = '111' and (d ->> 'end')::bigint = t0 - 86400000 + 3333333 and d -> 'items' -> 0 ->> 'exerciseId' = 'x' and not d -> 'items' -> 0 ? 'meta'
      then ok := ok + 1; else fails := fails || ' kracht'; end if;

    -- Onzin in de instelling: geen fout, gewoon zichtbaar
    update public.profiles p set share = p.share || '{"hide": "ja"}'::jsonb where p.user_id = u1;
    update public.records r set data = run || '{"hide": {"pace": "x", "hr": 1}}'::jsonb where r.user_id = u1 and r.kind = 'session' and r.id = 'r1';
    select x.data into d from public.friend_data(u1, array['session']) x where x.id = 'r1';
    total := total + 1;
    if d = run then ok := ok + 1; else fails := fails || ' onzin'; end if;

    -- Weken voor de streak: 156, met de twee trainingen erin
    select array_length(x.weeks, 1), (select sum(y) from unnest(x.weeks) y) into n, g from public.friend_stats() x where x.user_id = u1;
    total := total + 1;
    if n = 156 and g = 2 then ok := ok + 1; else fails := fails || ' weken'; end if;

    -- Jijzelf ziet altijd je eigen eindtijd
    perform set_config('request.jwt.claims', json_build_object('sub', u1, 'role', 'authenticated')::text, true);
    update public.records r set data = run || '{"hide": {"pace": true}}'::jsonb where r.user_id = u1 and r.kind = 'session' and r.id = 'r1';
    total := total + 1;
    if (select x.a_end from public.together_mine() x limit 1) = t1 then ok := ok + 1; else fails := fails || ' zelf'; end if;

    -- Geen vriend: niets
    perform set_config('request.jwt.claims', json_build_object('sub', u3, 'role', 'authenticated')::text, true);
    total := total + 1;
    if not exists (select 1 from public.friend_data(u1, array['session'])) and not exists (select 1 from public.friend_feed(30))
       and not exists (select 1 from public.friend_stats()) and not exists (select 1 from public.together_mine())
       and not exists (select 1 from public.together_suggest(t0, t1)) then ok := ok + 1; else fails := fails || ' vreemde'; end if;

    -- Rechten
    total := total + 1;
    if has_function_privilege('authenticated', 'public.friend_data(uuid, text[])', 'execute')
       and has_function_privilege('authenticated', 'public.friend_feed(int)', 'execute')
       and has_function_privilege('authenticated', 'public.friend_stats()', 'execute')
       and has_function_privilege('authenticated', 'public.together_mine()', 'execute')
       and has_function_privilege('authenticated', 'public.together_suggest(bigint, bigint)', 'execute')
       and not has_function_privilege('anon', 'public.friend_data(uuid, text[])', 'execute')
       and not has_function_privilege('anon', 'public.friend_feed(int)', 'execute')
       and not has_function_privilege('anon', 'public.together_mine()', 'execute')
       and not has_function_privilege('authenticated', 'public.time_hidden(uuid, text)', 'execute')
       and not has_function_privilege('authenticated', 'public.strip_hidden(jsonb, jsonb)', 'execute')
      then ok := ok + 1; else fails := fails || ' rechten'; end if;

    raise exception using errcode = 'GYM01', message = 'terugdraaien';
  exception when sqlstate 'GYM01' then null;
  end;
  if ok <> total then
    raise exception 'Zelftest mislukt (% van % goed):%. Er is niets bewaard.', ok, total, fails;
  end if;
  perform set_config('gymbie.hide', ok || ' van ' || total, false);
end $$;

notify pgrst, 'reload schema';

select 'Stats verbergen klaar. Zelftest: ' || current_setting('gymbie.hide') || ' goed.' as resultaat;
