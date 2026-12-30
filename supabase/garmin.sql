-- Gymbie: Garmin via een iPhone-opdracht (1.21.0)
-- Garmin weigert geldige sleutels vanaf servers in een datacentrum (getest 2026-12-17: vanaf een pc thuis werkt
-- dezelfde sleutel wel). Daarom haalt een iPhone-opdracht (Opdrachten-app) de gegevens op vanaf de telefoon zelf
-- en levert ze hier af in een privé postvak. Gymbie leest het postvak bij openen.
--  - Ophaalcode: willekeurig, alleen de SHA-256 ervan wordt bewaard. Eén per gebruiker; een nieuwe code maakt de
--    oude ongeldig. De code kan alleen afleveren, niet lezen.
--  - Afleveren: POST /rest/v1/rpc/garmin_drop met de ruwe Garmin-JSON als body en de headers
--    x-gymbie-code (ophaalcode) en x-gymbie-kind (acts | hrv | daily). Alleen de velden die Gymbie gebruikt
--    worden bewaard (geen startlocatie, geen namen van apparaten).
--  - Lezen en opruimen: alleen de eigenaar (RLS).
-- Veilig om opnieuw uit te voeren.

create extension if not exists pgcrypto with schema extensions;

-- 1. Ophaalcodes (niet rechtstreeks leesbaar, alleen via de functies hieronder)
create table if not exists public.garmin_codes (
  user_id uuid primary key references auth.users (id) on delete cascade,
  code_hash text not null unique,
  created_at timestamptz not null default now(),
  last_drop timestamptz,
  last_kind text,
  drops_hour int not null default 0,
  hour_start timestamptz not null default now()
);
alter table public.garmin_codes enable row level security;
revoke all on public.garmin_codes from anon, authenticated;

-- 2. Postvak
create table if not exists public.garmin_inbox (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('acts', 'hrv', 'daily')),
  payload jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists garmin_inbox_user_idx on public.garmin_inbox (user_id, id);
alter table public.garmin_inbox enable row level security;
drop policy if exists "garmin_inbox: eigen lezen" on public.garmin_inbox;
drop policy if exists "garmin_inbox: eigen wissen" on public.garmin_inbox;
create policy "garmin_inbox: eigen lezen" on public.garmin_inbox
  for select to authenticated using (user_id = (select auth.uid()));
create policy "garmin_inbox: eigen wissen" on public.garmin_inbox
  for delete to authenticated using (user_id = (select auth.uid()));
revoke all on public.garmin_inbox from anon, authenticated;
grant select, delete on public.garmin_inbox to authenticated;

-- 3. Nieuwe ophaalcode (de oude werkt daarna niet meer). Geeft de code één keer terug.
create or replace function public.garmin_code_new() returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  c text;
begin
  if me is null then raise exception 'not logged in' using errcode = '28000'; end if;
  c := 'GYM-' || upper(encode(extensions.gen_random_bytes(12), 'hex'));
  insert into public.garmin_codes (user_id, code_hash)
    values (me, encode(extensions.digest(c, 'sha256'), 'hex'))
    on conflict (user_id) do update
      set code_hash = excluded.code_hash, created_at = now(), last_drop = null, last_kind = null,
          drops_hour = 0, hour_start = now();
  return c;
end $$;

-- 4. Status van de eigen code (geen rij = geen code)
create or replace function public.garmin_code_status()
returns table (created_at timestamptz, last_drop timestamptz, last_kind text)
language sql stable security definer set search_path = '' as $$
  select c.created_at, c.last_drop, c.last_kind from public.garmin_codes c where c.user_id = auth.uid();
$$;

-- 5. Ontkoppelen: code en postvak weg
create or replace function public.garmin_code_revoke() returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not logged in' using errcode = '28000'; end if;
  delete from public.garmin_codes where user_id = auth.uid();
  delete from public.garmin_inbox where user_id = auth.uid();
end $$;

