-- Migration: stree_shakti_dashboard  (applied live 2026-12-26)
--
-- Feeds the "Stree Shakti & Bus Passes" page of ApCityPrayaanam.pbix.
-- Rule: real figures from the RTI replies wherever they exist; the planning
-- assumptions in planning_assumptions only where the RTI is silent. Every row
-- the page shows carries a `basis` of REAL or ASSUMED.
--
-- Sources:
--   DPTO Visakhapatnam reply, Lr L2/RTIA(28)/2026-DPTO/VSP dt 21.10.2026
--     (enclosure dt 14.10.2026): depot table, Route 500, pass sales 2025-26.
--   App database: epasses (Stree Shakti cards actually issued), timetable.
-- Assumptions (given by Krishna, 26.12.2026): every route runs at 100%
--   occupancy, 81% of riders women; women aged 18-25 = 50%, 26-50 = 40%,
--   over 50 = 10%; peak traffic 08:00-10:30 and 17:00-20:00.
--
-- Not readable through the public API: only the Power BI connection
-- (database owner) reads these.

-- 1. RTI reference tables -----------------------------------------------------
create table if not exists public.rti_depot_ridership (
  depot                 text primary key,
  total_buses           int  not null,
  routes                int  not null,
  avg_daily_trips       int  not null,
  avg_daily_passengers  int  not null,
  avg_women_passengers  int  not null,
  source                text not null default 'DPTO VSP RTI reply 21.10.2026 (enclosure 14.10.2026), item 6'
);
insert into public.rti_depot_ridership (depot, total_buses, routes, avg_daily_trips, avg_daily_passengers, avg_women_passengers) values
  ('Simhachalam',  112, 20, 1376, 73088, 53312),
  ('Gajuwaka',     114, 16, 1133, 64412, 49568),
  ('Maddilapalem',  97, 26,  886, 44867, 32575),
  ('Waltair',      121, 14, 1386, 78221, 60428),
  ('Steel City',    71, 17,  625, 32015, 21277),
  ('Madhurawada',   37, 14,  298, 19845, 15848)
on conflict (depot) do nothing;

create table if not exists public.rti_pass_sales (
  sl_no      int primary key,
  pass_type  text not null,
  passes     int  not null,
  period     text not null default '2025-26',
  source     text not null default 'DPTO VSP RTI reply 21.10.2026, item 8: VSP Region bus pass sales 2025-26'
);
insert into public.rti_pass_sales (sl_no, pass_type, passes) values
  (1, 'General Commuter', 226365), (2, 'NGOs', 7276), (3, 'Student Free Pass', 3384),
  (4, 'Student Monthly', 65666), (5, 'Student Quarterly', 93635), (6, 'Student Yearly', 1436),
  (7, 'Excl. Student GITAM', 13016), (8, 'Bhimili Exclusive Ord', 4), (9, 'Steel Plant Metro', 8734),
  (10, 'Monthly Season Tickets', 1288), (11, 'Journalist Passes', 1509), (12, 'PHC Passes', 5615)
on conflict (sl_no) do nothing;

create table if not exists public.rti_route_facts (
  route_no        text primary key,
  total_buses     int not null,
  trips           int not null,
  avg_passengers  int not null,
  source          text not null default 'DPTO VSP RTI reply 21.10.2026, item 10'
);
insert into public.rti_route_facts values ('500', 25, 156, 18177)
on conflict (route_no) do nothing;

create table if not exists public.planning_assumptions (
  key    text primary key,
  value  numeric not null,
  unit   text not null,
  note   text not null
);
insert into public.planning_assumptions values
  ('route_occupancy_pct',  100, '%', 'Every route runs full (ideal case). Used only where the RTI has no route figure.'),
  ('women_share_pct',       81, '%', 'Share of riders who are women on a route (ideal case). The RTI''s real city-wide share is 74.6%.'),
  ('women_age_18_25_pct',   50, '%', 'Women Stree Shakti riders aged 18-25.'),
  ('women_age_26_50_pct',   40, '%', 'Women Stree Shakti riders aged 26-50.'),
  ('women_age_over_50_pct', 10, '%', 'Women Stree Shakti riders over 50.'),
  ('peak_am_start', 8.0, 'hour', 'Morning peak 08:00-10:30.'), ('peak_am_end', 10.5, 'hour', ''),
  ('peak_pm_start', 17.0, 'hour', 'Evening peak 17:00-20:00.'), ('peak_pm_end', 20.0, 'hour', '')
on conflict (key) do nothing;

-- 2. Views the Power BI page reads -----------------------------------------------
create or replace function public.pa(k text) returns numeric
language sql stable set search_path = '' as
$$ select value from public.planning_assumptions where key = k $$;

-- Headline cards (one row)
create or replace view public.ssd_kpis with (security_invoker = on) as
select
  (select count(*) from public.epasses where pass_type = 'stree_shakti' and status in ('active','pending'))  as stree_shakti_cards,
  (select count(*) from public.epasses where status in ('active','pending'))                                 as app_epasses,
  (select sum(passes) from public.rti_pass_sales)                                                          as bus_passes_2025_26,
  (select sum(avg_women_passengers) from public.rti_depot_ridership)                                       as women_riders_per_day,
  (select sum(avg_daily_passengers) from public.rti_depot_ridership)                                       as passengers_per_day,
  round((select sum(avg_women_passengers)::numeric / sum(avg_daily_passengers) from public.rti_depot_ridership), 4) as women_share,
  (select avg_passengers from public.rti_route_facts where route_no = '500')                               as route_500_passengers_per_day,
  round((select sum(avg_women_passengers)::numeric * 100 / sum(avg_daily_passengers) from public.rti_depot_ridership), 1) as women_share_pct;

