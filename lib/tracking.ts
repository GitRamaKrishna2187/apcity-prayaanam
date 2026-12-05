import { supabase } from './supabase'

// Live bus tracking from the reclaim.city APSRTC GTFS-Realtime feed.
// Data: © reclaim.city contributors, licensed under ODbL 1.0 — https://github.com/reclaimchennai/apsrtc
// An unofficial, community-built source. Ingest runs server-side (Supabase Edge Function `rt-ingest`);
// the app only READS rt_* tables / the v_route_live view with the public anon key.

export const RT_ATTRIBUTION = 'Routes: Vizag Bus Map · Live: reclaim.city (ODbL) · unofficial data'
export const RT_ATTRIBUTION_URL = 'https://github.com/reclaimchennai/apsrtc'

export type TrackState = 'live' | 'last_seen' | 'offline'

export interface RtConfig {
  enabled: boolean
  disabledRoutes: string[]
  staleAfterS: number
  offlineAfterS: number
}

export interface LiveBusRow {
  id: string
  registration: string
  route_no: string
  status: string
  current_stop_index: number
  seats_occupied: number
  departure_time: string
  arrival_time: string
  delay_mins: number
  last_gps_update: string
  track_state: TrackState
  lat: number
  lon: number
  speed_kmph: number | null
  trip_id?: string | null
}

interface StopCoord {
  stop_index: number
  latitude?: number | null
  longitude?: number | null
}

// Route 2047 stays disabled even if the config row cannot be read.
// The reclaim.city feed reports each bus roughly every 8 min (90th percentile ~17 min), so a bus is
// "live" if it reported within 15 min. Anything older is "last seen" (parked, tracker off or trip ended).
export const LIVE_WINDOW_S = 900
const FALLBACK: RtConfig = { enabled: false, disabledRoutes: ['2047'], staleAfterS: LIVE_WINDOW_S, offlineAfterS: 1800 }
let cache: { at: number; cfg: RtConfig } | null = null

export async function getRtConfig(): Promise<RtConfig> {
  if (cache && Date.now() - cache.at < 60_000) return cache.cfg
  try {
    const { data, error } = await supabase
      .from('app_config')
      .select('key,value')
      .in('key', ['rt_feed', 'disabled_routes'])
    if (error || !data) throw error
    const rt = data.find(r => r.key === 'rt_feed')?.value as { enabled?: boolean; stale_after_s?: number; offline_after_s?: number } | undefined
    const dis = data.find(r => r.key === 'disabled_routes')?.value
    const cfg: RtConfig = {
      enabled: rt?.enabled === true,
      disabledRoutes: Array.isArray(dis) ? (dis as string[]).map(String) : FALLBACK.disabledRoutes,
      staleAfterS: Math.max(rt?.stale_after_s ?? 0, LIVE_WINDOW_S),
      offlineAfterS: rt?.offline_after_s ?? 1800,
    }
    cache = { at: Date.now(), cfg }
    return cfg
  } catch {
    cache = { at: Date.now(), cfg: FALLBACK }
    return FALLBACK
  }
}

// App routes that have at least one GTFS mapping in route_xwalk (live tracking is possible for them).
let mappedCache: { at: number; set: Set<string> } | null = null
export async function getMappedRoutes(): Promise<Set<string>> {
  if (mappedCache && Date.now() - mappedCache.at < 300_000) return mappedCache.set
  try {
    const { data, error } = await supabase.from('route_xwalk').select('app_route_no')
    if (error || !data) throw error
    mappedCache = { at: Date.now(), set: new Set(data.map(r => r.app_route_no as string)) }
    return mappedCache.set
  } catch {
    return mappedCache?.set ?? new Set<string>()
  }
}

export function isRouteDisabled(cfg: RtConfig, routeNo: string): boolean {
  return cfg.disabledRoutes.includes(routeNo)
}

