// Real route geometry (road-following lines + stops) from the reclaim.city static GTFS
// (ODbL 1.0, © reclaim.city contributors). Bundled per city as /data/<city>/shapes.json and fetched lazily.
// The app's own bus_stops coordinates are approximate demo data and are NOT used to draw
// live-tracking routes — that is what made buses appear "off the route".

import { getCity } from './cities'

export interface GShape {
  r: string                       // gtfs route_id
  h: string                       // headsign
  p: [number, number][]           // polyline [lat, lon]
  s: [string, number, number][]   // stops [name, lat, lon] in order
  o?: number[]                    // minutes after the trip's first-stop departure at which each stop is reached
}
// routes: rid -> [code, name, type, public number (when the schedule data has one)]
export interface ShapeFile { vz: string[]; routes: Record<string, [string, string, string, string?]>; shapes: Record<string, GShape>; trips: Record<string, string>; types?: string[]; ac?: number[] }
// compact on-disk form: shapes share polylines ("lines") and stop records ("stops"); expanded once after loading.
// A line may be an encoded-polyline string (data-builders/compact.py); it is decoded the first time a screen reads it.
// trips may point at a shape by key, or by its position in "shapes".
interface RawShapeFile extends Omit<ShapeFile, 'shapes' | 'trips'> {
  lines?: Record<string, string | [number, number][]>
  stops?: Record<string, [string, number, number]>
  shapes: Record<string, { r: string; h: string; p: string | [number, number][]; s: (string | [string, number, number])[]; o?: number[] }>
  trips: Record<string, string | number>
}

/** Google encoded-polyline decoder, 4 decimal places (the precision the data builders round to). */
export function decodeLine(s: string): [number, number][] {
  const pts: [number, number][] = []
  let i = 0, lat = 0, lon = 0
  while (i < s.length) {
    for (let k = 0; k < 2; k++) {
      let r = 0, sh = 0, b: number
      do { b = s.charCodeAt(i++) - 63; r |= (b & 0x1f) << sh; sh += 5 } while (b >= 0x20)
      const v = r & 1 ? ~(r >> 1) : r >> 1
      if (k === 0) lat += v; else lon += v
    }
    pts.push([lat / 1e4, lon / 1e4])
  }
  return pts
}

export function expand(raw: RawShapeFile): ShapeFile {
  const decoded = new Map<string, [number, number][]>()
  const line = (k: string): [number, number][] => {
    const v = raw.lines?.[k]
    if (typeof v !== 'string') return v || []
    let d = decoded.get(k)
    if (!d) { d = decodeLine(v); decoded.set(k, d) }
    return d
  }
  const shapes: Record<string, GShape> = {}
  for (const [id, sh] of Object.entries(raw.shapes)) {
    const g = {
      r: sh.r, h: sh.h,
      s: sh.s.map(x => (typeof x === 'string' ? (raw.stops?.[x] || [x, 0, 0]) : x)) as [string, number, number][],
      o: sh.o,
    } as GShape
    const lk = sh.p
    if (typeof lk === 'string') Object.defineProperty(g, 'p', { get: () => line(lk), enumerable: true })
    else g.p = lk
    shapes[id] = g
  }
  const keys = Object.keys(raw.shapes)
  const trips: Record<string, string> = {}
  for (const [t, v] of Object.entries(raw.trips)) trips[t] = typeof v === 'number' ? keys[v] : v
  return { vz: raw.vz, routes: raw.routes, shapes, trips, types: raw.types, ac: raw.ac }
}

// one cached load per city (files are /data/<city>/shapes.json)
const cache = new Map<string, Promise<ShapeFile | null>>()
export function loadShapes(cityId?: string): Promise<ShapeFile | null> {
  const id = cityId || getCity()?.id
  if (!id) return Promise.resolve(null)
  let p = cache.get(id)
  if (!p) {
    p = fetch(`/data/${id}/shapes.json`)
      .then(r => (r.ok ? r.json().then((j: RawShapeFile) => expand(j)) : null))
      .catch(() => null)
    cache.set(id, p)
  }
  return p
}

