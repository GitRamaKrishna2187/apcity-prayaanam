import { supabase } from './supabase'

// Live bus tracking from the reclaim.city APSRTC GTFS-Realtime feed.
// Data: © reclaim.city contributors, licensed under ODbL 1.0 — https://github.com/reclaimchennai/apsrtc
// An unofficial, community-built source. Ingest runs server-side (Supabase Edge Function `rt-ingest`);
// the app only READS rt_* tables / the v_route_live view with the public anon key.

export const RT_ATTRIBUTION = 'Live positions: reclaim.city (ODbL) · unofficial data'
export const RT_ATTRIBUTION_URL = 'https://github.com/reclaimchennai/apsrtc'

export type TrackState = 'live' | 'last_seen' | 'offline'

export interface RtConfig {
  enabled: boolean
  disabledRoutes: string[]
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
}

interface StopCoord {
  stop_index: number
  latitude?: number | null
  longitude?: number | null
}

// Route 2047 stays disabled even if the config row cannot be read.
const FALLBACK: RtConfig = { enabled: false, disabledRoutes: ['2047'] }
let cache: { at: number; cfg: RtConfig } | null = null

export async function getRtConfig(): Promise<RtConfig> {
  if (cache && Date.now() - cache.at < 60_000) return cache.cfg
  try {
    const { data, error } = await supabase
      .from('app_config')
      .select('key,value')
      .in('key', ['rt_feed', 'disabled_routes'])
    if (error || !data) throw error
    const rt = data.find(r => r.key === 'rt_feed')?.value as { enabled?: boolean } | undefined
    const dis = data.find(r => r.key === 'disabled_routes')?.value
    const cfg: RtConfig = {
      enabled: rt?.enabled === true,
      disabledRoutes: Array.isArray(dis) ? (dis as string[]).map(String) : FALLBACK.disabledRoutes,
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
    .select('app_route_no,registration,lat,lon,speed_kmph,feed_ts,track_state')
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
