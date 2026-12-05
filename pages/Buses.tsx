import { useState, useEffect, useCallback } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useLang } from '../i18n/LanguageContext'
import { supabase } from '../lib/supabase'
import StatusBar from './StatusBar'
import { getRtConfig, isRouteDisabled, fetchLiveBuses, fetchAllLive, getGtfsToApp, gtfsLabel, getMappedRoutes, RT_ATTRIBUTION_URL } from '../lib/tracking'
import { useRequireCity } from '../hooks/useRequireCity'
import { cityName } from '../lib/cities'
import { loadShapes, routeInfo, routesBetween, matchBetween, classifyBus, loadTimetable, upcomingAtStop, type StopMatch, type Upcoming, type TTFile } from '../lib/shapes'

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
  last_gps_update: string
  track_state?: string   // live | last_seen — set for real feed buses only
  mins?: number
  leg?: 'ahead' | 'passed'   // from→to search: yet to reach / already past the "from" stop
  away?: number              // metres to (ahead) or since (passed) the "from" stop
}

interface RouteGroup {
  tone?: 'green' | 'grey' | 'none'   // from→to search: green = a live bus is yet to reach "from", grey = all have passed it
  near?: number                      // metres until the nearest approaching bus reaches "from"
  nAhead?: number
  nPassed?: number
  route_no: string
  route_name: string
  from_stop: string
  to_stop: string
  bus_type: string
  ac: boolean
  depot: string
  capacity: number
  fleet_size: number
  distance_km: number
  duration_mins: number
  buses: BusRow[]
  feed_id?: string          // set for routes that exist only in the reclaim.city feed (no app route)
  ftype?: string            // bus type as given by the reclaim.city feed (City Ordinary, Metro Express, ...)
  stopText?: string         // lower-case stop names of the route, '|'-joined, for stop-name search
  pub?: string              // public route number (e.g. 400) when the schedule data carries one; route_no is then the reclaim code
  next?: Upcoming[]         // from→to search: the next scheduled trips passing the "from" stop
}
interface Sched { list: Upcoming[]; from: string; to: string; tt: TTFile }

const BUS_TYPE_LABELS: Record<string, string> = {
  city_ordinary: 'City Ordinary',
  metro_express: 'Metro Express',
  metro_luxury:  'Metro Luxury',
}
const STATUS_COLORS: Record<string, string> = {
  running: '#1B3A6B', delayed: '#E65100', depot: '#7A8BA6', breakdown: '#C0392B',
}
const STATUS_BG: Record<string, string> = {
  running: '#EFF6FF', delayed: '#FFF3E0', depot: '#F3F4F6', breakdown: '#FDECEA', completed: '#F3F4F6',
}
const STATUS_COLORS_COMPLETED = '#9CA3AF'  // grey for completed

function minsToHHMM(mins: number) {
  const h = Math.floor(mins / 60), m = mins % 60
  if (h === 0) return `${m} min`
  return m > 0 ? `${h}h ${m}min` : `${h}h`
}

// Current IST time in minutes since midnight
const UPCOMING_WINDOW_MIN = 60   // from→to search: scheduled buses are shown only if they reach the stop within this many minutes
const PASSED_KEEP_MIN = 10       // …and a live bus that has already passed the stop stays on the list for this long
function fmtClock(m: number): string {
  const h = Math.floor(m / 60) % 24, mm = m % 60
  return `${h % 12 || 12}:${String(mm).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`
}
function waitText(w: number): string {
  if (w <= 0) return 'now'
  if (w < 60) return `in ${w} min`
  return `in ${Math.floor(w / 60)}h ${w % 60}m`
}

function nowISTMins(): number {
  const ist = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }))
  return ist.getHours() * 60 + ist.getMinutes()
}
function timeToMins(t: string): number {
  if (!t) return 0
  const [h, m] = t.split(':').map(Number)
  return h * 60 + m
}

// A bus with no departure_time/arrival_time is a REAL GPS-TRACKED bus (route 2047 style) —
// it has no fixed timetable, so it must never be judged by the clock. Its position and
// status come straight from the database (current_stop_index, status), written by the
// phone/device GPS + Haversine pipeline. hasSchedule() is the single switch between the
// two display modes: "simulated by clock" vs "live GPS, trust the DB".
function hasSchedule(bus: BusRow): boolean {
  return !!bus.departure_time && !!bus.arrival_time
}

// Live GPS bus, no timetable — 5+ minutes since its last GPS push means the
// occupancy/position figures shown could be stale (signal drop, tracker
// closed, etc.). Only meaningful for buses with no schedule; a scheduled
// bus's occupancy comes from ePoS/time-of-day estimates, not a GPS feed.
const STALE_THRESHOLD_MINS = 5
function gpsAgeMins(bus: BusRow): number | null {
  if (hasSchedule(bus) || !bus.last_gps_update) return null
  return Math.floor((Date.now() - new Date(bus.last_gps_update).getTime()) / 60000)
}
function isStaleGPS(bus: BusRow): boolean {
  if (bus.track_state) return bus.track_state === 'last_seen'  // real feed: server-side freshness state
  const age = gpsAgeMins(bus)
  return age !== null && age >= STALE_THRESHOLD_MINS
}
function staleLabel(bus: BusRow): string {
  const age = gpsAgeMins(bus)
  if (age === null) return ''
  if (age < 1) return 'just now'
  if (age === 1) return '1 min ago'
  if (age < 60) return `${age} min ago`
  return `${Math.floor(age / 60)}h ${age % 60}m ago`
}

