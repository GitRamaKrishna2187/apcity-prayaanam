// ─────────────────────────────────────────────────────────────────────────────
// Downloadable ePass ID card: front and back as two PNG images in the standard
// ID-1 card size (85.6 × 54 mm, the size of a bank card), drawn at 600 dpi.
//
// The front carries a QR code. Scanned with any phone camera it reads:
//     Name: <holder name>
//     Gender: Male | Female | Transgender | Not stated
//     Aadhaar last 4: 1234
// No card is produced without that QR: if it cannot be encoded, renderIdCard rejects.
//
// This QR is separate from the rotating QR shown in the app. The rotating one
// changes every 30 s and is what the conductor's validator checks online.
// Drawn on a canvas (not a screenshot) so the layout does not depend on the screen.
// ─────────────────────────────────────────────────────────────────────────────
import QRLib from 'qrcode'

export type CardLabels = { en: string; te: string }

const C = {
  blue: '#1B3A6B', navy: '#12305C', gold: '#F5A623', red: '#C0392B', green: '#1A7A4A',
  light: '#EBF2FF', text: '#1C2B4A', mute: '#7A8BA6', border: '#C9D6EC',
}
 // Card themes. Stree Shakti passes (free for women and transgender on non-AC services) get a
// yellow "Stree Shakti Card" so they are told apart at a glance; all other passes stay blue.
type Theme = { band: [string, string]; bandText: string; bandSub: string; stripe: string; disc: string; discText: string
  badgeBg: string; badgeFg: string; body: string; border: string; accent: string
  foot: string; footText: string; footAccent: string; backHead: string; backHeadText: string; helpBg: string; helpText: string
  text: string; mute: string; ok: string; danger: string; ribbon: string; ribbonText: string; noticeBg: string; noticeLine: string; noticeText: string }
const BLUE_THEME: Theme = {
  band: [C.blue, C.navy], bandText: '#fff', bandSub: 'rgba(255,255,255,0.78)', stripe: C.gold, disc: C.gold, discText: C.blue,
  badgeBg: C.gold, badgeFg: C.blue, body: '#fff', border: C.border, accent: C.blue,
  foot: C.blue, footText: 'rgba(255,255,255,0.88)', footAccent: C.gold, backHead: C.navy, backHeadText: '#fff', helpBg: C.light, helpText: C.blue,
  text: C.text, mute: C.mute, ok: C.green, danger: C.red, ribbon: C.blue, ribbonText: '#FFD54F',
  noticeBg: '#FFF3E0', noticeLine: '#FFB74D', noticeText: '#9A6700',
}
const SS_RED = '#B71C1C'
const SS_THEME: Theme = {   // yellow card, red lettering, no blue; the QR stays black on white
  band: ['#FFD54F', '#FFC107'], bandText: SS_RED, bandSub: 'rgba(183,28,28,0.85)', stripe: SS_RED, disc: SS_RED, discText: '#FFE082',
  badgeBg: SS_RED, badgeFg: '#FFE082', body: '#FFF4BF', border: '#E0B000', accent: SS_RED,
  foot: '#FFC107', footText: SS_RED, footAccent: SS_RED, backHead: '#FFC107', backHeadText: SS_RED, helpBg: '#FFE58A', helpText: SS_RED,
  text: SS_RED, mute: 'rgba(183,28,28,0.72)', ok: SS_RED, danger: SS_RED, ribbon: SS_RED, ribbonText: '#FFE082',
  noticeBg: '#FFE58A', noticeLine: SS_RED, noticeText: SS_RED,
}

// Ink for the field() helper; set by each render from its theme.
let INK: Theme = BLUE_THEME

const SANS = "Inter, 'Noto Sans Telugu', system-ui, sans-serif"
const HEAD = "Rajdhani, 'Noto Sans Telugu', system-ui, sans-serif"
const MONO = "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace"

