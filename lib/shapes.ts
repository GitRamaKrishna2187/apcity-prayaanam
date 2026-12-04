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
interface ShapeFile { shapes: Record<string, GShape>; trips: Record<string, string> }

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

/** The shape a bus is running: by its trip id, else the closest shape of the given routes. */
export function pickShape(
  f: ShapeFile, tripId: string | null | undefined, routeIds: string[], lat?: number, lon?: number,
): GShape | null {
  if (tripId && f.trips[tripId] && f.shapes[f.trips[tripId]]) return f.shapes[f.trips[tripId]]
  const cands = Object.values(f.shapes).filter(s => routeIds.includes(s.r))
  if (cands.length === 0) return null
  if (lat == null || lon == null) return cands[0]
  let best = cands[0], bd = Infinity
  for (const s of cands) {
    const d = nearestVertex(s.p, lat, lon).d2
    if (d < bd) { bd = d; best = s }
  }
  return best
}

/** 1-based index of the last stop the bus has reached, by position along the line. */
export function currentStopOnShape(shape: GShape, lat: number, lon: number): number {
  const bus = nearestVertex(shape.p, lat, lon).i
  let cur = 0
  shape.s.forEach((s, i) => { if (nearestVertex(shape.p, s[1], s[2]).i <= bus) cur = i })
  return cur + 1
}
