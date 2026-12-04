import { useState, useEffect, useCallback } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useLang } from '../i18n/LanguageContext'
import { supabase } from '../lib/supabase'
import StatusBar from './StatusBar'
import LiveMap from './LiveMap'
import { loadShapes, pickShape, snapToShape, currentStopOnShape } from '../lib/shapes'
import { getRtConfig, isRouteDisabled, fetchLiveBuses, nearestStopIndex, getGtfsIdsForApp, ageLabel, gtfsLabel, RT_ATTRIBUTION_URL } from '../lib/tracking'

interface Stop {
  id: string
  stop_name: string
  stop_index: number
  landmark: string
  latitude?: number | null
  longitude?: number | null
}

interface BusRow {
  id: string
  registration: string
  route_no: string
  status: string
  current_stop_index: number
  seats_occupied: number
  departure_time: string
  arrival_time: string
  delay_mins: number
  track_state?: string   // live | last_seen — set for real feed buses only
  last_gps_update?: string
  lat?: number
  trip_id?: string | null
  lon?: number
}

interface RouteInfo {
  route_no: string
  route_name: string
  from_stop: string
  to_stop: string
  bus_type: string
  ac: boolean
  depot: string
  capacity: number
  distance_km: number
  duration_mins: number
}

const BUS_TYPE_LABELS: Record<string, string> = {
  city_ordinary: 'City Ordinary',
  metro_express: 'Metro Express',
  metro_luxury: 'Metro Luxury',
}

const FARE_RATES: Record<string, number> = {
  city_ordinary: 1.8,
  metro_express: 2.5,
  metro_luxury: 3.5,
}

function occColor(pct: number) {
  if (pct >= 85) return '#C0392B'
  if (pct >= 60) return '#F5A623'
  return '#1A7A4A'
}

function occMsg(pct: number) {
  if (pct >= 85) return '🔴 Almost Full — Consider next bus'
  if (pct >= 60) return '🟡 Filling Up — Board at next stop'
  return '🟢 Comfortable — Plenty of seats'
}

function formatDuration(mins: number): string {
  if (mins >= 60) {
    const h = Math.floor(mins / 60)
    const m = mins % 60
    return m > 0 ? `${h}h ${m}min` : `${h}h`
  }
  return `${mins} min`
}

// ── IST time helpers ──────────────────────────────────────────────────────────
function nowISTMins(): number {
  const ist = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }))
  return ist.getHours() * 60 + ist.getMinutes()
}

function timeStrToMins(t: string): number {
  if (!t) return 0
  const [h, m] = t.split(':').map(Number)
  return h * 60 + m
}

// A bus with no departure_time/arrival_time has no timetable — it is a REAL GPS-TRACKED
// bus (e.g. route 2047's phone-GPS + Haversine pipeline). For these, the app must trust
// current_stop_index and status exactly as written to Supabase by the tracker, and must
// never simulate position/occupancy/completion from the clock. hasSchedule() is the
// single switch between "clock-simulated" buses and "live GPS, trust the DB" buses.
function hasSchedule(bus: { departure_time?: string; arrival_time?: string } | null | undefined): boolean {
  return !!bus?.departure_time && !!bus?.arrival_time
}

