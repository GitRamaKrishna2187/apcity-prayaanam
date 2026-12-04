import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

export interface MapStop {
  stop_name: string
  stop_index: number
  latitude?: number | null
  longitude?: number | null
}

export interface MapBus {
  id: string
  registration: string
  lat?: number
  lon?: number
  track_state?: string
  last_gps_update?: string
}

interface Props {
  routeKey: string            // changes when the route changes → map re-fits
  stops: MapStop[]
  buses: MapBus[]
  selectedId?: string
  onSelect?: (id: string) => void
}

function busIcon(color: string, selected: boolean): L.DivIcon {
  const size = selected ? 34 : 28
  return L.divIcon({
    className: '',
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    html: `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${color};border:${selected ? 3 : 2}px solid #fff;box-shadow:0 0 0 ${selected ? 3 : 0}px rgba(27,58,107,.35),0 1px 5px rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;font-size:${selected ? 17 : 14}px">🚌</div>`,
  })
}

function ageMins(ts?: string): number | null {
  if (!ts) return null
  return Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 60000))
}

// Live route map: route line + stops (from bus_stops) and the real buses from the feed.
// Tiles © OpenStreetMap contributors. Bus positions: reclaim.city (ODbL).
export default function LiveMap({ routeKey, stops, buses, selectedId, onSelect }: Props) {
  const elRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const stopLayer = useRef<L.LayerGroup | null>(null)
  const busLayer = useRef<L.LayerGroup | null>(null)
  const fittedFor = useRef<string>('')

  useEffect(() => {
    if (!elRef.current || mapRef.current) return
    const map = L.map(elRef.current, { zoomControl: true, attributionControl: true }).setView([17.7231, 83.3012], 12)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map)
    stopLayer.current = L.layerGroup().addTo(map)
    busLayer.current = L.layerGroup().addTo(map)
    mapRef.current = map
    return () => { map.remove(); mapRef.current = null }
  }, [])

  // route line + stops
  useEffect(() => {
    const map = mapRef.current, layer = stopLayer.current
    if (!map || !layer) return
    layer.clearLayers()
    const pts = stops
      .filter(s => s.latitude != null && s.longitude != null)
      .sort((a, b) => a.stop_index - b.stop_index)
    const latlngs = pts.map(s => [s.latitude as number, s.longitude as number] as L.LatLngTuple)
    if (latlngs.length > 1) L.polyline(latlngs, { color: '#1B3A6B', weight: 4, opacity: 0.55 }).addTo(layer)
    pts.forEach((s, i) => {
      const end = i === 0 || i === pts.length - 1
      L.circleMarker([s.latitude as number, s.longitude as number], {
        radius: end ? 6 : 4, color: '#1B3A6B', weight: 2, fillColor: end ? '#1B3A6B' : '#fff', fillOpacity: 1,
      }).bindTooltip(s.stop_name).addTo(layer)
    })
  }, [stops])

  // buses
  useEffect(() => {
    const map = mapRef.current, layer = busLayer.current
    if (!map || !layer) return
    layer.clearLayers()
    const live = buses.filter(b => b.lat != null && b.lon != null)
    live.forEach(b => {
      const stale = b.track_state === 'last_seen'
      const age = ageMins(b.last_gps_update)
      const m = L.marker([b.lat as number, b.lon as number], {
        icon: busIcon(stale ? '#F5A623' : '#1A7A4A', b.id === selectedId),
        zIndexOffset: b.id === selectedId ? 1000 : 0,
      })
      m.bindTooltip(`${b.registration}${age != null ? ` · ${age < 1 ? 'just now' : `${age} min ago`}` : ''}`)
      m.on('click', () => onSelect?.(b.id))
      m.addTo(layer)
    })

    // fit once per route (don't fight the user's panning on every 25 s refresh)
    if (fittedFor.current !== routeKey) {
      const all: L.LatLngTuple[] = [
        ...stops.filter(s => s.latitude != null && s.longitude != null).map(s => [s.latitude as number, s.longitude as number] as L.LatLngTuple),
        ...live.map(b => [b.lat as number, b.lon as number] as L.LatLngTuple),
      ]
      if (all.length > 0) {
        map.fitBounds(L.latLngBounds(all), { padding: [24, 24], maxZoom: 15 })
        fittedFor.current = routeKey
      }
    }
  }, [buses, stops, selectedId, routeKey, onSelect])

  return <div ref={elRef} style={{ height: 280, width: '100%', borderRadius: 10, overflow: 'hidden', zIndex: 0 }} />
}