// Show bus if: mid-journey, departing within window, delayed, breakdown
// NEVER show completed trips (arrival time passed)
// window: 60 min for live view, 180 min for route search results
function isRelevantBus(bus: BusRow, windowMins = 60): boolean {
  // Live GPS bus, no timetable — always relevant, regardless of what time it is
  if (!hasSchedule(bus)) return true
  const now = nowISTMins()
  const dep = timeToMins(bus.departure_time)
  const arr = timeToMins(bus.arrival_time)
  // Completed trip — exclude unless breakdown/delayed
  if (now > arr && bus.status !== 'delayed' && bus.status !== 'breakdown') return false
  if (dep <= now && now <= arr) return true               // mid-journey right now
  if (dep > now && dep - now <= windowMins) return true  // departing within window
  if (bus.status === 'delayed') return true
  if (bus.status === 'breakdown') return true
  return false
}

// Label for completed trips
function tripLabel(bus: BusRow): string {
  if (!hasSchedule(bus)) {
    if (bus.status === 'delayed') return 'DELAYED'
    if (bus.status === 'breakdown') return 'BREAKDOWN'
    return bus.status === 'running' ? 'LIVE' : (bus.status || 'LIVE').toUpperCase()
  }
  const now = nowISTMins()
  const arr = timeToMins(bus.arrival_time)
  if (now > arr && bus.status !== 'breakdown' && bus.status !== 'delayed') return 'COMPLETED'
  if (bus.status === 'running') return 'RUNNING'
  if (bus.status === 'delayed') return 'DELAYED'
  if (bus.status === 'breakdown') return 'BREAKDOWN'
  return departsIn(bus)
}

function departsIn(bus: BusRow): string {
  if (!hasSchedule(bus)) {
    if (bus.status === 'delayed') return `Delayed ${bus.delay_mins || 0} min`
    return bus.status === 'running' ? 'Live GPS tracking' : 'Awaiting departure'
  }
  const now = nowISTMins()
  const dep = timeToMins(bus.departure_time)
  const arr = timeToMins(bus.arrival_time)
  if (now > arr && bus.status !== 'breakdown' && bus.status !== 'delayed') return 'Trip completed'
  if (dep <= now && now <= arr) return 'En Route'
  if (bus.status === 'delayed') return `Delayed ${bus.delay_mins || 0} min`
  const diff = dep - now
  if (diff <= 0) return 'En Route'
  if (diff < 60) return `${diff} min`
  return `${Math.floor(diff / 60)}h ${diff % 60}m`
}

// Fuzzy match: does stopName contain query?
function matchStop(stopName: string, query: string): boolean {
  if (!query || !stopName) return false
  const s = stopName.toLowerCase().trim()
  const q = query.toLowerCase().trim()
  if (s.includes(q)) return true
  return s.split(/[\s,\-]+/).some(w => w.startsWith(q))
}