-- 5b. Korte beschrijving van wat er binnenkwam (voor de foutmelding in de opdracht; geen waarden van trainingen,
--     alleen soort, veldnamen of Garmins eigen foutmelding). Alleen voor intern gebruik door garmin_drop.
create or replace function public.garmin_describe(x jsonb) returns text
language sql immutable set search_path = '' as $$
  select case
    when jsonb_typeof(x) = 'object' and x ? 'activityId'
      then 'Wel één losse training: de opdracht stuurt alleen de eerste door.'
    when jsonb_typeof(x) = 'object'
      then 'Garmin gaf: ' || coalesce(left(coalesce(x ->> 'message', x ->> 'error', x ->> 'errorMessage', x ->> 'detail', x ->> 'status'), 120) || ' ', '')
        || '[' || coalesce((select string_agg(t.veld, ', ') from (select o.veld from jsonb_object_keys(x) as o(veld) limit 8) t), '') || ']'
    else 'Kreeg ' || coalesce(jsonb_typeof(x), 'niets') || ': ' || left(coalesce(x::text, ''), 80)
  end
$$;

-- 6. Afleveren door de iPhone-opdracht (zonder Gymbie-login; de ophaalcode is het bewijs).
--    Gelukt = tekst die begint met 'Gymbie OK' (daar kijkt de opdracht naar); anders een fout met een reden.
create or replace function public.garmin_drop(jsonb) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  hdr json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  code text := btrim(coalesce(hdr ->> 'x-gymbie-code', ''));
  k text := lower(btrim(coalesce(hdr ->> 'x-gymbie-kind', '')));
  body jsonb := $1;
  who uuid;
  slim jsonb;
  src jsonb;
  n int := 0;
