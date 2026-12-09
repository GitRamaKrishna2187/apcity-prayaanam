// ─────────────────────────────────────────────────────────────────────────────
// Offline copy of the ePass ID card: front and back drawn as two PNG images.
//
// Drawn on a canvas, not screenshotted from the page, so the layout does not
// depend on the phone's screen size or on the 3D flip animation.
//
// The rotating QR is left OUT on purpose. It changes every 30 s and the
// conductor's scan checks it against the server clock, so a frozen QR would
// fail every scan while still looking valid. The saved images say "offline
// copy" and carry what a conductor checks by eye: photo, name, pass type,
// validity, pass ID.
// ─────────────────────────────────────────────────────────────────────────────

export type CardLabels = { en: string; te: string }

const C = {
  blue: '#1B3A6B', navy: '#12305C', gold: '#F5A623', red: '#C0392B', green: '#1A7A4A',
  light: '#EBF2FF', text: '#1C2B4A', mute: '#7A8BA6', border: '#C9D6EC', page: '#E8EDF5',
}
const SANS = "Inter, 'Noto Sans Telugu', system-ui, sans-serif"
const HEAD = "Rajdhani, 'Noto Sans Telugu', system-ui, sans-serif"
const MONO = "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace"

// layout in "card points" (same size as the on-screen card), drawn at SCALE×
const SCALE = 3
const PAD = 12                 // page margin around the card
const CW = 360, CH = 322       // card size
const W = CW + PAD * 2, H = CH + PAD * 2

function fmtDate(d?: string | null) {
  if (!d) return '—'
  const dt = new Date(d)
  return isNaN(dt.getTime()) ? d : dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
}

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function text(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, font: string, color: string,
              align: CanvasTextAlign = 'left', maxW?: number) {
  ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'alphabetic'
  let out = s
  if (maxW && ctx.measureText(out).width > maxW) {
    while (out.length > 1 && ctx.measureText(out + '…').width > maxW) out = out.slice(0, -1)
    out += '…'
  }
  ctx.fillText(out, x, y)
}

// word-wrap; returns the y after the last line
function wrap(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, maxW: number, lh: number,
              font: string, color: string, maxLines = 99) {
  ctx.font = font; ctx.fillStyle = color; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
  const words = s.split(/\s+/)
  let line = '', n = 0
  for (let i = 0; i < words.length; i++) {
    const t = line ? line + ' ' + words[i] : words[i]
    if (ctx.measureText(t).width > maxW && line) {
      if (n === maxLines - 1) { text(ctx, line + ' ' + words.slice(i).join(' '), x, y, font, color, 'left', maxW); return y + lh }
      ctx.fillText(line, x, y); y += lh; n++; line = words[i]
    } else line = t
  }
  if (line) { ctx.fillText(line, x, y); y += lh }
  return y
}

// largest font size (max→min) at which s fits in maxW; never cuts the text
function fitSize(ctx: CanvasRenderingContext2D, s: string, weight: string, family: string, max: number, min: number, maxW: number) {
  for (let sz = max; sz > min; sz -= 0.5) {
    ctx.font = `${weight} ${sz}px ${family}`
    if (ctx.measureText(s).width <= maxW) return sz
  }
  return min
}

function field(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, en: string, te: string,
               value: string, opts: { big?: boolean; danger?: boolean; lines?: number } = {}) {
  text(ctx, `${en} · ${te}`, x, y, `500 7.5px ${SANS}`, C.mute, 'left', w)
  const color = opts.danger ? C.red : C.text
  if (opts.big) {
    // a name is never cut: shrink to fit, then wrap onto a second line
    const v = value || '—', sz = fitSize(ctx, v, '700', HEAD, 17, 13, w)
    ctx.font = `700 ${sz}px ${HEAD}`
    if (ctx.measureText(v).width <= w) { text(ctx, v, x, y + 17, `700 ${sz}px ${HEAD}`, color); return y + 24 }
    return wrap(ctx, v, x, y + 16, w, 15, `700 14px ${HEAD}`, color, 2) + 3
  }
  return wrap(ctx, value || '—', x, y + 13, w, 13, `600 11px ${SANS}`, color, opts.lines ?? 2) - 2
}