export default function Buses() {
  const { t, lang } = useLang()
  const city = useRequireCity()
  const nav = useNavigate()
  const [params] = useSearchParams()

  const fromParam  = params.get('from')  || ''
  const toParam    = params.get('to')    || ''
  const routeParam = params.get('route') || ''

  const [groups, setGroups]           = useState<RouteGroup[]>([])
  const [loading, setLoading]         = useState(true)
  const [lastSync, setLastSync]       = useState(0)
  const [typeFilter, setTypeFilter]   = useState('all')
  const [quickFilter, setQuickFilter] = useState('all')
  const [routeSearch, setRouteSearch] = useState(routeParam || '')
  const [expanded, setExpanded]       = useState<Record<string, boolean>>({})
  const [rtOn, setRtOn]               = useState(false)
  const [mapped, setMapped]           = useState<Set<string>>(new Set())
  const [sched, setSched]             = useState<Sched | null>(null)   // from→to search: upcoming scheduled buses

  const fetchData = useCallback(async () => {
    setLoading(true)
    try {
      let matchedRoutes: RouteGroup[] = []
      let schedOut: Sched | null = null
      let feedRids: Set<string> | null = null   // feed routes serving from -> to (stop-name search)
      const cfg = await getRtConfig()
      setRtOn(cfg.enabled)
      if (cfg.enabled) setMapped(await getMappedRoutes())

      if (routeParam) {
        // ── Route number search ───────────────────────────────────────────────
        const { data: rd } = await supabase
          .from('routes')
          .select('route_no,route_name,from_stop,to_stop,bus_type,ac,depot,capacity,fleet_size,distance_km,duration_mins')
          .ilike('route_no', `%${routeParam}%`)
          .limit(20)
        matchedRoutes = (rd || []).map(r => ({ ...r, buses: [] }))

      } else if (fromParam && toParam && cfg.enabled) {
        // ── Stop-to-stop search on the reclaim.city feed's own stop names (direction-aware) ──
        const [sf, toApp] = await Promise.all([loadShapes(), getGtfsToApp()])
        const rids = sf ? routesBetween(sf, fromParam, toParam) : []
        feedRids = new Set(rids)
        const appNos = [...new Set(rids.map(r => toApp[r]).filter(Boolean))]
        if (appNos.length > 0) {
          const { data: rd } = await supabase
            .from('routes')
            .select('route_no,route_name,from_stop,to_stop,bus_type,ac,depot,capacity,fleet_size,distance_km,duration_mins')
            .in('route_no', appNos)
          matchedRoutes = (rd || []).map(r => ({ ...r, buses: [] }))
        }

      } else if (fromParam && toParam) {
        // ── Stop-to-stop search — accurate direction-aware matching ───────────
        const [{ data: allRoutes }, { data: fromStops }, { data: toStops }] = await Promise.all([
          supabase.from('routes').select('route_no,route_name,from_stop,to_stop,bus_type,ac,depot,capacity,fleet_size,distance_km,duration_mins').limit(300),
          supabase.from('bus_stops').select('route_no,stop_index').ilike('stop_name', `%${fromParam}%`),
          supabase.from('bus_stops').select('route_no,stop_index').ilike('stop_name', `%${toParam}%`),
        ])

        // Build min stop_index maps
        const fromMap: Record<string, number> = {}
        const toMap:   Record<string, number> = {}
        ;(fromStops || []).forEach(s => {
          if (fromMap[s.route_no] === undefined || s.stop_index < fromMap[s.route_no])
            fromMap[s.route_no] = s.stop_index
        })
        ;(toStops || []).forEach(s => {
          if (toMap[s.route_no] === undefined || s.stop_index > toMap[s.route_no])
            toMap[s.route_no] = s.stop_index
        })

        const validNos = new Set<string>()
        ;(allRoutes || []).forEach(r => {
          const fi = fromMap[r.route_no], ti = toMap[r.route_no]
          // Stops found on route and from comes before to
          if (fi !== undefined && ti !== undefined && fi < ti) { validNos.add(r.route_no); return }
          // Fallback: endpoint match
          if ((matchStop(r.from_stop, fromParam) && matchStop(r.to_stop, toParam)) ||
              (matchStop(r.to_stop, fromParam)   && matchStop(r.from_stop, toParam))) {
            validNos.add(r.route_no)
          }
        })
        matchedRoutes = (allRoutes || [])
          .filter(r => validNos.has(r.route_no))
          .map(r => ({ ...r, buses: [] }))

      } else {
        // No search params — show all routes
        const { data: rd } = await supabase
          .from('routes')
          .select('route_no,route_name,from_stop,to_stop,bus_type,ac,depot,capacity,fleet_size,distance_km,duration_mins')
          .limit(120)
        matchedRoutes = (rd || []).map(r => ({ ...r, buses: [] }))
      }

      // Routes switched off in app_config (e.g. 2047) are hidden everywhere
      matchedRoutes = matchedRoutes.filter(r => !isRouteDisabled(cfg, r.route_no))
      if (!cfg.enabled && matchedRoutes.length === 0) { setGroups([]); setLoading(false); return }   // feed on: the list comes from the feed itself

      // ── Fetch buses ─────────────────────────────────────────────────────────
      const routeNos = matchedRoutes.map(r => r.route_no)
      // Feed ON  → real buses from the reclaim.city feed (rt_* tables, matched to routes via route_xwalk)
      // Feed OFF → legacy demo `buses` table (unchanged)
      let busData: BusRow[] | null = null
      if (cfg.enabled) {
        try { busData = await fetchLiveBuses(routeNos) } catch (e) { console.error(e); busData = [] }
      } else {
        const { data } = await supabase
          .from('buses')
          .select('id,registration,route_no,status,current_stop_index,seats_occupied,departure_time,arrival_time,delay_mins,last_gps_update')
          .in('route_no', routeNos)
          .order('departure_time', { ascending: true })
        busData = data
      }

      // ── Assign buses to routes, filter to relevant only ─────────────────────
      // Only real buses from the buses table — no timetable synthesis
      const grouped: RouteGroup[] = matchedRoutes.map(r => {
        const allBuses = (busData || []).filter(b => b.route_no === r.route_no)

        const window = (fromParam && toParam) ? 180 : 60
        const relevant = allBuses.filter(b => isRelevantBus(b, window))
        // If no relevant buses, show next 2 upcoming
        const display = relevant.length > 0
          ? relevant
          : allBuses.filter(b => timeToMins(b.departure_time) > nowISTMins()).slice(0, 2)
        return { ...r, buses: display }
      // Feed ON: keep every matched route, even with no live bus, so search and the list never hide a route.
      }).filter(g => cfg.enabled || g.buses.length > 0)

      // Feed ON: add the Vizag routes (the 275 city-area routes in the reclaim.city GTFS) that your app
      // does not have, with their live buses, and tag every group with the feed's own bus type + stop names
      // (used by the type dropdown and the stop-name search).
      if (cfg.enabled) {
        try {
          const [all, toApp, sf, bs] = await Promise.all([
            fetchAllLive(cfg, cfg.staleAfterS), getGtfsToApp(), loadShapes(),
            supabase.from('bus_stops').select('route_no,stop_name').limit(4000),
          ])
          const vz = new Set(sf?.vz || [])
          const stopsOfRoute: Record<string, Set<string>> = {}
          for (const sh of Object.values(sf?.shapes || {})) {
            const set = (stopsOfRoute[sh.r] ||= new Set())
            sh.s.forEach(x => set.add(x[0].toLowerCase()))
          }
          const appStops: Record<string, string[]> = {}
          for (const r of bs.data || []) (appStops[r.route_no] ||= []).push(String(r.stop_name).toLowerCase())
          const gtfsOfApp: Record<string, string[]> = {}
          Object.entries(toApp).forEach(([g, a]) => (gtfsOfApp[a] ||= []).push(g))

          for (const g of grouped) {
            const ids = gtfsOfApp[g.route_no] || []
            g.ftype = ids.map(i => sf?.routes[i]?.[2]).find(Boolean) || undefined
            g.stopText = [...(appStops[g.route_no] || []), ...ids.flatMap(i => [...(stopsOfRoute[i] || [])])].join('|')
          }

          {
            // from→to search: only buses running that way, each marked "yet to reach" or "already passed" the from stop
            const matchesByRoute: Record<string, StopMatch[]> = {}
            if (sf && fromParam && toParam) for (const m of matchBetween(sf, fromParam, toParam)) (matchesByRoute[m.shape.r] ||= []).push(m)
            // scheduled buses passing "from" (timetable + each stop's offset along the route)
            const nextByRoute: Record<string, Upcoming[]> = {}
            const allMatches = Object.values(matchesByRoute).flat()
            if (sf && fromParam && toParam && allMatches.length) {
              const tt = await loadTimetable()
              if (tt) {
                const list = upcomingAtStop(sf, tt, allMatches, nowISTMins(), UPCOMING_WINDOW_MIN)
                for (const u of list) { const a = (nextByRoute[u.rid] ||= []); if (a.length < 3) a.push(u) }
                const m0 = allMatches[0]
                schedOut = { list, tt, from: m0.shape.s[m0.fi][0], to: m0.shape.s[m0.ti][0] }
              }
            }
            const legOf: Record<string, { leg: 'ahead' | 'passed'; away: number; mins: number }> = {}
            const byRoute: Record<string, typeof all> = {}
            for (const b of all) {
              if (!b.route_id || !vz.has(b.route_id)) continue
              if (sf && fromParam && toParam) {
                const ms = matchesByRoute[b.route_id]
                const c = ms ? classifyBus(sf, ms, b) : null
                if (!c) continue                                          // other direction, or trip already finished
                if (c.leg === 'passed' && c.mins > PASSED_KEEP_MIN) continue   // passed the stop long ago: not useful any more
                legOf[b.registration] = c
              }
              ;(byRoute[b.route_id] ||= []).push(b)
            }
            // every Vizag route without an app match: with its live buses, or empty (shown only when searching)
            const feedGroups: RouteGroup[] = []
            for (const rid of vz) {
              if (feedRids && !feedRids.has(rid)) continue   // stop search: only routes that serve from -> to
              if (fromParam && toParam && !(byRoute[rid]?.length) && !nextByRoute[rid]?.length) continue   // nothing live and nothing due within the hour
              const info = routeInfo(sf, rid) || gtfsLabel(rid)
              const pubNo = 'num' in info ? (info as { num: string }).num : info.code
              if (routeParam && !info.code.toUpperCase().includes(routeParam.toUpperCase()) && !pubNo.toUpperCase().includes(routeParam.toUpperCase())) continue   // route-number search (public number or reclaim code)
              const list = (byRoute[rid] || []).sort((a, b) => {
                const la = legOf[a.registration], lb = legOf[b.registration]
                if (la && lb) return (la.leg === lb.leg ? 0 : la.leg === 'ahead' ? -1 : 1) || (la.away - lb.away)
                return new Date(b.feed_ts).getTime() - new Date(a.feed_ts).getTime()
              })
              const nAhead = list.filter(b => legOf[b.registration]?.leg === 'ahead').length
              const nPassed = list.filter(b => legOf[b.registration]?.leg === 'passed').length
              feedGroups.push({
                tone: list.length === 0 ? 'none' : (fromParam && toParam) ? (nAhead > 0 ? 'green' : 'grey') : 'green',
                nAhead, nPassed, near: list.find(b => legOf[b.registration]?.leg === 'ahead') ? legOf[list.find(b => legOf[b.registration]?.leg === 'ahead')!.registration].away : undefined,
                route_no: info.code, route_name: info.name, from_stop: info.name, to_stop: '',
                pub: pubNo !== info.code ? pubNo : undefined, next: nextByRoute[rid],
                bus_type: 'city_ordinary', ac: false, depot: list[0]?.depot || '', capacity: 0, fleet_size: list.length,
                distance_km: 0, duration_mins: 0, feed_id: rid, ftype: sf?.routes[rid]?.[2] || undefined,
                stopText: [...(stopsOfRoute[rid] || [])].join('|'),
                buses: list.map(b => ({
                  id: b.id, registration: b.registration, route_no: info.code, status: 'running', current_stop_index: 0,
                  seats_occupied: 0, departure_time: '', arrival_time: '', delay_mins: 0, last_gps_update: b.feed_ts,
                  track_state: b.track_state, lat: b.lat, lon: b.lon,
                  leg: legOf[b.registration]?.leg, away: legOf[b.registration]?.away, mins: legOf[b.registration]?.mins,
                })),
              })
            }
            // The list shows the reclaim.city route numbers only (old app numbers are not shown)
            const fresh = (g: RouteGroup) => g.buses[0]?.last_gps_update ? new Date(g.buses[0].last_gps_update as string).getTime() : 0
            const rank = (g: RouteGroup) => (g.tone === 'green' ? 0 : g.tone === 'grey' ? 1 : 2)
            feedGroups.sort((a, b) => rank(a) - rank(b) || ((a.near ?? 1e9) - (b.near ?? 1e9)) || fresh(b) - fresh(a) || a.route_no.localeCompare(b.route_no, undefined, { numeric: true }))
            grouped.splice(0, grouped.length, ...feedGroups)
          }
        } catch (e) { console.error(e) }
      }

      setSched(schedOut)
      setGroups(grouped)
      setLastSync(0)
    } catch (e) {
      console.error(e)
    } finally {
      setLoading(false)
    }
  }, [fromParam, toParam, routeParam, city?.id])

  useEffect(() => { fetchData() }, [fetchData])
  useEffect(() => {
    const iv = setInterval(fetchData, 25000)
    return () => clearInterval(iv)
  }, [fetchData])

  // Keep search bar in sync when URL route param changes (e.g. Popular Routes on Home)
  useEffect(() => {
    if (routeParam) setRouteSearch(routeParam)
  }, [routeParam])

  // bus types as the reclaim.city feed names them, with how many routes have live buses
  const feedTypes = Object.entries(groups.reduce((m, g) => {
    if (g.ftype && g.buses.length > 0) m[g.ftype] = (m[g.ftype] || 0) + 1
    return m
  }, {} as Record<string, number>)).sort((a, b) => b[1] - a[1])

  const browsingAll = !routeParam && !(fromParam && toParam) && !routeSearch.trim()
  const filtered = groups.filter(g => {
    if (rtOn && browsingAll && g.buses.length === 0) return false
    if (typeFilter !== 'all' && (rtOn ? g.ftype !== typeFilter : g.bus_type !== typeFilter)) return false
    if (quickFilter === 'express') return rtOn ? /express|luxury|deluxe/i.test(g.ftype || '') : (g.bus_type === 'metro_express' || g.bus_type === 'metro_luxury')
    // Route number search bar filter
    if (routeSearch.trim()) {
      const q = routeSearch.trim().toUpperCase()
      const ql = q.toLowerCase()
      if (!(g.route_no.toUpperCase().includes(q) || (g.pub || '').toUpperCase().includes(q) || (rtOn && (g.route_name.toLowerCase().includes(ql) || (g.stopText || '').includes(ql))))) return false
    }
    return true
  })

  const totalBuses   = filtered.reduce((s, g) => s + g.buses.length, 0)
  const runningCount = filtered.reduce((s, g) => s + g.buses.filter(b => b.status === 'running').length, 0)
  const isRouteSearch = !!routeParam
  const headerTitle = isRouteSearch
    ? `Route ${routeParam}`
    : fromParam && toParam ? `${fromParam} → ${toParam}` : city ? `Live Buses · ${cityName(city, lang)}` : 'Live Buses'

  return (
    <div className="phone-shell">
      <StatusBar />

      <div style={{ background: 'var(--blue)', padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 10 }}>
        <button onClick={() => nav('/')} style={{ width: 30, height: 30, borderRadius: '50%', background: 'rgba(255,255,255,0.15)', border: 'none', color: 'white', fontSize: 16, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>←</button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 15, fontWeight: 700, color: 'white', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{headerTitle}</div>
          <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.6)' }}>
            {routeSearch
              ? `${filtered.length} route${filtered.length !== 1 ? 's' : ''} matching "${routeSearch}"`
              : `${filtered.length} routes · ${runningCount} running · ${totalBuses} shown`}
          </div>
        </div>
      </div>

      {/* ROUTE SEARCH BAR — always visible in Live Buses mode */}
      <div style={{ background: 'var(--blue)', padding: '0 14px 14px' }}>
        <form onSubmit={e => { e.preventDefault(); (document.activeElement as HTMLElement | null)?.blur(); document.querySelector('.scrollable')?.scrollTo({ top: 0, behavior: 'smooth' }) }}
          style={{ position: 'relative', display: 'flex', alignItems: 'center', background: 'white', borderRadius: 12, padding: '4px 5px 4px 0', boxShadow: '0 2px 10px rgba(0,0,0,0.15)' }}>
          <input
            type="text"
            enterKeyHint="search"
            value={routeSearch}
            onChange={e => setRouteSearch(e.target.value.toUpperCase())}
            placeholder={rtOn ? "Search route number or stop name" : "Search route number  e.g. 900R, 400, 38J..."}
            className="search-input"
            style={{
              flex: 1, minWidth: 0, padding: '9px 8px 9px 14px', margin: 0,
              border: 'none', background: 'transparent', boxShadow: 'none', outline: 'none',
              fontSize: 15, fontFamily: 'Rajdhani,sans-serif', fontWeight: 700, letterSpacing: 0.5,
            }}
          />
          {routeSearch && (
            <button type="button" onClick={() => setRouteSearch('')} aria-label="Clear" style={{
              background: '#EEF3FC', border: 'none', cursor: 'pointer', width: 26, height: 26, borderRadius: '50%',
              fontSize: 13, color: 'var(--mute)', marginRight: 6, flexShrink: 0,
            }}>✕</button>
          )}
          <button type="submit" className="search-go" aria-label="Search">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><circle cx="10.5" cy="10.5" r="6.5" /><line x1="15.5" y1="15.5" x2="21" y2="21" /></svg>
          </button>
        </form>
        {routeSearch && (
          <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.6)', marginTop: 6, paddingLeft: 2 }}>
            {filtered.length > 0
              ? `${filtered.length} route${filtered.length > 1 ? 's' : ''} matching "${routeSearch}"`
              : `No routes found for "${routeSearch}" — try a route number or stop name`}
          </div>
        )}
      </div>

      {fromParam && toParam && (
        <div style={{ background: 'white', margin: '12px 14px 0', borderRadius: 10, padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 8, boxShadow: 'var(--shadow)' }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{fromParam}</div>
          <div style={{ flex: 1, textAlign: 'center', fontSize: 14, color: 'var(--blue)' }}>━━🚌━━▶</div>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', textAlign: 'right' }}>{toParam}</div>
        </div>
      )}

      {isRouteSearch && (
        <div style={{ background: 'white', margin: '12px 14px 0', borderRadius: 10, padding: '12px 14px', boxShadow: 'var(--shadow)', display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ background: 'var(--blue)', color: 'white', fontFamily: 'Rajdhani,sans-serif', fontSize: 22, fontWeight: 700, padding: '4px 14px', borderRadius: 8 }}>#{routeParam}</div>
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{filtered.length} ROUTE{filtered.length !== 1 ? 'S' : ''} · {totalBuses} BUSES</div>
            <div style={{ fontSize: 11, color: 'var(--mute)' }}>Matching route number</div>
          </div>
        </div>
      )}

      {rtOn && (() => {
        // searching (from→to, route number, bus type) -> the map of just those buses; otherwise the whole city / state
        const scoped = !!(fromParam && toParam) || !!routeParam || !!routeSearch.trim() || typeFilter !== 'all'
        const regs = filtered.flatMap(g => g.buses.map(b => b.registration))
        const cn = city ? cityName(city, lang) : ''
        const label = scoped
          ? (lang === 'te' ? `ఈ బస్సుల లైవ్ మ్యాప్ (${regs.length})` : lang === 'hi' ? `इन बसों का लाइव मैप (${regs.length})` : `Live map of these buses (${regs.length})`)
          : (lang === 'te' ? `${cn} ${t('liveMap')}` : lang === 'hi' ? `${cn} का ${t('liveMap')}` : `Live map of ${cn}`)
        return (
          <div style={{ padding: '10px 14px 0' }}>
            <button onClick={() => nav(scoped ? `/map?buses=${regs.length ? regs.map(encodeURIComponent).join(',') : 'none'}` : '/map')} style={{ width: '100%', padding: '11px 14px', borderRadius: 10, border: 'none', background: 'var(--blue)', color: 'white', fontSize: 13, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, boxShadow: 'var(--shadow)' }}>
              🗺️ {label}
            </button>
          </div>
        )
      })()}

      <div style={{ padding: '10px 14px 0' }}>
        <select value={typeFilter} onChange={e => setTypeFilter(e.target.value)} style={{ width: '100%', padding: '10px 14px', border: '1.5px solid #E2E8F0', borderRadius: 10, fontSize: 13, fontWeight: 500, color: 'var(--text)', background: 'white', cursor: 'pointer', appearance: 'auto', boxShadow: 'var(--shadow)' }}>
          <option value="all">🚌 All Bus Types</option>
          {rtOn ? feedTypes.map(([ft, n]) => <option key={ft} value={ft}>{ft} ({n})</option>) : (<>
            <option value="city_ordinary">🔵 City Ordinary</option>
            <option value="metro_express">🟡 Metro Express</option>
            <option value="metro_luxury">🟢 Metro Luxury (A/C)</option>
          </>)}
        </select>
      </div>

      <div style={{ height: 10 }} />

      <div className="scrollable">
        {loading && <div style={{ textAlign: 'center', padding: 40, color: 'var(--mute)', fontSize: 14 }}>Loading buses...</div>}

        {/* from→to search with no live bus approaching "from": the timetable's next buses at that stop */}
        {!loading && rtOn && fromParam && toParam && sched && !groups.some(g => (g.nAhead || 0) > 0) && (
          <div style={{ margin: '0 14px 12px', background: 'white', borderRadius: 12, padding: '12px 14px', boxShadow: 'var(--shadow)', border: '1.5px solid #DCE6F7' }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>No live bus is approaching {sched.from} right now</div>
            <div style={{ fontSize: 11, color: 'var(--mute)', margin: '2px 0 8px' }}>
              {sched.list.length > 0 ? `Scheduled to reach ${sched.from} in the next hour · times are estimated from the timetable` : `No bus is scheduled to reach ${sched.from} in the next hour. Please check again a little later.`}
            </div>
            {sched.list.slice(0, 6).map(u => {
              const r = sched.tt.routes[u.rid]
              return (
                <div key={u.tid} onClick={() => nav(`/map?route=${encodeURIComponent(u.rid)}`)} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderTop: '1px solid #F0F4FA', cursor: 'pointer' }}>
                  <div style={{ background: 'var(--blue)', color: 'white', fontFamily: 'Rajdhani,sans-serif', fontSize: 14, fontWeight: 700, padding: '2px 8px', borderRadius: 8, minWidth: 46, textAlign: 'center', flexShrink: 0 }}>{r?.p || r?.c}</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 16, fontWeight: 700, color: 'var(--text)' }}>~{fmtClock(u.pass)}</div>
                    <div style={{ fontSize: 11, color: 'var(--mute)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r?.n} · reaches {sched.to} ~{fmtClock(u.reach)}</div>
                  </div>
                  <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 15, fontWeight: 700, color: 'var(--blue)', flexShrink: 0 }}>{waitText(u.wait)}</div>
                </div>
              )
            })}
          </div>
        )}

        {!loading && filtered.length === 0 && (
          <div style={{ textAlign: 'center', padding: '40px 20px' }}>
            <div style={{ fontSize: 40, marginBottom: 12 }}>
              {routeSearch ? '🔍' : '🚌'}
            </div>
            <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)', marginBottom: 6 }}>
              {routeSearch ? `No route matching "${routeSearch}"` : 'No buses found'}
            </div>
            <div style={{ fontSize: 13, color: 'var(--mute)', marginBottom: 16 }}>
              {routeSearch
                ? (rtOn ? 'Try a different number — e.g. 9012, 9021, 9047' : 'Try a different number — e.g. 900R, 400, 38J, 10K, 52S')
                : fromParam && toParam
                ? `No buses between ${fromParam} and ${toParam} right now`
                : rtOn ? t('noLiveBuses') : 'All routes have completed trips for this period'}
            </div>
            {routeSearch && (
              <button onClick={() => setRouteSearch('')}
                style={{ background: 'var(--blue)', color: 'white', border: 'none',
                         borderRadius: 8, padding: '8px 20px', fontSize: 13,
                         fontWeight: 600, cursor: 'pointer' }}>
                Clear search
              </button>
            )}
          </div>
        )}


        {!loading && filtered.map(group => {
          // Primary bus: prefer running now, then next upcoming, never a completed trip
          const now_m = nowISTMins()
          const primaryBus =
            group.buses.find(b => {
              if (!hasSchedule(b)) return false
              const d = timeToMins(b.departure_time), a = timeToMins(b.arrival_time)
              return d <= now_m && now_m <= a  // currently mid-journey
            }) ||
            group.buses.find(b => {
              if (!hasSchedule(b)) return false
              const d = timeToMins(b.departure_time)
              return d > now_m  // next upcoming departure
            }) ||
            group.buses.find(b => b.status === 'running') ||
            group.buses[0]
          const isExpanded = expanded[group.route_no]

          // Route that exists only in the reclaim.city feed (no matching app route)
          if (group.feed_id) {
            const gKey = `feed:${group.feed_id}`
            const open = expanded[gKey]
            const go = () => nav(`/map?route=${encodeURIComponent(group.feed_id as string)}`)
            // live buses: green tile; from→to search: grey when every live bus has already passed the "from" stop
            const tone = group.buses.length === 0 ? 'none' : (fromParam && toParam && group.tone === 'grey') ? 'grey' : 'green'
            const pal = tone === 'green' ? { bg: '#E7F6EC', bd: '#34A265', strip: '#D2EEDC', fg: '#146B3A' }
              : tone === 'grey' ? { bg: '#EFF1F4', bd: '#C4CAD3', strip: '#E3E6EB', fg: '#5B6572' }
              : { bg: 'white', bd: 'transparent', strip: 'var(--gray)', fg: 'var(--text)' }
            const km = (m: number) => m < 950 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`
            const nAhead = group.nAhead || 0, nPassed = group.nPassed || 0
            const status = group.buses.length === 0 ? t('noLiveBusNow')
              : fromParam && toParam
                ? [nAhead ? `${nAhead} ${nAhead === 1 ? 'bus' : 'buses'} yet to reach ${fromParam}${group.near != null ? ` · nearest ${km(group.near)}` : ''}` : '', nPassed ? `${nPassed} already passed` : ''].filter(Boolean).join(' · ')
                : `${group.buses.length} ${group.buses.length === 1 ? 'bus' : 'buses'} on this route`
            return (
              <div key={gKey} style={{ background: pal.bg, borderRadius: 12, margin: '0 14px 12px', boxShadow: 'var(--shadow)', overflow: 'hidden', cursor: 'pointer', border: `1.5px solid ${pal.bd}` }} onClick={go}>
                <div style={{ padding: '12px 14px 10px', display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                  <div style={{ background: 'var(--blue)', color: 'white', fontFamily: 'Rajdhani,sans-serif', fontSize: 17, fontWeight: 700, padding: '3px 10px', borderRadius: 8, minWidth: 56, textAlign: 'center', flexShrink: 0 }}>{group.pub || group.route_no}</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{group.route_name}</div>
                    <div style={{ fontSize: 11, color: 'var(--mute)', marginTop: 2 }}>{group.pub ? `${group.route_no} · ` : ''}{group.ftype ? `${group.ftype} · ` : ''}{group.buses.length} {group.buses.length === 1 ? 'bus' : 'buses'}{group.depot ? ` · ${group.depot}` : ''}</div>
                  </div>
                </div>
                <div style={{ padding: '8px 14px 10px', background: pal.strip, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: pal.fg }}>{status}</div>
                  <button onClick={e => { e.stopPropagation(); go() }}
                    style={{ background: 'var(--blue)', color: 'white', border: 'none', borderRadius: 6, padding: '5px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer', marginLeft: 10 }}>View →</button>
                </div>
                {fromParam && toParam && group.next && group.next.length > 0 && (
                  <div style={{ padding: '6px 14px 8px', background: pal.bg, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', borderTop: '1px solid rgba(0,0,0,0.05)' }}>
                    <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--mute)', textTransform: 'uppercase' as const, letterSpacing: 0.4 }}>Scheduled at {sched?.from || fromParam}</span>
                    {group.next.map(u => (
                      <span key={u.tid} style={{ fontSize: 11, fontWeight: 600, color: 'var(--blue)', background: 'white', border: '1px solid #DCE6F7', borderRadius: 20, padding: '2px 8px' }}>
                        ~{fmtClock(u.pass)} · {waitText(u.wait)}
                      </span>
                    ))}
                  </div>
                )}
                {(group.buses.length > 1 || (fromParam && toParam && group.buses.length > 0)) && (
                  <div style={{ borderTop: '1px solid #F0F4FA' }}>
                    <button onClick={e => { e.stopPropagation(); setExpanded(prev => ({ ...prev, [gKey]: !prev[gKey] })) }}
                      style={{ width: '100%', padding: '8px 14px', background: 'none', border: 'none', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--mute)', fontWeight: 600 }}>
                      <span>🚌 {group.buses.length} BUSES</span><span>{open ? '▲ Hide' : '▼ Show all'}</span>
                    </button>
                    {open && group.buses.map((bus, idx) => (
                      <div key={bus.id} style={{ padding: '7px 14px', background: idx % 2 === 0 ? 'white' : 'var(--gray)', display: 'flex', gap: 8, borderTop: '1px solid #F0F4FA' }}>
                        <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)', minWidth: 100 }}>{bus.registration}</div>
                        {bus.leg && <div style={{ fontSize: 11, fontWeight: 600, color: bus.leg === 'ahead' ? '#146B3A' : '#5B6572' }}>{bus.leg === 'ahead' ? `yet to reach · ${km(bus.away || 0)} away · ~${bus.mins ?? 0} min` : `passed · ${km(bus.away || 0)} ago · ~${bus.mins ?? 0} min ago`}</div>}
                        
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          }

          return (
            <div key={group.route_no} style={{ background: 'white', borderRadius: 12, margin: '0 14px 12px', boxShadow: 'var(--shadow)', overflow: 'hidden', border: '1.5px solid transparent', cursor: 'pointer', transition: 'border-color 0.2s' }}
              onClick={() => nav(`/bus?route=${encodeURIComponent(group.route_no)}`)}
              onMouseEnter={e => (e.currentTarget.style.borderColor = 'var(--blue)')}
              onMouseLeave={e => (e.currentTarget.style.borderColor = 'transparent')}>

              <div style={{ padding: '12px 14px 10px', borderBottom: '1px solid #F0F4FA' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                  <div style={{ background: 'var(--blue)', color: 'white', fontFamily: 'Rajdhani,sans-serif', fontSize: 17, fontWeight: 700, padding: '3px 10px', borderRadius: 8, minWidth: 56, textAlign: 'center', flexShrink: 0 }}>{group.route_no}</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{group.from_stop} – {group.to_stop}</div>
                    <div style={{ fontSize: 11, color: 'var(--mute)', marginTop: 2 }}>{group.ftype ? group.ftype : `${BUS_TYPE_LABELS[group.bus_type]} · ${group.ac ? 'A/C' : 'Non A/C'}`}</div>
                  </div>
                  <div style={{ background: 'var(--light)', color: 'var(--blue)', fontSize: 10, fontWeight: 600, padding: '3px 8px', borderRadius: 20, flexShrink: 0 }}>🏭 {group.depot}</div>
                </div>
              </div>

              <div style={{ padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 22, fontWeight: 700, color: primaryBus?.delay_mins ? '#E65100' : 'var(--text)' }}>{primaryBus && !hasSchedule(primaryBus) ? '🛰️' : (primaryBus?.departure_time || '--:--')}</div>
                  <div style={{ fontSize: 10, color: 'var(--mute)' }}>{group.from_stop.split(',')[0].substring(0, 14)}</div>
                </div>
                <div style={{ flex: 1, textAlign: 'center', padding: '0 8px' }}>
                  <div style={{ height: 2, background: 'linear-gradient(to right, var(--blue), var(--teal))', borderRadius: 2, position: 'relative', margin: '4px 0' }}>
                    <span style={{ position: 'absolute', top: -9, left: '42%', fontSize: 14 }}>🚌</span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--mute)' }}>{`${minsToHHMM(group.duration_mins)} · ${group.distance_km}km`}</div>
                </div>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 22, fontWeight: 700, color: 'var(--text)' }}>{primaryBus && !hasSchedule(primaryBus) ? '🛰️' : (primaryBus?.arrival_time || '--:--')}</div>
                  <div style={{ fontSize: 10, color: 'var(--mute)' }}>{group.to_stop.split(',')[0].substring(0, 14)}</div>
                </div>
              </div>

              {primaryBus && (
                <div style={{ padding: '0 14px 10px', display: 'flex', justifyContent: 'center' }}>
                  <div style={{ background: 'var(--gray)', borderRadius: 20, padding: '4px 12px', fontSize: 11, fontWeight: 600, color: 'var(--mute)' }}>VEHICLE · {primaryBus.registration}</div>
                </div>
              )}

              <div style={{ padding: '8px 14px 10px', background: 'var(--gray)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>
                    {primaryBus && !hasSchedule(primaryBus)
                      ? `${primaryBus.registration}`
                      : rtOn ? (mapped.has(group.route_no) ? t('noLiveBusNow') : t('trackingNotAvailable')) : '—'}
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--mute)', marginTop: 2 }}>{t('occupancyHold')}</div>
                </div>
                {primaryBus && hasSchedule(primaryBus) && (
                  <div style={{ textAlign: 'center', marginLeft: 10 }}>
                    <div style={{ fontSize: 10, color: 'var(--mute)' }}>{primaryBus.status === 'running' ? 'Status' : 'Departs in'}</div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: primaryBus.status === 'running' ? 'var(--blue)' : 'var(--blue)' }}>{departsIn(primaryBus)}</div>
                  </div>
                )}
                <button onClick={e => { e.stopPropagation(); nav(`/bus?route=${encodeURIComponent(group.route_no)}`) }}
                  style={{ background: 'var(--blue)', color: 'white', border: 'none', borderRadius: 6, padding: '5px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer', marginLeft: 10 }}>
                  View →
                </button>
              </div>

              {group.buses.length > 0 && <div style={{ borderTop: '1px solid #F0F4FA' }}>
                <button onClick={e => { e.stopPropagation(); setExpanded(prev => ({ ...prev, [group.route_no]: !prev[group.route_no] })) }}
                  style={{ width: '100%', padding: '8px 14px', background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: 'var(--mute)', fontWeight: 600 }}>
                  <span>🚌 FLEET · {group.buses.length} {group.buses.length === 1 ? 'BUS' : 'BUSES'}</span>
                  <span>{isExpanded ? '▲ Hide' : '▼ Show all'}</span>
                </button>

                {group.buses.slice(0, isExpanded ? group.buses.length : 3).map((bus, idx) => {
                  const bStale = isStaleGPS(bus)
                  return (
                    <div key={bus.id} style={{ padding: '7px 14px', background: (() => { if (!hasSchedule(bus)) return idx%2===0?'white':'var(--gray)'; const n=nowISTMins(),a=timeToMins(bus.arrival_time); return n>a&&bus.status!=='breakdown'&&bus.status!=='delayed' ? '#F8F8F8' : idx%2===0?'white':'var(--gray)' })(), display: 'flex', alignItems: 'center', gap: 8, borderTop: '1px solid #F0F4FA', opacity: (() => { if (!hasSchedule(bus)) return 1; const n=nowISTMins(),a=timeToMins(bus.arrival_time); return n>a&&bus.status!=='breakdown'&&bus.status!=='delayed' ? 0.45 : 1 })() }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)', minWidth: 100 }}>{bus.registration}</div>
                      <div style={{ fontSize: 11, color: 'var(--mute)', fontWeight: 400, flex: 1 }}>
                        {hasSchedule(bus) ? `🕐 ${bus.departure_time}` : ''}
                      </div>
                      <div style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 20, background: STATUS_BG[bus.status] || '#F3F4F6', color: STATUS_COLORS[bus.status] || 'var(--mute)', textTransform: 'uppercase' as const, display: 'flex', alignItems: 'center', gap: 3 }}>
                        {bus.status === 'running' && <span className="live-dot" style={{ width: 5, height: 5 }} />}
                        {tripLabel(bus)}
                      </div>
                    </div>
                  )
                })}

                {!isExpanded && group.buses.length > 3 && (
                  <button onClick={e => { e.stopPropagation(); setExpanded(prev => ({ ...prev, [group.route_no]: true })) }}
                    style={{ width: '100%', padding: '8px 14px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 11, color: 'var(--blue)', fontWeight: 600 }}>
                    + {group.buses.length - 3} more buses
                  </button>
                )}
              </div>}
            </div>
          )
        })}
        {rtOn && (
          <div style={{ textAlign: 'center', fontSize: 10, color: 'var(--mute)', padding: '4px 14px 0' }}>
            <a href={RT_ATTRIBUTION_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--mute)' }}>{t('liveSource')}</a>
          </div>
        )}
        <div style={{ height: 20 }} />
      </div>

      <div className="bottom-nav">
        {[['🏠',t('home'),'/'],['🚌',t('buses'),'/buses'],['🎟️','Ticket','/tickets'],['🪪',t('epass'),'/epass'],['⏰',t('timetable'),'/timetable'],['👤',t('profile'),'/profile']].map(([icon,label,path],i) => (
          <button key={i} className={`nav-item${window.location.pathname===path?' active':''}`} onClick={() => nav(path)}>
            <div className="nav-icon">{icon}</div>
            {window.location.pathname===path && <div className="nav-dot"/>}
            <div className="nav-label" style={window.location.pathname===path?{color:'var(--blue)'}:{}}>{label}</div>
          </button>
        ))}
      </div>
    </div>
  )
}
