// City / district selector. Every data screen (Live Buses, Timetable, map, search) works on one city at a time.
// Per-city route + timetable files live in /public/data/<id>/ (built from the open reclaim.city GTFS, ODbL).
import { useSyncExternalStore } from 'react'

export interface City {
  id: string
  name: string
  te: string
  hi: string
  lat: number            // map centre
  lon: number
  bounds: { south: number; north: number; west: number; east: number }
  zoom: number
  state?: boolean       // the whole-state option
}

// A route belongs to a city when at least one of its stops is inside the city box (same rule as findmybus.live).
const box = (lat: number, lon: number, ext: number) => ({ south: lat - ext, north: lat + ext, west: lon - ext * 1.15, east: lon + ext * 1.15 })

export const CITIES: City[] = [
  { id: 'andhra-pradesh', name: 'Andhra Pradesh', te: 'ఆంధ్రప్రదేశ్', hi: 'आंध्र प्रदेश', lat: 15.9, lon: 79.7, zoom: 7, state: true, bounds: { south: 12.6, north: 19.95, west: 76.7, east: 84.8 } },
  { id: 'visakhapatnam', name: 'Visakhapatnam', te: 'విశాఖపట్నం', hi: 'विशाखापत्तनम', lat: 17.7231, lon: 83.3012, zoom: 12, bounds: { south: 17.53, north: 18.01, west: 82.91, east: 83.53 } },
  { id: 'vijayawada', name: 'Vijayawada', te: 'విజయవాడ', hi: 'विजयवाड़ा', lat: 16.51, lon: 80.63, zoom: 12, bounds: box(16.51, 80.63, 0.14) },
  { id: 'guntur', name: 'Guntur', te: 'గుంటూరు', hi: 'गुंटूर', lat: 16.31, lon: 80.44, zoom: 12, bounds: box(16.31, 80.44, 0.12) },
  { id: 'tirupati', name: 'Tirupati', te: 'తిరుపతి', hi: 'तिरुपति', lat: 13.63, lon: 79.42, zoom: 12, bounds: box(13.63, 79.42, 0.12) },
  { id: 'kakinada', name: 'Kakinada', te: 'కాకినాడ', hi: 'काकीनाडा', lat: 16.96, lon: 82.24, zoom: 12, bounds: box(16.96, 82.24, 0.12) },
  { id: 'rajahmundry', name: 'Rajahmundry', te: 'రాజమహేంద్రవరం', hi: 'राजमहेंद्रवरम', lat: 17.0, lon: 81.78, zoom: 12, bounds: box(17.0, 81.78, 0.12) },
  { id: 'nellore', name: 'Nellore', te: 'నెల్లూరు', hi: 'नेल्लोर', lat: 14.44, lon: 79.99, zoom: 12, bounds: box(14.44, 79.99, 0.12) },
  { id: 'kurnool', name: 'Kurnool', te: 'కర్నూలు', hi: 'कर्नूल', lat: 15.83, lon: 78.04, zoom: 12, bounds: box(15.83, 78.04, 0.12) },
  { id: 'anantapur', name: 'Anantapur', te: 'అనంతపురం', hi: 'अनंतपुर', lat: 14.68, lon: 77.6, zoom: 12, bounds: box(14.68, 77.6, 0.12) },
  { id: 'kadapa', name: 'Kadapa', te: 'కడప', hi: 'कडपा', lat: 14.47, lon: 78.82, zoom: 12, bounds: box(14.47, 78.82, 0.12) },
  { id: 'eluru', name: 'Eluru', te: 'ఏలూరు', hi: 'एलुरु', lat: 16.71, lon: 81.1, zoom: 12, bounds: box(16.71, 81.1, 0.1) },
  { id: 'ongole', name: 'Ongole', te: 'ఒంగోలు', hi: 'ओंगोल', lat: 15.5, lon: 80.05, zoom: 12, bounds: box(15.5, 80.05, 0.1) },
  { id: 'srikakulam', name: 'Srikakulam', te: 'శ్రీకాకుళం', hi: 'श्रीकाकुलम', lat: 18.3, lon: 83.9, zoom: 12, bounds: box(18.3, 83.9, 0.1) },
  { id: 'vizianagaram', name: 'Vizianagaram', te: 'విజయనగరం', hi: 'विजयनगरम', lat: 18.11, lon: 83.4, zoom: 12, bounds: box(18.11, 83.4, 0.1) },
  { id: 'machilipatnam', name: 'Machilipatnam', te: 'మచిలీపట్నం', hi: 'मछलीपट्टनम', lat: 16.19, lon: 81.14, zoom: 12, bounds: box(16.19, 81.14, 0.1) },
  { id: 'chittoor', name: 'Chittoor', te: 'చిత్తూరు', hi: 'चित्तूर', lat: 13.22, lon: 79.1, zoom: 12, bounds: box(13.22, 79.1, 0.1) },
]

const KEY = 'apcity-city'
const listeners = new Set<() => void>()
let current: string | null = null
try { current = localStorage.getItem(KEY) } catch { /* private mode */ }
if (current && !CITIES.some(c => c.id === current)) current = null

export function getCity(): City | null { return CITIES.find(c => c.id === current) || null }
export function setCity(id: string | null) {
  current = id && CITIES.some(c => c.id === id) ? id : null
  try { current ? localStorage.setItem(KEY, current) : localStorage.removeItem(KEY) } catch { /* ignore */ }
  listeners.forEach(l => l())
}
/** Re-renders the caller when the city changes. */
export function useCity(): City | null {
  const id = useSyncExternalStore(
    cb => { listeners.add(cb); return () => { listeners.delete(cb) } },
    () => current,
  )
  return CITIES.find(c => c.id === id) || null
}
export function cityName(c: City, lang: string) { return lang === 'te' ? c.te : lang === 'hi' ? c.hi : c.name }
/** Text for the dropdown: cities by name, the state option as "Whole State · Andhra Pradesh". */
export function cityOption(c: City, lang: string) {
  const n = cityName(c, lang)
  return c.state ? `🌐 ${lang === 'te' ? 'రాష్ట్రం మొత్తం' : lang === 'hi' ? 'पूरा राज्य' : 'Whole State'} · ${n}` : n
}
export function inCityBounds(c: City, lat: number, lon: number) {
  const b = c.bounds
  return lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east
}
