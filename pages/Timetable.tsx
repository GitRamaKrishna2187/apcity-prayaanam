import { useState, useEffect, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLang } from '../i18n/LanguageContext'
import { getRtConfig, fetchAllLive, LIVE_WINDOW_S, type AnyLiveBus } from '../lib/tracking'
import StatusBar from './StatusBar'
import { useRequireCity } from '../hooks/useRequireCity'
import { cityName } from '../lib/cities'

// Timetable from the reclaim.city APSRTC GTFS (ODbL 1.0, © reclaim.city contributors):
// scheduled trips of the Visakhapatnam routes. Bundled per city as /data/<city>/timetable.json (first-stop departure,
// last-stop arrival, per direction). All services run daily in this feed.
interface Dir { f: string; t: string; x: [number, number, string, number][] }   // [dep, arr, trip id, service-type index]
interface FRoute { c: string; n: string; y: string; s: string; d: Dir[] }
interface TT { types: string[]; ac: number[]; routes: Record<string, FRoute> }

function nowISTMins(): number {
  const ist = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }))
  return ist.getHours() * 60 + ist.getMinutes()
}
function fmt(m: number): string {
  const h = Math.floor(m / 60) % 24, mm = m % 60
  return `${h % 12 || 12}:${String(mm).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`
}
function countdown(diff: number): string {
  if (diff <= 0) return 'Now'
  if (diff < 60) return `${diff} min`
  return `${Math.floor(diff / 60)}h ${diff % 60}m`
}
const isFresh = (b: AnyLiveBus) => (Date.now() - new Date(b.feed_ts).getTime()) / 1000 < LIVE_WINDOW_S
const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