function minsToTimeStr(totalMins: number): string {
  const m = totalMins % (24 * 60)
  const hh = Math.floor(m / 60)
  const mm = m % 60
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

/**
 * Calculate which stop_index the bus is currently at based on IST time.
 *
 * KEY FIX: Instead of linear interpolation (which causes off-by-one errors
 * because stop display times and index calculation used different divisors),
 * this function now:
 * 1. Computes the scheduled time for each stop (same formula as calcStopTime)
 * 2. Finds the LAST stop whose scheduled time <= current IST time
 * 3. This guarantees BUS HERE always shows the stop the bus has REACHED,
 *    never a future stop.
 *
 * Example: Route 99K at 10:52 AM, stops at 10:15/10:27/10:39/10:51/11:03/11:15
 * Last stop <= 10:52 is Stop 4 (10:51) → BUS HERE at Stop 4, NOT Stop 5 (11:03)
 */
function calcCurrentStopIndex(
  depTime: string,
  arrTime: string,
  totalStops: number,
  delayMins: number,
  busStatus: string
): number {
  if (busStatus === 'depot') return 1
  if (totalStops <= 1) return 1

  const now = nowISTMins()
  const dep = timeStrToMins(depTime) + (delayMins || 0)
  const arr = timeStrToMins(arrTime) + (delayMins || 0)

  if (now < dep) return 1            // bus hasn't departed yet
  if (now >= arr) return totalStops  // trip completed

  // Find the last stop whose scheduled time <= now
  let currentStop = 1
  for (let i = 1; i <= totalStops; i++) {
    const scheduled = stopScheduledMins(depTime, arrTime, i, totalStops, delayMins)
    if (scheduled <= now) {
      currentStop = i
    } else {
      break  // stops are in order, so once we hit a future stop we can stop
    }
  }
  return currentStop
}

/**
 * Calculate stop time for a given stop index.
 * Uses totalStops as divisor so intervals are even across ALL stops.
 * Stop 1 = departure time, Stop N = arrival time,
 * intermediate stops spaced evenly between them.
 */
function calcStopTime(
  depTime: string,
  arrTime: string,
  stopIdx: number,
  totalStops: number,
  delayMins: number
): string {
  const dep = timeStrToMins(depTime) + (delayMins || 0)
  const arr = timeStrToMins(arrTime) + (delayMins || 0)
  const dur = arr - dep
  if (totalStops <= 1) return depTime
  if (stopIdx === 1) return minsToTimeStr(dep)
  if (stopIdx >= totalStops) return minsToTimeStr(arr)
  // Evenly distribute intermediate stops
  const segMins = Math.round((dur / (totalStops - 1)) * (stopIdx - 1))
  return minsToTimeStr(dep + segMins)
}

/**
 * Calculate the scheduled time (in minutes) for a stop index.
 * Matches calcStopTime exactly so display time == position logic.
 */
function stopScheduledMins(
  depTime: string,
  arrTime: string,
  stopIdx: number,
  totalStops: number,
  delayMins: number
): number {
  const dep = timeStrToMins(depTime) + (delayMins || 0)
  const arr = timeStrToMins(arrTime) + (delayMins || 0)
  const dur = arr - dep
  if (totalStops <= 1) return dep
  if (stopIdx === 1) return dep
  if (stopIdx >= totalStops) return arr
  return dep + Math.round((dur / (totalStops - 1)) * (stopIdx - 1))
}

/**
 * Calculate realistic occupancy based on IST time.
 * Passengers board at start, peak in middle, alight at destination.
 */
function calcOccupancy(
  capacity: number,
  depTime: string,
  arrTime: string,
  seatsOccupied: number,
  busStatus: string
): number {
  if (busStatus === 'depot' || busStatus === 'breakdown') {
    return busStatus === 'breakdown' ? Math.min(100, Math.round((seatsOccupied / capacity) * 100)) : 0
  }

  const now    = nowISTMins()
  const dep    = timeStrToMins(depTime)
  const arr    = timeStrToMins(arrTime)
  const dur    = arr - dep

  // If database has a valid non-zero occupancy, trust it (set by cron)
  if (seatsOccupied > 0) {
    return Math.min(100, Math.round((seatsOccupied / capacity) * 100))
  }

  // Fallback: estimate from time of day
  if (dur <= 0 || now < dep) return 0
  if (now >= arr) return 0

  const progress = (now - dep) / dur  // 0 to 1
  const hour     = Math.floor(now / 60)

  // Peak hours: 06-09 morning, 17-20 evening
  const isPeakMorning = hour >= 6 && hour <= 9
  const isPeakEvening = hour >= 17 && hour <= 20

  // Bell curve: low at start, peak at 40-60% of journey, drops near end
  const journeyFactor = Math.sin(progress * Math.PI)  // 0 → 1 → 0

  let baseOccupancy: number
  if (isPeakMorning || isPeakEvening) {
    baseOccupancy = 0.55 + journeyFactor * 0.35  // 55-90%
  } else {
    baseOccupancy = 0.20 + journeyFactor * 0.35  // 20-55%
  }

  return Math.min(100, Math.round(baseOccupancy * 100))
}

export default function BusDetail() {
  const { t } = useLang()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const busId = params.get('bus')
  const { id: routeNoPath } = useParams<{ id: string }>()
  const routeNo = params.get('route') || (routeNoPath ? decodeURIComponent(routeNoPath) : undefined)

  const [route, setRoute]       = useState<RouteInfo | null>(null)
  const [stops, setStops]       = useState<Stop[]>([])
  const [buses, setBuses]       = useState<BusRow[]>([])
  const [selBus, setSelBus]     = useState<BusRow | null>(null)
  const [lastSync, setLastSync] = useState(0)
  const [loading, setLoading]   = useState(true)
  const [booked, setBooked]     = useState(false)
  const [rtOn, setRtOn]         = useState(false)
  const [disabled, setDisabled] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(true)
  const [shapeData, setShapeData] = useState<{ f: Awaited<ReturnType<typeof loadShapes>>; ids: string[] } | null>(null)

  const fetchData = useCallback(async () => {
    if (!routeNo) return
    try {
      const cfg = await getRtConfig()
      setRtOn(cfg.enabled)
      if (isRouteDisabled(cfg, routeNo)) {
        // Route switched off in app_config (e.g. 2047): show the route, no buses, no tracking
        const { data: rd } = await supabase.from('routes').select('*').eq('route_no', routeNo).single()
        if (rd) setRoute(rd)
        setDisabled(true); setBuses([]); setSelBus(null)
        return
      }
      setDisabled(false)

      const [rRes, sRes] = await Promise.all([
        supabase.from('routes').select('*').eq('route_no', routeNo).single(),
        supabase.from('bus_stops').select('id,stop_name,stop_index,landmark,latitude,longitude').eq('route_no', routeNo).order('stop_index', { ascending: true }),
      ])
      // Feed ON → real buses from the reclaim.city feed; position = nearest listed stop.
      // Feed OFF → legacy demo `buses` table (unchanged).
      let busRows: BusRow[] | null = null
      if (cfg.enabled) {
        try {
          const live = await fetchLiveBuses([routeNo])
          busRows = live.map(b => ({ ...b, current_stop_index: nearestStopIndex(b.lat, b.lon, sRes.data || []) }))
        } catch (e) { console.error(e); busRows = [] }
      } else {
        const { data } = await supabase.from('buses').select('id,registration,route_no,status,current_stop_index,seats_occupied,departure_time,arrival_time,delay_mins').eq('route_no', routeNo).order('departure_time', { ascending: true })
        busRows = data
      }
      const bRes = { data: busRows }
      if (cfg.enabled) {
        const [f, ids] = await Promise.all([loadShapes(), getGtfsIdsForApp(routeNo)])
        setShapeData({ f, ids })
      }

      if (rRes.data) setRoute(rRes.data)
      if (sRes.data) setStops(sRes.data)
      if (bRes.data) {
        setBuses(bRes.data)
        if (busId) {
          const found = bRes.data.find(b => b.id === busId)
          if (found) { setSelBus(found); setLastSync(0); return }
        }
        // Smart bus selection — NEVER auto-select a completed trip:
        // Priority: mid-journey now > next upcoming > any non-completed > first bus
        const now = nowISTMins()

        // Sort buses by departure time ascending for consistent ordering
        const sorted = [...bRes.data].sort((a, b) =>
          timeStrToMins(a.departure_time) - timeStrToMins(b.departure_time))

        // 0. Live GPS bus with no timetable — always a valid pick, never "completed"
        const liveGPSBus = sorted.find(b => !hasSchedule(b) && b.status !== 'depot')

        // 1. Bus currently mid-journey right now
        const midJourney = sorted.find(b => {
          if (!hasSchedule(b)) return false
          const dep = timeStrToMins(b.departure_time)
          const arr = timeStrToMins(b.arrival_time)
          return dep <= now && now <= arr
        })

        // 2. Next bus yet to depart (soonest future departure)
        const nextDeparture = sorted.find(b => {
          if (!hasSchedule(b)) return false
          const dep = timeStrToMins(b.departure_time)
          return dep > now
        })

        // 3. Any non-completed bus (breakdown / delayed that may still need attention)
        const nonCompleted = sorted.find(b => {
          if (!hasSchedule(b)) return true
          const arr = timeStrToMins(b.arrival_time)
          return now <= arr || b.status === 'breakdown' || b.status === 'delayed'
        })

        const bestBus = liveGPSBus || midJourney || nextDeparture || nonCompleted || sorted[0]
        setSelBus(bestBus || null)
        setBuses(sorted)  // Use sorted order for selector display
      }
      setLastSync(0)
    } catch (e) { console.error(e) }
    finally { setLoading(false) }
  }, [routeNo, busId])

  useEffect(() => { fetchData() }, [fetchData])
  useEffect(() => {
    const iv = setInterval(fetchData, 15000)
    return () => clearInterval(iv)
  }, [fetchData])
  useEffect(() => {
    const tick = setInterval(() => setLastSync(s => s + 1), 1000)
    return () => clearInterval(tick)
  }, [])

  if (loading) return (
    <div className="phone-shell"><StatusBar />
      <div style={{ textAlign: 'center', padding: 60, color: 'var(--mute)' }}>Loading route...</div>
    </div>
  )
  if (!route) return (
    <div className="phone-shell"><StatusBar />
      <div style={{ padding: 24 }}>
        <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)', marginBottom: 10 }}>Route not found</div>
        <button className="btn-primary" onClick={() => nav(-1)}>← Go Back</button>
      </div>
    </div>
  )

  if (disabled) return (
    <div className="phone-shell"><StatusBar />
      <div style={{ padding: 24, textAlign: 'center' }}>
        <div style={{ fontSize: 40, marginBottom: 10 }}>🚧</div>
        <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 24, fontWeight: 700, color: 'var(--blue)' }}>{route.route_no}</div>
        <div style={{ fontSize: 13, color: 'var(--mute)', margin: '4px 0 12px' }}>{route.from_stop} – {route.to_stop}</div>
        <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)', marginBottom: 14 }}>{t('routeUnavailable')}</div>
        <button className="btn-primary" onClick={() => nav(-1)}>← Go Back</button>
      </div>
    </div>
  )

  // ── Stop index: clock-simulated for scheduled buses, DB-trusted for live GPS buses ──
  const totalStops = stops.length || 5
  const busIsLiveGPS = hasSchedule(selBus) === false && !!selBus

  // Check if selected bus trip is already completed
  // A live-GPS bus (no timetable) can never be judged "completed" by the clock —
  // its status comes from the tracker, not from an arrival_time it doesn't have.
  const busCompleted = selBus && hasSchedule(selBus)
    ? nowISTMins() > timeStrToMins(selBus.arrival_time) &&
      selBus.status !== 'breakdown' && selBus.status !== 'delayed'
    : false

  const currentIdx = busIsLiveGPS
    ? Math.min(Math.max(selBus!.current_stop_index || 1, 1), totalStops)  // trust real GPS/Haversine position
    : busCompleted
    ? totalStops + 1   // beyond last stop — all stops show as passed, no BUS HERE
    : selBus
    ? calcCurrentStopIndex(
        selBus.departure_time,
        selBus.arrival_time,
        totalStops,
        selBus.delay_mins || 0,
        selBus.status
      )
    : 1

  // ── Feed ON: map-first layout (map on top, bottom sheet with bus + stops) ──────────────
  if (rtOn) {
    const refBus = selBus || buses[0]
    const shape = shapeData?.f ? pickShape(shapeData.f, refBus?.trip_id, shapeData.ids, refBus?.lat, refBus?.lon) : null
    const viewStops = shape
      ? shape.s.map((x, i) => ({ id: `g${i}`, stop_name: x[0], stop_index: i + 1, latitude: x[1], longitude: x[2] }))
      : stops
    const rtIdx = !selBus ? 0
      : shape && selBus.lat != null && selBus.lon != null ? currentStopOnShape(shape, selBus.lat, selBus.lon)
      : currentIdx
    const mapBuses = buses.map(b => ({
      id: b.id, registration: b.registration,
      lat: b.lat != null && b.lon != null ? snapToShape(shape, b.lat, b.lon)[0] : b.lat,
      lon: b.lat != null && b.lon != null ? snapToShape(shape, b.lat, b.lon)[1] : b.lon,
      track_state: b.track_state, last_gps_update: b.last_gps_update,
      tip: `${b.registration} · ${ageLabel(b.last_gps_update)}`,
    }))
    return (
      <div className="phone-shell" style={{ display: 'flex', flexDirection: 'column', height: '100dvh', minHeight: 0, overflow: 'hidden' }}>
        <StatusBar />
        <div style={{ background: 'var(--blue)', padding: '8px 14px 12px', display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
          <button onClick={() => nav(-1)} style={{ width: 32, height: 32, borderRadius: '50%', background: 'rgba(255,255,255,0.15)', border: 'none', color: 'white', fontSize: 16, cursor: 'pointer', flexShrink: 0 }}>←</button>
          <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 22, fontWeight: 700, color: 'white', lineHeight: 1 }}>{route.route_no}</div>
          <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.8)', minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{route.from_stop} – {route.to_stop}</div>
        </div>

        <div style={{ flex: 1, position: 'relative', minHeight: 160 }}>
          <LiveMap fitKey={`${route.route_no}:${shape ? 'g' : 's'}`} stops={viewStops} path={shape?.p} buses={mapBuses} selectedId={selBus?.id}
            onSelect={id => { const b = buses.find(x => x.id === id); if (b) setSelBus(b) }} />
          {buses.length === 0 && (
            <div style={{ position: 'absolute', top: 12, left: '50%', transform: 'translateX(-50%)', background: 'white', borderRadius: 20, padding: '6px 14px', fontSize: 12, fontWeight: 600, color: 'var(--text)', boxShadow: '0 2px 10px rgba(0,0,0,0.2)', zIndex: 500, whiteSpace: 'nowrap' }}>
              {t('noLiveBusNow')}
            </div>
          )}
        </div>

        <div style={{
          position: 'relative', zIndex: 600, background: 'white', borderRadius: '18px 18px 0 0', marginTop: -14,
          boxShadow: '0 -6px 24px rgba(13,43,94,0.18)', display: 'flex', flexDirection: 'column',
          height: sheetOpen ? '46%' : 118, transition: 'height .35s cubic-bezier(.2,.8,.2,1)', flexShrink: 0,
        }}>
          <button onClick={() => setSheetOpen(o => !o)} aria-label="Toggle details"
            style={{ background: 'none', border: 'none', padding: '8px 0 4px', cursor: 'pointer', flexShrink: 0 }}>
            <div style={{ width: 38, height: 4, borderRadius: 2, background: '#D1DCF0', margin: '0 auto' }} />
          </button>

          {buses.length > 1 && (
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto', padding: '0 14px 8px', flexShrink: 0 }}>
              {buses.map(b => (
                <button key={b.id} onClick={() => setSelBus(b)} style={{
                  padding: '5px 12px', borderRadius: 20, whiteSpace: 'nowrap', fontSize: 11, fontWeight: 600, cursor: 'pointer',
                  border: `1.5px solid ${selBus?.id === b.id ? 'var(--blue)' : '#E2E8F0'}`,
                  background: selBus?.id === b.id ? 'var(--blue)' : 'white',
                  color: selBus?.id === b.id ? 'white' : 'var(--text)', transition: 'all .2s ease',
                }}>{b.registration}</button>
              ))}
            </div>
          )}

          <div style={{ padding: '0 16px 8px', flexShrink: 0 }}>
            {selBus ? (
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 20, fontWeight: 700, color: 'var(--text)' }}>{selBus.registration}</span>
                <span style={{ fontSize: 12, color: 'var(--mute)' }}>Last updated {ageLabel(selBus.last_gps_update)}</span>
              </div>
            ) : (
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--mute)' }}>{t('noLiveBusNow')}</div>
            )}
          </div>

          <div style={{ flex: 1, overflowY: 'auto', padding: '0 16px 12px', borderTop: '1px solid #F0F4FA' }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--mute)', textTransform: 'uppercase' as const, letterSpacing: 0.5, margin: '10px 0 8px' }}>{t('stopsLabel')}</div>
            <div style={{ position: 'relative', paddingLeft: 26 }}>
              {viewStops.map((stop, idx) => {
                const isLast = idx === viewStops.length - 1
                const passed = !!selBus && stop.stop_index < rtIdx
                const here = !!selBus && stop.stop_index === rtIdx
                return (
                  <div key={stop.id} style={{ position: 'relative', paddingBottom: isLast ? 0 : 16 }}>
                    {!isLast && <div style={{ position: 'absolute', left: -17, top: 14, bottom: -2, width: 2, background: passed ? '#1A7A4A' : '#E2E8F0' }} />}
                    <div style={{
                      position: 'absolute', left: -24, top: 2, width: here ? 16 : 12, height: here ? 16 : 12,
                      marginLeft: here ? -2 : 0, borderRadius: '50%', boxSizing: 'border-box',
                      background: here ? 'var(--blue)' : passed ? '#1A7A4A' : 'white',
                      border: `2.5px solid ${here ? 'var(--blue)' : passed ? '#1A7A4A' : '#D1DCF0'}`,
                      boxShadow: here ? '0 0 0 4px rgba(27,58,107,0.18)' : 'none',
                    }} />
                    <div style={{ fontSize: here ? 14 : 13, fontWeight: here ? 700 : 500, color: here ? 'var(--blue)' : passed ? '#1A7A4A' : 'var(--text)', lineHeight: '18px' }}>{stop.stop_name}</div>
                  </div>
                )
              })}
            </div>
            <div style={{ fontSize: 11, color: 'var(--mute)', marginTop: 16 }}>{t('onHoldNote')}</div>
            <div style={{ fontSize: 10, color: 'var(--mute)', marginTop: 6 }}>
              <a href={RT_ATTRIBUTION_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--mute)' }}>{t('liveSource')}</a>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const baseFare  = Math.round(route.distance_km * (FARE_RATES[route.bus_type] || 2))
  // The reservation fee was an app-side invention (no column backs it) and is
  // no longer displayed, so it is out of the total too — otherwise the screen
  // would show Base ₹54 and Total ₹64 with nothing accounting for the ₹10.
  const totalFare = baseFare

  const statusMap: Record<string, { label: string; bg: string; color: string }> = {
    running:   { label: 'Running',   bg: '#E8F5E9', color: '#1A7A4A' },
    delayed:   { label: `Delayed ${selBus?.delay_mins || 0} min`, bg: '#FFF3E0', color: '#E65100' },
    depot:     { label: 'At Depot',  bg: '#F3F4F6', color: '#7A8BA6' },
    breakdown: { label: 'Breakdown', bg: '#FDECEA', color: '#C0392B' },
  }
  const statusInfo = statusMap[selBus?.status || 'depot'] || statusMap.depot

  // Determine bus status: from IST time for scheduled buses (more accurate than DB status),
  // but from the DB status directly for live-GPS buses, which have no schedule to compare against.
  const now = nowISTMins()
  const depMins = selBus ? timeStrToMins(selBus.departure_time) : 0
  const arrMins = selBus ? timeStrToMins(selBus.arrival_time) : 0
  const isCurrentlyRunning = busIsLiveGPS ? selBus?.status === 'running' : !!(selBus && depMins <= now && now <= arrMins)
  const hasNotDeparted = busIsLiveGPS ? selBus?.status === 'depot' : !!(selBus && now < depMins)
  const hasCompleted = busIsLiveGPS ? false : !!(selBus && now > arrMins)

  return (
    <div className="phone-shell">
      <StatusBar />

      {/* HEADER */}
      <div style={{ background: 'var(--blue)', padding: '14px 16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <button onClick={() => nav(-1)} style={{ width: 30, height: 30, borderRadius: '50%', background: 'rgba(255,255,255,0.15)', border: 'none', color: 'white', fontSize: 16, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>←</button>
          <div style={{ flex: 1 }}>
            <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 26, fontWeight: 700, color: 'white', lineHeight: 1 }}>{route.route_no}</div>
            <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.65)', marginTop: 2 }}>{route.from_stop} – {route.to_stop}</div>
          </div>
          <div style={{ background: 'rgba(255,255,255,0.12)', borderRadius: 20, padding: '4px 10px', display: 'flex', alignItems: 'center', gap: 4 }}>
            <div className="live-dot" />
            <span style={{ fontSize: 11, fontWeight: 600, color: 'white' }}>LIVE · {lastSync}s AGO</span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ background: 'var(--light)', color: 'var(--blue)', fontSize: 11, fontWeight: 600, padding: '4px 10px', borderRadius: 20 }}>
            {busIsLiveGPS ? '🛰️ Live GPS — no fixed timetable' : `🕐 ${selBus?.departure_time || '--'} → ${selBus?.arrival_time || '--'}`}
          </div>
          <div style={{ background: '#FFF8E1', color: '#9A6700', fontSize: 11, fontWeight: 600, padding: '4px 10px', borderRadius: 20 }}>City Bus</div>
          <div style={{ background: '#E8F5E9', color: '#1A7A4A', fontSize: 11, fontWeight: 600, padding: '4px 10px', borderRadius: 20 }}>
            {formatDuration(route.duration_mins)}
          </div>
          <div style={{
            background: isCurrentlyRunning ? '#E8F5E9' : hasCompleted ? '#F3F4F6' : hasNotDeparted ? '#EFF6FF' : '#F3F4F6',
            color: isCurrentlyRunning ? '#1A7A4A' : hasCompleted ? '#6B7280' : hasNotDeparted ? '#1B3A6B' : '#7A8BA6',
            fontSize: 11, fontWeight: 600, padding: '4px 10px', borderRadius: 20
          }}>
            {isCurrentlyRunning && <span className="live-dot" style={{ width: 5, height: 5, marginRight: 3 }} />}
            {isCurrentlyRunning ? 'Running'
              : hasCompleted    ? '✓ Trip completed'
              : hasNotDeparted  ? `Departs in ${depMins - now} min`
              : statusInfo.label}
          </div>
        </div>
      </div>

      {/* BUS SELECTOR */}
      {buses.length > 1 && (
        <div style={{ background: 'white', padding: '10px 14px', borderBottom: '1px solid #EEF2F8' }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--mute)', marginBottom: 6, textTransform: 'uppercase' as const, letterSpacing: 0.3 }}>
            {(() => {
              const nowM = nowISTMins()
              const active = buses.filter(b => {
                if (!hasSchedule(b)) return true
                const arr = timeStrToMins(b.arrival_time)
                return nowM <= arr || b.status === 'breakdown' || b.status === 'delayed'
              }).length
              const total = buses.length
              return active < total
                ? `Select bus — ${active} active · ${total - active} completed`
                : `Select bus — ${total} available`
            })()}
          </div>
          <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 4 }}>
            {buses.map(b => {
              const bLiveGPS   = !hasSchedule(b)
              const bDep = timeStrToMins(b.departure_time)
              const bArr = timeStrToMins(b.arrival_time)
              const bRunning   = bLiveGPS ? b.status === 'running' : bDep <= now && now <= bArr
              const bCompleted = bLiveGPS ? false : now > bArr && b.status !== 'breakdown' && b.status !== 'delayed'
              const bUpcoming  = bLiveGPS ? false : bDep > now
              return (
                <button key={b.id} onClick={() => setSelBus(b)} style={{
                  padding: '5px 12px', borderRadius: 20,
                  border: `1.5px solid ${selBus?.id === b.id ? 'var(--blue)' : bCompleted ? '#E5E7EB' : '#E2E8F0'}`,
                  background: selBus?.id === b.id ? 'var(--blue)' : bRunning ? '#E8F5E9' : bCompleted ? '#F9FAFB' : 'white',
                  color: selBus?.id === b.id ? 'white' : bRunning ? '#1A7A4A' : bCompleted ? '#9CA3AF' : 'var(--text)',
                  fontSize: 11, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap',
                  textDecoration: bCompleted ? 'line-through' : 'none',
                  opacity: bCompleted ? 0.6 : 1,
                }}>
                  {bRunning && <span className="live-dot" style={{ width: 5, height: 5, marginRight: 3 }} />}
                  {bCompleted && <span style={{ marginRight: 3 }}>✓</span>}
                  {b.registration} · {bLiveGPS ? '🛰️ GPS' : b.departure_time}
                  {bCompleted ? ' (done)' : ''}
                </button>
              )
            })}
          </div>
        </div>
      )}

      <div className="scrollable" style={{ maxHeight: 'calc(100dvh - 220px)' }}>

        {/* Completed trip banner — only shown if user manually selects a completed bus */}
        {busCompleted && (
          <div style={{
            margin: '12px 14px 0', padding: '12px 14px',
            background: '#F0FDF4', border: '1.5px solid #86EFAC',
            borderRadius: 10, display: 'flex', alignItems: 'center', gap: 10,
          }}>
            <span style={{ fontSize: 20 }}>✅</span>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#166534' }}>
                Trip completed — arrived at {selBus?.arrival_time}
              </div>
              <div style={{ fontSize: 11, color: '#4ade80', marginTop: 2 }}>
                Showing route history. Select an upcoming bus above for live tracking.
              </div>
            </div>
          </div>
        )}

        {/* ROUTE TRACKER — IST-correct */}
        <div style={{ background: 'white', margin: 14, borderRadius: 12, padding: 16, boxShadow: 'var(--shadow)' }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--mute)', textTransform: 'uppercase' as const, letterSpacing: 0.5, marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>🚌 {t('liveRoute')} — Bus Position & Stops</span>
            <span style={{ fontSize: 10, color: 'var(--blue)', fontWeight: 500 }}>LIVE · {lastSync}s AGO</span>
          </div>

          {stops.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 20, color: 'var(--mute)', fontSize: 13 }}>Stop data loading...</div>
          ) : (
            <div style={{ position: 'relative', paddingLeft: 44 }}>
              {stops.map((stop, idx) => {
                const isLast        = idx === stops.length - 1
                const isPassed      = stop.stop_index < currentIdx
                const isCurrent     = stop.stop_index === currentIdx
                const isDestination = isLast

                // ── Stop time calculated from IST for scheduled buses; live-GPS buses
                //    have no timetable to derive a time from, so show a GPS marker instead ──
                const stopTime = busIsLiveGPS
                  ? (isPassed ? '✓ Passed' : isCurrent ? '📍 Bus here now' : '—')
                  : selBus
                  ? calcStopTime(
                      selBus.departure_time,
                      selBus.arrival_time,
                      stop.stop_index,
                      totalStops,
                      selBus.delay_mins || 0
                    )
                  : '--:--'

                let circleStyle: React.CSSProperties = {
                  width: 20, height: 20, borderRadius: '50%',
                  border: '2.5px solid #D1DCF0', background: 'white',
                  zIndex: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                }
                let innerDot = null
                let nameStyle: React.CSSProperties = { fontSize: 13, fontWeight: 500, color: 'var(--text)', lineHeight: '20px' }
                let badge = null
                let connStyle: React.CSSProperties = { width: 3, flex: 1, minHeight: 28, background: '#E2E8F0' }

                if (isPassed) {
                  circleStyle = { ...circleStyle, background: '#E8F5E9', borderColor: '#1A7A4A' }
                  innerDot = <div style={{ width: 8, height: 8, borderRadius: '50%', background: '#1A7A4A' }} />
                  nameStyle = { ...nameStyle, color: '#1A7A4A' }
                  connStyle = { ...connStyle, background: '#1A7A4A' }
                } else if (isCurrent) {
                  circleStyle = { ...circleStyle, width: 24, height: 24, background: 'var(--blue)', borderColor: 'var(--blue)', boxShadow: '0 0 0 4px rgba(27,58,107,0.18)' }
                  innerDot = <div style={{ width: 8, height: 8, borderRadius: '50%', background: 'white' }} />
                  nameStyle = { ...nameStyle, fontWeight: 700, color: 'var(--blue)', fontSize: 14 }
                  badge = null  // Blue filled circle is sufficient — no text badge needed
                  connStyle = { ...connStyle, background: 'linear-gradient(to bottom, var(--blue), #E2E8F0)' }
                } else if (isDestination && !isPassed && !isCurrent) {
                  nameStyle = { ...nameStyle, fontWeight: 600 }
                  badge = null  // Red circle and DESTINATION label in stop name is sufficient
                }

                return (
                  <div key={stop.id} style={{ position: 'relative', display: 'flex', alignItems: 'flex-start', marginBottom: 0 }}>
                    <div style={{ position: 'absolute', left: -44, top: 0, width: 44, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                      <div style={circleStyle}>{innerDot}</div>
                      {!isLast && <div style={connStyle} />}
                    </div>
                    <div style={{ paddingBottom: isLast ? 4 : 24, flex: 1 }}>
                      <div style={nameStyle}>{stop.stop_name}{badge}</div>
                      <div style={{ fontSize: 11, color: 'var(--mute)', marginTop: 1 }}>
                        {stopTime}{stop.landmark ? ` · ${stop.landmark}` : ''}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* LIVE STATUS + OCCUPANCY (on hold) */}
        <div style={{ background: 'white', margin: '0 14px 14px', borderRadius: 12, padding: 14, boxShadow: 'var(--shadow)' }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--mute)', textTransform: 'uppercase' as const, letterSpacing: 0.5, marginBottom: 10 }}>
            🛰️ {t('liveTracking')}
          </div>
          {rtOn && !selBus && (
            <div style={{ fontSize: 13, color: 'var(--text)', fontWeight: 600 }}>{t('noLiveBuses')}</div>
          )}
          {selBus && busIsLiveGPS && (
            <div style={{ fontSize: 13, fontWeight: 600, color: selBus.track_state === 'last_seen' ? '#9A6700' : '#1A7A4A' }}>
              {selBus.track_state === 'last_seen' && selBus.last_gps_update
                ? `⚠ ${t('lastSeen')} · ${Math.max(1, Math.floor((Date.now() - new Date(selBus.last_gps_update).getTime()) / 60000))} min`
                : `${t('updatingLive')}`}
            </div>
          )}
          <div style={{ fontSize: 12, color: 'var(--mute)', marginTop: 8 }}>📊 {t('occupancyHold')}</div>
          {rtOn && (
            <div style={{ fontSize: 10, color: 'var(--mute)', marginTop: 10 }}>
              <a href={RT_ATTRIBUTION_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--mute)' }}>{t('liveSource')}</a>
            </div>
          )}
        </div>

        {/* FARE — on hold */}
        <div style={{ background: 'white', margin: '0 14px 14px', borderRadius: 12, padding: 14, boxShadow: 'var(--shadow)' }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--mute)', textTransform: 'uppercase' as const, letterSpacing: 0.5, marginBottom: 8 }}>
            🎫 {t('fareBreakdown')}
          </div>
          <div style={{ fontSize: 12, color: 'var(--mute)' }}>{t('fareHold')}</div>
        </div>

        <div style={{ height: 100 }} />
      </div>

      {/* BOOK BAR */}
      <div style={{ position: 'fixed', bottom: 0, left: '50%', transform: 'translateX(-50%)', width: '100%', maxWidth: 390, background: 'white', borderTop: '1px solid #EEF2F8', padding: '12px 14px', display: 'flex', gap: 10, zIndex: 100, boxShadow: '0 -4px 20px rgba(13,43,94,0.08)' }}>
        <button style={{ width: 48, background: 'var(--light)', border: 'none', borderRadius: 10, color: 'var(--blue)', fontSize: 18, cursor: 'pointer' }}
          onClick={() => navigator.share && navigator.share({ title: `Bus ${routeNo}`, url: window.location.href })}>↗</button>
        {booked ? (
          <div style={{ flex: 1, padding: '13px', background: '#E8F5E9', borderRadius: 10, textAlign: 'center', fontFamily: 'Rajdhani,sans-serif', fontSize: 16, fontWeight: 700, color: '#1A7A4A' }}>
            ✓ Pass Requested — Check ePass section
          </div>
        ) : (
          <button className="btn-primary" style={{ flex: 1, padding: '13px' }}
            onClick={() => { setBooked(true); nav('/epass') }}>
            🎫 {t('bookGetPass')}
          </button>
        )}
      </div>
    </div>
  )
}
