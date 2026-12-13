import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLang } from '../i18n/LanguageContext'
import { supabase } from '../lib/supabase'
import type { Language } from '../i18n/LanguageContext'
import StatusBar from './StatusBar'
import { getRtConfig } from '../lib/tracking'
import { loadShapes, suggestStops } from '../lib/shapes'
import { CITIES, useCity, setCity, cityOption } from '../lib/cities'

interface Stop { stop_name: string; city: string }
interface Announcement { id: string; message: string; type: string }
interface RecentSearch { from: string; to: string; date: string; count: number }

const RECENT_KEY = 'apcity-recent-searches'

export default function Home() {
  const { t, lang, setLang } = useLang()
  const nav = useNavigate()
  const city = useCity()

  const [mode, setMode] = useState<'stops'|'route'>('stops')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [routeNo, setRouteNo] = useState('')
  const [fromSugg, setFromSugg] = useState<Stop[]>([])
  const [toSugg, setToSugg] = useState<Stop[]>([])
  const [fromFocus, setFromFocus] = useState(false)
  const [toFocus, setToFocus] = useState(false)
  const [announcements, setAnnouncements] = useState<Announcement[]>([])
  const [recentSearches, setRecentSearches] = useState<RecentSearch[]>([])
  const [showLang, setShowLang] = useState(false)
  const [annIdx, setAnnIdx] = useState(0)
  const fromRef = useRef<HTMLInputElement>(null)
  const toRef   = useRef<HTMLInputElement>(null)

  useEffect(() => {
    supabase.from('announcements').select('id,message,type')
      .eq('active', true).order('created_at', { ascending: false })
      .then(({ data }) => { if (data) setAnnouncements(data) })
  }, [])

  useEffect(() => {
    try {
      const raw = localStorage.getItem(RECENT_KEY)
      if (raw) setRecentSearches(JSON.parse(raw).slice(0, 3))
    } catch {}
  }, [])

  useEffect(() => {
    if (announcements.length <= 1) return
    const timer = setInterval(() => setAnnIdx(i => (i + 1) % announcements.length), 4000)
    return () => clearInterval(timer)
  }, [announcements])

  async function fetchSugg(q: string, setter: (s: Stop[]) => void) {
    if (q.length < 2) { setter([]); return }
    // Live feed on: stop names come from the reclaim.city feed (real stops), not the app's old demo list
    try {
      const cfg = await getRtConfig()
      if (cfg.enabled) {
        const f = await loadShapes()
        if (f) { setter(suggestStops(f, q).map(s => ({ stop_name: s.name, city: `${s.routes} route${s.routes === 1 ? '' : 's'}` }))); return }
      }
    } catch { /* fall back to the app list */ }
    const { data } = await supabase.from('bus_stops')
      .select('stop_name,city').ilike('stop_name', `%${q}%`).limit(6)
    if (data) {
      const unique = Array.from(new Map(data.map(s => [s.stop_name, s])).values())
      setter(unique)
    }
  }

  useEffect(() => { fetchSugg(from, setFromSugg) }, [from, city?.id])
  useEffect(() => { fetchSugg(to, setToSugg) }, [to, city?.id])

  // example stops in the placeholder follow the chosen city
  const EXAMPLES: Record<string, [string, string]> = {
    'andhra-pradesh': ['Visakhapatnam', 'Vijayawada'], visakhapatnam: ['RTC Complex', 'Rushikonda'],
    vijayawada: ['Vijayawada', 'Guntur'],
    guntur: ['Guntur', 'Vijayawada'],
    tirupati: ['Tirupathi', 'Naidupet'],
    kakinada: ['Kakinada', 'Ramachandrapuram'],
    rajahmundry: ['Rajamahendravaram', 'Nallajerla'],
    nellore: ['Nellore', 'Psr Bus Station'],
    kurnool: ['Kurnool', 'Kodumur'],
    anantapur: ['Anantapur', 'Gooty'],
    kadapa: ['Kadapa', 'Mydukur'],
    eluru: ['Vijayawada', 'Eluru'],
    ongole: ['Ongole', 'Singaraya Konda'],
    srikakulam: ['Srikakulam', 'Narasannapeta'],
    vizianagaram: ['Visakhapatnam', 'Vizianagaram'],
    machilipatnam: ['Machilipatnam', 'Pedana'],
    chittoor: ['Chittoor', 'Tirupathi'],
  }
  const ex = (city && EXAMPLES[city.id]) || ['RTC Complex', 'Rushikonda']
  const exFrom = (base: string) => base.replace(/RTC Complex/, ex[0])
  const exTo = (base: string) => base.replace(/Rushikonda/, ex[1])

  function pickCity(id: string) { setCity(id || null); setFrom(''); setTo(''); setRouteNo(''); setFromSugg([]); setToSugg([]) }

  function swap() { const tmp = from; setFrom(to); setTo(tmp) }

  function saveRecent(f: string, t2: string) {
    try {
      const raw = localStorage.getItem(RECENT_KEY)
      const prev: RecentSearch[] = raw ? JSON.parse(raw) : []
      const next = [
        { from: f, to: t2, date: 'Just now', count: Math.floor(Math.random() * 8) + 2 },
        ...prev.filter(r => !(r.from === f && r.to === t2))
      ].slice(0, 3)
      localStorage.setItem(RECENT_KEY, JSON.stringify(next))
      setRecentSearches(next)
    } catch {}
  }

  function search() {
    if (mode === 'route') {
      if (!routeNo.trim()) return
      nav(`/buses?route=${encodeURIComponent(routeNo.trim().toUpperCase())}`)
      return
    }
    if (!from.trim() || !to.trim()) return
    saveRecent(from.trim(), to.trim())
    nav(`/buses?from=${encodeURIComponent(from.trim())}&to=${encodeURIComponent(to.trim())}`)
  }

  function pickRecent(r: RecentSearch) {
    setFrom(r.from); setTo(r.to); setMode('stops')
    nav(`/buses?from=${encodeURIComponent(r.from)}&to=${encodeURIComponent(r.to)}`)
  }

  const annColors: Record<string, string> = {
    info: '#1B3A6B', warning: '#854F0B', success: '#0F6E56'
  }
  const ann = announcements[annIdx]

  const pickTitle = lang === 'te' ? 'మీ నగరాన్ని ఎంచుకోండి' : lang === 'hi' ? 'अपना शहर चुनें' : 'Select your city'
  const pickNote = lang === 'te' ? 'లైవ్ బస్సులు, టైమ్‌టేబుల్ మరియు రూట్ శోధన ఎంచుకున్న నగరం సేవలనే చూపిస్తాయి.'
    : lang === 'hi' ? 'लाइव बसें, समय सारणी और रूट खोज केवल चुने हुए शहर की सेवाएँ दिखाएँगी।'
    : 'Live buses, timetable and route search will show only the services of the city you choose.'
  const pickPlaceholder = lang === 'te' ? '— నగరం / జిల్లా —' : lang === 'hi' ? '— शहर / जिला —' : '— City / District —'

  // No city chosen yet: only the dropdown is shown; every other screen and icon appears after a choice
  if (!city) {
    return (
      <div className="phone-shell">
        <StatusBar />
        <div className="app-header">
          <div className="header-top">
            <div>
              <div className="app-logo">
                AP <span>CITY</span>
                <span style={{ color: 'var(--gold)', fontSize: 13, marginLeft: 6, fontWeight: 600, letterSpacing: 2 }}>PRAYAANAM</span>
              </div>
              <span className="app-sub">{lang === 'te' ? 'ఏపీసిటీ ప్రయాణం' : lang === 'hi' ? 'एपीसिटी प्रयाणम' : 'APCity Prayaanam'}</span>
            </div>
            <div className="header-actions">
              <button className="icon-btn" onClick={() => setShowLang(true)} style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.5 }}>
                {lang === 'te' ? 'తె' : lang === 'hi' ? 'हि' : 'EN'}
              </button>
            </div>
          </div>
        </div>
        <div className="scrollable">
          <div style={{ margin: '18px 14px', background: 'white', borderRadius: 14, padding: 18, boxShadow: 'var(--shadow)' }}>
            <div style={{ fontSize: 34, textAlign: 'center' }}>📍</div>
            <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 22, fontWeight: 700, color: 'var(--blue)', textAlign: 'center', marginTop: 4 }}>{pickTitle}</div>
            <div style={{ fontSize: 12.5, color: 'var(--mute)', textAlign: 'center', lineHeight: 1.5, margin: '6px 0 14px' }}>{pickNote}</div>
            <select className="city-select" value="" onChange={e => pickCity(e.target.value)} aria-label={pickTitle}>
              <option value="" disabled>{pickPlaceholder}</option>
              {CITIES.map(c => <option key={c.id} value={c.id}>{cityOption(c, lang)}</option>)}
            </select>
          </div>
        </div>
        {showLang && (
          <div className="lang-modal-overlay" onClick={() => setShowLang(false)}>
            <div className="lang-modal" onClick={e => e.stopPropagation()}>
              <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 18, fontWeight: 700, color: 'var(--blue)', marginBottom: 16, textAlign: 'center' }}>Select Language • భాష ఎంచుకోండి</div>
              {([
                { code: 'en' as Language, flag: '🇬🇧', name: 'English', native: 'English' },
                { code: 'te' as Language, flag: '🇮🇳', name: 'Telugu',  native: 'తెలుగు' },
                { code: 'hi' as Language, flag: '🇮🇳', name: 'Hindi',   native: 'हिंदी' },
              ]).map(l => (
                <div key={l.code} className={`lang-option${lang === l.code ? ' selected' : ''}`} onClick={() => { setLang(l.code); setShowLang(false) }}>
                  <span className="lang-flag">{l.flag}</span>
                  <div><div className="lang-name">{l.name}</div><div className="lang-native">{l.native}</div></div>
                  {lang === l.code && <span style={{ marginLeft: 'auto', color: 'var(--blue)', fontSize: 18 }}>✓</span>}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="phone-shell">
      <StatusBar />

      {/* APP HEADER */}
      <div className="app-header">
        <div className="header-top">
          <div>
            <div className="app-logo">
              AP <span>CITY</span>
              <span style={{ color: 'var(--gold)', fontSize: 13, marginLeft: 6, fontWeight: 600, letterSpacing: 2 }}>PRAYAANAM</span>
            </div>
            <span className="app-sub">
              {lang === 'te' ? 'ఏపీసిటీ ప్రయాణం' : lang === 'hi' ? 'एपीसिटी प्रयाणम' : 'APCity Prayaanam'}
            </span>
          </div>
          <div className="header-actions">
            <button className="icon-btn" onClick={() => setShowLang(true)}
              style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.5 }}>
              {lang === 'te' ? 'తె' : lang === 'hi' ? 'हि' : 'EN'}
            </button>
            <button className="icon-btn" style={{ fontSize: 16 }}>🔔</button>
          </div>
        </div>

        {/* CITY DROPDOWN: everything below is for this city only */}
        <div className="city-pill">
          <span aria-hidden>📍</span>
          <select className="city-select city-select-compact" value={city.id} onChange={e => pickCity(e.target.value)} aria-label={pickTitle}>
            {CITIES.map(c => <option key={c.id} value={c.id}>{cityOption(c, lang)}</option>)}
          </select>
        </div>

        {/* SEARCH CARD */}
        <div style={{ background: 'white', borderRadius: 12, padding: 14, position: 'relative', boxShadow: '0 8px 32px rgba(13,43,94,0.15)' }}>

          <div style={{ fontSize: 11, color: '#1B3A6B', background: '#EEF4FF', borderRadius: 8, padding: '6px 10px', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6, lineHeight: 1.35 }}>
            <span>⏰</span><span>Press the Timetable icon to know the route number and upcoming buses</span>
          </div>

          {/* Mode toggle */}
          <div style={{ display: 'flex', background: '#F4F6FA', borderRadius: 8, padding: 3, marginBottom: 12 }}>
            {(['stops', 'route'] as const).map(m => (
              <button key={m} onClick={() => setMode(m)} style={{
                flex: 1, padding: '7px 0', borderRadius: 6, border: 'none', cursor: 'pointer',
                fontSize: 13, fontWeight: 600, transition: 'all 0.2s',
                background: mode === m ? 'white' : 'transparent',
                color: mode === m ? 'var(--blue)' : 'var(--mute)',
                boxShadow: mode === m ? '0 1px 4px rgba(0,0,0,0.12)' : 'none',
              }}>
                {m === 'stops' ? t('byStops') : t('byRoute')}
              </button>
            ))}
          </div>

          {mode === 'stops' ? (
          <>
              {/* FROM */}
              <div style={{ position: 'relative', marginBottom: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div style={{ width: 32, height: 32, borderRadius: '50%', background: '#E8F5E9', border: '2px solid #1A7A4A', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, color: '#1A7A4A', flexShrink: 0 }}>A</div>
                  <input ref={fromRef} className="form-input search-input" value={from}
                    onChange={e => setFrom(e.target.value)}
                    onFocus={() => setFromFocus(true)}
                    onBlur={() => setTimeout(() => setFromFocus(false), 150)}
                    placeholder={exFrom(t('from'))} style={{ flex: 1 }} />
                </div>
                {fromFocus && fromSugg.length > 0 && (
                  <div style={{ position: 'absolute', top: '100%', left: 40, right: 0, background: 'white', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', zIndex: 50, marginTop: 4, overflow: 'hidden' }}>
                    {fromSugg.map((s, i) => (
                      <div key={i} onMouseDown={() => { setFrom(s.stop_name); setFromSugg([]) }}
                        style={{ padding: '10px 14px', cursor: 'pointer', borderBottom: '1px solid #F4F6FA', fontSize: 13, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontWeight: 500, color: 'var(--text)' }}>📍 {s.stop_name}</span>
                        <span style={{ fontSize: 11, color: 'var(--mute)' }}>{s.city}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* SWAP */}
              <button onClick={swap} style={{
                position: 'absolute', right: 28,
                width: 28, height: 28, borderRadius: '50%',
                background: 'var(--light)', border: 'none', cursor: 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                color: 'var(--blue)', fontSize: 16, fontWeight: 700, zIndex: 5, marginTop: -4,
              }}>⇅</button>

              {/* TO */}
              <div style={{ position: 'relative' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div style={{ width: 32, height: 32, borderRadius: '50%', background: '#FDECEA', border: '2px solid #C0392B', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, color: '#C0392B', flexShrink: 0 }}>B</div>
                  <input ref={toRef} className="form-input search-input" value={to}
                    onChange={e => setTo(e.target.value)}
                    onFocus={() => setToFocus(true)}
                    onBlur={() => setTimeout(() => setToFocus(false), 150)}
                    placeholder={exTo(t('to'))} style={{ flex: 1 }} />
                </div>
                {toFocus && toSugg.length > 0 && (
                  <div style={{ position: 'absolute', top: '100%', left: 40, right: 0, background: 'white', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', zIndex: 50, marginTop: 4, overflow: 'hidden' }}>
                    {toSugg.map((s, i) => (
                      <div key={i} onMouseDown={() => { setTo(s.stop_name); setToSugg([]) }}
                        style={{ padding: '10px 14px', cursor: 'pointer', borderBottom: '1px solid #F4F6FA', fontSize: 13, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontWeight: 500, color: 'var(--text)' }}>📍 {s.stop_name}</span>
                        <span style={{ fontSize: 11, color: 'var(--mute)' }}>{s.city}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <div style={{ width: 32, height: 32, borderRadius: 8, background: 'var(--light)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16, fontWeight: 700, color: 'var(--blue)', flexShrink: 0 }}>#</div>
              <input className="form-input search-input" value={routeNo}
                onChange={e => setRouteNo(e.target.value.toUpperCase())}
                placeholder="Route number (e.g. 9012, 9021)"
                style={{ flex: 1, fontFamily: 'Rajdhani,sans-serif', fontSize: 18, fontWeight: 600, letterSpacing: 1 }}
                onKeyDown={e => e.key === 'Enter' && search()} />
            </div>
          )}

          <button className="btn-primary" onClick={search} style={{ marginTop: 10 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 28, height: 28, borderRadius: '50%', background: 'rgba(255,255,255,0.2)', fontSize: 17, marginRight: 8, verticalAlign: 'middle' }}>🔍</span>{t('searchBuses')}
          </button>
        </div>
      </div>

      {/* SCROLLABLE CONTENT */}
      <div className="scrollable">

        {/* Primary choice — ticket or pass. A single journey and a monthly pass
            are different products for different passengers, so they get equal
            weight here rather than one being buried in the quick-action row. */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, padding: '10px 14px 2px' }}>
          {[
            {
              path: '/tickets', icon: '🎟️',
              title: 'e-Ticket', te: 'ఈ-టికెట్',
              sub: 'Single journey · pay by UPI',
              bg: 'linear-gradient(135deg,#F2B100 0%,#FFCC33 100%)', fg: '#3A2A00',
            },
            {
              path: '/epass', icon: '🪪',
              title: 'e-Pass', te: 'ఈ-పాస్',
              sub: 'Monthly · student · senior',
              bg: 'linear-gradient(135deg,#1B3A6B 0%,#12305C 100%)', fg: 'white',
            },
          ].map(b => (
            <button key={b.path} onClick={() => nav(b.path)} style={{
              background: b.bg, border: 'none', borderRadius: 12, padding: '9px 12px',
              textAlign: 'left', cursor: 'pointer', color: b.fg,
              boxShadow: '0 4px 12px rgba(13,43,94,0.16)',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ fontSize: 20 }}>{b.icon}</div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 16, fontWeight: 700, letterSpacing: 0.3, lineHeight: 1.1 }}>
                    {b.title} <span style={{ fontSize: 9, opacity: 0.75, fontWeight: 500 }}>{b.te}</span>
                  </div>
                  <div style={{ fontSize: 9.5, opacity: 0.85, marginTop: 2, lineHeight: 1.3 }}>{b.sub}</div>
                </div>
              </div>
            </button>
          ))}
        </div>

        {/* Quick actions */}
        {/* My Tickets and Profile are in the bottom bar, so they are not repeated here */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 8, padding: 14 }}>
          {[
            { icon: '🚌', label: lang === 'te' ? 'లైవ్ బస్సులు' : lang === 'hi' ? 'लाइव बसें' : 'Live Buses', path: '/buses' },
            { icon: '📢', label: lang === 'te' ? 'ప్రకటనలు ఇవ్వండి' : lang === 'hi' ? 'विज्ञापन दें' : 'To Advertise', path: '/advertise' },
            { icon: '⏰', label: t('timetable'), path: '/timetable' },
          ].map((a, i) => (
            <button key={i} onClick={() => nav(a.path)} style={{
              background: 'white', borderRadius: 12, padding: '12px 6px',
              display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5,
              cursor: 'pointer', boxShadow: 'var(--shadow)', border: 'none',
            }}>
              <div style={{ fontSize: 22 }}>{a.icon}</div>
              <div style={{ fontSize: 10, fontWeight: 500, color: 'var(--mute)', textAlign: 'center' }}>{a.label}</div>
            </button>
          ))}
        </div>

        {/* Announcement */}
        {ann && (
          <div style={{
            margin: '0 14px 14px', background: 'white', borderRadius: 10, padding: '10px 14px',
            borderLeft: `4px solid ${annColors[ann.type] || 'var(--blue)'}`,
            boxShadow: 'var(--shadow)', display: 'flex', alignItems: 'flex-start', gap: 10,
          }}>
            <span style={{ fontSize: 18, flexShrink: 0 }}>
              {ann.type === 'warning' ? '⚠️' : ann.type === 'success' ? '✅' : '📢'}
            </span>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 12, color: 'var(--text)', lineHeight: 1.5 }}>{ann.message}</div>
              {announcements.length > 1 && (
                <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
                  {announcements.map((_, i) => (
                    <div key={i} onClick={() => setAnnIdx(i)} style={{
                      width: i === annIdx ? 16 : 6, height: 6, borderRadius: 3,
                      background: i === annIdx ? 'var(--blue)' : '#D1DCF0',
                      transition: 'width 0.3s', cursor: 'pointer',
                    }} />
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Recent searches */}
        {recentSearches.length > 0 && (
          <>
            <div style={{ padding: '0 14px 8px', fontSize: 12, fontWeight: 600, color: 'var(--mute)', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
              {t('recentSearches')}
            </div>
            <div style={{ padding: '0 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {recentSearches.map((r, i) => (
                <button key={i} onClick={() => pickRecent(r)} style={{
                  background: 'white', borderRadius: 10, padding: '12px 14px',
                  display: 'flex', alignItems: 'center', gap: 10,
                  boxShadow: 'var(--shadow)', border: 'none', cursor: 'pointer', textAlign: 'left', width: '100%',
                }}>
                  <span style={{ fontSize: 18 }}>🔄</span>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{r.from} → {r.to}</div>
                    <div style={{ fontSize: 11, color: 'var(--mute)', marginTop: 2 }}>{r.date}</div>
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--blue)', fontWeight: 600 }}>→</span>
                </button>
              ))}
            </div>
          </>
        )}

        <div style={{ height: 20 }} />
      </div>

      {/* LANGUAGE MODAL */}
      {showLang && (
        <div className="lang-modal-overlay" onClick={() => setShowLang(false)}>
          <div className="lang-modal" onClick={e => e.stopPropagation()}>
            <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 18, fontWeight: 700, color: 'var(--blue)', marginBottom: 16, textAlign: 'center' }}>
              Select Language • భాష ఎంచుకోండి
            </div>
            {([
              { code: 'en' as Language, flag: '🇬🇧', name: 'English', native: 'English' },
              { code: 'te' as Language, flag: '🇮🇳', name: 'Telugu',  native: 'తెలుగు' },
              { code: 'hi' as Language, flag: '🇮🇳', name: 'Hindi',   native: 'हिंदी' },
            ]).map(l => (
              <div key={l.code} className={`lang-option${lang === l.code ? ' selected' : ''}`}
                onClick={() => { setLang(l.code); setShowLang(false) }}>
                <span className="lang-flag">{l.flag}</span>
                <div>
                  <div className="lang-name">{l.name}</div>
                  <div className="lang-native">{l.native}</div>
                </div>
                {lang === l.code && <span style={{ marginLeft: 'auto', color: 'var(--blue)', fontSize: 18 }}>✓</span>}
              </div>
            ))}
            <button onClick={() => setShowLang(false)} style={{
              width: '100%', padding: '12px', background: '#F4F6FA', border: 'none',
              borderRadius: 10, fontSize: 14, fontWeight: 600, color: 'var(--mute)', cursor: 'pointer', marginTop: 4,
            }}>Cancel</button>
          </div>
        </div>
      )}

      {/* BOTTOM NAV */}
      <div className="bottom-nav">
        {[
          { icon: '🏠', label: t('home'),      path: '/' },
          { icon: '🚌', label: t('buses'),     path: '/buses' },
          { icon: '🎟️', label: 'Ticket',       path: '/tickets' },
          { icon: '🪪', label: t('epass'),     path: '/epass' },
          { icon: '⏰', label: t('timetable'), path: '/timetable' },
          { icon: '👤', label: t('profile'),   path: '/profile' },
        ].map((item, i) => (
          <button key={i} className={`nav-item${window.location.pathname === item.path ? ' active' : ''}`}
            onClick={() => nav(item.path)}>
            <div className="nav-icon">{item.icon}</div>
            {window.location.pathname === item.path && <div className="nav-dot" />}
            <div className="nav-label" style={window.location.pathname === item.path ? { color: 'var(--blue)' } : {}}>{item.label}</div>
          </button>
        ))}
      </div>
    </div>
  )
}