function dist2(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dy = aLat - bLat
  const dx = (aLon - bLon) * Math.cos((aLat * Math.PI) / 180)
  return dx * dx + dy * dy
}

export function nearestVertex(pts: [number, number][], lat: number, lon: number): { i: number; d2: number } {
  let best = 0, bd = Infinity
  for (let i = 0; i < pts.length; i++) {
    const d = dist2(lat, lon, pts[i][0], pts[i][1])
    if (d < bd) { bd = d; best = i }
  }
  return { i: best, d2: bd }
}

const M_LAT = 111320
/** Distance (m) from a point to a polyline, plus the nearest point on it. */
export function distToShape(pts: [number, number][], lat: number, lon: number): { d: number; at: [number, number] } {
  const c = Math.cos((lat * Math.PI) / 180)
  const px = lon * M_LAT * c, py = lat * M_LAT
  let best = Infinity
  let at: [number, number] = pts[0] || [lat, lon]
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][1] * M_LAT * c, ay = pts[i][0] * M_LAT
    const bx = pts[i + 1][1] * M_LAT * c, by = pts[i + 1][0] * M_LAT
    const dx = bx - ax, dy = by - ay
    const L = dx * dx + dy * dy
    const u = L === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L))
    const d = Math.hypot(px - ax - u * dx, py - ay - u * dy)
    if (d < best) { best = d; at = [pts[i][0] + u * (pts[i + 1][0] - pts[i][0]), pts[i][1] + u * (pts[i + 1][1] - pts[i][1])] }
  }
  return { d: best, at }
}

/**
 * The line a bus is running. Trip id gives the scheduled variant; if the bus is far from it
 * (wrong trip / other direction) the closest variant of the same route wins instead.
 */
export function pickShape(
  f: ShapeFile, tripId: string | null | undefined, routeIds: string[], lat?: number, lon?: number,
): GShape | null {
  const byTrip = tripId && f.trips[tripId] ? f.shapes[f.trips[tripId]] : null
  const ids = routeIds.length ? routeIds : byTrip ? [byTrip.r] : []
  const cands = Object.values(f.shapes).filter(s => ids.includes(s.r))
  if (lat == null || lon == null) return byTrip || cands[0] || null
  if (byTrip && distToShape(byTrip.p, lat, lon).d <= 150) return byTrip
  let best: GShape | null = byTrip, bd = byTrip ? distToShape(byTrip.p, lat, lon).d : Infinity
  for (const s of cands) {
    const d = distToShape(s.p, lat, lon).d
    if (d < bd) { bd = d; best = s }
  }
  return best
}

/** Show the bus on the road line when it is within maxM of it (GTFS lines are coarse; GPS is noisy). */
export function snapToShape(shape: GShape | null, lat: number, lon: number, maxM = 600): [number, number] {
  if (!shape) return [lat, lon]
  const r = distToShape(shape.p, lat, lon)
  return r.d <= maxM ? r.at : [lat, lon]
}

/** `num` is the public route number passengers know (e.g. 400), when the schedule data carries one; otherwise the reclaim code. */
export function routeInfo(f: ShapeFile | null, routeId: string | null | undefined): { code: string; name: string; type: string; num: string } | null {
  const r = routeId && f ? f.routes[routeId] : null
  return r ? { code: r[0], name: r[1], type: r[2], num: r[3] || r[0] } : null
}

/** 1-based index of the last stop the bus has reached, by position along the line. */
export function currentStopOnShape(shape: GShape, lat: number, lon: number): number {
  const bus = nearestVertex(shape.p, lat, lon).i
  let cur = 0
  shape.s.forEach((s, i) => { if (nearestVertex(shape.p, s[1], s[2]).i <= bus) cur = i })
  return cur + 1
}

// ── Stop names from the reclaim.city feed (used by the Home search and stop-to-stop search) ──
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')

