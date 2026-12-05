import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useLang } from '../i18n/LanguageContext'
import StatusBar from './StatusBar'
import LiveMap from './LiveMap'
import { loadShapes, pickShape, snapToShape, routeInfo, currentStopOnShape, stopArrivalTimes, type TrailPoint } from '../lib/shapes'
import { useRequireCity } from '../hooks/useRequireCity'
import { cityName } from '../lib/cities'
import { supabase } from '../lib/supabase'
import {
  getRtConfig, fetchAllLive, inCity, getGtfsToApp, gtfsLabel, RT_ATTRIBUTION_URL,
  type AnyLiveBus, type RtConfig,
} from '../lib/tracking'

// Citywide live map: every bus of the selected city in the reclaim.city feed, whether or not its
// route is mapped to an app route. Tap a bus for its details.
export default function LiveMapPage() {
  const { t, lang } = useLang()
  const city = useRequireCity()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const routeId = params.get('route') || ''   // gtfs route_id: focus one feed route
  const busParam = params.get('bus') || ''    // registration to open first
  const busesParam = params.get('buses') || ''  // only these registrations (the buses of a from→to / route search)
  const onlyBuses = useMemo(() => (busesParam ? new Set(busesParam.split(',').filter(Boolean)) : null), [busesParam])
  const [cfg, setCfg] = useState<RtConfig | null>(null)
  const [buses, setBuses] = useState<AnyLiveBus[]>([])
  const [toApp, setToApp] = useState<Record<string, string>>({})
  const [sel, setSel] = useState<string | undefined>()
  const [loading, setLoading] = useState(true)
  const [sheetOpen, setSheetOpen] = useState(true)
  const [shapeFile, setShapeFile] = useState<Awaited<ReturnType<typeof loadShapes>>>(null)

  const load = useCallback(async () => {
    try {
      const c = await getRtConfig()
      setCfg(c)
      if (!c.enabled) return
      // a focused route also lists buses that reported up to 2 h ago (labelled with their age)
      setBuses(await fetchAllLive(c, c.staleAfterS))   // live buses only (reported within 15 min)
    } catch (e) { console.error(e) } finally { setLoading(false) }
  }, [routeId])

  useEffect(() => { load(); getGtfsToApp().then(setToApp); setShapeFile(null); loadShapes().then(setShapeFile) }, [load, city?.id])
  useEffect(() => { const iv = setInterval(load, 15000); return () => clearInterval(iv) }, [load])

  // city map: only buses inside the selected city's area; a focused route shows all its buses
  const shown = useMemo(() => (routeId ? buses.filter(b => (b.route_id || 'none') === routeId) : onlyBuses ? buses.filter(b => onlyBuses.has(b.registration)) : buses.filter(b => inCity(b.lat, b.lon))), [routeId, buses, city?.id, onlyBuses])
  // in route mode, open the most recently updated bus straight away
  useEffect(() => {
    if (routeId && !sel && shown.length > 0) {
      const wanted = busParam ? shown.find(b => b.registration === busParam) : undefined
      if (wanted) { setSel(wanted.id); return }
      const newest = [...shown].sort((a, b) => new Date(b.feed_ts).getTime() - new Date(a.feed_ts).getTime())[0]
      setSel(newest.id)
    }
  }, [routeId, shown, sel, busParam])

  const selBus = shown.find(b => b.id === sel)
  const info = selBus ? (selBus.route_id ? (routeInfo(shapeFile, selBus.route_id) || gtfsLabel(selBus.route_id)) : { code: '', name: 'Trip not assigned' }) : null
  const titleInfo = routeId === 'none' ? { code: '', name: 'Trip not assigned' } : routeId ? (routeInfo(shapeFile, routeId) || gtfsLabel(routeId)) : null
  const appRoute = selBus?.route_id ? toApp[selBus.route_id] : undefined

  // route line + stops of the tapped bus (real GTFS geometry)
  const shape = !shapeFile ? null
    : selBus ? pickShape(shapeFile, selBus.trip_id, selBus.route_id ? [selBus.route_id] : [], selBus.lat, selBus.lon)
    : routeId ? pickShape(shapeFile, null, [routeId]) : null
  const curIdx = selBus && shape ? currentStopOnShape(shape, selBus.lat, selBus.lon) : 0

  // GPS history of the selected bus (last 5 h) -> estimated time it reached each stop
  const [trail, setTrail] = useState<TrailPoint[]>([])
  const selReg = selBus?.registration
  const selTs = selBus?.feed_ts
  useEffect(() => {
    if (!selReg || !routeId) { setTrail([]); return }
    let alive = true
    const since = new Date(Date.now() - 5 * 3600 * 1000).toISOString()
    supabase.from('rt_position_log').select('lat,lon,feed_ts').eq('registration', selReg).gte('feed_ts', since).order('feed_ts', { ascending: true }).limit(200)
      .then(({ data }) => {
        if (!alive) return
        setTrail((data || []).map((r: { lat: number; lon: number; feed_ts: string }) => ({ lat: r.lat, lon: r.lon, ts: new Date(r.feed_ts).getTime() })))
      })
    return () => { alive = false }
  }, [selReg, selTs, routeId])
  const arrivals = useMemo(() => {
    if (!shape || !selBus || !trail.length) return [] as (number | null)[]
    const cur = { lat: selBus.lat, lon: selBus.lon, ts: new Date(selBus.feed_ts).getTime() }
    const all = trail.some(p => p.ts >= cur.ts) ? trail : [...trail, cur]
    return stopArrivalTimes(shape, all)
  }, [shape, selBus, trail])
  const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).toUpperCase()
  const shapeStops = shape ? shape.s.map((x, i) => ({ stop_name: x[0], stop_index: i + 1, latitude: x[1], longitude: x[2] })) : []

  // show each bus on its road line when it is close to it (GTFS lines are coarse, GPS is noisy)
  const mapBuses = useMemo(() => shown.map(b => {
    const sh = shapeFile ? pickShape(shapeFile, b.trip_id, b.route_id ? [b.route_id] : [], b.lat, b.lon) : null
    const [lat, lon] = snapToShape(sh, b.lat, b.lon)
    return { id: b.id, registration: b.registration, lat, lon, track_state: b.track_state, last_gps_update: b.feed_ts, tip: b.registration }
  }), [shown, shapeFile])

  return (
    <div className="phone-shell" style={{ display: 'flex', flexDirection: 'column', height: '100dvh', minHeight: 0, overflow: 'hidden' }}>
      <StatusBar />
      <div style={{ background: 'var(--blue)', padding: '8px 14px 12px', display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
        <button onClick={() => nav(-1)} style={{ width: 32, height: 32, borderRadius: '50%', background: 'rgba(255,255,255,0.15)', border: 'none', color: 'white', fontSize: 16, cursor: 'pointer' }}>←</button>
        <div style={{ flex: 1, fontFamily: 'Rajdhani,sans-serif', fontSize: 18, fontWeight: 700, color: 'white' }}>🗺️ {titleInfo ? `${(titleInfo as { num?: string }).num || titleInfo.code} ${titleInfo.name}` : onlyBuses ? `${t('mapTitle')} · ${lang === 'te' ? 'శోధన బస్సులు' : lang === 'hi' ? 'खोजी गई बसें' : 'searched buses'}` : `${t('mapTitle')}${city ? ' · ' + cityName(city, lang) : ''}`}</div>
        {cfg?.enabled && (
          <div style={{ background: 'rgba(255,255,255,0.14)', borderRadius: 20, padding: '4px 10px', fontSize: 11, fontWeight: 600, color: 'white', display: 'flex', alignItems: 'center', gap: 5 }}>
            ● {shown.length} {t('liveCount')}
          </div>
        )}
      </div>

      <div style={{ flex: 1, position: 'relative', minHeight: 0 }}>
        {cfg?.enabled !== false ? (
          <LiveMap fitKey={routeId ? `route:${routeId}:${shape ? "g" : "s"}` : `citywide:${city?.id}:${busesParam}`} stops={shapeStops} path={shape?.p} buses={mapBuses} selectedId={sel} onSelect={setSel} />
        ) : (
          <div style={{ padding: 30, textAlign: 'center', color: 'var(--mute)', fontSize: 14 }}>{t('trackingOff')}</div>
        )}
        {!loading && cfg?.enabled && shown.length === 0 && (
          <div style={{ position: 'absolute', top: 12, left: '50%', transform: 'translateX(-50%)', background: 'white', borderRadius: 20, padding: '6px 14px', fontSize: 12, fontWeight: 600, boxShadow: '0 2px 10px rgba(0,0,0,0.2)', zIndex: 500, whiteSpace: 'nowrap' }}>
            {t('noLiveBuses')}
          </div>
        )}

        {selBus && !routeId && (
          <div style={{ position: 'absolute', left: 10, right: 10, bottom: 78, zIndex: 600, background: 'white', borderRadius: 16, padding: '12px 14px', boxShadow: '0 6px 24px rgba(13,43,94,0.25)' }}>
            <button onClick={() => setSel(undefined)} aria-label="Close" style={{ position: 'absolute', top: 8, right: 10, background: 'none', border: 'none', fontSize: 16, color: 'var(--mute)', cursor: 'pointer' }}>✕</button>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingRight: 24 }}>
              {info?.code && <div style={{ background: 'var(--blue)', color: 'white', fontFamily: 'Rajdhani,sans-serif', fontSize: 13, fontWeight: 700, padding: '2px 8px', borderRadius: 6 }}>{(info as { num?: string }).num || info.code}</div>}
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{info?.name}</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
              <span style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 19, fontWeight: 700, color: 'var(--text)' }}>{selBus.registration}</span>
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

        {!routeId && <div style={{ position: 'absolute', left: 8, bottom: 70, zIndex: 400, fontSize: 9, color: 'var(--mute)', background: 'rgba(255,255,255,0.85)', padding: '1px 6px', borderRadius: 8 }}>
          <a href={RT_ATTRIBUTION_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--mute)' }}>{t('liveSource')}</a>
        </div>}
      </div>

      {routeId && (
        <div style={{
          position: 'relative', zIndex: 600, background: 'white', borderRadius: '18px 18px 0 0', marginTop: -14,
          boxShadow: '0 -6px 24px rgba(13,43,94,0.18)', display: 'flex', flexDirection: 'column',
          height: sheetOpen ? '46%' : 118, transition: 'height .35s cubic-bezier(.2,.8,.2,1)', flexShrink: 0,
        }}>
          <button onClick={() => setSheetOpen(o => !o)} aria-label="Toggle details"
            style={{ background: 'none', border: 'none', padding: '8px 0 4px', cursor: 'pointer', flexShrink: 0 }}>
            <div style={{ width: 38, height: 4, borderRadius: 2, background: '#D1DCF0', margin: '0 auto' }} />
          </button>

          {shown.length > 1 && (
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto', padding: '0 14px 8px', flexShrink: 0 }}>
              {shown.map(b => (
                <button key={b.id} onClick={() => setSel(b.id)} style={{
                  padding: '5px 12px', borderRadius: 20, whiteSpace: 'nowrap', fontSize: 11, fontWeight: 600, cursor: 'pointer',
                  border: `1.5px solid ${sel === b.id ? 'var(--blue)' : '#E2E8F0'}`,
                  background: sel === b.id ? 'var(--blue)' : 'white',
                  color: sel === b.id ? 'white' : 'var(--text)', transition: 'all .2s ease',
                }}>{b.registration}</button>
              ))}
            </div>
          )}

          <div style={{ padding: '0 16px 8px', flexShrink: 0 }}>
            {selBus ? (
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 20, fontWeight: 700, color: 'var(--text)' }}>{selBus.registration}</span>
              </div>
            ) : (
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--mute)' }}>{t('noLiveBusNow')}</div>
            )}
          </div>

          <div style={{ flex: 1, overflowY: 'auto', padding: '0 16px 12px', borderTop: '1px solid #F0F4FA' }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--mute)', textTransform: 'uppercase' as const, letterSpacing: 0.5, margin: '10px 0 8px' }}>{t('stopsLabel')}</div>
            <div style={{ position: 'relative', paddingLeft: 26 }}>
              {(shape?.s || []).map((stop, idx, arr) => {
                const n = idx + 1
                const isLast = idx === arr.length - 1
                const passed = !!selBus && n < curIdx
                const here = !!selBus && n === curIdx
                return (
                  <div key={idx} style={{ position: 'relative', paddingBottom: isLast ? 0 : 16 }}>
                    {!isLast && <div style={{ position: 'absolute', left: -17, top: 14, bottom: -2, width: 2, background: passed ? '#1A7A4A' : '#E2E8F0' }} />}
                    <div style={{
                      position: 'absolute', left: -24, top: 2, width: here ? 16 : 12, height: here ? 16 : 12,
                      marginLeft: here ? -2 : 0, borderRadius: '50%', boxSizing: 'border-box',
                      background: here ? 'var(--blue)' : passed ? '#1A7A4A' : 'white',
                      border: `2.5px solid ${here ? 'var(--blue)' : passed ? '#1A7A4A' : '#D1DCF0'}`,
                      boxShadow: here ? '0 0 0 4px rgba(27,58,107,0.18)' : 'none',
                    }} />
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                      <div style={{ fontSize: here ? 14 : 13, fontWeight: here ? 700 : 500, color: here ? 'var(--blue)' : passed ? '#1A7A4A' : 'var(--text)', lineHeight: '18px' }}>{stop[0]}</div>
                      {(passed || here) && arrivals[idx] != null && (
                        <div style={{ fontSize: 11, fontWeight: 600, color: here ? 'var(--blue)' : 'var(--mute)', flexShrink: 0 }}>{clock(arrivals[idx] as number)}</div>
                      )}
                      {here && arrivals[idx] == null && selBus && (
                        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--blue)', flexShrink: 0 }}>as of {clock(new Date(selBus.feed_ts).getTime())}</div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
            {selBus && appRoute && (
              <button onClick={() => nav(`/bus?route=${encodeURIComponent(appRoute)}`)}
                style={{ marginTop: 14, background: 'var(--blue)', color: 'white', border: 'none', borderRadius: 8, padding: '6px 14px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                {t('viewRoute')} {appRoute} →
              </button>
            )}
            {selBus && arrivals.some(x => x != null) && (
              <div style={{ fontSize: 10, color: 'var(--mute)', marginTop: 12 }}>Times are estimated between the bus's GPS pings; stops are left blank when the bus was silent for too long.</div>
            )}
            <div style={{ fontSize: 10, color: 'var(--mute)', marginTop: 14 }}>
              <a href={RT_ATTRIBUTION_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--mute)' }}>{t('liveSource')}</a>
            </div>
          </div>
        </div>
      )}

      {!routeId && <div className="bottom-nav">
        {[['🏠', t('home'), '/'], ['🚌', t('buses'), '/buses'], ['🎟️', 'Ticket', '/tickets'], ['🪪', t('epass'), '/epass'], ['⏰', t('timetable'), '/timetable'], ['👤', t('profile'), '/profile']].map(([icon, label, path], i) => (
          <button key={i} className="nav-item" onClick={() => nav(path)}>
            <div className="nav-icon">{icon}</div>
            <div className="nav-label">{label}</div>
          </button>
        ))}
      </div>}
    </div>
  )
}
