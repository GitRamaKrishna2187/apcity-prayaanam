import { useMemo, useState } from 'react'
import { suggestStops, type ShapeFile } from '../lib/shapes'

/** A stop text box with feed-stop suggestions (same look as the Home screen's From / To boxes). */
export default function StopField({ letter, tone, value, onChange, f, placeholder }: {
  letter: 'A' | 'B'; tone: 'green' | 'red'
  value: string; onChange: (v: string) => void; f: ShapeFile | null; placeholder: string
}) {
  const [focus, setFocus] = useState(false)
  const sugg = useMemo(() => (f && value.trim().length >= 2 ? suggestStops(f, value.trim()) : []), [f, value])
  const c = tone === 'green' ? { bg: '#E8F5E9', fg: '#1A7A4A' } : { bg: '#FDECEA', fg: '#C0392B' }
  return (
    <div style={{ position: 'relative' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ width: 28, height: 28, borderRadius: '50%', background: c.bg, border: `2px solid ${c.fg}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, color: c.fg, flexShrink: 0 }}>{letter}</div>
        <input className="search-input" value={value} placeholder={placeholder} aria-label={letter === 'A' ? 'From stop' : 'To stop'}
          onChange={e => onChange(e.target.value)}
          onFocus={() => setFocus(true)} onBlur={() => setTimeout(() => setFocus(false), 150)}
          style={{ flex: 1, padding: '10px 14px', outline: 'none', boxSizing: 'border-box' as const, minWidth: 0 }} />
        {value && (
          <button onClick={() => onChange('')} aria-label="Clear"
            style={{ width: 24, height: 24, borderRadius: '50%', border: 'none', background: 'rgba(255,255,255,0.2)', color: 'white', fontSize: 12, cursor: 'pointer', flexShrink: 0 }}>✕</button>
        )}
      </div>
      {focus && sugg.length > 0 && (
        <div style={{ position: 'absolute', top: '100%', left: 36, right: 0, background: 'white', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.18)', zIndex: 60, marginTop: 4, overflow: 'hidden' }}>
          {sugg.map(s => (
            <div key={s.name} onMouseDown={() => { onChange(s.name); setFocus(false) }}
              style={{ padding: '10px 14px', cursor: 'pointer', borderBottom: '1px solid #F4F6FA', fontSize: 13, display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'var(--text)' }}>
              <span style={{ fontWeight: 500 }}>📍 {s.name}</span>
              <span style={{ fontSize: 11, color: 'var(--mute)' }}>{s.routes} route{s.routes === 1 ? '' : 's'}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
