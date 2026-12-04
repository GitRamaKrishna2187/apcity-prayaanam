import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useLang } from '../i18n/LanguageContext'
import StatusBar from './StatusBar'
import LiveMap from './LiveMap'
import { loadShapes, pickShape, snapToShape, routeInfo } from '../lib/shapes'
import {
  getRtConfig, fetchAllLive, getGtfsToApp, ageLabel, gtfsLabel, RT_ATTRIBUTION_URL,
  type AnyLiveBus, type RtConfig,
} from '../lib/tracking'

// Citywide live map: every Vizag-depot bus in the reclaim.city feed, whether or not its
// route is mapped to an app route. Tap a bus for its details.
export default function LiveMapPage() {
  const { t } = useLang()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const routeId = params.get('route') || ''   // gtfs route_id: focus one feed route
  const [cfg, setCfg] = useState<RtConfig | null>(null)
  const [buses, setBuses] = useState<AnyLiveBus[]>([])
  const [toApp, setToApp] = useState<Record<string, string>>({})
  const [sel, setSel] = useState<string | undefined>()
  const [loading, setLoading] = useState(true)
  const [shapeFile, setShapeFile] = useState<Awaited<ReturnType<typeof loadShapes>>>(null)

  const load = useCallback(async () => {
    try {
      const c = await getRtConfig()
      setCfg(c)
      if (!c.enabled) return
      setBuses(await fetchAllLive(c))
    } catch (e) { console.error(e) } finally { setLoading(false) }
  }, [])

  useEffect(() => { load(); getGtfsToApp().then(setToApp); loadShapes().then(setShapeFile) }, [load])
  useEffect(() => { const iv = setInterval(load, 15000); return () => clearInterval(iv) }, [load])

  const shown = useMemo(() => (routeId ? buses.filter(b => b.route_id === routeId) : buses), [routeId, buses])
  // in route mode, open the most recently updated bus straight away
  useEffect(() => {
    if (routeId && !sel && shown.length > 0) {
      const newest = [...shown].sort((a, b) => new Date(b.feed_ts).getTime() - new Date(a.feed_ts).getTime())[0]
      setSel(newest.id)
    }
  }, [routeId, shown, sel])

  const selBus = shown.find(b => b.id === sel)
  const info = selBus ? (routeInfo(shapeFile, selBus.route_id) || gtfsLabel(selBus.route_id)) : null
  const titleInfo = routeId ? (routeInfo(shapeFile, routeId) || gtfsLabel(routeId)) : null
  const appRoute = selBus?.route_id ? toApp[selBus.route_id] : undefined

  // route line + stops of the tapped bus (real GTFS geometry)
  const shape = selBus && shapeFile ? pickShape(shapeFile, selBus.trip_id, selBus.route_id ? [selBus.route_id] : [], selBus.lat, selBus.lon) : null
  const shapeStops = shape ? shape.s.map((x, i) => ({ stop_name: x[0], stop_index: i + 1, latitude: x[1], longitude: x[2] })) : []

  // show each bus on its road line when it is close to it (GTFS lines are coarse, GPS is noisy)
  const mapBuses = useMemo(() => shown.map(b => {
    const sh = shapeFile ? pickShape(shapeFile, b.trip_id, b.route_id ? [b.route_id] : [], b.lat, b.lon) : null
    const [lat, lon] = snapToShape(sh, b.lat, b.lon)
    return { id: b.id, registration: b.registration, lat, lon, track_state: b.track_state, last_gps_update: b.feed_ts, tip: `${b.registration} · ${ageLabel(b.feed_ts)}` }
  }), [shown, shapeFile])

  return (
    <div className="phone-shell" style={{ display: 'flex', flexDirection: 'column', height: '100dvh', minHeight: 0, overflow: 'hidden' }}>
      <StatusBar />
      <div style={{ background: 'var(--blue)', padding: '8px 14px 12px', display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
        <button onClick={() => nav(-1)} style={{ width: 32, height: 32, borderRadius: '50%', background: 'rgba(255,255,255,0.15)', border: 'none', color: 'white', fontSize: 16, cursor: 'pointer' }}>←</button>
        <div style={{ flex: 1, fontFamily: 'Rajdhani,sans-serif', fontSize: 18, fontWeight: 700, color: 'white' }}>🗺️ {titleInfo ? `${titleInfo.code} ${titleInfo.name}` : t('mapTitle')}</div>
        {cfg?.enabled && (
          <div style={{ background: 'rgba(255,255,255,0.14)', borderRadius: 20, padding: '4px 10px', fontSize: 11, fontWeight: 600, color: 'white', display: 'flex', alignItems: 'center', gap: 5 }}>
            <span className="live-dot" /> {shown.length} {t('liveCount')}
          </div>
        )}
      </div>

      <div style={{ flex: 1, position: 'relative', minHeight: 0 }}>
        {cfg?.enabled !== false ? (
          <LiveMap fitKey={routeId ? `route:${routeId}:${shape ? "g" : "s"}` : "citywide"} stops={shapeStops} path={shape?.p} buses={mapBuses} selectedId={sel} onSelect={setSel} />
        ) : (
          <div style={{ padding: 30, textAlign: 'center', color: 'var(--mute)', fontSize: 14 }}>{t('trackingOff')}</div>
        )}
        {!loading && cfg?.enabled && shown.length === 0 && (
          <div style={{ position: 'absolute', top: 12, left: '50%', transform: 'translateX(-50%)', background: 'white', borderRadius: 20, padding: '6px 14px', fontSize: 12, fontWeight: 600, boxShadow: '0 2px 10px rgba(0,0,0,0.2)', zIndex: 500, whiteSpace: 'nowrap' }}>
            {t('noLiveBuses')}
          </div>
        )}

        {selBus && (
          <div style={{ position: 'absolute', left: 10, right: 10, bottom: 78, zIndex: 600, background: 'white', borderRadius: 16, padding: '12px 14px', boxShadow: '0 6px 24px rgba(13,43,94,0.25)' }}>
            <button onClick={() => setSel(undefined)} aria-label="Close" style={{ position: 'absolute', top: 8, right: 10, background: 'none', border: 'none', fontSize: 16, color: 'var(--mute)', cursor: 'pointer' }}>✕</button>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingRight: 24 }}>
              {info?.code && <div style={{ background: 'var(--blue)', color: 'white', fontFamily: 'Rajdhani,sans-serif', fontSize: 13, fontWeight: 700, padding: '2px 8px', borderRadius: 6 }}>{info.code}</div>}
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{info?.name}</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
              <span style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 19, fontWeight: 700, color: 'var(--text)' }}>{selBus.registration}</span>
              <span style={{ fontSize: 12, color: 'var(--mute)' }}>Last updated {ageLabel(selBus.feed_ts)}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
              <div style={{ fontSize: 12, color: 'var(--mute)' }}>
                {selBus.speed_kmph != null ? `${t('speedLabel')} ${Math.round(selBus.speed_kmph)} km/h` : ''}{selBus.depot ? ` · ${selBus.depot}` : ''}
              </div>
              {appRoute && (
                <button onClick={() => nav(`/bus?route=${encodeURIComponent(appRoute)}`)}
                  style={{ background: 'var(--blue)', color: 'white', border: 'none', borderRadius: 8, padding: '6px 14px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                  {t('viewRoute')} {appRoute} →
                </button>
              )}
            </div>
          </div>
        )}

        <div style={{ position: 'absolute', left: 8, bottom: 70, zIndex: 400, fontSize: 9, color: 'var(--mute)', background: 'rgba(255,255,255,0.85)', padding: '1px 6px', borderRadius: 8 }}>
          <a href={RT_ATTRIBUTION_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--mute)' }}>{t('liveSource')}</a>
        </div>
      </div>

      <div className="bottom-nav">
        {[['🏠', t('home'), '/'], ['🚌', t('buses'), '/buses'], ['🎟️', 'Ticket', '/tickets'], ['🪪', t('epass'), '/epass'], ['⏰', t('timetable'), '/timetable'], ['👤', t('profile'), '/profile']].map(([icon, label, path], i) => (
          <button key={i} className="nav-item" onClick={() => nav(path)}>
            <div className="nav-icon">{icon}</div>
            <div className="nav-label">{label}</div>
          </button>
        ))}
      </div>
    </div>
  )
}