function newCanvas() {
  const cv = document.createElement('canvas')
  cv.width = W * SCALE; cv.height = H * SCALE
  const ctx = cv.getContext('2d')!
  ctx.scale(SCALE, SCALE)
  ctx.fillStyle = C.page; ctx.fillRect(0, 0, W, H)
  // card body with a soft shadow, clipped to rounded corners
  ctx.save()
  ctx.shadowColor = 'rgba(13,43,94,0.22)'; ctx.shadowBlur = 14; ctx.shadowOffsetY = 5
  rr(ctx, PAD, PAD, CW, CH, 14); ctx.fillStyle = '#fff'; ctx.fill()
  ctx.restore()
  ctx.save(); rr(ctx, PAD, PAD, CW, CH, 14); ctx.clip()
  ctx.translate(PAD, PAD)
  return { cv, ctx }
}

function finish(cv: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
  ctx.restore()
  rr(ctx, PAD + 0.5, PAD + 0.5, CW - 1, CH - 1, 14); ctx.strokeStyle = C.border; ctx.lineWidth = 1; ctx.stroke()
  return new Promise<Blob>((res, rej) => cv.toBlob(b => (b ? res(b) : rej(new Error('Could not create the image'))), 'image/png'))
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise(res => {
    const img = new Image()
    img.crossOrigin = 'anonymous'            // Supabase public storage sends CORS headers
    img.onload = () => res(img)
    img.onerror = () => res(null)
    img.src = url
    setTimeout(() => res(null), 12000)
  })
}

async function ensureFonts() {
  try {
    // canvas does not wait for web fonts, so load every face the card uses first
    await Promise.all([
      document.fonts.load(`700 17px Rajdhani`),
      ...['400', '500', '600', '700', '800'].map(w => document.fonts.load(`${w} 11px Inter`)),
      document.fonts.load(`400 9px 'Noto Sans Telugu'`, 'అ'), document.fonts.load(`600 9px 'Noto Sans Telugu'`, 'అ'),
    ])
  } catch { /* system fonts are fine */ }
}

export type CardImages = { front: Blob; back: Blob; photoMissing: boolean }