// layout units: the card is 428 × 270 units (1 unit = 0.2 mm), drawn at 600 dpi
export const CARD_MM = { w: 85.6, h: 53.98 }
const CW = 428, CH = 270
const PX_W = Math.round(CARD_MM.w / 25.4 * 600)      // 2022 px
const SCALE = PX_W / CW
const PX_H = Math.round(CH * SCALE)                    // 1276 px

const GENDER: Record<string, string> = { male: 'Male', female: 'Female', transgender: 'Transgender' }
export const genderLabel = (g?: string | null) => GENDER[g || ''] || 'Not stated'

/** Exactly what the card's QR holds. */
export function idQrText(pass: any) {
  return `Name: ${(pass.holder_name || '').trim()}\nGender: ${genderLabel(pass.gender)}\nAadhaar last 4: ${pass.aadhaar_last4 || '----'}`
}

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

// largest font size (max→min) at which s fits in maxW
function fitSize(ctx: CanvasRenderingContext2D, s: string, weight: string, family: string, max: number, min: number, maxW: number) {
  for (let sz = max; sz > min; sz -= 0.5) {
    ctx.font = `${weight} ${sz}px ${family}`
    if (ctx.measureText(s).width <= maxW) return sz
  }
  return min
}

// label (EN · TE) above a value; returns the y below the value
function field(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, en: string, te: string,
               value: string, opts: { big?: boolean; danger?: boolean; lines?: number } = {}) {
  text(ctx, `${en} · ${te}`, x, y, `500 7px ${SANS}`, INK.mute, 'left', w)
  const color = opts.danger ? INK.danger : INK.text
  const v = value || '—'
  if (opts.big) {
    // a name is never cut: shrink to fit, then wrap onto a second line
    const sz = fitSize(ctx, v, '700', HEAD, 17, 13, w)
    ctx.font = `700 ${sz}px ${HEAD}`
    if (ctx.measureText(v).width <= w) { text(ctx, v, x, y + 16, `700 ${sz}px ${HEAD}`, color); return y + 21 }
    return wrap(ctx, v, x, y + 15, w, 14, `700 13.5px ${HEAD}`, color, 2) + 1
  }
  return wrap(ctx, v, x, y + 12, w, 11.5, `600 10px ${SANS}`, color, opts.lines ?? 1) - 1
}

// draws the QR (with its white quiet zone) as crisp squares; throws if the text cannot be encoded
function drawQr(ctx: CanvasRenderingContext2D, value: string, x: number, y: number, size: number) {
  const qr = QRLib.create(value, { errorCorrectionLevel: 'M' })
  const n = qr.modules.size, quiet = 2
  const m = size / (n + quiet * 2)
  ctx.fillStyle = '#fff'; ctx.fillRect(x, y, size, size)
  ctx.fillStyle = '#000'
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (qr.modules.get(r, c)) ctx.fillRect(x + (c + quiet) * m, y + (r + quiet) * m, m + 0.02, m + 0.02)
  }
}

function newCard(T: Theme) {
  const cv = document.createElement('canvas')
  cv.width = PX_W; cv.height = PX_H
  const ctx = cv.getContext('2d')!
  ctx.scale(SCALE, SCALE)
  // ID-1 cards have 3.18 mm corners ≈ 16 units; outside the corners stays transparent
  ctx.save(); rr(ctx, 0, 0, CW, CH, 16); ctx.clip()
  ctx.fillStyle = T.body; ctx.fillRect(0, 0, CW, CH)
  return { cv, ctx }
}