// Real buses currently reporting on the given app routes (offline buses are not returned).
export async function fetchLiveBuses(routeNos: string[]): Promise<LiveBusRow[]> {
  if (routeNos.length === 0) return []
  const { data, error } = await supabase
    .from('v_route_live')
    .select('app_route_no,registration,lat,lon,speed_kmph,feed_ts,track_state,trip_id')
    .in('app_route_no', routeNos)
  if (error) throw error
  const seen = new Set<string>()
  const out: LiveBusRow[] = []
  for (const r of data || []) {
    if (r.track_state === 'offline') continue
    const key = `${r.app_route_no}:${r.registration}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      id: r.registration,
      registration: r.registration,
      route_no: r.app_route_no,
      status: 'running',
      current_stop_index: 0,
      seats_occupied: 0,
      departure_time: '', // no timetable => treated as a live-GPS bus by hasSchedule()
      arrival_time: '',
      delay_mins: 0,
      last_gps_update: r.feed_ts,
      track_state: r.track_state as TrackState,
      lat: r.lat,
      lon: r.lon,
      speed_kmph: r.speed_kmph,
      trip_id: r.trip_id,
    })
  }
  return out
}

function haversineM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371000
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(bLat - aLat)
  const dLon = toRad(bLon - aLon)
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(s))
}

// Nearest listed stop to the bus (1-based stop_index as stored). Returns 1 if no stop has coordinates.
export function nearestStopIndex(lat: number, lon: number, stops: StopCoord[]): number {
  let best = 1
  let bestD = Infinity
  for (const s of stops) {
    if (s.latitude == null || s.longitude == null) continue
    const d = haversineM(lat, lon, s.latitude, s.longitude)
    if (d < bestD) { bestD = d; best = s.stop_index }
  }
  return best
}

// ── Helpers shared by the map screens ──────────────────────────────────────────

// "just now" / "5 min ago" / "1h 5m ago"
export function ageLabel(ts?: string | null): string {
  if (!ts) return ''
  const m = Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 60000))
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  return `${Math.floor(m / 60)}h ${m % 60}m ago`
}

// Feed route_id is a slug like "kg01-kailasagiri-railway-station-vsp" → code + readable name
export function gtfsLabel(routeId: string | null | undefined): { code: string; name: string } {
  if (!routeId) return { code: '', name: '' }
  const parts = routeId.split('-')
  const cap = (w: string) => (w.length <= 3 && /^[a-z]+$/.test(w) && ['vsp', 'rtc', 'hb', 'ohpo'].includes(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1))
  return { code: parts[0].toUpperCase(), name: parts.slice(1).map(cap).join(' ') }
}

export interface AnyLiveBus {
  id: string
  registration: string
  lat: number
  lon: number
  speed_kmph: number | null
  feed_ts: string
  route_id: string | null
  trip_id: string | null
  depot: string | null
  track_state: TrackState
}

// Every Vizag-depot bus currently in the feed (offline ones dropped), regardless of route mapping.
export async function fetchAllLive(cfg: RtConfig, maxAgeS?: number): Promise<AnyLiveBus[]> {
  // Filter on the server: the table keeps every vehicle seen in the last days (thousands of rows) and the API
  // returns at most 1000 rows, so an unfiltered read silently dropped most of the live buses.
  const maxAge = maxAgeS ?? cfg.offlineAfterS
  const cutoff = new Date(Date.now() - maxAge * 1000).toISOString()
  const { data, error } = await supabase
    .from('rt_vehicle_latest')
    .select('registration,lat,lon,speed_kmph,feed_ts,route_id,trip_id,depot')
    .gte('feed_ts', cutoff)
    .order('feed_ts', { ascending: false })
    .limit(1000)
  if (error) throw error
  const now = Date.now()
  const out: AnyLiveBus[] = []
  for (const r of data || []) {
    const age = (now - new Date(r.feed_ts).getTime()) / 1000
    if (age >= (maxAgeS ?? cfg.offlineAfterS)) continue
    out.push({
      id: r.registration, registration: r.registration, lat: r.lat, lon: r.lon,
      speed_kmph: r.speed_kmph, feed_ts: r.feed_ts, route_id: r.route_id, trip_id: r.trip_id, depot: r.depot,
      track_state: age < cfg.staleAfterS ? 'live' : 'last_seen',
    })
  }
  return out
}

// gtfs route_id → app route_no (from route_xwalk)
export async function getGtfsToApp(): Promise<Record<string, string>> {
  try {
    const { data } = await supabase.from('route_xwalk').select('app_route_no,gtfs_route_id')
    const m: Record<string, string> = {}
    for (const r of data || []) m[r.gtfs_route_id] = r.app_route_no
    return m
  } catch { return {} }
}

// gtfs route_ids mapped to one app route
export async function getGtfsIdsForApp(routeNo: string): Promise<string[]> {
  try {
    const { data } = await supabase.from('route_xwalk').select('gtfs_route_id').eq('app_route_no', routeNo)
    return (data || []).map(r => r.gtfs_route_id)
  } catch { return [] }
}

// Visakhapatnam city area (incl. Gajuwaka, Pendurthi, Bheemili, Simhachalam, Anakapalli edge) for the live map
export const CITY_BOUNDS = { south: 17.53, north: 18.01, west: 82.91, east: 83.53 }   // Vizag Bus Map area
export function inCity(lat: number, lon: number): boolean {
  return lat >= CITY_BOUNDS.south && lat <= CITY_BOUNDS.north && lon >= CITY_BOUNDS.west && lon <= CITY_BOUNDS.east
}