export interface FeedStop { name: string; routes: number }
let stopCache: { f: ShapeFile; list: FeedStop[] } | null = null

function feedStops(f: ShapeFile): FeedStop[] {
  if (stopCache && stopCache.f === f) return stopCache.list
  const m = new Map<string, { name: string; routes: Set<string> }>()
  for (const sh of Object.values(f.shapes)) {
    for (const x of sh.s) {
      const key = squash(x[0])
      const e = m.get(key) || { name: x[0], routes: new Set<string>() }
      e.routes.add(sh.r)
      m.set(key, e)
    }
  }
  const list = [...m.values()].map(e => ({ name: e.name, routes: e.routes.size }))
  stopCache = { f, list }
  return list
}

/** Stop-name suggestions from the feed: names starting with the text first, then containing it; busier stops first. */
export function suggestStops(f: ShapeFile, q: string, limit = 6): FeedStop[] {
  const sq = squash(q)
  if (sq.length < 2) return []
  const starts: FeedStop[] = [], has: FeedStop[] = []
  for (const s of feedStops(f)) {
    const k = squash(s.name)
    if (k.startsWith(sq)) starts.push(s)
    else if (k.includes(sq)) has.push(s)
  }
  const byBusy = (a: FeedStop, b: FeedStop) => b.routes - a.routes
  return [...starts.sort(byBusy), ...has.sort(byBusy)].slice(0, limit)
}

/** Feed routes that serve `from` and then `to` (direction-aware, by stop name). */
export interface StopMatch { key: string; shape: GShape; fi: number; ti: number }
/** Every route variant that serves `from` and later `to`, in that direction only. */
export function matchBetween(f: ShapeFile, from: string, to: string): StopMatch[] {
  const a = squash(from), b = squash(to)
  if (!a || !b) return []
  const out: StopMatch[] = []
  for (const [key, sh] of Object.entries(f.shapes)) {
    const names = sh.s.map(x => squash(x[0]))
    const i = names.findIndex(n => n.includes(a))
    if (i < 0) continue
    const j = names.findIndex((n, k) => k > i && n.includes(b))
    if (j >= 0) out.push({ key, shape: sh, fi: i, ti: j })
  }
  return out
}
export function routesBetween(f: ShapeFile, from: string, to: string): string[] {
  return [...new Set(matchBetween(f, from, to).map(m => m.shape.r))]
}

/** Compass bearing (deg) of the polyline at the point nearest to (lat, lon), and that distance in metres. */
function bearingAt(pts: [number, number][], lat: number, lon: number): { bearing: number; d: number } {
  const c = Math.cos((lat * Math.PI) / 180)
  const px = lon * M_LAT * c, py = lat * M_LAT
  let best = Infinity, bearing = 0
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][1] * M_LAT * c, ay = pts[i][0] * M_LAT
    const bx = pts[i + 1][1] * M_LAT * c, by = pts[i + 1][0] * M_LAT
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy
    const u = L === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L))
    const d = Math.hypot(px - ax - u * dx, py - ay - u * dy)
    if (d < best && L > 0) { best = d; bearing = (Math.atan2(dx, dy) * 180) / Math.PI }
  }
  return { bearing: (bearing + 360) % 360, d: best }
}

export interface BusLeg { leg: 'ahead' | 'passed'; away: number; mins: number }   // away: metres until the "from" stop (ahead) or since it (passed); mins: the same as an estimated time
/** Average speed (km/h) of a route variant from its schedule offsets; 20 when unknown. */
function avgKmph(sh: GShape): number {
  const o = sh.o
  if (!o || o.length < 2 || !o[o.length - 1]) return 20
  const last = sh.s[sh.s.length - 1]
  const len = alongShape(sh.p, last[1], last[2]).along
  const v = len / 1000 / (o[o.length - 1] / 60)
  return Math.max(12, Math.min(60, v || 20))
}
/**
 * Is this live bus travelling `from` → `to`, and has it already gone past `from`?
 * null = the bus is going the other way (or is not on any matching variant), so it is not for this journey.
 */
