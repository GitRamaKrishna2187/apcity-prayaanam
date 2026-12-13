import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { LanguageProvider } from './i18n/LanguageContext'
import './index.css'
import Home from './pages/Home'
import Buses from './pages/Buses'
import BusDetail from './pages/BusDetail'
import LiveMapPage from './pages/LiveMapPage'
import EPass from './pages/EPass'
import Tickets from './pages/Tickets'
import Timetable from './pages/Timetable'
import Profile from './pages/Profile'
import Advertise from './pages/Advertise'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LanguageProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/"          element={<Home />} />
          <Route path="/buses"     element={<Buses />} />
          <Route path="/map"       element={<LiveMapPage />} />

          {/* /bus?route=52S%2F52V — search param for routes containing slashes */}
          <Route path="/bus"       element={<BusDetail />} />

          {/* /bus/900R — path param for simple route numbers without slashes */}
          <Route path="/bus/:id"   element={<BusDetail />} />

          <Route path="/epass"     element={<EPass />} />
          <Route path="/tickets"   element={<Tickets />} />
          <Route path="/timetable" element={<Timetable />} />
          <Route path="/profile"   element={<Profile />} />
          <Route path="/advertise" element={<Advertise />} />
          <Route path="*"          element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </LanguageProvider>
  </React.StrictMode>
)