function finish(cv: HTMLCanvasElement, ctx: CanvasRenderingContext2D, T: Theme) {
  ctx.restore()
  rr(ctx, 0.5, 0.5, CW - 1, CH - 1, 16); ctx.strokeStyle = T.border; ctx.lineWidth = 1; ctx.stroke()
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

export type CardImages = { front: Blob; back: Blob; photoMissing: boolean; qrText: string }

export async function renderIdCard(pass: any, type: CardLabels, cityLabel = 'VISAKHAPATNAM CITY'): Promise<CardImages> {
  const qrText = idQrText(pass)
  QRLib.create(qrText, { errorCorrectionLevel: 'M' })     // fail before drawing anything: no card without a QR
  await ensureFonts()
  const photo = pass.photo_url ? await loadImage(pass.photo_url) : null
  const expired = !!pass.valid_until && new Date(pass.valid_until) < new Date()
  const ss = pass.pass_type === 'stree_shakti'
  const T = ss ? SS_THEME : BLUE_THEME
  INK = T
  const off = ss ? 6 : 0          // room for the Stree Shakti strip under the header

  // ── FRONT ──────────────────────────────────────────────────────────────────
  let { cv, ctx } = newCard(T)
  const g = ctx.createLinearGradient(0, 0, CW, 46); g.addColorStop(0, T.band[0]); g.addColorStop(1, T.band[1])
  ctx.fillStyle = g; ctx.fillRect(0, 0, CW, 46)
  ctx.fillStyle = T.stripe; ctx.fillRect(0, 46, CW, 3)
  ctx.beginPath(); ctx.arc(27, 23, 15, 0, Math.PI * 2); ctx.fillStyle = T.disc; ctx.fill()
  text(ctx, '🚌', 27, 29, `16px ${SANS}`, T.discText, 'center')
  const badge = ss ? { en: 'FREE', te: 'ఉచితం' } : type
  ctx.font = `800 9px ${SANS}`
  const bw = Math.max(60, ctx.measureText(badge.en).width + 16)
  rr(ctx, CW - 14 - bw, 9, bw, 28, 4); ctx.fillStyle = T.badgeBg; ctx.fill()
  text(ctx, badge.en, CW - 14 - bw / 2, 21, `800 9px ${SANS}`, T.badgeFg, 'center')
  text(ctx, badge.te, CW - 14 - bw / 2, 32, `600 8px ${SANS}`, T.badgeFg, 'center')
  const tw = CW - 50 - bw - 24
  const title = ss ? 'STREE SHAKTI CARD' : `APSRTC · ${cityLabel}`
  const sub = ss ? `స్త్రీ శక్తి కార్డు · APSRTC · ${cityLabel.replace(/\b(\w)(\w*)/g, (_, a, b) => a + b.toLowerCase())}` : 'ఆంధ్రప్రదేశ్ రాష్ట్ర రోడ్డు రవాణా సంస్థ'
  text(ctx, title, 50, 21, `700 ${fitSize(ctx, title, '700', HEAD, ss ? 16 : 14, 9, tw)}px ${HEAD}`, T.bandText, 'left', tw)
  text(ctx, sub, 50, 35, `9px ${SANS}`, T.bandSub, 'left', tw)
  if (ss) {
    ctx.fillStyle = T.ribbon; ctx.fillRect(0, 49, CW, 11)
    text(ctx, 'FREE TRAVEL · NOT VALID ON AC SERVICES · ఏసీ సర్వీసుల్లో చెల్లదు', CW / 2, 57.5, `700 7px ${SANS}`, T.ribbonText, 'center', CW - 20)
  }

  // photo
  const px = 14, py = 60 + off, pw = 82, ph = 102
  ctx.save(); rr(ctx, px, py, pw, ph, 5); ctx.clip()
  ctx.fillStyle = '#EDF1F8'; ctx.fillRect(px, py, pw, ph)
  if (photo) {
    const s = Math.max(pw / photo.width, ph / photo.height)
    const dw = photo.width * s, dh = photo.height * s
    ctx.drawImage(photo, px + (pw - dw) / 2, py + (ph - dh) / 2, dw, dh)
  } else text(ctx, '👤', px + pw / 2, py + ph / 2 + 10, `30px ${SANS}`, T.mute, 'center')
  ctx.restore()
  rr(ctx, px + 1, py + 1, pw - 2, ph - 2, 5); ctx.strokeStyle = T.accent; ctx.lineWidth = 2; ctx.stroke()
  text(ctx, 'PHOTO · ఫోటో', px + pw / 2, py + ph + 10, `500 6.5px ${SANS}`, T.mute, 'center')

  // QR (right)
  const qs = 100, qx = CW - 14 - qs, qy = 58 + off
  drawQr(ctx, qrText, qx, qy, qs)
  rr(ctx, qx - 0.5, qy - 0.5, qs + 1, qs + 1, 3); ctx.strokeStyle = T.border; ctx.lineWidth = 1; ctx.stroke()
  text(ctx, 'Scan: name · gender · Aadhaar', qx + qs / 2, qy + qs + 10, `600 6.5px ${SANS}`, T.mute, 'center', qs + 10)

  // details (middle)
  const dx = px + pw + 12, dw = qx - 10 - dx, half = (dw - 8) / 2
  let y = 66 + off
  y = field(ctx, dx, y, dw, 'NAME', 'పేరు', pass.holder_name, { big: true }) + 6
  // pass type is in the gold badge above, so the body carries gender and validity side by side
  field(ctx, dx, y, half, 'GENDER', 'లింగం', genderLabel(pass.gender))
  field(ctx, dx + half + 8, y, half, 'VALID UNTIL', 'చెల్లుబాటు', fmtDate(pass.valid_until), { danger: expired })
  y += 28
  field(ctx, dx, y, dw, 'ORGANISATION / INSTITUTION', 'సంస్థ', pass.institution || pass.org_name || '—', { lines: 2 })

  // pass ID + issuing authority
  const sy = 196
  ctx.fillStyle = T.border; ctx.fillRect(14, sy - 12, CW - 28, 0.8)
  text(ctx, 'PASS ID · పాస్ ఐడీ', 14, sy + 2, `500 7px ${SANS}`, T.mute)
  text(ctx, pass.pass_id || '—', 14, sy + 18, `700 13px ${MONO}`, T.text, 'left', 230)
  text(ctx, 'Depot Manager', CW - 14, sy + 6, `700 11px ${HEAD}`, T.accent, 'right')
  ctx.fillStyle = T.mute; ctx.fillRect(CW - 14 - 72, sy + 9, 72, 0.8)
  text(ctx, 'Issuing Authority', CW - 14, sy + 19, `500 7px ${SANS}`, T.mute, 'right')
  if (expired) {
    ctx.save(); ctx.translate(CW - 160, sy + 10); ctx.rotate(-0.12)
    rr(ctx, -34, -9, 68, 17, 3); ctx.strokeStyle = T.danger; ctx.lineWidth = 1.5; ctx.stroke()
    text(ctx, 'EXPIRED', 0, 4, `800 10px ${HEAD}`, T.danger, 'center'); ctx.restore()
  }

  // footer
  ctx.fillStyle = T.foot; ctx.fillRect(0, CH - 22, CW, 22)
  text(ctx, 'NON-TRANSFERABLE · బదిలీ చేయరాదు', 16, CH - 8, `500 8px ${SANS}`, T.footText)
  text(ctx, 'FRONT · ముందు వైపు', CW - 16, CH - 8, `700 8px ${SANS}`, T.footAccent, 'right')
  const front = await finish(cv, ctx, T)

  // ── BACK ───────────────────────────────────────────────────────────────────
  ;({ cv, ctx } = newCard(T))
  INK = T          // another card may have rendered while the front was being encoded
  ctx.fillStyle = T.backHead; ctx.fillRect(0, 0, CW, 28)
  ctx.fillStyle = T.stripe; ctx.fillRect(0, 28, CW, 3)
  text(ctx, ss ? 'STREE SHAKTI CARD · CONDITIONS OF USE · వినియోగ నిబంధనలు' : 'CONDITIONS OF USE · వినియోగ నిబంధనలు', 16, 19, `700 12px ${HEAD}`, T.backHeadText, 'left', CW - 32)
  const fw = CW - 32, zw = fw - 206
  y = 44
  const zy = field(ctx, 16, y, zw, 'ZONE OF VALIDITY', 'జోన్', pass.zone || pass.route || '—', { lines: 2 })
  field(ctx, 16 + zw + 10, y, 98, 'DATE OF BIRTH', 'పుట్టిన తేదీ', fmtDate(pass.dob))
  field(ctx, 16 + zw + 110, y, 96, 'ISSUED ON', 'జారీ తేదీ', fmtDate(pass.valid_from))
  y = Math.max(zy, y + 22) + 9
  text(ctx, `✓ Aadhaar verified · ends ${pass.aadhaar_last4 || '****'}`, 16, y, `600 8.5px ${SANS}`, T.ok)
  y += 5
  if (pass.pass_type === 'stree_shakti') {
    rr(ctx, 16, y, fw, 17, 4); ctx.fillStyle = T.noticeBg; ctx.fill(); ctx.strokeStyle = T.noticeLine; ctx.lineWidth = 1; ctx.stroke()
    text(ctx, 'NOT VALID ON AC SERVICES · ఏసీ సర్వీసుల్లో చెల్లదు · City Ordinary, Metro Express and Express only',
         22, y + 11.5, `700 7.5px ${SANS}`, T.noticeText, 'left', fw - 12)
    y += 21
  }
  const rules: [string, string][] = [
    ['Valid only for the holder named overleaf. Non-transferable.', 'పాస్ కేవలం పేర్కొన్న వ్యక్తికి మాత్రమే చెల్లుతుంది.'],
    ['Produce the pass on demand to the conductor or checking staff; show the live QR in the app when online.', 'కండక్టర్ అడిగినప్పుడు పాస్ చూపవలెను.'],
    ['Misuse attracts penalty under APSRTC conduct rules and cancellation.', 'దుర్వినియోగం చేస్తే రద్దు మరియు జరిమానా.'],
  ]
  const hy = CH - 22 - 30             // helpline box top
  // shrink the rules a little when a Stree Shakti notice or a long zone leaves less room
  const scratch = document.createElement('canvas').getContext('2d')!
  const drawRules = (k: number, startY: number, c: CanvasRenderingContext2D, paint: boolean) => {
    let ry = startY
    const lh = 10.5 * k, en = `500 ${8.5 * k}px ${SANS}`, te = `400 ${8 * k}px ${SANS}`
    rules.forEach(([e, t], i) => {
      if (paint) text(c, `${i + 1}.`, 16, ry + 8 * k, `600 ${8.5 * k}px ${SANS}`, T.text)
      ry = wrap(c, e, 28, ry + 8 * k, fw - 12, lh, en, T.text, 2) - 8 * k
      ry = wrap(c, t, 28, ry + 8 * k, fw - 12, lh, te, T.mute, 1) - 8 * k + 3 * k
    })
    return ry
  }
  y += 4
  const k = [1, 0.93, 0.86, 0.8, 0.74].find(f => drawRules(f, y, scratch, false) <= hy - 3) ?? 0.74
  drawRules(k, y, ctx, true)
  rr(ctx, 16, hy, fw, 22, 5); ctx.fillStyle = T.helpBg; ctx.fill()
  text(ctx, 'Helpline · హెల్ప్‌లైన్: 0866-2570005 · apsrtc.ap.gov.in', 24, hy + 14.5, `600 8.5px ${SANS}`, T.helpText, 'left', fw - 16)
  ctx.fillStyle = T.foot; ctx.fillRect(0, CH - 22, CW, 22)
  text(ctx, 'If found, return to the nearest APSRTC depot', 16, CH - 8, `500 8px ${SANS}`, T.footText, 'left', CW - 140)
  text(ctx, 'BACK · వెనుక వైపు', CW - 16, CH - 8, `700 8px ${SANS}`, T.footAccent, 'right')
  const back = await finish(cv, ctx, T)

  return { front, back, photoMissing: !!pass.photo_url && !photo, qrText }
}

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = filename; a.rel = 'noopener'
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
