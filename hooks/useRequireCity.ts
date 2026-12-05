import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useCity, type City } from '../lib/cities'

/** The selected city; sends the user back to Home (where the city dropdown is) when none is chosen. */
export function useRequireCity(): City | null {
  const city = useCity()
  const nav = useNavigate()
  useEffect(() => { if (!city) nav('/', { replace: true }) }, [city, nav])
  return city
}
