import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { getCity } from '../lib/cities'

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
  tip?: string            // tooltip text (registration · route · age)
}

interface Props {
  fitKey: string           // map re-fits when this changes (route / screen)
  stops?: MapStop[]
  path?: [number, number][]   // road-following route line (GTFS shape); falls back to joining stops
  buses: MapBus[]
  selectedId?: string
  onSelect?: (id: string) => void
}

const BUS_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="#fff"><path d="M4 16c0 .9.4 1.7 1 2.2V20c0 .6.4 1 1 1h1c.6 0 1-.4 1-1v-1h8v1c0 .6.4 1 1 1h1c.6 0 1-.4 1-1v-1.8c.6-.5 1-1.3 1-2.2V6c0-3.5-3.6-4-8-4S4 2.5 4 6v10zm3.5 1c-.8 0-1.5-.7-1.5-1.5S6.7 14 7.5 14s1.5.7 1.5 1.5S8.3 17 7.5 17zm9 0c-.8 0-1.5-.7-1.5-1.5s.7-1.5 1.5-1.5 1.5.7 1.5 1.5-.7 1.5-1.5 1.5zM6 11V6h12v5H6z"/></svg>`

function busIcon(color: string, selected: boolean): L.DivIcon {
  const size = selected ? 38 : 30
  return L.divIcon({
    className: '',
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    html: `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${color};border:${selected ? 3 : 2}px solid #fff;box-shadow:${selected ? '0 0 0 4px rgba(27,58,107,.30),' : ''}0 2px 6px rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;transition:all .25s ease">${BUS_SVG}</div>`,
  })
}

interface Entry { marker: L.Marker; color: string; selected: boolean; raf: number | null }

function glide(entry: Entry, to: L.LatLngTuple, ms = 900) {
  const from = entry.marker.getLatLng()
  if (Math.abs(from.lat - to[0]) < 1e-7 && Math.abs(from.lng - to[1]) < 1e-7) return
  if (entry.raf) cancelAnimationFrame(entry.raf)
  const t0 = performance.now()
  const step = (now: number) => {
    const k = Math.min(1, (now - t0) / ms)
    const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2   // ease in-out
    entry.marker.setLatLng([from.lat + (to[0] - from.lat) * e, from.lng + (to[1] - from.lng) * e])
    entry.raf = k < 1 ? requestAnimationFrame(step) : null
  }
  entry.raf = requestAnimationFrame(step)
}

// Live map: persistent bus markers that glide to new positions (no flicker on refresh),
// smooth fly-to on selection, route line + stops. Tiles © OpenStreetMap contributors.
export default function LiveMap({ fitKey, stops = [], path, buses, selectedId, onSelect }: Props) {
  const elRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const stopLayer = useRef<L.LayerGroup | null>(null)
  const markers = useRef<Map<string, Entry>>(new Map())
  const fittedFor = useRef('')
  const prevSel = useRef<string | undefined>(undefined)
  const selectRef = useRef(onSelect)
  selectRef.current = onSelect

  useEffect(() => {
    if (!elRef.current || mapRef.current) return
    const map = L.map(elRef.current, { zoomControl: false, attributionControl: true }).setView([getCity()?.lat ?? 17.7231, getCity()?.lon ?? 83.3012], getCity()?.zoom ?? 12)
    L.control.zoom({ position: 'topright' }).addTo(map)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map)
    stopLayer.current = L.layerGroup().addTo(map)
    mapRef.current = map
    const ro = new ResizeObserver(() => map.invalidateSize())
    ro.observe(elRef.current)
    const ms = markers.current
    return () => {
      ro.disconnect()
      ms.forEach(e => e.raf && cancelAnimationFrame(e.raf))
      ms.clear()
      map.remove()
      mapRef.current = null
    }
  }, [])

  // route line + stops
  useEffect(() => {
    const layer = stopLayer.current
    if (!layer) return
    layer.clearLayers()
    const pts = stops
      .filter(s => s.latitude != null && s.longitude != null)
      .sort((a, b) => a.stop_index - b.stop_index)
    const ll = path && path.length > 1 ? (path as L.LatLngTuple[]) : pts.map(s => [s.latitude as number, s.longitude as number] as L.LatLngTuple)
    if (ll.length > 1) L.polyline(ll, { color: '#1B3A6B', weight: 5, opacity: 0.6, lineJoin: 'round' }).addTo(layer)
    pts.forEach((s, i) => {
      const end = i === 0 || i === pts.length - 1
      L.circleMarker([s.latitude as number, s.longitude as number], {
        radius: end ? 6 : 4, color: '#1B3A6B', weight: 2, fillColor: end ? '#1B3A6B' : '#fff', fillOpacity: 1,
      }).bindTooltip(s.stop_name).addTo(layer)
    })
  }, [stops, path])

  // buses: create / glide / restyle / remove — never clear and redraw
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const seen = new Set<string>()
    const live = buses.filter(b => b.lat != null && b.lon != null)
    for (const b of live) {
      seen.add(b.id)
      const color = '#1B3A6B'
      const selected = b.id === selectedId
      const pos: L.LatLngTuple = [b.lat as number, b.lon as number]
      let e = markers.current.get(b.id)
      if (!e) {
        const marker = L.marker(pos, { icon: busIcon(color, selected), zIndexOffset: selected ? 1000 : 0 })
        marker.on('click', () => selectRef.current?.(b.id))
        marker.addTo(map)
        e = { marker, color, selected, raf: null }
        markers.current.set(b.id, e)
      } else {
        glide(e, pos)
        if (e.color !== color || e.selected !== selected) {
          e.marker.setIcon(busIcon(color, selected))
          e.marker.setZIndexOffset(selected ? 1000 : 0)
          e.color = color; e.selected = selected
        }
      }
      e.marker.unbindTooltip()
      if (b.tip) e.marker.bindTooltip(b.tip, { direction: 'top', offset: [0, -16] })
    }
    markers.current.forEach((e, id) => {
      if (!seen.has(id)) { if (e.raf) cancelAnimationFrame(e.raf); e.marker.remove(); markers.current.delete(id) }
    })

    // fit once per fitKey so refreshes never fight the user's panning
    if (fittedFor.current !== fitKey) {
      const all: L.LatLngTuple[] = [
        ...(path || []).map(p => p as L.LatLngTuple),
        ...stops.filter(s => s.latitude != null && s.longitude != null).map(s => [s.latitude as number, s.longitude as number] as L.LatLngTuple),
        ...live.map(b => [b.lat as number, b.lon as number] as L.LatLngTuple),
      ]
      if (all.length > 0) {
        map.fitBounds(L.latLngBounds(all), { padding: [36, 36], maxZoom: 15, animate: false })
        fittedFor.current = fitKey
      }
    }
  }, [buses, stops, path, selectedId, fitKey])

  // fly to the bus when the selection changes
  useEffect(() => {
    const map = mapRef.current
    if (!map || !selectedId || prevSel.current === selectedId) { prevSel.current = selectedId; return }
    prevSel.current = selectedId
    const e = markers.current.get(selectedId)
    if (e) map.flyTo(e.marker.getLatLng(), Math.max(map.getZoom(), 14), { duration: 0.8 })
  }, [selectedId])

  return <div ref={elRef} style={{ height: '100%', width: '100%', zIndex: 0 }} />
}
