The Project APCity Prayaanam is a web app developed primarily to test the feasibility and practicality of developing a full pledged app to track city buses in Andhraparadesh.
The Prayaanam in telugu means travel, city prayaanam implies travelling in city. Due to expansion of the city the demand for public transport is increasing. 
The app aims to give a picture of tracking buses location, occupancy and also e-pass system.

## Live tracking (reclaim.city GTFS-Realtime feed)

Real APSRTC Visakhapatnam city-bus positions come from the open [reclaim.city APSRTC feed](https://github.com/reclaimchennai/apsrtc)
(ODbL 1.0, unofficial, community-built). Attribution: © reclaim.city contributors.

- **Ingest:** Supabase Edge Function `rt-ingest`, called every 30 s by `pg_cron` (`pg_net` + a Vault secret). Writes `rt_vehicle_latest`, `rt_position_log`, `rt_feed_health`.
- **Matching:** feed `route_id` → app route via `route_xwalk` (matched on endpoint names; NOT by registration). Ambiguous or unavailable routes are left unmapped.
- **Read path:** the app reads the `v_route_live` view with the public anon key. Freshness: live < 2 min, last seen to 10 min, offline after that (hidden).
- **Feature flag:** `app_config` row `rt_feed` → `{"enabled": true|false, ...}`. `false` = legacy demo `buses` table.
- **Disabled routes:** `app_config` row `disabled_routes` (currently `["2047"]`). `route2047_gps_tracker.html` is switched off via `TRACKER_ENABLED = false`.
- **On hold:** occupancy / seat availability (ePoS) is not shown for now.