export function classifyBus(
  f: ShapeFile, matches: StopMatch[],
  bus: { trip_id?: string | null; lat: number; lon: number; heading?: number | null; feed_ts?: string },
): BusLeg | null {
  let use: StopMatch | null = null
  const tripKey = bus.trip_id ? f.trips[bus.trip_id] : undefined
  if (tripKey) {
    use = matches.find(m => m.key === tripKey) || null
    if (!use) return null                              // this trip runs another variant (e.g. the return direction)
  } else {
    // trip unknown: the matching variant whose line is next to the bus and runs the way the bus is heading
    let bd = 300
    for (const m of matches) {
      const r = bearingAt(m.shape.p, bus.lat, bus.lon)
      if (r.d > bd) continue
      if (bus.heading != null && bus.heading > 0) {
        const diff = Math.abs(((bus.heading - r.bearing + 540) % 360) - 180)
        if (diff > 100) continue
      }
      bd = r.d; use = m
    }
    if (!use) return null
  }
  const fs = use.shape.s[use.fi]
  const busAlong = alongShape(use.shape.p, bus.lat, bus.lon).along
  const fromAlong = alongShape(use.shape.p, fs[1], fs[2]).along
  // trip finished: the bus is at (or past) the last stop of its route
  const ls = use.shape.s[use.shape.s.length - 1]
  if (busAlong >= alongShape(use.shape.p, ls[1], ls[2]).along - 150) return null
  const mps = (avgKmph(use.shape) * 1000) / 3600
  const age = bus.feed_ts ? Math.max(0, (Date.now() - new Date(bus.feed_ts).getTime()) / 1000) : 0   // the report itself is a little old
  const diff = fromAlong - busAlong
  return diff >= -150
    ? { leg: 'ahead', away: Math.max(0, diff), mins: Math.max(0, Math.round((diff - age * mps) / mps / 60)) }
    : { leg: 'passed', away: -diff, mins: Math.round((-diff / mps + age) / 60) }
}


// ── When did the bus reach each stop? Estimated from its GPS history (position pings, ~every 5–8 min) ──
/** Distance (m) along the polyline of the point nearest to (lat, lon), plus how far off the line it is. */
export function alongShape(pts: [number, number][], lat: number, lon: number): { along: number; off: number } {
  const c = Math.cos((lat * Math.PI) / 180)
  const px = lon * M_LAT * c, py = lat * M_LAT
  let cum = 0, best = Infinity, bestAlong = 0
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][1] * M_LAT * c, ay = pts[i][0] * M_LAT
    const bx = pts[i + 1][1] * M_LAT * c, by = pts[i + 1][0] * M_LAT
    const dx = bx - ax, dy = by - ay
    const L = dx * dx + dy * dy
    const u = L === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L))
    const d = Math.hypot(px - ax - u * dx, py - ay - u * dy)
    const seg = Math.sqrt(L)
    if (d < best) { best = d; bestAlong = cum + u * seg }
    cum += seg
  }
  return { along: bestAlong, off: best }
}

export interface TrailPoint { lat: number; lon: number; ts: number }
const MAX_PING_GAP_MS = 20 * 60 * 1000   // do not interpolate across a silence longer than this
/**
 * Estimated arrival time (ms since epoch) at each stop of `shape`, or null where it can't be told
 * (the bus had not been logged yet, or has not reached the stop). Only the current trip's pings are
 * used: walking back from the latest ping while the bus keeps moving backwards along the line.
 */