export default function Timetable() {
  const { t, lang } = useLang()
  const nav = useNavigate()
  const city = useRequireCity()

  const [data, setData]       = useState<TT | null>(null)
  const [failed, setFailed]   = useState(false)
  const [search, setSearch]   = useState('')
  const [typeFilter, setTypeFilter] = useState('all')
  const [selId, setSelId]     = useState('')
  const [dirIdx, setDirIdx]   = useState(0)
  const [tick, setTick]       = useState(0)
  const [allLive, setAllLive] = useState<AnyLiveBus[]>([])

  useEffect(() => {
    if (!city) return
    setData(null); setFailed(false); setSelId(''); setSearch(''); setTypeFilter('all')
    fetch(`/data/${city.id}/timetable.json`).then(r => (r.ok ? r.json() : Promise.reject())).then(setData).catch(() => setFailed(true))
  }, [city?.id])
  useEffect(() => {
    const iv = setInterval(() => setTick(x => x + 1), 30000)
    return () => clearInterval(iv)
  }, [])

  // All feed buses (refreshed every 20 s). Reports up to 2 h old are kept and labelled with their age.
  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const cfg = await getRtConfig()
        if (!cfg.enabled) return
        const all = await fetchAllLive(cfg, cfg.staleAfterS)   // live buses only
        if (alive) setAllLive(all)
      } catch { /* keep previous */ }
    }
    load()
    const iv = setInterval(load, 20000)
    return () => { alive = false; clearInterval(iv) }
  }, [])
  const live = useMemo(() => allLive.filter(b => b.route_id === selId && isFresh(b)).sort((a, b) => b.feed_ts.localeCompare(a.feed_ts)), [allLive, selId])
  const liveCount = useMemo(() => {
    const m: Record<string, number> = {}
    for (const b of allLive) if (b.route_id && data?.routes[b.route_id] && isFresh(b)) m[b.route_id] = (m[b.route_id] || 0) + 1
    return m
  }, [allLive, data])
  const liveByTrip = useMemo(() => {
    const m: Record<string, AnyLiveBus> = {}
    for (const b of live) if (b.trip_id && !m[b.trip_id]) m[b.trip_id] = b
    return m
  }, [live])
  const openBus = (reg: string) => nav(`/map?route=${encodeURIComponent(selId)}&bus=${encodeURIComponent(reg)}`)

  const totalLive = useMemo(() => Object.values(liveCount).reduce((a, b) => a + b, 0), [liveCount])
  const list = useMemo(() => {
    if (!data) return []
    const q = search.trim().toLowerCase()
    return Object.entries(data.routes)
      .filter(([, r]) => typeFilter === 'all' || r.y === typeFilter)
      .filter(([, r]) => !q || r.c.toLowerCase().includes(q) || r.n.toLowerCase().includes(q) || r.s.toLowerCase().includes(q))
      // routes with live buses first (most live buses on top), then the rest in route-number order
      .sort((a, b) => (liveCount[b[0]] || 0) - (liveCount[a[0]] || 0) || natural(a[1].c, b[1].c))
  }, [data, search, liveCount, typeFilter])
  // bus types in this city: routes per type, and how many of them have live buses
  const typeOptions = useMemo(() => {
    const m: Record<string, { n: number; live: number }> = {}
    for (const [id, r] of Object.entries(data?.routes || {})) {
      const o = (m[r.y || 'Other'] ||= { n: 0, live: 0 })
      o.n++; if (liveCount[id]) o.live++
    }
    return Object.entries(m).sort((a, b) => b[1].live - a[1].live || b[1].n - a[1].n)
  }, [data, liveCount])
  const shownLive = useMemo(() => list.reduce((a, [id]) => a + (liveCount[id] || 0), 0), [list, liveCount])
  const shownLiveRoutes = useMemo(() => list.filter(([id]) => liveCount[id]).length, [list, liveCount])

  const sel = data && selId ? data.routes[selId] : null
  const dir = sel ? sel.d[Math.min(dirIdx, sel.d.length - 1)] : null
  void tick
  const now = nowISTMins()
  const trips = dir ? dir.x : []
  const nextIdx = trips.findIndex(([d, a]) => d >= now || (d <= now && now <= a))
  const next = nextIdx >= 0 ? trips[nextIdx] : null
  const tripsPerDay = (r: FRoute) => r.d.reduce((s, x) => s + x.x.length, 0)

  return (
    <div className="phone-shell screen-enter">
      <StatusBar />

      <div style={{ background: 'var(--blue)', padding: '12px 16px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <button onClick={() => nav('/')} style={{ width: 30, height: 30, borderRadius: '50%', background: 'rgba(255,255,255,0.15)', border: 'none', color: 'white', fontSize: 16, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>←</button>
          <div style={{ flex: 1 }}>
            <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 20, fontWeight: 700, color: 'white' }}>⏰ {t('timetable')}</div>
            <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.6)' }}>{city ? cityName(city, lang) : ''} · {data ? `${Object.keys(data.routes).length} routes` : 'Loading'}</div>
          </div>
          <div style={{ background: 'rgba(255,255,255,0.14)', borderRadius: 20, padding: '4px 10px', fontSize: 11, fontWeight: 600, color: 'white', display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
            ● {totalLive} live
          </div>
        </div>
        <input type="text" className="search-input" placeholder="Search route number, name or stop..." value={search}
          onChange={e => { setSearch(e.target.value); setSelId(''); setDirIdx(0) }}
          style={{ width: '100%', padding: '11px 14px', outline: 'none', boxSizing: 'border-box' as const }} />
      </div>

      {data && !sel && (
        <div style={{ padding: '10px 14px 0' }}>
          <select value={typeFilter} onChange={e => setTypeFilter(e.target.value)} aria-label="Bus type"
            style={{ width: '100%', padding: '10px 14px', border: '1.5px solid #E2E8F0', borderRadius: 10, fontSize: 13, fontWeight: 500, color: 'var(--text)', background: 'white', cursor: 'pointer', appearance: 'auto', boxShadow: 'var(--shadow)' }}>
            <option value="all">🚌 All Bus Types ({Object.keys(data.routes).length})</option>
            {typeOptions.map(([ft, o]) => <option key={ft} value={ft}>{ft} ({o.n}{o.live ? ` · ${o.live} live` : ''})</option>)}
          </select>
        </div>
      )}

      <div className="scrollable" style={{ maxHeight: 'calc(100dvh - 150px)' }}>
        {failed && <div style={{ textAlign: 'center', padding: 40, color: 'var(--mute)' }}>Timetable could not be loaded. Please try again.</div>}
        {!data && !failed && <div style={{ textAlign: 'center', padding: 40, color: 'var(--mute)' }}>Loading timetable...</div>}

        {/* Route list */}
        {data && !sel && (
          <>
            {list.length === 0 && (
              <div style={{ textAlign: 'center', padding: 40 }}>
                <div style={{ fontSize: 32, marginBottom: 8 }}>🔍</div>
                <div style={{ fontSize: 14, color: 'var(--mute)' }}>No routes found{search ? ` for "${search}"` : ''}</div>
              </div>
            )}
            {list.length > 0 && (
              <>
                <div style={{ padding: '12px 14px 6px', fontSize: 12, fontWeight: 600, color: 'var(--mute)', textTransform: 'uppercase' as const, letterSpacing: 0.4 }}>
                  {search || typeFilter !== 'all' ? `${list.length} routes found` : 'Tap a route to view schedule'}
                </div>
                <div style={{ margin: '0 14px 8px', fontSize: 12, fontWeight: 700, color: shownLive ? 'var(--blue)' : 'var(--mute)' }}>
                  ● {shownLive} live bus{shownLive === 1 ? '' : 'es'} on {shownLiveRoutes} route{shownLiveRoutes === 1 ? '' : 's'} right now
                </div>
                <div style={{ padding: '0 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {list.map(([id, r], i) => (
                    <div key={id}>
                    {i > 0 && !liveCount[id] && liveCount[list[i - 1][0]] > 0 && (
                      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--mute)', textTransform: 'uppercase' as const, letterSpacing: 0.4, margin: '8px 2px 8px' }}>No live buses</div>
                    )}
                    <button onClick={() => { setSelId(id); setDirIdx(0) }}
                      style={{ background: liveCount[id] ? '#E7F6EC' : 'white', borderRadius: 12, padding: '12px 14px', boxShadow: 'var(--shadow)', border: liveCount[id] ? '1.5px solid #34A265' : '1.5px solid #EEF2F8', cursor: 'pointer', textAlign: 'left' as const, width: '100%', display: 'flex', alignItems: 'center', gap: 12 }}>
                      <div style={{ background: 'var(--blue)', color: 'white', fontFamily: 'Rajdhani,sans-serif', fontSize: 14, fontWeight: 700, padding: '3px 10px', borderRadius: 8, minWidth: 52, textAlign: 'center' as const, flexShrink: 0 }}>{r.c}</div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.n}</div>
                        <div style={{ fontSize: 11, color: 'var(--mute)', marginTop: 2 }}>{r.y ? `${r.y} · ` : ''}{tripsPerDay(r)} trips/day{liveCount[id] ? <span style={{ color: '#146B3A', fontWeight: 700 }}> · ● {liveCount[id]} live</span> : null}</div>
                      </div>
                      <span style={{ fontSize: 16, color: 'var(--blue)' }}>›</span>
                    </button>
                    </div>
                  ))}
                </div>
                <div style={{ height: 20 }} />
              </>
            )}
          </>
        )}

        {/* Timetable of the selected route */}
        {sel && dir && (
          <>
            <div style={{ margin: '12px 14px 0', background: 'white', borderRadius: 12, padding: 14, boxShadow: 'var(--shadow)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                <div style={{ background: 'var(--blue)', color: 'white', fontFamily: 'Rajdhani,sans-serif', fontSize: 18, fontWeight: 700, padding: '3px 12px', borderRadius: 8 }}>{sel.c}</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{sel.n}</div>
                  <div style={{ fontSize: 11, color: 'var(--mute)', marginTop: 1 }}>{sel.y ? `${sel.y} · ` : ''}Daily · {tripsPerDay(sel)} trips</div>
                </div>
                <button onClick={() => { setSelId(''); setDirIdx(0) }}
                  style={{ background: '#F4F6FA', border: 'none', borderRadius: 8, padding: '5px 10px', fontSize: 12, color: 'var(--mute)', fontWeight: 600, cursor: 'pointer' }}>✕</button>
              </div>

              {sel.d.length > 1 && (
                <div style={{ display: 'flex', gap: 6, overflowX: 'auto', marginBottom: 10 }}>
                  {sel.d.map((d, i) => (
                    <button key={i} onClick={() => setDirIdx(i)} style={{
                      padding: '6px 12px', borderRadius: 20, whiteSpace: 'nowrap', fontSize: 11, fontWeight: 600, cursor: 'pointer',
                      border: `1.5px solid ${dirIdx === i ? 'var(--blue)' : '#E2E8F0'}`,
                      background: dirIdx === i ? 'var(--blue)' : 'white', color: dirIdx === i ? 'white' : 'var(--text)',
                    }}>{d.f} → {d.t}</button>
                  ))}
                </div>
              )}

              {live.length > 0 && (
                <div style={{ marginBottom: 10 }}>
                  <div style={{ fontSize: 10, fontWeight: 700, color: live.some(isFresh) ? 'var(--blue)' : 'var(--mute)', textTransform: 'uppercase' as const, letterSpacing: 0.5, marginBottom: 6 }}>
                    ● Live now · tap a bus to see where it is
                  </div>
                  <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
                    {live.map(b => {
                      const fresh = isFresh(b)
                      return (
                        <button key={b.id} onClick={() => openBus(b.registration)} style={{
                          flexShrink: 0, padding: '6px 10px', borderRadius: 10, cursor: 'pointer', textAlign: 'left' as const,
                          border: `1.5px solid ${fresh ? 'var(--blue)' : '#D1D5DB'}`, background: fresh ? '#EFF6FF' : '#F8F8F8',
                        }}>
                          <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 13, fontWeight: 700, color: fresh ? 'var(--blue)' : 'var(--mute)' }}>{b.registration}</div>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}
              {live.length === 0 && allLive.length > 0 && (
                <div style={{ fontSize: 11, color: 'var(--mute)', marginBottom: 10 }}>No live bus on this route right now.</div>
              )}

              {next && (
                <div style={{ background: 'linear-gradient(135deg,var(--blue),#1A4A9A)', borderRadius: 10, padding: '12px 14px', color: 'white' }}>
                  <div style={{ fontSize: 10, opacity: 0.7, textTransform: 'uppercase' as const, letterSpacing: 0.5, marginBottom: 4 }}>
                    {next[0] <= now ? '🚌 Scheduled now' : 'Next bus'}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div>
                      <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 28, fontWeight: 700 }}>{fmt(next[0])}</div>
                      <div style={{ fontSize: 11, opacity: 0.7 }}>From {dir.f} · arrives {fmt(next[1])}</div>
                    </div>
                    <div style={{ background: 'rgba(255,255,255,0.2)', borderRadius: 20, padding: '6px 14px', fontSize: 14, fontWeight: 700 }}>
                      {countdown(next[0] - now)}
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div style={{ padding: '10px 14px 6px', fontSize: 12, fontWeight: 600, color: 'var(--mute)', textTransform: 'uppercase' as const, letterSpacing: 0.4, display: 'flex', justifyContent: 'space-between' }}>
              <span>{dir.f} → {dir.t}</span>
              <span style={{ fontWeight: 400 }}>{trips.length} trips</span>
            </div>

            <div style={{ padding: '0 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
              {trips.map(([dep, arr, tid, ty], idx) => {
                const lb       = liveByTrip[tid]
                const inProg   = dep <= now && now <= arr
                const running  = !!lb && isFresh(lb)
                const departed = !running && !inProg && dep < now
                const diff     = dep - now
                const isN      = !running && !inProg && !departed && diff <= 90
                const showNow  = idx > 0 && idx === nextIdx && nextIdx > 0
                return (
                  <div key={idx}>
                    {showNow && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', margin: '4px 0' }}>
                        <div style={{ flex: 1, height: 1.5, background: 'var(--blue)', opacity: 0.3 }} />
                        <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--blue)', background: '#EFF6FF', padding: '3px 10px', borderRadius: 20, border: '1px solid var(--blue)', whiteSpace: 'nowrap' }}>
                          ▼ NOW — {fmt(now)}
                        </div>
                        <div style={{ flex: 1, height: 1.5, background: 'var(--blue)', opacity: 0.3 }} />
                      </div>
                    )}
                    <div onClick={lb ? () => openBus(lb.registration) : undefined} style={{
                      cursor: lb ? 'pointer' : 'default',
                      background: running ? '#E7F6EC' : isN ? '#EFF6FF' : departed ? '#F8F8F8' : 'white',
                      borderRadius: 10, padding: '10px 14px', boxShadow: departed ? 'none' : 'var(--shadow)',
                      border: running ? '1.5px solid #34A265' : isN ? '1.5px solid var(--blue)' : departed ? '1px solid #F0F0F0' : '1.5px solid #EEF2F8',
                      display: 'flex', alignItems: 'center', gap: 12, opacity: departed ? 0.55 : 1,
                    }}>
                      <div style={{ minWidth: 70, textAlign: 'center' as const }}>
                        <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 20, fontWeight: departed ? 400 : 700, color: running ? '#146B3A' : isN ? 'var(--blue)' : departed ? 'var(--mute)' : 'var(--text)' }}>{fmt(dep)}</div>
                        <div style={{ fontSize: 10, color: 'var(--mute)' }}>→ {fmt(arr)}</div>
                      </div>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 11, color: 'var(--mute)' }}>Daily{ty >= 0 && data ? ` · ${data.types[ty]}` : ''}{ty >= 0 && data?.ac[ty] ? ' · ❄ AC' : ''}</div>
                        {lb && <div style={{ fontSize: 11, fontWeight: 600, color: running ? 'var(--blue)' : 'var(--mute)' }}>{lb.registration}</div>}
                        {!lb && inProg && <div style={{ fontSize: 11, color: 'var(--mute)' }}>Scheduled now · no live data</div>}
                        {isN && <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--blue)' }}>Next bus</div>}
                      </div>
                      <div style={{ textAlign: 'right' as const, flexShrink: 0 }}>
                        {running ? (
                          <div style={{ background: '#2E9E5B', color: 'white', fontSize: 10, fontWeight: 700, padding: '3px 8px', borderRadius: 20 }}>● LIVE ›</div>
                        ) : lb ? (
                          <div style={{ fontSize: 10, color: 'var(--mute)', fontWeight: 700 }}>Seen earlier ›</div>
                        ) : inProg ? (
                          <div style={{ fontSize: 10, color: '#9CA3AF', fontWeight: 600 }}>No GPS</div>
                        ) : departed ? (
                          <div style={{ fontSize: 10, color: '#9CA3AF', fontWeight: 600 }}>✓ Completed</div>
                        ) : (
                          <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 15, fontWeight: 700, color: isN ? 'var(--blue)' : 'var(--mute)' }}>{countdown(diff)}</div>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}

              <button onClick={() => nav(`/map?route=${encodeURIComponent(selId)}`)}
                style={{ width: '100%', padding: 12, background: 'var(--blue)', color: 'white', border: 'none', borderRadius: 10, fontFamily: 'Rajdhani,sans-serif', fontSize: 15, fontWeight: 700, cursor: 'pointer', marginTop: 8 }}>
                🚌 View live buses on {sel.c}
              </button>
              <div style={{ fontSize: 10, color: 'var(--mute)', textAlign: 'center', marginTop: 6 }}>
                Routes, stops & times: reclaim.city (ODbL) · Vizag Bus Map · unofficial data
              </div>
            </div>
            <div style={{ height: 20 }} />
          </>
        )}
      </div>

      <div className="bottom-nav">
        {([['🏠', t('home'), '/'], ['🚌', t('buses'), '/buses'], ['🎟️', 'Ticket', '/tickets'], ['🪪', t('epass'), '/epass'], ['⏰', t('timetable'), '/timetable'], ['👤', t('profile'), '/profile']] as [string, string, string][]).map(([icon, label, path], i) => (
          <button key={i} className={`nav-item${path === '/timetable' ? ' active' : ''}`} onClick={() => nav(path)}>
            <div className="nav-icon">{icon}</div>
            {path === '/timetable' && <div className="nav-dot" />}
            <div className="nav-label" style={path === '/timetable' ? { color: 'var(--blue)' } : {}}>{label}</div>
          </button>
        ))}
      </div>
    </div>
  )
}