export async function renderIdCard(pass: any, type: CardLabels, cityLabel = 'VISAKHAPATNAM CITY'): Promise<CardImages> {
  await ensureFonts()
  const photo = pass.photo_url ? await loadImage(pass.photo_url) : null
  const expired = !!pass.valid_until && new Date(pass.valid_until) < new Date()
  const saved = new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

  // ── FRONT ──────────────────────────────────────────────────────────────────
  let { cv, ctx } = newCanvas()
  const g = ctx.createLinearGradient(0, 0, CW, 50); g.addColorStop(0, C.blue); g.addColorStop(1, C.navy)
  ctx.fillStyle = g; ctx.fillRect(0, 0, CW, 50)
  ctx.fillStyle = C.gold; ctx.fillRect(0, 50, CW, 3)
  ctx.beginPath(); ctx.arc(28, 25, 16, 0, Math.PI * 2); ctx.fillStyle = C.gold; ctx.fill()
  text(ctx, '🚌', 28, 31, `17px ${SANS}`, C.blue, 'center')
  // type badge (right)
  ctx.font = `800 9px ${SANS}`
  const bw = Math.max(56, ctx.measureText(type.en).width + 16)
  rr(ctx, CW - 12 - bw, 11, bw, 28, 4); ctx.fillStyle = C.gold; ctx.fill()
  text(ctx, type.en, CW - 12 - bw / 2, 23, `800 9px ${SANS}`, C.blue, 'center')
  text(ctx, type.te, CW - 12 - bw / 2, 34, `600 8px ${SANS}`, C.blue, 'center')
  const tw = CW - 52 - bw - 20, title = `APSRTC · ${cityLabel}`
  text(ctx, title, 52, 23, `700 ${fitSize(ctx, title, '700', HEAD, 13, 9, tw)}px ${HEAD}`, '#fff', 'left', tw)
  text(ctx, 'ఆంధ్రప్రదేశ్ రాష్ట్ర రోడ్డు రవాణా సంస్థ', 52, 37, `9px ${SANS}`, 'rgba(255,255,255,0.75)', 'left', CW - 52 - bw - 20)

  // photo
  const px = 12, py = 65, pw = 86, ph = 104
  ctx.save(); rr(ctx, px, py, pw, ph, 6); ctx.clip()
  ctx.fillStyle = '#EDF1F8'; ctx.fillRect(px, py, pw, ph)
  if (photo) {
    const s = Math.max(pw / photo.width, ph / photo.height)
    const dw = photo.width * s, dh = photo.height * s
    ctx.drawImage(photo, px + (pw - dw) / 2, py + (ph - dh) / 2, dw, dh)
  } else text(ctx, '👤', px + pw / 2, py + ph / 2 + 10, `30px ${SANS}`, C.mute, 'center')
  ctx.restore()
  rr(ctx, px + 1, py + 1, pw - 2, ph - 2, 6); ctx.strokeStyle = C.blue; ctx.lineWidth = 2; ctx.stroke()
  text(ctx, 'PHOTO · ఫోటో', px + pw / 2, py + ph + 11, `500 7.5px ${SANS}`, C.mute, 'center')

  // details
  const dx = 110, dw = CW - dx - 12
  let y = 72
  y = field(ctx, dx, y, dw, 'NAME', 'పేరు', pass.holder_name, { big: true }) + 6
  y = field(ctx, dx, y, dw, 'ORGANISATION / INSTITUTION', 'సంస్థ', pass.institution || pass.org_name || '—') + 8
  const half = (dw - 10) / 2
  field(ctx, dx, y, half, 'PASS TYPE', 'పాస్ రకం', type.en)
  field(ctx, dx + half + 10, y, half, 'VALID UNTIL', 'చెల్లుబాటు', fmtDate(pass.valid_until), { danger: expired })

  // offline strip (replaces the live QR)
  const sy = 200
  rr(ctx, 12, sy, 62, 62, 5); ctx.fillStyle = C.light; ctx.fill()
  ctx.setLineDash([3, 2]); ctx.strokeStyle = C.blue; ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([])
  text(ctx, 'OFFLINE', 43, sy + 22, `700 10px ${HEAD}`, C.blue, 'center')
  text(ctx, 'COPY', 43, sy + 34, `700 10px ${HEAD}`, C.blue, 'center')
  text(ctx, 'no QR', 43, sy + 47, `500 7.5px ${SANS}`, C.mute, 'center')
  text(ctx, 'PASS ID · పాస్ ఐడీ', 84, sy + 10, `500 8px ${SANS}`, C.mute)
  text(ctx, pass.pass_id || '—', 84, sy + 25, `700 11.5px ${MONO}`, C.text, 'left', CW - 84 - 92)
  wrap(ctx, 'Live QR: open the app when online. Conductor checks photo, name and validity.',
       84, sy + 39, CW - 84 - 92, 10, `500 7.5px ${SANS}`, C.mute, 2)
  text(ctx, `Saved ${saved}`, 84, sy + 60, `500 7px ${SANS}`, C.mute, 'left', CW - 84 - 92)
  text(ctx, 'Depot Manager', CW - 12, sy + 22, `700 11px ${HEAD}`, C.blue, 'right')
  ctx.fillStyle = C.mute; ctx.fillRect(CW - 12 - 70, sy + 25, 70, 0.8)
  text(ctx, 'Issuing Authority', CW - 12, sy + 35, `500 7.5px ${SANS}`, C.mute, 'right')
  if (expired) {
    ctx.save(); ctx.translate(CW - 47, sy + 52); ctx.rotate(-0.12)
    rr(ctx, -34, -9, 68, 16, 3); ctx.strokeStyle = C.red; ctx.lineWidth = 1.5; ctx.stroke()
    text(ctx, 'EXPIRED', 0, 3, `800 10px ${HEAD}`, C.red, 'center'); ctx.restore()
  }

  // footer
  ctx.fillStyle = C.blue; ctx.fillRect(0, CH - 22, CW, 22)
  text(ctx, 'NON-TRANSFERABLE · బదిలీ చేయరాదు', 12, CH - 8, `500 8px ${SANS}`, 'rgba(255,255,255,0.85)')
  text(ctx, 'FRONT · ముందు వైపు', CW - 12, CH - 8, `700 8px ${SANS}`, C.gold, 'right')
  const front = await finish(cv, ctx)

  // ── BACK ───────────────────────────────────────────────────────────────────
  ;({ cv, ctx } = newCanvas())
  ctx.fillStyle = C.navy; ctx.fillRect(0, 0, CW, 28)
  ctx.fillStyle = C.gold; ctx.fillRect(0, 28, CW, 3)
  text(ctx, 'CONDITIONS OF USE · వినియోగ నిబంధనలు', 12, 19, `700 12px ${HEAD}`, '#fff', 'left', CW - 24)
  const fw = CW - 24, hw = (fw - 10) / 2
  y = 46
  y = field(ctx, 12, y, fw, 'ZONE OF VALIDITY', 'జోన్', pass.zone || pass.route || '—', { lines: 2 }) + 12
  field(ctx, 12, y, hw, 'DATE OF BIRTH', 'పుట్టిన తేదీ', fmtDate(pass.dob))
  field(ctx, 12 + hw + 10, y, hw, 'ISSUED ON', 'జారీ తేదీ', fmtDate(pass.valid_from))
  y += 34
  text(ctx, `✓ Aadhaar verified · ends ${pass.aadhaar_last4 || '****'}`, 12, y, `600 9px ${SANS}`, C.green)
  y += 8
  if (pass.pass_type === 'stree_shakti') {
    rr(ctx, 12, y, fw, 30, 5); ctx.fillStyle = '#FFF3E0'; ctx.fill(); ctx.strokeStyle = '#FFB74D'; ctx.lineWidth = 1; ctx.stroke()
    text(ctx, 'NOT VALID ON AC SERVICES · ఏసీ సర్వీసుల్లో చెల్లదు', 20, y + 12, `700 8.5px ${SANS}`, '#9A6700', 'left', fw - 16)
    text(ctx, 'Free travel covers City Ordinary, Metro Express and Express only.', 20, y + 24, `500 8px ${SANS}`, '#9A6700', 'left', fw - 16)
    y += 36
  }
  const rules: [string, string][] = [
    ['Valid only for the holder named overleaf. Non-transferable.', 'పాస్ కేవలం పేర్కొన్న వ్యక్తికి మాత్రమే చెల్లుతుంది.'],
    ['Produce the pass on demand to the conductor or checking staff; show the live QR in the app when online.', 'కండక్టర్ అడిగినప్పుడు పాస్ చూపవలెను.'],
    ['Misuse attracts penalty under APSRTC conduct rules and cancellation.', 'దుర్వినియోగం చేస్తే రద్దు మరియు జరిమానా.'],
  ]
  const hy = CH - 22 - 36             // helpline box top
  // shrink the rules a little when a Stree Shakti notice or a long zone leaves less room
  const drawRules = (k: number, startY: number, paint: boolean) => {
    let ry = startY
    const lh = 12 * k, en = `500 ${9 * k}px ${SANS}`, te = `400 ${8.5 * k}px ${SANS}`
    const c = paint ? ctx : (() => { const t = document.createElement('canvas').getContext('2d')!; return t })()
    rules.forEach(([e, t], i) => {
      if (paint) text(c, `${i + 1}.`, 12, ry + 9 * k, `600 ${9 * k}px ${SANS}`, C.text)
      ry = wrap(c, e, 26, ry + 9 * k, fw - 14, lh, en, C.text, 2) - 9 * k
      ry = wrap(c, t, 26, ry + 9 * k, fw - 14, lh, te, C.mute, 1) - 9 * k + 4 * k
    })
    return ry
  }
  y += 6
  const k = [1, 0.93, 0.86, 0.8].find(f => drawRules(f, y, false) <= hy - 4) ?? 0.8
  drawRules(k, y, true)
  rr(ctx, 12, hy, fw, 26, 6); ctx.fillStyle = C.light; ctx.fill()
  text(ctx, 'Helpline · హెల్ప్‌లైన్: 0866-2570005 · apsrtc.ap.gov.in', 20, hy + 16, `600 9px ${SANS}`, C.blue, 'left', fw - 16)
  ctx.fillStyle = C.blue; ctx.fillRect(0, CH - 22, CW, 22)
  text(ctx, `${pass.pass_id || ''} · offline copy`, 12, CH - 8, `500 8px ${SANS}`, 'rgba(255,255,255,0.85)', 'left', CW / 2)
  text(ctx, 'BACK · వెనుక వైపు', CW - 12, CH - 8, `700 8px ${SANS}`, C.gold, 'right')
  const back = await finish(cv, ctx)

  return { front, back, photoMissing: !!pass.photo_url && !photo }
}

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = filename; a.rel = 'noopener'
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