export function stopArrivalTimes(shape: GShape, trail: TrailPoint[]): (number | null)[] {
  const out: (number | null)[] = shape.s.map(() => null)
  if (!shape.p.length || trail.length < 2) return out
  const pts = [...trail].sort((a, b) => a.ts - b.ts)
    .map(p => ({ ...alongShape(shape.p, p.lat, p.lon), ts: p.ts }))
    .filter(p => p.off <= 600)
  if (pts.length < 2) return out
  // walk back from the latest ping while the along-line distance does not jump forward (previous trip / other direction)
  // and while consecutive pings are close in time: across a long silence the bus's progress is unknown, so no estimate
  let start = pts.length - 1
  for (let i = pts.length - 2; i >= 0; i--) {
    if (pts[i].along > pts[i + 1].along + 400) break
    if (pts[i + 1].ts - pts[i].ts > MAX_PING_GAP_MS) break
    start = i
  }
  const chain = pts.slice(start)
  let run = 0
  const a = chain.map(p => (run = Math.max(run, p.along)))
  let sRun = 0
  shape.s.forEach((st, i) => {
    const sa = (sRun = Math.max(sRun, alongShape(shape.p, st[1], st[2]).along))
    if (sa < a[0] - 250 || sa > a[a.length - 1] + 150) return        // before the first ping / not reached yet
    if (sa <= a[0]) { out[i] = chain[0].ts; return }
    for (let k = 0; k < a.length - 1; k++) {
      if (sa >= a[k] && sa <= a[k + 1]) {
        out[i] = a[k + 1] === a[k] ? chain[k].ts : chain[k].ts + (chain[k + 1].ts - chain[k].ts) * ((sa - a[k]) / (a[k + 1] - a[k]))
        return
      }
    }
    out[i] = chain[chain.length - 1].ts
  })
  return out
}


// ── Scheduled (timetable) buses ──
export interface TTDir { f: string; t: string; x: [number, number, string, number][] }   // [dep, arr, trip id, type index]
export interface TTRoute { c: string; n: string; y: string; s: string; d: TTDir[]; p?: string }
export interface TTFile { types: string[]; ac: number[]; routes: Record<string, TTRoute> }
const ttCache = new Map<string, Promise<TTFile | null>>()
export function loadTimetable(cityId?: string): Promise<TTFile | null> {
  const id = cityId || getCity()?.id
  if (!id) return Promise.resolve(null)
  let p = ttCache.get(id)
  if (!p) {
    p = fetch(`/data/${id}/timetable.json`).then(r => (r.ok ? r.json() : null)).catch(() => null)
    ttCache.set(id, p)
  }
  return p
}

export interface Upcoming { tid: string; rid: string; key: string; pass: number; wait: number; ty: number; est: boolean; reach: number }   // reach = when it gets to the "to" stop
/**
 * Scheduled trips that will pass the "from" stop of each matching variant, soonest first.
 * pass = first-stop departure + the stop's offset along the variant (est=false only if offsets are missing).
 * All services run daily, so a trip is considered at today's, yesterday's (past-midnight run) and tomorrow's time.
 * `nowMin` = IST minutes since midnight. wait is in minutes (0 = due now).
 */
export function upcomingAtStop(f: ShapeFile, tt: TTFile, matches: StopMatch[], nowMin: number, horizon = 24 * 60): Upcoming[] {
  const byKey = new Map(matches.map(m => [m.key, m]))
  const out: Upcoming[] = []
  const seen = new Set<string>()
  for (const m of matches) {
    const route = tt.routes[m.shape.r]
    if (!route) continue
    const off = m.shape.o?.[m.fi]
    for (const d of route.d) {
      for (const [dep, , tid, ty] of d.x) {
        if (byKey.get(f.trips[tid]) !== m || seen.has(tid)) continue
        const base = dep + (off ?? 0)
        let best = Infinity
        for (const k of [-1440, 0, 1440]) { const w = base + k - nowMin; if (w >= 0 && w < best) best = w }
        if (best > horizon) continue
        seen.add(tid)
        out.push({ tid, rid: m.shape.r, key: m.key, pass: nowMin + best, wait: best, ty, est: off != null, reach: nowMin + best + ((m.shape.o?.[m.ti] ?? 0) - (off ?? 0)) })
      }
    }
  }
  return out.sort((a, b) => a.wait - b.wait)
}
