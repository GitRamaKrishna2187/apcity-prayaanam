// Real route geometry (road-following lines + stops) from the reclaim.city static GTFS
// (ODbL 1.0, © reclaim.city contributors). Bundled as /rt-shapes.json and fetched lazily.
// The app's own bus_stops coordinates are approximate demo data and are NOT used to draw
// live-tracking routes — that is what made buses appear "off the route".

export interface GShape {
  r: string                       // gtfs route_id
  h: string                       // headsign
  p: [number, number][]           // polyline [lat, lon]
  s: [string, number, number][]   // stops [name, lat, lon] in order
}
export interface ShapeFile { vz: string[]; routes: Record<string, [string, string, string]>; shapes: Record<string, GShape>; trips: Record<string, string> }

let cache: Promise<ShapeFile | null> | null = null
export function loadShapes(): Promise<ShapeFile | null> {
  if (!cache) {
    cache = fetch('/rt-shapes.json')
      .then(r => (r.ok ? (r.json() as Promise<ShapeFile>) : null))
      .catch(() => null)
  }
  return cache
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

export function routeInfo(f: ShapeFile | null, routeId: string | null | undefined): { code: string; name: string; type: string } | null {
  const r = routeId && f ? f.routes[routeId] : null
  return r ? { code: r[0], name: r[1], type: r[2] } : null
}

/** 1-based index of the last stop the bus has reached, by position along the line. */
export function currentStopOnShape(shape: GShape, lat: number, lon: number): number {
  const bus = nearestVertex(shape.p, lat, lon).i
  let cur = 0
  shape.s.forEach((s, i) => { if (nearestVertex(shape.p, s[1], s[2]).i <= bus) cur = i })
  return cur + 1
}