-- Women Stree Shakti riders by age band: RTI women riders x assumed shares
create or replace view public.ssd_women_age with (security_invoker = on) as
select b.sort_order, b.band,
       b.share_pct / 100.0                                                          as share,
       round((select sum(avg_women_passengers) from public.rti_depot_ridership) * b.share_pct / 100.0) as women_per_day,
       'ASSUMED age split x REAL women riders (RTI)'::text                         as basis
  from (values (1, '18-25', public.pa('women_age_18_25_pct')),
               (2, '26-50', public.pa('women_age_26_50_pct')),
               (3, 'Over 50', public.pa('women_age_over_50_pct'))) b(sort_order, band, share_pct);

-- Women by depot: entirely RTI
create or replace view public.ssd_depot_women with (security_invoker = on) as
select depot, avg_daily_passengers as passengers_per_day, avg_women_passengers as women_per_day,
       round(avg_women_passengers::numeric / avg_daily_passengers, 4) as women_share,
       total_buses, avg_daily_trips, 'REAL (RTI)'::text as basis
  from public.rti_depot_ridership;

-- Routes most used by Stree Shakti women: the RTI has no route-wise women data,
-- so this applies the assumptions to the app timetable. Non-AC routes only
-- (Stree Shakti does not cover AC services). Top 10.
create or replace view public.ssd_route_women with (security_invoker = on) as
with trips as (
  select route_no, count(*) as trips_per_day from public.timetable group by route_no
)
select r.route_no,
       r.route_no || ' · ' || coalesce(r.from_stop, '') || ' – ' || coalesce(r.to_stop, '') as route_label,
       r.depot, r.bus_type, r.capacity, t.trips_per_day,
       round(t.trips_per_day * r.capacity * public.pa('route_occupancy_pct') / 100.0
                                         * public.pa('women_share_pct') / 100.0) as women_seat_trips_per_day,
       'ASSUMED: timetable trips x seats x 100% full x 81% women'::text as basis
  from public.routes r join trips t using (route_no)
 where not coalesce(r.ac, false) and r.capacity is not null
 order by women_seat_trips_per_day desc
 limit 10;

-- 2025-26 pass sales by type: entirely RTI
create or replace view public.ssd_pass_sales with (security_invoker = on) as
select sl_no, pass_type, passes, round(passes::numeric / sum(passes) over (), 4) as share,
       'REAL (RTI)'::text as basis
  from public.rti_pass_sales;

-- Sources and assumptions, one line per figure on the page
create or replace view public.ssd_notes with (security_invoker = on) as
select * from (values
  (1, 'Stree Shakti cards issued', (select stree_shakti_cards::text from public.ssd_kpis), 'REAL', 'App database (epasses). APSRTC issues no card today; women show ID for free travel.'),
  (2, 'Women riders per day', to_char((select women_riders_per_day from public.ssd_kpis), 'FM99,99,999'), 'REAL', 'RTI (DPTO VSP, 21.10.2026), depot table total'),
  (3, 'Women share of riders', to_char((select women_share * 100 from public.ssd_kpis), 'FM990.0') || '%', 'REAL', 'RTI depot table: 2,33,008 of 3,12,448'),
  (4, 'Women by age group', '18-25: 50% · 26-50: 40% · 50+: 10%', 'ASSUMED', 'Planning case; RTI has no age data'),
  (5, 'Routes most used by women', 'Top 10 non-AC routes', 'ASSUMED', 'RTI has no route-wise women data: timetable trips x seats x 100% full x 81% women'),
  (6, 'Total bus passes 2025-26', to_char((select bus_passes_2025_26 from public.ssd_kpis), 'FM99,99,999'), 'REAL', 'RTI item 8: VSP Region pass sales 2025-26'),
  (7, 'Route with most pass travellers', 'Not available', 'NO DATA', 'RTI gives no route-wise pass data; app has no pass scans yet. Busiest route on record: 500 (18,177 passengers/day, RTI item 10)'),
  (8, 'Peak hours', '08:00-10:30 and 17:00-20:00', 'ASSUMED', 'Planning case; RTI has no hourly data')
) n(sort_order, metric, value, basis, source);

-- 3. Keep all of it off the public API --------------------------------------------
alter table public.rti_depot_ridership  enable row level security;
alter table public.rti_pass_sales       enable row level security;
alter table public.rti_route_facts      enable row level security;
alter table public.planning_assumptions enable row level security;
revoke all on public.rti_depot_ridership, public.rti_pass_sales, public.rti_route_facts, public.planning_assumptions,
              public.ssd_kpis, public.ssd_women_age, public.ssd_depot_women, public.ssd_route_women,
              public.ssd_pass_sales, public.ssd_notes
  from anon, authenticated;
revoke all on function public.pa(text) from public, anon, authenticated;
