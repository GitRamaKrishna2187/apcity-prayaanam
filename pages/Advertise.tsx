// ─────────────────────────────────────────────────────────────────────────────
// Advertise inside APSRTC buses.
// Anyone can apply from the app; the depot manager approves or rejects in the
// authority portal (Advertisements page). Same pattern as ePass:
//   • files go to the private `ad-docs` bucket under <ad_id>/<section>.<pdf|jpg>
//   • the row goes to `ad_applications`; a server trigger forces status = pending
//   • claim_ad_token(ad_id, mobile) gives this phone a private token, and
//     get_my_ad(ad_id, token) is the only way the applicant reads their status
// ─────────────────────────────────────────────────────────────────────────────
import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useCity } from '../lib/cities'

const BUCKET = 'ad-docs'
const MAX_PDF = 3 * 1024 * 1024
const CREDS_KEY = 'apcp.ad.creds'
type AdCred = { adId: string; token: string }

function loadCreds(): AdCred[] {
  try { const v = JSON.parse(localStorage.getItem(CREDS_KEY) || '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}
function saveCred(c: AdCred) {
  try { localStorage.setItem(CREDS_KEY, JSON.stringify([c, ...loadCreds().filter(x => x.adId !== c.adId)].slice(0, 10))) } catch { /* private mode */ }
}

// ADV-YY-XXXXXXXX: 40 random bits in Crockford base32 (no I, L, O, U)
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
function genAdId() {
  const yy = String(new Date().getFullYear()).slice(-2)
  const bytes = new Uint8Array(5); crypto.getRandomValues(bytes)
  let n = 0n
  for (const b of bytes) n = (n << 8n) | BigInt(b)
  let out = ''
  for (let i = 0; i < 8; i++) { out = B32[Number(n & 31n)] + out; n >>= 5n }
  return `ADV-${yy}-${out}`
}

// photos are shrunk on the phone before upload (mobile data, 3 MB bucket limit); PDFs go as they are
function compressImage(file: File): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (file.type === 'application/pdf') { resolve(file); return }
    const img = new Image(), url = URL.createObjectURL(file)
    img.onload = () => {
      URL.revokeObjectURL(url)
      const s = Math.min(1, 1600 / Math.max(img.width, img.height))
      const cv = document.createElement('canvas')
      cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s)
      const ctx = cv.getContext('2d'); if (!ctx) { reject(new Error('canvas unavailable')); return }
      ctx.drawImage(img, 0, 0, cv.width, cv.height)
      cv.toBlob(b => (b ? resolve(b) : reject(new Error('could not read the photo'))), 'image/jpeg', 0.82)
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`"${file.name}" is not a readable photo`)) }
    img.src = url
  })
}

const PERIODS = [
  { v: '1_week', en: '1 Week', te: '1 వారం' },
  { v: '1_month', en: '1 Month', te: '1 నెల' },
  { v: '3_months', en: '3 Months', te: '3 నెలలు' },
]
export const periodLabel = (v: string) => PERIODS.find(p => p.v === v)?.en || v
const BUSINESS_TYPES = ['Retail shop', 'Restaurant / Food', 'Education / Coaching', 'Hospital / Clinic', 'Jewellery', 'Textiles / Clothing',
  'Electronics / Mobiles', 'Real estate', 'Banking / Finance', 'Services', 'Event / Entertainment', 'Other']

type Section = 'owner' | 'firm' | 'business_type' | 'period' | 'location' | 'other'
const UPLOAD_HINT: Record<Section, string> = {
  owner: 'ID proof of the owner (Aadhaar, PAN or Voter ID)',
  firm: 'Shop name board photo or registration certificate',
  business_type: 'Trade licence or GST certificate',
  period: 'Any supporting letter for the period (optional)',
  location: 'Photo of the shop or a location sketch',
  other: 'Your advertisement design / artwork',
}