begin
  if length(code) < 10 or length(code) > 100 then
    raise exception 'Gymbie: ophaalcode ontbreekt' using errcode = '28000';
  end if;
  select g.user_id into who from public.garmin_codes g
    where g.code_hash = encode(extensions.digest(upper(code), 'sha256'), 'hex');
  if who is null then
    raise exception 'Gymbie: onbekende ophaalcode' using errcode = '28000';
  end if;
  if k not in ('acts', 'hrv', 'daily') then
    raise exception 'Gymbie: onbekend soort gegevens' using errcode = '22023';
  end if;

  -- Hoogstens 60 keer per uur afleveren
  update public.garmin_codes g
    set drops_hour = case when g.hour_start < now() - interval '1 hour' then 1 else g.drops_hour + 1 end,
        hour_start = case when g.hour_start < now() - interval '1 hour' then now() else g.hour_start end
    where g.user_id = who
    returning g.drops_hour into n;
  if n > 60 then raise exception 'Gymbie: te vaak, probeer het later' using errcode = '54000'; end if;

  -- De opdracht stuurt {"gymbie": […]}: een kale lijst weigert Supabase (PostgREST) al vóór deze functie met
  -- "All object keys must match" als niet alle trainingen dezelfde velden hebben (gezien 2026-12-17).
  if jsonb_typeof(body) = 'object' and body ? 'gymbie' then
    body := body -> 'gymbie';
  end if;
  -- Daarbinnen zit alles als lijst ([…], zie make-shortcut.ps1). Was Garmins antwoord een omhulsel
  -- (bv. {"hrvSummaries": […]}), dan komt dat als lijst met één item binnen: uitpakken.
  if jsonb_typeof(body) = 'array' and jsonb_array_length(body) = 1 and jsonb_typeof(body -> 0) = 'object'
     and (body -> 0) ?| array['activityList', 'hrvSummaries', 'data', 'dailySummaries'] then
    body := body -> 0;
  end if;

  if k = 'acts' then
    -- Lijst met activiteiten (Garmin geeft een array)
    src := case when jsonb_typeof(body) = 'array' then body
                when jsonb_typeof(body -> 'activityList') = 'array' then body -> 'activityList'
                else null end;
    -- Geen lijst? Zeg wat er wel kwam (de gebruiker ziet dit in de melding van de opdracht; zonder waarden van
    -- trainingen, alleen soort en veldnamen of Garmins foutmelding)
    if src is null then
      raise exception '%', 'Gymbie: geen lijst met trainingen ontvangen. ' || public.garmin_describe(body) using errcode = '22023';
    end if;
    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'activityId', e.v -> 'activityId',
        'activityName', left(e.v ->> 'activityName', 80),
        'startTimeGMT', e.v -> 'startTimeGMT',
        'beginTimestamp', e.v -> 'beginTimestamp',
        'duration', e.v -> 'duration',
        'elapsedDuration', e.v -> 'elapsedDuration',
        'distance', e.v -> 'distance',
        'averageHR', e.v -> 'averageHR',
        'maxHR', e.v -> 'maxHR',
        'calories', e.v -> 'calories',
        'manualActivity', e.v -> 'manualActivity',
        'activityType', jsonb_build_object('typeKey', e.v #> '{activityType,typeKey}')
      ))), '[]'::jsonb)
      into slim
      from (select v from jsonb_array_elements(src) with ordinality as a(v, i) where i <= 100) e
      where jsonb_typeof(e.v) = 'object' and e.v ? 'activityId';
    -- Wel iets in de lijst maar geen enkele training (bv. Garmins foutmelding als lijst met één item)
    if jsonb_array_length(src) > 0 and jsonb_array_length(slim) = 0 then
      raise exception '%', 'Gymbie: geen trainingen in het antwoord. ' || public.garmin_describe(src -> 0) using errcode = '22023';
    end if;
  elsif k = 'hrv' then
    src := case when jsonb_typeof(body -> 'hrvSummaries') = 'array' then body -> 'hrvSummaries'
                when jsonb_typeof(body) = 'array' then body
                else null end;
    if src is null then raise exception 'Gymbie: geen HRV ontvangen' using errcode = '22023'; end if;
    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'calendarDate', e.v -> 'calendarDate',
        'lastNightAvg', e.v -> 'lastNightAvg',
        'status', e.v -> 'status',
        'lo', e.v #> '{baseline,balancedLow}',
        'hi', e.v #> '{baseline,balancedUpper}'
      ))), '[]'::jsonb)
      into slim
      from (select v from jsonb_array_elements(src) with ordinality as a(v, i) where i <= 40) e
      where jsonb_typeof(e.v) = 'object';
  else
    src := case when jsonb_typeof(body -> 'data') = 'array' then body -> 'data'
                when jsonb_typeof(body -> 'dailySummaries') = 'array' then body -> 'dailySummaries'
                when jsonb_typeof(body) = 'array' then body
                else null end;
    if src is null then raise exception 'Gymbie: geen dagoverzicht ontvangen' using errcode = '22023'; end if;
    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'calendarDate', e.v -> 'calendarDate',
        'rhr', coalesce(e.v #> '{heartRate,restingValue}', e.v -> 'restingHeartRate', e.v -> 'restingHeartRateValue')
      ))), '[]'::jsonb)
      into slim
      from (select v from jsonb_array_elements(src) with ordinality as a(v, i) where i <= 40) e
      where jsonb_typeof(e.v) = 'object';
  end if;

  -- Thuisbasis (ander dashboard, zelfde Supabase): geef het dagoverzicht door voor slaap en stappen. tb_garmin bewaart
  -- alleen iets voor wie een Thuisbasis heeft. Gaat daar iets mis of bestaat hij niet, dan merkt Gymbie daar niets van.
  if k = 'daily' then
    begin perform public.tb_garmin(who, src); exception when others then null; end;
  end if;

  insert into public.garmin_inbox (user_id, kind, payload) values (who, k, slim);
  update public.garmin_codes g set last_drop = now(), last_kind = k where g.user_id = who;

  -- Opruimen: hoogstens 40 per gebruiker en niets ouder dan 30 dagen
  delete from public.garmin_inbox i
    where i.user_id = who
      and (i.created_at < now() - interval '30 days'
           or i.id < (select x.id from public.garmin_inbox x where x.user_id = who order by x.id desc offset 39 limit 1));

  return 'Gymbie OK: ' || jsonb_array_length(slim) || ' ontvangen';
end $$;

-- 7. Rechten
revoke all on function public.garmin_code_new() from public, anon;
revoke all on function public.garmin_code_status() from public, anon;
revoke all on function public.garmin_code_revoke() from public, anon;
revoke all on function public.garmin_drop(jsonb) from public;
revoke all on function public.garmin_describe(jsonb) from public, anon, authenticated;
grant execute on function public.garmin_code_new() to authenticated;
grant execute on function public.garmin_code_status() to authenticated;
grant execute on function public.garmin_code_revoke() to authenticated;
grant execute on function public.garmin_drop(jsonb) to anon, authenticated;

notify pgrst, 'reload schema';
