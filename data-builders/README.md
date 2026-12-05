# Data builders

These scripts make the route, stop and timetable files under `public/data/<area>/` (`shapes.json` and `timetable.json`). The app loads these files when it starts. They are built offline. Nothing here runs on Vercel or Supabase.

| Script | Builds | Source |
|---|---|---|
| `build.py` | `visakhapatnam/` | Vizag Bus Map schedule JSON (bus types, AC flag, public route numbers; credit Neo2308) plus reclaim.city GTFS stop times |
| `build_city.py` | the 15 other cities and `andhra-pradesh/` (whole state) | reclaim.city GTFS only (ODbL) |
| `compact.py` | shrinks any `shapes.json` in place | — (both builders call it at the end) |
| `cities_cfg.json` | city centre and box size for `build_city.py` | keep in step with `lib/cities.ts` |

## Inputs (not committed)
- reclaim.city static GTFS, unzipped into `data-builders/gtfs/` (`stops.txt`, `routes.txt`, `trips.txt`, `stop_times.txt`, `shapes.txt`).
- `data-builders/vizag-bus-schedule.json` (Vizag Bus Map schedule). `build_city.py` reads only its AC table.

To use other locations, set `GTFS_DIR`, `VIZAG_JSON` or `OUT_DIR` (the default output is `../public/data`).

## Run
```
cd data-builders
python3 -I build.py                       # Visakhapatnam
python3 -I build_city.py                  # all other cities (not the state)
python3 -I build_city.py vijayawada       # one city
python3 -I build_city.py andhra-pradesh   # whole state (lines simplified to 200 m; cities use 30 m)
```
Run `build.py` after an existing `visakhapatnam/shapes.json` is in place, because the script keeps that file's route labels.

## File format (read by `lib/shapes.ts`)
- `shapes.json`: `{v, attribution, city, vz[], routes{rid:[code,name,type,publicNumber?]}, lines, stops, shapes{"rid#variant":{r,h,p,s,o}}, trips{tripId:n}, types, ac}`
  - `lines`: each road line is an encoded-polyline string, 4 decimal places. The app decodes a line only when a screen needs it.
  - `trips`: `n` is the position of the trip's variant in `shapes`. A string key also works.
  - `o`: minutes after the trip's first-stop departure at which each stop is reached.
- `timetable.json`: `{routes{rid:{c,n,y,s,d:[{f,t,x:[[dep,arr,tripId,typeIdx]]}],p?}}}`. All trips run daily, and times can go past 24:00.