function UploadTile({ hint, file, onPick }: { hint: string; file: File | null; onPick: (f: File | null) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<string | null>(null)
  useEffect(() => {
    if (!file || !file.type.startsWith('image/')) { setPreview(null); return }
    const u = URL.createObjectURL(file); setPreview(u); return () => URL.revokeObjectURL(u)
  }, [file])
  return (
    <div style={{ marginTop: 8 }}>
      <div onClick={() => ref.current?.click()} style={{
        border: `1.5px dashed ${file ? 'var(--green)' : '#C9D6EC'}`, background: file ? '#F3FBF5' : '#FAFBFE',
        borderRadius: 8, padding: 8, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 10,
      }}>
        <div style={{ width: 36, height: 42, borderRadius: 5, flexShrink: 0, overflow: 'hidden', background: '#E7EDF8',
          display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {preview ? <img src={preview} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            : <span style={{ fontSize: 17, opacity: 0.6 }}>{file ? '📄' : '📎'}</span>}
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: file ? 'var(--green)' : 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {file ? `✓ ${file.name}` : 'Upload PDF or photo'}
          </div>
          <div style={{ fontSize: 10, color: 'var(--mute)', marginTop: 1 }}>{hint}</div>
        </div>
        {file && <button aria-label="Remove file" onClick={e => { e.stopPropagation(); onPick(null); if (ref.current) ref.current.value = '' }}
          style={{ background: 'none', border: 'none', color: 'var(--mute)', fontSize: 16, cursor: 'pointer' }}>✕</button>}
      </div>
      <input ref={ref} type="file" accept="image/*,application/pdf" style={{ display: 'none' }}
        onChange={e => onPick(e.target.files?.[0] || null)} />
    </div>
  )
}

function SectionCard({ n, en, te, children }: { n: number; en: string; te: string; children: React.ReactNode }) {
  return (
    <div style={{ margin: '0 14px 12px', background: 'white', borderRadius: 12, padding: 14, boxShadow: 'var(--shadow)' }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>{n} · {en}</div>
      <div style={{ fontSize: 10, color: 'var(--mute)', marginBottom: 8 }}>{te}</div>
      {children}
    </div>
  )
}

const STATUS_STYLE: Record<string, { bg: string; bd: string; fg: string; en: string; te: string }> = {
  pending:  { bg: '#FFF8E6', bd: '#F5D58A', fg: '#8A6100', en: 'Under review by depot manager', te: 'డిపో మేనేజర్ పరిశీలనలో ఉంది' },
  approved: { bg: '#E8F5E9', bd: '#34A265', fg: '#146B3A', en: 'Approved', te: 'ఆమోదించబడింది' },
  rejected: { bg: '#FDECEA', bd: '#E57373', fg: '#C0392B', en: 'Not approved', te: 'ఆమోదించబడలేదు' },
}

type Screen = 'home' | 'apply' | 'submitted'
const EMPTY = { owner: '', firm: '', businessType: '', period: '1_month', location: '', other: '', mobile: '' }

export default function Advertise() {
  const nav = useNavigate()
  const city = useCity()
  const [screen, setScreen] = useState<Screen>('home')
  const [apps, setApps] = useState<any[]>([])
  const [loadingApps, setLoadingApps] = useState(true)
  const [form, setForm] = useState({ ...EMPTY })
  const [files, setFiles] = useState<Record<Section, File | null>>({ owner: null, firm: null, business_type: null, period: null, location: null, other: null })
  const [agree, setAgree] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [submittedId, setSubmittedId] = useState('')
  const [time, setTime] = useState(() => new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }))
  useEffect(() => {
    const id = setInterval(() => setTime(new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })), 30000)
    return () => clearInterval(id)
  }, [])

  const refresh = async () => {
    const creds = loadCreds()
    const rows = await Promise.all(creds.map(async c => {
      const { data } = await supabase.rpc('get_my_ad', { p_ad_id: c.adId, p_token: c.token })
      return data && data[0] ? data[0] : null
    }))
    setApps(rows.filter(Boolean)); setLoadingApps(false)
  }
  useEffect(() => { refresh() }, [screen])

  const set = (k: keyof typeof EMPTY) => (e: any) => setForm(f => ({ ...f, [k]: e.target.value }))
  const pick = (s: Section) => (f: File | null) => {
    if (f && f.type !== 'application/pdf' && !f.type.startsWith('image/')) { setError('Only PDF files or photos can be uploaded.'); return }
    if (f && f.type === 'application/pdf' && f.size > MAX_PDF) { setError(`"${f.name}" is larger than 3 MB. Please upload a smaller PDF or a photo.`); return }
    setError(''); setFiles(x => ({ ...x, [s]: f }))
  }

  const validate = () => {
    if (form.owner.trim().length < 2) return 'Enter the name of the owner.'
    if (form.firm.trim().length < 2) return 'Enter the shop or firm name.'
    if (form.businessType.trim().length < 2) return 'Choose or type the type of business.'
    if (!PERIODS.some(p => p.v === form.period)) return 'Choose the advertisement period.'
    if (form.location.trim().length < 3) return 'Enter the location of the business.'
    if (!/^[6-9][0-9]{9}$/.test(form.mobile)) return 'Enter a valid 10-digit mobile number.'
    if (!agree) return 'Please confirm the declaration before submitting.'
    return ''
  }

  const submit = async () => {
    const v = validate(); if (v) { setError(v); return }
    setError(''); setSubmitting(true)
    const adId = genAdId()
    let stage = 'start'
    try {
      const attachments: Record<string, string> = {}
      for (const s of Object.keys(files) as Section[]) {
        const f = files[s]; if (!f) continue
        stage = `upload:${s}`; setProgress(`Uploading ${s.replace('_', ' ')}…`)
        const blob = await compressImage(f)
        const isPdf = f.type === 'application/pdf'
        const path = `${adId}/${s}.${isPdf ? 'pdf' : 'jpg'}`
        // upsert stays off: anon has no UPDATE policy, so nobody can overwrite another applicant's file
        const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: isPdf ? 'application/pdf' : 'image/jpeg', upsert: false })
        if (error) throw error
        attachments[s] = path
      }
      stage = 'save'; setProgress('Saving your application…')
      const { error: insErr } = await supabase.from('ad_applications').insert({
        ad_id: adId, owner_name: form.owner.trim(), firm_name: form.firm.trim(), business_type: form.businessType.trim(),
        ad_period: form.period, business_location: form.location.trim(), other_details: form.other.trim() || null,
        mobile: form.mobile, city: city?.id || null, attachments,
      })
      if (insErr) throw insErr
      stage = 'link'
      const { data: token } = await supabase.rpc('claim_ad_token', { p_ad_id: adId, p_mobile: form.mobile })
      if (token) saveCred({ adId, token })
      setSubmittedId(adId); setForm({ ...EMPTY }); setAgree(false)
      setFiles({ owner: null, firm: null, business_type: null, period: null, location: null, other: null })
      setScreen('submitted')
    } catch (e: any) {
      const msg = String(e?.message || e)
      setError(stage.startsWith('upload') ? `Upload failed (${stage.split(':')[1].replace('_', ' ')}): ${msg}. Please try again.`
        : `Could not submit: ${msg}. Please try again.`)
    } finally { setSubmitting(false); setProgress('') }
  }

  const header = (title: string, sub: string, back: () => void) => (
    <div style={{ background: 'var(--blue)', padding: '14px 16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <button onClick={back} aria-label="Back" style={{ width: 30, height: 30, borderRadius: '50%', background: 'rgba(255,255,255,0.15)',
          border: 'none', color: 'white', fontSize: 16, cursor: 'pointer' }}>←</button>
        <div>
          <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 18, fontWeight: 700, color: 'white' }}>{title}</div>
          <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.65)' }}>{sub}</div>
        </div>
      </div>
    </div>
  )
  const bottomNav = (
    <div className="bottom-nav">
      {[['🏠', 'Home', '/'], ['🚌', 'Buses', '/buses'], ['🎟️', 'Ticket', '/tickets'], ['🪪', 'ePass', '/epass'], ['⏰', 'Timetable', '/timetable'], ['👤', 'Profile', '/profile']].map(([icon, label, path], i) => (
        <button key={i} className="nav-item" onClick={() => nav(path)}>
          <div className="nav-icon">{icon}</div>
          <div className="nav-label">{label}</div>
        </button>
      ))}
    </div>
  )

  // ── Submitted ──────────────────────────────────────────────────────────────
  if (screen === 'submitted') return (
    <div className="phone-shell screen-enter">
      <div className="status-bar"><span>{time}</span><span>APCityPrayaanam</span></div>
      {header('Application Submitted', 'దరఖాస్తు సమర్పించబడింది', () => setScreen('home'))}
      <div className="scrollable" style={{ maxHeight: 'calc(100dvh - 130px)' }}>
        <div style={{ margin: 14, background: '#E8F5E9', border: '1.5px solid var(--green)', borderRadius: 12, padding: 16, textAlign: 'center' }}>
          <div style={{ fontSize: 40, marginBottom: 6 }}>✅</div>
          <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 18, fontWeight: 700, color: 'var(--green)' }}>Submitted — Under Review</div>
          <div style={{ fontSize: 13, color: '#2E7D32', lineHeight: 1.6, marginTop: 6 }}>
            The depot manager will check your details and documents. You can see the decision on the Advertise screen.
          </div>
          <div style={{ marginTop: 12, fontSize: 11, color: 'var(--mute)' }}>Application reference · దరఖాస్తు సంఖ్య</div>
          <div style={{ fontFamily: 'ui-monospace,monospace', fontSize: 18, fontWeight: 700, color: 'var(--text)' }}>{submittedId}</div>
          <div style={{ fontSize: 10, color: 'var(--mute)', marginTop: 4 }}>Keep this number. The depot may call you on your mobile.</div>
        </div>
        <div style={{ margin: '0 14px' }}><button className="btn-teal" onClick={() => setScreen('home')}>VIEW MY APPLICATIONS</button></div>
      </div>
      {bottomNav}
    </div>
  )

  // ── Apply ──────────────────────────────────────────────────────────────────
  if (screen === 'apply') return (
    <div className="phone-shell screen-enter">
      <div className="status-bar"><span>{time}</span><span>APCityPrayaanam</span></div>
      {header('Register to Advertise', 'ప్రకటనదారు నమోదు', () => setScreen('home'))}
      <div className="scrollable" style={{ maxHeight: 'calc(100dvh - 130px)', paddingTop: 12 }}>
        <div style={{ margin: '0 14px 12px', fontSize: 11, color: 'var(--mute)', lineHeight: 1.5 }}>
          Fill in each section. You can attach a PDF or photo under any section; the depot manager sees them while reviewing.
          Fields marked <span style={{ color: 'var(--red)' }}>*</span> are required.
        </div>

        <SectionCard n={1} en="Name of the Owner" te="యజమాని పేరు">
          <label className="form-label">Owner's full name <span style={{ color: 'var(--red)' }}>*</span></label>
          <input className="form-input" value={form.owner} onChange={set('owner')} maxLength={120} placeholder="e.g. K. Ramesh" />
          <label className="form-label" style={{ marginTop: 10 }}>Mobile number <span style={{ color: 'var(--red)' }}>*</span></label>
          <input className="form-input" type="tel" inputMode="numeric" maxLength={10} value={form.mobile}
            onChange={e => setForm(f => ({ ...f, mobile: e.target.value.replace(/\D/g, '') }))} placeholder="10-digit mobile" />
          <UploadTile hint={UPLOAD_HINT.owner} file={files.owner} onPick={pick('owner')} />
        </SectionCard>

        <SectionCard n={2} en="Shop / Firm Name" te="దుకాణం / సంస్థ పేరు">
          <input className="form-input" value={form.firm} onChange={set('firm')} maxLength={160} placeholder="e.g. Sri Lakshmi Textiles" aria-label="Shop or firm name" />
          <UploadTile hint={UPLOAD_HINT.firm} file={files.firm} onPick={pick('firm')} />
        </SectionCard>

        <SectionCard n={3} en="Type of Business" te="వ్యాపార రకం">
          <input className="form-input" list="ad-business-types" value={form.businessType} onChange={set('businessType')} maxLength={80}
            placeholder="Choose or type" aria-label="Type of business" />
          <datalist id="ad-business-types">{BUSINESS_TYPES.map(b => <option key={b} value={b} />)}</datalist>
          <UploadTile hint={UPLOAD_HINT.business_type} file={files.business_type} onPick={pick('business_type')} />
        </SectionCard>

        <SectionCard n={4} en="Advertisement Period" te="ప్రకటన వ్యవధి">
          <div style={{ display: 'flex', gap: 8 }} role="radiogroup" aria-label="Advertisement period">
            {PERIODS.map(p => (
              <button key={p.v} role="radio" aria-checked={form.period === p.v} onClick={() => setForm(f => ({ ...f, period: p.v }))} style={{
                flex: 1, padding: '9px 4px', borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit',
                border: `1.5px solid ${form.period === p.v ? 'var(--blue)' : '#D5DEEC'}`,
                background: form.period === p.v ? 'var(--blue)' : 'white', color: form.period === p.v ? 'white' : 'var(--text)',
              }}>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{p.en}</div>
                <div style={{ fontSize: 10, opacity: 0.8 }}>{p.te}</div>
              </button>
            ))}
          </div>
          <UploadTile hint={UPLOAD_HINT.period} file={files.period} onPick={pick('period')} />
        </SectionCard>

        <SectionCard n={5} en="Location of Business" te="వ్యాపార స్థలం">
          <textarea className="form-input" rows={2} value={form.location} onChange={set('location')} maxLength={300}
            placeholder="Door no., street, area, city" aria-label="Location of business" style={{ resize: 'vertical' }} />
          <UploadTile hint={UPLOAD_HINT.location} file={files.location} onPick={pick('location')} />
        </SectionCard>

        <SectionCard n={6} en="Any Other Details" te="ఇతర వివరాలు">
          <textarea className="form-input" rows={3} value={form.other} onChange={set('other')} maxLength={1500}
            placeholder="What the advertisement should say, preferred routes or buses, size, language…" aria-label="Any other details" style={{ resize: 'vertical' }} />
          <UploadTile hint={UPLOAD_HINT.other} file={files.other} onPick={pick('other')} />
        </SectionCard>

        <label style={{ margin: '0 14px 10px', display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, color: 'var(--text)', lineHeight: 1.5, cursor: 'pointer' }}>
          <input type="checkbox" checked={agree} onChange={e => { setAgree(e.target.checked); setError('') }} style={{ marginTop: 3 }} />
          <span>I confirm these details are correct and that the advertisement content is lawful. Rates and bus allocation are confirmed by the depot after approval.</span>
        </label>

        {error && <div role="alert" style={{ margin: '0 14px 10px', color: 'var(--red)', fontSize: 12, background: '#FDECEA', borderRadius: 8, padding: '8px 10px' }}>⚠ {error}</div>}
        <div style={{ margin: '0 14px 20px' }}>
          <button className="btn-teal" onClick={submit} disabled={submitting}>{submitting ? (progress || 'Submitting…') : '✓ SUBMIT FOR APPROVAL'}</button>
          <div style={{ fontSize: 10, color: 'var(--mute)', textAlign: 'center', marginTop: 6 }}>
            Nothing is charged now. Your application goes to the depot manager for approval.
          </div>
        </div>
      </div>
      {bottomNav}
    </div>
  )

  // ── Home: about + my applications ─────────────────────────────────────────
  return (
    <div className="phone-shell screen-enter">
      <div className="status-bar"><span>{time}</span><span>APCityPrayaanam</span></div>
      {header('Advertise in Buses', 'బస్సుల్లో ప్రకటనలు', () => nav('/'))}
      <div className="scrollable" style={{ maxHeight: 'calc(100dvh - 130px)' }}>
        <div style={{ margin: 14, borderRadius: 14, padding: 16, color: 'white', background: 'linear-gradient(135deg,#1B3A6B,#2A5298)', boxShadow: 'var(--shadow)' }}>
          <div style={{ fontSize: 28 }}>📢🚌</div>
          <div style={{ fontFamily: 'Rajdhani,sans-serif', fontSize: 20, fontWeight: 700, marginTop: 4 }}>Put your business in front of daily commuters</div>
          <div style={{ fontSize: 12, opacity: 0.85, lineHeight: 1.6, marginTop: 6 }}>
            Advertise on panels inside APSRTC city buses{city && !city.state ? ` in ${city.name}` : ''}. Apply here in a few minutes;
            the depot manager reviews your application and contacts you.
          </div>
          <div style={{ fontSize: 11, opacity: 0.75, marginTop: 4 }}>ప్రతిరోజూ ప్రయాణించే వేలాది మందికి మీ వ్యాపారాన్ని చూపించండి.</div>
        </div>

        <div style={{ margin: '0 14px 12px', background: 'white', borderRadius: 12, padding: 14, boxShadow: 'var(--shadow)' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', marginBottom: 8 }}>How it works · ఎలా పనిచేస్తుంది</div>
          {[['📝', 'Register', 'Owner, firm, business type, period, location and other details, with PDFs or photos.'],
            ['🔎', 'Depot review', 'The depot manager checks your details and documents.'],
            ['✅', 'Decision', 'You see approved or not approved here; the depot contacts you about rates and buses.']].map(([i, t, d]) => (
            <div key={t} style={{ display: 'flex', gap: 10, padding: '6px 0' }}>
              <div style={{ fontSize: 18 }}>{i}</div>
              <div><div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>{t}</div><div style={{ fontSize: 11, color: 'var(--mute)' }}>{d}</div></div>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
            {PERIODS.map(p => <span key={p.v} style={{ fontSize: 11, padding: '4px 9px', borderRadius: 12, background: 'var(--light)', color: 'var(--blue)', fontWeight: 600 }}>{p.en}</span>)}
          </div>
        </div>

        <div style={{ margin: '0 14px 12px' }}>
          <button className="btn-teal" onClick={() => { setError(''); setScreen('apply') }}>+ REGISTER TO ADVERTISE</button>
        </div>

        <div style={{ margin: '0 14px 20px' }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--mute)', letterSpacing: 0.4, marginBottom: 8 }}>MY APPLICATIONS · నా దరఖాస్తులు</div>
          {loadingApps ? <div style={{ fontSize: 12, color: 'var(--mute)' }}>Loading…</div>
            : !apps.length ? <div style={{ fontSize: 12, color: 'var(--mute)', background: 'white', borderRadius: 10, padding: 12 }}>No applications from this phone yet.</div>
            : apps.map(a => {
              const st = STATUS_STYLE[a.status] || STATUS_STYLE.pending
              return (
                <div key={a.ad_id} style={{ background: 'white', borderRadius: 12, padding: 12, marginBottom: 10, boxShadow: 'var(--shadow)', borderLeft: `4px solid ${st.bd}` }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>{a.firm_name}</div>
                      <div style={{ fontSize: 11, color: 'var(--mute)' }}>{a.business_type} · {periodLabel(a.ad_period)}</div>
                    </div>
                    <div style={{ fontFamily: 'ui-monospace,monospace', fontSize: 10, color: 'var(--mute)', flexShrink: 0 }}>{a.ad_id}</div>
                  </div>
                  <div style={{ marginTop: 8, background: st.bg, border: `1px solid ${st.bd}`, color: st.fg, borderRadius: 8, padding: '6px 9px', fontSize: 12, fontWeight: 600 }}>
                    {st.en} · {st.te}
                    {a.status === 'rejected' && a.rejection_reason && <div style={{ fontWeight: 400, marginTop: 2 }}>Reason: {a.rejection_reason}</div>}
                    {a.status === 'approved' && <div style={{ fontWeight: 400, marginTop: 2 }}>The depot will contact you about rates and bus allocation.</div>}
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--mute)', marginTop: 6 }}>
                    Submitted {new Date(a.created_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
                  </div>
                </div>
              )
            })}
        </div>
      </div>
      {bottomNav}
    </div>
  )
}
